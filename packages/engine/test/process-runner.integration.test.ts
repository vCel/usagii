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

/** Hard lifetime of the fixture child and grandchild, so a failure path cannot leak them. */
const FIXTURE_LIFETIME_MS = 30_000;
/** How long the Windows check waits for the grandchild; must stay well below the lifetime. */
const TREE_EXIT_WAIT_MS = 5_000;
if (TREE_EXIT_WAIT_MS * 2 > FIXTURE_LIFETIME_MS) {
  throw new Error('TREE_EXIT_WAIT_MS must stay well below FIXTURE_LIFETIME_MS');
}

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

    // A controlled child that starts one grandchild, publishes its PID atomically (write a temp
    // file, then rename, so the final path never holds a partial write), then idles. The test can
    // then prove the whole tree is gone rather than only the direct child.
    //
    // Both processes have a hard FIXTURE_LIFETIME_MS lifetime, so no failure path can leak them
    // indefinitely: on POSIX a grandchild orphaned before its PID was published is unreachable to
    // the cleanup below, and ProcessRunner makes no descendant guarantee there. The lifetime is a
    // fixed timer, not a parent-exit watcher, so it cannot mask a Windows tree-kill failure: the
    // Windows check gives up long before the grandchild would exit on its own.
    //
    // The child starts the grandchild only after the test writes "go" to its stdin. ProcessRunner
    // assigns the root to its Job Object inside spawnManaged(), after the OS has started it, so a
    // descendant created before that assignment would sit outside the job. Gating on stdin, sent
    // after spawnManaged() returns, guarantees the grandchild is created inside the job.
    //
    // The grandchild's identity cannot go stale before the test reads it: nothing signals it and
    // its only exit is the FIXTURE_LIFETIME_MS timer, so its PID cannot be reused in between.
    const pidFile = join(dir, 'grandchild.pid');
    const childScript = [
      "const { spawn } = require('node:child_process');",
      "const { renameSync, writeFileSync } = require('node:fs');",
      "process.stdin.once('data', () => {",
      `  const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, ${FIXTURE_LIFETIME_MS})'], { stdio: 'ignore' });`,
      '  const target = process.env.USAGII_TEST_PID_FILE;',
      "  writeFileSync(target + '.tmp', String(grandchild.pid));",
      "  renameSync(target + '.tmp', target);",
      '});',
      `setTimeout(() => {}, ${FIXTURE_LIFETIME_MS});`,
    ].join('\n');

    const handle = runner.spawnManaged({
      worktreeRoot: dir,
      command: process.execPath,
      args: ['-e', childScript],
      env: { ...(process.env as Record<string, string>), USAGII_TEST_PID_FILE: pidFile },
      label: 'test-tree',
    });
    let grandchildPid = 0;
    let grandchildStartTime: string | null = null;
    try {
      // spawnManaged() has returned, so on Windows the root is already in its Job Object. Check it
      // really is, so a taskkill fallback cannot pass this test without exercising the job, and
      // only then let the child start the grandchild. Inside the try, so a failed check still
      // stops the root in finally.
      if (process.platform === 'win32') {
        expect(handle.job).not.toBeNull();
      }
      handle.process.stdin?.write('go\n');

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
      // Record (pid, kernel start time) while the grandchild is certainly ours, so cleanup can
      // refuse to kill a reused PID. Only Windows exposes a start time; null elsewhere.
      grandchildStartTime = queryProcessStartTime(grandchildPid);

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
        expect(await waitUntil(() => !isAlive(grandchildPid), TREE_EXIT_WAIT_MS)).toBe(true);
      }
    } finally {
      // Never leave the fixture running, whichever assertion failed.
      await handle.requestStop().catch(() => undefined);
      // Kill the grandchild only with a verified identity, like ProcessRunner.reapOrphans: a PID
      // whose start time no longer matches belongs to some other process and is left alone. With
      // no verifiable identity (POSIX, or a PID never captured), FIXTURE_LIFETIME_MS bounds it.
      if (
        grandchildPid > 0 &&
        grandchildStartTime !== null &&
        queryProcessStartTime(grandchildPid) === grandchildStartTime
      ) {
        try {
          process.kill(grandchildPid, 'SIGKILL');
        } catch {
          // Exited between the check and the kill.
        }
      }
    }
  });
});
