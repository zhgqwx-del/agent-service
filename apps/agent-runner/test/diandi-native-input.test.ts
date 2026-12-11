import { afterEach, describe, expect, it, vi } from "vitest";
import type { Item, Session } from "@agent-service/protocol";
import { verifyDiandiNativeInputBody } from "@agent-service/store";
import { createDiandiNativeInputAdapter, nativeChatEvidenceRequest } from "../src/diandi-native-input.js";

const tenantId = "native-test";
const ownerId = "native-owner";
const config = {
  origin: "http://127.0.0.1:8768",
  tenantId, agentId: "agt_native", agentVersion: 1, sourceSystemId: "native-local",
  accounts: [{ ownerId, entityId: "native-self", token: "synthetic-native-input-token", controlToken: "synthetic-native-control-token" }],
};
const runtime = { host: "127.0.0.1", production: false, mysqlUrl: "mysql://native@127.0.0.1:3306/native_test" };
const principal = { tenantId, userId: ownerId };
const session = {
  id: "sess_10000000-0000-7000-8000-000000000001", tenantId, userId: ownerId,
  agentId: config.agentId, agentVersion: config.agentVersion, metadata: {},
} as Session;
const originalText = "原始输入 600 毫升。";
const evidenceToken = "synthetic-native-evidence-token";
const evidenceScope = { slot: "reply-style", version: 2 };
const evidenceDocument = {
  slot: evidenceScope.slot,
  ref: { kind: "memory", id: "native-memory-1", version: 2 },
  memory_kind: "explicit_preference",
  content: { structured: { schema_id: "conversation.native-declaration", schema_version: 1, data: { value: "详细" } } },
  source_refs: [{ kind: "source", id: "native-input-2", version: 1 }],
};
const item = {
  id: "item_native", sessionId: session.id, turnId: "turn_native", seq: 2, status: "completed",
  createdAtMs: 1_797_129_600_123, completedAtMs: 1_797_129_600_123,
  type: "userMessage", content: [{ type: "text", text: originalText }],
  effectiveContent: [{ type: "text", text: "改写文本" }],
} satisfies Item;
const adapter = () => createDiandiNativeInputAdapter(JSON.stringify(config), runtime)!;

afterEach(() => vi.unstubAllGlobals());

