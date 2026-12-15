import { createHash } from "node:crypto";
import { isEvidenceLifecycleSession } from "@agent-service/core";
import { ApiError, isCanonicalId, type Item, type Principal, type Session } from "@agent-service/protocol";
import {
  planDiandiNativeInput, verifyDiandiNativeInputBody, type DiandiNativeInputScope, type MysqlSessionStore,
} from "@agent-service/store";
import { z } from "zod";

const id = z.string().max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const token = z.string().regex(/^[^\s,]{1,2048}$/);
const config = z.object({
  origin: z.string(),
  tenantId: id,
  agentId: id.max(64),
  agentVersion: z.number().int().safe().positive(),
  sourceSystemId: id,
  accounts: z.array(z.object({
    ownerId: id,
    entityId: id,
    token,
    controlToken: token,
    evidenceToken: token.optional(),
  }).strict()).min(1).max(20),
}).strict();
const receipt = z.object({ status: z.literal("applied"), source_id: id, source_version: z.literal(1), operation_id: id });
const deletionReceipt = z.object({ control_event_id: id, control_generation: z.literal(2), operation_id: id, local_enforced: z.literal(true) });
const checkReceipt = z.object({ status: z.enum(["active", "suppressed"]) });
const deletedPage = z.object({ conversation_ids: z.array(id).max(100), next_after_conversation_id: id.optional() });
const recoveryNext = z.discriminatedUnion("status", [
  z.object({ status: z.literal("replay"), source_id: id, conversation_id: id, item_id: id }),
  z.object({ status: z.literal("waiting") }),
  z.object({ status: z.literal("done") }),
]);
export const nativeChatEvidenceRequest = z.object({
  slot: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  version: z.number().int().safe().positive(),
}).strict();
const nativeChatEvidence = nativeChatEvidenceRequest.pick({ slot: true }).extend({
  ref: z.object({ kind: z.literal("memory"), id, version: nativeChatEvidenceRequest.shape.version }),
  memory_kind: z.enum(["fact_evidence", "explicit_preference", "explicit_constraint", "unresolved_item"]),
  content: z.object({
    structured: z.object({
      schema_id: z.literal("conversation.native-declaration"),
      schema_version: z.literal(1),
      data: z.object({
        value: z.string().min(1).refine(value => Buffer.byteLength(value, "utf8") <= 160
          && value === value.trim() && !/[\u0000-\u001f\u007f-\u009f]/u.test(value)),
      }),
    }),
  }),
  source_refs: z.tuple([z.object({ kind: z.literal("source"), id, version: z.literal(1) })]),
}).strip();
const staleEvidence = z.object({ error: z.object({ code: z.literal("STALE_REFERENCE") }) });
const loopbackAddresses = new Set(["127.0.0.1", "::1", "[::1]"]);

type NativeStore = Pick<MysqlSessionStore, "claimDiandiNativeInput" | "settleDiandiNativeInput" | "getSession" | "getItem">;
type RecoveryStore = Pick<MysqlSessionStore, "readDiandiNativeInputRecoveryPlan" | "getSession" | "getItem">;
type Account = z.infer<typeof config>["accounts"][number];

const unavailable = () => new ApiError("draining", "Native chat control is temporarily unavailable.", undefined, true);
const evidenceUnavailable = () => new ApiError("draining", "Native chat evidence is temporarily unavailable.", undefined, true);
const missingEvidence = () => new ApiError("not_found", "Native chat evidence is not available in this session.");

