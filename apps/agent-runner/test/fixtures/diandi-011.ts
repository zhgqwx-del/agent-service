import { fork } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { newId } from "@agent-service/core";
import { Item, Session, Turn } from "@agent-service/protocol";
import { expect, vi } from "vitest";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";
import type { makeNativeHostBackup } from "./diandi-012.js";
import { verifyNativeDerivation } from "./diandi-013.js";
import { verifyNativeCorrectionRecovery } from "./diandi-015.js";
import { assertMemoryWorkerRoles, memoryWorkerEnvironment, type MemoryWorkerRoles } from "./diandi-worker-profile.js";

type NativeJournalRow = {
  item_id: string; session_id: string; tenant_id: string; owner_id: string; source_system_id: string;
  source_id: string; source_group_id: string; idempotency_key: string; payload_sha256: string;
  state: string; attempts: number; memory_operation_id: string | null;
};

export type NativeChatHost = {
  stop(): Promise<void>;
  restart(): Promise<void>;
  restartForRecovery?(checkpoint: string): Promise<void>;
  crash(): Promise<void>;
  inspect(sessionId: string): Promise<{ items: unknown[]; journal: NativeJournalRow[] }>;
  rejectJournalInsert(work: () => Promise<void>): Promise<void>;
};

type Receipt = { status: string; operation_id: string; source_id: string; source_version: number };
export type NativeChatDelivery = { key: string; bytes: string; document: Record<string, unknown>; receipt?: Receipt };
type Delivery = NativeChatDelivery;
type MemoryCheckpoint = { kind: string; url?: string; nativeCheckpoint?: string; roles?: MemoryWorkerRoles;
  snapshot?: { bytes: number; sha256: string; files: number } };
type RestoreScope = {
  kind: "deleted" | "access_revoked"; sessionId: string; liveText: string; pendingText: string;
  applied: Delivery; pending: Delivery; pendingItemId: string;
};

