import { fork } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { newId } from "@agent-service/core";
import { expect } from "vitest";
import type { LifecycleHost } from "./diandi-004.js";
import { startIndependentMemoryLoad } from "./diandi-mixed-load.js";
import { assertMemoryWorkerRoles, memoryWorkerEnvironment, type MemoryWorkerRoles } from "./diandi-worker-profile.js";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

const kinds = ["erase", "revoke", "correct"] as const;
type Kind = (typeof kinds)[number];
const eventTypes = { erase: "source_erased", revoke: "grant_revoked", correct: "source_revised" };
const vendorOutput = "DIANDI-019 synthetic feedback response";
const waveSize = 5;
const opaque = () => randomBytes(18).toString("hex");
const bodyRequest = (value: object) => JSON.stringify(value);

type Response = { status: number; body: Record<string, any> };
type Gate = { arrived: PromiseWithResolvers<void>; release: PromiseWithResolvers<void> };
type Observation = { marker: string; change?: { type: string; bundles: string[] }; bundleId?: string; denied?: number; ack?: number };
type Account = ReturnType<typeof account>;
type Candidate = { account: Account; sessionId: string; turnId: string; marker: string };
export type PropagationHost = LifecycleHost & {
  inspectCleanup(sessionId: string, forbiddenStrings?: readonly string[]): ReturnType<LifecycleHost["inspectCleanup"]>;
  inspectPriorInput(candidate: Candidate): Promise<boolean>;
};

function account(ownerId: string) {
  return { ownerId, entityId: ownerId + "-entity", stream: ownerId + "-stream", grantId: ownerId + "-read",
    source: ownerId + "-old", token: opaque(), cleanupToken: opaque(), importer: opaque(), eraser: opaque(), controller: opaque() };
}

async function until<T>(read: () => T | undefined | Promise<T | undefined>, budget = 6_000): Promise<T> {
  const at = performance.now() + budget;
  do {
    const current = await read();
    if (current !== undefined) return current;
    await delay(15);
  } while (performance.now() < at);
  throw new Error("DIANDI-019 did not reach the expected observation within " + budget + " ms");
}

function percentile(samples: number[], percent: number) {
  const normal = [...samples].sort((a, b) => a - b);
  return Math.round(normal[Math.ceil(normal.length * percent / 100) - 1]! * 100) / 100;
}

