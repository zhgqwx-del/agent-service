import { isEvidenceLifecycleSession } from "@agent-service/core";
import type { Item, Principal, Session } from "@agent-service/protocol";
import {
  planDiandiNativeInput, verifyDiandiNativeInputBody, type MysqlSessionStore,
} from "@agent-service/store";
import { z } from "zod";

const id = z.string().max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const config = z.object({
  origin: z.string(),
  tenantId: id,
  agentId: id.max(64),
  agentVersion: z.number().int().safe().positive(),
  sourceSystemId: id,
  accounts: z.array(z.object({
    ownerId: id,
    entityId: id,
    token: z.string().regex(/^[^\s,]{1,2048}$/),
  }).strict()).min(1).max(20),
}).strict();
const receipt = z.object({ status: z.literal("applied"), source_id: id, source_version: z.literal(1), operation_id: id });
const loopbackAddresses = new Set(["127.0.0.1", "::1", "[::1]"]);

type NativeStore = Pick<MysqlSessionStore, "claimDiandiNativeInput" | "settleDiandiNativeInput" | "getSession" | "getItem">;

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
  const upsert = new URL("/v1/sources:upsert", endpoint);
  const accounts = new Map(cfg.accounts.map(account => [account.ownerId, account]));
  if (accounts.size !== cfg.accounts.length || new Set(cfg.accounts.map(account => account.token)).size !== accounts.size) {
    throw invalid();
  }

  function eligibleSession(session: Session, ownerId: string): boolean {
    return session.tenantId === cfg.tenantId && session.userId === ownerId && session.agentId === cfg.agentId
      && session.agentVersion === cfg.agentVersion && !session.parentSessionId && !isEvidenceLifecycleSession(session);
  }

  function plan(principal: Principal, session: Session, item: Item) {
    if (principal.tenantId !== cfg.tenantId || !eligibleSession(session, principal.userId)) return;
    const account = accounts.get(principal.userId);
    if (!account) return;
    return planDiandiNativeInput({
      tenantId: cfg.tenantId, ownerId: account.ownerId, entityId: account.entityId, sourceSystemId: cfg.sourceSystemId,
    }, item);
  }

  function start(store: NativeStore, reportRetry: () => void) {
    const stop = new AbortController();
    let active: Promise<void> | undefined;
    let timer: NodeJS.Timeout | undefined;

    async function dispatch(account: z.infer<typeof config>["accounts"][number]): Promise<void> {
      const claim = await store.claimDiandiNativeInput({
        tenantId: cfg.tenantId, ownerId: account.ownerId, sourceSystemId: cfg.sourceSystemId,
      }, Date.now());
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

      const response = await fetch(upsert, {
        method: "POST", redirect: "error", body,
        headers: {
          authorization: `Bearer ${account.token}`, "content-type": "application/json",
          "idempotency-key": claim.idempotencyKey,
          "x-diandi-expected-tenant": claim.tenantId,
          "x-diandi-expected-owner": claim.ownerId,
        },
        signal: AbortSignal.any([stop.signal, AbortSignal.timeout(2_500)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if ([401, 403, 404, 409, 410, 422].includes(response.status)) {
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

  return { plan, start };
}
