import { expect } from "vitest";

const cgroupVariables = ["D4_API_CGROUP", "D4_POSTGRES_CGROUP", "D4_WORKER_CGROUP"] as const;

export function memoryWorkerEnvironment(supportsSplit = true): NodeJS.ProcessEnv {
  const mode = process.env.DIANDI_TEST_ORDERED_WORKER;
  if (mode === undefined) return {};
  if (mode !== "process" || !supportsSplit) throw new Error("This fixture cannot run the selected ordered worker mode");

  const roleVariables = cgroupVariables.filter(variable => process.env[variable]);
  if (roleVariables.length !== 0 && roleVariables.length !== cgroupVariables.length) {
    throw new Error("Use all three P0 role cgroups for a quota-bound Agent integration");
  }
  return { MEMORY_FIXTURE_ORDERED_WORKER: mode,
    ...Object.fromEntries(roleVariables.map(variable => [variable, process.env[variable]])) };
}

export type MemoryWorkerRoles = {
  apiPid?: number;
  workerPid?: number;
  apiLimits?: { cpuCount: number; memoryGiB: number };
  workerLimits?: { cpuCount: number; memoryGiB: number };
  postgresPid?: number;
  postgresLimits?: { cpuCount: number; memoryGiB: number };
};

export function assertMemoryWorkerRoles(roles: MemoryWorkerRoles) {
  if (process.env.DIANDI_TEST_ORDERED_WORKER !== "process") return;
  expect(Number.isSafeInteger(roles.apiPid) && roles.apiPid! > 0).toBe(true);
  expect(Number.isSafeInteger(roles.workerPid) && roles.workerPid! > 0).toBe(true);
  expect(roles.apiPid).not.toBe(roles.workerPid);
  if (!process.env.D4_API_CGROUP) return;
  expect(roles.apiLimits).toMatchObject({ cpuCount: 4, memoryGiB: 8 });
  expect(roles.workerLimits).toMatchObject({ cpuCount: 2, memoryGiB: 4 });
  expect(Number.isSafeInteger(roles.postgresPid) && roles.postgresPid! > 0).toBe(true);
  expect(roles.postgresLimits).toMatchObject({ cpuCount: 4, memoryGiB: 16 });
}
