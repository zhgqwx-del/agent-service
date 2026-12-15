import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { Item, type Session } from "@agent-service/protocol";
import { expect, vi } from "vitest";
import type { NativeChatHost } from "./diandi-011.js";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

type Delivery = {
  key: string;
  bytes: string;
  document: Record<string, unknown>;
  receipt?: { operation_id: string; source_id: string; source_version: number };
};
type Chat = { session: Session; item: Item };
type Fixture = {
  host: NativeChatHost;
  scope: RecordRuntimeFixture;
  enable(): void;
  chat(owner: string, text: string, key: string, existing?: Session): Promise<Chat>;
  request(path: string, owner: string, body?: object, key?: string, method?: string):
    Promise<{ status: number; headers: Headers; body: unknown }>;
  check(): void;
  attempts: Delivery[];
  forwarded: Delivery[];
  setMode(mode: "holding" | "drop-ack" | "healthy"): void;
  send(message: object): void;
  checkpoint(kind: string): Promise<{ kind: string }>;
  holdNextEvidence(): { captured: Promise<number>; release(): void };
};
type Kind = "fact_evidence" | "explicit_preference" | "explicit_constraint" | "unresolved_item";
type Evidence = {
  slot: string;
  ref: { kind: "memory"; id: string; version: number };
  memory_kind: Kind;
  content: { structured: { schema_id: "conversation.native-declaration"; schema_version: 1; data: { value: string } } };
  source_refs: [{ kind: "source"; id: string; version: number }];
};

type ReviewBrowser = {
  exact(sessionId: string, slot: string, version: number): Promise<{ status: number; headers: Headers; body: unknown }>;
  close(): Promise<void>;
};

export async function verifyNativeDerivation(fixture: Fixture) {
  const helper = process.env.AGENT_SERVICE_DIANDI_REVIEW_BROWSER;
  const module = helper ? await import(pathToFileURL(helper).href) as {
    openReviewBrowser(connection: RecordRuntimeFixture["connection"]): Promise<ReviewBrowser>;
  } : undefined;
  const browser = await module?.openReviewBrowser(fixture.scope.connection);
  try { await exerciseNativeDerivation(fixture, browser); }
  finally { await browser?.close(); }
}

