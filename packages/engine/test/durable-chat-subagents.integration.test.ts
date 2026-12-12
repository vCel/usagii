import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  DEFAULT_SUBAGENT_PROFILES,
  type HarnessSessionConfigEntry,
  type Message,
} from '@usagii/shared';
import type { ApprovalPolicyEngine } from '../src/acp/approvals';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type {
  AdapterContract,
  AdapterEvent,
  TurnInput,
  TurnPolicy,
  UsageReport,
} from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { AcpMcpServerEntry } from '../src/context/mcp-gate';
import { createWorkerSubagentStore } from '../src/db/subagent-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import type { HookCommandExecutor, HookCommandInput } from '../src/orchestrator/agent-hook-runner';
import {
  callEngineSpawnPipe,
  SUBAGENT_BRIDGE_MAX_PARALLEL_ENV,
  SUBAGENT_BRIDGE_PIPE_ENV,
  SUBAGENT_BRIDGE_SERVER_NAME,
  SUBAGENT_BRIDGE_TOKEN_ENV,
} from '../src/orchestrator/mcp-spawn-bridge';
import {
  SubagentOrchestrator,
  subagentModelCandidates,
} from '../src/orchestrator/subagent-orchestrator';
import { EnginePipeServer } from '../src/pipe-server';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../src/turns/durable-chat';

const CERT = (verifiedVersion: string) => ({
  state: 'available' as const,
  blocker: null,
  verifiedVersion,
  capabilityTestDate: '2026-12-03',
});

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

type PayloadOf<T extends Message['type']> =
  Extract<Message, { type: T }> extends { readonly payload: infer P } ? P : never;

function payloadOf<T extends Message['type']>(msg: Message, type: T): PayloadOf<T> {
  if (msg.type !== type) {
    throw new Error(`expected ${type} but got ${msg.type}: ${JSON.stringify(msg.payload)}`);
  }
  return Reflect.get(msg, 'payload') as PayloadOf<T>;
}

async function waitUntil(pred: () => boolean, timeoutMs = 4_000): Promise<void> {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out');
    await Bun.sleep(10);
  }
}

async function waitIdle(chat: DurableChatService): Promise<void> {
  const internals = chat as unknown as { activeTurns: Map<string, unknown> };
  await waitUntil(() => internals.activeTurns.size === 0, 5_000);
}

class Deferred<T> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  constructor() {
    this.promise = new Promise<T>((r) => {
      this.resolve = r;
    });
  }
}

