/**
 * PR #49 round-3 review fixes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolPermissionRule } from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { isAmbiguousTerminalArgv, WorktreeBroker } from '../src/acp/worktree-broker';
import { extractOutlineFallback } from '../src/context/ast-ledger';
import { redactSensitiveText } from '../src/preview/trace-redaction';

const tempDirs: string[] = [];

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeLaunch(): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:mock',
    displayName: 'Mock ACP',
    command: process.execPath,
    args: ['--version'],
    envAllowlist: [],
  });
  registry.setCertification('custom:mock', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-11-22',
  });
  const base = registry.resolveLaunchable('custom:mock');
  return { ...base, manifest: { ...base.manifest, harnessId: 'opencode' } };
}

type CallbackFn = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;

function callbackOf(adapter: AcpAdapter): CallbackFn {
  const target = adapter as unknown as { handleClientCallback: CallbackFn };
  return target.handleClientCallback.bind(adapter);
}

function rule(decision: ToolPermissionRule['decision'], matcher: string): ToolPermissionRule {
  return { id: `r-${decision}-${matcher}`, scope: 'user', decision, matcher };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

describe('isAmbiguousTerminalArgv fails closed for shells (blocking finding / R2)', () => {
  test('a POSIX shell is provable only as `[-flags] -c <one script>`', () => {
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'echo OK'])).toBe(false);
    expect(isAmbiguousTerminalArgv('/bin/bash', ['-l', '-c', 'npm test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('bash', ['-lc', 'npm test'])).toBe(false);
    // Arguments after the script are positional parameters, not command source.
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'ls', 'extra'])).toBe(true);
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'ls "$0"', 'x'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-c', 'npm test', 'rm -rf victim'])).toBe(true);
    // No `-c`, an option with a value, or `--`: the command source cannot be established.
    expect(isAmbiguousTerminalArgv('sh', ['script.sh'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-o', 'pipefail', '-c', 'ls'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-c', '--', 'ls'])).toBe(true);
    // A leading quote is stripped by rule matching.
    expect(isAmbiguousTerminalArgv('sh', ['-c', "'a' && rm 'b'"], { nativeWindows: false })).toBe(
      true,
    );
  });

  test('on native Windows a POSIX shell script with quotes, escapes or globs is opaque', () => {
    expect(isAmbiguousTerminalArgv('bash.exe', ['-c', 'git commit -m "x"'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash.exe', ['-c', 'rm *.tmp'])).toBe(true);
    expect(
      isAmbiguousTerminalArgv('bash', ['-c', 'git commit -m "x"'], { nativeWindows: false }),
    ).toBe(false);
  });

  test('cmd never gets an exemption for boundary-unsafe arguments', () => {
    expect(isAmbiguousTerminalArgv('cmd.exe', ['/c', 'npm test'])).toBe(true);
    expect(isAmbiguousTerminalArgv('cmd', ['/c', 'echo "a & b"'])).toBe(true);
    expect(isAmbiguousTerminalArgv('cmd', ['/c', 'npm', 'test'])).toBe(false);
  });

  test('PowerShell joins the words after -Command; quotes and unsafe options stay opaque', () => {
    expect(isAmbiguousTerminalArgv('pwsh', ['-NoProfile', '-Command', 'npm test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('pwsh', ['-c', 'Write-Output "hi"'])).toBe(true);
    expect(isAmbiguousTerminalArgv('pwsh', ['-WorkingDirectory', 'C:\\a b', '-c', 'ls'])).toBe(
      true,
    );
    expect(isAmbiguousTerminalArgv('powershell.exe', ['-File', 'x y.ps1'])).toBe(true);
    expect(isAmbiguousTerminalArgv('pwsh', ['-Command', '-'])).toBe(true);
  });

  test('wsl checks its inner argv as a Linux argv', () => {
    expect(isAmbiguousTerminalArgv('wsl.exe', ['-e', 'sh', '-c', 'ls', 'extra'])).toBe(true);
    expect(isAmbiguousTerminalArgv('wsl', ['-d', 'Ubuntu', '--', 'npm', 'test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('wsl', ['-e', 'sh', '-c', 'ls'])).toBe(false);
    expect(isAmbiguousTerminalArgv('wsl', ['--unknown', 'x'])).toBe(true);
  });
});

describe('extractOutlineFallback arrow spans (R6, R7)', () => {
  test('a standalone next-line block never becomes the body of an expression-bodied arrow', () => {
    const src = 'const f = () => 1\n{\n  sideEffect();\n}\n';
    const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
    expect(f).toBeDefined();
    expect(f?.endIndex).toBeUndefined();
  });

  test('a next-line `{` right after `=>` is still the arrow body', () => {
    const src = 'const f = () =>\n{\n  return 1;\n}\n';
    expect(extractOutlineFallback('x.ts', src)[0]).toMatchObject({
      name: 'f',
      startIndex: 0,
      endIndex: src.trimEnd().length,
    });
    const sameLine = 'const g = () => {\n  return 1;\n};\n';
    expect(extractOutlineFallback('x.ts', sameLine)[0]?.endIndex).toBeDefined();
  });

  test('a next line starting with a binary operator keeps the extent unknown', () => {
    for (const next of ['% function g() { return 1; }.length', '^ 1', '!== 2']) {
      const src = `const f = () => 10\n${next}\nfunction h() { return 1; }\n`;
      const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
      expect(f?.extentUnknown).toBe(true);
      expect(f?.endIndex).toBeUndefined();
    }
    // A separate statement still ends it.
    const ended = 'const f = () => 10\n!flag && run()\n';
    expect(extractOutlineFallback('x.ts', ended)[0]?.extentUnknown).toBeUndefined();
  });
});

describe('redactSensitiveText overlapping canaries (R13)', () => {
  test('a long repeated-character canary is matched in linear time', () => {
    const text = 'a'.repeat(256 * 1024);
    const started = performance.now();
    expect(redactSensitiveText(text, ['a'.repeat(64 * 1024)])).toBe('[REDACTED]');
    // The per-position re-search took seconds here; a linear matcher takes milliseconds.
    expect(performance.now() - started).toBeLessThan(1_500);
  });

  test('every overlapping occurrence is still redacted (matches a brute-force reference)', () => {
    const brute = (text: string, canaries: string[]): string => {
      const hit = new Array<boolean>(text.length).fill(false);
      for (const c of canaries) {
        if (!c) continue;
        for (let i = 0; i + c.length <= text.length; i += 1) {
          if (text.startsWith(c, i)) for (let j = i; j < i + c.length; j += 1) hit[j] = true;
        }
      }
      let out = '';
      for (let i = 0; i < text.length; ) {
        if (!hit[i]) {
          out += text[i];
          i += 1;
          continue;
        }
        while (i < text.length && hit[i]) i += 1;
        out += '[REDACTED]';
      }
      return out;
    };
    let seed = 7;
    const rand = (n: number): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    const pick = (len: number): string =>
      Array.from({ length: len }, () => 'abx'[rand(3)] as string).join('');
    for (let round = 0; round < 300; round += 1) {
      const text = pick(1 + rand(40));
      const canaries = [pick(1 + rand(4)), pick(1 + rand(6))];
      expect(redactSensitiveText(text, canaries)).toBe(brute(text, canaries));
    }
  });
});

describe('extractOutlineFallback Python owner ranges (R12)', () => {
  test('a class whose multi-line header ends the indent scan early has an unknown extent', () => {
    const src = 'class A(\n    Base,\n):\n    def f(self):\n        return 1\n';
    const outline = extractOutlineFallback('m.py', src);
    expect(outline.find((s) => s.name === 'A')?.extentUnknown).toBe(true);
  });

  test('a block that the scan left inside a triple-quoted string has an unknown extent', () => {
    const src = 'class A:\n    """Doc\nflush left\n    """\n    def f(self):\n        return 1\n';
    expect(extractOutlineFallback('m.py', src).find((s) => s.name === 'A')?.extentUnknown).toBe(
      true,
    );
  });

  test('ordinary Python blocks keep a known extent', () => {
    const src = [
      'class B:',
      '    """Doc."""',
      '    def g(self):',
      '        return 2',
      '',
      '@decorator',
      'def h():',
      '    return 3',
      '',
      'def one(): return 1',
      '',
    ].join('\n');
    for (const s of extractOutlineFallback('m.py', src)) {
      expect(s.extentUnknown).toBeUndefined();
    }
  });
});

describe('WorktreeBroker WSL terminal teardown (R3)', () => {
  const WSL_ROOT = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo';

  function wslBroker(runWsl: (args: readonly string[]) => Promise<boolean>, delays: number[]) {
    const spawned: { command: string; args: string[]; env: Record<string, string> }[] = [];
    const fakeSpawn = ((command: string, args: string[], opts: { env: Record<string, string> }) => {
      const proc = new EventEmitter() as EventEmitter & {
        pid: undefined;
        exitCode: number | null;
        signalCode: string | null;
        stdout: null;
        stderr: null;
        kill: () => boolean;
      };
      proc.pid = undefined;
      proc.exitCode = null;
      proc.signalCode = null;
      proc.stdout = null;
      proc.stderr = null;
      // The `wsl.exe` host exits at once on kill; its Linux children are not visible here.
      proc.kill = () => {
        setTimeout(() => {
          proc.exitCode = 137;
          proc.emit('exit', 137, null);
        }, 1);
        return true;
      };
      spawned.push({ command, args, env: opts.env });
      return proc;
    }) as unknown as typeof import('node:child_process').spawn;
    const broker = new WorktreeBroker({
      worktreeRoot: WSL_ROOT,
      authorizeMutation: async () => true,
      baseEnv: { PATH: 'x', WSLENV: 'FOO/u' },
      fs: {
        realpathSync: (p) => p,
        existsSync: () => true,
        statSync: () => ({ size: 0 }),
        readFileSync: () => '',
        writeFileSync: () => {},
        mkdirSync: () => {},
      },
      spawnImpl: fakeSpawn,
      runWsl,
      wslSweepRetryDelaysMs: delays,
    });
    return { broker, spawned };
  }

  test('a WSL terminal is tagged and stays a survivor until a post-exit Linux sweep succeeds', async () => {
    const sweeps: (readonly string[])[] = [];
    let sweepResult = false;
    const { broker, spawned } = wslBroker(
      async (args) => {
        sweeps.push(args);
        return sweepResult;
      },
      [20],
    );
    const { terminalId } = await broker.terminalCreate({ command: 'npm', args: ['test'] });
    expect(spawned[0]?.command).toBe('wsl.exe');
    const token = spawned[0]?.env.USAGII_AUTO_VERIFY_RUN_ID ?? '';
    expect(token.startsWith('usagii-term-')).toBe(true);
    expect(spawned[0]?.env.WSLENV).toBe('FOO/u:USAGII_AUTO_VERIFY_RUN_ID');

    await broker.terminalKill(terminalId);
    // The host exited, but the first Linux sweep could not confirm the tagged children gone.
    expect(sweeps).toHaveLength(1);
    expect(sweeps[0]).toEqual(expect.arrayContaining(['-d', 'Ubuntu', '--exec', 'sh', '-c']));
    expect(sweeps[0]?.at(-1)).toContain(token);
    expect(broker.survivingTerminalCount).toBe(1);
    sweepResult = true;
    await broker.whenNoSurvivingTerminals();
    expect(sweeps).toHaveLength(2);
    expect(broker.survivingTerminalCount).toBe(0);
  });

  test('when every sweep fails the terminal stays a survivor', async () => {
    const { broker } = wslBroker(async () => false, [1, 1]);
    const { terminalId } = await broker.terminalCreate({ command: 'npm', args: ['test'] });
    await broker.terminalRelease(terminalId);
    await sleep(30);
    expect(broker.survivingTerminalCount).toBe(1);
  });
});

describe('ApprovalPolicyEngine lifecycle notifications (R4)', () => {
  test('a request cancelled from onRequested is never announced as pending', async () => {
    const events: string[] = [];
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      observer: {
        onPending: (r) => events.push(`pending:${r.requestId}`),
        onSettled: (r) => events.push(`settled:${r.requestId}`),
      },
    });
    const res = await approvals.requestApproval(
      {
        requestId: 'req-1',
        threadId: 't',
        turnId: 'u',
        sessionId: 's',
        toolCallId: 'c',
        toolKey: 'terminal/create',
        title: 'x',
        toolKind: 'execute',
      },
      { onRequested: (r) => approvals.cancelRequest(r.requestId, 'stop') },
    );
    expect(res.decision).toBe('reject_once');
    expect(events).toEqual(['settled:req-1']);
    // A request still awaiting a decision is announced.
    const pending = approvals.requestApproval({
      requestId: 'req-2',
      threadId: 't',
      turnId: 'u',
      sessionId: 's',
      toolCallId: 'c2',
      toolKey: 'terminal/create',
      title: 'y',
      toolKind: 'execute',
    });
    expect(events).toContain('pending:req-2');
    approvals.cancelRequest('req-2');
    await pending;
  });
});

describe('AcpAdapter terminal/create: a shell basename is no longer an exemption', () => {
  test('a scoped allow never authorises `sh -c <script> <positional…>`', async () => {
    const root = tempDir('usagii-r3-term-positional-');
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('allow', 'Bash(ls *)')],
    });
    const adapter = new AcpAdapter({
      launch: makeLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-r3',
      approvals,
    });
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: 'sh', args: ['-c', 'ls "$0"', 'x'] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    // Joined, this reads `ls "$0" x` and the allow would skip the card.
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    expect(String(await pending)).toContain('approval_denied');
    await adapter.dispose();
  });
});
