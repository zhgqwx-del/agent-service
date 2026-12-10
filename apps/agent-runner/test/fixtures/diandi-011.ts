import { fork } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { newId } from "@agent-service/core";
import { Item, Session, Turn } from "@agent-service/protocol";
import { expect, vi } from "vitest";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

type NativeJournalRow = {
  item_id: string; session_id: string; tenant_id: string; owner_id: string; source_system_id: string;
  source_id: string; source_group_id: string; idempotency_key: string; payload_sha256: string;
  state: string; attempts: number; memory_operation_id: string | null;
};

export type NativeChatHost = {
  stop(): Promise<void>;
  restart(): Promise<void>;
  crash(): Promise<void>;
  inspect(sessionId: string): Promise<{ items: unknown[]; journal: NativeJournalRow[] }>;
  rejectJournalInsert(work: () => Promise<void>): Promise<void>;
};

type Receipt = { status: string; operation_id: string; source_id: string; source_version: number };
type Delivery = { key: string; bytes: string; document: Record<string, unknown>; receipt?: Receipt };
type MemoryCheckpoint = { kind: string; url?: string };

export async function createNativeChatFixture(owner: RecordRuntimeFixture["owner"], host: NativeChatHost) {
  const native = { agentId: newId("agt"), sourceSystemId: "diandi-agent-native", token: randomBytes(24).toString("hex"),
    reader: randomBytes(24).toString("hex") };
  const entityId = "person-a";
  let mode: "offline" | "drop-ack" | "holding" | "healthy" = "offline";
  const attempts: Delivery[] = [];
  const forwarded: Delivery[] = [];
  let memoryUrl: string | undefined;
  let relayError: unknown;
  const relay = createServer(async (request, response) => {
    try {
      const path = request.url;
      expect(path).toBe("/v1/sources:upsert");
      expect(request.method).toBe("POST");
      expect(request.headers.authorization === `Bearer ${native.token}`).toBe(true);
      expect(request.headers["x-diandi-expected-tenant"]).toBe(owner.tenantId);
      expect(request.headers["x-diandi-expected-owner"]).toBe(owner.userId);
      const key = request.headers["idempotency-key"];
      expect(typeof key === "string" && key.length > 0).toBe(true);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks).toString("utf8");
      const attempt = { key: key as string, bytes, document: JSON.parse(bytes) as Record<string, unknown> };
      attempts.push(attempt);
      if (mode === "offline" || mode === "holding") {
        response.writeHead(503, { "content-type": "application/json" }).end('{"error":{"code":"FIXTURE_UNREACHABLE"}}');
        return;
      }
      const drop = mode === "drop-ack";
      if (drop) mode = "holding";
      if (!memoryUrl) throw new Error("The native Memory fixture has not published its loopback address");
      const upstream = await fetch(`${memoryUrl}${path}`, { method: "POST", headers: {
        authorization: `Bearer ${native.token}`, "content-type": "application/json", "idempotency-key": attempt.key,
        "x-diandi-expected-tenant": owner.tenantId, "x-diandi-expected-owner": owner.userId,
      }, body: bytes, signal: AbortSignal.timeout(4_000) });
      const reply = await upstream.text();
      expect(upstream.status).toBe(200);
      const { request_id: _requestId, server_time: _serverTime, ...receipt } = JSON.parse(reply) as
        Receipt & { request_id: string; server_time: string };
      expect(receipt).toMatchObject({ status: "applied", source_id: attempt.document.source_id, source_version: 1,
        operation_id: expect.any(String) });
      forwarded.push({ ...attempt, receipt });
      if (drop) response.destroy();
      else response.writeHead(200, { "content-type": "application/json" }).end(reply);
    } catch (error) {
      relayError = error;
      response.destroy();
    }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const address = relay.address();
  if (!address || typeof address === "string") throw new Error("The native chat relay did not listen on loopback");

  return {
    agentId: native.agentId,
    config: JSON.stringify({ origin: `http://127.0.0.1:${address.port}`, tenantId: owner.tenantId,
      agentId: native.agentId, agentVersion: 1, sourceSystemId: native.sourceSystemId,
      accounts: [{ ownerId: owner.userId, entityId, token: native.token }] }),
    async close() {
      relay.closeAllConnections();
      await new Promise<void>((resolve, reject) => relay.close(error => error ? reject(error) : resolve()));
    },
    async verify(scope: RecordRuntimeFixture, enable: () => void) {
      const { connection, vendor } = scope;
      const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
      if (!databaseUrl) throw new Error("Expected an isolated local PostgreSQL fixture");
      const child = fork(new URL("../../../../../mem-you-service/apps/record-service/test/diandi-011.ts", import.meta.url), [], {
        silent: true, execArgv: [], env: { RECORD_TEST_DATABASE_URL: databaseUrl, DIANDI_TEST_NATIVE_JSON: JSON.stringify(native) },
      });
      let diagnostic = "";
      for (const stream of [child.stdout, child.stderr]) {
        stream?.setEncoding("utf8").on("data", (chunk: string) => { diagnostic = (diagnostic + chunk).slice(-5_000); });
      }
      const checkpoints: MemoryCheckpoint[] = [];
      child.on("message", (message: MemoryCheckpoint) => checkpoints.push(message));
      let startupError: unknown;
      child.once("error", error => { startupError = error; });
      const closed = new Promise<number | null>(resolve => child.once("close", resolve));
      const check = () => {
        if (relayError) throw relayError;
        if (connection.signal.aborted) throw connection.signal.reason;
        if (startupError || child.exitCode !== null || child.signalCode !== null) {
          throw new Error("Native Memory fixture exited prematurely. " + diagnostic, { cause: startupError });
        }
      };
      const checkpoint = (kind: string) => vi.waitFor(() => {
        if (!checkpoints.length) { check(); expect(checkpoints).not.toHaveLength(0); }
        const message = checkpoints.shift()!;
        expect(message.kind).toBe(kind);
        return message;
      }, { timeout: 16_000 });

      const request = async (path: string, ownerId: string, body?: object, key?: string) => {
        const response = await fetch(connection.baseUrl + path, { method: body ? "POST" : "GET",
          headers: { authorization: `Bearer ${connection.serviceApiKey}`, "x-user-id": ownerId,
            ...(body ? { "content-type": "application/json" } : {}), ...(key ? { "idempotency-key": key } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.any([connection.signal, AbortSignal.timeout(4_000)]),
        });
        return { status: response.status, headers: response.headers,
          body: await response.json() as { turn?: unknown; data?: unknown[] } };
      };
      const createSession = async (ownerId: string) => {
        const opened = await request("/v1/sessions", ownerId, { agentId: scope.agent.id, agentVersion: scope.agent.version });
        expect(opened.status).toBe(201);
        const session = Session.parse(opened.body);
        expect(session.userId).toBe(ownerId);
        scope.trackSession(session.id);
        return session;
      };
      const chat = async (ownerId: string, text: string, key: string) => {
        const session = await createSession(ownerId);
        const path = `/v1/sessions/${session.id}/turns`;
        const body = { input: [{ type: "text", text }], stream: false };
        const reply = await request(path, ownerId, body, key);
        expect(reply.status).toBe(202);
        const turn = Turn.parse(reply.body.turn);
        await vi.waitFor(async () => {
          const complete = await request(`${path}/${turn.id}`, ownerId);
          expect(complete.status).toBe(200);
          expect(Turn.parse(complete.body).status).toBe("completed");
        }, { timeout: 12_000 });
        const response = await request(`/v1/sessions/${session.id}/items`, ownerId);
        expect(response.status).toBe(200);
        if (!Array.isArray(response.body.data)) throw new Error("Native session items were not returned as an array");
        const items = response.body.data.map(value => Item.parse(value));
        const userItems = items.filter(item => item.type === "userMessage");
        expect(userItems).toHaveLength(1);
        expect(userItems[0]!.content).toEqual(body.input);
        expect(items.filter(item => item.type === "agentMessage")).toHaveLength(1);
        return { session, item: userItems[0]!, turn, replay: () => request(path, ownerId, body, key) };
      };

      let verified = false;
      try {
        const { url } = await checkpoint("ready");
        const local = new URL(url ?? "");
        expect(local.protocol).toBe("http:");
        expect(local.hostname).toBe("127.0.0.1");
        expect(local.origin).toBe(url);
        memoryUrl = local.origin;

        vendor.script(...["关闭时仍回复", "未登记账号仍回复", "正常聊天回复"].map(text => ({ text })));
        const disabled = await chat(owner.userId, "这条合成聊天提交时未启用来源采集。", "native-disabled");
        expect((await host.inspect(disabled.session.id)).journal).toEqual([]);
        expect(attempts).toHaveLength(0);
        await host.stop();
        enable();
        await host.restart();
        const other = await chat("owner-b", "这条合成聊天来自未登记账号。", "native-foreign");
        expect((await host.inspect(other.session.id)).journal).toEqual([]);

        const text = "原生聊天样例。下一行保留空格和中文：\n 青禾 二期 ☕ ";
        const { session, item, turn, replay } = await chat(owner.userId, text, "native-original");
        expect((await request(`/v1/sessions/${session.id}/items`, other.session.userId)).status).toBe(404);
        const initial = await vi.waitFor(async () => {
          check();
          const { items, journal } = await host.inspect(session.id);
          expect(items.map(value => Item.parse(value)).filter(value => value.type === "userMessage")).toEqual([item]);
          expect(journal).toHaveLength(1);
          expect(journal[0]).toMatchObject({ item_id: item.id, session_id: session.id, tenant_id: owner.tenantId,
            owner_id: owner.userId, source_system_id: native.sourceSystemId, state: "pending", attempts: expect.any(Number),
            memory_operation_id: null });
          expect(attempts.length).toBeGreaterThan(0);
          return journal[0]!;
        }, { timeout: 16_000 });
        const first = attempts[0]!;
        expect(first.key).toBe(initial.idempotency_key);
        expect(initial.payload_sha256).toBe(createHash("sha256").update(first.bytes).digest("hex"));
        expect(first.document).toMatchObject({ source_id: initial.source_id, source_group_id: initial.source_group_id,
          source_kind: "user_input", authority_kind: "user_reported", mode: "sync", domains: ["conversation.input"],
          about_entity_id: entityId, recorded_at: new Date(item.createdAtMs).toISOString(), timezone: "UTC", content: { text },
          origin_ref: { source_system_id: native.sourceSystemId, conversation_id: session.id, item_id: item.id, origin_revision: 1 },
        });
        child.send("offline");
        await checkpoint("empty");

        await host.stop();
        mode = "drop-ack";
        await host.restart();
        await vi.waitFor(() => { check(); expect(forwarded).toHaveLength(1); }, { timeout: 20_000 });
        const committed = forwarded[0]!;
        expect(committed.bytes).toBe(first.bytes);
        expect(committed.key).toBe(first.key);
        child.send(committed);
        await checkpoint("committed");
        expect((await host.inspect(session.id)).journal[0]).toMatchObject({ state: "pending", memory_operation_id: null });

        await host.crash();
        mode = "healthy";
        await host.restart();
        await vi.waitFor(async () => {
          check(); expect(forwarded).toHaveLength(2);
          const { journal } = await host.inspect(session.id);
          expect(journal).toEqual([{ ...initial, state: "applied", attempts: expect.any(Number),
            memory_operation_id: committed.receipt!.operation_id }]);
          expect(journal[0]!.attempts).toBeGreaterThan(initial.attempts);
        }, { timeout: 20_000 });
        expect(forwarded[1]).toEqual(committed);
        expect(attempts.every(attempt => attempt.bytes === first.bytes && attempt.key === first.key)).toBe(true);
        const replayed = await replay();
        expect(replayed.status).toBe(200);
        expect(replayed.headers.get("idempotency-replayed")).toBe("true");
        expect(Turn.parse(replayed.body.turn).id).toBe(turn.id);
        expect(vendor.requests).toHaveLength(3);
        expect((await host.inspect(disabled.session.id)).journal).toEqual([]);
        expect((await host.inspect(other.session.id)).journal).toEqual([]);

        const rejected = await createSession(owner.userId);
        await host.rejectJournalInsert(async () => {
          const result = await request(`/v1/sessions/${rejected.id}/turns`, owner.userId, {
            input: [{ type: "text", text: "合成写入回滚探针。" }], stream: false,
          }, "native-rollback");
          expect(result.status).toBe(500);
          expect(result.body).toMatchObject({ error: { code: "internal_error" } });
          expect(await host.inspect(rejected.id)).toEqual({ items: [], journal: [] });
          const turns = await request(`/v1/sessions/${rejected.id}/turns`, owner.userId);
          expect(turns.status).toBe(200);
          expect(turns.body.data).toEqual([]);
          expect(vendor.requests).toHaveLength(3);
        });
        child.send("retry");
        await checkpoint("verified");
        expect(await closed, diagnostic).toBe(0);
        verified = true;
      } finally {
        if (!verified && child.connected) child.send("stop", () => {});
        const terminate = setTimeout(() => child.kill("SIGTERM"), 6_000).unref();
        try { await closed; } finally { clearTimeout(terminate); }
      }
    },
  };
}
