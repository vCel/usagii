import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildHarnessTurnArgs, type Message } from '@usagii/shared';
import type { ApprovalPolicyEngine, ApprovalResolution } from '../src/acp/approvals';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import {
  OPENROUTER_MODEL,
  openRouterReasoning,
  resolveOpenRouterModel,
} from '../src/adapters/openrouter/adapter';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import {
  approvalModeForPermission,
  DurableChatService,
  type DurableInboundMessage,
  withTurnArgs,
} from '../src/turns/durable-chat';

/** Spec composer-model-effort-permissions R9 / Q2 / Q3. */

interface Launch {
  readonly harnessId: string;
  readonly args: readonly string[];
  approval?: ApprovalResolution;
  execApproval?: ApprovalResolution;
}

type Behaviour = 'ok' | 'fail';

class CapturingAdapter implements AdapterContract {
  constructor(
    private readonly threadId: string,
    private readonly approvals: ApprovalPolicyEngine,
    private readonly record: Launch,
    private readonly behaviour: Behaviour,
  ) {}

  async probe() {
    return {
      routeKind: 'officialBinary' as const,
      observableTurnEnd: true,
      toolIntents: true,
      enforceableReadOnly: false,
      modelSelection: true,
      systemPrefixControl: false,
      images: false,
      usage: false,
      nativeApprovals: true,
    };
  }

  start(turn: TurnInput): AsyncIterable<AdapterEvent> {
    const { approvals, record, threadId, behaviour } = this;
    return (async function* () {
      // Non-interactive modes (allow/deny) settle immediately; `ask` stays pending.
      const pending = approvals.requestApproval({
        threadId,
        turnId: turn.turnId,
        sessionId: 's1',
        toolCallId: 'tc1',
        toolKey: 'fs.write',
        title: 'Write file',
        toolKind: 'edit',
      });
      const settled = await Promise.race([pending, Bun.sleep(30).then(() => undefined)]);
      if (settled) {
        record.approval = settled;
        approvals.seedThreadGrants(['terminal.exec']);
        record.execApproval = await approvals.requestApproval({
          threadId,
          turnId: turn.turnId,
          sessionId: 's1',
          toolCallId: 'tc2',
          toolKey: 'terminal.exec',
          title: 'Run worktree command',
          toolKind: 'execute',
        });
      } else {
        approvals.cancelAllPending('stop');
      }
      yield { kind: 'text', text: 'ANSWER', tokenIndex: 0 } as AdapterEvent;
      if (behaviour === 'fail') throw new Error('peer crashed');
      yield { kind: 'done', reason: 'completed' } as AdapterEvent;
    })();
  }

  async requestStop() {
    return { stopped: true, reason: 'requested' as const };
  }

  async settle() {
    return {
      outcome: 'completed' as const,
      observedEffects: [],
      usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' as const },
    };
  }
}

const CERT = {
  state: 'available' as const,
  blocker: null,
  verifiedVersion: '9.0.0',
  capabilityTestDate: '2026-11-24',
};

function cmd(type: string, payload: Record<string, unknown>): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

function accepted(msg: Message): { threadId: string; turnId: string | null } {
  if (msg.type !== 'thread.accepted') throw new Error(`unexpected ${JSON.stringify(msg)}`);
  return msg.payload as { threadId: string; turnId: string | null };
}

async function waitIdle(chat: DurableChatService): Promise<void> {
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  const start = Date.now();
  while (internals.activeTurns.size > 0) {
    if (Date.now() - start > 5_000) throw new Error('waitIdle timed out');
    await Bun.sleep(10);
  }
}