describe("local native input journal adapter", () => {
  it("projects only exact typed evidence using the independent token and owned session", async () => {
    const gate = createDiandiNativeInputAdapter(JSON.stringify({
      ...config, accounts: [{ ...config.accounts[0], evidenceToken }],
    }), runtime)!;
    const fetch = vi.fn().mockImplementation(async () => Response.json({ ...evidenceDocument, raw: originalText,
      content: { ...evidenceDocument.content, text: originalText } }));
    vi.stubGlobal("fetch", fetch);
    expect(await gate.evidence(principal, session, evidenceScope, new AbortController().signal))
      .toEqual({ status: "ok", evidence: evidenceDocument });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const attempt of [1, 2]) {
      expect(fetch).toHaveBeenNthCalledWith(attempt, new URL("/v1/native-chat:evidence", config.origin), expect.objectContaining({
        headers: expect.objectContaining({ authorization: `Bearer ${evidenceToken}`,
          "x-diandi-expected-tenant": tenantId, "x-diandi-expected-owner": ownerId }),
        body: JSON.stringify({ source_system_id: config.sourceSystemId, conversation_id: session.id, ...evidenceScope }),
      }));
    }
  });

  it("requires an independent evidence credential and rejects nonexact selectors before dispatch", async () => {
    const signal = new AbortController().signal;
    expect(() => createDiandiNativeInputAdapter(JSON.stringify({
      ...config, accounts: [{ ...config.accounts[0], evidenceToken: config.accounts[0]?.token }],
    }), runtime)).toThrow();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(adapter().evidence(principal, session, evidenceScope, signal)).rejects.toMatchObject({ status: 404 });
    const gate = createDiandiNativeInputAdapter(JSON.stringify({
      ...config, accounts: [{ ...config.accounts[0], evidenceToken }],
    }), runtime)!;
    await expect(gate.evidence({ ...principal, userId: "other" }, session, evidenceScope, signal))
      .rejects.toMatchObject({ status: 404 });
    for (const input of [{ slot: "reply-style" }, { ...evidenceScope, slot: "Bad slot" }, { ...evidenceScope, projection: "raw" }]) {
      expect(nativeChatEvidenceRequest.safeParse(input).success).toBe(false);
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it("withholds stale or unavailable evidence and rejects a mismatched upstream revision", async () => {
    const gate = createDiandiNativeInputAdapter(JSON.stringify({
      ...config, accounts: [{ ...config.accounts[0], evidenceToken }],
    }), runtime)!;
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: "STALE_REFERENCE" }, content: { text: originalText } }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ error: { code: "NOT_FOUND_OR_NOT_VISIBLE" } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ ...evidenceDocument, ref: { ...evidenceDocument.ref, version: 3 } }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const request = () => gate.evidence(principal, session, evidenceScope, new AbortController().signal);
    expect(await request()).toEqual({ status: "stale" });
    await expect(request()).rejects.toMatchObject({ status: 404 });
    await expect(request()).rejects.toMatchObject({ status: 503 });
    await expect(request()).rejects.toMatchObject({ status: 503 });
  });

  it.each([
    { change: "correction", response: () => Response.json({ error: { code: "STALE_REFERENCE" } }, { status: 409 }), errorStatus: undefined },
    { change: "revocation", response: () => new Response(null, { status: 404 }), errorStatus: 404 },
    { change: "provenance mismatch", response: () => Response.json({ ...evidenceDocument,
      source_refs: [{ ...evidenceDocument.source_refs[0], id: "other-source" }] }), errorStatus: 503 },
  ])("does not deliver the first held projection after $change", async ({ response, errorStatus }) => {
    const gate = createDiandiNativeInputAdapter(JSON.stringify({
      ...config, accounts: [{ ...config.accounts[0], evidenceToken }],
    }), runtime)!;
    const held = Promise.withResolvers<Response>();
    const fetch = vi.fn().mockReturnValueOnce(held.promise).mockImplementationOnce(async () => response());
    vi.stubGlobal("fetch", fetch);
    const request = gate.evidence(principal, session, evidenceScope, new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    held.resolve(Response.json(evidenceDocument));
    if (errorStatus === undefined) {
      await expect(request).resolves.toEqual({ status: "stale" });
    } else {
      await expect(request).rejects.toMatchObject({ status: errorStatus });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("requires explicit loopback MySQL opt-in and an owned ordinary root session", () => {
    expect(createDiandiNativeInputAdapter(undefined, runtime)).toBeUndefined();
    for (const invalid of [
      { production: true }, { mysqlUrl: undefined }, { mysqlUrl: "mysql://192.0.2.1/db" }, { host: "0.0.0.0" },
    ]) {
      expect(() => createDiandiNativeInputAdapter(JSON.stringify(config), { ...runtime, ...invalid })).toThrow();
    }
    expect(() => createDiandiNativeInputAdapter(JSON.stringify({ ...config, origin: "http://192.0.2.1" }), runtime)).toThrow();
    expect(() => createDiandiNativeInputAdapter(JSON.stringify({ ...config,
      accounts: [{ ...config.accounts[0], controlToken: config.accounts[0]?.token }],
    }), runtime)).toThrow();
    const gate = adapter();
    expect(gate.plan({ ...principal, userId: "someone-else" }, session, item)).toBeUndefined();
    expect(gate.plan(principal, { ...session, agentVersion: 2 }, item)).toBeUndefined();
    expect(gate.plan(principal, { ...session, parentSessionId: "sess_parent" }, item)).toBeUndefined();
    expect(gate.plan(principal, session, { ...item, content: [{ type: "text", text: "饮".repeat(1_400) }] })).toBeUndefined();
    expect(gate.plan(principal, session, { ...item, content: [...item.content, ...item.content] })).toBeUndefined();
    for (const text of ["记\u0000录", "记\uD800录"]) {
      expect(gate.plan(principal, session, { ...item, content: [{ type: "text", text }] })).toBeUndefined();
    }
  });

  it("binds the fixed first-write body to the actual durable origin and raw text", () => {
    const gate = adapter();
    const plan = gate.plan(principal, session, item)!;
    expect(plan).toEqual(gate.plan(principal, session, item));
    expect(plan.sourceId).not.toEqual(gate.plan(principal, session, { ...item, id: "item_later" })?.sourceId);
    expect(JSON.stringify(plan)).not.toContain(originalText);
    const body = verifyDiandiNativeInputBody(plan, item)!;
    expect(JSON.parse(body)).toMatchObject({
      source_id: plan.sourceId, source_group_id: plan.sourceGroupId, expected_source_version: 0,
      origin_ref: { source_system_id: config.sourceSystemId, conversation_id: session.id, item_id: item.id, origin_revision: 1 },
      recorded_at: new Date(item.createdAtMs).toISOString(), timezone: "UTC",
      domains: ["conversation.input"], content: { text: originalText },
    });
    expect(verifyDiandiNativeInputBody(plan, { ...item, content: [{ type: "text", text: "变更" }] })).toBeUndefined();
  });

  it("uses Memory's scoped replay order and rechecks progress after a lost source response", async () => {
    const gate = createDiandiNativeInputAdapter(JSON.stringify({ ...config, accounts: [
      { ownerId: "other", entityId: "other-entity", token: "other-writer", controlToken: "other-controller" },
      ...config.accounts,
    ] }), runtime)!;
    const plan = gate.plan(principal, session, item)!;
    const checkpoint = "a".repeat(64);
    const store = {
      readDiandiNativeInputRecoveryPlan: vi.fn().mockResolvedValue(plan),
      getSession: vi.fn().mockResolvedValue(session), getItem: vi.fn().mockResolvedValue(item),
    };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ status: "waiting" }))
      .mockResolvedValueOnce(Response.json({ status: "replay", source_id: plan.sourceId, conversation_id: session.id, item_id: item.id }))
      .mockRejectedValueOnce(new TypeError("connection lost"))
      .mockResolvedValueOnce(Response.json({ status: "done" }));
    vi.stubGlobal("fetch", fetch);

    await expect(gate.recover(store, checkpoint)).resolves.toBeUndefined();
    expect(store.readDiandiNativeInputRecoveryPlan).toHaveBeenCalledTimes(1);
    expect(store.readDiandiNativeInputRecoveryPlan).toHaveBeenCalledWith({
      tenantId, ownerId, sourceSystemId: config.sourceSystemId,
    }, plan.sourceId);
    expect(fetch).toHaveBeenNthCalledWith(3, new URL("/v1/sources:upsert", config.origin), expect.objectContaining({
      body: verifyDiandiNativeInputBody(plan, item),
      headers: expect.objectContaining({ "idempotency-key": plan.idempotencyKey,
        "x-diandi-recovery-checkpoint": checkpoint, "x-diandi-expected-owner": ownerId }),
    }));
    expect(fetch.mock.calls.map(([url]) => (url as URL).pathname)).toEqual([
      "/v1/native-chat:recovery-next", "/v1/native-chat:recovery-next", "/v1/sources:upsert", "/v1/native-chat:recovery-next",
    ]);
  });

  it.each([
    { otherOwner: true, itemReads: 0 },
    { otherOwner: false, itemReads: 1 },
  ])("withholds recovery content when the stored scope or original bytes cannot be verified ($otherOwner)", async ({ otherOwner, itemReads }) => {
    const gate = adapter();
    const plan = gate.plan(principal, session, item)!;
    const store = {
      readDiandiNativeInputRecoveryPlan: vi.fn().mockResolvedValue(otherOwner ? { ...plan, ownerId: "other" } : plan),
      getSession: vi.fn().mockResolvedValue(session),
      getItem: vi.fn().mockResolvedValue({ ...item, content: [{ type: "text", text: "changed" }] }),
    };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      status: "replay", source_id: plan.sourceId, conversation_id: session.id, item_id: item.id,
    }));
    vi.stubGlobal("fetch", fetch);
    await expect(gate.recover(store, "a".repeat(64))).rejects.toThrow("Native chat recovery did not verify");
    expect(store.getItem).toHaveBeenCalledTimes(itemReads);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("settles only a matching applied receipt and holds the original key and scope through dispatch", async () => {
    const gate = adapter();
    const plan = gate.plan(principal, session, item)!;
    const claim = { ...plan, attempts: 2 };
    const store = {
      claimDiandiNativeInput: vi.fn().mockResolvedValueOnce(claim).mockResolvedValue(undefined),
      getSession: vi.fn().mockResolvedValue(session),
      getItem: vi.fn().mockResolvedValue(item),
      settleDiandiNativeInput: vi.fn().mockResolvedValue(undefined),
    };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ status: "active" })).mockResolvedValueOnce(Response.json({
      status: "applied", source_id: plan.sourceId, source_version: 1, operation_id: "native-operation",
    }));
    vi.stubGlobal("fetch", fetch);
    const worker = gate.start(store, vi.fn());
    try {
      await vi.waitFor(() => {
        expect(store.settleDiandiNativeInput).toHaveBeenCalledWith(claim, { state: "applied", operationId: "native-operation" });
      });
      expect(fetch).toHaveBeenNthCalledWith(1, new URL("/v1/native-chat:check", config.origin), expect.objectContaining({
        body: JSON.stringify({ source_system_id: config.sourceSystemId, conversation_id: session.id }),
      }));
      expect(fetch).toHaveBeenNthCalledWith(2, new URL("/v1/sources:upsert", config.origin), expect.objectContaining({
        body: verifyDiandiNativeInputBody(plan, item),
        headers: expect.objectContaining({
          "idempotency-key": plan.idempotencyKey, "x-diandi-expected-owner": ownerId, "x-diandi-expected-tenant": tenantId,
        }),
      }));
    } finally {
      await worker.stop();
    }
  });

  it.each([
    { status: 200, gate: "suppressed", checksItem: false, state: "suppressed" },
    { status: 404, gate: undefined, checksItem: false, state: "suppressed" },
    { status: 503, gate: undefined, checksItem: false, state: undefined },
    { status: 200, gate: "active", checksItem: true, state: "suppressed" },
  ])("keeps the previously pending payload local with preflight $status $gate", async ({ status, gate: gateStatus, checksItem, state }) => {
    const gate = adapter();
    const claim = { ...gate.plan(principal, session, item)!, attempts: 1 };
    const store = {
      claimDiandiNativeInput: vi.fn().mockResolvedValueOnce(claim).mockResolvedValue(undefined),
      getSession: vi.fn().mockResolvedValue(session),
      getItem: vi.fn().mockResolvedValue(null),
      settleDiandiNativeInput: vi.fn().mockResolvedValue(undefined),
    };
    const fetch = vi.fn().mockResolvedValue(Response.json(gateStatus ? { status: gateStatus } : {}, { status }));
    vi.stubGlobal("fetch", fetch);
    const retry = vi.fn();
    const worker = gate.start(store, retry);
    try {
      if (state) await vi.waitFor(() => expect(store.settleDiandiNativeInput).toHaveBeenCalledWith(claim, { state }));
      else {
        await vi.waitFor(() => expect(retry).toHaveBeenCalled());
        expect(store.settleDiandiNativeInput).not.toHaveBeenCalled();
      }
      expect(store.getItem).toHaveBeenCalledTimes(checksItem ? 1 : 0);
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      await worker.stop();
    }
  });

  it("requires matching durable deletion confirmation and reuses the exact event after a temporary failure", async () => {
    const gate = adapter();
    const signal = new AbortController().signal;
    expect(gate.deletion({ ...principal, userId: "another" }, session, signal, false)).toBeUndefined();
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(async (_url, request: RequestInit) => {
        const body = JSON.parse(String(request.body));
        return Response.json({ control_event_id: body.control_event_id, operation_id: "control-op",
          control_generation: 2, local_enforced: true });
      });
    vi.stubGlobal("fetch", fetch);
    await expect(gate.deletion(principal, session, signal, false)?.confirm()).rejects.toMatchObject({ status: 503 });
    await gate.deletion(principal, session, signal, false)?.confirm();
    const first = fetch.mock.calls[0]![1] as RequestInit;
    const second = fetch.mock.calls[1]![1] as RequestInit;
    expect(second.body).toBe(first.body);
    expect(second.headers).toEqual(first.headers);
    const body = JSON.parse(String(first.body));
    expect(first.headers).toMatchObject({ authorization: `Bearer ${config.accounts[0]?.controlToken}`,
      "idempotency-key": body.control_event_id, "x-diandi-expected-owner": ownerId });
    expect(body).toEqual({ control_event_id: expect.stringMatching(/^native-delete-[a-f0-9]{64}$/),
      control_position: body.control_event_id, control_generation: 2, control_kind: "deleted",
      conversation_id: session.id, source_system_id: config.sourceSystemId });
    await gate.deletion(principal, session, signal, true)?.confirm();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("replays the authorized deleted pages and refuses startup when the control is unavailable", async () => {
    const otherId = "sess_10000000-0000-7000-8000-000000000002";
    const otherSystemConversation = `${session.id}.external`;
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({
      conversation_ids: [session.id, otherSystemConversation], next_after_conversation_id: otherSystemConversation,
    })).mockResolvedValueOnce(Response.json({ conversation_ids: [otherId] }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", fetch);
    const gate = adapter();
    const store = { getSessionLifecycle: vi.fn().mockResolvedValueOnce({ session }).mockResolvedValueOnce(null) };
    const restore = vi.fn().mockResolvedValue(undefined);
    await gate.restoreDeleted(store, restore);
    expect(store.getSessionLifecycle.mock.calls).toEqual([[tenantId, ownerId, session.id], [tenantId, ownerId, otherId]]);
    expect(restore.mock.calls).toEqual([[principal, session.id]]);
    expect(fetch).toHaveBeenNthCalledWith(2, new URL("/v1/native-chat:deleted", config.origin), expect.objectContaining({
      body: JSON.stringify({ source_system_id: config.sourceSystemId, after_conversation_id: otherSystemConversation }),
    }));
    await expect(gate.restoreDeleted(store, restore)).rejects.toMatchObject({ status: 503 });
  });
});
