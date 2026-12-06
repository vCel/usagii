import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  GEMINI_ACP_DIALECT,
  GENERIC_CUSTOM_ACP_DIALECT,
  OPENCODE_ACP_DIALECT,
} from '../src/acp/dialects';
import { readRetryAfterMs } from '../src/acp/error-signals';
import { capToolOutput, MAX_TOOL_OUTPUT_BYTES, normalizeSessionUpdate } from '../src/acp/normalize';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpFrameTooLargeError,
  AcpTimeoutError,
} from '../src/acp/transport/errors';
import { AcpJsonRpcPeer } from '../src/acp/transport/json-rpc-peer';
import {
  ACP_DEFAULT_MAX_LINE_BYTES,
  ACP_MAX_LINE_BYTES_CEILING,
  resolveMaxLineBytes,
} from '../src/acp/transport/ndjson-framer';
import {
  attachProcessTreeGuard,
  buildSafeChildEnv,
  isPidAlive,
  killAndReapProcess,
  resolveTaskkillPath,
  terminateProcessTreeDetailed,
} from '../src/acp/transport/process-tree';
import type { AdapterEvent } from '../src/adapters/contract';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function makeMockLaunch(harnessId: string): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:mock',
    displayName: 'Mock ACP',
    command: process.execPath,
    args: ['run', PEER_SCRIPT],
    envAllowlist: ['MOCK_ACP_MODE'],
  });
  registry.setCertification('custom:mock', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-11-22',
  });
  const base = registry.resolveLaunchable('custom:mock');
  return { ...base, manifest: { ...base.manifest, harnessId } };
}

async function runTurn(
  harnessId: string,
  dialect: typeof GENERIC_CUSTOM_ACP_DIALECT,
  mode: string,
): Promise<{ events: AdapterEvent[]; error: unknown }> {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-hard-'));
  tempDirs.push(dir);
  const adapter = new AcpAdapter({
    launch: makeMockLaunch(harnessId),
    dialect,
    worktreeRoot: dir,
    threadId: `thread-${mode}`,
    approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
    baseEnv: { ...process.env, MOCK_ACP_MODE: mode },
  });
  const events: AdapterEvent[] = [];
  for await (const ev of adapter.start(
    { turnId: 't1', prompt: 'hi', seed: 1 },
    { mode: 'build' },
  )) {
    events.push(ev);
  }
  let error: unknown;
  try {
    await adapter.settle();
  } catch (err) {
    error = err;
  }
  await adapter.dispose();
  return { events, error };
}

