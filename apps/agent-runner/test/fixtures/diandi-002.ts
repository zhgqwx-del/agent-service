import { fork } from "node:child_process";
import { expect } from "vitest";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

async function runRecordScenario(scope: RecordRuntimeFixture, scenario: "diandi-002" | "diandi-h5") {
  const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error("Set RECORD_TEST_DATABASE_URL to a disposable local PostgreSQL 17 instance");
  const { vendor, connection, agent } = scope;
  vendor.script({ text: "已记下 300 毫升水。" }, { httpError: { status: 400 } });
  const entry = new URL(`../../../../../mem-you-service/apps/record-service/test/${scenario}.ts`, import.meta.url);
  const child = fork(entry, [], { silent: true, execArgv: [], signal: connection.signal,
    env: {
      RECORD_TEST_DATABASE_URL: databaseUrl,
      DIANDI_TEST_AGENT: JSON.stringify({ baseUrl: connection.baseUrl, serviceApiKey: connection.serviceApiKey,
        id: agent.id, version: agent.version }),
    },
  });
  let output = "", diagnostics = "";
  let checkpointError: unknown;
  const trackedIds: string[] = [];
  let savedOnly = false;
  child.stdout?.setEncoding("utf8").on("data", (data: string) => { output += data; });
  child.stderr?.setEncoding("utf8").on("data", (data: string) => { diagnostics += data; });
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("close", resolve);
    child.once("error", reject);
  });
  child.on("message", (message: { kind?: string; id?: string }) => {
    try {
      if (message.kind === "saved-only") {
        expect(savedOnly).toBe(false);
        expect(trackedIds).toEqual([]);
        // All main and compaction traffic goes through this one loopback vendor.
        expect(vendor.ioSnapshot.requests).toBe(0);
        savedOnly = true;
      } else {
        expect(message.kind).toBe("session");
        if (typeof message.id !== "string") throw new Error("Agent session checkpoint has no ID");
        scope.trackSession(message.id);
        trackedIds.push(message.id);
      }
      child.send("continue", error => {
        if (error) { checkpointError = error; child.kill(); }
      });
    } catch (error) {
      checkpointError = error;
      // Reject the child's checkpoint so its node:test cleanup still runs.
      child.send("stop", sendError => { if (sendError) child.kill(); });
    }
  });
  const status = await closed;
  if (checkpointError) throw checkpointError;
  if (status !== 0) throw new Error(`RecordService integration child exited ${status}:\n${output}${diagnostics}`);
  const reports = output.split("\n").filter(line => line.startsWith("DIANDI-002 evidence "));
  expect(reports).toHaveLength(1);
  const report = JSON.parse(reports[0]!.slice("DIANDI-002 evidence ".length));
  expect(savedOnly).toBe(true);
  expect(vendor.ioSnapshot).toMatchObject({ requests: 2, accepted: 2, closed: 2, active: 0 });
  return { report, trackedIds };
}

export async function verifyDiandi002(scope: RecordRuntimeFixture) {
  const { report, trackedIds } = await runRecordScenario(scope, "diandi-002");
  const { feedback, failedFeedback } = report.AC02;
  expect(trackedIds).toEqual([feedback.sessionId, failedFeedback.sessionId]);
  const { vendor } = scope;
  for (const request of vendor.requests) {
    const userMessages = (request.body.messages as Array<{ role: string; content: string | { text: string }[] }>)
      .filter(message => !["system", "developer"].includes(message.role));
    expect(userMessages.map(message => message.role)).toEqual(["user"]);
    const content = userMessages[0]!.content;
    expect(JSON.parse(typeof content === "string" ? content : content.map(part => part.text).join(""))).toEqual({
      intent: "requested",
      record: { amount: "300", unit: "ml", beverage_kind: "water",
        occurred_at: "2026-11-24T14:30:00-08:00", timezone: "America/Los_Angeles" },
      receipt: { status: "committed", record_version: 1 },
    });
  }
  const cold = await scope.openCold();
  const owner = scope.owner;
  const sessions = await cold.listSessions(owner.tenantId, { userId: owner.userId, limit: 10 });
  expect(sessions.data.map(session => session.id).sort()).toEqual([...trackedIds].sort());
  expect(await cold.getTurn(feedback.sessionId, feedback.turnId)).toMatchObject({
    status: "completed", stopReason: "end_turn", steps: 1, toolCalls: 0,
  });
  const items = await cold.listItems(feedback.sessionId, { turnId: feedback.turnId, limit: 10 });
  expect(items.filter(item => item.type === "agentMessage" && item.phase === "finalAnswer")).toEqual([
    expect.objectContaining({ id: feedback.itemId, text: feedback.text, status: "completed", turnId: feedback.turnId }),
  ]);
  expect(await cold.getTurn(failedFeedback.sessionId, failedFeedback.turnId)).toMatchObject({ status: "failed" });
  console.log(JSON.stringify({ ...report, agent: { savedOnlyModelRequests: 0, totalModelRequests: 2, finalItemColdRead: true } }));
}

export async function verifyDiandiH5(scope: RecordRuntimeFixture) {
  const { report, trackedIds } = await runRecordScenario(scope, "diandi-h5");
  const { completedTurn, failedTurn } = report.AC05;
  expect(trackedIds).toEqual([completedTurn.sessionId, failedTurn.sessionId]);
  const cold = await scope.openCold();
  const { tenantId, userId } = scope.owner;
  const sessions = await cold.listSessions(tenantId, { userId, limit: 10 });
  expect(sessions.data.map(session => session.id).sort()).toEqual([...trackedIds].sort());
  expect(await cold.getTurn(completedTurn.sessionId, completedTurn.turnId)).toMatchObject({
    status: "completed", stopReason: "end_turn",
  });
  expect(await cold.getTurn(failedTurn.sessionId, failedTurn.turnId)).toMatchObject({ status: "failed" });
  console.log(JSON.stringify({ ...report, agent: { savedOnlyModelRequests: 0, totalModelRequests: 2 } }));
}
