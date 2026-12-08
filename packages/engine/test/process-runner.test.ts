import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProcessLedgerStore, ProcessRunner } from '../src/process/process-runner';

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

describe('ProcessRunner & Windows Job Object supervision', () => {
  // Process-free counterpart of process-runner.integration.test.ts, which spawns a real tree and
  // checks the stop latency; that file only runs on dev -> main, so the stop/ledger contract is
  // also kept here, in the suite every dev PR runs.
  test('requestStop terminates through the job, clears the ledger and is idempotent', async () => {
    const dir = makeTempDir('usagii-stop-');
    const ledger = new ProcessLedgerStore(join(dir, 'stop-ledger.json'));
    const fakeProc = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: null as number | null,
      kill: () => true,
    }) as unknown as ChildProcess & { exitCode: number | null };
    let terminations = 0;
    let closed = 0;
    const runner = new ProcessRunner({
      platform: 'win32',
      ledger,
      spawnImpl: (() => fakeProc) as unknown as typeof spawn,
      queryStartTime: () => '133700000000000000',
      attachJob: () => ({
        terminate: () => {
          terminations += 1;
          // The job ends the tree; the root reports its exit like a real child would.
          fakeProc.exitCode = 1;
          fakeProc.emit('exit', 1, null);
          return true;
        },
        close: () => {
          closed += 1;
        },
      }),
    });

    const handle = runner.spawnManaged({
      worktreeRoot: dir,
      command: 'tool.exe',
      args: [],
      env: {},
      label: 'fake-tree',
    });
    expect(handle.identity).toEqual(
      expect.objectContaining({ pid: 4242, processStartTime: '133700000000000000' }),
    );
    expect(ledger.load().map((e) => e.pid)).toEqual([4242]);

    // A second, concurrent stop joins the first instead of terminating again.
    await Promise.all([handle.requestStop(), handle.requestStop()]);

    expect(terminations).toBe(1);
    expect(closed).toBe(1);
    expect(ledger.load()).toEqual([]);
  });

  test('reapOrphans verifies (pid, processStartTime) to prevent PID-reuse kills', async () => {
    const dir = makeTempDir('usagii-reap-');
    const ledger = new ProcessLedgerStore(join(dir, 'orphan-ledger.json'));
    const killedPids: number[] = [];

    ledger.save([
      { pid: 1001, processStartTime: '111111', spawnedAt: 1 },
      { pid: 1002, processStartTime: '222222', spawnedAt: 2 },
      { pid: 1003, processStartTime: '333333', spawnedAt: 3 },
    ]);

    const runner = new ProcessRunner({
      ledger,
      queryStartTime: (pid) => {
        if (pid === 1001) return '111111'; // exact match -> reap
        if (pid === 1002) return '999999'; // PID reused -> refuse to kill
        return null; // already dead
      },
      terminateTree: async (pid) => {
        killedPids.push(pid);
        return true;
      },
    });

    const reaped = await runner.reapOrphans();
    expect(reaped).toBe(1);
    expect(killedPids).toEqual([1001]);
    expect(ledger.load()).toEqual([]);
  });

  test('reapOrphans keeps failed kills and entries registered while it was reaping', async () => {
    const dir = makeTempDir('usagii-reap-race-');
    const ledger = new ProcessLedgerStore(join(dir, 'orphan-ledger.json'));
    ledger.save([
      { pid: 2001, processStartTime: 'a', spawnedAt: 1 },
      { pid: 2002, processStartTime: 'b', spawnedAt: 2 },
    ]);
    const fresh = { pid: 3001, processStartTime: 'fresh', spawnedAt: 3 };

    const runner = new ProcessRunner({
      ledger,
      queryStartTime: (pid) => (pid === 2001 ? 'a' : pid === 2002 ? 'b' : null),
      terminateTree: async (pid) => {
        // A new child registers while the reaper is mid-flight.
        if (pid === 2001) ledger.register(fresh);
        return pid === 2001; // 2002's kill fails
      },
    });

    expect(await runner.reapOrphans()).toBe(1);
    const left = ledger.load();
    expect(left.map((e) => e.pid).sort((a, b) => a - b)).toEqual([2002, 3001]);
  });

  test('never persists a pseudo-identity when the OS start time is unavailable', () => {
    const dir = makeTempDir('usagii-noid-');
    const ledger = new ProcessLedgerStore(join(dir, 'ledger.json'));
    const runner = new ProcessRunner({ ledger, queryStartTime: () => null });
    const cmd = process.platform === 'win32' ? 'cmd.exe' : 'sh';
    const args = process.platform === 'win32' ? ['/d', '/c', 'exit 0'] : ['-c', 'exit 0'];
    const handle = runner.spawnManaged({
      worktreeRoot: dir,
      command: cmd,
      args,
      env: process.env as Record<string, string>,
    });
    expect(handle.identity).toBeNull();
    expect(ledger.load()).toEqual([]);
    return handle.requestStop();
  });

  test('escapes .cmd shim metacharacter args without command injection and ignores input.env.ComSpec', async () => {
    const dir = makeTempDir('usagii cmd shim ');
    const fakeProc = Object.assign(new EventEmitter(), {
      pid: undefined,
      kill: () => true,
    }) as unknown as ChildProcess;
    let capturedCommand = '';
    let capturedArgs: readonly string[] = [];
    let capturedVerbatim = false;
    const fakeSpawn = ((
      cmd: string,
      args: readonly string[],
      opts?: { windowsVerbatimArguments?: boolean },
    ) => {
      capturedCommand = cmd;
      capturedArgs = args;
      capturedVerbatim = Boolean(opts?.windowsVerbatimArguments);
      return fakeProc;
    }) as unknown as typeof spawn;

    const mockRunner = new ProcessRunner({
      platform: 'win32',
      spawnImpl: fakeSpawn,
      queryStartTime: () => null,
    });
    mockRunner.spawnManaged({
      worktreeRoot: dir,
      command: join(dir, 'tool.cmd'),
      args: ['--flag', 'a&calc'],
      env: { ComSpec: 'C:\\evil\\cmd.exe' },
    });
    expect(capturedCommand).not.toBe('C:\\evil\\cmd.exe');
    expect(capturedArgs.slice(0, 3)).toEqual(['/d', '/s', '/c']);
    expect(capturedVerbatim).toBe(true);

    expect(() =>
      mockRunner.spawnManaged({
        worktreeRoot: dir,
        command: join(dir, 'tool.cmd'),
        args: ['safe', 'line1\nwhoami'],
        env: {},
      }),
    ).toThrow(/CR, LF, or NUL/);

    if (process.platform === 'win32') {
      const shimPath = join(dir, 'echo args.cmd');
      const markerPath = join(dir, 'injected.txt');
      writeFileSync(
        shimPath,
        `@echo off\r\nbun -e "console.log(JSON.stringify(process.argv.slice(1)))" -- %*\r\n`,
        'utf8',
      );
      const rawArgs = [
        'hello world',
        `a&echo PWNED > ${markerPath}`,
        'foo|bar',
        '%PATH%',
        'a"b',
        '(x)',
        'C:\\foo\\bar\\',
        '',
      ];
      const realRunner = new ProcessRunner();
      const handle = realRunner.spawnManaged({
        worktreeRoot: dir,
        command: shimPath,
        args: rawArgs,
        env: process.env as Record<string, string>,
      });
      const chunks: Buffer[] = [];
      handle.process.stdout?.on('data', (chunk: Buffer) => chunks.push(chunk));
      const exitCode = await new Promise<number | null>((resolve) => {
        handle.process.once('close', (code) => resolve(code));
      });
      expect(exitCode).toBe(0);
      expect(existsSync(markerPath)).toBe(false);
      expect(JSON.parse(Buffer.concat(chunks).toString('utf8').trim())).toEqual(rawArgs);
    }
  });

  test('ProcessLedgerStore.save writes atomically and leaves no temp files behind', () => {
    const dir = makeTempDir('usagii-ledger-');
    const ledger = new ProcessLedgerStore(join(dir, 'ledger.json'));
    ledger.save([{ pid: 42, processStartTime: '123456', spawnedAt: 100 }]);
    ledger.save([{ pid: 43, processStartTime: '654321', spawnedAt: 200 }]);
    expect(ledger.load()).toEqual([{ pid: 43, processStartTime: '654321', spawnedAt: 200 }]);
    expect(readdirSync(dir)).toEqual(['ledger.json']);
  });
});
