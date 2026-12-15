import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isEvidenceLifecycleSession, type TurnEvidenceAuthority, type TurnEvidenceGate } from "@agent-service/core";
import { ApiError, type Principal, type Session } from "@agent-service/protocol";
import type { SessionStore } from "@agent-service/store";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const bearer = z.string().regex(/^[^\s,]{1,2048}$/);
const configSchema = z.object({
  origin: z.string(),
  tenantId: id,
  agentId: id,
  agentVersion: z.number().int().positive(),
  signingKey: digest,
  accounts: z.array(z.object({
    ownerId: id,
    entityId: id,
    token: bearer,
    cleanupToken: bearer.optional(),
  }).strict()).min(1),
}).strict();
const answerField = z.enum(["occurred_at", "amount_ml"]);
const historyQuery = z.object({
  text: z.string().refine(value => value.trim().length > 0 && Buffer.byteLength(value, "utf8") <= 4_096),
  timeBasis: z.enum(["recorded_at", "occurred"]),
  answerFields: z.array(answerField).min(1).max(2)
    .refine(fields => new Set(fields).size === fields.length).optional(),
}).strict();
const descriptor = z.object({
  entityId: id, sourceId: id, sourceGroupId: id, signature: digest, historyQuery: historyQuery.optional(),
  weightReview: z.object({ sourceVersion: z.number().int().positive().safe() }).strict().optional(),
}).strict();
const bundle = z.object({
  bundle_id: id,
  bundle_kind: z.literal("context"),
  bundle_hash: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  expires_at: z.string(),
  canonical_injection: z.string(),
});
const injection = z.object({
  purpose: z.literal("respond_to_record"),
  items: z.array(z.unknown()).max(8),
  gaps: z.array(z.unknown()),
}).strict();
const drinkingEvidence = z.object({
  authority_kind: z.literal("external_committed"),
  usage: z.literal("historical_context_only"),
  selection_reason: z.enum(["lexical", "structured"]),
  source_refs: z.tuple([z.object({ source_id: id, source_version: z.number().int().positive().safe() })]),
  content: z.object({ structured: z.object({
    schema_id: z.literal("hydration.beverage"), schema_version: z.literal(1),
    data: z.object({ unit: z.literal("ml"), beverage_kind: z.literal("water"),
      value: z.string().regex(/^\d+(?:\.\d{1,3})?$/).refine(value => Number(value) > 0 && Number(value) <= 10_000_000) }),
  }) }),
  occurred: z.unknown().optional(),
});
const occurrencePoint = z.object({
  time_precision: z.enum(["minute", "second"]),
  occurred_from: z.string().datetime({ offset: true }),
  timezone: z.string().min(1).max(64),
});
const weightEvidence = z.object({
  authority_kind: z.literal("external_committed"),
  usage: z.literal("historical_context_only"),
  source_refs: z.tuple([z.object({ source_id: id, source_version: z.number().int().positive().safe() })]),
  content: z.object({ structured: z.object({
    schema_id: z.literal("health.weight"), schema_version: z.literal(1),
    data: z.object({
      unit: z.literal("kg"), measurement_method: z.literal("user_reported"),
      value: z.string().regex(/^\d+(?:\.\d{1,4})?$/).refine(value => Number(value) > 0 && Number(value) <= 2000),
    }),
  }) }),
});
const validation = z.object({
  results: z.tuple([z.object({ bundle_id: id, status: z.string() })]),
});
const consumer = z.object({ consumer_id: id, state: z.literal("ACTIVE") });
const changes = z.object({ last_acked_change_seq: z.number().int().safe().nonnegative().optional(), changes: z.array(z.object({
  change_seq: z.number().int().positive().safe(),
  event_type: z.enum(["source_revised", "source_erased", "grant_revoked"]),
  bundle_ids: z.array(id).max(64),
  requires_context_reset: z.literal(true),
})).max(1) });
type AwaitLocalCleanup = (principal: Principal, sessionId: string, turnId: string, signal: AbortSignal) => Promise<boolean>;
const loopback = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const unavailable = () => new ApiError("draining", "Protected history is unavailable.");
const denied = () => new ApiError("forbidden", "Protected history is unavailable.");

