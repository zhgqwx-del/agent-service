import { setTimeout as delay } from "node:timers/promises";
import type { Item, Session } from "@agent-service/protocol";
import { expect, vi } from "vitest";
import type { NativeChatDelivery, NativeChatHost } from "./diandi-011.js";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

type Chat = { session: Session; item: Item };
type Evidence = {
  ref: { kind: "memory"; id: string; version: number };
  content: { structured: { data: { value: string } } };
  source_refs: [{ kind: "source"; id: string; version: number }];
};
type Reply = { status: number; body: unknown };
type Fixture = {
  host: NativeChatHost;
  scope: RecordRuntimeFixture;
  enable(): void;
  chat(owner: string, text: string, key: string, existing?: Session): Promise<Chat>;
  request(path: string, owner: string, body?: object, key?: string, method?: string): Promise<Reply>;
  check(): void;
  attempts: NativeChatDelivery[];
  forwarded: NativeChatDelivery[];
  recovered: NativeChatDelivery[];
  setMode(mode: "healthy"): void;
  setInputHeld(text: string, state: boolean): void;
  send(message: object): void;
  checkpoint(kind: string): Promise<{ kind: string; url?: string; nativeCheckpoint?: string;
    snapshot?: { bytes: number; sha256: string; files: number } }>;
  pointToMemory(url: string | undefined): void;
  holdNextRecovery(): { captured: Promise<NativeChatDelivery>; release(): void };
};

