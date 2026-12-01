import { describe, expect, it } from "vitest";
import { createChatPage, type PageFetch } from "./helpers/chat-page-harness.js";

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
const recordScope = "a".repeat(64);
const receipt = { status: "committed", operation_id: "operation-1", record_id: "record-1", record_version: 1 };
const saved = (feedback: object = { status: "skipped" }) =>
  ({ receipt, record: { amount: "300", unit: "ml" }, feedback });
const config = { csrfToken: "page-token", baseUrl: "http://127.0.0.1:8080", requestTimeoutMs: 5000, operationTimeoutMs: 20000,
  userId: "synthetic", agentId: "agt_synthetic", agentVersion: 1 };

async function fixture(options: { storage?: Map<string, string>; scope?: string | null; drink(request: PageFetch): Response | Promise<Response> }) {
  const page = await createChatPage({ diandi: true, storage: options.storage, fetch(request) {
    if (request.path === "/api/config") return json({ ...config, ...(options.scope === null ? {} : { recordScope: options.scope ?? recordScope }) });
    if (request.path === "/api/health") return json({ ready: true });
    if (request.path.startsWith("/api/sessions?")) return json({ data: [], nextCursor: null });
    if (request.path.startsWith("/api/diandi/drinks/")) return options.drink(request);
    throw new Error(`Unexpected request ${request.method} ${request.path}`);
  } });
  await page.flush();
  return {
    ...page,
    opens: () => page.node("diandi-open").emit("click"),
    async save(requested = false) {
      page.node("diandi-amount").value = "300";
      page.node("diandi-request-feedback").checked = requested;
      await page.node("diandi-form").emit("submit");
      await page.flush();
    },
    records: () => page.calls.filter(call => call.path.startsWith("/api/diandi/drinks/")),
  };
}

describe("Chat H5 drinking record", () => {
  it("hides the opt-in entry without a configured local product identity", async () => {
    const page = await fixture({ scope: null, drink: () => { throw new Error("RecordService must not be used"); } });
    expect(page.node("diandi-open").hidden).toBe(true);
    expect(page.records()).toHaveLength(0);
    await page.close();
  });

  it("defaults to only save and restores a committed result with GET after refresh", async () => {
    const page = await fixture({ drink: () => json(saved()) });
    await page.opens();
    expect(page.node("diandi-request-feedback").checked).toBe(false);
    await page.save();
    expect(page.records()).toHaveLength(1);
    expect(page.records()[0]).toMatchObject({ method: "POST", body: { amount: "300", requested: false } });
    expect(page.node("diandi-save-state").textContent).toBe("已保存");
    expect(page.node("diandi-feedback").hidden).toBe(true);
    const other = await fixture({ storage: page.storage, scope: "b".repeat(64), drink: () => json({}, 404) });
    expect(other.records()).toHaveLength(0);
    await other.close();
    await page.close();
    const refreshed = await fixture({ storage: page.storage, drink: () => json(saved()) });
    expect(refreshed.records().map(call => [call.method, call.path])).toEqual([["GET", page.records()[0]!.path]]);
    await refreshed.opens();
    expect(refreshed.node("diandi-save-state").textContent).toBe("已保存");
    await refreshed.close();
  });

  it("keeps the original payload and key after an ambiguous POST and only retries on user action", async () => {
    const page = await fixture({ drink: () => json({ error: "upstream_outcome_unknown" }, 502) });
    await page.opens();
    await page.save(true);
    const original = page.records()[0]!;
    expect(page.node("diandi-save-state").textContent).toBe("保存结果待确认");
    await page.close();

    const refreshed = await fixture({ storage: page.storage, drink: call => call.method === "GET" ? json({}, 404) : json(saved({ status: "failed" })) });
    expect(refreshed.records().map(call => call.method)).toEqual(["GET"]);
    expect(refreshed.node("diandi-save-state").textContent).toBe("保存结果待确认");
    await refreshed.opens();
    await refreshed.node("diandi-retry").emit("click");
    const posts = refreshed.records().filter(call => call.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ path: original.path, body: original.body });
    expect(refreshed.node("diandi-save-state").textContent).toBe("已保存");
    expect(refreshed.node("diandi-feedback").textContent).toBe("反馈失败");
    await refreshed.close();
  });

  it("polls pending feedback read-only and displays the result independently of saving", async () => {
    const page = await fixture({ drink: request => json(saved(request.method === "POST" ? { status: "pending" }
      : { status: "completed", text: "已记下 300 毫升水。" })) });
    await page.opens();
    await page.save(true);
    expect(page.node("diandi-save-state").textContent).toBe("已保存");
    expect(page.node("diandi-feedback").textContent).toBe("反馈生成中");
    await page.timer(1200);
    expect(page.records().map(call => call.method)).toEqual(["POST", "GET"]);
    expect(page.node("diandi-feedback").textContent).toBe("已记下 300 毫升水。");
    expect(page.node("diandi-save-state").textContent).toBe("已保存");
    await page.close();
  });
});
