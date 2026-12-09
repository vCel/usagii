/**
 * PR #49 round-2 review: brokered terminal approvals keep argv boundaries (a scoped `allow` never
 * covers an ambiguous executable / argument split) and a harness cancel dismisses the pending card.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strictToolPolicies, subagentProfileSchema, type ToolPermissionRule } from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { isAmbiguousTerminalArgv } from '../src/acp/worktree-broker';
import { extractOutlineFallback } from '../src/context/ast-ledger';
import { AgentHookRunner } from '../src/orchestrator/agent-hook-runner';
import { redactSensitiveText } from '../src/preview/trace-redaction';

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

function adapterWith(approvals: ApprovalPolicyEngine, root: string): AcpAdapter {
  return new AcpAdapter({
    launch: makeLaunch(),
    dialect: OPENCODE_ACP_DIALECT,
    worktreeRoot: root,
    threadId: 'thread-r2',
    approvals,
  });
}

describe('legacy allowedTools migration keeps alias meaning', () => {
  test('allowedTools: [Read] still allows read_file in the runner; unlisted canonical tools stay denied', () => {
    const profile = subagentProfileSchema.parse({
      id: 'legacy-reader',
      name: 'Legacy Reader',
      role: 'Reads',
      harnessId: 'inherit',
      providerId: 'openrouter',
      modelId: 'default',
      reasoningEffort: 'low',
      workspaceMode: 'read_only',
      allowedTools: ['Read', 'MultiEdit'],
      maxTurns: 4,
    });
    expect(profile.toolPolicies?.read_file).toBe('allow');
    expect(profile.toolPolicies?.edit_file).toBe('allow');
    expect(profile.toolPolicies?.write_file).toBe('deny');
    const runner = new AgentHookRunner({ profile, cwd: tmpdir() });
    expect(runner.toolPolicyFor(['fs/read_text_file', 'Read'])).toBe('allow');
    expect(runner.toolPolicyFor(['run_command'])).toBe('deny');
    // Already-canonical lists are unchanged.
    expect(strictToolPolicies(['read_file'])).toEqual(
      strictToolPolicies(['read_file', 'read_file']),
    );
  });
});

describe('extractOutlineFallback span safety', () => {
  test('a brace-less declaration never spans into the next declaration', () => {
    const src = 'const f = () => 1\nfunction g() { return 2; }\n';
    const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
    expect(f).toBeDefined();
    expect(f?.endIndex).toBeUndefined();
  });

  test('a template interpolation omits offsets instead of publishing a partial span', () => {
    // Source text `function f() { return \`${`}`}\`; }` (an interpolation holding a template).
    const src = ['function f() { return `$', '{`}`}`; }\nfunction g() {}\n'].join('');
    const f = extractOutlineFallback('x.ts', src).find((s) => s.name === 'f');
    expect(f).toBeDefined();
    expect(f?.endIndex).toBeUndefined();
  });

  test('verified multiline braced declarations keep their offsets', () => {
    const allman = 'function f()\n{\n  return 1;\n}\n';
    expect(extractOutlineFallback('x.ts', allman)[0]).toMatchObject({
      startIndex: 0,
      endIndex: 28,
    });
    // Indentation or a blank line before the next-line brace is not the end of the declaration.
    for (const src of [
      'function f()\n  {\n  return 1;\n}\n',
      'function f()\n\n{\n  return 1;\n}\n',
    ]) {
      expect(extractOutlineFallback('x.ts', src)[0]).toMatchObject({
        startIndex: 0,
        endIndex: src.trimEnd().length,
      });
    }
    // A class header continued on the next line (`extends` / `implements`) keeps its span.
    const continued = 'class A\n  extends Base\n  implements I {\n  f() {}\n}\n';
    expect(extractOutlineFallback('x.ts', continued)[0]).toMatchObject({
      name: 'A',
      startIndex: 0,
      endIndex: continued.trimEnd().length,
    });
    // A body-bearing declaration whose header line is followed by something else is never
    // "ended": its extent is unknown.
    const odd = extractOutlineFallback('x.ts', 'class A\n  oops\n{\n}\n')[0];
    expect(odd?.endIndex).toBeUndefined();
    expect(odd?.extentUnknown).toBe(true);
    // An indented next declaration still ends a brace-less one.
    const braceless = 'const f = () => 1\n  function g() { return 2; }\n';
    expect(extractOutlineFallback('x.ts', braceless)[0]?.endIndex).toBeUndefined();
    const params = 'export function f(\n  a: string,\n): void {\n  return;\n}\n';
    expect(extractOutlineFallback('x.ts', params)[0]).toMatchObject({
      startIndex: 0,
      endIndex: params.trimEnd().length,
    });
    // An unfinished function or class expression header stays unknown (never "ended").
    for (const src of [
      'const f = () =>\n  function\n  (x) { return x; }\n',
      'const f = () =>\n  async function\n  (x) { return x; }\n',
      'const A = () =>\n  class\n  B {}\n',
    ]) {
      const first = extractOutlineFallback('x.ts', src)[0];
      expect(first?.extentUnknown).toBe(true);
      expect(first?.endIndex).toBeUndefined();
    }
    // A property named `function`/`class` after a dot is not an unfinished expression header.
    const prop = 'const f = () => handlers.function\nfunction g() { return 1; }\n';
    expect(extractOutlineFallback('x.ts', prop)[0]?.extentUnknown).toBeUndefined();
    // A next line that continues the expression keeps the extent unknown.
    for (const next of ['`tag`', '(1)', '[0]', 'in obj', 'instanceof C']) {
      const src = `const A = () => handlers.function\n${next}\nfunction g() { return 1; }\n`;
      expect(extractOutlineFallback('x.ts', src)[0]?.extentUnknown).toBe(true);
    }
    // A separate statement on the next line still ends it.
    for (const next of ['function g() { return 1; }', 'inner()', 'instance()']) {
      const src = `const A = () => handlers.function\n${next}\n`;
      expect(extractOutlineFallback('x.ts', src)[0]?.extentUnknown).toBeUndefined();
    }
  });
});

describe('redactSensitiveText spans', () => {
  test('a canary overlapping a credential label cannot leave its value behind', () => {
    // Merging the canary first would redact `api_key=abc` and leave `def123456` unrecognizable.
    expect(redactSensitiveText('api_key=abcdef123456', ['api_key=abc'])).toBe('[REDACTED]');
  });

  test('credential patterns still redact the value and keep the label', () => {
    expect(redactSensitiveText('password=hunter2')).toBe('password=[REDACTED]');
    expect(redactSensitiveText('Authorization: Bearer abc.def-123')).toBe(
      'Authorization: Bearer [REDACTED]',
    );
  });

  test('overlapping canaries merge into one span', () => {
    expect(redactSensitiveText('xxabcdefXYZ1ghijkl', ['abcdefXYZ1', 'XYZ1ghijkl'])).toBe(
      'xx[REDACTED]',
    );
  });
});

describe('isAmbiguousTerminalArgv', () => {
  test('flags executables and plain-program arguments whose boundaries joining loses', () => {
    expect(isAmbiguousTerminalArgv('npm', ['test'])).toBe(false);
    expect(isAmbiguousTerminalArgv('npm test', [])).toBe(true);
    expect(isAmbiguousTerminalArgv('', ['x'])).toBe(true);
    expect(isAmbiguousTerminalArgv('git', ['commit -m', 'x'])).toBe(true);
    expect(isAmbiguousTerminalArgv('git', ['log', ''])).toBe(true);
    expect(isAmbiguousTerminalArgv('git', ['"a'])).toBe(true);
    // `sh -c <script>` with a single script argument keeps its meaning when joined.
    expect(isAmbiguousTerminalArgv('bash', ['-c', 'npm test'])).toBe(false);
    // cmd re-parses a command line the launch quoted with `\"` escapes it does not understand
    // (PR #49 round 3): never exempt.
    expect(isAmbiguousTerminalArgv('C:\\Windows\\System32\\cmd.exe', ['/c', 'npm test'])).toBe(
      true,
    );
  });

  test('a shell payload carrying CR / LF stays opaque: joining would erase its command separators', () => {
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'echo OK\nrm -f victim'])).toBe(true);
    expect(isAmbiguousTerminalArgv('bash', ['-lc', 'echo OK\rrm -f victim'])).toBe(true);
    expect(isAmbiguousTerminalArgv('cmd.exe', ['/c', 'echo OK\r\ndel victim'])).toBe(true);
    expect(isAmbiguousTerminalArgv('sh', ['-c', 'echo OK'])).toBe(false);
  });
});

describe('AcpAdapter terminal/create approvals (PR #49 round 2)', () => {
  test('a scoped Bash allow never authorises an executable whose name contains a space', async () => {
    const root = tempDir('usagii-r2-term-opaque-');
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('allow', 'Bash(npm test)')],
    });
    const adapter = adapterWith(approvals, root);
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: 'npm test', args: [] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    // Without argv boundaries the rule would match "npm test" and skip the card.
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    expect(String(await pending)).toContain('approval_denied');
    await adapter.dispose();
  });

  test('a scoped Bash allow never authorises a newline-separated second command in sh -c', async () => {
    const root = tempDir('usagii-r2-term-newline-');
    const approvals = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('allow', 'Bash(echo*)'), rule('deny', 'Bash(rm*)')],
    });
    const adapter = adapterWith(approvals, root);
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: 'sh', args: ['-c', 'echo OK\nrm -f victim'] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    // Joined, the payload reads `echo OK rm -f victim`: the allow would match and skip the card.
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    expect(String(await pending)).toContain('approval_denied');
    await adapter.dispose();
  });

  test('a harness cancel dismisses the pending terminal approval card at once', async () => {
    const root = tempDir('usagii-r2-term-cancel-');
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = adapterWith(approvals, root);
    const ac = new AbortController();
    const pending = callbackOf(adapter)(
      'terminal/create',
      { sessionId: 'sess-1', command: process.execPath, args: ['-e', '0'] },
      ac.signal,
    ).catch((err: unknown) => err);
    await settle();
    expect(approvals.listPending()).toHaveLength(1);
    ac.abort();
    const outcome = await Promise.race([
      pending,
      new Promise((r) => setTimeout(() => r('still-waiting'), 500)),
    ]);
    expect(outcome).not.toBe('still-waiting');
    expect(String(outcome)).toContain('approval_denied');
    expect(approvals.listPending()).toHaveLength(0);
    await adapter.dispose();
  });
});
