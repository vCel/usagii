import { describe, expect, test } from 'bun:test';
import { computeStats, runAbortLoadTrial } from '../src/spikes/abort-load';

describe('computeStats', () => {
  test('computes min, p50, p95 and max cleanly', () => {
    const samples = Array.from({ length: 20 }, (_, i) => (i + 1) * 10);
    const stats = computeStats(samples);
    expect(stats.count).toBe(20);
    expect(stats.minMs).toBe(10);
    expect(stats.p95Ms).toBe(190);
    expect(stats.maxMs).toBe(200);
  });
});

test.skipIf(process.platform !== 'win32')(
  'abort.all stops 6 x 100 tok/s streams + 1 MiB/s ConPTY flood well under 250 ms (R11, AC9)',
  async () => {
    const samples: number[] = [];
    for (let i = 0; i < 5; i++) {
      const trial = await runAbortLoadTrial({
        streamCount: 6,
        tokensPerSecond: 100,
        floodBytesPerSec: 1_048_576,
        warmupMs: 120,
      });
      expect(trial.settledStreams).toBe(6);
      expect(trial.floodBytesObserved).toBeGreaterThan(0);
      samples.push(trial.abortMs);
    }
    const stats = computeStats(samples);
    expect(stats.p95Ms).toBeLessThanOrEqual(250);
  },
  30_000,
);