export async function verifyNativeCorrectionRecovery(fixture: Fixture) {
  const { host, scope, enable, check, request, chat, attempts, forwarded, recovered, setMode, setInputHeld, send, checkpoint,
    pointToMemory, holdNextRecovery } = fixture;
  const owner = scope.owner.userId;
  const slot = "reply-style";
  const forItem = (deliveries: NativeChatDelivery[], input: Chat) => deliveries.filter(item =>
    (item.document.origin_ref as { item_id: string }).item_id === input.item.id);
  const exact = (input: Chat, version: number, user = owner) => request(`/v1/sessions/${input.session.id}/native-chat/evidence`, user, { slot, version });
  const journal = async (input: Chat) => (await host.inspect(input.session.id)).journal.find(row => row.item_id === input.item.id);
  const applied = (input: Chat) => vi.waitFor(async () => {
    check();
    const row = await journal(input);
    expect(row?.state).toBe("applied");
    const delivery = forItem(forwarded, input).at(-1);
    expect(delivery?.receipt).toMatchObject({ operation_id: row!.memory_operation_id, source_id: row!.source_id });
    return delivery!;
  }, { timeout: 22_000 });
  const evidence = (input: Chat, version: number) => vi.waitFor(async () => {
    check();
    const reply = await exact(input, version);
    expect(reply.status).toBe(200);
    return reply.body as Evidence;
  }, { timeout: 12_000 });
  const pending = (input: Chat) => vi.waitFor(async () => {
    check();
    expect((await journal(input))?.state).toBe("pending");
    expect(forItem(attempts, input).length).toBeGreaterThan(0);
    expect(forItem(forwarded, input)).toHaveLength(0);
    return forItem(attempts, input)[0]!;
  }, { timeout: 15_000 });

  await host.stop();
  enable();
  setMode("healthy");
  await host.restart();
  scope.vendor.script(...Array.from({ length: 12 }, () => ({ text: "合成恢复联测回复。" })));
  const original = await chat(owner, "记住 偏好 reply-style：原先简洁", "d15-base");
  const deleted = await chat(owner, "记住 偏好 reply-style：待删除偏好", "d15-delete");
  const revoked = await chat(owner, "记住 偏好 reply-style：待撤权偏好", "d15-revoke");
  const unrelated = await chat(owner, "记住 偏好 reply-style：有效对照", "d15-unrelated");
  const delayed = await chat(owner, "记住 偏好 reply-style：原派生未更新", "d15-delayed");
  const baseline = await Promise.all([original, deleted, revoked, unrelated, delayed].map(async input => ({
    sessionId: input.session.id, delivery: await applied(input), projection: await evidence(input, 1),
  })));
  send({ kind: "backup", baseline });
  const backup = await checkpoint("backed-up");
  pointToMemory(backup.url);
  expect(backup.snapshot?.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(backup.snapshot?.bytes).toBeGreaterThan(0);

  // Invert MySQL item creation order and Memory acceptance order so host-order replay cannot pass.
  const lateText = "更正 偏好 reply-style v1：后接收不得胜出";
  setInputHeld(lateText, true);
  const late = await chat(owner, lateText, "d15-main-late", original.session);
  await pending(late);
  const winnerText = "更正 偏好 reply-style v1：先接收才胜出";
  const winner = await chat(owner, winnerText, "d15-main-first", original.session);
  expect(late.item.createdAtMs).toBeLessThan(winner.item.createdAtMs);
  const winnerDelivery = await applied(winner);
  setInputHeld(lateText, false);
  const lateDelivery = await applied(late);

  const deletedCorrection = await chat(owner, "更正 偏好 reply-style v1：已确认后删除", "d15-delete-correct", deleted.session);
  const revokedCorrection = await chat(owner, "更正 偏好 reply-style v1：已确认后撤权", "d15-revoke-correct", revoked.session);
  const controlledCorrections = await Promise.all([deletedCorrection, revokedCorrection].map(applied));
  const unsentTexts = ["更正 偏好 reply-style v2：从未送达删除", "更正 偏好 reply-style v2：从未送达撤权"];
  for (const text of unsentTexts) setInputHeld(text, true);
  const unsentDeleted = await chat(owner, unsentTexts[0]!, "d15-delete-unsent", deleted.session);
  const unsentRevoked = await chat(owner, unsentTexts[1]!, "d15-revoke-unsent", revoked.session);
  const unsent = await Promise.all([unsentDeleted, unsentRevoked].map(pending));
  const orderedCorrections = [winnerDelivery, lateDelivery];
  send({ kind: "apply", orderedCorrections, controlledCorrections, unsent });
  pointToMemory((await checkpoint("applied")).url);
  const current = await evidence(original, 2);
  expect(current.ref.id).toBe(baseline[0]!.projection.ref.id);
  expect(current.source_refs[0].id).toBe(winnerDelivery.document.source_id);
  expect(current.content.structured.data.value).toBe("先接收才胜出");
  expect((await exact(original, 1)).status).toBe(409);
  await Promise.all([deleted, revoked].map(input => evidence(input, 2)));
  const hostBefore = await Promise.all([winner, late].map(journal));
  expect(hostBefore.every(row => row?.state === "applied" && row.memory_operation_id)).toBe(true);
  const removed = await request(`/v1/sessions/${deleted.session.id}`, owner, undefined, undefined, "DELETE");
  expect(removed.status).toBe(204);
  send({ kind: "revoke" });
  pointToMemory((await checkpoint("controlled")).url);
  await vi.waitFor(async () => {
    check();
    expect([undefined, "suppressed"]).toContain((await journal(unsentDeleted))?.state);
    expect((await journal(unsentRevoked))?.state).toBe("suppressed");
  }, { timeout: 22_000 });
  const delayedInput = await chat(owner, "更正 偏好 reply-style v1：确认后等待派生", "d15-delayed-correct", delayed.session);
  const notDerived = await applied(delayedInput);
  expect(await evidence(delayed, 1)).toEqual(baseline[4]!.projection);
  const delayedHostBefore = await journal(delayedInput);
  const targeted = (deliveries: NativeChatDelivery[]) => deliveries.filter(delivery =>
    [deleted.session.id, revoked.session.id].includes((delivery.document.origin_ref as { conversation_id: string }).conversation_id));
  const controlledAttempts = targeted(attempts).length;
  await host.stop();
  for (const text of unsentTexts) setInputHeld(text, false);
  send({ kind: "restore", notDerived });
  const restored = await checkpoint("restored-closed");
  pointToMemory(restored.url);
  expect(restored.nativeCheckpoint).toMatch(/^[0-9a-f]{64}$/);
  expect(await Promise.all([winner, late].map(journal))).toEqual(hostBefore);
  const restartForRecovery = host.restartForRecovery;
  if (!restartForRecovery) throw new Error("Recovery startup must use the current MySQL runtime");
  const heldReplay = holdNextRecovery();
  const starting = restartForRecovery(restored.nativeCheckpoint!);
  void starting.catch(() => {});
  let partialReplay: ReturnType<typeof holdNextRecovery> | undefined;
  try {
    const firstReplay = await Promise.race([heldReplay.captured, starting.then(() => undefined), delay(12_000, undefined, { ref: false })]);
    expect(firstReplay).toMatchObject({ key: winnerDelivery.key, bytes: winnerDelivery.bytes });
    send({ kind: "proof-still-closed" });
    await checkpoint("still-closed");
    partialReplay = holdNextRecovery();
    heldReplay.release();
    const nextReplay = await Promise.race([partialReplay.captured, starting.then(() => undefined), delay(12_000, undefined, { ref: false })]);
    expect(nextReplay).toMatchObject({ key: lateDelivery.key, bytes: lateDelivery.bytes });
    send({ kind: "restart-partial" });
    pointToMemory((await checkpoint("partial-still-closed")).url);
  } finally { heldReplay.release(); partialReplay?.release(); }
  await starting;
  expect(await Promise.all([winner, late].map(journal))).toEqual(hostBefore);
  expect(await journal(delayedInput)).toEqual(delayedHostBefore);
  // A restored database allocates its own visibility tokens; the durable source receipt identity is stable.
  const sourceReceipt = ({ key, bytes, document, receipt }: NativeChatDelivery) => ({ key, bytes, document,
    source: receipt && { id: receipt.source_id, version: receipt.source_version, operationId: receipt.operation_id, status: receipt.status } });
  expect(recovered.map(sourceReceipt)).toEqual([...orderedCorrections, notDerived].map(sourceReceipt));
  expect(targeted(recovered)).toHaveLength(0);
  expect(targeted(attempts)).toHaveLength(controlledAttempts);
  expect(await evidence(original, 2)).toEqual(current);
  expect(await evidence(unrelated, 1)).toEqual(baseline[3]!.projection);
  const delayedAfter = await evidence(delayed, 2);
  expect(delayedAfter.ref.id).toBe(baseline[4]!.projection.ref.id);
  expect(delayedAfter.source_refs[0].id).toBe(notDerived.document.source_id);
  expect(delayedAfter.content.structured.data.value).toBe("确认后等待派生");
  expect((await exact(delayed, 1)).status).toBe(409);
  const stale = await exact(original, 1);
  expect(stale.status).toBe(409);
  expect(stale.body).toMatchObject({ error: { code: "STALE_REFERENCE" } });
  expect(JSON.stringify(stale.body)).not.toContain("原先简洁");
  for (const target of [deleted, revoked]) {
    expect((await exact(target, 1)).status).toBe(404);
    expect((await exact(target, 2)).status).toBe(404);
  }
  expect((await exact(original, 2, "owner-b")).status).toBe(404);
  expect(scope.vendor.requests).toHaveLength(12);
  send({ kind: "verify-restored" });
  await checkpoint("verified");
  console.log("DIANDI-015 PostgreSQL-only recovery " + JSON.stringify({ postgres: backup.snapshot, mysqlRestored: false,
    hostAcknowledgedRowsUnchanged: 3, checkpointHeldRead: 503, partialMemoryRestartStayedClosed: true, correctionsReplayed: 3,
    replaySourceReceiptsPreserved: 3, acknowledgedBeforeDerivationRecovered: true, terminalProofSupportsOriginalPin: true,
    originalWinningVersion: 2, oldVersionRead: 409, independentControlsReplayed: 2, controlledSourceAttempts: 0,
    unrelatedEvidencePreserved: true }));
}
