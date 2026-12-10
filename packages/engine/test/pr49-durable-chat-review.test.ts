/**
 * PR #49 CodeRabbit review fixes in `DurableChatService`:
 * - F5: a symbol rewind is refused while an unfinished durable (full) rewind overlaps it;
 * - F8: mixed-rewind planning refuses when Git coverage of a path cannot be determined;
 * - F11: a write subagent's applied merge-back marks the parent turn mutated (Auto-Verify runs);
 * - F16: `abortAll()` fences new launches and settles a suppressed self-heal as needs_review;
 * - G3: a cancelled delayed self-heal never clears a newer turn's queued work.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { CheckpointRecord } from '../src/db/checkpoint-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import type { CheckpointManager } from '../src/git/checkpoint-manager';
import type { TurnQueue } from '../src/orchestrator/turn-queue';
import { DurableChatService, subagentProfileRunsHookCommands } from '../src/turns/durable-chat';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const OTHER_THREAD = '33333333-3333-4333-8333-333333333333';
const T1 = '22222222-2222-4222-8222-222222222221';

interface Priv {
  abortingAllCount: number;
  activeTurns: Map<string, { turnId: string; didMutateFiles: boolean }>;
  turnQueue: TurnQueue;
  admitTurnLaunch(threadId: string, root: string | undefined): () => void;
  markParentMutatedByMerge(
    threadId: string,
    parentTurnId: string | undefined,
    merged: { status: string; changedFiles: readonly string[] },
  ): void;
  suppressSelfHeal(
    threadId: string,
    origin: { turnId: string; presetId: string },
    attempt: number,
  ): Promise<void>;
  planLegacyFallback(input: Record<string, unknown>): Promise<unknown>;
  scheduleSelfHealAfterTeardown(
    threadId: string,
    origin: { turnId: string; presetId: string },
    attempt: number,
    teardown: Promise<void>,
    dispatch: () => void,
  ): void;
  dispatchNextQueuedTurn(threadId: string): void;
  dispatchSelfHealTurn(
    threadId: string,
    origin: { turnId: string; presetId: string; worktreeRootKey: string | null },
    context: { attempt: number; sendPayload: Record<string, unknown> },
    prompt: string,
  ): void;
}

function makeChat(
  root: string,
  opts: {
    checkpointManager?: CheckpointManager;
    binding?: () => Promise<unknown>;
    appended?: Array<{ idempotencyKey: string; payload: Record<string, unknown> }>;
    turnOps?: Array<[string, Record<string, unknown>]>;
  } = {},
) {
  const worker = {
    acpOp: async (method: string, input: unknown) => {
      if (method === 'getThreadWorktree') return (await opts.binding?.()) ?? null;
      if (method === 'appendAcpEvent') {
        opts.appended?.push(input as { idempotencyKey: string; payload: Record<string, unknown> });
        return { seq: '1', deduplicated: false };
      }
      return null;
    },
    threadOp: async () => null,
    contextOp: async () => null,
    providerOp: async () => [],
    turn: async (method: string, input: unknown) => {
      opts.turnOps?.push([method, input as Record<string, unknown>]);
      return null;
    },
  } as unknown as SqliteWorkerClient;
  const chat = new DurableChatService({
    worker,
    blobStore: new DiskBlobStore(join(root, '.blobs')),
    principalId: 'p',
    profileId: 'prof',
    defaultWorktreeRoot: root,
    ...(opts.checkpointManager ? { checkpointManager: opts.checkpointManager } : {}),
  });
  return { chat, priv: chat as unknown as Priv };
}

describe('F5: symbol rewind vs an unfinished full rewind', () => {
  function symbolSetup(open: () => Array<{ threadId: string; worktreeRoot: string }>) {
    const root = tempDir('usagii-f5-');
    writeFileSync(join(root, 'mod.ts'), 'function f() {}\n');
    const calls: unknown[] = [];
    const record = { checkpointId: 'cp', worktreeRoot: root, kind: 'blobs' } as CheckpointRecord;
    const manager = {
      getCheckpoint: async () => record,
      listOpenRewindAttempts: async () => open(),
      rewindSymbol: async (...args: unknown[]) => {
        calls.push(args);
        return { reverted: true };
      },
    } as unknown as CheckpointManager;
    const { chat } = makeChat(root, {
      checkpointManager: manager,
      binding: async () => ({ threadId: THREAD, rootPath: root, distro: null }),
    });
    return { chat, calls, root };
  }
  const input = { threadId: THREAD, turnId: T1, filePath: 'mod.ts', symbolName: 'f' };

  test('an overlapping durable rewind attempt (another thread) refuses before restoring', async () => {
    let rootRef = '';
    const { chat, calls, root } = symbolSetup(() => [
      { threadId: OTHER_THREAD, worktreeRoot: rootRef },
    ]);
    rootRef = root;
    await expect(chat.rewindThreadSymbol(input)).rejects.toMatchObject({ code: 'thread_busy' });
    expect(calls).toEqual([]);
  });

  test("the thread's own unfinished full rewind also refuses; none at all restores", async () => {
    let attempts: Array<{ threadId: string; worktreeRoot: string }> = [];
    const { chat, calls } = symbolSetup(() => attempts);
    attempts = [{ threadId: THREAD, worktreeRoot: join(tmpdir(), 'elsewhere') }];
    await expect(chat.rewindThreadSymbol(input)).rejects.toMatchObject({ code: 'thread_busy' });
    expect(calls).toEqual([]);
    attempts = [];
    expect(await chat.rewindThreadSymbol(input)).toMatchObject({ reverted: true });
    expect(calls).toHaveLength(1);
  });
});

describe('F8: mixed rewind planning with an undeterminable Git coverage probe', () => {
  test('a failed strict coversPath probe rejects the plan (refused before any write)', async () => {
    const root = tempDir('usagii-f8-');
    const coversCalls: unknown[] = [];
    const manager = {
      getRewindProgress: async () => null,
      listCheckpointBlobs: async () => [],
      coversPath: async (...args: unknown[]) => {
        coversCalls.push(args[2]);
        throw new Error('checkpoint coverage probe failed');
      },
    } as unknown as CheckpointManager;
    const { priv } = makeChat(root, { checkpointManager: manager });
    const shadowStart = {
      checkpointId: 'cp-git',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      kind: 'git',
      blobCount: 0,
      rewoundAt: null,
      createdAt: 2,
    } as unknown as CheckpointRecord;
    const manifest = {
      threadId: THREAD,
      turnId: 'legacy-later',
      createdAt: 5,
      files: { 'a.txt': { relativePath: 'a.txt' } },
    };
    await expect(
      priv.planLegacyFallback({
        threadId: THREAD,
        turnId: T1,
        shadowStart,
        allShadow: [shadowStart],
        legacyRoot: root,
        legacyManifests: [manifest],
        targetLegacy: null,
      }),
    ).rejects.toThrow('probe failed');
    expect(coversCalls).toEqual([{ strict: true }]);
  });
});

describe('F9: hook commands of read-only subagents', () => {
  test('only command / auto-fix rules count as runnable hook commands', () => {
    expect(subagentProfileRunsHookCommands({})).toBe(false);
    expect(subagentProfileRunsHookCommands({ hooks: [{ action: 'block' }] })).toBe(false);
    expect(
      subagentProfileRunsHookCommands({ hooks: [{ action: 'auto-fix', command: 'bun x fmt' }] }),
    ).toBe(true);
    expect(subagentProfileRunsHookCommands({ hooks: [{ action: 'command', command: 'ls' }] })).toBe(
      true,
    );
  });
});

describe('F11: applied subagent merge-back marks the parent turn mutated', () => {
  test('applied files mark the same active parent turn; no-op, kept or other turns do not', () => {
    const root = tempDir('usagii-f11-');
    mkdirSync(join(root, 'x'));
    const { priv } = makeChat(root);
    const parent = { turnId: T1, didMutateFiles: false };
    priv.activeTurns.set(THREAD, parent as never);
    priv.markParentMutatedByMerge(THREAD, T1, { status: 'applied', changedFiles: [] });
    priv.markParentMutatedByMerge(THREAD, T1, { status: 'kept', changedFiles: ['a.ts'] });
    priv.markParentMutatedByMerge(THREAD, 'another-turn', {
      status: 'applied',
      changedFiles: ['a.ts'],
    });
    priv.markParentMutatedByMerge(THREAD, undefined, { status: 'applied', changedFiles: ['a.ts'] });
    expect(parent.didMutateFiles).toBe(false);
    priv.markParentMutatedByMerge(THREAD, T1, { status: 'applied', changedFiles: ['a.ts'] });
    expect(parent.didMutateFiles).toBe(true);
    priv.activeTurns.delete(THREAD);
  });
});

describe('F16: abortAll() fences launches and settles a suppressed self-heal', () => {
  test('launch admission is refused while abortAll() is in progress', () => {
    const root = tempDir('usagii-f16-admit-');
    const { priv } = makeChat(root);
    priv.abortingAllCount = 1;
    expect(() => priv.admitTurnLaunch(THREAD, root)).toThrow();
    priv.abortingAllCount = 0;
    const release = priv.admitTurnLaunch(THREAD, root);
    release();
  });

  test('a suppressed self-heal records willRetry: false, settles needs_review and clears the queue', async () => {
    const root = tempDir('usagii-f16-suppress-');
    const appended: Array<{ idempotencyKey: string; payload: Record<string, unknown> }> = [];
    const turnOps: Array<[string, Record<string, unknown>]> = [];
    const { priv } = makeChat(root, { appended, turnOps });
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
    } as never);
    expect(priv.turnQueue.list(THREAD).queue).toHaveLength(1);
    await priv.suppressSelfHeal(THREAD, { turnId: T1, presetId: 'builder' }, 1);
    expect(appended).toHaveLength(1);
    expect(appended[0]?.idempotencyKey).toBe(`av:${T1}:1:failed:heal-launch-failed`);
    expect(appended[0]?.payload).toMatchObject({ status: 'failed', willRetry: false });
    expect(turnOps).toHaveLength(1);
    expect(turnOps[0]?.[0]).toBe('finishTurn');
    expect(turnOps[0]?.[1]).toMatchObject({ turnId: T1, needsReview: true });
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test("a cancelled delayed self-heal clears only its own turn's queue, not a newer turn's", async () => {
    const root = tempDir('usagii-g3-');
    const appended: Array<{ idempotencyKey: string; payload: Record<string, unknown> }> = [];
    const turnOps: Array<[string, Record<string, unknown>]> = [];
    const { chat, priv } = makeChat(root, { appended, turnOps });
    const queued = (id: string) =>
      ({ id, threadId: THREAD, prompt: id, mode: 'queue', createdAt: 1 }) as never;
    let exitVerifier!: () => void;
    const teardown = new Promise<void>((r) => {
      exitVerifier = r;
    });
    let dispatched = 0;
    // T1 waits for its verifier to exit before its self-heal; a follow-up is queued behind it.
    priv.scheduleSelfHealAfterTeardown(
      THREAD,
      { turnId: T1, presetId: 'builder' },
      1,
      teardown,
      () => {
        dispatched += 1;
      },
    );
    priv.turnQueue.enqueue(queued('t1-follow-up'));
    await chat.abortAll();
    // Cancellation suppresses T1's retry at once: its queue is cleared before newer work exists.
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);

    // A newer turn T2 queues a prompt; then T1's verifier finally exits.
    priv.turnQueue.enqueue(queued('t2-follow-up'));
    exitVerifier();
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatched).toBe(0);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => (q as { id: string }).id)).toEqual([
      't2-follow-up',
    ]);
    // The review receipt and needs_review settle stay scoped to T1, recorded once.
    expect(appended.map((a) => a.idempotencyKey)).toEqual([`av:${T1}:1:failed:heal-launch-failed`]);
    expect(turnOps.filter(([m]) => m === 'finishTurn').map(([, i]) => i.turnId)).toEqual([T1]);
  });

  test('a queued follow-up is not dispatched (e.g. by thread.open) while a self-heal is pending', async () => {
    const root = tempDir('usagii-r2-heal-queue-');
    const { priv } = makeChat(root);
    let exitVerifier!: () => void;
    const teardown = new Promise<void>((resolve) => {
      exitVerifier = resolve;
    });
    let dispatched = 0;
    priv.scheduleSelfHealAfterTeardown(
      THREAD,
      { turnId: T1, presetId: 'builder' },
      1,
      teardown,
      () => {
        dispatched += 1;
      },
    );
    priv.turnQueue.enqueue({
      id: 'q-follow-up',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
    } as never);
    priv.dispatchNextQueuedTurn(THREAD);
    expect(priv.turnQueue.list(THREAD).queue).toHaveLength(1);
    exitVerifier();
    await new Promise((r) => setTimeout(r, 10));
    // The self-heal went first; the follow-up is still queued for when the healed turn ends.
    expect(dispatched).toBe(1);
    expect(priv.turnQueue.list(THREAD).queue).toHaveLength(1);
  });

  test('a queued follow-up cannot take the thread while the dispatched self-heal awaits its hooks', async () => {
    const root = tempDir('usagii-pr53-heal-hold-');
    const { chat, priv } = makeChat(root);
    let releaseHooks!: () => void;
    const hooksGate = new Promise<void>((resolve) => {
      releaseHooks = resolve;
    });
    const hookCalls: string[] = [];
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookCalls.push(prompt);
        await hooksGate;
        // Fail the send after the hooks, like a launch refused for good.
        throw new Error('launch refused');
      };
    priv.turnQueue.enqueue({
      id: 'q-follow-up',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
      metadata: {
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'next' },
      },
    } as never);
    priv.dispatchSelfHealTurn(
      THREAD,
      { turnId: T1, presetId: 'builder', worktreeRootKey: null },
      {
        attempt: 1,
        sendPayload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'orig' },
      },
      'heal',
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(hookCalls).toEqual(['heal']);
    // E.g. a `thread.open` timer fires while the self-heal send is still in its hooks.
    priv.dispatchNextQueuedTurn(THREAD);
    expect(priv.turnQueue.list(THREAD).queue).toHaveLength(1);
    expect(hookCalls).toEqual(['heal']);
    // Once the self-heal fails, the hold is released and the follow-up is dispatched (no stall).
    releaseHooks();
    await new Promise((r) => setTimeout(r, 50));
    expect(hookCalls).toEqual(['heal', 'next']);
  });

  test('an uncancelled delayed self-heal dispatches once the verifier exits', async () => {
    const root = tempDir('usagii-g3-dispatch-');
    const { priv } = makeChat(root);
    let dispatched = 0;
    let exitVerifier!: () => void;
    const teardown = new Promise<void>((resolve) => {
      exitVerifier = resolve;
    });
    priv.scheduleSelfHealAfterTeardown(
      THREAD,
      { turnId: T1, presetId: 'builder' },
      1,
      teardown,
      () => {
        dispatched += 1;
      },
    );
    // While the verifier is still alive, the self-heal must not dispatch.
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatched).toBe(0);
    exitVerifier();
    await new Promise((r) => setTimeout(r, 10));
    expect(dispatched).toBe(1);
  });
});
