import { BaseSequencer } from "vitest/node";
import { loadMainCoverageTimings, planMainCoverageShards } from "./main-coverage-balance.mjs";
import { canonicalFile, check, MAIN_SHARD_COUNT } from "./main-coverage-proof.mjs";

export class MainCoverageSequencer extends BaseSequencer {
  async shard(specifications) {
    const { root, shard } = this.ctx.config;
    check(shard?.count === MAIN_SHARD_COUNT && Number.isInteger(shard.index)
      && shard.index >= 1 && shard.index <= MAIN_SHARD_COUNT, "timing_shard");
    const files = specifications.map(({ moduleId }) => canonicalFile(moduleId, root));
    const plan = planMainCoverageShards(files, loadMainCoverageTimings().durationsMs);
    const assigned = new Set(plan[shard.index - 1].files);
    return specifications.filter((_, index) => assigned.has(files[index]));
  }
}
