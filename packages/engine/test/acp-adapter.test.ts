import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  dialectForHarness,
  GEMINI_ACP_DIALECT,
  GENERIC_CUSTOM_ACP_DIALECT,
  isGeminiSignInLine,
  OPENCODE_ACP_DIALECT,
} from '../src/acp/dialects';
import { extractUsageReport, normalizeSessionUpdate, sanitizeToolText } from '../src/acp/normalize';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import {
  AcpAgentError,
  AcpAuthRequiredError,
  AcpConnectionClosedError,
  AcpFrameTooLargeError,
  AcpInvalidResponseError,
  AcpRpcError,
  AcpTimeoutError,
  AcpUnavailableError,
} from '../src/acp/transport/errors';
import { AcpJsonRpcPeer } from '../src/acp/transport/json-rpc-peer';
import type { AdapterEvent } from '../src/adapters/contract';
import { classifyTurnError } from '../src/turns/durable-chat';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function makeMockLaunch(harnessId = 'custom:mock'): LaunchResolution {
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
  return {
    ...base,
    manifest: {
      ...base.manifest,
      harnessId,
    },
  };
}

async function drainAdapter(
  adapter: AcpAdapter,
  turnId: string,
  prompt: string,
  approvals: ApprovalPolicyEngine,
  decision: 'allow_once' | 'allow_tool_in_thread' | 'reject_once' = 'allow_once',
  policyExtra: { readonly handoffPrefix?: string; readonly instructions?: string } = {},
): Promise<AdapterEvent[]> {
  const events: AdapterEvent[] = [];
  for await (const ev of adapter.start(
    { turnId, prompt, seed: 1 },
    { mode: 'build', ...policyExtra },
  )) {
    events.push(ev);
    if (ev.kind === 'approval_requested') {
      approvals.resolveRequest(ev.requestId, decision);
    }
  }
  return events;
}

