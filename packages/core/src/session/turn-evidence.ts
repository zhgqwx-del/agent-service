import { protectedEvidenceTurnMetadataKey, type Principal, type Session, type Turn } from "@agent-service/protocol";

/** Internal metadata written alongside canonical turn/session state. */
export const evidenceTurnKey = protectedEvidenceTurnMetadataKey;
export const evidenceBundleKey = "__protectedEvidenceBundle";

export function evidenceTurnId(session: Session): string | undefined {
  const turnId = session.metadata?.[evidenceTurnKey];
  return typeof turnId === "string" ? turnId : undefined;
}

export function evidenceBundleId(turn: Turn): string | undefined {
  const bundleId = turn.metadata?.[evidenceBundleKey];
  return typeof bundleId === "string" ? bundleId : undefined;
}

export interface TurnEvidenceAuthority {
  /** Metadata with transport authorization removed, safe for the durable turn. */
  publicMetadata: Record<string, unknown>;
  assertDestination(target: Parameters<typeof fetch>[0]): void;
  prepare(turnId: string, signal: AbortSignal): Promise<{ bundleId: string; canonicalInjection: string }>;
}

export interface TurnEvidenceGate {
  validate(principal: Principal, session: Session, bundleId: string, signal?: AbortSignal): Promise<boolean>;
}
