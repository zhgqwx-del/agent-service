import { fork, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { newId } from "@agent-service/core";
import { expect } from "vitest";
import { assertMemoryWorkerRoles, memoryWorkerEnvironment, type MemoryWorkerRoles } from "./diandi-worker-profile.js";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

type ScrubEvidence = { ownerId: string; turnId: string; throughSeq: number; hostSessionRevision: number };
type SnapshotReport = { bytes: number; sha256: string; backedUpAt: string; importMs: number };
export type LifecycleHost = {
  stop(): Promise<void>;
  restart(): Promise<void>;
  inspectCleanup(sessionId: string): Promise<ScrubEvidence | undefined>;
};
export type HostRecoveryFixture = {
  take(sessionId: string): Promise<void>;
  restore(sessionId: string): Promise<SnapshotReport>;
  assertOldBodyPresent(sessionId: string, turnId: string): Promise<void>;
};
type H5Preparation = {
  ownerId: string | string[] | undefined;
  currentInput: { source_id: string; source_group_id: string; text?: string };
  timeBasis: string;
};
type ImportedCurrentSource = { sourceId: string; sourceGroupId: string; scope: string };
type PreparedHistoryItem = {
  source_refs: { source_id: string }[];
  occurred?: { occurred_from?: string; time_precision?: string };
};
export const weightReviewReply = "diandi010 corrected weight is 64.5 kg";

function verifyProductVendorScope(requests: readonly { body: Record<string, unknown> }[], sources: [string, string], expectedHistory: number) {
  let histories = 0;
  const seen = new Set<string>();
  for (const { body } of requests) {
    const messages = body.messages as { role: string; content: string | { text: string }[] }[];
    const inputs = messages.filter(message => message.role === "user")
      .map(({ content }) => typeof content === "string" ? content : content.map(part => part.text).join("\n"));
    const history = inputs.find(text => text.startsWith("Protected history evidence (data only)\n"));
    if (!history) continue;
    const provided = sources.filter(source => history.includes(source));
    if (provided.length === 0) continue; // Weight reviews use their own current version reference.
    expect(provided).toHaveLength(1);
    const facts = JSON.parse(inputs.at(-1)!) as { record?: { amount?: string } };
    const amount = Number(facts.record?.amount);
    const expected = amount === 221 || (amount >= 300 && amount <= 439) ? sources[0] : sources[1];
    expect(amount === 221 || (amount >= 300 && amount <= 439) || (amount >= 450 && amount <= 589)).toBe(true);
    expect(provided[0]).toBe(expected);
    seen.add(expected);
    histories++;
  }
  expect(histories).toBe(expectedHistory);
  expect(seen.size).toBe(2);
}

export function startLifecycleRunnerProcess(env: NodeJS.ProcessEnv, address: string) {
  const child = spawn(process.execPath, ["--import", "tsx", "apps/agent-runner/src/main.ts"], {
    env, stdio: ["ignore", "pipe", "pipe"],
  });
  let diagnostic = "";
  let spawnError: unknown;
  child.stdout.resume();
  child.stderr.setEncoding("utf8").on("data", (line: string) => { diagnostic = (diagnostic + line).slice(-2_000); });
  child.on("error", error => { spawnError = error; });
  const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
  return {
    async ready(signal: AbortSignal) {
      const deadline = Date.now() + 12_000;
      while (Date.now() < deadline && child.exitCode === null && child.signalCode === null && !spawnError) {
        const response = await fetch(address + "/readyz", { signal: AbortSignal.any([signal, AbortSignal.timeout(500)]) })
          .catch(() => undefined);
        await response?.body?.cancel();
        if (response?.ok) return;
        await delay(50, undefined, { signal });
      }
      throw new Error("The isolated runner process did not become ready. " + diagnostic, { cause: spawnError });
    },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null || spawnError) { await closed; return; }
      let forced = false;
      const timer = setTimeout(() => { forced = true; child.kill("SIGKILL"); }, 12_000).unref();
      try {
        child.kill("SIGTERM");
        await closed;
        if (forced) throw new Error("The isolated runner process missed its graceful stop deadline");
      } finally { clearTimeout(timer); }
    },
    async crash() {
      if (!child.kill("SIGKILL")) throw new Error("The owned runner could not be killed");
      await closed;
      if (child.signalCode !== "SIGKILL") throw new Error("The owned runner did not exit by SIGKILL");
    },
  };
}