function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); }
  catch { return undefined; }
}

function canAnswerHistory(fields: z.infer<typeof answerField>[], evidence: z.infer<typeof injection>, currentSourceId: string): boolean {
  // A budget-limited bundle can contain one item even when the search matched several.
  if (evidence.items.length !== 1 || evidence.gaps.length > 0) return false;
  const item = drinkingEvidence.safeParse(evidence.items[0]);
  if (!item.success || item.data.source_refs[0].source_id === currentSourceId) return false;
  return !fields.includes("occurred_at") || occurrencePoint.safeParse(item.data.occurred).success;
}

export interface DiandiHistoryAdapter extends TurnEvidenceGate {
  authorize(principal: Principal, session: Session, metadata: Record<string, unknown>,
    idempotencyKey: string | undefined): TurnEvidenceAuthority;
  startCleanup(store: SessionStore, settle: AwaitLocalCleanup, reportError?: () => void): { stop(): Promise<void> } | undefined;
}

/** The concrete adapter belongs to the trusted runner composition, outside SessionHost. */
export function createDiandiHistoryAdapter(raw: string | undefined, runtime: { host: string; production: boolean }): DiandiHistoryAdapter | undefined {
  if (raw === undefined) return;
  const parsed = configSchema.safeParse(parseJson(raw));
  if (!parsed.success || runtime.production || !loopback.has(runtime.host)) {
    throw new Error("RUNNER_DIANDI_HISTORY_JSON requires a valid loopback development configuration");
  }
  const cfg = parsed.data;
  const endpoint = URL.parse(cfg.origin);
  if (!endpoint || !loopback.has(endpoint.hostname) || !["http:", "https:"].includes(endpoint.protocol)
    || endpoint.username || endpoint.password || endpoint.pathname !== "/" || endpoint.search || endpoint.hash) {
    throw new Error("Protected history requires a loopback Memory origin");
  }
  const origin = endpoint.origin;
  const accounts = new Map(cfg.accounts.map(account => [account.ownerId, account]));
  const tokens = cfg.accounts.flatMap(account => account.cleanupToken ? [account.token, account.cleanupToken] : [account.token]);
  if (accounts.size !== cfg.accounts.length || new Set(tokens).size !== tokens.length) {
    throw new Error("Protected history requires distinct account grants");
  }
  const signingKey = Buffer.from(cfg.signingKey, "hex");

  function account(principal: Principal, session: Session) {
    if (principal.tenantId !== cfg.tenantId || session.tenantId !== principal.tenantId
      || session.userId !== principal.userId || session.agentId !== cfg.agentId || session.agentVersion !== cfg.agentVersion) return;
    return accounts.get(principal.userId);
  }

  async function call(path: string, principal: Principal, token: string, signal: AbortSignal | undefined,
    request?: { payload: object; key?: string }) {
    try {
      const deadline = AbortSignal.timeout(2_500);
      const response = await fetch(new URL(path, origin), {
        method: request ? "POST" : "GET", redirect: "error",
        headers: { authorization: `Bearer ${token}`,
          ...(request ? { "content-type": "application/json" } : {}),
          "x-diandi-expected-tenant": principal.tenantId, "x-diandi-expected-owner": principal.userId,
          ...(request?.key ? { "idempotency-key": request.key } : {}) },
        body: request ? JSON.stringify(request.payload) : undefined, signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      return await response.json() as unknown;
    } catch {
      // Unreachable or unverifiable Memory data cannot authorize dispatch or disclosure.
      return;
    }
  }

  function startCleanup(store: SessionStore, settle: AwaitLocalCleanup, reportError?: () => void) {
    const cleanupAccounts = cfg.accounts.flatMap(account => account.cleanupToken ? [{ ...account, cleanupToken: account.cleanupToken }] : []);
    if (!cleanupAccounts.length) return;
    const stop = new AbortController();
    let active: Promise<void> | undefined;
    async function sweep() {
      for (const account of cleanupAccounts) {
        const scope = { tenantId: cfg.tenantId, userId: account.ownerId, agentId: cfg.agentId, agentVersion: cfg.agentVersion };
        let cursor: string | undefined;
        do {
          if (stop.signal.aborted) return;
          const page = await store.listProtectedEvidenceSessions(scope, { cursor, limit: 20 });
          for (const reference of page.data) {
            if (stop.signal.aborted) return;
            const consumerId = encodeURIComponent(reference.sessionId);
            const result = changes.safeParse(await call(`/v1/changes?consumer_id=${consumerId}&limit=1`,
              scope, account.cleanupToken, stop.signal));
            if (!result.success || stop.signal.aborted) continue;
            const change = result.data.changes[0];
            const acknowledged = result.data.last_acked_change_seq ?? 0;
            // The database may have been restored from before a cleanup already acknowledged
            // by Memory. Reapply the local scrub without advancing or resending that ACK.
            if (!change && acknowledged <= (reference.cleanupThroughSeq ?? 0)) continue;
            const throughSeq = change?.change_seq ?? acknowledged;
            const receipt = await store.clearProtectedEvidence({ ...scope, ...reference, throughSeq });
            if (!receipt || stop.signal.aborted) continue;
            if (!await settle(scope, reference.sessionId, reference.turnId, stop.signal) || stop.signal.aborted) continue;
            if (!change) continue;
            // An unknown ACK is safe to replay after restart with the original local receipt.
            await call(`/v1/consumers/${consumerId}:ack`, scope, account.cleanupToken, stop.signal, {
              key: `ack-${reference.sessionId}-${receipt.throughSeq}`,
              payload: {
                through_seq: receipt.throughSeq, cleared_bundle_ids: change.bundle_ids,
                context_reset_receipt: { host_session_revision: receipt.hostSessionRevision,
                  reset_at: receipt.resetAt, method: "session_terminated" },
              },
            });
          }
          cursor = page.nextCursor ?? undefined;
        } while (cursor);
      }
    }
    function tick() {
      if (stop.signal.aborted || active) return;
      active = sweep().catch(() => { if (!stop.signal.aborted) reportError?.(); }).finally(() => { active = undefined; });
    }
    const timer = setInterval(tick, 250);
    timer.unref();
    tick();
    return {
      async stop() {
        clearInterval(timer);
        stop.abort();
        await active;
      },
    };
  }

  return {
    startCleanup,
    authorize(principal, session, metadata, key) {
      const trusted = account(principal, session);
      const request = descriptor.safeParse(metadata.diandiHistory);
      if (!trusted || !request.success || !key || metadata.diandiFeedbackKey !== key) throw denied();
      const { entityId, sourceId, sourceGroupId, signature, historyQuery, weightReview } = request.data;
      if (entityId !== trusted.entityId || (weightReview && (historyQuery || !trusted.cleanupToken))) throw denied();
      const queryFields = historyQuery ? [historyQuery.text, historyQuery.timeBasis,
        ...(historyQuery.answerFields ? [historyQuery.answerFields] : [])] : [];
      const weightFields = weightReview ? [["health.weight", weightReview.sourceVersion]] : [];
      const expected = createHmac("sha256", signingKey)
        .update(JSON.stringify([principal.tenantId, principal.userId, session.id, key, entityId, sourceId, sourceGroupId, ...queryFields, ...weightFields]))
        .digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw denied();
      return {
        publicMetadata: { diandiFeedbackKey: key, diandiHistory: true },
        assertDestination(target) {
          const url = URL.parse(target instanceof Request ? target.url : String(target));
          if (!url || !["127.0.0.1", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)
            || url.username || url.password) throw denied();
        },
        ...(trusted.cleanupToken ? { async register(signal: AbortSignal) {
          const result = consumer.safeParse(await call("/v1/consumers:register", principal, trusted.token, signal, {
            key: `register-${session.id}`,
            payload: { consumer_id: session.id, agent_id: session.agentId, session_id: session.id,
              capability_profile: weightReview ? "local_weight_lifecycle" : "local_hydration_lifecycle",
              lease_seconds: 120, protocol_versions: { memory_api: ["v1"] },
              capabilities: ["before_turn", "before_model_step", "before_response", "clear_context", "invalidate_cache", "change_ack", "persist_tool_receipts"] },
          }));
          if (!result.success || result.data.consumer_id !== session.id) throw unavailable();
        } } : {}),
        async prepare(turnId, signal) {
          const target = weightReview && { source_id: sourceId, source_version: weightReview.sourceVersion };
          const selection = target ? {
            domains: ["health.weight"], max_items: 1, time_basis: "occurred",
            current_input: { text: "回顾本人这条体重记录。" },
            reference_source: target, read_after: { required_sources: [target] },
          } : {
            domains: ["hydration"], max_items: 8, time_basis: historyQuery?.timeBasis ?? "recorded_at",
            current_input: { source_id: sourceId, source_group_id: sourceGroupId, ...(historyQuery ? { text: historyQuery.text } : {}) },
          };
          const result = bundle.safeParse(await call("/v1/context:prepare", principal, trusted.token, signal, {
            key: `turn-context-${turnId}`, payload: {
              turn_ref: { session_id: session.id, turn_id: turnId },
              ...(trusted.cleanupToken ? { consumer_id: session.id } : {}),
              purpose: "respond_to_record", about_entity_id: entityId,
              ...selection, token_budget: 1_200, deadline_ms: 1_800,
            },
          }));
          if (!result.success) throw unavailable();
          const { bundle_id, bundle_hash, canonical_injection, expires_at } = result.data;
          if (Buffer.byteLength(canonical_injection, "utf8") > 32_768
            || !(Date.parse(expires_at) > Date.now())
            || bundle_hash !== "sha256:" + createHash("sha256").update(canonical_injection, "utf8").digest("hex")) {
            throw unavailable();
          }
          const evidence = injection.safeParse(parseJson(canonical_injection));
          if (!evidence.success) throw unavailable();
          if (target) {
            const item = weightEvidence.safeParse(evidence.data.items[0]);
            if (evidence.data.items.length !== 1 || evidence.data.gaps.length > 0 || !item.success) throw unavailable();
            const [ref] = item.data.source_refs;
            if (ref.source_id !== target.source_id || ref.source_version !== target.source_version) throw unavailable();
          }
          if (historyQuery?.answerFields && !canAnswerHistory(historyQuery.answerFields, evidence.data, sourceId)) {
            if (!trusted.cleanupToken) throw unavailable();
            return { bundleId: bundle_id, canonicalInjection: canonical_injection, deterministicReply: "无法确定。" };
          }
          return { bundleId: bundle_id, canonicalInjection: canonical_injection };
        },
      };
    },
    async validate(principal, session, bundleId, signal) {
      const trusted = account(principal, session);
      if (!trusted) return false;
      const lifecycle = isEvidenceLifecycleSession(session);
      if (lifecycle && !trusted.cleanupToken) return false;
      const result = validation.safeParse(await call("/v1/bundles:validate", principal, trusted.token, signal, {
        payload: { bundle_ids: [bundleId], deadline_ms: 800, ...(lifecycle ? { consumer_id: session.id } : {}) },
      }));
      return result.success && result.data.results[0].bundle_id === bundleId && result.data.results[0].status === "valid";
    },
  };
}