async function exerciseNativeDerivation(fixture: Fixture, browser?: ReviewBrowser) {
  const { host, scope, enable, check, request, chat, attempts, forwarded, setMode, send, checkpoint, holdNextEvidence } = fixture;
  const owner = scope.owner.userId;
  const forItem = (deliveries: Delivery[], input: Chat) => deliveries.filter(({ document }) =>
    (document.origin_ref as { item_id: string }).item_id === input.item.id);
  const exact = (sessionId: string, slot: string, version: number, user = owner) => browser && user === owner
    ? browser.exact(sessionId, slot, version)
    : request(`/v1/sessions/${sessionId}/native-chat/evidence`, user, { slot, version });
  const sourceId = (input: Chat) => vi.waitFor(async () => {
    check();
    const { items, journal } = await host.inspect(input.session.id);
    expect(items.map(value => Item.parse(value))).toContainEqual(input.item);
    const source = journal.find(row => row.item_id === input.item.id);
    expect(source?.state).toBe("applied");
    expect(forItem(forwarded, input).at(-1)?.receipt).toMatchObject({
      operation_id: source!.memory_operation_id, source_id: source!.source_id, source_version: 1,
    });
    return source!.source_id;
  }, { timeout: 24_000 });

  async function readCurrent(sessionId: string, slot: string, version: number, kind: Kind) {
    return vi.waitFor(async () => {
      check();
      const reply = await exact(sessionId, slot, version);
      expect(reply.status).toBe(200);
      expect(reply.headers.get("cache-control")).toContain("no-store");
      expect(reply.body).toEqual({
        slot, ref: { kind: "memory", id: expect.any(String), version }, memory_kind: kind,
        content: { structured: { schema_id: "conversation.native-declaration", schema_version: 1, data: { value: expect.any(String) } } },
        source_refs: [{ kind: "source", id: expect.any(String), version: 1 }],
      });
      return reply.body as Evidence;
    }, { timeout: 15_000 });
  }

  async function assertProjection(input: Chat, slot: string, value: string, kind: Kind) {
    const source = await sourceId(input);
    const evidence = await readCurrent(input.session.id, slot, 1, kind);
    expect(evidence.content.structured.data.value).toBe(value);
    expect(evidence.source_refs[0].id).toBe(source);
    return { id: evidence.ref.id, sessionId: input.session.id, slot, sourceId: source, kind, value };
  }

  await host.stop();
  enable();
  setMode("drop-ack");
  await host.restart();
  const modelDeclaration = "记住 偏好 model-only：不应派生";
  const normalReply = { text: "合成联测普通聊天回复。" };
  scope.vendor.script(...Array.from({ length: 6 }, () => normalReply), { text: modelDeclaration }, normalReply, normalReply);
  const original = await chat(owner, "记住 偏好 reply-style：简洁", "d13-pref");
  const committed = await vi.waitFor(() => {
    check();
    const deliveries = forItem(forwarded, original);
    expect(deliveries).toHaveLength(1);
    return deliveries[0]!;
  });
  const beforeColdRestart = (await host.inspect(original.session.id)).journal.find(row => row.item_id === original.item.id);
  expect(beforeColdRestart).toMatchObject({ state: "pending", memory_operation_id: null });
  const first = await readCurrent(original.session.id, "reply-style", 1, "explicit_preference");
  expect(first.content.structured.data.value).toBe("简洁");
  expect(first.source_refs[0].id).toBe(committed.receipt!.source_id);
  await host.crash();
  setMode("healthy");
  await host.restart();
  const originalSourceId = await sourceId(original);
  expect(forItem(forwarded, original)).toEqual([committed, committed]);
  expect(forItem(attempts, original).every(candidate => candidate.key === committed.key && candidate.bytes === committed.bytes)).toBe(true);
  const replay = await readCurrent(original.session.id, "reply-style", 1, "explicit_preference");
  expect(replay).toEqual(first);

  send({ kind: "pause-corrections" });
  await checkpoint("corrections-paused");
  const correctedA = await chat(owner, "更正 偏好 reply-style v1：详细", "d13-correct-a", original.session);
  const correctedB = await chat(owner, "更正 偏好 reply-style v1：分点", "d13-correct-b", original.session);
  const [correctionA, correctionB] = await Promise.all([sourceId(correctedA), sourceId(correctedB)]);
  const modelsBeforeRead = scope.vendor.requests.length;
  const correctionHold = holdNextEvidence();
  const beforeCorrection = exact(original.session.id, "reply-style", 1);
  void beforeCorrection.catch(() => {});
  try {
    expect(await Promise.race([correctionHold.captured, delay(2_000, undefined, { ref: false })])).toBe(200);
    send({ kind: "resume-corrections", pending: [correctionA, correctionB] });
    await checkpoint("corrections-applied");
  } finally { correctionHold.release(); }
  const racedCorrection = await beforeCorrection;
  expect(racedCorrection.status).toBe(409);
  expect(racedCorrection.body).toMatchObject({ error: { code: "STALE_REFERENCE" } });
  expect(JSON.stringify(racedCorrection.body)).not.toContain("简洁");
  const newest = await readCurrent(original.session.id, "reply-style", 2, "explicit_preference");
  expect(newest.ref.id).toBe(first.ref.id);
  const winningSource = newest.source_refs[0].id;
  const values = new Map([[correctionA, "详细"], [correctionB, "分点"]]);
  expect(values.has(winningSource)).toBe(true);
  expect(newest.content.structured.data.value).toBe(values.get(winningSource));
  const old = await exact(original.session.id, "reply-style", 1);
  expect(old.status).toBe(409);
  expect(old.body).toMatchObject({ error: { code: "STALE_REFERENCE" } });
  expect(JSON.stringify(old.body)).not.toContain("简洁");
  expect((await exact(original.session.id, "reply-style", 2, "owner-b")).status).toBe(404);
  expect(scope.vendor.requests).toHaveLength(modelsBeforeRead);

  const deleteInput = await chat(owner, "记住 陈述 reading-place：图书馆", "d13-statement");
  const deleted = await assertProjection(deleteInput, "reading-place", "图书馆", "fact_evidence");
  const otherInput = await chat(owner, "记住 待办 return-book：归还书籍", "d13-todo");
  const unaffected = await assertProjection(otherInput, "return-book", "归还书籍", "unresolved_item");
  const constraintInput = await chat(owner, "记住 约束 reply-language：只用中文", "d13-constraint", otherInput.session);
  const constraint = await assertProjection(constraintInput, "reply-language", "只用中文", "explicit_constraint");
  expect((await exact(otherInput.session.id, "reply-style", 2)).status).toBe(404);
  const plain = await chat(owner, "这条普通聊天不发布任何派生记录。", "d13-plain");
  const plainSource = await sourceId(plain);
  const plainStored = await host.inspect(plain.session.id);
  const modelReply = plainStored.items.map(value => Item.parse(value)).find(item => item.type === "agentMessage");
  expect(JSON.stringify(modelReply)).toContain(modelDeclaration);
  expect(plainStored.journal.map(row => row.item_id)).toEqual([plain.item.id]);
  expect((await exact(plain.session.id, "model-only", 1)).status).toBe(404);
  send({
    kind: "audit-active",
    corrected: { id: first.ref.id, sessionId: original.session.id, sourceIds: [originalSourceId, correctionA, correctionB],
      winningSource, value: newest.content.structured.data.value },
    deleted, unaffected, constraint, plainSource, plainSessionId: plain.session.id,
  });
  await checkpoint("active-audited");
  send({ kind: "pause-jobs" });
  await checkpoint("jobs-paused");
  const lateDeleted = await chat(owner, "记住 待办 late-delete：取回书签", "d13-late-delete", deleteInput.session);
  const lateRevoked = await chat(owner, "记住 待办 late-revoke：取回卡片", "d13-late-revoke", original.session);
  const pending = await Promise.all([sourceId(lateDeleted), sourceId(lateRevoked)]);
  send({ kind: "audit-pending", pending });
  await checkpoint("pending-audited");
  expect((await exact(deleted.sessionId, "late-delete", 1)).status).toBe(404);
  expect((await exact(original.session.id, "late-revoke", 1)).status).toBe(404);

  const removed = await request(`/v1/sessions/${deleted.sessionId}`, owner, undefined, undefined, "DELETE");
  expect(removed.status, JSON.stringify(removed.body)).toBe(204);
  const revokeHold = holdNextEvidence();
  const beforeRevoke = exact(original.session.id, "reply-style", 2);
  void beforeRevoke.catch(() => {});
  try {
    expect(await Promise.race([revokeHold.captured, delay(2_000, undefined, { ref: false })])).toBe(200);
    send({ kind: "revoke-and-resume" });
    await checkpoint("controls-applied");
  } finally { revokeHold.release(); }
  const racedRevoke = await beforeRevoke;
  expect(racedRevoke.status).toBe(404);
  expect(racedRevoke.body).not.toHaveProperty("content");
  await host.crash();
  await host.restart();
  for (const [sessionId, slot, version] of [
    [deleted.sessionId, deleted.slot, 1], [deleted.sessionId, "late-delete", 1],
    [original.session.id, "reply-style", 1], [original.session.id, "reply-style", 2], [original.session.id, "late-revoke", 1],
  ] as const) {
    const response = await exact(sessionId, slot, version);
    expect(response.status).toBe(404);
    expect(response.body).not.toHaveProperty("content");
  }
  expect((await request(`/v1/sessions/${original.session.id}/items`, owner)).status).toBe(200);
  expect((await request(`/v1/sessions/${deleted.sessionId}/items`, owner)).status).toBe(404);
  expect(await assertProjection(otherInput, unaffected.slot, unaffected.value, unaffected.kind)).toEqual(unaffected);
  expect(await assertProjection(constraintInput, constraint.slot, constraint.value, constraint.kind)).toEqual(constraint);
  expect(scope.vendor.requests).toHaveLength(9);
  send({ kind: "audit-closed" });
  await checkpoint("verified");
  console.log("DIANDI-013 native chat derivation " + JSON.stringify({
    retriedSourceDeliveries: forItem(forwarded, original).length, typedKinds: 4, competingCorrections: 2,
    acceptedCorrectionVersions: 1, previousExactRevisionInvalidated: true, controlledPendingJobsSuppressed: pending.length,
    independentDeleteAndRevoke: true, unaffectedEvidenceAfterRestart: 2, modelDeclarationSuppressed: true,
    delayedCorrectionResponse: racedCorrection.status, delayedRevokeResponse: racedRevoke.status,
    evidenceClient: browser ? "chrome-playwright-vite" : "node-http",
  }));
}
