import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { BUILTIN_HARNESS_MANIFESTS } from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { dialectForHarness } from '../src/acp/dialects';
import type { LaunchResolution } from '../src/acp/registry';
import { ACP_PROTOCOL_VERSION, AcpAdapter } from '../src/adapters/acp/acp-adapter';
import type { TurnPolicy } from '../src/adapters/contract';

const tempDirs: string[] = [];

function makeWorktree(): string {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-v1-'));
  tempDirs.push(dir);
  writeFileSync(join(dir, 'inside.txt'), 'hello inside\n', 'utf8');
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

interface MockPeerScript {
  onRpc: (
    msg: { id?: number; method?: string; params?: Record<string, unknown> },
    reply: (result: unknown, error?: { code: number; message: string }) => void,
    sendRequest: (method: string, params: unknown) => Promise<unknown>,
  ) => void;
}

function createFakeSpawn(script: MockPeerScript) {
  const spawnedEnvs: Array<Record<string, string | undefined>> = [];

  const spawnImpl = ((
    _cmd: string,
    _args: readonly string[],
    opts: { env?: Record<string, string | undefined> },
  ) => {
    spawnedEnvs.push(opts.env ?? {});
    const proc = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      pid: number;
      exitCode: number | null;
      kill: () => boolean;
    };
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.pid = 424242;
    proc.exitCode = null;
    proc.kill = () => {
      proc.exitCode = 0;
      proc.emit('exit', 0, null);
      return true;
    };

    let nextServerReqId = 9000;
    const pendingServerCalls = new Map<
      number,
      (res: { result?: unknown; error?: unknown }) => void
    >();

    const sendRequest = (method: string, params: unknown): Promise<unknown> =>
      new Promise((resolve) => {
        const id = nextServerReqId++;
        pendingServerCalls.set(id, (res) => resolve(res));
        proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });

    let buf = '';
    proc.stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      for (;;) {
        const nl = buf.indexOf('\n');
        if (nl === -1) break;
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: unknown;
        };
        if (msg.id !== undefined && !msg.method) {
          const cb = pendingServerCalls.get(msg.id);
          if (cb) {
            pendingServerCalls.delete(msg.id);
            cb({ result: msg.result, error: msg.error });
          }
          continue;
        }
        script.onRpc(
          msg,
          (result, error) => {
            if (msg.id === undefined) return;
            const payload = error
              ? { jsonrpc: '2.0', id: msg.id, error }
              : { jsonrpc: '2.0', id: msg.id, result };
            proc.stdout.write(`${JSON.stringify(payload)}\n`);
          },
          sendRequest,
        );
      }
    });

    return proc;
  }) as unknown as typeof import('node:child_process').spawn;

  return { spawnImpl, spawnedEnvs };
}

function makeLaunch(harnessId = 'opencode'): LaunchResolution {
  const manifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === harnessId);
  if (!manifest) throw new Error(`Missing manifest ${harnessId}`);
  return {
    manifest,
    routeConfig: {
      kind: 'officialBinary',
      harnessId,
      binaryPath: manifest.executableCandidates.win32[0] ?? harnessId,
      loginOwner: 'vendor-cli',
    },
    binaryPath: manifest.executableCandidates.win32[0] ?? harnessId,
    args: manifest.acpArgs,
    envAllowlist: manifest.envAllowlist,
  };
}

