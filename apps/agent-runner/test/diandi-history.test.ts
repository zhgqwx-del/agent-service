import { createHash, createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Session } from "@agent-service/protocol";
import { MemorySessionStore } from "@agent-service/store";
import { createDiandiHistoryAdapter } from "../src/diandi-history.js";

const signingKey = "84".repeat(32);
const tenantId = "diandi-test";
const userId = "signed-owner";
const sessionId = "sess_history";
const turnId = "turn_history";
const agentId = "agt_history";
const entityId = "self-entity";
const feedbackKey = "diandi-feedback-signed";
const sourceId = "source-current";
const sourceGroupId = "group-current";
const session = { id: sessionId, agentId, agentVersion: 1, tenantId, userId, metadata: {} } as Session;
const config = {
  origin: "http://127.0.0.1:8768", tenantId, agentId, agentVersion: 1, signingKey,
  accounts: [{ ownerId: userId, entityId, token: "synthetic-adapter-grant" }],
};
const signature = createHmac("sha256", Buffer.from(signingKey, "hex"))
  .update(JSON.stringify([tenantId, userId, sessionId, feedbackKey, entityId, sourceId, sourceGroupId])).digest("hex");
const signed = { diandiFeedbackKey: feedbackKey, diandiHistory: { entityId, sourceId, sourceGroupId, signature } };
const adapter = () => createDiandiHistoryAdapter(JSON.stringify(config), { host: "127.0.0.1", production: false })!;

afterEach(() => vi.unstubAllGlobals());