describe('1. per-dialect auth and quota classification', () => {
  test('a bare -32000 is an ordinary agent error for every dialect', () => {
    const err = new AcpAgentError(-32000, 'Internal server error');
    for (const d of [GENERIC_CUSTOM_ACP_DIALECT, GEMINI_ACP_DIALECT, OPENCODE_ACP_DIALECT]) {
      expect(d.isAuthRequired(err)).toBe(false);
      expect(d.classifyPromptFailure(err)).toBe('unknown');
    }
  });

  test('explicit auth signals: ACP auth-required error, 401, data flags/kinds/status', () => {
    const generic = GENERIC_CUSTOM_ACP_DIALECT;
    expect(generic.isAuthRequired(new AcpAgentError(-32000, 'Authentication required'))).toBe(true);
    expect(
      generic.isAuthRequired(new AcpAgentError(-32000, 'Authentication required: run login')),
    ).toBe(true);
    // The canonical text only counts on ACP's auth code.
    expect(generic.isAuthRequired(new AcpAgentError(-32603, 'Authentication required'))).toBe(
      false,
    );
    expect(generic.isAuthRequired(new AcpAgentError(401, 'x'))).toBe(true);
    expect(generic.isAuthRequired(new AcpAgentError(-32000, 'x', { authRequired: true }))).toBe(
      true,
    );
    expect(generic.isAuthRequired(new AcpAgentError(-32603, 'x', { statusCode: 401 }))).toBe(true);
    expect(
      generic.isAuthRequired(
        new AcpAgentError(-32603, 'x', { error: { type: 'authentication_error' } }),
      ),
    ).toBe(true);
    // English message heuristics are not an auth signal for unknown agents.
    expect(generic.isAuthRequired(new AcpAgentError(-32603, 'Unauthorized: invalid API key'))).toBe(
      false,
    );
  });

  test('dialect-specific auth signals', () => {
    expect(
      GEMINI_ACP_DIALECT.isAuthRequired(
        new AcpAgentError(-32603, 'x', { error: { code: 401, status: 'UNAUTHENTICATED' } }),
      ),
    ).toBe(true);
    expect(
      GEMINI_ACP_DIALECT.isAuthRequired(new AcpAgentError(-32603, 'API key not valid. Pass a key')),
    ).toBe(true);
    expect(
      OPENCODE_ACP_DIALECT.isAuthRequired(
        new AcpAgentError(-32603, 'x', { errorName: 'ProviderAuthError' }),
      ),
    ).toBe(true);
    expect(
      GENERIC_CUSTOM_ACP_DIALECT.isAuthRequired(
        new AcpAgentError(-32603, 'x', { errorName: 'ProviderAuthError' }),
      ),
    ).toBe(false);
  });

  test('quota registry: codes, HTTP status in data, provider kinds, retry hints, messages last', () => {
    const g = GENERIC_CUSTOM_ACP_DIALECT;
    expect(g.classifyFailure(new AcpAgentError(-32603, 'x', { status: 429 }))).toEqual({
      kind: 'rate_limit',
    });
    expect(g.classifyFailure(new AcpAgentError(-32603, 'slow down', { retryAfter: 7 }))).toEqual({
      kind: 'rate_limit',
      retryAfterMs: 7000,
    });
    expect(
      g.classifyFailure(
        new AcpAgentError(-32603, 'x', { status: 429, error: { type: 'insufficient_quota' } }),
      ),
    ).toEqual({ kind: 'provider_failure', quotaExhausted: true });
    expect(g.classifyFailure(new AcpAgentError(-32603, 'x', { status: 402 })).kind).toBe(
      'provider_failure',
    );
    // Unknown providers without a structured signal degrade to `unknown`.
    expect(g.classifyFailure(new AcpAgentError(-32603, 'Rate limit reached'))).toEqual({
      kind: 'unknown',
    });

    const gem = GEMINI_ACP_DIALECT.classifyFailure(
      new AcpAgentError(-32603, 'quota', {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '12s' }],
        },
      }),
    );
    expect(gem).toEqual({ kind: 'rate_limit', retryAfterMs: 12000 });

    // Message patterns remain a last resort for known dialects.
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(-32603, 'Rate limit hit')),
    ).toBe('rate_limit');
    expect(
      OPENCODE_ACP_DIALECT.classifyFailure(
        new AcpAgentError(-32603, 'Insufficient balance on account', { status: 429 }),
      ),
    ).toEqual({ kind: 'rate_limit' });
    expect(
      OPENCODE_ACP_DIALECT.classifyFailure(new AcpAgentError(-32603, 'Insufficient balance')),
    ).toEqual({ kind: 'provider_failure', quotaExhausted: true });
  });

  test('retry-after parsing covers ms, seconds, headers and google durations', () => {
    expect(readRetryAfterMs({ retryAfterMs: 250 })).toBe(250);
    expect(readRetryAfterMs({ retry_after: '3' })).toBe(3000);
    expect(readRetryAfterMs({ headers: { 'retry-after': '2' } })).toBe(2000);
    expect(readRetryAfterMs({ retryDelay: '1.5s' })).toBe(1500);
    expect(readRetryAfterMs({ retryDelay: 'soon' })).toBeUndefined();
    expect(readRetryAfterMs('nope')).toBeUndefined();
  });

  test('adapter: bare -32000 surfaces as an agent error with its message, ACP auth error as sign-in', async () => {
    const plain = await runTurn('custom:mock', GENERIC_CUSTOM_ACP_DIALECT, 'server_error_32000');
    expect(plain.error).toBeInstanceOf(AcpAgentError);
    expect(plain.error).not.toBeInstanceOf(AcpAuthRequiredError);
    expect((plain.error as Error).message).toContain('upstream exploded');

    const auth = await runTurn('custom:mock', GENERIC_CUSTOM_ACP_DIALECT, 'acp_auth_required');
    expect(auth.error).toBeInstanceOf(AcpAuthRequiredError);
  });
});