describe('AcpAdapter v1 baseline & security invariants', () => {
  test('locks initialize to protocolVersion=1, injects systemPrompt, resumes session, handles elicitation & blocks path traversal', async () => {
    const worktreeRoot = makeWorktree();
    const seenMethods: string[] = [];
    let initProtoVersion: unknown;
    let sessionSystemPrompt: unknown;
    let traversalReply: unknown;
    let elicitationReply: unknown;

    const { spawnImpl, spawnedEnvs } = createFakeSpawn({
      onRpc: (msg, reply, sendRequest) => {
        if (msg.method) seenMethods.push(msg.method);
        if (msg.method === 'initialize') {
          initProtoVersion = msg.params?.protocolVersion;
          reply({
            protocolVersion: 1,
            agentCapabilities: {
              sessionResume: true,
              loadSession: true,
              sessionCapabilities: { systemPrompt: { mode: ['append'] } },
            },
          });
          return;
        }
        if (msg.method === 'session/resume') {
          sessionSystemPrompt = msg.params?.systemPrompt;
          reply({ sessionId: msg.params?.sessionId });
          return;
        }
        if (msg.method === 'session/prompt') {
          void (async () => {
            traversalReply = await sendRequest('fs/read_text_file', {
              path: '../outside-secret.txt',
            });
            elicitationReply = await sendRequest('session/elicit', {
              message: 'Confirm deployment target',
              mode: 'form',
            });
            reply({ stopReason: 'end_turn' });
          })();
        }
      },
    });

    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: makeLaunch('opencode'),
      dialect: dialectForHarness('opencode'),
      worktreeRoot,
      threadId: 'thread-v1',
      approvals,
      spawnImpl,
      baseEnv: {
        PATH: process.env.PATH,
        ANTHROPIC_API_KEY: 'must-be-scrubbed',
        OPENAI_API_KEY: 'must-be-scrubbed',
      },
      systemPrompt: 'Follow strict worktree boundaries.',
      resumeSessionId: 'sess-prev-1',
    });

    const policy: TurnPolicy = { mode: 'build' };
    const events: string[] = [];
    for await (const ev of adapter.start({ turnId: 'turn-1', prompt: 'Hello' }, policy)) {
      events.push(ev.kind);
      if (ev.kind === 'approval_requested') {
        approvals.resolveRequest(ev.requestId, 'allow_once');
      }
    }

    expect(initProtoVersion).toBe(ACP_PROTOCOL_VERSION);
    expect(sessionSystemPrompt).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: 'Follow strict worktree boundaries.' }],
    });
    expect(seenMethods).toContain('session/resume');
    expect((traversalReply as { error?: { code?: number } }).error?.code).toBe(-32001);
    expect((elicitationReply as { result?: { action?: string } }).result?.action).toBe('accept');
    expect(events).toContain('approval_requested');
    expect(events).toContain('done');
    expect(spawnedEnvs[0]?.ANTHROPIC_API_KEY).toBeUndefined();
    expect(spawnedEnvs[0]?.OPENAI_API_KEY).toBeUndefined();

    await adapter.dispose();
  });

  test('rejects ACP v2 handshake response with -32002', async () => {
    const worktreeRoot = makeWorktree();
    const { spawnImpl } = createFakeSpawn({
      onRpc: (msg, reply) => {
        if (msg.method === 'initialize') {
          reply({ protocolVersion: 2 });
        }
      },
    });

    const adapter = new AcpAdapter({
      launch: makeLaunch('gemini-cli'),
      dialect: dialectForHarness('gemini-cli'),
      worktreeRoot,
      threadId: 'thread-v2-reject',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      spawnImpl,
    });

    const iterate = async () => {
      for await (const _ev of adapter.start(
        { turnId: 'turn-2', prompt: 'Hi' },
        { mode: 'build' },
      )) {
        // drain
      }
      await adapter.settle();
    };
    await expect(iterate()).rejects.toMatchObject({ code: -32002 });
    await adapter.dispose();
  });

  test('sign-in blocked during initialize kills the child; the next turn respawns exactly once', async () => {
    const worktreeRoot = makeWorktree();
    let promptSignIn = true;
    let adapter: AcpAdapter | undefined;
    const { spawnImpl: baseSpawn } = createFakeSpawn({
      onRpc: (msg, reply) => {
        if (msg.method === 'initialize') {
          // White-box: the peer only surfaces sign-in text via oversized/tail lines, so flip the
          // flag the dialect detector would set, before initialize resolves.
          if (promptSignIn && adapter) {
            (adapter as unknown as { signInBlocked: boolean }).signInBlocked = true;
          }
          reply({ protocolVersion: 1 });
          return;
        }
        if (msg.method === 'session/new') {
          reply({ sessionId: 'sess-fresh' });
          return;
        }
        if (msg.method === 'session/prompt') {
          reply({ stopReason: 'end_turn' });
        }
      },
    });
    const procs: Array<{ exitCode: number | null }> = [];
    const spawnImpl = ((...args: Parameters<typeof baseSpawn>) => {
      const proc = baseSpawn(...args) as unknown as { exitCode: number | null };
      procs.push(proc);
      return proc;
    }) as unknown as typeof baseSpawn;

    adapter = new AcpAdapter({
      launch: makeLaunch('opencode'),
      dialect: dialectForHarness('opencode'),
      worktreeRoot,
      threadId: 'thread-signin',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      spawnImpl,
    });

    for await (const _ev of adapter.start({ turnId: 't1', prompt: 'a' }, { mode: 'build' })) {
      // drain
    }
    expect(procs).toHaveLength(1);
    expect(procs[0]?.exitCode).not.toBeNull(); // not leaked
    expect(adapter.sessionId).toBeUndefined();

    promptSignIn = false;
    const kinds: string[] = [];
    for await (const ev of adapter.start({ turnId: 't2', prompt: 'b' }, { mode: 'build' })) {
      kinds.push(ev.kind);
    }
    expect((await adapter.settle()).outcome).toBe('completed');
    expect(procs).toHaveLength(2);
    expect(adapter.sessionId).toBe('sess-fresh');
    await adapter.dispose();
    expect(procs[1]?.exitCode).not.toBeNull();
  });

  test('a turn after requestStop respawns instead of reusing the closed peer', async () => {
    const worktreeRoot = makeWorktree();
    let spawns = 0;
    let holdPrompt = true;
    const { spawnImpl: baseSpawn } = createFakeSpawn({
      onRpc: (msg, reply) => {
        if (msg.method === 'initialize') reply({ protocolVersion: 1 });
        else if (msg.method === 'session/new') reply({ sessionId: `sess-${spawns}` });
        else if (msg.method === 'session/prompt' && !holdPrompt) reply({ stopReason: 'end_turn' });
      },
    });
    const spawnImpl = ((...args: Parameters<typeof baseSpawn>) => {
      spawns += 1;
      return baseSpawn(...args);
    }) as unknown as typeof baseSpawn;

    const adapter = new AcpAdapter({
      launch: makeLaunch('opencode'),
      dialect: dialectForHarness('opencode'),
      worktreeRoot,
      threadId: 'thread-restart',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      spawnImpl,
    });

    const first = adapter.start({ turnId: 't1', prompt: 'a' }, { mode: 'build' });
    const drainFirst = (async () => {
      for await (const _ev of first) {
        // drain
      }
    })();
    while (!adapter.sessionId) await Bun.sleep(5);
    await adapter.requestStop();
    await drainFirst;
    expect(adapter.sessionId).toBeUndefined();

    holdPrompt = false;
    for await (const _ev of adapter.start({ turnId: 't2', prompt: 'b' }, { mode: 'build' })) {
      // drain
    }
    expect((await adapter.settle()).outcome).toBe('completed');
    expect(spawns).toBe(2);
    expect(adapter.sessionId).toBe('sess-2');
    await adapter.dispose();
  });

  test('gates systemPrompt on agent capability, avoids duplicating policy.instructions, and cancels schema/url elicitation without handler', async () => {
    const worktreeRoot = makeWorktree();
    let initCaps: Record<string, unknown> | undefined;
    let newSessionParams: Record<string, unknown> | undefined;
    let promptText = '';
    let formSchemaReply: unknown;
    let urlModeReply: unknown;

    const { spawnImpl } = createFakeSpawn({
      onRpc: (msg, reply, sendRequest) => {
        if (msg.method === 'initialize') {
          initCaps = msg.params?.clientCapabilities as Record<string, unknown> | undefined;
          reply({
            protocolVersion: 1,
            agentCapabilities: {
              sessionCapabilities: { systemPrompt: { mode: ['append'] } },
            },
          });
          return;
        }
        if (msg.method === 'session/new') {
          newSessionParams = msg.params;
          reply({ sessionId: 'sess-gated' });
          return;
        }
        if (msg.method === 'session/prompt') {
          const blocks = msg.params?.prompt as Array<{ text?: string }> | undefined;
          promptText = blocks?.map((b) => b.text ?? '').join('') ?? '';
          void (async () => {
            formSchemaReply = await sendRequest('session/elicit', {
              message: 'Enter API token',
              mode: 'form',
              requestedSchema: {
                type: 'object',
                properties: { apiKey: { type: 'string' } },
                required: ['apiKey'],
              },
            });
            urlModeReply = await sendRequest('session/elicit', {
              message: 'Open login URL',
              mode: 'url',
            });
            reply({ stopReason: 'end_turn' });
          })();
        }
      },
    });

    const adapter = new AcpAdapter({
      launch: makeLaunch('opencode'),
      dialect: dialectForHarness('opencode'),
      worktreeRoot,
      threadId: 'thread-gated',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      spawnImpl,
    });

    for await (const _ev of adapter.start(
      { turnId: 't1', prompt: 'Hello' },
      { mode: 'build', instructions: 'Be concise.' },
    )) {
      // drain
    }

    // Elicitation is NOT advertised when no onElicitation handler is wired.
    expect(initCaps?.elicitation).toBeUndefined();
    // systemPrompt is sent in ACP spec shape and NOT duplicated into session/prompt.
    expect(newSessionParams?.systemPrompt).toEqual({
      mode: 'append',
      content: [{ type: 'text', text: 'Be concise.' }],
    });
    expect(promptText).toBe('Hello');
    // Unsolicited form-with-schema and url elicitations cancel safely instead of empty accept.
    expect((formSchemaReply as { result?: { action?: string } }).result?.action).toBe('cancel');
    expect((urlModeReply as { result?: { action?: string } }).result?.action).toBe('cancel');
    await adapter.dispose();
  });

  test('omits systemPrompt on session/new when agent does not advertise systemPrompt capability', async () => {
    const worktreeRoot = makeWorktree();
    let newSessionParams: Record<string, unknown> | undefined;
    let promptText = '';

    const { spawnImpl } = createFakeSpawn({
      onRpc: (msg, reply) => {
        if (msg.method === 'initialize') {
          reply({ protocolVersion: 1, agentCapabilities: {} });
          return;
        }
        if (msg.method === 'session/new') {
          newSessionParams = msg.params;
          reply({ sessionId: 'sess-no-sp' });
          return;
        }
        if (msg.method === 'session/prompt') {
          const blocks = msg.params?.prompt as Array<{ text?: string }> | undefined;
          promptText = blocks?.map((b) => b.text ?? '').join('') ?? '';
          reply({ stopReason: 'end_turn' });
        }
      },
    });

    const adapter = new AcpAdapter({
      launch: makeLaunch('opencode'),
      dialect: dialectForHarness('opencode'),
      worktreeRoot,
      threadId: 'thread-no-sp',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      spawnImpl,
    });

    for await (const _ev of adapter.start(
      { turnId: 't1', prompt: 'Hello' },
      { mode: 'build', instructions: 'Be concise.' },
    )) {
      // drain
    }

    expect(newSessionParams?.systemPrompt).toBeUndefined();
    expect(promptText).toContain('Be concise.');
    await adapter.dispose();
  });
});