describe('AcpAdapter end-to-end against scripted mock-acp-peer', () => {
  test('probes, streams tool/plan/unknown updates, injects handoff once, and settles with reported usage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-plan-'));
    tempDirs.push(dir);
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-1',
      approvals,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'tool_and_plan' },
    });

    const caps = await adapter.probe();
    expect(caps.routeKind).toBe('officialBinary');
    expect(caps.nativeApprovals).toBe(true);

    // Settling before start returns clean empty result.
    const preSettle = await adapter.settle();
    expect(preSettle.outcome).toBe('completed');

    const events = await drainAdapter(
      adapter,
      'turn-1',
      'TRIGGER_TOOL_AND_PLAN',
      approvals,
      'allow_once',
      {
        handoffPrefix: 'PRIOR_HANDOFF_CONTEXT',
        instructions: 'SYSTEM_INSTRUCTIONS',
      },
    );
    expect(adapter.sessionId).toBe('mock-acp-sess-1');
    expect(events.some((e) => e.kind === 'tool_call')).toBe(true);
    const toolUpdate = events.find((e) => e.kind === 'tool_call_update');
    expect(toolUpdate?.kind).toBe('tool_call_update');
    if (toolUpdate?.kind === 'tool_call_update') {
      expect(toolUpdate.exitCode).toBe(0);
      expect(toolUpdate.summary).toBe('ok');
    }
    expect(events.some((e) => e.kind === 'plan')).toBe(true);
    expect(
      events.some((e) => e.kind === 'unknown_update' && e.variant === 'future_experimental_event'),
    ).toBe(true);
    const textChunk = events.find((e) => e.kind === 'text');
    expect(textChunk?.kind === 'text' && textChunk.text).toContain('PRIOR_HANDOFF_CONTEXT');

    const settled = await adapter.settle();
    expect(settled.outcome).toBe('completed');
    expect(settled.usage).toEqual({ inputTokens: 20, outputTokens: 15, provenance: 'reported' });
    expect(settled.observedEffects.length).toBeGreaterThan(0);

    // Calling requestStop after settle reports already_done.
    expect(await adapter.requestStop()).toEqual({ stopped: false, reason: 'already_done' });
    await adapter.dispose();
  });

  test('supports session/load resume and fragmented UTF-8 thought/text chunks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-load-'));
    tempDirs.push(dir);
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-2',
      approvals,
      resumeSessionId: 'resumed-sess-9',
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'fragments' },
    });

    const events = await drainAdapter(adapter, 'turn-2', 'TRIGGER_FRAGMENTS', approvals);
    expect(adapter.sessionId).toBe('resumed-sess-9');
    expect(events.some((e) => e.kind === 'thought' && e.text.includes('Thinking'))).toBe(true);
    expect(events.some((e) => e.kind === 'text' && e.text.includes('世界🌊'))).toBe(true);
    await adapter.dispose();
  });

  test('handles permission approval + worktree write, rejection, and traversal blocking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-perm-'));
    tempDirs.push(dir);

    // Allow approval + brokered fs write.
    const approvalsAllow = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const allowAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-3',
      approvals: approvalsAllow,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'approval_write' },
    });
    const allowEvents = await drainAdapter(
      allowAdapter,
      'turn-3',
      'TRIGGER_APPROVAL_WRITE',
      approvalsAllow,
      'allow_once',
    );
    expect(allowEvents.some((e) => e.kind === 'approval_requested')).toBe(true);
    expect(allowEvents.some((e) => e.kind === 'approval_resolved')).toBe(true);
    expect(readFileSync(join(dir, 'note.txt'), 'utf8')).toBe('approved write payload');
    await allowAdapter.dispose();

    // Reject approval yields stopped outcome.
    const approvalsReject = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const rejectAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-4',
      approvals: approvalsReject,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'approval_write' },
    });
    await drainAdapter(
      rejectAdapter,
      'turn-4',
      'TRIGGER_APPROVAL_WRITE',
      approvalsReject,
      'reject_once',
    );
    expect((await rejectAdapter.settle()).outcome).toBe('stopped');
    await rejectAdapter.dispose();

    // Path traversal read is blocked by WorktreeBroker without crashing the turn.
    const approvalsTrav = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const travAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-acp-5',
      approvals: approvalsTrav,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'traversal' },
    });
    const travEvents = await drainAdapter(
      travAdapter,
      'turn-5',
      'TRIGGER_TRAVERSAL',
      approvalsTrav,
    );
    const travText = travEvents.find((e) => e.kind === 'text');
    expect(travText?.kind === 'text' && travText.text).toBe('traversal_blocked');
    await travAdapter.dispose();
  });

  test('fails closed with AcpAuthRequiredError on 401 and Gemini sign-in prompt, and stops hanging peers cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-adp-auth-'));
    tempDirs.push(dir);

    for (const mode of ['auth_401', 'gemini_signin'] as const) {
      const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
      const adapter = new AcpAdapter({
        launch: makeMockLaunch('gemini-cli'),
        dialect: GEMINI_ACP_DIALECT,
        worktreeRoot: dir,
        threadId: `thread-${mode}`,
        approvals,
        baseEnv: { ...process.env, MOCK_ACP_MODE: mode },
      });
      for await (const _ev of adapter.start(
        { turnId: 'turn-auth', prompt: 'hi', seed: 1 },
        { mode: 'ask' },
      )) {
        // Consume queue until close.
      }
      let caught: unknown;
      try {
        await adapter.settle();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(AcpAuthRequiredError);
      await adapter.dispose();
    }

    const approvalsHang = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const hangAdapter = new AcpAdapter({
      launch: makeMockLaunch('opencode'),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-hang',
      approvals: approvalsHang,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'spawn_hang' },
    });
    const events: AdapterEvent[] = [];
    const iter = hangAdapter
      .start({ turnId: 'turn-hang', prompt: 'TRIGGER_SPAWN_HANG', seed: 1 }, { mode: 'build' })
      [Symbol.asyncIterator]();
    const first = await iter.next();
    if (!first.done) events.push(first.value);
    expect(await hangAdapter.requestStop()).toEqual({ stopped: true, reason: 'requested' });
    while (!(await iter.next()).done) {
      // Drain closed queue.
    }
    expect((await hangAdapter.settle()).outcome).toBe('stopped');
    await hangAdapter.dispose();
  });
});

