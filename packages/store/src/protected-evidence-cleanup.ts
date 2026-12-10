import {
  protectedEvidenceCleanupMetadataKey, protectedEvidenceLifecycleMetadataKey, protectedEvidenceTurnMetadataKey,
  type Session, type Turn,
} from "@agent-service/protocol";
import type { CommitBatch } from "./types.js";

export type ProtectedEvidenceSessionScope = Pick<Session, "tenantId" | "userId" | "agentId" | "agentVersion">;
export interface ProtectedEvidenceSessionRef { sessionId: string; turnId: string; cleanupThroughSeq?: number }
export type ProtectedEvidenceCleanupInput = ProtectedEvidenceSessionRef & Pick<Session, "tenantId" | "userId"> & { throughSeq: number };

export interface ProtectedEvidenceCleanupReceipt {
  throughSeq: number;
  hostSessionRevision: number;
  resetAt: string;
}

export function protectedEvidenceLifecycleTurn(metadata: Session["metadata"]): string | undefined {
  const turn = metadata[protectedEvidenceTurnMetadataKey];
  return metadata[protectedEvidenceLifecycleMetadataKey] === true && typeof turn === "string" ? turn : undefined;
}

export function cleanupReceipt(metadata: Session["metadata"]): ProtectedEvidenceCleanupReceipt | undefined {
  if (!Object.hasOwn(metadata, protectedEvidenceCleanupMetadataKey)) return;
  const receipt = metadata[protectedEvidenceCleanupMetadataKey] as ProtectedEvidenceCleanupReceipt | null;
  if (!receipt || !Number.isSafeInteger(receipt.throughSeq) || receipt.throughSeq < 1
    || !Number.isSafeInteger(receipt.hostSessionRevision) || receipt.hostSessionRevision < 1
    || typeof receipt.resetAt !== "string" || !Number.isFinite(Date.parse(receipt.resetAt))) {
    throw new Error("invalid protected evidence cleanup receipt");
  }
  return receipt;
}

export function protectedEvidenceCleanupPlan(metadata: Session["metadata"], throughSeq: number, now: number) {
  if (!Number.isSafeInteger(throughSeq) || throughSeq < 1) throw new Error("invalid protected evidence change sequence");
  const prior = cleanupReceipt(metadata);
  if (prior && prior.throughSeq > throughSeq) throw new Error("protected evidence cleanup cannot move backwards");
  if (prior?.throughSeq === throughSeq) return { receipt: prior };
  const receipt: ProtectedEvidenceCleanupReceipt = {
    throughSeq, hostSessionRevision: (prior?.hostSessionRevision ?? 0) + 1, resetAt: new Date(now).toISOString(),
  };
  return { receipt, metadata: {
    [protectedEvidenceTurnMetadataKey]: metadata[protectedEvidenceTurnMetadataKey],
    [protectedEvidenceLifecycleMetadataKey]: true,
    [protectedEvidenceCleanupMetadataKey]: receipt,
  } };
}

export function redactProtectedEvidenceTurn(turn: Turn, receipt: ProtectedEvidenceCleanupReceipt): Turn {
  const { partialText: _partialText, metadata: _originalMetadata, ...identity } = turn;
  const feedbackKey = turn.metadata?.diandiFeedbackKey;
  return {
    ...identity, status: "failed", stopReason: "error", completedAtMs: turn.completedAtMs ?? Date.parse(receipt.resetAt),
    error: { code: "protected_evidence_cleared", message: "Protected history is unavailable." },
    metadata: { diandiHistory: true, ...(typeof feedbackKey === "string" ? { diandiFeedbackKey: feedbackKey } : {}) },
  };
}

/** The caller must hold the same session ownership lock used by the cleanup transaction. */
export function fenceClearedProtectedEvidence(metadata: Session["metadata"], batch: CommitBatch): CommitBatch {
  const receipt = cleanupReceipt(metadata);
  if (!receipt || batch.fenceClaim) return batch;
  const turnId = protectedEvidenceLifecycleTurn(metadata);
  const closed = () => new Error("protected evidence has been cleared");
  const settlingUsage = !!batch.usageEntries?.length && batch.usageEntries.every(entry => entry.turnId === turnId)
    && batch.turn?.id === turnId;
  if ((batch.turn && batch.turn.id !== turnId) || (batch.items?.length && !settlingUsage) || batch.blobBindings?.length
    || batch.approvals?.length || batch.idempotency || batch.sessionPatch?.metadata !== undefined
    || batch.sessionPatch?.title !== undefined
    || (batch.sessionPatch?.status && batch.sessionPatch.status.type !== "idle")) throw closed();
  const events = batch.events?.flatMap((event): NonNullable<CommitBatch["events"]> => {
    switch (event.type) {
      // Already-dispatched provider work can still settle ordinary usage and terminal state.
      case "usage/updated": return [event];
      case "item/completed":
        if (settlingUsage && event.item.turnId === turnId) return [];
        throw closed();
      case "turn/completed":
        if (event.turn.id !== turnId) throw closed();
        return [{ ...event, stopReason: "error", turn: redactProtectedEvidenceTurn(event.turn, receipt) }];
      case "session/status/changed":
        if (event.status.type !== "idle") throw closed();
        return [event];
      case "error": return [];
      case "session/archived":
      case "session/unarchived":
      case "session/deleted": return [event];
      default: throw closed();
    }
  });
  return { ...batch, items: undefined, turn: batch.turn && redactProtectedEvidenceTurn(batch.turn, receipt), events };
}