export function createDiandiNativeInputAdapter(
  raw: string | undefined, runtime: { host: string; production: boolean; mysqlUrl?: string },
) {
  if (raw === undefined) return;
  const invalid = () => new Error("RUNNER_DIANDI_NATIVE_INPUT_JSON requires a valid loopback MySQL development configuration");
  let decoded: unknown;
  try { decoded = JSON.parse(raw); } catch { throw invalid(); }
  const parsed = config.safeParse(decoded);
  const database = URL.parse(runtime.mysqlUrl ?? "");
  if (!parsed.success || runtime.production || !loopbackAddresses.has(runtime.host)
    || database?.protocol !== "mysql:" || !loopbackAddresses.has(database.hostname)) throw invalid();
  const cfg = parsed.data;
  const endpoint = URL.parse(cfg.origin);
  if (!endpoint || !loopbackAddresses.has(endpoint.hostname) || !["http:", "https:"].includes(endpoint.protocol)
    || endpoint.username || endpoint.password || endpoint.pathname !== "/" || endpoint.search || endpoint.hash) throw invalid();
  const origin = endpoint.origin;
  const accounts = new Map(cfg.accounts.map(account => [account.ownerId, account]));
  const credentials = cfg.accounts.flatMap(account => [
    account.token, account.controlToken, ...(account.evidenceToken ? [account.evidenceToken] : []),
  ]);
  if (accounts.size !== cfg.accounts.length || new Set(credentials).size !== credentials.length) {
    throw invalid();
  }

  function ownedSession(session: Session, ownerId: string): boolean {
    return session.tenantId === cfg.tenantId && session.userId === ownerId && session.agentId === cfg.agentId
      && !session.parentSessionId && !isEvidenceLifecycleSession(session);
  }

  function eligibleSession(session: Session, ownerId: string): boolean {
    return ownedSession(session, ownerId) && session.agentVersion === cfg.agentVersion;
  }

  function scopeFor(ownerId: string): DiandiNativeInputScope {
    return { tenantId: cfg.tenantId, ownerId, sourceSystemId: cfg.sourceSystemId };
  }

  function request(path: string, account: Account, bearer: string, body: string, signal: AbortSignal, key?: string,
    recoveryCheckpoint?: string) {
    return fetch(new URL(path, origin), {
      method: "POST", redirect: "error", body,
      headers: {
        authorization: `Bearer ${bearer}`, "content-type": "application/json",
        "x-diandi-expected-tenant": cfg.tenantId, "x-diandi-expected-owner": account.ownerId,
        ...(key ? { "idempotency-key": key } : {}),
        ...(recoveryCheckpoint ? { "x-diandi-recovery-checkpoint": recoveryCheckpoint } : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(2_500)]),
    });
  }

  async function controlReply<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
    if (!response.ok) {
      await response.body?.cancel();
      throw unavailable();
    }
    const decoded = schema.safeParse(await response.json());
    if (!decoded.success) throw unavailable();
    return decoded.data;
  }

  async function readEvidence(account: Account, evidenceToken: string, body: string,
    input: z.infer<typeof nativeChatEvidenceRequest>, signal: AbortSignal) {
    let response: Response;
    try {
      response = await request("/v1/native-chat:evidence", account, evidenceToken, body, signal);
    } catch {
      throw evidenceUnavailable();
    }
    if (!response.ok && response.status !== 409) {
      await response.body?.cancel().catch(() => {});
      if ([401, 403, 404, 410].includes(response.status)) throw missingEvidence();
      throw evidenceUnavailable();
    }
    const received: unknown = await response.json().catch(() => { throw evidenceUnavailable(); });
    if (response.status === 409 && staleEvidence.safeParse(received).success) return { status: "stale" as const };
    const parsed = nativeChatEvidence.safeParse(received);
    if (!response.ok || !parsed.success || parsed.data.slot !== input.slot || parsed.data.ref.version !== input.version) {
      throw evidenceUnavailable();
    }
    return { status: "ok" as const, evidence: parsed.data };
  }

  async function evidence(principal: Principal, session: Session, input: z.infer<typeof nativeChatEvidenceRequest>,
    signal: AbortSignal) {
    const account = accounts.get(principal.userId);
    if (!account?.evidenceToken || principal.tenantId !== cfg.tenantId || !eligibleSession(session, principal.userId)) {
      throw missingEvidence();
    }
    const body = JSON.stringify({ source_system_id: cfg.sourceSystemId, conversation_id: session.id,
      slot: input.slot, version: input.version });
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(2_500)]);
    const initial = await readEvidence(account, account.evidenceToken, body, input, deadline);
    if (initial.status === "stale") return initial;
    // The initial response can be delayed in transit while a correction or revocation commits.
    // Validate the exact projection with Memory again before the Host's final ownership check.
    const confirmed = await readEvidence(account, account.evidenceToken, body, input, deadline);
    if (confirmed.status === "ok" && JSON.stringify(confirmed.evidence) !== JSON.stringify(initial.evidence)) {
      throw evidenceUnavailable();
    }
    return confirmed;
  }

  function deletion(principal: Principal, session: Session, signal: AbortSignal, alreadyEnforced: boolean) {
    const account = accounts.get(principal.userId);
    if (!account || principal.tenantId !== cfg.tenantId || !ownedSession(session, principal.userId)) return;
    const scope = scopeFor(account.ownerId);
    const hash = createHash("sha256").update(JSON.stringify([scope.tenantId, scope.ownerId, scope.sourceSystemId, session.id])).digest("hex");
    const event = `native-delete-${hash}`;
    return { ...scope, async confirm() {
      try {
        signal.throwIfAborted();
        if (alreadyEnforced) return;
        const response = await request("/v1/native-chat:control", account, account.controlToken, JSON.stringify({
          control_event_id: event, source_system_id: scope.sourceSystemId, conversation_id: session.id,
          control_kind: "deleted", control_generation: 2, control_position: event,
        }), signal, event);
        if ((await controlReply(response, deletionReceipt)).control_event_id !== event) throw unavailable();
        signal.throwIfAborted();
      } catch { throw unavailable(); }
    } };
  }

  async function restoreDeleted(store: Pick<MysqlSessionStore, "getSessionLifecycle">,
    restore: (principal: Principal, sessionId: string) => Promise<void>) {
    const signal = AbortSignal.timeout(30_000);
    try {
      for (const account of accounts.values()) {
        const principal = { tenantId: cfg.tenantId, userId: account.ownerId };
        let after: string | undefined;
        do {
          const response = await request("/v1/native-chat:deleted", account, account.controlToken, JSON.stringify({
            source_system_id: cfg.sourceSystemId, after_conversation_id: after,
          }), signal);
          const page = await controlReply(response, deletedPage);
          for (const sessionId of page.conversation_ids) {
            if (after !== undefined && sessionId <= after) throw unavailable();
            after = sessionId;
            if (!isCanonicalId("sess", sessionId)) continue;
            const current = await store.getSessionLifecycle(principal.tenantId, principal.userId, sessionId);
            if (current && ownedSession(current.session, principal.userId) && current.deletedAtMs === undefined) {
              await restore(principal, sessionId);
            }
          }
          if (page.next_after_conversation_id && (!page.conversation_ids.length || page.next_after_conversation_id !== after)) {
            throw unavailable();
          }
          after = page.next_after_conversation_id;
        } while (after !== undefined);
      }
    } catch { throw unavailable(); }
  }

  async function recover(store: RecoveryStore, checkpoint: string) {
    const signal = AbortSignal.timeout(30_000);
    let previous: { sourceId: string; outcome: "unknown" | "retried" | "applied" } | undefined;
    try {
      if (!/^[a-f0-9]{64}$/.test(checkpoint)) throw unavailable();
      for (;;) {
        let replayed = false;
        for (const account of accounts.values()) {
          signal.throwIfAborted();
          const scope = scopeFor(account.ownerId);
          const nextResponse = await request("/v1/native-chat:recovery-next", account, account.token,
            JSON.stringify({ source_system_id: scope.sourceSystemId }), signal, undefined, checkpoint);
          const next = await controlReply(nextResponse, recoveryNext);
          if (next.status === "done") return;
          if (next.status === "waiting") continue;
          if (previous?.sourceId === next.source_id && previous.outcome !== "unknown") throw unavailable();

          const plan = await store.readDiandiNativeInputRecoveryPlan(scope, next.source_id);
          if (!plan || plan.tenantId !== scope.tenantId || plan.ownerId !== scope.ownerId
            || plan.sourceSystemId !== scope.sourceSystemId || plan.sourceId !== next.source_id
            || plan.sessionId !== next.conversation_id || plan.itemId !== next.item_id || plan.entityId !== account.entityId) {
            throw unavailable();
          }
          const session = await store.getSession(scope.tenantId, plan.sessionId);
          if (!session || session.archivedAtMs !== undefined || !eligibleSession(session, scope.ownerId)) throw unavailable();
          const item = await store.getItem(plan.sessionId, plan.itemId);
          const body = item && verifyDiandiNativeInputBody(plan, item);
          if (!body) throw unavailable();
          signal.throwIfAborted();

          const retry = previous?.sourceId === plan.sourceId;
          const response = await request("/v1/sources:upsert", account, account.token, body, signal, plan.idempotencyKey, checkpoint)
            .catch(() => undefined);
          if (response && (await controlReply(response, receipt)).source_id !== plan.sourceId) throw unavailable();
          // A lost response has an unknown commit outcome. Ask Memory again before resending; only one retry is needed here.
          if (response) previous = { sourceId: plan.sourceId, outcome: "applied" };
          else previous = { sourceId: plan.sourceId, outcome: retry ? "retried" : "unknown" };
          replayed = true;
          break;
        }
        if (!replayed) throw unavailable();
      }
    } catch { throw new Error("Native chat recovery did not verify the acknowledged input sequence"); }
  }

  function plan(principal: Principal, session: Session, item: Item) {
    if (principal.tenantId !== cfg.tenantId || !eligibleSession(session, principal.userId)) return;
    const account = accounts.get(principal.userId);
    if (!account) return;
    return planDiandiNativeInput({ ...scopeFor(account.ownerId), entityId: account.entityId }, item);
  }

  function start(store: NativeStore, reportRetry: () => void) {
    const stop = new AbortController();
    let active: Promise<void> | undefined;
    let timer: NodeJS.Timeout | undefined;

    async function dispatch(account: Account): Promise<void> {
      const claim = await store.claimDiandiNativeInput(scopeFor(account.ownerId), Date.now());
      if (!claim || stop.signal.aborted) return;
      const session = await store.getSession(claim.tenantId, claim.sessionId);
      if (!session || session.archivedAtMs !== undefined) {
        await store.settleDiandiNativeInput(claim, { state: "suppressed" });
        return;
      }
      if (!eligibleSession(session, claim.ownerId) || claim.entityId !== account.entityId) {
        await store.settleDiandiNativeInput(claim, { state: "blocked" });
        return;
      }
      const check = await request("/v1/native-chat:check", account, account.token, JSON.stringify({
        source_system_id: claim.sourceSystemId, conversation_id: claim.sessionId,
      }), stop.signal);
      if ([401, 403, 404, 410].includes(check.status)) {
        await check.body?.cancel();
        await store.settleDiandiNativeInput(claim, { state: "suppressed" });
        return;
      }
      if ((await controlReply(check, checkReceipt)).status === "suppressed") {
        await store.settleDiandiNativeInput(claim, { state: "suppressed" });
        return;
      }
      const item = await store.getItem(claim.sessionId, claim.itemId);
      if (!item) {
        await store.settleDiandiNativeInput(claim, { state: "suppressed" });
        return;
      }
      const body = verifyDiandiNativeInputBody(claim, item);
      if (!body) {
        await store.settleDiandiNativeInput(claim, { state: "blocked" });
        return;
      }
      if (stop.signal.aborted) return;

      const response = await request("/v1/sources:upsert", account, account.token, body, stop.signal, claim.idempotencyKey);
      if (!response.ok) {
        await response.body?.cancel();
        if ([401, 403, 404, 410].includes(response.status)) {
          await store.settleDiandiNativeInput(claim, { state: "suppressed" });
        } else if ([409, 422].includes(response.status)) {
          await store.settleDiandiNativeInput(claim, { state: "blocked" });
        }
        return;
      }
      const applied = receipt.safeParse(await response.json());
      if (applied.success && applied.data.source_id === claim.sourceId) {
        await store.settleDiandiNativeInput(claim, { state: "applied", operationId: applied.data.operation_id });
      }
    }

    async function sweep() {
      for (const account of accounts.values()) {
        if (stop.signal.aborted) return;
        try { await dispatch(account); } catch { if (!stop.signal.aborted) reportRetry(); }
      }
    }

    function poll() {
      active = sweep().finally(() => {
        if (!stop.signal.aborted) {
          timer = setTimeout(poll, 250);
          timer.unref();
        }
      });
    }
    poll();
    return {
      async stop() {
        stop.abort();
        if (timer) clearTimeout(timer);
        await active;
      },
    };
  }

  return { plan, start, deletion, restoreDeleted, evidence, recover };
}

export type DiandiNativeInputAdapter = NonNullable<ReturnType<typeof createDiandiNativeInputAdapter>>;
