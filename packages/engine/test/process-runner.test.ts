import { afterEach, describe, expect, test } from 'bun:test';
import type { ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ProcessLedgerStore,
  ProcessRunner,
  queryProcessStartTime,
} from '../src/process/process-runner';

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
