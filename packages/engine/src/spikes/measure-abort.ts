import { computeStats, runAbortLoadTrial } from './abort-load';

const TRIALS = 20;
const samples: number[] = [];
let totalFloodBytes = 0;

for (let i = 0; i < TRIALS; i++) {
  const res = await runAbortLoadTrial({
    streamCount: 6,
    tokensPerSecond: 100,
    floodBytesPerSec: 1_048_576,
    warmupMs: 150,
  });
  samples.push(Number(res.abortMs.toFixed(2)));
  totalFloodBytes += res.floodBytesObserved;
}

const stats = computeStats(samples);
console.log(
  JSON.stringify(
    {
      trials: TRIALS,
      load: '6 streams x 100 tok/s + 1 MiB/s ConPTY flood',
      budgetP95Ms: 250,
      passedBudget: stats.p95Ms <= 250,
      stats,
      avgFloodBytesPerTrial: Math.round(totalFloodBytes / TRIALS),
      samples,
    },
    null,
    2,
  ),
);
if (stats.p95Ms > 250) {
  process.exit(1);
}