describe('2. per-request idle timers keyed by session', () => {
  function makePeer() {
    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const peer = new AcpJsonRpcPeer(input, output, {}, { requestTimeoutMs: null });
    return { input, peer };
  }

  test('touching one session keeps only that session alive', async () => {
    const { input, peer } = makePeer();
    const a = peer.request(
      'session/prompt',
      { sessionId: 's1' },
      { timeoutMs: null, idleTimeoutMs: 80 },
    );
    const b = peer.request(
      'session/prompt',
      { sessionId: 's2' },
      { timeoutMs: null, idleTimeoutMs: 80 },
    );
    const bResult = b.then(
      () => 'resolved',
      (err: unknown) => err,
    );
    const ticker = setInterval(() => peer.touchIdleKey('s1'), 25);
    try {
      const bErr = await bResult;
      expect(bErr).toBeInstanceOf(AcpTimeoutError);
      await new Promise((r) => setTimeout(r, 120));
      input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { ok: 'a' } })}\n`);
      expect(await a).toEqual({ ok: 'a' });
    } finally {
      clearInterval(ticker);
      peer.close();
    }
  });

  test('touchRequest targets one id, explicit idleKey overrides sessionId, settled ids are dropped', async () => {
    const { input, peer } = makePeer();
    const p = peer.request(
      'x/long',
      { sessionId: 'ignored' },
      { timeoutMs: null, idleTimeoutMs: 60, idleKey: 'k' },
    );
    expect(peer.touchIdleKey('ignored')).toBe(0);
    expect(peer.touchIdleKey('k')).toBe(1);
    expect(peer.touchRequest(1)).toBe(true);
    expect(peer.touchRequest(99)).toBe(false);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: 1 })}\n`);
    expect(await p).toBe(1);
    expect(peer.touchIdleKey('k')).toBe(0);
    expect(peer.touchRequest(1)).toBe(false);
    peer.close();
  });

  test('idle touches never extend the overall timeoutMs deadline', async () => {
    const { peer } = makePeer();
    const started = performance.now();
    const p = peer
      .request('session/prompt', { sessionId: 's1' }, { timeoutMs: 120, idleTimeoutMs: 60 })
      .catch((err: unknown) => err);
    const ticker = setInterval(() => peer.touchIdleKey('s1'), 20);
    const err = await p;
    clearInterval(ticker);
    expect(err).toBeInstanceOf(AcpTimeoutError);
    expect((err as AcpTimeoutError).timeoutMs).toBe(120);
    expect(performance.now() - started).toBeLessThan(400);
    peer.close();
  });
});