describe('ACP dialects, normalization, errors, and JSON-RPC peer edge paths', () => {
  test('dialects classify auth errors, rate/quota failures, tool updates, and session load', () => {
    expect(dialectForHarness('gemini-cli')).toBe(GEMINI_ACP_DIALECT);
    expect(dialectForHarness('opencode')).toBe(OPENCODE_ACP_DIALECT);
    expect(dialectForHarness('custom:other')).toBe(GENERIC_CUSTOM_ACP_DIALECT);

    expect(GEMINI_ACP_DIALECT.isAuthRequired(new AcpAgentError(401, 'unauth'))).toBe(true);
    expect(GEMINI_ACP_DIALECT.isAuthRequired(new AcpAgentError(500, 'err'))).toBe(false);
    expect(GEMINI_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(429, 'slow'))).toBe(
      'rate_limit',
    );
    expect(GEMINI_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(500, 'err'))).toBe('unknown');
    expect(GEMINI_ACP_DIALECT.normalizeToolUpdate({ a: 1 })).toEqual({ a: 1 });
    expect(
      GEMINI_ACP_DIALECT.supportsSessionLoad({ agentCapabilities: { loadSession: true } }),
    ).toBe(true);
    expect(GEMINI_ACP_DIALECT.supportsSessionLoad(null)).toBe(false);
    expect(isGeminiSignInLine('not a google url')).toBe(false);

    expect(
      OPENCODE_ACP_DIALECT.isAuthRequired(new AcpAgentError(-32000, 'Authentication required')),
    ).toBe(true);
    // A bare JSON-RPC server error is no longer treated as a sign-in prompt.
    expect(OPENCODE_ACP_DIALECT.isAuthRequired(new AcpAgentError(-32000, 'auth'))).toBe(false);
    expect(OPENCODE_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(429, 'rate'))).toBe(
      'rate_limit',
    );
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(
        new AcpAgentError(-32001, 'quota', { status: 402 }),
      ),
    ).toBe('provider_failure');
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(
        new AcpAgentError(-32001, 'limited', { errorName: 'provider.rate-limit' }),
      ),
    ).toBe('rate_limit');
    expect(
      OPENCODE_ACP_DIALECT.classifyPromptFailure(
        new AcpAgentError(-32001, 'sess', { service: 'session' }),
      ),
    ).toBe('provider_failure');
    expect(OPENCODE_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(500, 'other', {}))).toBe(
      'unknown',
    );
    expect(
      OPENCODE_ACP_DIALECT.normalizeToolUpdate({
        rawOutput: { metadata: { exit: 2, output: 'failed step' } },
      }),
    ).toMatchObject({ rawOutput: { outputSummary: 'failed step', exitCode: 2 } });
    expect(OPENCODE_ACP_DIALECT.normalizeToolUpdate({ rawOutput: {} })).toEqual({ rawOutput: {} });
    expect(
      OPENCODE_ACP_DIALECT.supportsSessionLoad({
        agentCapabilities: { sessionCapabilities: { load: {} } },
      }),
    ).toBe(true);

    expect(GENERIC_CUSTOM_ACP_DIALECT.isAuthRequired(new AcpAgentError(401, 'x'))).toBe(true);
    expect(GENERIC_CUSTOM_ACP_DIALECT.classifyPromptFailure(new AcpAgentError(429, 'x'))).toBe(
      'rate_limit',
    );
    expect(GENERIC_CUSTOM_ACP_DIALECT.normalizeToolUpdate({ k: 1 })).toEqual({ k: 1 });
    expect(GENERIC_CUSTOM_ACP_DIALECT.supportsSessionLoad({})).toBe(false);
  });

  test('normalizeSessionUpdate, sanitizeToolText, extractUsageReport, and error constructors behave consistently', () => {
    const counters = { tokenIndex: 0, ordinal: 0 };
    expect(normalizeSessionUpdate({}, counters)).toBeNull();
    expect(
      normalizeSessionUpdate(
        {
          sessionId: 's1',
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 't1',
            title: 'Read C:\\secret\\file.ts',
          },
        },
        counters,
      ),
    ).toMatchObject({ kind: 'tool_call', title: 'Read [path]' });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't1',
            rawOutput: 'Failed in \\\\server\\share\\file and /Users/alice/x',
          },
        },
        counters,
      ),
    ).toMatchObject({ kind: 'tool_call_update', summary: 'Failed in [path] and [path]' });
    expect(
      ['Answer', ' as', ' Builder\n\nNext'].map((text) =>
        normalizeSessionUpdate(
          { update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } },
          counters,
        ),
      ),
    ).toMatchObject([
      { kind: 'thought', text: 'Answer' },
      { kind: 'thought', text: ' as' },
      { kind: 'thought', text: ' Builder\n\nNext' },
    ]);
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: 'Check C:\\secret\\file.ts now' },
          },
        },
        counters,
      ),
    ).toMatchObject({ kind: 'thought', text: 'Check [path] now' });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 't2',
            kind: 'search',
            locations: [{ path: 'C:\\repo\\src\\a.ts' }, 'src/b.ts'],
            rawInput: {
              query: 'lisbon',
              url: 'https://example.com/guide',
              command: 'rg foo',
              description: 'Search repo for foo',
              paths: ['/Users/alice/repo/c.ts'],
            },
          },
        },
        counters,
      ),
    ).toMatchObject({
      kind: 'tool_call',
      paths: ['a.ts', 'src/b.ts', 'c.ts'],
      urls: ['https://example.com/guide'],
      query: 'lisbon',
      command: 'rg foo',
      description: 'Search repo for foo',
    });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't3',
            title: 'Run tests',
            rawInput: {
              cmd: ['bun', 'test'],
              description: 'Execute test suite',
            },
          },
        },
        counters,
      ),
    ).toMatchObject({
      kind: 'tool_call_update',
      title: 'Run tests',
      command: 'bun test',
      description: 'Execute test suite',
    });
    expect(
      normalizeSessionUpdate(
        {
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 't2',
            locations: [{ path: '/home/dev/out.txt' }],
            rawInput: { urls: ['https://example.com/two', 'ftp://ignored'] },
          },
        },
        counters,
      ),
    ).toMatchObject({
      kind: 'tool_call_update',
      paths: ['out.txt'],
      urls: ['https://example.com/two'],
    });
    expect(sanitizeToolText('a'.repeat(5000)).length).toBe(4096);

    expect(extractUsageReport({ usage: { inputTokens: 4, outputTokens: 9 } })).toEqual({
      inputTokens: 4,
      outputTokens: 9,
      provenance: 'reported',
    });
    expect(extractUsageReport({})).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      provenance: 'unavailable',
    });

    expect(new AcpRpcError(-32001, 'rpc').name).toBe('AcpRpcError');
    expect(new AcpAgentError(-32002, 'agent').code).toBe(-32002);
    expect(new AcpAuthRequiredError().blocker).toBe('auth_required');
    expect(new AcpInvalidResponseError().code).toBe(-32603);
    expect(new AcpFrameTooLargeError('m', 20, 10).maxBytes).toBe(10);
    expect(new AcpConnectionClosedError().name).toBe('AcpConnectionClosedError');
    expect(new AcpTimeoutError('initialize', 50).method).toBe('initialize');
    expect(new AcpUnavailableError('binary_not_found').blocker).toBe('binary_not_found');
  });

  test('AcpJsonRpcPeer handles request timeout, abort signal, incoming RPC handlers, and drain/close', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const replies: string[] = [];
    output.on('data', (chunk) => replies.push(chunk.toString('utf8')));
    const otherLines: string[] = [];

    const peer = new AcpJsonRpcPeer(
      input,
      output,
      {
        onOtherLine: (line) => otherLines.push(line),
        onRequest: async (method, params) => {
          if (method === 'ok') return { echo: params };
          if (method === 'fail') throw new AcpRpcError(-32005, 'custom fail');
          throw new Error('boom');
        },
      },
      { requestTimeoutMs: 40 },
    );

    await peer.notify('client/hello', { ok: true });
    expect(replies.join('')).toContain('client/hello');

    // Timeout path.
    let timeoutErr: unknown;
    try {
      await peer.request('slow/method');
    } catch (err) {
      timeoutErr = err;
    }
    expect(timeoutErr).toBeInstanceOf(AcpTimeoutError);

    // AbortSignal path.
    const ac = new AbortController();
    const abortedCall = peer.request('abort/me', {}, { signal: ac.signal });
    ac.abort();
    let abortErr: unknown;
    try {
      await abortedCall;
    } catch (err) {
      abortErr = err;
    }
    expect(abortErr).toBeInstanceOf(AcpConnectionClosedError);

    // Incoming requests: ok, custom RPC error, generic error.
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'req-ok', method: 'ok', params: { x: 1 } })}\n`,
    );
    input.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: 'req-ok', method: 'ok', params: { x: 2 } })}\n`,
    );
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'req-fail', method: 'fail' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 'req-boom', method: 'other' })}\n`);
    await Bun.sleep(30);
    const outText = replies.join('');
    expect(outText).toContain('"echo":{"x":1}');
    expect(outText).toContain('-32005');
    expect(outText).toContain('ACP client handler failed');

    peer.cancelIncomingRequests();
    input.write('trailing non-json line');
    peer.drainNotifications();
    input.end();
    await Bun.sleep(20);
    expect(otherLines).toContain('trailing non-json line');
    peer.close();
  });

  test('classifyTurnError maps auth/expired-key errors to fixed messages without leaking secrets', () => {
    const secret = 'sk-or-v1-super-secret-marker-9999';
    const authRes = classifyTurnError(new Error(`HTTP 401 unauthorized for api key ${secret}`));
    expect(authRes.errorCode).toBe('auth_expired');
    expect(authRes.errorMessage).toContain('API key expired or invalid');
    expect(authRes.errorMessage).not.toContain(secret);

    const acpAuthRes = classifyTurnError(new AcpAuthRequiredError(`expired token ${secret}`));
    expect(acpAuthRes.errorCode).toBe('auth_expired');
    expect(acpAuthRes.errorMessage).not.toContain(secret);

    // Bare "expired" unrelated to auth must not misclassify as auth_expired.
    const nonAuthRes = classifyTurnError(new Error(`local cache entry expired ${secret}`));
    expect(nonAuthRes.errorCode).toBe('adapter_failed');
    expect(nonAuthRes.errorMessage).not.toContain(secret);

    const closedRes = classifyTurnError(new AcpConnectionClosedError(`closed ${secret}`));
    expect(closedRes.errorCode).toBe('connection_closed');
    expect(closedRes.errorMessage).not.toContain(secret);
  });
});