describe('ACP subagent wiring end to end (R5, R7, R8, R9, R10)', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];
  const servers: EnginePipeServer[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.close();
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  async function setup(options?: {
    readonly childHold?: Deferred<void>;
    /** Holds the fake `prepareWorktree` after it records the path, until resolved. */
    readonly worktreeHold?: Deferred<void>;
    readonly withPipeServer?: boolean;
    /**
     * Persisted `enableSubagents` setting, saved at setup. Defaults to `true` (also the engine
     * default). `false` saves an explicit off; `'pristine'` leaves settings unsaved
     * (`isDefault: true`, which reads as on).
     */
    readonly subagentsEnabled?: boolean | 'pristine';
    /** Dev-only `USAGII_SUBAGENTS=1` force-on override. Defaults to `false`. */
    readonly envOverride?: boolean;
    /** Real git repo root: uses the built-in git worktree lifecycle instead of the fake seam. */
    readonly realRepo?: string;
    /** Fake hook command executor (never spawns a shell). */
    readonly hookExecutor?: HookCommandExecutor;
    /** Replaces the default child script. */
    readonly childScript?: (input: {
      readonly worktreeRoot: string;
      readonly approvals: ApprovalPolicyEngine;
      readonly harnessId: string;
    }) => AsyncGenerator<AdapterEvent>;
  }) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-subagents-e2e-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    const pipeName =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\usagii-sub-test-${randomUUID()}`
        : join(dir, 'engine.sock');

    const registry = new HarnessRegistry();
    registry.setCertification('opencode', CERT('2.1.0'), 'C:\\Tools\\opencode.exe');
    registry.setCertification('claude-code', CERT('2.0.0'), 'C:\\Tools\\claude.exe');
    registry.setCertification('gemini-cli', CERT('0.70.0'), 'C:\\Tools\\gemini.cmd');
    registry.setCertification('codex', CERT('0.50.0'), 'C:\\Tools\\codex.exe');

    const orchestrator = new SubagentOrchestrator({
      store: createWorkerSubagentStore(worker),
      releaseOrphanedClaims: false,
      batchIntervalMs: 5,
      ...(options?.hookExecutor ? { hookExecutor: options.hookExecutor } : {}),
    });
    await orchestrator.startupMaintenance();
    if (options?.subagentsEnabled !== 'pristine') {
      await orchestrator.saveSettings({
        ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
        enableSubagents: options?.subagentsEnabled !== false,
      });
    }

    const preparedWorktrees: string[] = [];
    const cleanedWorktrees: string[] = [];
    const stoppedChildren: string[] = [];
    const launches: Array<{
      readonly harnessId: string;
      readonly worktreeRoot: string;
      readonly args: readonly string[];
      readonly sessionConfig: readonly HarnessSessionConfigEntry[];
      readonly approvals: ApprovalPolicyEngine;
      readonly mcpServers?: readonly AcpMcpServerEntry[];
    }> = [];

    let parentRelease: Deferred<void> | null = null;
    let parentStarted = new Deferred<void>();
    let nextLaunchIsParent = false;

    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-subagent-test',
      profileId: 'profile-subagent-test',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: options?.realRepo ?? dir,
      subagentOrchestrator: orchestrator,
      subagentBridgePipeName: pipeName,
      subagentBridgeEnvOverride: options?.envOverride ?? false,
      ...(options?.realRepo
        ? {}
        : {
            subagentWorktreeLifecycle: {
              prepareWorktree: async ({ runId }: { readonly runId: string }) => {
                const wt = join(dir, `wt-${runId}`);
                preparedWorktrees.push(wt);
                await options?.worktreeHold?.promise;
                return { worktreePath: wt, branchName: `usagii-sub-${runId}` };
              },
              cleanupWorktree: async ({ worktreePath }: { readonly worktreePath: string }) => {
                cleanedWorktrees.push(worktreePath);
              },
            },
          }),
      acpAdapterFactory: (input: {
        readonly launch: LaunchResolution;
        readonly threadId: string;
        readonly worktreeRoot: string;
        readonly approvals: ApprovalPolicyEngine;
        readonly mcpServers?: readonly AcpMcpServerEntry[];
      }): AdapterContract => {
        launches.push({
          harnessId: input.launch.manifest.harnessId,
          worktreeRoot: input.worktreeRoot,
          args: input.launch.args,
          sessionConfig: input.launch.sessionConfig ?? [],
          approvals: input.approvals,
          mcpServers: input.mcpServers,
        });
        // The next launch after `thread.send` is the parent turn; every other one is a child.
        const isParent = nextLaunchIsParent;
        nextLaunchIsParent = false;
        return {
          async probe() {
            return {
              routeKind: 'officialBinary',
              observableTurnEnd: true,
              toolIntents: true,
              enforceableReadOnly: true,
              modelSelection: false,
              systemPrefixControl: false,
              images: false,
              usage: true,
              nativeApprovals: true,
            };
          },
          async *start(_turn: TurnInput, _policy: TurnPolicy): AsyncGenerator<AdapterEvent> {
            if (isParent) {
              parentStarted.resolve();
              if (parentRelease) {
                await parentRelease.promise;
              }
              yield { kind: 'text', text: 'Parent turn complete.', tokenIndex: 0 };
              return;
            }
            if (options?.childScript) {
              yield* options.childScript({
                worktreeRoot: input.worktreeRoot,
                approvals: input.approvals,
                harnessId: input.launch.manifest.harnessId,
              });
              return;
            }
            yield {
              kind: 'tool_call',
              sessionId: 'child-sess',
              toolCallId: 'tc-1',
              ordinal: 0,
              title: 'packages/engine/src/main.ts',
              toolKind: 'read_file',
              status: 'in_progress',
            };
            if (options?.childHold) {
              await options.childHold.promise;
            }
            yield {
              kind: 'tool_call',
              sessionId: 'child-sess',
              toolCallId: 'tc-1',
              ordinal: 1,
              title: 'packages/engine/src/main.ts',
              toolKind: 'read_file',
              status: 'completed',
            };
            yield {
              kind: 'text',
              text: `Child ${input.launch.manifest.harnessId} finished in ${input.worktreeRoot}`,
              tokenIndex: 0,
            };
          },
          async requestStop() {
            if (!isParent) stoppedChildren.push(input.launch.manifest.harnessId);
            options?.childHold?.resolve();
            parentRelease?.resolve();
            return { stopped: true, reason: 'requested' };
          },
          async settle() {
            const usage: UsageReport = { inputTokens: 8, outputTokens: 10, provenance: 'reported' };
            return { outcome: 'completed', observedEffects: [], usage };
          },
        };
      },
    } as DurableChatOptions);

    const updates: Array<Extract<Message, { type: 'subagent.update' }>> = [];
    chat.subscribeGenUi((msg) => {
      if (msg.type === 'subagent.update') updates.push(msg);
    });

    if (options?.withPipeServer) {
      const server = new EnginePipeServer({ pipeName, chat });
      await server.listen();
      servers.push(server);
    }

    const created = await chat.handleCommand(cmd('thread.create', { title: 'Subagent thread' }));
    const threadId = payloadOf(created, 'thread.accepted').threadId;

    const launchParent = async (permission: 'read_only' | 'ask' | 'full') => {
      parentStarted = new Deferred<void>();
      parentRelease = new Deferred<void>();
      nextLaunchIsParent = true;
      await chat.handleCommand(
        cmd('thread.send', {
          threadId,
          prompt: 'Orchestrate subagent',
          presetId: 'builder',
          route: 'acp',
          harnessId: 'opencode',
          permission,
        }),
      );
      await parentStarted.promise;
      const parentLaunch = launches.at(-1);
      return {
        parentLaunch,
        bridgeEntry: parentLaunch?.mcpServers?.find((s) => s.name === SUBAGENT_BRIDGE_SERVER_NAME),
        finishParent: async () => {
          parentRelease?.resolve();
          await waitIdle(chat);
        },
      };
    };

    const startParentTurn = async (permission: 'read_only' | 'ask' | 'full') => {
      const { bridgeEntry, finishParent } = await launchParent(permission);
      if (!bridgeEntry?.env) throw new Error('missing spawn bridge MCP entry on parent launch');
      return {
        bridgeEntry,
        token: bridgeEntry.env[SUBAGENT_BRIDGE_TOKEN_ENV] ?? '',
        pipe: bridgeEntry.env[SUBAGENT_BRIDGE_PIPE_ENV] ?? '',
        finishParent,
      };
    };

    const pendingApprovals = async () =>
      payloadOf(
        await chat.handleCommand(cmd('approval.list', { threadId })),
        'approval.list.result',
      ).pending;

    const waitForPending = async (
      predicate: (item: { readonly toolCallId: string }) => boolean,
    ) => {
      let found: Awaited<ReturnType<typeof pendingApprovals>>[number] | undefined;
      const start = Date.now();
      while (!found) {
        if (Date.now() - start > 4_000) throw new Error('pending approval never appeared');
        found = (await pendingApprovals()).find(predicate);
        if (!found) await Bun.sleep(10);
      }
      return found;
    };

    return {
      chat,
      worker,
      orchestrator,
      threadId,
      pipeName,
      launches,
      updates,
      preparedWorktrees,
      cleanedWorktrees,
      stoppedChildren,
      launchParent,
      startParentTurn,
      pendingApprovals,
      waitForPending,
    };
  }

  test('named pipe bridge spawns explore worker, streams subagent.update, enforces depth=1, and rejects forged/expired tokens', async () => {
    const { chat, threadId, pipeName, launches, updates, startParentTurn } = await setup({
      withPipeServer: true,
    });

    const parent = await startParentTurn('ask');
    expect(parent.pipe).toBe(pipeName);
    expect(parent.token.length).toBeGreaterThanOrEqual(32);

    // Forged token is refused over the real named pipe.
    const forged = await callEngineSpawnPipe({
      pipeName,
      token: '0'.repeat(64),
      request: { profileId: 'explore', task: 'Should fail' },
    });
    expect(forged.ok).toBe(false);
    expect(forged.errorCode).toBe('unauthorized_bridge_token');

    // Valid token spawns explore worker on parent's ACP harness with mcpServers: [] (depth 1).
    const spawnRes = await callEngineSpawnPipe({
      pipeName,
      token: parent.token,
      request: {
        profileId: 'explore',
        task: 'Inspect main.ts',
        stepLabels: ['Scan', 'Summarize'],
      },
    });
    expect(spawnRes.ok).toBe(true);
    expect(spawnRes.status).toBe('completed');
    expect(spawnRes.summary).toContain('Child opencode finished');
    expect(spawnRes.runId).toBeTruthy();

    // Child ACP launch MUST NOT receive the spawn bridge (`mcpServers: []`).
    const childLaunch = launches.at(-1);
    expect(childLaunch?.mcpServers).toEqual([]);

    // Unsolicited `subagent.update` push frames were streamed including terminal completion.
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.at(-1)?.payload.run.status).toBe('completed');

    // Persisted in SQLite and returned by `subagent.list`.
    const listed = payloadOf(
      await chat.handleCommand(cmd('subagent.list', { threadId })),
      'subagent.list.result',
    );
    expect(listed.runs.some((r) => r.runId === spawnRes.runId && r.status === 'completed')).toBe(
      true,
    );

    // Once the parent turn ends, the per-turn token is revoked.
    await parent.finishParent();
    const expired = await callEngineSpawnPipe({
      pipeName,
      token: parent.token,
      request: { profileId: 'explore', task: 'After turn end' },
    });
    expect(expired.ok).toBe(false);
    expect(expired.errorCode).toBe('unauthorized_bridge_token');
  });

  describe('user /spawn: dispatch (subagent.dispatch)', () => {
    const runUpdates = (
      updates: Array<Extract<Message, { type: 'subagent.update' }>>,
      runId: string | undefined,
    ) => updates.filter((u) => u.payload.run.runId === runId).map((u) => u.payload.run);
    const settledRun = async (
      updates: Array<Extract<Message, { type: 'subagent.update' }>>,
      runId: string | undefined,
    ) => {
      await waitUntil(() =>
        runUpdates(updates, runId).some((r) => r.status !== 'pending' && r.status !== 'running'),
      );
      return runUpdates(updates, runId).at(-1);
    };

    test('is refused while enableSubagents is off', async () => {
      const { chat, threadId } = await setup({ subagentsEnabled: false });
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'explore', task: 'Look around' }),
        ),
        'subagent.dispatch.result',
      );
      expect(res).toMatchObject({ ok: false, status: 'refused', errorCode: 'subagents_disabled' });
    });

    test('a write role on an idle ask thread surfaces its approval in approval.list and runs once allowed', async () => {
      const { chat, threadId, updates, launchParent, waitForPending, pendingApprovals } =
        await setup();
      // Establish the thread's harness + `ask` permission, then let the thread go idle.
      const parent = await launchParent('ask');
      await parent.finishParent();

      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'implement', task: 'Add tests' }),
        ),
        'subagent.dispatch.result',
      );
      expect(res.status).toBe('started');

      // No parent turn is running, yet the spawn gate is listed and answerable on the thread.
      const gate = await waitForPending((item) => item.toolCallId.startsWith('subspawn-'));
      const resolved = payloadOf(
        await chat.handleCommand(
          cmd('approval.respond', { threadId, requestId: gate.requestId, decision: 'allow_once' }),
        ),
        'approval.resolved',
      );
      expect(resolved.applied).toBe(true);
      const run = await settledRun(updates, res.runId);
      expect(run?.status).toBe('completed');
      expect(await pendingApprovals()).toEqual([]);
    });

    test('an active full-permission dispatch does not auto-approve a later write dispatch after the thread moves to ask', async () => {
      let releaseFirst!: () => void;
      const firstHold = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let childIndex = 0;
      const { chat, threadId, updates, launchParent, waitForPending, pendingApprovals } =
        await setup({
          childScript: async function* () {
            const idx = childIndex++;
            if (idx === 0) {
              yield { kind: 'text', text: 'exploring', tokenIndex: 0 };
              await firstHold;
            }
            yield { kind: 'text', text: `done-${idx}`, tokenIndex: idx };
          },
        });

      const fullParent = await launchParent('full');
      await fullParent.finishParent();

      const first = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'explore', task: 'Hold full engine' }),
        ),
        'subagent.dispatch.result',
      );
      expect(first.status).toBe('started');
      await waitUntil(() => childIndex === 1);

      // Thread moves to `ask` while the earlier `full` read-only dispatch is still active.
      const askParent = await launchParent('ask');
      await askParent.finishParent();

      const second = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'implement', task: 'Needs prompt' }),
        ),
        'subagent.dispatch.result',
      );
      expect(second.status).toBe('started');

      // The write dispatch must still prompt rather than reusing the active `full` engine.
      const gate = await waitForPending((item) => item.toolCallId.startsWith('subspawn-'));
      const resolved = payloadOf(
        await chat.handleCommand(
          cmd('approval.respond', { threadId, requestId: gate.requestId, decision: 'allow_once' }),
        ),
        'approval.resolved',
      );
      expect(resolved.applied).toBe(true);
      releaseFirst();

      expect((await settledRun(updates, first.runId))?.status).toBe('completed');
      expect((await settledRun(updates, second.runId))?.status).toBe('completed');
      expect(await pendingApprovals()).toEqual([]);
    });

    test('observed tool calls get the built-in blocks: read-only shell and MCP-qualified Task stop the run', async () => {
      for (const blocked of [
        { toolKind: 'execute', title: 'bun test', expect: 'read-only' },
        { toolKind: 'other', title: 'mcp__claude__Task', expect: 'maxDepth = 1' },
      ]) {
        const { chat, threadId, updates, launchParent } = await setup({
          childScript: async function* () {
            yield {
              kind: 'tool_call',
              sessionId: 'child-sess',
              toolCallId: 'tc-blocked',
              ordinal: 0,
              title: blocked.title,
              toolKind: blocked.toolKind,
              status: 'pending',
            };
            yield { kind: 'text', text: 'should never finish', tokenIndex: 0 };
          },
        });
        const parent = await launchParent('full');
        await parent.finishParent();
        const res = payloadOf(
          await chat.handleCommand(
            cmd('subagent.dispatch', { threadId, profileId: 'explore', task: 'Look' }),
          ),
          'subagent.dispatch.result',
        );
        const run = await settledRun(updates, res.runId);
        expect(run?.status).toBe('failed');
        expect(run?.returnEnvelope).toContain('Blocked by hook');
        expect(run?.returnEnvelope).toContain(blocked.expect);
      }
    });

    test('fallback models: an unavailable primary and a primary that fails to start both fall through in order', async () => {
      const { chat, threadId, updates, launches, stoppedChildren, launchParent } = await setup({
        childScript: async function* ({ harnessId }) {
          if (harnessId === 'claude-code') {
            yield {
              kind: 'unknown_update',
              sessionId: 'child-sess',
              ordinal: 0,
              variant: 'session_info',
            };
            throw new Error('claude failed to start');
          }
          yield { kind: 'text', text: `ran on ${harnessId}`, tokenIndex: 0 };
        },
      });
      const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
      if (!explore) throw new Error('missing explore profile');
      await chat.handleCommand(
        cmd('subagents.settings.set', {
          settings: {
            ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
            enableSubagents: true,
            profiles: [
              ...DEFAULT_SUBAGENT_PROFILES,
              {
                ...explore,
                id: 'scout',
                name: 'Scout',
                // `antigravity` is not certified in this registry; `claude-code` throws on start.
                harnessId: 'agy',
                fallbackModels: [
                  { harnessId: 'claude-code', providerId: 'anthropic', modelId: 'sonnet' },
                  {
                    harnessId: 'codex',
                    providerId: 'openai',
                    modelId: 'gpt-5',
                    reasoningEffort: 'high',
                  },
                ],
              },
            ],
          },
        }),
      );
      const parent = await launchParent('full');
      await parent.finishParent();
      const before = launches.length;
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'scout', task: 'Look' }),
        ),
        'subagent.dispatch.result',
      );
      const run = await settledRun(updates, res.runId);
      expect(run?.status).toBe('completed');
      expect(run?.returnEnvelope).toContain('ran on codex');
      expect(launches.slice(before).map((l) => l.harnessId)).toEqual(['claude-code', 'codex']);
      expect(stoppedChildren).toEqual(['claude-code']);
    });

    test('a disabled vendor subscription skips its harness among subagent candidates', async () => {
      const { chat, worker, threadId, updates, launches, launchParent } = await setup({
        childScript: async function* ({ harnessId }) {
          yield { kind: 'text', text: `ran on ${harnessId}`, tokenIndex: 0 };
        },
      });
      const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
      if (!explore) throw new Error('missing explore profile');
      await chat.handleCommand(
        cmd('subagents.settings.set', {
          settings: {
            ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
            enableSubagents: true,
            profiles: [
              ...DEFAULT_SUBAGENT_PROFILES,
              {
                ...explore,
                id: 'scout',
                name: 'Scout',
                harnessId: 'claude-code',
                modelId: 'sonnet',
                fallbackModels: [{ harnessId: 'codex', providerId: 'openai', modelId: 'gpt-5' }],
              },
            ],
          },
        }),
      );
      const parent = await launchParent('full');
      await parent.finishParent();
      await worker.providerOp('setProviderEnabled', {
        providerId: 'claude-subscription',
        enabled: false,
      });
      const before = launches.length;
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'scout', task: 'Look' }),
        ),
        'subagent.dispatch.result',
      );
      const run = await settledRun(updates, res.runId);
      expect(run?.status).toBe('completed');
      expect(launches.slice(before).map((l) => l.harnessId)).toEqual(['codex']);
    });

    test('fallback models: fails when all candidates fail and does not fall back after producing output', async () => {
      let mode: 'all-fail' | 'mid-stream-fail' = 'all-fail';
      const { chat, threadId, updates, launches, launchParent } = await setup({
        childScript: async function* ({ harnessId }) {
          if (mode === 'mid-stream-fail' && harnessId === 'claude-code') {
            yield { kind: 'text', text: 'partial output', tokenIndex: 0 };
            throw new Error('stream broke mid-turn');
          }
          throw new Error(`${harnessId} failed`);
        },
      });
      const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
      if (!explore) throw new Error('missing explore profile');
      await chat.handleCommand(
        cmd('subagents.settings.set', {
          settings: {
            ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
            enableSubagents: true,
            profiles: [
              ...DEFAULT_SUBAGENT_PROFILES,
              {
                ...explore,
                id: 'scout-fail',
                name: 'Scout Fail',
                harnessId: 'claude-code',
                fallbackModels: [{ harnessId: 'codex', providerId: 'openai', modelId: 'gpt-5' }],
              },
            ],
          },
        }),
      );
      const parent = await launchParent('full');
      await parent.finishParent();

      // 1) All candidates fail before emitting output -> tries both, surfaces last error.
      const beforeAll = launches.length;
      const resAll = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'scout-fail', task: 'Fail all' }),
        ),
        'subagent.dispatch.result',
      );
      const runAll = await settledRun(updates, resAll.runId);
      expect(runAll?.status).toBe('failed');
      expect(runAll?.returnEnvelope).toContain('codex failed');
      expect(launches.slice(beforeAll).map((l) => l.harnessId)).toEqual(['claude-code', 'codex']);

      // 2) Primary emits real output then throws -> must NOT retry on fallback.
      mode = 'mid-stream-fail';
      const beforeMid = launches.length;
      const resMid = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'scout-fail', task: 'Mid fail' }),
        ),
        'subagent.dispatch.result',
      );
      const runMid = await settledRun(updates, resMid.runId);
      expect(runMid?.status).toBe('failed');
      expect(runMid?.returnEnvelope).toContain('stream broke mid-turn');
      expect(launches.slice(beforeMid).map((l) => l.harnessId)).toEqual(['claude-code']);
    });

    test('fallback models: a role switched off while the primary was starting never launches a fallback', async () => {
      let switchOff: (() => Promise<unknown>) | undefined;
      const { chat, threadId, updates, launches, launchParent } = await setup({
        childScript: async function* ({ harnessId }) {
          if (harnessId === 'claude-code') {
            // Saving Off does not abort the run: the primary still fails afterwards.
            await switchOff?.();
            throw new Error('claude-code failed to start');
          }
          yield { kind: 'text', text: `ran on ${harnessId}`, tokenIndex: 0 };
        },
      });
      const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
      if (!explore) throw new Error('missing explore profile');
      const scout = {
        ...explore,
        id: 'scout-off',
        name: 'Scout Off',
        harnessId: 'claude-code',
        fallbackModels: [{ harnessId: 'codex', providerId: 'openai', modelId: 'gpt-5' }],
      };
      const saveScout = (enabled: boolean) =>
        chat.handleCommand(
          cmd('subagents.settings.set', {
            settings: {
              ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
              profiles: [...DEFAULT_SUBAGENT_PROFILES, { ...scout, enabled }],
            },
          }),
        );
      await saveScout(true);
      switchOff = () => saveScout(false);
      const parent = await launchParent('full');
      await parent.finishParent();

      const before = launches.length;
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'scout-off', task: 'Look' }),
        ),
        'subagent.dispatch.result',
      );
      const run = await settledRun(updates, res.runId);
      expect(run?.status).toBe('failed');
      expect(run?.returnEnvelope).toContain('disabled before a fallback launched');
      expect(launches.slice(before).map((l) => l.harnessId)).toEqual(['claude-code']);
    });

    test('subagentModelCandidates deduplicates inherit candidates regardless of modelId', () => {
      const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
      if (!explore) throw new Error('missing explore profile');
      const candidates = subagentModelCandidates({
        ...explore,
        harnessId: 'inherit',
        modelId: 'model-a',
        fallbackModels: [
          { harnessId: 'inherit', providerId: 'anthropic', modelId: 'model-b' },
          { harnessId: 'direct-api', providerId: 'openai', modelId: 'model-c' },
          { harnessId: 'codex', providerId: 'openai', modelId: 'gpt-5' },
        ],
      });
      expect(candidates.map((c) => `${c.harnessId}:${c.modelId}`)).toEqual([
        'inherit:model-a',
        'codex:gpt-5',
      ]);
    });

    test('onFileMutated sees ACP edit paths (basename labels) and a failing check fails the run', async () => {
      const calls: HookCommandInput[] = [];
      const { chat, threadId, updates, launchParent } = await setup({
        hookExecutor: async (input) => {
          calls.push(input);
          return { exitCode: 1, timedOut: false, output: 'typecheck failed' };
        },
        childScript: async function* () {
          yield {
            kind: 'tool_call',
            sessionId: 'child-sess',
            toolCallId: 'tc-edit',
            ordinal: 0,
            title: 'Edit a.ts',
            toolKind: 'edit',
            status: 'completed',
            paths: ['a.ts'],
          };
          yield { kind: 'text', text: 'Edited.', tokenIndex: 0 };
        },
      });
      const implement = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
      if (!implement) throw new Error('missing implement profile');
      await chat.handleCommand(
        cmd('subagents.settings.set', {
          settings: {
            ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
            enableSubagents: true,
            profiles: DEFAULT_SUBAGENT_PROFILES.map((p) =>
              p.id === 'implement'
                ? {
                    ...p,
                    hooks: [
                      {
                        event: 'onFileMutated' as const,
                        matcher: 'src/**/*.ts',
                        action: 'command' as const,
                        command: 'bun run typecheck',
                        timeoutMs: 1000,
                      },
                    ],
                  }
                : p,
            ),
          },
        }),
      );
      const parent = await launchParent('full');
      await parent.finishParent();
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.dispatch', { threadId, profileId: 'implement', task: 'Fix a.ts' }),
        ),
        'subagent.dispatch.result',
      );
      const run = await settledRun(updates, res.runId);
      expect(calls.map((c) => [c.command, c.env.USAGII_HOOK_FILES])).toEqual([
        ['bun run typecheck', 'a.ts'],
      ]);
      expect(run?.status).toBe('failed');
      expect(run?.returnEnvelope).toContain('Hook check failed');
    });
  });

  test('enforces R8 permissions: read_only refuses write, ask gates via approval.respond, full runs directly with worktree cleanup', async () => {
    const { chat, threadId, preparedWorktrees, cleanedWorktrees, startParentTurn } = await setup();

    // 1. read_only refuses implement write role immediately.
    const ro = await startParentTurn('read_only');
    const roRes = payloadOf(
      await chat.handleCommand(
        cmd('subagent.spawn', {
          token: ro.token,
          profileId: 'implement',
          task: 'Edit file',
          claimFilePaths: ['src/a.ts'],
        }),
      ),
      'subagent.spawn.result',
    );
    expect(roRes.ok).toBe(false);
    expect(roRes.errorCode).toBe('read_only_refused');
    await ro.finishParent();

    // 2. ask pauses on approval.list; reject_once denies, allow_once executes in isolated worktree and cleans up.
    const ask = await startParentTurn('ask');
    const declinedPromise = chat.handleCommand(
      cmd('subagent.spawn', {
        token: ask.token,
        profileId: 'implement',
        task: 'Declined edit',
        claimFilePaths: ['src/b.ts'],
      }),
    );
    let pendingReqId = '';
    await waitUntil(() => {
      void chat.handleCommand(cmd('approval.list', { threadId })).then((m) => {
        const list = payloadOf(m, 'approval.list.result').pending;
        if (list[0]) pendingReqId = list[0].requestId;
      });
      return pendingReqId.length > 0;
    });
    await chat.handleCommand(
      cmd('approval.respond', { threadId, requestId: pendingReqId, decision: 'reject_once' }),
    );
    const declinedRes = payloadOf(await declinedPromise, 'subagent.spawn.result');
    expect(declinedRes.ok).toBe(false);
    expect(declinedRes.errorCode).toBe('approval_denied');

    const approvedPromise = chat.handleCommand(
      cmd('subagent.spawn', {
        token: ask.token,
        profileId: 'implement',
        task: 'Approved edit',
        claimFilePaths: ['src/b.ts'],
      }),
    );
    let approveReqId = '';
    await waitUntil(() => {
      void chat.handleCommand(cmd('approval.list', { threadId })).then((m) => {
        const list = payloadOf(m, 'approval.list.result').pending;
        if (list[0]) approveReqId = list[0].requestId;
      });
      return approveReqId.length > 0;
    });
    await chat.handleCommand(
      cmd('approval.respond', { threadId, requestId: approveReqId, decision: 'allow_once' }),
    );
    const approvedRes = payloadOf(await approvedPromise, 'subagent.spawn.result');
    expect(approvedRes.ok).toBe(true);
    expect(approvedRes.status).toBe('completed');
    expect(preparedWorktrees).toHaveLength(1);
    expect(cleanedWorktrees).toEqual(preparedWorktrees);
    await ask.finishParent();

    // 3. full executes write worker directly without opening an approval gate.
    const full = await startParentTurn('full');
    const fullRes = payloadOf(
      await chat.handleCommand(
        cmd('subagent.spawn', {
          token: full.token,
          profileId: 'implement',
          task: 'Full edit',
          claimFilePaths: ['src/c.ts'],
        }),
      ),
      'subagent.spawn.result',
    );
    expect(fullRes.ok).toBe(true);
    expect(fullRes.status).toBe('completed');
    expect(preparedWorktrees).toHaveLength(2);
    expect(cleanedWorktrees).toEqual(preparedWorktrees);
    await full.finishParent();
  });

  test('subagent.abort cancels an in-flight worker promptly', async () => {
    const childHold = new Deferred<void>();
    const { chat, threadId, updates, startParentTurn } = await setup({ childHold });

    const parent = await startParentTurn('full');
    const spawnPromise = chat.handleCommand(
      cmd('subagent.spawn', {
        token: parent.token,
        profileId: 'explore',
        task: 'Long running scan',
      }),
    );

    await waitUntil(() => updates.some((u) => u.payload.run.status === 'running'));
    const runId = updates.find((u) => u.payload.run.status === 'running')?.payload.run.runId ?? '';
    expect(runId.length).toBeGreaterThan(0);

    const abortRes = payloadOf(
      await chat.handleCommand(cmd('subagent.abort', { threadId, runId })),
      'subagent.abort.result',
    );
    expect(abortRes.aborted).toBe(true);

    const spawnRes = payloadOf(await spawnPromise, 'subagent.spawn.result');
    expect(spawnRes.status).toBe('cancelled');
    await parent.finishParent();
  });

  test('bridge gating: persisted enabled=false => no token, no MCP entry', async () => {
    const off = await setup({ subagentsEnabled: false });
    const offParent = await off.launchParent('full');
    expect(offParent.parentLaunch).toBeDefined();
    expect(offParent.bridgeEntry).toBeUndefined();
    expect(offParent.parentLaunch?.mcpServers ?? []).toHaveLength(0);
    const offSessions = (off.chat as unknown as { subagentBridgeSessions: Map<string, unknown> })
      .subagentBridgeSessions;
    expect(offSessions.size).toBe(0);
    await offParent.finishParent();
  });

  test('bridge gating: persisted enabled=true adds the spawn MCP entry with the live cap', async () => {
    const on = await setup({ subagentsEnabled: true });
    const onParent = await on.launchParent('full');
    expect(onParent.bridgeEntry?.env?.[SUBAGENT_BRIDGE_TOKEN_ENV]?.length).toBeGreaterThanOrEqual(
      32,
    );
    expect(onParent.bridgeEntry?.env?.[SUBAGENT_BRIDGE_MAX_PARALLEL_ENV]).toBe('4');
    await onParent.finishParent();

    // Toggling off takes effect on the next turn.
    await on.chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: {
          ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
          enableSubagents: false,
          maxConcurrency: 1,
        },
      }),
    );
    const next = await on.launchParent('full');
    expect(next.bridgeEntry).toBeUndefined();
    await next.finishParent();
  });

  test('bridge gating: USAGII_SUBAGENTS=1 env override adds the entry while disabled', async () => {
    const forced = await setup({ subagentsEnabled: false, envOverride: true });
    const forcedParent = await forced.launchParent('full');
    expect(
      forcedParent.bridgeEntry?.env?.[SUBAGENT_BRIDGE_TOKEN_ENV]?.length,
    ).toBeGreaterThanOrEqual(32);
    await forcedParent.finishParent();
  });

  test('bridge gating: never on WSL turns, even when enabled and overridden', async () => {
    const wsl = await setup({ subagentsEnabled: true, envOverride: true });
    payloadOf(
      await wsl.chat.handleCommand(
        cmd('thread.worktree.set', {
          threadId: wsl.threadId,
          rootPath: '\\\\wsl.localhost\\Ubuntu\\home\\me\\proj',
        }),
      ),
      'thread.worktree.result',
    );
    const wslParent = await wsl.launchParent('full');
    expect(wslParent.parentLaunch).toBeDefined();
    expect(wslParent.bridgeEntry).toBeUndefined();
    const wslSessions = (wsl.chat as unknown as { subagentBridgeSessions: Map<string, unknown> })
      .subagentBridgeSessions;
    expect(wslSessions.size).toBe(0);
    await wslParent.finishParent();
  });

  test('subagent.spawn is refused (subagents_disabled) when disabled after the bridge was minted', async () => {
    const { chat, startParentTurn, launches } = await setup({ subagentsEnabled: true });
    const parent = await startParentTurn('full');
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS, enableSubagents: false },
      }),
    );
    const launchesBefore = launches.length;
    const res = payloadOf(
      await chat.handleCommand(
        cmd('subagent.spawn', { token: parent.token, profileId: 'explore', task: 'Look' }),
      ),
      'subagent.spawn.result',
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe('refused');
    expect(res.errorCode).toBe('subagents_disabled');
    expect(launches.length).toBe(launchesBefore);
    await parent.finishParent();
  });

  test('bridge gating: pristine settings (never saved) are on by default', async () => {
    const pristine = await setup({ subagentsEnabled: 'pristine' });
    const parent = await pristine.launchParent('full');
    expect(parent.bridgeEntry).toBeDefined();
    await parent.finishParent();
  });

  test('bridge gating: every profile switched off => no spawn MCP entry', async () => {
    const { chat, launchParent } = await setup();
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: {
          ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
          enableSubagents: true,
          profiles: DEFAULT_SUBAGENT_PROFILES.map((p) => ({ ...p, enabled: false })),
        },
      }),
    );
    const parent = await launchParent('full');
    expect(parent.bridgeEntry).toBeUndefined();
    await parent.finishParent();
  });

  test('a failed settings read counts as disabled and is logged once without content', async () => {
    const { chat, launchParent } = await setup({ subagentsEnabled: true });
    const orchestrator = chat.getSubagentOrchestrator();
    const original = orchestrator.getSettings.bind(orchestrator);
    orchestrator.getSettings = async () => {
      throw new Error('SECRET_DB_CONTENT');
    };
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const first = await launchParent('full');
      expect(first.bridgeEntry).toBeUndefined();
      await first.finishParent();
      const second = await launchParent('full');
      expect(second.bridgeEntry).toBeUndefined();
      await second.finishParent();
      const logged = warn.mock.calls
        .map((c) => c.map(String).join(' '))
        .filter((line) => line.includes('subagent settings read failed'));
      expect(logged).toHaveLength(1);
      expect(logged.join('\n')).not.toContain('SECRET_DB_CONTENT');
    } finally {
      warn.mockRestore();
      orchestrator.getSettings = original;
    }
  });
  test('child launch carries the profile model / effort / read-only args via withTurnArgs', async () => {
    const { chat, launches, startParentTurn } = await setup();
    const parent = await startParentTurn('full');

    const impl = payloadOf(
      await chat.handleCommand(
        cmd('subagent.spawn', {
          token: parent.token,
          profileId: 'implement',
          task: 'Edit',
          claimFilePaths: ['src/a.ts'],
        }),
      ),
      'subagent.spawn.result',
    );
    expect(impl.ok).toBe(true);
    const implLaunch = launches.at(-1);
    expect(implLaunch?.harnessId).toBe('claude-code');
    // claude-agent-acp and codex-acp take the controls as ACP session config options, not CLI flags.
    expect(implLaunch?.args).toEqual([]);
    expect(implLaunch?.sessionConfig).toContainEqual({
      configId: 'model',
      value: 'claude-sonnet-4-5',
    });
    expect(implLaunch?.sessionConfig).not.toContainEqual({ configId: 'mode', value: 'plan' });

    const review = payloadOf(
      await chat.handleCommand(
        cmd('subagent.spawn', { token: parent.token, profileId: 'review', task: 'Review' }),
      ),
      'subagent.spawn.result',
    );
    expect(review.ok).toBe(true);
    expect(launches.at(-1)?.harnessId).toBe('codex');
    expect(launches.at(-1)?.sessionConfig).toEqual([
      { configId: 'model', value: 'gpt-5' },
      { configId: 'reasoning_effort', value: 'high' },
      { configId: 'mode', value: 'read-only' },
    ]);
    await parent.finishParent();
  });

  test("an 'inherit' profile (and a legacy unnormalised 'direct-api' one) runs on the parent harness without the profile model", async () => {
    const { chat, launches, startParentTurn } = await setup();
    const parent = await startParentTurn('full');
    const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
    if (!explore) throw new Error('missing explore default');
    expect(explore.harnessId).toBe('inherit');

    const spawnExplore = async () =>
      payloadOf(
        await chat.handleCommand(
          cmd('subagent.spawn', { token: parent.token, profileId: 'explore', task: 'Look' }),
        ),
        'subagent.spawn.result',
      );

    const inherited = await spawnExplore();
    expect(inherited.ok).toBe(true);
    expect(launches.at(-1)?.harnessId).toBe('opencode');
    expect(launches.at(-1)?.args.join(' ') ?? '').not.toContain(explore.modelId);

    // A profile that bypassed schema normalisation still resolves to the parent harness.
    const orchestrator = chat.getSubagentOrchestrator();
    const original = orchestrator.getStoredProfile.bind(orchestrator);
    orchestrator.getStoredProfile = async (profileId: string) =>
      profileId === 'explore' ? { ...explore, harnessId: 'direct-api' } : original(profileId);
    try {
      const legacy = await spawnExplore();
      expect(legacy.ok).toBe(true);
      expect(launches.at(-1)?.harnessId).toBe('opencode');
      expect(launches.at(-1)?.args.join(' ') ?? '').not.toContain(explore.modelId);
    } finally {
      orchestrator.getStoredProfile = original;
    }
    await parent.finishParent();
  });

  test('ask parent: a write child tool permission request becomes a parent approval and blocks until resolved', async () => {
    const childRequested = new Deferred<void>();
    const { chat, threadId, startParentTurn, waitForPending, pendingApprovals } = await setup({
      childScript: async function* ({ approvals }) {
        childRequested.resolve();
        const res = await approvals.requestApproval({
          threadId: 'child-thread-ignored',
          turnId: 'child-turn-ignored',
          sessionId: 'child-sess',
          toolCallId: 'tc-write-1',
          toolKey: 'edit:Write src/a.ts',
          title: 'Write src/a.ts',
          toolKind: 'edit',
        });
        yield { kind: 'text', text: `child decision:${res.decision}`, tokenIndex: 0 };
      },
    });
    const parent = await startParentTurn('ask');
    let settled = false;
    const spawnPromise = chat
      .handleCommand(
        cmd('subagent.spawn', {
          token: parent.token,
          profileId: 'implement',
          task: 'Edit with approval',
          claimFilePaths: ['src/a.ts'],
        }),
      )
      .finally(() => {
        settled = true;
      });

    const spawnGate = await waitForPending((p) => p.toolCallId.startsWith('subspawn-'));
    await chat.handleCommand(
      cmd('approval.respond', { threadId, requestId: spawnGate.requestId, decision: 'allow_once' }),
    );
    await childRequested.promise;
    const childGate = await waitForPending((p) => p.toolCallId.startsWith('subagent:'));
    expect(childGate.toolCallId).toMatch(/^subagent:sub-[^:]+:tc-write-1$/);
    expect(childGate.turnId).toBe(spawnGate.turnId);
    expect(childGate.requestId.startsWith('apr-sub-')).toBe(true);
    await Bun.sleep(50);
    expect(settled).toBe(false);

    await chat.handleCommand(
      cmd('approval.respond', { threadId, requestId: childGate.requestId, decision: 'allow_once' }),
    );
    const res = payloadOf(await spawnPromise, 'subagent.spawn.result');
    expect(res.ok).toBe(true);
    expect(res.summary).toContain('child decision:allow_once');
    expect(await pendingApprovals()).toHaveLength(0);
    await parent.finishParent();
  });

  test('profiles: defaults only until settings are saved, then unknown/removed profiles are refused', async () => {
    // Pristine settings (isDefault: true) with the dev override, so built-in defaults apply.
    const { chat, startParentTurn } = await setup({
      subagentsEnabled: 'pristine',
      envOverride: true,
    });
    const parent = await startParentTurn('full');
    const spawn = async (profileId: string) =>
      payloadOf(
        await chat.handleCommand(
          cmd('subagent.spawn', { token: parent.token, profileId, task: 'Look around' }),
        ),
        'subagent.spawn.result',
      );

    expect((await spawn('verify')).ok).toBe(true);
    const unknown = await spawn('no-such-profile');
    expect(unknown.ok).toBe(false);
    expect(unknown.errorCode).toBe('unknown_profile');

    const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
    if (!explore) throw new Error('missing explore default');
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: { enableSubagents: false, maxConcurrency: 2, profiles: [explore] },
      }),
    );
    const removed = await spawn('verify');
    expect(removed.ok).toBe(false);
    expect(removed.status).toBe('refused');
    expect(removed.errorCode).toBe('unknown_profile');
    expect((await spawn('explore')).ok).toBe(true);
    await parent.finishParent();
  });

  test('a profile switched off in Settings is refused with profile_disabled and lists enabled roles', async () => {
    const { chat, startParentTurn } = await setup();
    const parent = await startParentTurn('full');
    const spawn = async (profileId: string) =>
      payloadOf(
        await chat.handleCommand(
          cmd('subagent.spawn', { token: parent.token, profileId, task: 'Look around' }),
        ),
        'subagent.spawn.result',
      );
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: {
          enableSubagents: true,
          maxConcurrency: 2,
          profiles: DEFAULT_SUBAGENT_PROFILES.map((p) =>
            p.id === 'verify' ? { ...p, enabled: false } : p,
          ),
        },
      }),
    );
    const disabled = await spawn('verify');
    expect(disabled.ok).toBe(false);
    expect(disabled.status).toBe('refused');
    expect(disabled.errorCode).toBe('profile_disabled');
    expect(disabled.summary).toContain('explore');
    expect(disabled.summary).not.toMatch(/Enabled profiles:[^.]*verify/);
    expect((await spawn('explore')).ok).toBe(true);
    await parent.finishParent();
  });

  test('a bridge minted before every profile was switched off still gets profile_disabled, not subagents_disabled', async () => {
    const { chat, startParentTurn, launches } = await setup();
    const parent = await startParentTurn('full');
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: {
          ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
          enableSubagents: true,
          profiles: DEFAULT_SUBAGENT_PROFILES.map((p) => ({ ...p, enabled: false })),
        },
      }),
    );
    const launchesBefore = launches.length;
    const res = payloadOf(
      await chat.handleCommand(
        cmd('subagent.spawn', { token: parent.token, profileId: 'explore', task: 'Look' }),
      ),
      'subagent.spawn.result',
    );
    expect(res.ok).toBe(false);
    expect(res.status).toBe('refused');
    expect(res.errorCode).toBe('profile_disabled');
    expect(res.summary).toContain('No subagent profiles are enabled.');
    expect(launches.length).toBe(launchesBefore);
    await parent.finishParent();
  });

  test.each([
    ['switched off', 'profile_disabled'],
    ['removed', 'unknown_profile'],
  ] as const)(
    'a write role %s while approval is pending never starts after approval',
    async (change, errorCode) => {
      const { chat, threadId, preparedWorktrees, startParentTurn, launches, waitForPending } =
        await setup();
      const ask = await startParentTurn('ask');
      const launchesBefore = launches.length;
      const spawnPromise = chat.handleCommand(
        cmd('subagent.spawn', {
          token: ask.token,
          profileId: 'implement',
          task: 'Edit an approved file',
          claimFilePaths: ['src/d.ts'],
        }),
      );
      try {
        const { requestId } = await waitForPending((p) => p.toolCallId.startsWith('subspawn-'));
        const profiles =
          change === 'removed'
            ? DEFAULT_SUBAGENT_PROFILES.filter((p) => p.id !== 'implement')
            : DEFAULT_SUBAGENT_PROFILES.map((p) =>
                p.id === 'implement' ? { ...p, enabled: false } : p,
              );
        await chat.handleCommand(
          cmd('subagents.settings.set', {
            settings: { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS, profiles },
          }),
        );
        await chat.handleCommand(
          cmd('approval.respond', { threadId, requestId, decision: 'allow_once' }),
        );
        const res = payloadOf(await spawnPromise, 'subagent.spawn.result');
        expect(res).toMatchObject({ ok: false, status: 'refused', errorCode });
        expect(preparedWorktrees).toHaveLength(0);
        expect(launches).toHaveLength(launchesBefore);
      } finally {
        await ask.finishParent();
        await spawnPromise;
      }
    },
  );

  test('subagents switched off entirely while a write approval is pending never start after approval', async () => {
    const { chat, threadId, preparedWorktrees, startParentTurn, launches } = await setup();
    const ask = await startParentTurn('ask');
    const launchesBefore = launches.length;
    const spawnPromise = chat.handleCommand(
      cmd('subagent.spawn', {
        token: ask.token,
        profileId: 'implement',
        task: 'Edit after master off',
        claimFilePaths: ['src/e.ts'],
      }),
    );
    let requestId = '';
    await waitUntil(() => {
      void chat.handleCommand(cmd('approval.list', { threadId })).then((m) => {
        const list = payloadOf(m, 'approval.list.result').pending;
        if (list[0]) requestId = list[0].requestId;
      });
      return requestId.length > 0;
    });
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS, enableSubagents: false },
      }),
    );
    await chat.handleCommand(
      cmd('approval.respond', { threadId, requestId, decision: 'allow_once' }),
    );
    const res = payloadOf(await spawnPromise, 'subagent.spawn.result');
    expect(res.ok).toBe(false);
    expect(res.status).toBe('refused');
    expect(res.errorCode).toBe('subagents_disabled');
    expect(preparedWorktrees).toHaveLength(0);
    expect(launches.length).toBe(launchesBefore);
    await ask.finishParent();
  });

  test('a parent turn that ends during the launch settings reads never reserves claims or a worktree', async () => {
    const {
      chat,
      orchestrator,
      threadId,
      preparedWorktrees,
      startParentTurn,
      launches,
      waitForPending,
    } = await setup();
    const ask = await startParentTurn('ask');
    const launchesBefore = launches.length;
    const spawnPromise = chat.handleCommand(
      cmd('subagent.spawn', {
        token: ask.token,
        profileId: 'implement',
        task: 'Edit after the parent ended',
        claimFilePaths: ['src/g.ts'],
      }),
    );
    const { requestId } = await waitForPending((p) => p.toolCallId.startsWith('subspawn-'));
    // Hold the first settings read after approval (the launch recheck) until the parent has ended.
    const readHold = new Deferred<void>();
    const readStarted = new Deferred<void>();
    const getSettings = orchestrator.getSettings.bind(orchestrator);
    let held = false;
    orchestrator.getSettings = async () => {
      if (!held) {
        held = true;
        readStarted.resolve();
        await readHold.promise;
      }
      return await getSettings();
    };
    try {
      await chat.handleCommand(
        cmd('approval.respond', { threadId, requestId, decision: 'allow_once' }),
      );
      await readStarted.promise;
      await ask.finishParent();
      readHold.resolve();
      const res = payloadOf(await spawnPromise, 'subagent.spawn.result');
      expect(res).toMatchObject({ ok: false, status: 'cancelled', errorCode: 'parent_turn_ended' });
      expect(preparedWorktrees).toHaveLength(0);
      expect(launches).toHaveLength(launchesBefore);
    } finally {
      orchestrator.getSettings = getSettings;
      readHold.resolve();
      await spawnPromise;
    }
  });

  test('a role switched off during worktree setup never launches its child and its worktree is cleaned up', async () => {
    const worktreeHold = new Deferred<void>();
    const { chat, preparedWorktrees, cleanedWorktrees, startParentTurn, launches } = await setup({
      worktreeHold,
    });
    const full = await startParentTurn('full');
    const launchesBefore = launches.length;
    const spawnPromise = chat.handleCommand(
      cmd('subagent.spawn', {
        token: full.token,
        profileId: 'implement',
        task: 'Edit after setup-time disable',
        claimFilePaths: ['src/f.ts'],
      }),
    );
    // The launch recheck has passed and executeRun is inside worktree setup.
    await waitUntil(() => preparedWorktrees.length === 1);
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: {
          ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
          enableSubagents: true,
          profiles: DEFAULT_SUBAGENT_PROFILES.map((p) =>
            p.id === 'implement' ? { ...p, enabled: false } : p,
          ),
        },
      }),
    );
    worktreeHold.resolve();
    const res = payloadOf(await spawnPromise, 'subagent.spawn.result');
    expect(res.ok).toBe(false);
    expect(launches.length).toBe(launchesBefore);
    expect(cleanedWorktrees).toEqual(preparedWorktrees);
    await full.finishParent();
  });

  describe('write worker worktree merge-back (real git)', () => {
    function git(cwd: string, ...args: string[]): string {
      const res = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
      if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
      return res.stdout.toString();
    }

    function makeRepo(): string {
      const repo = realpathSync(mkdtempSync(join(tmpdir(), 'usagii-sub-e2e-repo-')));
      dirs.push(repo);
      git(repo, 'init', '-q');
      git(repo, 'config', 'user.email', 'test@example.invalid');
      git(repo, 'config', 'user.name', 'test');
      git(repo, 'config', 'core.autocrlf', 'false');
      writeFileSync(join(repo, 'a.txt'), 'a\nb\nc\n');
      writeFileSync(join(repo, 'other.txt'), 'other\n');
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'init');
      return repo;
    }

    test('claimed edits land in the parent on top of its uncommitted edits; worktree + branch removed', async () => {
      const repo = makeRepo();
      writeFileSync(join(repo, 'a.txt'), 'a\nPARENT\nc\n');
      let workerRoot = '';
      const { chat, startParentTurn } = await setup({
        realRepo: repo,
        childScript: async function* ({ worktreeRoot }) {
          workerRoot = worktreeRoot;
          const seen = readFileSync(join(worktreeRoot, 'a.txt'), 'utf8');
          writeFileSync(join(worktreeRoot, 'a.txt'), `${seen}WORKER\n`);
          yield { kind: 'text', text: 'Edited a.txt', tokenIndex: 0 };
        },
      });
      const parent = await startParentTurn('full');
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.spawn', {
            token: parent.token,
            profileId: 'implement',
            task: 'Append WORKER',
            claimFilePaths: ['a.txt'],
          }),
        ),
        'subagent.spawn.result',
      );
      expect(res.ok).toBe(true);
      expect(workerRoot.replace(/\\/g, '/')).toContain('/.git/usagii-worktrees/');
      expect(res.summary).toContain('Applied 1 file(s)');
      expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nPARENT\nc\nWORKER\n');
      await waitUntil(() => !existsSync(workerRoot), 10_000);
      await waitUntil(() => git(repo, 'branch', '--list', 'usagii-sub-*').trim() === '', 10_000);
      await parent.finishParent();
    });

    test('edits outside claims apply nothing; branch and worktree are kept and named in the summary', async () => {
      const repo = makeRepo();
      let workerRoot = '';
      const { chat, startParentTurn } = await setup({
        realRepo: repo,
        childScript: async function* ({ worktreeRoot }) {
          workerRoot = worktreeRoot;
          writeFileSync(join(worktreeRoot, 'a.txt'), 'claimed change\n');
          writeFileSync(join(worktreeRoot, 'other.txt'), 'unclaimed change\n');
          yield { kind: 'text', text: 'Edited two files', tokenIndex: 0 };
        },
      });
      const parent = await startParentTurn('full');
      const res = payloadOf(
        await chat.handleCommand(
          cmd('subagent.spawn', {
            token: parent.token,
            profileId: 'implement',
            task: 'Edit',
            claimFilePaths: ['a.txt'],
          }),
        ),
        'subagent.spawn.result',
      );
      expect(res.ok).toBe(true);
      expect(res.summary).toContain('NOT applied');
      expect(res.summary).toContain('other.txt');
      const branch = git(repo, 'branch', '--list', 'usagii-sub-*')
        .trim()
        .replace(/^[*+ ]+/, '');
      expect(branch.startsWith('usagii-sub-')).toBe(true);
      expect(res.summary).toContain(branch);
      expect(res.summary).toContain(workerRoot);
      expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nb\nc\n');
      expect(readFileSync(join(repo, 'other.txt'), 'utf8')).toBe('other\n');
      await Bun.sleep(300);
      expect(existsSync(workerRoot)).toBe(true);
      await parent.finishParent();
    });
  });
});