export async function createNativeChatFixture(owner: RecordRuntimeFixture["owner"], host: NativeChatHost,
  backup?: ReturnType<typeof makeNativeHostBackup>, derivation = false, correctionRecovery = false) {
  const native = { agentId: newId("agt"), sourceSystemId: "diandi-agent-native", token: randomBytes(24).toString("hex"),
    reader: randomBytes(24).toString("hex"), controlToken: randomBytes(24).toString("hex"),
    ...(derivation ? { evidenceToken: randomBytes(24).toString("hex") } : {}) };
  const entityId = "person-a";
  let mode: "offline" | "drop-ack" | "holding" | "healthy" = "offline";
  const attempts: Delivery[] = [];
  const forwarded: Delivery[] = [];
  const recovered: Delivery[] = [];
  const held = new Set<string>();
  let controlUnavailable = false;
  const controlResponses: Array<{ status: number; errorCode?: string }> = [];
  let heldEvidence: { captured(status: number): void; released: Promise<void> } | undefined;
  const holdNextEvidence = () => {
    if (heldEvidence) throw new Error("An evidence response is already held");
    const captured = Promise.withResolvers<number>();
    const release = Promise.withResolvers<void>();
    const hold = { captured: captured.resolve, released: release.promise };
    heldEvidence = hold;
    return { captured: captured.promise, release() {
      if (heldEvidence === hold) heldEvidence = undefined;
      release.resolve();
    } };
  };
  let heldRecovery: { captured(delivery: Delivery): void; released: Promise<void> } | undefined;
  const holdNextRecovery = () => {
    if (heldRecovery) throw new Error("A native recovery request is already held");
    const captured = Promise.withResolvers<Delivery>();
    const release = Promise.withResolvers<void>();
    const hold = { captured: captured.resolve, released: release.promise };
    heldRecovery = hold;
    return { captured: captured.promise, release() {
      if (heldRecovery === hold) heldRecovery = undefined;
      release.resolve();
    } };
  };
  const paths = ["/v1/sources:upsert", "/v1/native-chat:check", "/v1/native-chat:control", "/v1/native-chat:deleted"];
  if (derivation) paths.push("/v1/native-chat:evidence");
  if (correctionRecovery) paths.push("/v1/native-chat:recovery-next");
  let memoryUrl: string | undefined;
  let relayError: unknown;
  const relay = createServer(async (request, response) => {
    try {
      const path = request.url;
      if (!path || !paths.includes(path)) throw new Error("Unexpected native preview request path");
      expect(request.method).toBe("POST");
      const controls = path === "/v1/native-chat:control" || path === "/v1/native-chat:deleted";
      const token = path === "/v1/native-chat:evidence" ? native.evidenceToken : controls ? native.controlToken : native.token;
      if (!token) throw new Error("Native evidence fixture scope is not configured");
      expect(request.headers.authorization === `Bearer ${token}`).toBe(true);
      expect(request.headers["x-diandi-expected-tenant"]).toBe(owner.tenantId);
      expect(request.headers["x-diandi-expected-owner"]).toBe(owner.userId);
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks).toString("utf8");
      const parsed = JSON.parse(bytes) as Record<string, unknown>;
      const key = request.headers["idempotency-key"];
      const checkpoint = request.headers["x-diandi-recovery-checkpoint"];
      const dispatch = path === "/v1/sources:upsert";
      const recovery = typeof checkpoint === "string";
      if (recovery) expect(correctionRecovery && /^[0-9a-f]{64}$/.test(checkpoint)).toBe(true);
      if (dispatch) expect(typeof key === "string" && key.length > 0).toBe(true);
      const attempt = { key: key as string, bytes, document: parsed };
      if (dispatch && !recovery) attempts.push(attempt);
      if (path === "/v1/native-chat:control" && controlUnavailable) {
        controlResponses.push({ status: 503, errorCode: "FIXTURE_CONTROL_UNAVAILABLE" });
        response.writeHead(503, { "content-type": "application/json" }).end('{"error":{"code":"FIXTURE_CONTROL_UNAVAILABLE"}}');
        return;
      }
      if (dispatch && !recovery && (mode === "offline" || mode === "holding" || held.has((parsed.content as { text: string }).text))) {
        response.writeHead(503, { "content-type": "application/json" }).end('{"error":{"code":"FIXTURE_UNREACHABLE"}}');
        return;
      }
      const drop = dispatch && !recovery && mode === "drop-ack";
      if (drop) mode = "holding";
      if (dispatch && recovery && heldRecovery) {
        const hold = heldRecovery;
        heldRecovery = undefined;
        hold.captured(attempt);
        await hold.released;
      }
      if (!memoryUrl) throw new Error("The native Memory fixture has not published its loopback address");
      const upstream = await fetch(`${memoryUrl}${path}`, { method: "POST", headers: {
        authorization: `Bearer ${token}`, "content-type": "application/json",
        ...(typeof key === "string" ? { "idempotency-key": key } : {}),
        ...(recovery ? { "x-diandi-recovery-checkpoint": checkpoint } : {}),
        "x-diandi-expected-tenant": owner.tenantId, "x-diandi-expected-owner": owner.userId,
      }, body: bytes, signal: AbortSignal.timeout(4_000) });
      const reply = await upstream.text();
      if (path === "/v1/native-chat:evidence" && heldEvidence) {
        const hold = heldEvidence;
        heldEvidence = undefined;
        hold.captured(upstream.status);
        await hold.released;
      }
      if (path === "/v1/native-chat:control") {
        const result = JSON.parse(reply) as { error?: { code?: string } };
        controlResponses.push({ status: upstream.status, ...(result.error?.code ? { errorCode: result.error.code } : {}) });
      }
      if (!dispatch) { response.writeHead(upstream.status, { "content-type": "application/json" }).end(reply); return; }
      expect(upstream.status).toBe(200);
      const { request_id: _requestId, server_time: _serverTime, ...receipt } = JSON.parse(reply) as
        Receipt & { request_id: string; server_time: string };
      expect(receipt).toMatchObject({ status: "applied", source_id: attempt.document.source_id, source_version: 1,
        operation_id: expect.any(String) });
      (recovery ? recovered : forwarded).push({ ...attempt, receipt });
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
      accounts: [{ ownerId: owner.userId, entityId, token: native.token, controlToken: native.controlToken,
        ...(native.evidenceToken ? { evidenceToken: native.evidenceToken } : {}) }] }),
    async close() {
      relay.closeAllConnections();
      await new Promise<void>((resolve, reject) => relay.close(error => error ? reject(error) : resolve()));
    },
    async verify(scope: RecordRuntimeFixture, enable: () => void) {
      const { connection, vendor } = scope;
      const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
      if (!databaseUrl) throw new Error("Expected an isolated local PostgreSQL fixture");
      const scenario = correctionRecovery ? "diandi-015" : derivation ? "diandi-013" : backup ? "diandi-012" : "diandi-011";
      const workerEnvironment = memoryWorkerEnvironment(scenario === "diandi-012" || scenario === "diandi-015");
      const child = fork(new URL(`../../../../../mem-you-service/apps/record-service/test/${scenario}.ts`, import.meta.url), [], {
        silent: true, execArgv: [], env: { RECORD_TEST_DATABASE_URL: databaseUrl, DIANDI_TEST_NATIVE_JSON: JSON.stringify(native),
          ...workerEnvironment,
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
          ...(process.env.D4_POSTGRES_BIN ? { D4_POSTGRES_BIN: process.env.D4_POSTGRES_BIN } : {}) },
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
        if (message.url && workerEnvironment.MEMORY_FIXTURE_ORDERED_WORKER) {
          expect(message.roles).toBeDefined();
          assertMemoryWorkerRoles(message.roles!);
          console.log(`${scenario.toUpperCase()} Memory ${kind} roles ` + JSON.stringify(message.roles));
        }
        return message;
      }, { timeout: correctionRecovery ? 55_000 : 32_000 });

      const request = async (path: string, ownerId: string, body?: object, key?: string, method = body ? "POST" : "GET") => {
        const response = await fetch(connection.baseUrl + path, { method,
          headers: { authorization: `Bearer ${connection.serviceApiKey}`, "x-user-id": ownerId,
            ...(body ? { "content-type": "application/json" } : {}), ...(key ? { "idempotency-key": key } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: AbortSignal.any([connection.signal, AbortSignal.timeout(4_000)]),
        });
        return { status: response.status, headers: response.headers,
          body: response.status === 204 ? {} : await response.json() as { turn?: unknown; data?: unknown[];
            error?: { code?: string; message?: string } } };
      };
      const createSession = async (ownerId: string) => {
        const opened = await request("/v1/sessions", ownerId, { agentId: scope.agent.id, agentVersion: scope.agent.version });
        expect(opened.status).toBe(201);
        const session = Session.parse(opened.body);
        expect(session.userId).toBe(ownerId);
        scope.trackSession(session.id);
        return session;
      };
      const chat = async (ownerId: string, text: string, key: string, existing?: ReturnType<typeof Session.parse>) => {
        const session = existing ?? await createSession(ownerId);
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
        const currentUser = userItems.filter(item => item.turnId === turn.id);
        expect(currentUser).toHaveLength(1);
        expect(currentUser[0]!.content).toEqual(body.input);
        expect(items.filter(item => item.type === "agentMessage" && item.turnId === turn.id)).toHaveLength(1);
        return { session, item: currentUser[0]!, turn, replay: () => request(path, ownerId, body, key) };
      };

      function pointToMemory(url: string | undefined) {
        const local = new URL(url ?? "");
        expect(local.protocol).toBe("http:");
        expect(local.hostname).toBe("127.0.0.1");
        expect(local.origin).toBe(url);
        memoryUrl = local.origin;
      }

      async function verifyLifecycle(restore: NonNullable<typeof backup>) {
        await host.stop();
        enable();
        mode = "healthy";
        await host.restart();
        vendor.script(...Array.from({ length: 6 }, () => ({ text: "合成联测回复。" })));
        const payloadFor = (itemId: string, deliveries: Delivery[]) => deliveries.find(delivery => {
          const origin = delivery.document.origin_ref as { item_id: string };
          return origin.item_id === itemId;
        });
        const cases: RestoreScope[] = [];
        for (const kind of ["deleted", "access_revoked"] as const) {
          const liveText = `预先成功接收的合成聊天 ${kind}`;
          const live = await chat(owner.userId, liveText, `live-${kind}`);
          const applied = await vi.waitFor(async () => {
            check();
            const row = (await host.inspect(live.session.id)).journal.find(item => item.item_id === live.item.id);
            expect(row?.state).toBe("applied");
            expect(payloadFor(live.item.id, forwarded)?.receipt?.operation_id).toBe(row!.memory_operation_id);
            return payloadFor(live.item.id, forwarded)!;
          });
          const pendingText = `备份时未送达的合成聊天 ${kind}`;
          held.add(pendingText);
          const cold = await chat(owner.userId, pendingText, `pending-${kind}`, live.session);
          const pending = await vi.waitFor(async () => {
            check();
            const row = (await host.inspect(live.session.id)).journal.find(item => item.item_id === cold.item.id);
            expect(row?.state).toBe("pending");
            const occurrence = payloadFor(cold.item.id, attempts);
            expect(occurrence?.key).toBe(row!.idempotency_key);
            expect(payloadFor(cold.item.id, forwarded)).toBeUndefined();
            return occurrence!;
          }, { timeout: 12_000 });
          cases.push({ kind, sessionId: live.session.id, liveText, pendingText, applied, pending,
            pendingItemId: cold.item.id });
        }
        const scopedSessions = cases.map(entry => entry.sessionId);
        const oldHostBackup = await restore.take(scopedSessions, cases.map(entry => entry.pendingItemId));
        child.send({ kind: "backup", cases });
        const backedUp = await checkpoint("backed-up");
        pointToMemory(backedUp.url);
        expect(backedUp.snapshot?.sha256).toMatch(/^[a-f0-9]{64}$/);
        expect(backedUp.snapshot?.bytes).toBeGreaterThan(0);

        const deleted = cases.find(entry => entry.kind === "deleted")!;
        const revoked = cases.find(entry => entry.kind === "access_revoked")!;
        const wrongOwner = await request(`/v1/sessions/${deleted.sessionId}`, "owner-b", undefined, undefined, "DELETE");
        expect(wrongOwner.status).toBe(404);
        controlUnavailable = true;
        try {
          const unavailable = await request(`/v1/sessions/${deleted.sessionId}`, owner.userId, undefined, undefined, "DELETE");
          check();
          expect(unavailable.status, JSON.stringify({ publicError: unavailable.body.error, controlResponses })).toBe(503);
          expect(controlResponses).toEqual([{ status: 503, errorCode: "FIXTURE_CONTROL_UNAVAILABLE" }]);
          expect((await request(`/v1/sessions/${deleted.sessionId}/items`, owner.userId)).status).toBe(200);
        } finally { controlUnavailable = false; }
        child.send({ kind: "prove-open" });
        await checkpoint("still-open");
        const deletion = await request(`/v1/sessions/${deleted.sessionId}`, owner.userId, undefined, undefined, "DELETE");
        check();
        expect(deletion.status, JSON.stringify({ publicError: deletion.body.error, controlResponses })).toBe(204);
        expect(controlResponses).toEqual([{ status: 503, errorCode: "FIXTURE_CONTROL_UNAVAILABLE" }, { status: 200 }]);
        child.send({ kind: "revoke" });
        await checkpoint("controlled");

        await host.crash();
        held.clear();
        const targetedAttempts = () => attempts.filter(delivery => {
          const origin = delivery.document.origin_ref as { conversation_id: string };
          return scopedSessions.includes(origin.conversation_id);
        }).length;
        const afterControl = targetedAttempts();

        async function assertResumed(label: string) {
          await host.restart();
          expect((await request(`/v1/sessions/${deleted.sessionId}/items`, owner.userId)).status).toBe(404);
          expect((await request(`/v1/sessions/${revoked.sessionId}/items`, owner.userId)).status).toBe(200);
          const unrelated = await chat(owner.userId, `仍可正常投递的另一合成会话 ${label}`, `unaffected-${label}`);
          await vi.waitFor(async () => {
            check();
            for (const entry of cases) {
              const row = (await host.inspect(entry.sessionId)).journal.find(item => item.item_id === entry.pendingItemId);
              expect(row?.state).toBe("suppressed");
            }
            expect((await host.inspect(unrelated.session.id)).journal[0]?.state).toBe("applied");
            expect(payloadFor(unrelated.item.id, forwarded)?.receipt?.status).toBe("applied");
          }, { timeout: 16_000 });
          expect(targetedAttempts()).toBe(afterControl);
          return payloadFor(unrelated.item.id, forwarded)!;
        }

        const restarted = await assertResumed("restart");
        child.send({ kind: "restore", unaffected: restarted });
        await host.stop();
        expect(await restore.restore()).toEqual(oldHostBackup);
        for (const entry of cases) {
          const recovered = await host.inspect(entry.sessionId);
          expect(JSON.stringify(recovered.items)).toContain(entry.pendingText);
          expect(recovered.journal.find(item => item.item_id === entry.pendingItemId)?.state).toBe("pending");
        }
        const recoveredMemory = await checkpoint("restored");
        pointToMemory(recoveredMemory.url);
        const resumed = await assertResumed("restore");
        child.send({ kind: "verify-restored", unaffected: resumed });
        await checkpoint("verified");
        console.log("DIANDI-012 native lifecycle recovery " + JSON.stringify({ mysql: oldHostBackup,
          postgres: backedUp.snapshot, targetedScopes: cases.length, unsentInputsRestored: cases.length,
          newTargetedUpsertAttempts: targetedAttempts() - afterControl, unaffectedDeliveries: 2,
          unavailableControlLeftSessionOpen: true, missingOrWrongRecoveryProofRejected: true }));
      }

      let verified = false;
      try {
        const { url } = await checkpoint("ready");
        pointToMemory(url);

        if (correctionRecovery) {
          await verifyNativeCorrectionRecovery({
            host, scope, enable, request, chat, check, attempts, forwarded, recovered,
            setMode: value => { mode = value; }, setInputHeld: (value, state) => { if (state) held.add(value); else held.delete(value); },
            send: message => { child.send(message); }, checkpoint, pointToMemory, holdNextRecovery,
          });
          expect(await closed, diagnostic).toBe(0);
          verified = true;
          return;
        }

        if (derivation) {
          await verifyNativeDerivation({
            host, scope, enable, request, chat, check, attempts, forwarded,
            setMode: value => { mode = value; },
            send: message => { child.send(message); },
            checkpoint, holdNextEvidence,
          });
          expect(await closed, diagnostic).toBe(0);
          verified = true;
          return;
        }

        if (backup) {
          await verifyLifecycle(backup);
          expect(await closed, diagnostic).toBe(0);
          verified = true;
          return;
        }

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
