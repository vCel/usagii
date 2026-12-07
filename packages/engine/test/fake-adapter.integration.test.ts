import { beforeEach, describe, expect, mock, test } from 'bun:test';
import type { OfficialBinaryRouteConfig } from '../src/adapters/config';
import { createAdapter } from '../src/adapters/factory';
import { createFakeAdapter } from '../src/adapters/fake/adapter';
import { mulberry32 } from '../src/adapters/fake/rng';
import { type DisplayBatch, DisplayBatchScheduler } from '../src/stream/scheduler';

// Integration suite: `mock.module` below replaces env-access / fs-access process-wide, so this file must run in its own
// global (`bun run test:integration` passes `--isolate`) and never in the shared-global parallel default suite.
const readEnvSpy = mock(() => undefined);
const readTextFileSpy = mock(() => '');
const fileExistsSpy = mock(() => false);
const statFileSizeSpy = mock(() => 0);
const listDirectoriesSpy = mock(() => [] as string[]);

void mock.module('../src/adapters/env-access', () => ({
  readEnv: readEnvSpy,
  readEnvWithLegacy: readEnvSpy,
  legacyEnvName: () => null,
}));

void mock.module('../src/adapters/fs-access', () => ({
  readTextFile: readTextFileSpy,
  fileExists: fileExistsSpy,
  statFileSize: statFileSizeSpy,
  listDirectories: listDirectoriesSpy,
}));

const FAKE_ROUTE: OfficialBinaryRouteConfig = {
  kind: 'officialBinary',
  harnessId: 'fake',
  binaryPath: 'fake-harness.exe',
  loginOwner: 'vendor-cli',
};

beforeEach(() => {
  readEnvSpy.mockClear();
  readTextFileSpy.mockClear();
  fileExistsSpy.mockClear();
  statFileSizeSpy.mockClear();
  listDirectoriesSpy.mockClear();
});

describe('mulberry32 seeded PRNG', () => {
  test('same seed produces identical sequence; different seed differs', () => {
    const a = mulberry32(42);
    const b = mulberry32(42);
    const c = mulberry32(99);
    const seqA = Array.from({ length: 8 }, () => a());
    const seqB = Array.from({ length: 8 }, () => b());
    const seqC = Array.from({ length: 8 }, () => c());
    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
  });
});

describe('FakeAdapter (R7 + R8)', () => {
  test('constructs through createAdapter on the officialBinary route shape and probes capabilities', async () => {
    const adapter = createAdapter(FAKE_ROUTE, {
      fake: () => createFakeAdapter({ seed: 7, tokenCount: 6, tokensPerSec: 1000 }),
    });
    const caps = await adapter.probe();
    expect(caps.routeKind).toBe('officialBinary');
    expect(caps.observableTurnEnd).toBe(true);
    expect(caps.usage).toBe(true);
  });

  test('same seed produces identical token sequence and settles with usage', async () => {
    const runOnce = async (seed: number) => {
      const adapter = createFakeAdapter({ seed, tokenCount: 12, tokensPerSec: 2000 });
      const tokens: string[] = [];
      for await (const ev of adapter.start({ turnId: 't1', prompt: 'hello' }, { mode: 'ask' })) {
        if (ev.kind === 'text') tokens.push(ev.text);
      }
      const settled = await adapter.settle();
      return { tokens, settled };
    };

    const first = await runOnce(12345);
    const second = await runOnce(12345);
    expect(first.tokens).toEqual(second.tokens);
    expect(first.tokens.length).toBe(12);
    expect(first.settled.outcome).toBe('completed');
    expect(first.settled.usage.outputTokens).toBe(12);
    expect(first.settled.usage.provenance).toBe('reported');
  });

  test('requestStop halts stream early and settle reports stopped with partial usage', async () => {
    const adapter = createFakeAdapter({ seed: 5, tokenCount: 500, tokensPerSec: 200 });
    const received: string[] = [];
    for await (const ev of adapter.start({ turnId: 't2', prompt: 'long' }, { mode: 'build' })) {
      if (ev.kind === 'text') {
        received.push(ev.text);
        if (received.length === 4) {
          const stop = await adapter.requestStop();
          expect(stop.stopped).toBe(true);
        }
      }
    }
    const settled = await adapter.settle();
    expect(received.length).toBeGreaterThanOrEqual(4);
    expect(received.length).toBeLessThan(500);
    expect(settled.outcome).toBe('stopped');
    expect(settled.usage.outputTokens).toBe(received.length);
  });

  test('reads zero credential env vars or files across probe, start, stop and settle (AC6)', async () => {
    const adapter = createFakeAdapter({ seed: 1, tokenCount: 5, tokensPerSec: 2000 });
    await adapter.probe();
    for await (const _ of adapter.start({ turnId: 't3', prompt: 'audit' }, { mode: 'ask' })) {
      // consume
    }
    await adapter.settle();
    expect(readEnvSpy).not.toHaveBeenCalled();
    expect(readTextFileSpy).not.toHaveBeenCalled();
    expect(fileExistsSpy).not.toHaveBeenCalled();
  });
});

describe('DisplayBatchScheduler (blueprint §4: 16 ms + bounded queue)', () => {
  test('coalesces tokens per 16 ms tick losslessly in order', async () => {
    const batches: DisplayBatch[] = [];
    const sched = new DisplayBatchScheduler({
      intervalMs: 16,
      maxQueueBytes: 4096,
      onBatch: (b) => batches.push(b),
    });
    sched.push('s1', 'hello ');
    sched.push('s1', 'world');
    await new Promise((r) => setTimeout(r, 35));
    sched.stop();
    expect(batches.length).toBe(1);
    expect(batches[0]?.deltas[0]?.text).toBe('hello world');
    expect(batches[0]?.deltas[0]?.byteStart).toBe(0);
  });

  test('enforces bounded queue high-water mark by signalling reset rather than growing unbounded', () => {
    const resets: string[] = [];
    const sched = new DisplayBatchScheduler({
      intervalMs: 1000,
      maxQueueBytes: 10,
      onBatch: () => undefined,
      onHighWater: (streamId) => resets.push(streamId),
    });
    sched.push('s1', '12345678');
    sched.push('s1', '90123456');
    sched.stop();
    expect(resets).toEqual(['s1']);
    expect(sched.queuedBytes('s1')).toBeLessThanOrEqual(10);
  });
});
