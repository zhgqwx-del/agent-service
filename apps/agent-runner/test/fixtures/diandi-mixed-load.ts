const lanePeriods = { reads: 200, writes: 500 } as const;
type Lane = keyof typeof lanePeriods;
type Result = {
  planned: number;
  sent: number;
  completed: number;
  overlappingControls: number;
  errors: number;
  latencies: number[];
};

export function startIndependentMemoryLoad(
  actions: Record<Lane, (index: number) => Promise<void>>, duringControls: () => boolean,
) {
  const startedAt = performance.now();
  const timers: Array<ReturnType<typeof setTimeout>> = [];
  const pending = new Set<Promise<void>>();
  const failures: unknown[] = [];
  const statistics = { reads: schedule("reads"), writes: schedule("writes") };
  let finished: ReturnType<typeof report> | undefined;

  function schedule(lane: Lane): Result {
    const result: Result = { planned: 0, sent: 0, completed: 0, overlappingControls: 0, errors: 0, latencies: [] };
    const period = lanePeriods[lane];
    const timer = timers.length;
    function send() {
      const index = result.planned++;
      const scheduledAt = startedAt + period * index;
      if (pending.size >= 20) {
        result.errors++;
        if (!failures.length) failures.push(new Error("Independent mixed load exceeded 20 in-flight requests"));
      } else {
        result.sent++;
        if (duringControls()) result.overlappingControls++;
        const completion: Promise<void> = actions[lane](index).then(() => {
          result.completed++;
          result.latencies.push(performance.now() - scheduledAt);
        }, (error) => {
          result.errors++;
          if (!failures.length) failures.push(error);
        }).finally(() => { pending.delete(completion); });
        pending.add(completion);
      }
      timers[timer] = setTimeout(send, Math.max(0, startedAt + period * (index + 1) - performance.now()));
    }
    timers.push(setTimeout(send, 0));
    return result;
  }

  async function report() {
    timers.forEach(clearTimeout);
    const elapsedSeconds = (performance.now() - startedAt) / 1_000;
    await Promise.all(pending);
    function summary({ latencies, ...result }: Result, readWrite: Lane) {
      const ordered = [...latencies].sort((a, b) => a - b);
      const p99 = ordered[Math.ceil(ordered.length * 0.99) - 1];
      return { ...result, plannedByClock: Math.ceil(elapsedSeconds * 1_000 / lanePeriods[readWrite]),
        completedPerSecond: Math.round(result.completed * 100 / elapsedSeconds) / 100,
        scheduledP99Ms: p99 === undefined ? null : Math.round(p99 * 100) / 100 };
    }
    return { elapsedSeconds, reads: summary(statistics.reads, "reads"), writes: summary(statistics.writes, "writes"), firstFailure: failures[0] };
  }

  return { stop: () => (finished ??= report()) };
}
