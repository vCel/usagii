import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

/** OS liveness probe: signal 0 throws once the pid no longer exists. */
function isAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Polls `condition` every 15 ms until it holds or `timeoutMs` passes; returns the last result. */
async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) return false;
    await new Promise((r) => setTimeout(r, 15));
  }
  return true;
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

    // A controlled child that starts one long-lived grandchild, publishes its PID atomically
    // (write a temp file, then rename, so the final path never holds a partial write), then
    // idles. The test can then prove the whole tree is gone rather than only the direct child.
    const pidFile = join(dir, 'grandchild.pid');
    const childScript = [
      "const { spawn } = require('node:child_process');",
      "const { renameSync, writeFileSync } = require('node:fs');",
      "const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      'const target = process.env.USAGII_TEST_PID_FILE;',
      "writeFileSync(target + '.tmp', String(grandchild.pid));",
      "renameSync(target + '.tmp', target);",
      'setInterval(() => {}, 1000);',
    ].join('\n');

    const handle = runner.spawnManaged({
      worktreeRoot: dir,
      command: process.execPath,
      args: ['-e', childScript],
      env: { ...(process.env as Record<string, string>), USAGII_TEST_PID_FILE: pidFile },
      label: 'test-tree',
    });

    let grandchildPid = 0;
    try {
      // Only Windows exposes a verifiable kernel start time, so only Windows children are ledgered.
      if (process.platform === 'win32') {
        expect(handle.identity?.pid).toBeGreaterThan(0);
        expect(ledger.load().length).toBe(1);
      }

      if (process.platform === 'win32' && handle.identity) {
        expect(queryProcessStartTime(handle.identity.pid)).toBe(handle.identity.processStartTime);
      }

      // Stop only once the grandchild exists, so the tree really has two levels.
      expect(await waitUntil(() => existsSync(pidFile), 10_000)).toBe(true);
      grandchildPid = Number(readFileSync(pidFile, 'utf8').trim());
      expect(grandchildPid).toBeGreaterThan(0);
      expect(isAlive(grandchildPid)).toBe(true);

      // The latency budget covers the stop operation only.
      const start = performance.now();
      await handle.requestStop();
      const elapsedMs = performance.now() - start;

      expect(elapsedMs).toBeLessThan(250);
      expect(ledger.load()).toEqual([]);
      expect(isAlive(handle.process.pid ?? 0)).toBe(false);
      if (process.platform === 'win32') {
        // The Job Object owns the grandchild, so it dies with the tree. Job termination ends each
        // member asynchronously and requestStop() only waits for the direct child, so allow the
        // grandchild a bounded moment to go (outside the latency budget above). POSIX children
        // are not group leaders here, so ProcessRunner makes no descendant guarantee there.
        expect(await waitUntil(() => !isAlive(grandchildPid), 5_000)).toBe(true);
      }
    } finally {
      // Never leave the fixture running, whichever assertion failed.
      await handle.requestStop().catch(() => undefined);
      if (grandchildPid === 0 && existsSync(pidFile)) {
        grandchildPid = Number(readFileSync(pidFile, 'utf8').trim()) || 0;
      }
      if (isAlive(grandchildPid)) {
        try {
          process.kill(grandchildPid, 'SIGKILL');
        } catch {
          // Already gone.
        }
      }
    }
  });
});
