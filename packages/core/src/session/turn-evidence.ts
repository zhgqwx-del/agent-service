import {
  protectedEvidenceCleanupMetadataKey, protectedEvidenceLifecycleMetadataKey, protectedEvidenceTurnMetadataKey,
  type Principal, type Session, type Turn,
} from "@agent-service/protocol";

/** Internal metadata written alongside canonical turn/session state. */
export const evidenceTurnKey = protectedEvidenceTurnMetadataKey;
export const evidenceBundleKey = "__protectedEvidenceBundle";
export const evidenceLifecycleKey = protectedEvidenceLifecycleMetadataKey;
export const evidenceCleanupKey = protectedEvidenceCleanupMetadataKey;

export function isEvidenceLifecycleSession(session: Session): boolean {
  return session.metadata?.[evidenceLifecycleKey] === true;
}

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
  /** Register the consumer before the first host copy is written. */
  register?(signal: AbortSignal): Promise<void>;
  prepare(turnId: string, signal: AbortSignal): Promise<{
    bundleId: string;
    canonicalInjection: string;
    /** Local reply derived by the authority. The host still binds and validates the bundle. */
    deterministicReply?: string;
  }>;
}

export interface TurnEvidenceGate {
  validate(principal: Principal, session: Session, bundleId: string, signal?: AbortSignal): Promise<boolean>;
}