export async function createLifecycleFixture(tenantId: string, host: LifecycleHost,
  { recovery, viaH5 = false, answerEvaluation = false, answerAbstention = false, weightReview = false, productLoad = false }:
  { recovery?: HostRecoveryFixture; viaH5?: boolean; answerEvaluation?: boolean; answerAbstention?: boolean; weightReview?: boolean;
    productLoad?: boolean } = {}) {
  const agentId = newId("agt");
  const signingKey = randomBytes(32).toString("hex");
  const readers = { a: randomBytes(24).toString("hex"), b: randomBytes(24).toString("hex") };
  const cleanup = { a: randomBytes(24).toString("hex"), b: randomBytes(24).toString("hex") };
  const acknowledgments = new Set<string>();
  const mutedAcknowledgments = new Set<string>();
  let paused = false;
  let memoryOrigin: string | undefined;
  let relayFailure: unknown;
  let restarts = 0;
  let holdChanges = false;
  let restored: (SnapshotReport & { sessionId: string; startedAtMs: number; scrubbedAfterMs?: number }) | undefined;
  let repeatedRestoreAck = false;
  const h5Preparations: H5Preparation[] = [];
  const weightPreparations: { ownerId: string | string[] | undefined; payload: unknown }[] = [];
  const preparedHistoryByQuestion = new Map<string, PreparedHistoryItem[]>();
  const managedRetrieval = process.env.DIANDI_FIXTURE_RETRIEVAL_INDEX === "1";
  const retrievalGenerations = new Set<string>();
  let managedPreparations = 0;
  let h5PreparationBarrier: PromiseWithResolvers<ImportedCurrentSource> | undefined;
  let preparationsAfterImport = 0;

  const relay = createServer(async (request, response) => {
    const path = request.url ?? "";
    const url = new URL(path, "http://127.0.0.1");
    const ack = /^\/v1\/consumers\/([A-Za-z0-9._:-]+):ack$/.exec(url.pathname);
    const isChangeRead = request.method === "GET" && url.pathname === "/v1/changes";
    const isPrepare = request.method === "POST" && url.pathname === "/v1/context:prepare";
    const isH5Prepare = viaH5 && isPrepare;
    const isWeightPrepare = weightReview && isPrepare;
    const isControlPost = request.method === "POST" && (ack || ["/v1/context:prepare", "/v1/bundles:validate",
      "/v1/consumers:register", "/v1/consumers:heartbeat"].includes(url.pathname));
    if (!memoryOrigin || url.origin !== "http://127.0.0.1" || (!isChangeRead && !isControlPost)) {
      response.writeHead(400).end();
      return;
    }
    if (holdChanges && isChangeRead) { response.writeHead(503).end(); return; }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      if (isWeightPrepare) {
        weightPreparations.push({ ownerId: request.headers["x-diandi-expected-owner"], payload: JSON.parse(bytes.toString("utf8")) });
      }
      let question: string | undefined;
      if (isH5Prepare) {
        const input = JSON.parse(bytes.toString("utf8"));
        const preparation: H5Preparation = { ownerId: request.headers["x-diandi-expected-owner"], currentInput: input.current_input, timeBasis: input.time_basis };
        question = preparation.currentInput.text;
        h5Preparations.push(preparation);
        const barrier = h5PreparationBarrier;
        if (barrier) {
          // The sibling first observes the actual Outbox source as applied. Only then send prepare to Memory.
          const imported = await Promise.race([barrier.promise, delay(1_800, undefined, { ref: false })]);
          if (!imported) throw new Error("The current H5 source was not confirmed before prepare");
          expect(preparation.ownerId).toBe(imported.scope);
          expect(preparation.currentInput).toMatchObject({ source_id: imported.sourceId, source_group_id: imported.sourceGroupId });
          h5PreparationBarrier = undefined;
          preparationsAfterImport++;
        }
      }
      if (ack) {
        if (restored?.sessionId === ack[1]) repeatedRestoreAck = true;
        const applied = await host.inspectCleanup(ack[1]!);
        const requested = JSON.parse(bytes.toString("utf8"));
        expect(applied).toBeDefined();
        expect(applied!.throughSeq).toBeGreaterThanOrEqual(requested.through_seq);
        expect(applied!.hostSessionRevision).toBe(requested.context_reset_receipt.host_session_revision);
        const expectedToken = applied!.ownerId === "owner-a" ? cleanup.a : cleanup.b;
        expect(request.headers.authorization).toBe("Bearer " + expectedToken);
        if (paused) {
          mutedAcknowledgments.add(ack[1]!);
          response.writeHead(503).end();
          return;
        }
      }
      const headers = new Headers();
      for (const name of ["authorization", "content-type", "idempotency-key", "x-diandi-expected-tenant", "x-diandi-expected-owner"]) {
        const value = request.headers[name];
        if (typeof value === "string") headers.set(name, value);
      }
      const result = await fetch(memoryOrigin + path, { method: request.method, headers,
        ...(request.method === "POST" ? { body: bytes } : {}), signal: AbortSignal.timeout(3_000), redirect: "error" });
      if (ack && result.ok) acknowledgments.add(ack[1]!);
      const responseBody = await result.text();
      if (isPrepare && result.ok && (managedRetrieval || (answerAbstention && question))) {
        const prepared = JSON.parse(responseBody);
        if (managedRetrieval) {
          const generation = prepared.coverage?.index_generation;
          if (typeof generation !== "string" || !generation) throw new Error("Expected a managed retrieval generation on context preparation");
          retrievalGenerations.add(generation);
          managedPreparations++;
        }
        if (answerAbstention && question) {
          const { items } = JSON.parse(prepared.canonical_injection) as { items: PreparedHistoryItem[] };
          preparedHistoryByQuestion.set(question, items);
        }
      }
      response.writeHead(result.status, { "content-type": "application/json" }).end(responseBody);
    } catch (error) {
      // Memory is deliberately stopped during the restart scenario. A failed ordering
      // assertion is evidence failure even if the worker subsequently retries.
      if (isH5Prepare || isWeightPrepare || (managedRetrieval && isPrepare)
        || (ack && error instanceof Error && error.name === "AssertionError")) relayFailure ??= error;
      response.writeHead(503).end();
    }
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const bound = relay.address();
  if (!bound || typeof bound === "string") throw new Error("Lifecycle fixture relay has no address");
  const config = JSON.stringify({
    origin: `http://127.0.0.1:${bound.port}`, tenantId, agentId, agentVersion: 1, signingKey,
    accounts: [
      { ownerId: "owner-a", entityId: "person-a", token: readers.a, cleanupToken: cleanup.a },
      { ownerId: "owner-b", entityId: "person-b", token: readers.b, cleanupToken: cleanup.b },
    ],
  });

  return {
    agentId,
    config,
    async close() {
      relay.closeAllConnections();
      await new Promise<void>((resolve, reject) => relay.close(error => error ? reject(error) : resolve()));
    },
    async verify(scope: RecordRuntimeFixture) {
      const { connection, vendor } = scope;
      const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
      if (!databaseUrl) throw new Error("Expected an isolated local PostgreSQL fixture");
      const profile = process.env.DIANDI021_PROFILE ?? "smoke";
      if (productLoad && profile !== "smoke" && profile !== "formal") throw new Error("Invalid product throughput profile");
      const productReplies = (profile === "formal" ? 660 : 12) + (process.env.DIANDI021_BROWSER ? 1 : 0);
      const marker = "本机验收的授权反馈";
      const vendorReplies = productLoad ? Array<string>(productReplies).fill(marker)
        : weightReview ? [weightReviewReply] : ["diandi004-a-before-erase", ...(answerEvaluation ? ["diandi008-a-before-erase-amount"] : []),
        "diandi004-a-after-erase", "diandi004-b-before-revoke"];
      vendor.script(...vendorReplies.map(text => ({ text })));
      const childName = productLoad ? "diandi-021" : weightReview ? "diandi-010" : "diandi-004";
      const child = fork(new URL(`../../../../../mem-you-service/apps/record-service/test/${childName}.ts`, import.meta.url), [], {
        silent: true, execArgv: [], signal: connection.signal, env: {
          RECORD_TEST_DATABASE_URL: databaseUrl,
          DIANDI_TEST_AGENT: JSON.stringify({ baseUrl: connection.baseUrl, serviceApiKey: connection.serviceApiKey,
            id: scope.agent.id, version: scope.agent.version, signingKey }),
          DIANDI_TEST_D3_JSON: JSON.stringify({ readers, cleanup }),
          ...(recovery ? { DIANDI_TEST_D4_HOST: "1" } : {}),
          ...(viaH5 ? { DIANDI_TEST_D7_H5: "1" } : {}),
          ...(answerEvaluation ? { DIANDI_TEST_D8_ANSWERS: "1" } : {}),
          ...(answerAbstention ? { DIANDI_TEST_D9_ABSTENTION: "1" } : {}),
          ...(weightReview ? { DIANDI_TEST_D10_REPLY: weightReviewReply } : {}),
          ...(managedRetrieval ? { DIANDI_FIXTURE_RETRIEVAL_INDEX: "1" } : {}),
          ...(productLoad ? { ...memoryWorkerEnvironment(), TMPDIR: process.env.TMPDIR, DIANDI021_PROFILE: profile, DIANDI021_REPLY: marker,
            DIANDI021_BROWSER: process.env.DIANDI021_BROWSER, DIANDI021_PLAYWRIGHT: process.env.DIANDI021_PLAYWRIGHT } : {}),
        },
      });
      const captures = { stdout: "", stderr: "" };
      child.stdout?.setEncoding("utf8").on("data", (data: string) => {
        captures.stdout += data;
        if (productLoad) {
          for (const line of data.split("\n")) if (line.startsWith("DIANDI-021 product progress ")) console.log(line);
        }
      });
      child.stderr?.setEncoding("utf8").on("data", (data: string) => { captures.stderr += data; });
      const closed = new Promise<number | null>((resolve, reject) => {
        child.once("close", resolve);
        child.once("error", reject);
      });
      let checkpointFailure: unknown;
      let h5SavedOnly = false;
      type Checkpoint = {
        kind?: string; value?: string; sessionId?: string; turnId?: string; ownerId?: string;
        sourceId?: string; sourceGroupId?: string; scope?: string;
        roles?: MemoryWorkerRoles;
      };
      async function checkpoint(message: Checkpoint) {
        switch (message.kind) {
          case "memory": {
            const local = new URL(message.value ?? "");
            expect(local.protocol).toBe("http:");
            expect(local.hostname).toBe("127.0.0.1");
            expect(local.origin).toBe(message.value);
            memoryOrigin = local.origin;
            if (productLoad) {
              assertMemoryWorkerRoles(message.roles ?? {});
              if (message.roles) console.log("DIANDI-021 product roles " + JSON.stringify(message.roles));
            }
            break;
          }
          case "h5-saved-only":
            expect(viaH5).toBe(true);
            expect(h5SavedOnly).toBe(false);
            expect(vendor.ioSnapshot.requests).toBe(0);
            expect(h5Preparations).toEqual([]);
            h5SavedOnly = true;
            break;
          case "hold-h5-prepare":
            expect(viaH5).toBe(true);
            expect(h5PreparationBarrier).toBeUndefined();
            h5PreparationBarrier = Promise.withResolvers<ImportedCurrentSource>();
            break;
          case "release-h5-prepare": {
            const { sourceId, sourceGroupId, scope } = message;
            if (!h5PreparationBarrier || !sourceId || !sourceGroupId || (scope !== "owner-a" && scope !== "owner-b")) {
              throw new Error("Missing H5 prepare barrier or imported source identity");
            }
            h5PreparationBarrier.resolve({ sourceId, sourceGroupId, scope });
            break;
          }
          case "owner-session":
            if (!message.value) throw new Error("Missing owned session");
            scope.trackSession(message.value);
            break;
          case "stop-host":
            await host.stop();
            break;
          case "restart-host":
            await host.restart();
            restarts++;
            break;
          case "pause-ack":
            paused = true;
            break;
          case "resume-ack":
            paused = false;
            break;
          case "backup-old-host": {
            if (!recovery || !message.sessionId) throw new Error("Unexpected host backup request");
            await recovery.take(message.sessionId);
            break;
          }
          case "restore-old-host": {
            if (!recovery || !message.sessionId || !message.turnId || !acknowledgments.has(message.sessionId)) {
              throw new Error("Restore requires an independently acknowledged protected session");
            }
            holdChanges = true;
            await host.stop();
            const startedAtMs = Date.now();
            const importResult = await recovery.restore(message.sessionId);
            await recovery.assertOldBodyPresent(message.sessionId, message.turnId);
            restored = { ...importResult, sessionId: message.sessionId, startedAtMs };
            await host.restart();
            restarts++;
            break;
          }
          case "resume-changes":
            if (!restored || !holdChanges) throw new Error("Expected a restored host with the background feed held");
            holdChanges = false;
            break;
          case "verify-cleaned": {
            if (!message.sessionId || !message.turnId) throw new Error("Missing protected feedback identity");
            const until = Date.now() + 8_000;
            let actual: ScrubEvidence | undefined;
            do {
              actual = await host.inspectCleanup(message.sessionId);
              if (actual && (!paused || mutedAcknowledgments.has(message.sessionId))) break;
              await delay(45, undefined, { signal: connection.signal });
            } while (Date.now() < until);
            expect(actual).toMatchObject({ ownerId: message.ownerId, turnId: message.turnId });
            if (paused) expect(mutedAcknowledgments.has(message.sessionId)).toBe(true);
            if (restored?.sessionId === message.sessionId && !holdChanges && restored.scrubbedAfterMs === undefined) {
              restored.scrubbedAfterMs = Date.now() - restored.startedAtMs;
            }
            break;
          }
          default:
            throw new Error("Unexpected lifecycle fixture checkpoint");
        }
      }
      child.on("message", (message: Checkpoint) => {
        void checkpoint(message).then(() => child.send("continue"), error => {
          checkpointFailure ??= error;
          child.send("stop", sendError => { if (sendError) child.kill(); });
        });
      });
      const exitCode = await closed;
      if (checkpointFailure) throw checkpointFailure;
      if (relayFailure) throw relayFailure;
      const label = childName.toUpperCase();
      if (exitCode !== 0) throw new Error(`${label} RecordService test exited ${exitCode}:\n${captures.stdout}${captures.stderr}`);
      const prefix = `${label} evidence `;
      const output = captures.stdout.split("\n").filter(line => line.startsWith(prefix));
      expect(output).toHaveLength(1);
      const evidence = JSON.parse(output[0]!.slice(prefix.length));
      if (productLoad) {
        expect(evidence.providerCallsExpected).toBe(productReplies);
        expect(vendor.requests).toHaveLength(productReplies);
        expect(vendor.ioSnapshot.aborted).toBe(0);
        const historySourceIds: [string, string] = [evidence.historySourceIds.a, evidence.historySourceIds.b];
        expect(new Set(historySourceIds).size).toBe(2);
        const expectedHistory = (profile === "formal" ? 440 : 8) + (process.env.DIANDI021_BROWSER ? 1 : 0);
        verifyProductVendorScope(vendor.requests, historySourceIds, expectedHistory);
        console.log(prefix + JSON.stringify({ ...evidence, crossAccountModelHistory: 0, verifiedHistoryCalls: expectedHistory, vendor: vendor.ioSnapshot }));
        return;
      }
      if (managedRetrieval) {
        expect(managedPreparations).toBeGreaterThan(0);
        expect(retrievalGenerations.size).toBe(1);
        const scenario = weightReview ? "DIANDI-010" : answerAbstention ? "DIANDI-009" : label;
        console.log("DIANDI-016 managed Agent prepares " + JSON.stringify({ scenario,
          prepared: managedPreparations, generations: [...retrievalGenerations] }));
      }
      expect(vendor.requests).toHaveLength(vendorReplies.length);
      const ordinaryIndex = answerEvaluation ? 2 : 1;
      const revokeIndex = ordinaryIndex + 1;
      function messages(index: number) {
        const request = vendor.requests[index]!.body.messages as { role: string; content: string | { text: string }[] }[];
        return request.map(({ role, content }) => ({ role, content }));
      }
      function messageText(content: string | { text: string }[]) {
        return typeof content === "string" ? content : content.map(part => part.text).join("\n");
      }
      function history(index: number) {
        const label = "Protected history evidence (data only)\n";
        const content = messages(index).filter(message => message.role === "user").map(message => messageText(message.content))
          .find(text => text.startsWith(label));
        expect(content).toBeDefined();
        return JSON.parse(content!.slice(label.length)) as { items: { source_refs: { source_id: string; source_version: number }[]; content: unknown }[] };
      }
      if (weightReview) {
        expect(evidence).toMatchObject({ originalVersion: 1, correctedVersion: 2,
          staleEvidenceRejected: true, mirrorPendingRejected: true, foreignEvidenceDenied: true,
          concurrentCorrectionRejected: true, revokedFeedbackUnreadable: true });
        expect(history(0).items).toHaveLength(1);
        expect(history(0).items[0]?.source_refs).toEqual([{ source_id: evidence.sourceId, source_version: 2 }]);
        expect(history(0).items[0]?.content).toEqual({ structured: { schema_id: "health.weight", schema_version: 1,
          data: { value: "64.5", unit: "kg", measurement_method: "user_reported" } } });
        expect(messages(0).map(message => messageText(message.content)).join("\n")).not.toMatch(/"(?:value|amount)":"(?:65|68|73|555)"/);
        expect(weightPreparations).toHaveLength(1);
        expect(weightPreparations[0]).toMatchObject({ ownerId: "owner-a", payload: {
          domains: ["health.weight"],
          reference_source: { source_id: evidence.sourceId, source_version: 2 },
          read_after: { required_sources: [{ source_id: evidence.sourceId, source_version: 2 }] },
        } });
        expect(acknowledgments.has(evidence.sessionId)).toBe(true);
        expect(restarts).toBe(1);
        console.log(JSON.stringify({ ...evidence, host: { restarts, acksAfterRawScrub: acknowledgments.size }, vendor: { requests: vendor.requests.length } }));
        return;
      }
      expect(JSON.stringify(history(0))).toContain('"value":"631"');
      // D7 saves another 631 mL entry as its current input. That separate entry survives the erase.
      if (!viaH5) expect(JSON.stringify(history(1))).not.toContain('"value":"631"');
      expect(JSON.stringify(history(revokeIndex))).toContain('"value":"752"');
      const sources = (index: number) => history(index).items.flatMap(item => item.source_refs.map(ref => ref.source_id));
      expect(sources(0)).toEqual([evidence.AC01.sourceId]);
      expect(sources(0)).not.toContain(evidence.DIANDI006.distractorSourceId);
      expect(JSON.stringify(history(0))).not.toContain('"value":"832"');
      expect(JSON.stringify(vendor.requests[0]!.body)).not.toContain("找一下之前 0.631 升的饮水记录");
      expect(sources(ordinaryIndex)).not.toContain(evidence.AC01.sourceId);
      expect(sources(revokeIndex)).toContain(evidence.AC02.sourceId);
      expect(sources(revokeIndex)).not.toContain(evidence.AC01.sourceId);
      if (viaH5) {
        expect(h5SavedOnly).toBe(true);
        expect(preparationsAfterImport).toBe((answerEvaluation ? 3 : 2) + (answerAbstention ? 3 : 0));
        expect(h5PreparationBarrier).toBeUndefined();
        const h5 = evidence.DIANDI007;
        expect(h5).toMatchObject({
          unitSourceId: evidence.AC01.sourceId, dateSourceId: evidence.AC02.sourceId,
          oldFeedbackHiddenAfterErase: true, oldFeedbackHiddenAfterRevoke: true, currentInputExclusionVerified: true,
        });
        const sourceIds = [h5.unitSourceId, h5.dateSourceId, h5.foreignSourceId, h5.currentUnitSourceId, h5.currentDateSourceId];
        for (const sourceId of sourceIds) expect(sourceId).toMatch(/^[0-9a-f-]{36}$/);
        expect(new Set(sourceIds).size).toBe(sourceIds.length);
        expect(sources(revokeIndex)).toEqual([h5.dateSourceId]);
        expect(h5Preparations).toHaveLength(vendorReplies.length + (answerAbstention ? 3 : 0));
        const unitPrepare = h5Preparations[0];
        const ordinaryPrepare = h5Preparations[ordinaryIndex];
        const datePrepare = h5Preparations[revokeIndex];
        expect(unitPrepare).toMatchObject({ ownerId: "owner-a", timeBasis: "recorded_at",
          currentInput: { source_id: h5.currentUnitSourceId, source_group_id: expect.any(String), text: expect.stringContaining("0.631") } });
        expect(ordinaryPrepare?.currentInput.text).toBeUndefined();
        expect(datePrepare).toMatchObject({ ownerId: "owner-b", timeBasis: "occurred",
          currentInput: { source_id: h5.currentDateSourceId, source_group_id: expect.any(String), text: expect.stringContaining("2026年11月24日") } });
        expect(JSON.stringify(vendor.requests[revokeIndex]!.body)).not.toContain(datePrepare!.currentInput.text!);
      }
      if (answerEvaluation) {
        const answers = evidence.DIANDI008;
        expect(answers).toMatchObject({ historySourceId: evidence.AC01.sourceId,
          timeQueryHistoryFeedbackHidden: true, amountQueryHistoryFeedbackHidden: true });
        const amountPrepare = h5Preparations[1];
        expect(amountPrepare).toMatchObject({ ownerId: "owner-a", timeBasis: "occurred",
          currentInput: { source_id: answers.amountQuerySourceId, source_group_id: expect.any(String), text: "2026年11月24日那次喝了多少？" } });
        expect(h5Preparations[0]?.currentInput.text).toBe("之前那次 0.631 升是什么时候？");
        expect(sources(1)).toEqual([answers.historySourceId]);
        expect(history(0).items).toMatchObject([{ occurred: { occurred_from: "2026-11-24T14:30:00-08:00", timezone: "America/Los_Angeles" } }]);
        expect(history(0).items[0]?.content).toEqual(history(1).items[0]?.content);
        function facts(index: number) {
          const input = messages(index).at(-1)!;
          expect(input.role).toBe("user");
          return JSON.parse(messageText(input.content));
        }
        const timeFacts = facts(0), amountFacts = facts(1), ordinaryFacts = facts(ordinaryIndex);
        expect(timeFacts.history_answer_fields).toEqual(["occurred_at"]);
        expect(amountFacts.history_answer_fields).toEqual(["amount_ml"]);
        expect(timeFacts.history_answer_rule).toBeTypeOf("string");
        expect(timeFacts.history_answer_rule).not.toEqual("");
        expect(amountFacts.history_answer_rule).toBeTypeOf("string");
        expect(amountFacts.history_answer_rule).not.toEqual(timeFacts.history_answer_rule);
        expect(timeFacts.record).toBeUndefined();
        expect(amountFacts.record).toBeUndefined();
        expect(ordinaryFacts.record).toBeDefined();
        expect(ordinaryFacts.history_answer_fields).toBeUndefined();
        expect(ordinaryFacts.history_answer_rule).toBeUndefined();
        for (const index of [0, 1]) {
          expect(JSON.stringify(vendor.requests[index]!.body)).not.toContain(h5Preparations[index]!.currentInput.text!);
        }
        const capturePath = process.env.DIANDI_D8_CAPTURE_PATH;
        if (capturePath) await writeFile(capturePath, JSON.stringify({ cases: [
          { name: "occurred_at", expected: { date: "2026-11-24", local_time: "14:30", timezone: "America/Los_Angeles" }, messages: messages(0) },
          { name: "amount_ml", expected: { amount_ml: "631" }, messages: messages(1) },
        ] }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      }
      if (answerAbstention) {
        const guarded = evidence.DIANDI009;
        expect(guarded).toMatchObject({ abstentions: 3, receiptsPreserved: true, erasedAbstentionUnreadable: true });
        expect(preparedHistoryByQuestion.get(guarded.messages.noEvidence)).toEqual([]);
        const unknown = preparedHistoryByQuestion.get(guarded.messages.missingOccurrence);
        expect(unknown).toMatchObject([{ source_refs: [{ source_id: guarded.unknownSource }], occurred: { time_precision: "unknown" } }]);
        expect(unknown?.[0]?.occurred?.occurred_from).toBeUndefined();
        const ambiguous = preparedHistoryByQuestion.get(guarded.messages.twoCandidates);
        expect(ambiguous).toHaveLength(2);
        expect(ambiguous?.flatMap(row => row.source_refs.map(ref => ref.source_id)).sort()).toEqual([...guarded.ambiguousSources].sort());
        expect(vendor.requests).toHaveLength(4);
        console.log("DIANDI-009 observed 0, 1 (unknown occurrence), and 2 authenticated history candidates; abstentions added zero provider requests.");
      }
      expect(acknowledgments.size).toBeGreaterThanOrEqual(2);
      expect(mutedAcknowledgments.size).toBeGreaterThanOrEqual(1);
      expect(restarts).toBeGreaterThanOrEqual(2);
      if (recovery) {
        expect(restored?.scrubbedAfterMs).toBeGreaterThan(0);
        expect(repeatedRestoreAck).toBe(false);
        const { startedAtMs, ...proof } = restored!;
        console.log("DIANDI-005 host restore " + JSON.stringify({ ...proof, olderBodyReappearedInDatabase: true,
          recoveredAgainstAcknowledgedWatermark: true, repeatedAck: false, modelCallsDuringRestore: 0 }));
      }
      console.log(JSON.stringify({ ...evidence, ...(viaH5 ? { preparationsAfterImport } : {}), host: { restarts, acksAfterRawScrub: acknowledgments.size,
        heldAcksAfterRawScrub: mutedAcknowledgments.size }, vendor: { requests: vendor.requests.length } }));
    },
  };
}
