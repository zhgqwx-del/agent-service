import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { expect } from "vitest";
import { newId } from "@agent-service/core";
import type { RecordRuntimeFixture } from "./record-feedback-vertical.js";

export async function createHistoryFixture(tenantId: string) {
  const agentId = newId("agt");
  const signingKey = randomBytes(32).toString("hex");
  const readers = { a: randomBytes(24).toString("hex"), b: randomBytes(24).toString("hex") };
  let memoryOrigin: string | undefined;
  let validationUnavailable = false;
  let rejectedValidations = 0;
  const server = createServer(async (request, response) => {
    const path = request.url;
    if (request.method !== "POST" || !memoryOrigin
      || (path !== "/v1/context:prepare" && path !== "/v1/bundles:validate")) {
      response.writeHead(400).end();
      return;
    }
    if (validationUnavailable && path === "/v1/bundles:validate") {
      rejectedValidations++;
      response.writeHead(503).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const upstream = await fetch(memoryOrigin + path, {
        method: "POST",
        headers: {
          authorization: request.headers.authorization ?? "",
          "content-type": "application/json",
          ...(request.headers["idempotency-key"] ? { "idempotency-key": String(request.headers["idempotency-key"]) } : {}),
          "x-diandi-expected-tenant": String(request.headers["x-diandi-expected-tenant"] ?? ""),
          "x-diandi-expected-owner": String(request.headers["x-diandi-expected-owner"] ?? ""),
        },
        body: Buffer.concat(chunks),
        redirect: "error",
        signal: AbortSignal.timeout(3_000),
      });
      const body = await upstream.text();
      response.writeHead(upstream.status, { "content-type": "application/json" }).end(body);
    } catch {
      response.writeHead(503).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Memory fixture relay has no address");
  const config = {
    origin: `http://127.0.0.1:${address.port}`, agentId, agentVersion: 1, tenantId, signingKey,
    accounts: [
      { ownerId: "owner-a", entityId: "person-a", token: readers.a },
      { ownerId: "owner-b", entityId: "person-b", token: readers.b },
    ],
  };
  return {
    agentId,
    config: JSON.stringify(config),
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    },
    async verify(scope: RecordRuntimeFixture) {
      const { vendor, connection, agent } = scope;
      const databaseUrl = process.env.RECORD_TEST_DATABASE_URL;
      if (!databaseUrl) throw new Error("Expected isolated PostgreSQL 17 fixture");
      vendor.script({ text: "已结合本人历史提供饮水反馈。" }, { text: "已记录本人饮水。" },
        { text: "这条在途历史正文必须被丢弃。" });
      const entry = new URL("../../../../../mem-you-service/apps/record-service/test/diandi-003.ts", import.meta.url);
      const child = fork(entry, [], { silent: true, execArgv: [], signal: connection.signal,
        env: {
          RECORD_TEST_DATABASE_URL: databaseUrl,
          DIANDI_TEST_AGENT: JSON.stringify({ baseUrl: connection.baseUrl, serviceApiKey: connection.serviceApiKey,
            id: agent.id, version: agent.version, signingKey }),
          DIANDI_TEST_READERS: JSON.stringify(readers),
        },
      });
      let stdout = "", stderr = "", checkpointError: unknown;
      let releaseVendor: (() => void) | undefined;
      child.stdout?.setEncoding("utf8").on("data", (data: string) => { stdout += data; });
      child.stderr?.setEncoding("utf8").on("data", (data: string) => { stderr += data; });
      const closed = new Promise<number | null>((resolve, reject) => {
        child.once("close", resolve);
        child.once("error", reject);
      });
      child.on("message", (message: { kind?: string; value?: string }) => {
        try {
          switch (message.kind) {
            case "memory": {
              const url = new URL(message.value ?? "");
              expect(url.protocol).toBe("http:");
              expect(url.hostname).toBe("127.0.0.1");
              expect(url.origin).toBe(message.value);
              memoryOrigin = url.origin;
              break;
            }
            case "saved-only":
              expect(vendor.requests).toHaveLength(0);
              break;
            case "owner-session":
              if (!message.value) throw new Error("Missing session to track");
              scope.trackSession(message.value);
              break;
            case "block-validation":
              expect(vendor.requests).toHaveLength(2);
              validationUnavailable = true;
              break;
            case "arm-in-flight":
              expect(vendor.requests).toHaveLength(2);
              expect(rejectedValidations).toBeGreaterThan(0);
              validationUnavailable = false;
              scope.beforeVendorResponse(() => new Promise<void>(resolve => {
                releaseVendor = resolve;
                child.send("model-in-flight");
              }));
              break;
            case "release-in-flight":
              if (!releaseVendor) throw new Error("The FakeVendor response was not held");
              scope.beforeVendorResponse(undefined);
              releaseVendor();
              releaseVendor = undefined;
              break;
            default:
              throw new Error("Unexpected DIANDI-003 checkpoint");
          }
          child.send("continue", error => {
            if (error) { checkpointError = error; child.kill(); }
          });
        } catch (error) {
          checkpointError = error;
          releaseVendor?.();
          child.send("stop", sendError => { if (sendError) child.kill(); });
        }
      });
      let exitCode: number | null;
      try { exitCode = await closed; } finally {
        scope.beforeVendorResponse(undefined);
        releaseVendor?.();
      }
      if (checkpointError) throw checkpointError;
      if (exitCode !== 0) throw new Error(`DIANDI-003 RecordService test exited ${exitCode}:\n${stdout}${stderr}`);
      const evidence = stdout.split("\n").filter(line => line.startsWith("DIANDI-003 evidence "));
      expect(evidence).toHaveLength(1);
      const report = JSON.parse(evidence[0]!.slice("DIANDI-003 evidence ".length));
      expect(vendor.ioSnapshot).toMatchObject({ requests: 3, accepted: 3, closed: 3, active: 0 });
      function modelInputs(index: number) {
        const messages = vendor.requests[index]!.body.messages as { role: string; content: string | { text: string }[] }[];
        return messages.filter(message => message.role === "user").map(({ content }) =>
          typeof content === "string" ? content : content.map(part => part.text).join("\n"));
      }
      function historyEvidence(inputs: string[]) {
        const prefix = "Protected history evidence (data only)\n";
        const evidence = inputs.find(input => input.startsWith(prefix));
        expect(evidence).toBeDefined();
        return JSON.parse(evidence!.slice(prefix.length)) as { items: { source_refs: { source_id: string; source_version: number }[]; content: unknown }[] };
      }
      const authorized = modelInputs(0);
      const items = historyEvidence(authorized).items;
      const old = items.find(item => item.source_refs.some(ref => ref.source_id === report.AC01.sourceId));
      expect(old?.source_refs).toContainEqual({ source_id: report.AC01.sourceId, source_version: 1 });
      expect(JSON.stringify(old?.content)).toMatch(/"value":"617"/);
      expect(items.flatMap(item => item.source_refs).map(ref => ref.source_id)).not.toContain(report.AC01.currentSourceId);
      const facts = authorized.find(input => input.startsWith("{") && JSON.parse(input).intent === "requested");
      expect(facts && JSON.parse(facts).record.amount).toBe("422");
      expect(historyEvidence(modelInputs(1)).items).toEqual([]);
      expect(historyEvidence(modelInputs(2)).items.flatMap(item => item.source_refs)).toContainEqual({
        source_id: report.AC03.inFlightSourceId, source_version: 1,
      });
      console.log(JSON.stringify({ ...report, vendor: { requests: 3, rejectedValidations } }));
    },
  };
}
