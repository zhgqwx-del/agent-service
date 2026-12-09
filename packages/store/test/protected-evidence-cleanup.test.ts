import { emptyUsage, protectedEvidenceTurnMetadataKey, type Item, type Turn } from "@agent-service/protocol";
import { expect, it } from "vitest";
import { MemorySessionStore, newUsageId } from "../src/index.js";
import { mkSession, newId } from "./conformance.js";
import { withFixtureSessionAuthority } from "./fixtures/session-authority.js";

it("durably removes the protected turn's copies before receipt and blocks late writes", async () => {
  const store = new MemorySessionStore();
  const session = mkSession("cleanup-tenant", "self");
  const turn: Turn = {
    id: newId("turn"), sessionId: session.id, status: "completed", stopReason: "end_turn",
    seqStart: 2, steps: 1, toolCalls: 0, usage: emptyUsage(), startedAtMs: 2, completedAtMs: 3,
    metadata: { diandiHistory: true, diandiFeedbackKey: "original-operation" }, partialText: "stale partial text",
  };
  const item: Item = {
    id: newId("item"), sessionId: session.id, turnId: turn.id, seq: 0,
    status: "completed", createdAtMs: 2, completedAtMs: 3, type: "agentMessage",
    phase: "finalAnswer", text: "private derived copy",
  };
  const control = { tenantId: session.tenantId, userId: session.userId, sessionId: session.id, turnId: turn.id, throughSeq: 1 };
  await store.createSession(session);
  await withFixtureSessionAuthority(store, session, 0, async writer => {
    const protectedMetadata = { [protectedEvidenceTurnMetadataKey]: turn.id, __protectedEvidenceLifecycle: true };
    await store.commit(writer.admit({
      sessionId: session.id, fence: writer.fence, turn, items: [item], sessionPatch: { metadata: protectedMetadata },
      events: [{ type: "item/completed", sessionId: session.id, emittedAtMs: 3, item }],
    }));
    await expect(store.clearProtectedEvidence({ ...control, userId: "someone-else" })).resolves.toBeNull();
    const receipt = await store.clearProtectedEvidence(control);
    expect(receipt).toMatchObject({ throughSeq: 1, hostSessionRevision: 1 });
    expect(await store.clearProtectedEvidence(control)).toEqual(receipt);
    expect(await store.listItems(session.id, { turnId: turn.id, limit: 20 })).toEqual([]);
    expect(JSON.stringify(await store.readEvents(session.id, 0, 20))).not.toContain("private derived copy");
    const cleared = await store.getTurn(session.id, turn.id);
    expect(cleared).toMatchObject({ status: "failed", metadata: { diandiFeedbackKey: "original-operation" } });
    expect(cleared?.partialText).toBeUndefined();
    await expect(store.commit(writer.admit({ sessionId: session.id, fence: writer.fence, items: [item] })))
      .rejects.toThrow("protected evidence has been cleared");
    await expect(store.commit(writer.admit({ sessionId: session.id, fence: writer.fence, sessionPatch: { metadata: {} } })))
      .rejects.toThrow("protected evidence has been cleared");
    const usage = { ...emptyUsage(), inputTokens: 7, totalTokens: 7 };
    const settled = await store.commit(writer.admit({
      sessionId: session.id, fence: writer.fence, turn, items: [item],
      usageEntries: [{ usageId: newUsageId(), turnId: turn.id, step: 1, provider: "fake", model: "fixture", usage, createdAtMs: 4 }],
      events: [
        { type: "item/completed", sessionId: session.id, emittedAtMs: 4, item },
        { type: "usage/updated", sessionId: session.id, emittedAtMs: 4, turnId: turn.id, step: 1,
          stepUsage: usage, turnUsage: usage, sessionUsage: usage, runtime: { provider: "fake", model: "fixture" } },
      ],
    }));
    expect(settled.events.map(event => event.type)).toEqual(["usage/updated"]);
    expect(await store.getTurn(session.id, turn.id)).toMatchObject({ status: "failed", usage: { inputTokens: 7 } });
    expect(await store.listItems(session.id, { limit: 20 })).toEqual([]);
  });
});
