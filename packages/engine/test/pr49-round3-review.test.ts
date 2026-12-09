/**
 * PR #49 round-3 review fixes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ToolPermissionRule } from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { isAmbiguousTerminalArgv } from '../src/acp/worktree-broker';

const tempDirs: string[] = [];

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