describe("DIANDI-003 trusted history adapter", () => {
  it("binds a RecordService signature to the runtime owner, session, version and operation", () => {
    const gate = adapter();
    const owner = { tenantId, userId };
    expect(gate.authorize(owner, session, signed, feedbackKey).publicMetadata).toEqual({
      diandiFeedbackKey: feedbackKey, diandiHistory: true,
    });
    expect(() => gate.authorize({ tenantId, userId: "other" }, session, signed, feedbackKey)).toThrow();
    expect(() => gate.authorize(owner, { ...session, agentVersion: 2 }, signed, feedbackKey)).toThrow();
    expect(() => gate.authorize(owner, { ...session, id: "sess_other" }, signed, feedbackKey)).toThrow();
    expect(() => gate.authorize(owner, session, signed, "another-operation")).toThrow();
    expect(() => createDiandiHistoryAdapter(JSON.stringify(config), { host: "0.0.0.0", production: false })).toThrow();
    expect(() => createDiandiHistoryAdapter(JSON.stringify(config), { host: "127.0.0.1", production: true })).toThrow();
  });

  it("preserves the hashed evidence string and fails closed on wrong or unverifiable bundles", async () => {
    const owner = { tenantId, userId };
    const gate = adapter();
    const authority = gate.authorize(owner, session, signed, feedbackKey);
    const canonical = JSON.stringify({ purpose: "respond_to_record", items: [], gaps: [] });
    const evidence = {
      bundle_id: "bun_ready", bundle_kind: "context", bundle_hash: "sha256:" + createHash("sha256").update(canonical).digest("hex"),
      canonical_injection: canonical, expires_at: new Date(Date.now() + 60_000).toISOString(),
    };
    const responses = [
      Response.json(evidence),
      Response.json({ ...evidence, canonical_injection: canonical + " " }),
      Response.json({ results: [{ bundle_id: "bun_ready", status: "valid" }] }),
      Response.json({ results: [{ bundle_id: "bun_other", status: "valid" }] }),
    ];
    const fetch = vi.fn(async (_: URL, __?: RequestInit) => responses.shift()!);
    vi.stubGlobal("fetch", fetch);
    await expect(authority.prepare(turnId, new AbortController().signal)).resolves.toEqual({ bundleId: "bun_ready", canonicalInjection: canonical });
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      turn_ref: { session_id: sessionId, turn_id: turnId }, time_basis: "recorded_at",
      current_input: { source_id: sourceId, source_group_id: sourceGroupId },
    });
    await expect(authority.prepare(turnId, new AbortController().signal)).rejects.toThrow("Protected history");
    await expect(gate.validate(owner, session, "bun_ready")).resolves.toBe(true);
    await expect(gate.validate(owner, session, "bun_ready")).resolves.toBe(false);
    await expect(gate.validate({ tenantId, userId: "other" }, session, "bun_ready")).resolves.toBe(false);
    expect(fetch).toHaveBeenCalledTimes(4);
    for (const [, request] of fetch.mock.calls) {
      const headers = new Headers(request?.headers);
      expect(headers.get("x-diandi-expected-tenant")).toBe(owner.tenantId);
      expect(headers.get("x-diandi-expected-owner")).toBe(owner.userId);
    }
  });

  it("forwards the signed query and time basis only after checking their signature", async () => {
    const owner = { tenantId, userId };
    const gate = adapter();
    const historyQuery = { text: "查一下2028年2月29日的白水记录", timeBasis: "occurred" };
    function descriptor(query: typeof historyQuery) {
      const signature = createHmac("sha256", Buffer.from(signingKey, "hex"))
        .update(JSON.stringify([tenantId, userId, sessionId, feedbackKey, entityId, sourceId, sourceGroupId, query.text, query.timeBasis]))
        .digest("hex");
      return { ...signed, diandiHistory: { entityId, sourceId, sourceGroupId, signature, historyQuery: query } };
    }
    const input = descriptor(historyQuery);
    for (const query of [{ ...historyQuery, text: "找另一条" }, { ...historyQuery, timeBasis: "recorded_at" }]) {
      expect(() => gate.authorize(owner, session, {
        ...input, diandiHistory: { ...input.diandiHistory, historyQuery: query },
      }, feedbackKey)).toThrow();
    }
    expect(() => gate.authorize(owner, session, {
      ...signed, diandiHistory: { ...signed.diandiHistory, historyQuery },
    }, feedbackKey)).toThrow();
    expect(() => gate.authorize(owner, session, descriptor({ ...historyQuery, text: "水".repeat(1_366) }), feedbackKey)).toThrow();

    const authority = gate.authorize(owner, session, input, feedbackKey);
    expect(authority.publicMetadata).toEqual({ diandiFeedbackKey: feedbackKey, diandiHistory: true });
    const canonical = JSON.stringify({ purpose: "respond_to_record", items: [], gaps: [] });
    const fetch = vi.fn(async (_: URL, __?: RequestInit) => Response.json({
      bundle_id: "bun_query", bundle_kind: "context", bundle_hash: "sha256:" + createHash("sha256").update(canonical).digest("hex"),
      canonical_injection: canonical, expires_at: new Date(Date.now() + 60_000).toISOString(),
    }));
    vi.stubGlobal("fetch", fetch);
    await authority.prepare(turnId, new AbortController().signal);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({
      time_basis: "occurred", current_input: { source_id: sourceId, source_group_id: sourceGroupId, text: historyQuery.text },
    });
  });

  it("only admits an actual numeric loopback model destination", () => {
    const authority = adapter().authorize({ tenantId, userId }, session, signed, feedbackKey);
    expect(() => authority.assertDestination(new Request("http://127.0.0.1:8769/chat"))).not.toThrow();
    expect(() => authority.assertDestination(new URL("http://[::1]:8769/chat"))).not.toThrow();
    expect(() => authority.assertDestination(new URL("https://vendor.example/chat"))).toThrow();
    expect(() => authority.assertDestination("http://localhost:8769/chat")).toThrow();
  });
});

it("clears a restored host snapshot using the independently acknowledged sequence", async () => {
  const store = new MemorySessionStore();
  vi.spyOn(store, "listProtectedEvidenceSessions").mockResolvedValue({
    data: [{ sessionId, turnId }], nextCursor: null,
  });
  const clear = vi.spyOn(store, "clearProtectedEvidence").mockResolvedValue({
    throughSeq: 4, hostSessionRevision: 1, resetAt: new Date().toISOString(),
  });
  const fetch = vi.fn(async (_url: URL, _request?: RequestInit) => Response.json({
    changes: [], last_acked_change_seq: 4,
  }));
  vi.stubGlobal("fetch", fetch);
  const gate = createDiandiHistoryAdapter(JSON.stringify({
    ...config, accounts: [{ ...config.accounts[0], cleanupToken: "synthetic-cleanup-grant" }],
  }), { host: "127.0.0.1", production: false })!;
  const settle = vi.fn(async () => true);
  const worker = gate.startCleanup(store, settle)!;
  try {
    await vi.waitFor(() => expect(clear).toHaveBeenCalledWith(expect.objectContaining({ sessionId, turnId, throughSeq: 4 })));
    expect(settle).toHaveBeenCalled();
    expect(fetch.mock.calls.every(([, request]) => request?.method === "GET")).toBe(true);
  } finally { await worker.stop(); }
});
