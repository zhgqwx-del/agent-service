import { afterEach, describe, expect, it, vi } from "vitest";
import type { Item, Session } from "@agent-service/protocol";
import { verifyDiandiNativeInputBody } from "@agent-service/store";
import { createDiandiNativeInputAdapter } from "../src/diandi-native-input.js";

const tenantId = "native-test";
const ownerId = "native-owner";
const config = {
  origin: "http://127.0.0.1:8768",
  tenantId, agentId: "agt_native", agentVersion: 1, sourceSystemId: "native-local",
  accounts: [{ ownerId, entityId: "native-self", token: "synthetic-native-input-token" }],
};
const runtime = { host: "127.0.0.1", production: false, mysqlUrl: "mysql://native@127.0.0.1:3306/native_test" };
const principal = { tenantId, userId: ownerId };
const session = {
  id: "sess_native", tenantId, userId: ownerId, agentId: config.agentId, agentVersion: config.agentVersion, metadata: {},
} as Session;
const originalText = "原始输入 600 毫升。";
const item = {
  id: "item_native", sessionId: session.id, turnId: "turn_native", seq: 2, status: "completed",
  createdAtMs: 1_797_129_600_123, completedAtMs: 1_797_129_600_123,
  type: "userMessage", content: [{ type: "text", text: originalText }],
  effectiveContent: [{ type: "text", text: "改写文本" }],
} satisfies Item;
const adapter = () => createDiandiNativeInputAdapter(JSON.stringify(config), runtime)!;

afterEach(() => vi.unstubAllGlobals());

describe("local native input journal adapter", () => {
  it("requires explicit loopback MySQL opt-in and an owned ordinary root session", () => {
    expect(createDiandiNativeInputAdapter(undefined, runtime)).toBeUndefined();
    for (const invalid of [
      { production: true }, { mysqlUrl: undefined }, { mysqlUrl: "mysql://192.0.2.1/db" }, { host: "0.0.0.0" },
    ]) {
      expect(() => createDiandiNativeInputAdapter(JSON.stringify(config), { ...runtime, ...invalid })).toThrow();
    }
    expect(() => createDiandiNativeInputAdapter(JSON.stringify({ ...config, origin: "http://192.0.2.1" }), runtime)).toThrow();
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
    const fetch = vi.fn().mockResolvedValue(Response.json({
      status: "applied", source_id: plan.sourceId, source_version: 1, operation_id: "native-operation",
    }));
    vi.stubGlobal("fetch", fetch);
    const worker = gate.start(store, vi.fn());
    try {
      await vi.waitFor(() => {
        expect(store.settleDiandiNativeInput).toHaveBeenCalledWith(claim, { state: "applied", operationId: "native-operation" });
      });
      expect(fetch).toHaveBeenCalledWith(new URL("/v1/sources:upsert", config.origin), expect.objectContaining({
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
    { readable: false, outcome: "suppressed" },
    { readable: true, outcome: "blocked" },
  ])("settles a pending entry as $outcome when its item or grant is unavailable", async ({ readable, outcome }) => {
    const gate = adapter();
    const claim = { ...gate.plan(principal, session, item)!, attempts: 1 };
    const store = {
      claimDiandiNativeInput: vi.fn().mockResolvedValueOnce(claim).mockResolvedValue(undefined),
      getSession: vi.fn().mockResolvedValue(session),
      getItem: vi.fn().mockResolvedValue(readable ? item : null),
      settleDiandiNativeInput: vi.fn().mockResolvedValue(undefined),
    };
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    vi.stubGlobal("fetch", fetch);
    const worker = gate.start(store, vi.fn());
    try {
      await vi.waitFor(() => expect(store.settleDiandiNativeInput).toHaveBeenCalledWith(claim, { state: outcome }));
      expect(fetch).toHaveBeenCalledTimes(readable ? 1 : 0);
    } finally {
      await worker.stop();
    }
  });
});
