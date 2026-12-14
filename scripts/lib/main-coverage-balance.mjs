import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalFile, check, MAIN_SHARD_COUNT } from "./main-coverage-proof.mjs";

const TIMINGS = new URL("../main-coverage-timings.json", import.meta.url);
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const UNMEASURED_FILE_MS = 1_000;

export function validateMainCoverageTimings(value) {
  check(value?.schema === "main-coverage-timings-v1" && Number.isSafeInteger(value.run) && value.run > 0
    && Number.isSafeInteger(value.attempt) && value.attempt > 0, "timings_identity");
  check(value.durationsMs && typeof value.durationsMs === "object" && !Array.isArray(value.durationsMs)
    && Object.keys(value.durationsMs).length > 0, "timings_shape");
  for (const [file, duration] of Object.entries(value.durationsMs)) {
    check(canonicalFile(path.resolve(ROOT, file), ROOT) === file, "timings_path");
    check(Number.isSafeInteger(duration) && duration > 0, "timings_duration");
  }
  return value;
}

export function loadMainCoverageTimings() {
  return validateMainCoverageTimings(JSON.parse(readFileSync(TIMINGS, "utf8")));
}

export function planMainCoverageShards(discovery, durationsMs) {
  check(discovery.length >= MAIN_SHARD_COUNT && new Set(discovery).size === discovery.length, "timing_discovery");
  const weightedFiles = discovery.map((file) => ({
    file,
    duration: Object.hasOwn(durationsMs, file) ? durationsMs[file] : UNMEASURED_FILE_MS,
  }));
  weightedFiles.sort((a, b) => (b.duration - a.duration) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const shards = Array.from({ length: MAIN_SHARD_COUNT }, () => ({ files: [], estimatedMs: 0 }));
  // Place each longest remaining file on the least loaded runner. The fixed
  // shard order decides runner ties, so every runner computes the same partition.
  for (const { file, duration } of weightedFiles) {
    const shard = shards.reduce((lightest, item) => item.estimatedMs < lightest.estimatedMs ? item : lightest);
    shard.files.push(file);
    shard.estimatedMs += duration;
    check(Number.isSafeInteger(shard.estimatedMs), "timings_total");
  }
  for (const shard of shards) shard.files.sort();
  return shards;
}