export async function createPropagationFixture(tenantId: string, host: PropagationHost) {
  const count = Number(process.env.DIANDI_019_SAMPLES_PER_KIND ?? 100);
  if (!Number.isSafeInteger(count) || count < 1 || count > 100) throw new Error("Use 1–100 samples per operation");
  const agentId = newId("agt");
  const signingKey = randomBytes(32).toString("hex");
  const cohorts = new Map(kinds.map(kind => [kind, Array.from({ length: count + 1 }, (_, number) =>
    account("d19-" + kind + "-" + (number + 1)))]));
  const positive = account("d19-positive");
  const mixed = process.env.DIANDI021_MIXED === "1";
  const backgroundReaders = mixed ? Array.from({ length: 10 }, (_, i) => account(`d21-background-read-${i}`)) : [];
  const backgroundWriters = mixed ? Array.from({ length: 10 }, (_, i) => account(`d21-background-write-${i}`)) : [];
  const accounts = [positive, ...[...cohorts.values()].flat(), ...backgroundReaders, ...backgroundWriters];
  const accountByOwner = new Map(accounts.map(value => [value.ownerId, value]));
  const observations = new Map<string, Observation>();
  const gates = new Map<string, Gate>();
  let memoryOrigin: string | undefined, generationId: string | undefined;
  let relayFault: unknown;
  let mixedLoad: ReturnType<typeof startIndependentMemoryLoad> | undefined;
  let controlWaveActive = false;

  const relay = createServer(async (request, response) => {
    const path = request.url ?? "";
    const url = new URL(path, "http://127.0.0.1");
    const ack = /^\/v1\/consumers\/(sess_[a-z0-9-]+):ack$/.exec(url.pathname);
    const changes = url.pathname === "/v1/changes" && request.method === "GET";
    const validate = url.pathname === "/v1/bundles:validate";
    const prepare = url.pathname === "/v1/context:prepare";
    if (!memoryOrigin || url.origin !== "http://127.0.0.1" || (!changes
      && !(request.method === "POST" && (ack || validate || prepare || url.pathname === "/v1/consumers:register")))) {
      response.writeHead(400).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const payload = bytes.length ? JSON.parse(bytes.toString("utf8")) : undefined;
      const sessionId = ack?.[1] ?? url.searchParams.get("consumer_id") ?? payload?.consumer_id;
      const seen = observations.get(sessionId);
      if (ack) {
        expect(seen?.marker).toBeTypeOf("string");
        const before = await host.inspectCleanup(ack[1]!, [seen!.marker, vendorOutput]);
        const owner = before && accountByOwner.get(before.ownerId);
        expect(before).toBeDefined();
        expect(request.headers.authorization).toBe("Bearer " + owner?.cleanupToken);
        expect(before!.throughSeq).toBeGreaterThanOrEqual(payload.through_seq);
        expect(before!.hostSessionRevision).toBe(payload.context_reset_receipt.host_session_revision);
        expect(seen?.change).toBeDefined();
        expect(payload.cleared_bundle_ids).toEqual(seen!.change!.bundles);
      }
      const headers = new Headers();
      for (const name of ["authorization", "content-type", "idempotency-key", "x-diandi-expected-tenant", "x-diandi-expected-owner"]) {
        const value = request.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      const result = await fetch(memoryOrigin + path, { method: request.method, headers,
        ...(request.method === "POST" ? { body: bytes } : {}), signal: AbortSignal.timeout(4_000), redirect: "error" });
      const text = await result.text();
      const body = JSON.parse(text);
      if (seen && prepare && result.ok) {
        expect(body.coverage.index_generation).toBe(generationId);
        const old = accountByOwner.get(String(request.headers["x-diandi-expected-owner"]));
        expect(JSON.parse(body.canonical_injection).items[0]?.source_refs).toEqual([{ source_id: old?.source, source_version: 1 }]);
        seen.bundleId = body.bundle_id;
        const gate = gates.get(sessionId);
        if (gate) {
          gate.arrived.resolve();
          await gate.release.promise;
        }
      }
      if (seen && changes && result.ok && body.changes.length > 0) {
        const change = body.changes[0];
        expect(change.bundle_ids).toEqual([seen.bundleId]);
        expect(change.requires_context_reset).toBe(true);
        expect(change.content).toBeUndefined();
        seen.change = { type: change.event_type, bundles: change.bundle_ids };
      }
      if (seen && validate && ((result.status === 403 && body.error?.code === "GRANT_REVOKED")
        || body.results?.some((entry: { status: string }) => entry.status === "invalidated")
        || body.error?.code === "CONSUMER_REVALIDATION_REQUIRED")) seen.denied ??= performance.now();
      if (seen && ack && result.ok) seen.ack ??= performance.now();
      response.writeHead(result.status, { "content-type": "application/json" }).end(text);
    } catch (error) {
      relayFault ??= error;
      response.writeHead(503).end();
    }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const bound = relay.address();
  if (!bound || typeof bound === "string") throw new Error("DIANDI-019 relay has no bound address");
  const config = JSON.stringify({
    origin: "http://127.0.0.1:" + bound.port, tenantId, agentId, agentVersion: 1, signingKey,
    accounts: accounts.map(({ ownerId, entityId, token, cleanupToken }) => ({ ownerId, entityId, token, cleanupToken })),
  });

  function releaseAll() {
    for (const gate of gates.values()) gate.release.resolve();
  }

  return {
    agentId, config, releaseAll,
    async close() {
      releaseAll();
      relay.closeAllConnections();
      await new Promise<void>((resolve, reject) => relay.close(error => error ? reject(error) : resolve()));
    },
    async verify(scope: RecordRuntimeFixture) {
      const databaseUrl = process.env.MEMORY_TEST_DATABASE_URL;
      if (!databaseUrl) throw new Error("An isolated PostgreSQL fixture is required");
      const workerEnvironment = memoryWorkerEnvironment();
      const child = fork(new URL("../../../../../mem-you-service/test/contract/diandi-019-fixture.ts", import.meta.url), [], {
        silent: true, execArgv: [], env: { MEMORY_TEST_DATABASE_URL: databaseUrl,
          ...workerEnvironment,
          ...(mixed ? { DIANDI021_MIXED: "1" } : {}),
          ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
          DIANDI_019_MEMORY_ACCOUNTS: JSON.stringify({ agentId, accounts: accounts.map(({ source: _, ...identity }) => identity) }) },
      });
      let childLog = "";
      for (const output of [child.stdout, child.stderr]) output?.setEncoding("utf8").on("data", chunk => {
        childLog = (childLog + String(chunk)).slice(-8_000);
      });
      const closed = once(child, "close");
      const readyMessage = once(child, "message", { signal: AbortSignal.timeout(15_000) });
      try {
        const [ready] = await Promise.race([readyMessage, closed.then(() => { throw new Error("Memory fixture exited before ready: " + childLog); })]);
        const peer = ready as { url: string; generationId: string } & MemoryWorkerRoles;
        const local = new URL(peer.url);
        expect(local.hostname).toBe("127.0.0.1");
        expect(local.protocol).toBe("http:");
        memoryOrigin = local.origin;
        generationId = peer.generationId;
        if (workerEnvironment.MEMORY_FIXTURE_ORDERED_WORKER) {
          const { url: _url, generationId: _generationId, ...roles } = peer;
          assertMemoryWorkerRoles(roles);
          console.log("DIANDI-020 propagation roles " + JSON.stringify(roles));
        }
        await run(scope);
      } catch (error) {
        if (relayFault && error !== relayFault) throw new AggregateError([error, relayFault], "Propagation scenario and relay assertion failed");
        throw error;
      } finally {
        releaseAll();
        scope.beforeVendorResponse(undefined);
        await mixedLoad?.stop();
        if (child.connected) child.send("stop");
        const timer = setTimeout(() => child.kill("SIGKILL"), 8_000).unref();
        try {
          const [code] = await closed;
          expect(code, childLog).toBe(0);
        } finally {
          clearTimeout(timer);
        }
      }
    },
  };

  async function run({ connection, vendor, trackSession, beforeVendorResponse }: RecordRuntimeFixture) {
    const agentCall = async (owner: Account, path: string, body?: object, key?: string): Promise<Response> => {
      const result = await fetch(connection.baseUrl + path, {
        method: body ? "POST" : "GET", redirect: "error",
        headers: { authorization: "Bearer " + connection.serviceApiKey, "x-user-id": owner.ownerId,
          ...(body ? { "content-type": "application/json" } : {}), ...(key ? { "idempotency-key": key } : {}) },
        body: body && bodyRequest(body), signal: AbortSignal.any([connection.signal, AbortSignal.timeout(5_000)]),
      });
      return { status: result.status, body: await result.json() as Response["body"] };
    };
    const memory = async (owner: Account, path: string, token: string, body?: object, key?: string): Promise<Response> => {
      const result = await fetch(memoryOrigin + path, {
        method: body ? "POST" : "GET", redirect: "error",
        headers: { authorization: "Bearer " + token, "x-diandi-expected-tenant": tenantId, "x-diandi-expected-owner": owner.ownerId,
          ...(body ? { "content-type": "application/json" } : {}), ...(key ? { "idempotency-key": key } : {}) },
        body: body && bodyRequest(body), signal: AbortSignal.any([connection.signal, AbortSignal.timeout(5_000)]),
      });
      return { status: result.status, body: await result.json() as Response["body"] };
    };
    async function importVersion(owner: Account, version: number) {
      const event = owner.ownerId + "-event-" + version;
      const put = await memory(owner, "/v1/sources:upsert", owner.importer, {
        mode: "ordered_import", source_kind: "external_record", authority_kind: "external_committed", lifecycle: "active",
        source_id: owner.source, source_group_id: owner.source, about_entity_id: owner.entityId, domains: ["hydration"],
        timezone: "UTC", occurred: { occurred_from: "2026-01-01T13:31:00Z", time_precision: "minute",
          timezone: "UTC", basis: "external_record" },
        content: { text: "本机并发失效传播的合成饮水记录。", structured: { schema_id: "hydration.beverage",
          schema_version: 1, data: { value: version === 1 ? "631" : "437", unit: "ml", beverage_kind: "water" } } },
        external_record_ref: { system_id: "diandi-019-records", record_id: owner.source, external_version: String(version) },
        upstream_change: { stream_id: owner.stream, stream_seq: version, event_id: event },
      }, event);
      expect(put.status, JSON.stringify(put.body)).toBe(202);
      await until(async () => {
        const op = await memory(owner, "/v1/operations/" + put.body.operation_id, owner.importer);
        expect(op.status, JSON.stringify(op.body)).toBe(200);
        if (op.body.status !== "applied") return;
        expect(op.body.source_version).toBe(version);
        return true;
      });
    }
    async function startCandidate(owner: Account, hold: boolean, label = "candidate") {
      const created = await agentCall(owner, "/v1/sessions", { agentId, agentVersion: 1 });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const sessionId = created.body.id as string;
      trackSession(sessionId, owner.ownerId);
      if (hold) gates.set(sessionId, { arrived: Promise.withResolvers(), release: Promise.withResolvers() });
      const key = owner.ownerId + "-feedback-" + label;
      const sourceId = owner.ownerId + "-current";
      const signature = createHmac("sha256", Buffer.from(signingKey, "hex"))
        .update(JSON.stringify([tenantId, owner.ownerId, sessionId, key, owner.entityId, sourceId, sourceId])).digest("hex");
      const marker = owner.ownerId + "-" + label + "-" + sessionId;
      observations.set(sessionId, { marker });
      const accepted = await agentCall(owner, "/v1/sessions/" + sessionId + "/turns", {
        input: [{ type: "text", text: marker }], stream: false, busyPolicy: "reject",
        metadata: { diandiFeedbackKey: key, diandiHistory: { entityId: owner.entityId, sourceId, sourceGroupId: sourceId, signature } },
      }, key);
      expect(accepted.status, JSON.stringify(accepted.body)).toBe(202);
      return { account: owner, sessionId, turnId: accepted.body.turn.id as string, marker };
    }
    async function turn(candidate: Candidate) {
      const result = await agentCall(candidate.account, "/v1/sessions/" + candidate.sessionId + "/turns/" + candidate.turnId);
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(JSON.stringify(result.body)).not.toContain(vendorOutput);
      return result.body.status as string;
    }
    async function control(kind: Kind, candidate: Candidate) {
      const owner = candidate.account;
      if (kind === "correct") return importVersion(owner, 2);
      const result = kind === "erase"
        ? await memory(owner, "/v1/forget", owner.eraser, { mode: "erase", reason_code: "user_requested",
          targets: { source_ids: [owner.source] } }, owner.ownerId + "-erase")
        : await memory(owner, "/v1/access:apply", owner.controller, { grant_id: owner.grantId, expected_policy_epoch: 1, status: "revoked" },
          owner.ownerId + "-revoke");
      expect(result.status, JSON.stringify(result.body)).toBe(200);
      expect(result.body.local_enforced).toBe(true);
    }
    const hits = (candidate: Candidate) => vendor.requests.filter(entry => JSON.stringify(entry.body).includes(candidate.marker));
    // Both positive controls and the protected candidates receive the same deterministic reply.
    // Allow for all in-flight calls to consume a queued reply before their output is blocked.
    vendor.script(...Array.from({ length: 2 + 2 * kinds.length }, () => ({ text: vendorOutput })));
    async function verifyUnaffected(label: string) {
      const sample = await startCandidate(positive, false, label);
      await until(async () => await turn(sample) === "completed" ? true : undefined);
      expect(hits(sample), label + " FakeVendor request").toHaveLength(1);
      expect(JSON.stringify(hits(sample)[0]?.body)).toContain(positive.source);
      const items = await agentCall(positive, "/v1/sessions/" + sample.sessionId + "/items?limit=25");
      expect(items.status, label + " item read").toBe(200);
      expect(JSON.stringify(items.body)).toContain(vendorOutput);
    }
    await importVersion(positive, 1);
    await verifyUnaffected("before-load");
    if (mixed) {
      await Promise.all(backgroundReaders.map(owner => importVersion(owner, 1)));
      mixedLoad = startIndependentMemoryLoad({
        async reads(index) {
          const owner = backgroundReaders[index % backgroundReaders.length]!;
          const session = `d21-background-${index}`;
          const registered = await memory(owner, "/v1/consumers:register", owner.token, {
            consumer_id: session, session_id: session, agent_id: agentId, capability_profile: "local_hydration_lifecycle",
            capabilities: ["before_turn", "before_model_step", "before_response", "clear_context", "invalidate_cache", "change_ack", "persist_tool_receipts"],
            lease_seconds: 30, protocol_versions: { memory_api: ["v1"] },
          }, `register-${session}`);
          expect(registered.status).toBe(200);
          const recalled = await memory(owner, "/v1/context:prepare", owner.token, {
            turn_ref: { session_id: session, turn_id: `turn-${index}` }, consumer_id: session,
            purpose: "respond_to_record", about_entity_id: owner.entityId, domains: ["hydration"],
            current_input: { text: "查一下本机并发失效传播的合成饮水记录。" }, time_basis: "recorded_at", max_items: 1, token_budget: 1200,
          }, `prepare-${session}`);
          expect(recalled.status).toBe(200);
          expect(recalled.body.result_status).toBe("ready");
          expect(recalled.body.coverage.index_generation).toBe(generationId);
          expect(recalled.body.freshness.channels.vector).toBe("current");
          expect(JSON.parse(recalled.body.canonical_injection).items[0]?.source_refs)
            .toEqual([{ source_id: owner.source, source_version: 1 }]);
        },
        async writes(index) {
          const owner = backgroundWriters[index % backgroundWriters.length]!;
          const version = Math.floor(index / backgroundWriters.length) + 1;
          await importVersion(owner, version);
        },
      }, () => controlWaveActive);
    }
    const results = [];
    const allDispatchUpperBounds: number[] = [];
    for (const kind of kinds) {
      const owners = cohorts.get(kind)!;
      const outcomes = [];
      for (let offset = 0; offset < owners.length; offset += waveSize) {
        const wave = owners.slice(offset, offset + waveSize);
        await Promise.all(wave.map(owner => importVersion(owner, 1)));
        const vendorRelease = Promise.withResolvers<void>();
        const inFlight = offset === 0;
        let stored: Candidate | undefined;
        if (inFlight) {
          const previous = await startCandidate(wave[0]!, false, "stored-copy");
          stored = previous;
          await until(async () => await turn(previous) === "completed" ? true : undefined);
          const prior = await agentCall(previous.account, "/v1/sessions/" + previous.sessionId + "/items?limit=25");
          expect(prior.status).toBe(200);
          expect(JSON.stringify(prior.body)).toContain(vendorOutput);
          beforeVendorResponse(() => vendorRelease.promise);
        }
        try {
          const candidates = await Promise.all(wave.map((owner, index) => startCandidate(owner, !inFlight || index !== 0)));
          await Promise.all(candidates.map(candidate => {
            const gate = gates.get(candidate.sessionId);
            return gate ? Promise.race([gate.arrived.promise, delay(2_000, undefined, { ref: false }).then(() => {
              if (!observations.get(candidate.sessionId)?.bundleId) throw new Error("Prepared bundle was not observed");
            })]) : until(() => hits(candidate).length ? true : undefined, 2_000);
          }));
          const priorInputs = await Promise.all(candidates.map(candidate => host.inspectPriorInput(candidate)));
          expect(priorInputs).toEqual(candidates.map(() => true));
          const priorStatuses = await Promise.all(candidates.map(candidate => turn(candidate)));
          expect(priorStatuses, kind + " candidates immediately before the control").toEqual(candidates.map(() => "inProgress"));
          controlWaveActive = true;
          const outcomesInWave = await Promise.all(candidates.map(async candidate => {
            const gate = gates.get(candidate.sessionId);
            const beforeHits = hits(candidate);
            expect(beforeHits).toHaveLength(gate ? 0 : 1);
            if (!gate) expect(JSON.stringify(beforeHits[0]!.body)).toContain(candidate.account.source);
            const requestedAt = performance.now();
            await control(kind, candidate);
            const knownAppliedAt = performance.now();
            gate?.release.resolve();
            if (!gate) vendorRelease.resolve();
            await until(async () => {
              const status = await turn(candidate);
              if (status === "inProgress") return;
              expect(status).toBe("failed");
              return true;
            });
            const blockedAt = performance.now();
            const seen = observations.get(candidate.sessionId)!;
            const activeValidationDenied = seen.denied !== undefined && seen.denied <= blockedAt;
            expect(hits(candidate)).toHaveLength(beforeHits.length);
            const startedBeforeAck = seen.ack === undefined;
            const firstRead = await agentCall(candidate.account, "/v1/sessions/" + candidate.sessionId + "/items?limit=25");
            if (firstRead.status === 200) {
              expect(firstRead.body.data, kind + " first item read before/at cleanup").toEqual([]);
            } else {
              expect(firstRead.status, kind + " protected first item read").toBe(503);
              expect(firstRead.body.error).toMatchObject({ code: "draining" });
            }
            expect(JSON.stringify(firstRead.body)).not.toContain(vendorOutput);
            expect(JSON.stringify(firstRead.body)).not.toContain(candidate.marker);
            await until(() => seen.ack, 25_000);
            expect(seen.change?.type).toBe(eventTypes[kind]);
            const after = await agentCall(candidate.account, "/v1/sessions/" + candidate.sessionId + "/items?limit=25");
            expect(after.status, kind + " item read after ACK").toBe(200);
            expect(after.body.data).toEqual([]);
            expect(JSON.stringify(after.body)).not.toContain(vendorOutput);
            expect(JSON.stringify(after.body)).not.toContain(candidate.marker);
            expect(hits(candidate)).toHaveLength(beforeHits.length);
            return { protection: gate ? "before-dispatch" : "before-response", upperBoundMs: blockedAt - requestedAt,
              observedAppliedToBlockedMs: blockedAt - knownAppliedAt, activeValidationDenied,
              firstReadStartedBeforeAck: startedBeforeAck, ackAfterScrub: seen.ack !== undefined };
          }));
          outcomes.push(...outcomesInWave);
          if (stored) {
            const observation = observations.get(stored.sessionId)!;
            await until(() => observation.ack, 25_000);
            expect(observation.change?.type).toBe(eventTypes[kind]);
            const after = await agentCall(stored.account, "/v1/sessions/" + stored.sessionId + "/items?limit=25");
            expect(after.status, kind + " item read after ACK").toBe(200);
            expect(after.body.data).toEqual([]);
            expect(JSON.stringify(after.body)).not.toContain(vendorOutput);
            expect(JSON.stringify(after.body)).not.toContain(stored.marker);
            expect(hits(stored)).toHaveLength(1);
          }
          if (kind === "correct" && inFlight) {
            const owner = wave[0]!;
            const exact = await memory(owner, "/v1/evidence:batchGet", owner.importer, {
              refs: [{ kind: "source", id: owner.source, version: 2 }], projection: "structured",
            });
            expect(exact.status).toBe(200);
            expect(exact.body.results[0]).toMatchObject({ status: "ok", ref: { id: owner.source, version: 2 },
              content: { structured: { data: { value: "437" } } } });
          }
        } finally {
          controlWaveActive = false;
          vendorRelease.resolve();
          beforeVendorResponse(undefined);
        }
        if ((offset + waveSize) % 20 === 0 || outcomes.length === owners.length) {
          console.log("DIANDI-019 action progress " + JSON.stringify({ kind, completed: outcomes.length, scheduled: owners.length }));
        }
      }
      const dispatch = outcomes.filter(row => row.protection === "before-dispatch");
      const inFlight = outcomes.filter(row => row.protection === "before-response");
      const upper = dispatch.map(row => row.upperBoundMs);
      const lower = dispatch.map(row => row.observedAppliedToBlockedMs);
      allDispatchUpperBounds.push(...upper);
      expect(dispatch).toHaveLength(count);
      expect(inFlight).toHaveLength(1);
      const measurement = { kind, count: outcomes.length, dispatchUpperBoundMs: { p50: percentile(upper, 50), p95: percentile(upper, 95),
        p99: percentile(upper, 99), max: percentile(upper, 100) },
        observedAppliedToBlockedMs: { p99: percentile(lower, 99) }, ackAfterScrub: outcomes.filter(row => row.ackAfterScrub).length,
        activeValidationDenied: outcomes.filter(row => row.activeValidationDenied).length,
        firstReadStartedBeforeAck: outcomes.filter(row => row.firstReadStartedBeforeAck).length,
        preDispatch: dispatch.length, inFlightResponse: inFlight.length, storedCopyAckAfterScrub: 1,
        inFlightResponseUpperBoundMs: Math.round(inFlight[0]!.upperBoundMs * 100) / 100 };
      results.push(measurement);
      console.log("DIANDI-019 action result " + JSON.stringify(measurement));
    }
    if (relayFault) throw relayFault;
    // Use a new protected session so the final positive checks the same source under a current
    // consumer lease even when the formal load outlasts the lease used at the beginning.
    await verifyUnaffected("after-load");
    if (mixedLoad) {
      const { firstFailure, ...summary } = await mixedLoad.stop();
      console.log("DIANDI-021 independent Memory load " + JSON.stringify({ backgroundOwners: backgroundReaders.length + backgroundWriters.length,
        rates: { reads: 5, writes: 2 }, ...summary }));
      if (firstFailure) throw new Error("Independent Memory background failed", { cause: firstFailure });
      for (const lane of [summary.reads, summary.writes]) {
        expect(lane.errors).toBe(0);
        expect(lane.completed).toBe(lane.planned);
        expect(Math.abs(lane.planned - lane.plannedByClock)).toBeLessThanOrEqual(1);
        expect(lane.overlappingControls).toBeGreaterThanOrEqual(1);
      }
    }
    expect(vendor.requests).toHaveLength(2 + 2 * kinds.length);
    console.log("DIANDI-019 propagation " + JSON.stringify({ scope: count === 100 ? "formal" : "smoke",
      maxConcurrentCandidates: Math.min(waveSize, count + 1), measurements: results,
      aggregateDispatchUpperBoundMs: { p99: percentile(allDispatchUpperBounds, 99) }, postInvalidationProviderRequests: 0,
      staleUserOutputs: 0, positiveControl: true, fakeVendorRequests: vendor.requests.length }));
    for (const result of results) expect(result.dispatchUpperBoundMs.p99).toBeLessThanOrEqual(2_000);
  }
}
