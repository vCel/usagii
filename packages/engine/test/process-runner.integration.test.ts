import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ProcessLedgerStore,
  ProcessRunner,
  queryProcessStartTime,
} from '../src/process/process-runner';

// Starts a real child process and measures stop latency against a wall-clock budget, so it runs
// in the serial integration suite (AGENTS.md section 7): under the parallel core suite the
// shared runner's CPU contention made the 250 ms budget flaky (CI saw 340 ms).

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('ProcessRunner stop latency (integration)', () => {
  test('requestStop terminates child tree within <250ms p95 and clears ledger', async () => {
    const dir = makeTempDir('usagii-proc-');
    const ledger = new ProcessLedgerStore(join(dir, 'proc-ledger.json'));
    const runner = new ProcessRunner({ ledger });

    const cmd = process.platform === 'win32' ? 'cmd.exe' : 'sh';
    const args =
      process.platform === 'win32'
        ? ['/d', '/c', 'ping -n 30 127.0.0.1 > nul']
        : ['-c', 'sleep 30'];

    const handle = runner.spawnManaged({
      worktreeRoot: dir,
      command: cmd,
      args,
      env: process.env as Record<string, string>,
      label: 'test-sleep',
    });

    // Only Windows exposes a verifiable kernel start time, so only Windows children are ledgered.
    if (process.platform === 'win32') {
      expect(handle.identity?.pid).toBeGreaterThan(0);
      expect(ledger.load().length).toBe(1);
    }

    if (process.platform === 'win32' && handle.identity) {
      expect(queryProcessStartTime(handle.identity.pid)).toBe(handle.identity.processStartTime);
    }

    const start = performance.now();
    await handle.requestStop();
    const elapsedMs = performance.now() - start;

    expect(elapsedMs).toBeLessThan(250);
    expect(ledger.load()).toEqual([]);
  });
});