describe('3. killAndReapProcess reports failure', () => {
  function fakeChild(opts: { exitOnKill: boolean; pid?: number }) {
    const emitter = new EventEmitter();
    const kills: string[] = [];
    const child = Object.assign(emitter, {
      pid: opts.pid ?? 424242,
      exitCode: null as number | null,
      stdin: null,
      stdout: null,
      stderr: null,
      kill: (sig?: string) => {
        kills.push(String(sig));
        if (opts.exitOnKill) {
          setTimeout(() => {
            child.exitCode = 137;
            emitter.emit('exit', 137, null);
          }, 5);
        }
        return true;
      },
    });
    return { child, kills };
  }

  test('survivor: escalates once, warns, and returns exited:false', async () => {
    const { child } = fakeChild({ exitOnKill: false });
    const signals: Array<[number, string]> = [];
    const warnings: string[] = [];
    const res = await killAndReapProcess(child as never, {
      platform: 'linux',
      killFn: (pid, sig) => {
        signals.push([pid, sig]);
        if (pid < 0) throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
        return true;
      },
      isAlive: () => true,
      reapTimeoutMs: 20,
      escalateTimeoutMs: 20,
      label: 'unit',
      onWarning: (m) => warnings.push(m),
    });
    expect(res).toEqual({
      exited: false,
      pid: 424242,
      method: 'pid-signal',
      escalation: 'pid-signal',
    });
    // Group kill attempted first, pid always signalled too, both stages.
    expect(signals).toEqual([
      [-424242, 'SIGKILL'],
      [424242, 'SIGKILL'],
      [-424242, 'SIGKILL'],
      [424242, 'SIGKILL'],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('unit (pid 424242) survived termination');
  });

  test('exit event: no escalation; missing exit event but dead pid: still exited', async () => {
    const quick = fakeChild({ exitOnKill: true });
    const ok = await killAndReapProcess(quick.child as never, {
      platform: 'linux',
      killFn: () => true,
      isAlive: () => true,
    });
    expect(ok).toEqual({ exited: true, pid: 424242, method: 'process-group' });

    const silent = fakeChild({ exitOnKill: false });
    const gone = await killAndReapProcess(silent.child as never, {
      platform: 'linux',
      killFn: () => true,
      isAlive: () => false,
      reapTimeoutMs: 10,
    });
    expect(gone.exited).toBe(true);
    expect(gone.escalation).toBeUndefined();
  });

  test('escalation that works reports exited:true with the escalation method', async () => {
    const { child } = fakeChild({ exitOnKill: false });
    let probes = 0;
    const warnings: string[] = [];
    const calls: string[] = [];
    const res = await killAndReapProcess(child as never, {
      platform: 'win32',
      systemRoot: 'D:\\Win',
      execFileImpl: ((file: string, args: string[], _o: unknown, cb: (e: Error | null) => void) => {
        calls.push(`${file} ${args.join(' ')}`);
        cb(null);
      }) as never,
      isAlive: () => {
        probes += 1;
        return probes === 1;
      },
      reapTimeoutMs: 10,
      escalateTimeoutMs: 10,
      onWarning: (m) => warnings.push(m),
    });
    expect(res).toEqual({ exited: true, pid: 424242, method: 'taskkill', escalation: 'taskkill' });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(`${join('D:\\Win', 'System32', 'taskkill.exe')} /pid 424242 /T /F`);
    expect(warnings).toEqual([]);
  });

  test('taskkill path comes from %SystemRoot% / %windir%', async () => {
    expect(resolveTaskkillPath(undefined, { SystemRoot: 'E:\\OS' })).toBe(
      join('E:\\OS', 'System32', 'taskkill.exe'),
    );
    expect(resolveTaskkillPath(undefined, { windir: 'F:\\W' })).toBe(
      join('F:\\W', 'System32', 'taskkill.exe'),
    );
    expect(await terminateProcessTreeDetailed(0)).toEqual({ ok: false, method: 'none' });
  });

  test('real child: killed and reported as exited', async () => {
    const proc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const job = proc.pid ? attachProcessTreeGuard(proc.pid) : null;
    const res = await killAndReapProcess(proc, { job });
    expect(res.exited).toBe(true);
    expect(res.pid).toBe(proc.pid);
    expect(res.escalation).toBeUndefined();
    expect(isPidAlive(proc.pid ?? 0)).toBe(false);
    // Reaping an already-exited child is a no-op success.
    expect((await killAndReapProcess(proc)).method).toBe('already-exited');
  });
});

describe('4. full tool output next to the compact summary', () => {
  test('capToolOutput keeps head and tail within the byte cap without splitting characters', () => {
    expect(capToolOutput('short')).toBe('short');
    const raw = `START${'é🌊'.repeat(200_000)}END`;
    const capped = capToolOutput(raw);
    expect(Buffer.byteLength(capped, 'utf8')).toBeLessThanOrEqual(MAX_TOOL_OUTPUT_BYTES);
    expect(capped.startsWith('START')).toBe(true);
    expect(capped.endsWith('END')).toBe(true);
    expect(capped).toMatch(/… \[\d+ bytes truncated\] …/);
    expect(capped).not.toContain('\uFFFD');
  });

  test('OpenCode updates carry outputFull; normalized events expose `output` only when it adds data', () => {
    const big = `C:\\Users\\dev\\repo failed\n${'y'.repeat(5000)}\nfinal error line`;
    const update = OPENCODE_ACP_DIALECT.normalizeToolUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'failed',
      rawOutput: { metadata: { exit: 2, output: big } },
    });
    const ev = normalizeSessionUpdate({ sessionId: 's', update }, { tokenIndex: 0, ordinal: 0 });
    expect(ev?.kind).toBe('tool_call_update');
    if (ev?.kind !== 'tool_call_update') return;
    expect(ev.summary?.length).toBeLessThanOrEqual(1024);
    expect(ev.output).toContain('final error line');
    expect(ev.output).toContain('[path]');
    expect(ev.output).not.toContain('C:\\Users');
    expect(ev.exitCode).toBe(2);

    const small = normalizeSessionUpdate(
      {
        sessionId: 's',
        update: OPENCODE_ACP_DIALECT.normalizeToolUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-2',
          rawOutput: { metadata: { exit: 0, output: 'ok\n' } },
        }),
      },
      { tokenIndex: 0, ordinal: 0 },
    );
    expect(small).toMatchObject({ summary: 'ok' });
    expect(small && 'output' in small).toBe(false);
  });

  test('full output stays within the byte cap even when path redaction lengthens it', () => {
    // Each `C:\a ` (5 bytes) redacts to `[path] ` (7 bytes): under the cap raw, over it redacted.
    const raw = `C:\\a ${'C:\\a '.repeat(Math.floor(MAX_TOOL_OUTPUT_BYTES / 5) - 1)}`;
    expect(Buffer.byteLength(raw, 'utf8')).toBeLessThanOrEqual(MAX_TOOL_OUTPUT_BYTES);
    const ev = normalizeSessionUpdate(
      {
        sessionId: 's',
        update: OPENCODE_ACP_DIALECT.normalizeToolUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-redact',
          rawOutput: { metadata: { exit: 0, output: raw } },
        }),
      },
      { tokenIndex: 0, ordinal: 0 },
    );
    if (ev?.kind !== 'tool_call_update') throw new Error('expected tool_call_update');
    expect(ev.output).toContain('[path]');
    expect(ev.output).not.toContain('C:\\a');
    expect(Buffer.byteLength(ev.output ?? '', 'utf8')).toBeLessThanOrEqual(MAX_TOOL_OUTPUT_BYTES);
  });

  test('adapter emits the capped full output end to end', async () => {
    const { events, error } = await runTurn('opencode', OPENCODE_ACP_DIALECT, 'big_tool_output');
    expect(error).toBeUndefined();
    const upd = events.find((e) => e.kind === 'tool_call_update');
    expect(upd?.kind).toBe('tool_call_update');
    if (upd?.kind !== 'tool_call_update') return;
    expect(upd.summary?.startsWith('HEAD-LINE')).toBe(true);
    expect(upd.output?.startsWith('HEAD-LINE')).toBe(true);
    expect(upd.output?.endsWith('TAIL-LINE exit 1')).toBe(true);
    expect(Buffer.byteLength(upd.output ?? '', 'utf8')).toBeLessThanOrEqual(MAX_TOOL_OUTPUT_BYTES);
  });
});