describe('per-turn model / effort / permission', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(behaviours: Behaviour[], fetchBodies: string[] = []) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-controls-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('gemini-cli', CERT, 'C:\\Tools\\gemini.cmd');
    registry.setCertification('opencode', CERT, 'C:\\Tools\\opencode.exe');
    const launches: Launch[] = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-controls',
      profileId: 'profile-controls',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'ask',
      defaultWorktreeRoot: dir,
      fetchImpl: async (_url, init) => {
        fetchBodies.push(String(init?.body ?? ''));
        return { ok: false, status: 500 };
      },
      acpAdapterFactory: (input) => {
        const record: Launch = {
          harnessId: input.launch.manifest.harnessId,
          args: input.launch.args,
        };
        const behaviour = behaviours[Math.min(launches.length, behaviours.length - 1)] ?? 'ok';
        launches.push(record);
        return new CapturingAdapter(input.threadId, input.approvals, record, behaviour);
      },
    });
    const threadId = accepted(
      await chat.handleCommand(cmd('thread.create', { title: 'Controls' })),
    ).threadId;
    return { chat, threadId, launches };
  }

  async function startedAgent(chat: DurableChatService, threadId: string, turnId: string) {
    const snap = (await chat.handleCommand(
      cmd('thread.open', { threadId, afterSeq: null, limit: 16 }),
    )) as unknown as {
      payload: { rows: Array<{ turnId: string | null; kind: string; payloadJson: string }> };
    };
    const row = snap.payload.rows.find((r) => r.turnId === turnId && r.kind === 'turn.started');
    return (JSON.parse(row?.payloadJson ?? '{}') as { agent?: Record<string, unknown> }).agent;
  }

  test('persists controls in turn.started.agent, appends manifest args and denies writes on read_only', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    const sent = accepted(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'go',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-flash',
          effort: 'high',
          permission: 'read_only',
        }),
      ),
    );
    await waitIdle(chat);
    const agent = await startedAgent(chat, threadId, sent.turnId ?? '');
    expect(agent?.model).toBe('gemini-2.5-flash');
    expect(agent?.modelId).toBe('gemini-2.5-flash');
    expect(agent?.effort).toBe('high');
    expect(agent?.permission).toBe('read_only');
    expect(launches[0]?.args).toEqual([
      '--acp',
      '--approval-mode',
      'default',
      '--model',
      'gemini-2.5-flash',
    ]);
    expect(launches[0]?.approval?.reason).toBe('policy_deny');
  });

  test('absent controls keep the route default model and the engine-wide approval mode', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    const sent = accepted(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'go',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
        }),
      ),
    );
    await waitIdle(chat);
    const agent = await startedAgent(chat, threadId, sent.turnId ?? '');
    expect(agent?.model).toBe('opencode');
    expect(agent).not.toHaveProperty('effort');
    expect(agent).not.toHaveProperty('permission');
    expect(launches[0]?.args).toEqual(['acp']);
    // Engine mode `ask` leaves the request pending (no immediate resolution).
    expect(launches[0]?.approval).toBeUndefined();
  });

  test('full permission allows writes for the turn', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
        permission: 'full',
      }),
    );
    await waitIdle(chat);
    expect(launches[0]?.approval?.reason).toBe('policy_allow');
  });

  test('broker-only read-only mode denies execution even for a previously granted tool', async () => {
    const { chat, threadId, launches } = await setup(['ok']);
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
        permission: 'read_only',
      }),
    );
    await waitIdle(chat);
    expect(launches[0]?.args).toEqual(['acp']);
    expect(launches[0]?.approval?.reason).toBe('policy_deny');
    expect(launches[0]?.execApproval?.reason).toBe('policy_deny');
  });

  test('retry reuses the stored model, effort and permission', async () => {
    const { chat, threadId, launches } = await setup(['fail', 'ok']);
    const failed = accepted(
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'go',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'gemini-cli',
          modelId: 'gemini-2.5-pro',
          effort: 'max',
          permission: 'full',
        }),
      ),
    );
    await waitIdle(chat);
    const retried = accepted(
      await chat.handleCommand(cmd('turn.retry', { threadId, turnId: failed.turnId })),
    );
    await waitIdle(chat);
    const agent = await startedAgent(chat, threadId, retried.turnId ?? '');
    expect(agent?.model).toBe('gemini-2.5-pro');
    expect(agent?.effort).toBe('max');
    expect(agent?.permission).toBe('full');
    expect(agent?.retryOf ?? null).toBeNull();
    expect(launches[1]?.args).toEqual(launches[0]?.args ?? []);
    expect(launches[1]?.args).toContain('gemini-2.5-pro');
    expect(launches[1]?.approval?.reason).toBe('policy_allow');
  });

  test('harness.list exposes supportsModel / supportsEffort and the built-in catalog', async () => {
    const { chat } = await setup(['ok']);
    const listed = (await chat.handleCommand(cmd('harness.list', {}))) as unknown as {
      payload: {
        harnesses: Array<{
          harnessId: string;
          supportsModel?: boolean;
          supportsEffort?: boolean;
          models?: Array<{ modelId: string; default?: boolean }>;
        }>;
      };
    };
    const byId = new Map(listed.payload.harnesses.map((h) => [h.harnessId, h]));
    expect(byId.get('gemini-cli')?.supportsModel).toBe(true);
    expect(byId.get('gemini-cli')?.supportsEffort).toBe(false);
    expect(byId.get('gemini-cli')?.models?.some((m) => m.default)).toBe(true);
    expect(byId.get('codex')?.supportsEffort).toBe(true);
    expect(byId.get('opencode')?.supportsModel).toBe(false);
    expect(byId.get('opencode')?.models).toBeUndefined();
  });

  test('openrouter route is refused with harness_unavailable even with a key and controls', async () => {
    const bodies: string[] = [];
    const { chat, threadId, launches } = await setup(['ok'], bodies);
    expect(
      chat.installProviderKey('openrouter', new TextEncoder().encode('sk-test-controls')),
    ).toBe(true);
    const reply = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'openrouter',
        modelId: 'anthropic/claude-sonnet-4.5',
        effort: 'medium',
      }),
    );
    expect(reply.type).toBe('error');
    expect((reply as unknown as { payload: { code: string } }).payload.code).toBe(
      'harness_unavailable',
    );
    await waitIdle(chat);
    expect(bodies).toEqual([]);
    expect(launches).toEqual([]);
    chat.removeProviderKey('openrouter');
  });
});

