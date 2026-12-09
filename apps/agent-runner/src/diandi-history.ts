import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { TurnEvidenceAuthority, TurnEvidenceGate } from "@agent-service/core";
import { ApiError, type Principal, type Session } from "@agent-service/protocol";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const configSchema = z.object({
  origin: z.string(),
  tenantId: id,
  agentId: id,
  agentVersion: z.number().int().positive(),
  signingKey: digest,
  accounts: z.array(z.object({
    ownerId: id,
    entityId: id,
    token: z.string().regex(/^[^\s,]{1,2048}$/),
  }).strict()).min(1),
}).strict();
const descriptor = z.object({ entityId: id, sourceId: id, sourceGroupId: id, signature: digest }).strict();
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
const validation = z.object({
  results: z.tuple([z.object({ bundle_id: id, status: z.string() })]),
});
const loopback = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const unavailable = () => new ApiError("draining", "Protected history is unavailable.");
const denied = () => new ApiError("forbidden", "Protected history is unavailable.");

function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); }
  catch { return undefined; }
}

export interface DiandiHistoryAdapter extends TurnEvidenceGate {
  authorize(principal: Principal, session: Session, metadata: Record<string, unknown>,
    idempotencyKey: string | undefined): TurnEvidenceAuthority;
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
  if (accounts.size !== cfg.accounts.length || new Set(cfg.accounts.map(account => account.token)).size !== cfg.accounts.length) {
    throw new Error("Protected history requires distinct account grants");
  }
  const signingKey = Buffer.from(cfg.signingKey, "hex");

  function account(principal: Principal, session: Session) {
    if (principal.tenantId !== cfg.tenantId || session.tenantId !== principal.tenantId
      || session.userId !== principal.userId || session.agentId !== cfg.agentId || session.agentVersion !== cfg.agentVersion) return;
    return accounts.get(principal.userId);
  }

  async function post(path: string, principal: Principal, token: string, payload: object, signal: AbortSignal | undefined, key?: string) {
    try {
      const deadline = AbortSignal.timeout(2_500);
      const response = await fetch(new URL(path, origin), {
        method: "POST", redirect: "error",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json",
          "x-diandi-expected-tenant": principal.tenantId, "x-diandi-expected-owner": principal.userId,
          ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify(payload), signal: signal ? AbortSignal.any([deadline, signal]) : deadline,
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

  return {
    authorize(principal, session, metadata, key) {
      const trusted = account(principal, session);
      const request = descriptor.safeParse(metadata.diandiHistory);
      if (!trusted || !request.success || !key || metadata.diandiFeedbackKey !== key) throw denied();
      const { entityId, sourceId, sourceGroupId, signature } = request.data;
      if (entityId !== trusted.entityId) throw denied();
      const expected = createHmac("sha256", signingKey)
        .update(JSON.stringify([principal.tenantId, principal.userId, session.id, key, entityId, sourceId, sourceGroupId]))
        .digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) throw denied();
      return {
        publicMetadata: { ...metadata, diandiHistory: true },
        assertDestination(target) {
          const url = URL.parse(target instanceof Request ? target.url : String(target));
          if (!url || !["127.0.0.1", "[::1]"].includes(url.hostname) || !["http:", "https:"].includes(url.protocol)
            || url.username || url.password) throw denied();
        },
        async prepare(turnId, signal) {
          const result = bundle.safeParse(await post("/v1/context:prepare", principal, trusted.token, {
            turn_ref: { session_id: session.id, turn_id: turnId },
            purpose: "respond_to_record", about_entity_id: entityId,
            current_input: { source_id: sourceId, source_group_id: sourceGroupId },
            domains: ["hydration"], time_basis: "recorded_at", token_budget: 1_200, max_items: 8, deadline_ms: 1_800,
          }, signal, `turn-context-${turnId}`));
          if (!result.success) throw unavailable();
          const { bundle_id, bundle_hash, canonical_injection, expires_at } = result.data;
          if (Buffer.byteLength(canonical_injection, "utf8") > 32_768
            || !injection.safeParse(parseJson(canonical_injection)).success
            || !(Date.parse(expires_at) > Date.now())
            || bundle_hash !== "sha256:" + createHash("sha256").update(canonical_injection, "utf8").digest("hex")) {
            throw unavailable();
          }
          return { bundleId: bundle_id, canonicalInjection: canonical_injection };
        },
      };
    },
    async validate(principal, session, bundleId, signal) {
      const trusted = account(principal, session);
      if (!trusted) return false;
      const result = validation.safeParse(await post("/v1/bundles:validate", principal, trusted.token,
        { bundle_ids: [bundleId], deadline_ms: 800 }, signal));
      return result.success && result.data.results[0].bundle_id === bundleId && result.data.results[0].status === "valid";
    },
  };
}