describe('5. per-line cap', () => {
  test('default is 8 MiB, configurable per dialect, clamped to the 31 MiB ceiling', async () => {
    expect(ACP_DEFAULT_MAX_LINE_BYTES).toBe(8 * 1024 * 1024);
    expect(resolveMaxLineBytes(undefined)).toBe(ACP_DEFAULT_MAX_LINE_BYTES);
    expect(resolveMaxLineBytes(-1)).toBe(ACP_DEFAULT_MAX_LINE_BYTES);
    expect(resolveMaxLineBytes(64 * 1024 * 1024)).toBe(ACP_MAX_LINE_BYTES_CEILING);
    for (const d of [GEMINI_ACP_DIALECT, OPENCODE_ACP_DIALECT, GENERIC_CUSTOM_ACP_DIALECT]) {
      expect(d.maxLineBytes).toBe(ACP_DEFAULT_MAX_LINE_BYTES);
    }

    const input = new PassThrough();
    const output = new PassThrough();
    output.resume();
    const peer = new AcpJsonRpcPeer(input, output, {}, { maxLineBytes: 256 });
    const p = peer.request('x').catch((e: unknown) => e);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'z'.repeat(400) })}\n`);
    expect(await p).toBeInstanceOf(AcpFrameTooLargeError);
    peer.close();
  });
});

describe('6. buildSafeChildEnv explicit overrides', () => {
  test('accepts explicit overrides but never re-adds secret-named keys outside the allowlist', () => {
    const rejected: string[] = [];
    const env = buildSafeChildEnv(
      { PATH: '/bin', GITHUB_TOKEN: 'inherited', OPENAI_API_KEY: 'sk-inherited' },
      ['ALLOWED_TOKEN'],
      {
        MOCK_ACP_MODE: 'standard',
        SSH_AUTH_SOCK: '/tmp/agent.sock',
        ALLOWED_TOKEN: 'explicit',
        OPENAI_API_KEY: 'sk-override',
        MY_SESSION_COOKIE: 'c',
      },
      { onRejectedOverride: (k) => rejected.push(k) },
    );
    expect(env.PATH).toBe('/bin');
    expect(env.MOCK_ACP_MODE).toBe('standard');
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent.sock');
    expect(env.ALLOWED_TOKEN).toBe('explicit');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.MY_SESSION_COOKIE).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(rejected.sort()).toEqual(['MY_SESSION_COOKIE', 'OPENAI_API_KEY']);
  });
});