describe('turn control helpers', () => {
  test('permission maps to approval mode; absent keeps the engine mode', () => {
    expect(approvalModeForPermission('full', 'ask')).toBe('allow');
    expect(approvalModeForPermission('ask', 'allow')).toBe('ask');
    expect(approvalModeForPermission('read_only', 'allow')).toBe('deny');
    expect(approvalModeForPermission(null, 'deny')).toBe('deny');
    expect(approvalModeForPermission(undefined, 'allow')).toBe('allow');
  });

  test('withTurnArgs carries model, effort and read-only as ACP session config for codex-acp', () => {
    const registry = new HarnessRegistry();
    registry.setCertification('codex', CERT, 'C:\\Tools\\codex.cmd');
    const launch: LaunchResolution = registry.resolveLaunchable('codex');
    const out = withTurnArgs(launch, {
      modelId: 'gpt-5',
      effort: 'high',
      permission: 'read_only',
    });
    // codex-acp ignores CLI flags, so nothing goes on argv.
    expect(out.args).toEqual([]);
    expect(out.sessionConfig).toEqual([
      { configId: 'model', value: 'gpt-5' },
      { configId: 'reasoning_effort', value: 'high' },
      { configId: 'mode', value: 'read-only' },
    ]);
    // Unmapped effort levels and non-read-only permissions add nothing.
    const bare = withTurnArgs(launch, { modelId: null, effort: 'max', permission: 'full' });
    expect(bare.args).toEqual([]);
    expect(bare.sessionConfig).toBeUndefined();
    expect(launch.sessionConfig).toBeUndefined();
  });

  test('withTurnArgs maps claude-code effort and plan mode to its ACP config ids', () => {
    const registry = new HarnessRegistry();
    registry.setCertification('claude-code', CERT, 'C:\\Tools\\claude-agent-acp.cmd');
    const launch = registry.resolveLaunchable('claude-code');
    const out = withTurnArgs(launch, {
      modelId: 'claude-sonnet-4-5',
      effort: 'max',
      permission: 'read_only',
    });
    expect(out.sessionConfig).toEqual([
      { configId: 'model', value: 'claude-sonnet-4-5' },
      { configId: 'effort', value: 'max' },
      { configId: 'mode', value: 'plan' },
    ]);
  });

  test('model ids that could inject flags or shell syntax are ignored', () => {
    const cliArgs = { model: ['--model', '{model}'] };
    expect(buildHarnessTurnArgs(cliArgs, { modelId: '--dangerously-skip' })).toEqual([]);
    expect(buildHarnessTurnArgs(cliArgs, { modelId: 'a&calc' })).toEqual([]);
    expect(buildHarnessTurnArgs(cliArgs, { modelId: 'gemini-2.5-pro' })).toEqual([
      '--model',
      'gemini-2.5-pro',
    ]);
    expect(buildHarnessTurnArgs(undefined, { modelId: 'x', effort: 'high' })).toEqual([]);
  });

  test('OpenRouter @preset and ~alias model ids pass as --model; unsafe prefixes still fail closed', () => {
    const cliArgs = { model: ['--model', '{model}'] };
    for (const id of ['@preset/first', '~anthropic/claude-opus-latest', 'gpt-5-codex']) {
      expect(buildHarnessTurnArgs(cliArgs, { modelId: id })).toEqual(['--model', id]);
    }
    for (const id of ['-m', '@-model', '~-x', '@', '~', '@@x', '~~x', '@~x', '@x;calc', '~x|y']) {
      expect(buildHarnessTurnArgs(cliArgs, { modelId: id })).toEqual([]);
    }
    expect(buildHarnessTurnArgs(cliArgs, { modelId: `@${'a'.repeat(199)}` })).toHaveLength(2);
    expect(buildHarnessTurnArgs(cliArgs, { modelId: `@${'a'.repeat(200)}` })).toEqual([]);
  });

  test('openrouter keeps the fixed model for non-slug ids and clamps effort', () => {
    expect(resolveOpenRouterModel('openai/gpt-5')).toBe('openai/gpt-5');
    expect(resolveOpenRouterModel('gpt-4.1-mini')).toBe(OPENROUTER_MODEL);
    expect(resolveOpenRouterModel(null)).toBe(OPENROUTER_MODEL);
    expect(openRouterReasoning('default')).toBeUndefined();
    expect(openRouterReasoning('low')).toEqual({ effort: 'low' });
    expect(openRouterReasoning('xhigh')).toEqual({ effort: 'xhigh' });
    expect(openRouterReasoning('max')).toEqual({ effort: 'max' });
  });
});
