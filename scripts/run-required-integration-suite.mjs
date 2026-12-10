import { mkdir, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requested = process.argv[2];
if (!requested) throw new Error("usage: run-required-integration-suite.mjs <test-file>");

const testFile = resolve(ROOT, requested);
const relativeTestFile = relative(ROOT, testFile).split(sep).join("/");
const storeSuite = relativeTestFile.startsWith("packages/store/test/")
  && relativeTestFile.endsWith(".mysql.test.ts");
const runnerLifecycleSuite = relativeTestFile
  === "apps/agent-runner/test/ordinary-session-delete-grace-recovery.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/record-assistant-reference.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/provider-compaction.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/mcp-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/mcp-progress-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/mcp-registry-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/mcp-registry-oauth.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/mcp-dcr.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/skills-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/skills-registry-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/hooks-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/tenant-hooks-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/subagents-vertical.mysql.test.ts"
  || relativeTestFile === "apps/agent-runner/test/ordinary-session-usage-retention.mysql.test.ts";
const coreDcrCrashSuite = relativeTestFile === "packages/core/test/mcp-dcr-crash.mysql.test.ts";
if (!storeSuite && !runnerLifecycleSuite && !coreDcrCrashSuite) {
  throw new Error(`refusing non-MySQL integration suite: ${relativeTestFile}`);
}

const reportDir = resolve(ROOT, ".local-run");
// Preserve existing store report names; runner files may share their basename with a store suite.
// Keep both execution records instead of letting the later layer silently overwrite the first.
const reportName = storeSuite ? relativeTestFile.split("/").at(-1) : relativeTestFile.replaceAll("/", "__");
const variant = process.env.AGENT_SERVICE_DIANDI_019 === "1" ? ".diandi-019"
  : process.env.AGENT_SERVICE_DIANDI_015 === "1" ? ".diandi-015"
  : process.env.AGENT_SERVICE_DIANDI_013 === "1" ? ".diandi-013"
  : process.env.AGENT_SERVICE_DIANDI_012 === "1" ? ".diandi-012"
  : process.env.AGENT_SERVICE_DIANDI_011 === "1" ? ".diandi-011"
  : process.env.AGENT_SERVICE_DIANDI_010 === "1" ? ".diandi-010"
  : process.env.AGENT_SERVICE_DIANDI_009 === "1" ? ".diandi-009"
  : process.env.AGENT_SERVICE_DIANDI_008 === "1" ? ".diandi-008"
  : process.env.AGENT_SERVICE_DIANDI_007 === "1" ? ".diandi-007"
  : process.env.AGENT_SERVICE_DIANDI_005 === "1" ? ".diandi-005"
  : process.env.AGENT_SERVICE_DIANDI_004 === "1" ? ".diandi-004"
  : process.env.AGENT_SERVICE_DIANDI_003 === "1" ? ".diandi-003"
  : process.env.AGENT_SERVICE_DIANDI_002 === "1" ? ".diandi-002" : "";
const reportFile = resolve(reportDir, `${reportName}${variant}.json`);
await mkdir(reportDir, { recursive: true });

const vitestEntrypoint = resolve(ROOT, "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(process.execPath, [
  vitestEntrypoint,
  "run",
  relativeTestFile,
  "--reporter=verbose",
  "--reporter=json",
  `--outputFile.json=${reportFile}`,
], {
  cwd: ROOT,
  env: { ...process.env, AGENT_SERVICE_INTEGRATION: "1" },
  stdio: "inherit",
});

if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const report = JSON.parse(await readFile(reportFile, "utf8"));
const expectedSuffix = `/${relativeTestFile}`;
const fileResult = report.testResults?.find((entry) =>
  String(entry.name).split("\\").join("/").endsWith(expectedSuffix),
);
const assertions = fileResult?.assertionResults ?? [];
const passed = assertions.filter((assertion) => assertion.status === "passed").length;
const nonPassed = assertions.filter((assertion) => assertion.status !== "passed");
if (!fileResult || fileResult.status !== "passed" || passed === 0 || nonPassed.length > 0) {
  throw new Error(
    `${relativeTestFile} did not execute cleanly: file=${fileResult?.status ?? "missing"}, `
    + `passed=${passed}, nonPassed=${nonPassed.length}`,
  );
}
console.log(`required integration proof: ${relativeTestFile} executed ${passed} passing tests`);
