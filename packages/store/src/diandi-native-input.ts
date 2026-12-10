import { createHash } from "node:crypto";
import type { Item } from "@agent-service/protocol";

export interface DiandiNativeInputScope {
  tenantId: string;
  ownerId: string;
  sourceSystemId: string;
}

export interface DiandiNativeInputPlan extends DiandiNativeInputScope {
  sessionId: string;
  itemId: string;
  entityId: string;
  sourceId: string;
  sourceGroupId: string;
  idempotencyKey: string;
  createdAtMs: number;
  payloadSha256: string;
}

export interface DiandiNativeInputClaim extends DiandiNativeInputPlan {
  attempts: number;
}

export type DiandiNativeInputOutcome =
  | { state: "applied"; operationId: string }
  | { state: "suppressed" | "blocked" };

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** The first-write bytes are rebuilt from the original durable item, with no second copy of user text. */
export function diandiNativeInputBody(
  plan: Omit<DiandiNativeInputPlan, "payloadSha256">, item: Item,
): string | undefined {
  if (item.type !== "userMessage" || item.status !== "completed" || item.id !== plan.itemId
    || item.sessionId !== plan.sessionId || item.createdAtMs !== plan.createdAtMs || item.content.length !== 1) return;
  const part = item.content[0];
  if (part?.type !== "text" || !part.text.trim() || /[\u0000\uD800-\uDFFF]/u.test(part.text)
    || Buffer.byteLength(part.text, "utf8") > 4_096) return;
  return JSON.stringify({
    mode: "sync",
    source_id: plan.sourceId,
    source_group_id: plan.sourceGroupId,
    about_entity_id: plan.entityId,
    source_kind: "user_input",
    authority_kind: "user_reported",
    domains: ["conversation.input"],
    origin_ref: {
      source_system_id: plan.sourceSystemId,
      conversation_id: plan.sessionId,
      item_id: plan.itemId,
      origin_revision: 1,
    },
    expected_source_version: 0,
    caller_revision_key: "native-input-v1",
    recorded_at: new Date(plan.createdAtMs).toISOString(),
    timezone: "UTC",
    content: { text: part.text },
  });
}

export function planDiandiNativeInput(
  scope: DiandiNativeInputScope & { entityId: string }, item: Item,
): DiandiNativeInputPlan | undefined {
  const { tenantId, ownerId, sourceSystemId, entityId } = scope;
  const identity = hash(JSON.stringify([tenantId, ownerId, sourceSystemId, item.sessionId, item.id]));
  const plan = {
    tenantId, ownerId, sourceSystemId, entityId, sessionId: item.sessionId, itemId: item.id,
    sourceId: `native-input-${identity}`,
    sourceGroupId: `native-group-${identity}`,
    idempotencyKey: `native-first-${identity}`,
    createdAtMs: item.createdAtMs,
  };
  const body = diandiNativeInputBody(plan, item);
  if (body !== undefined) return { ...plan, payloadSha256: hash(body) };
}

export function verifyDiandiNativeInputBody(plan: DiandiNativeInputPlan, item: Item): string | undefined {
  const body = diandiNativeInputBody(plan, item);
  if (body !== undefined && hash(body) === plan.payloadSha256) return body;
}
