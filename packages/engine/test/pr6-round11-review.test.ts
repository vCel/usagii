import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import type { CheckpointRecord } from '../src/db/checkpoint-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import type { CheckpointManager } from '../src/git/checkpoint-manager';
import type { TurnQueue } from '../src/orchestrator/turn-queue';
import { DurableChatError, DurableChatService } from '../src/turns/durable-chat';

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
const T1 = '22222222-2222-4222-8222-222222222221';
const RECEIPT = { firstSeq: '1', lastSeq: '2', revision: 1 };

interface Priv {
  checkpointManager: CheckpointManager;
  checkpointStore: TurnCheckpointStore;
  turnQueue: TurnQueue;
  launchTurnExecution(input: { turnId: string }): void;
  restoreQueuedFollowups(): Promise<void>;
  dispatchNextQueuedTurn(threadId: string): void;
  buildCheckpointHooks(input: { threadId: string; turnId: string; worktreeRoot: string }): {
    onBeforeWrite(
      path: string,
    ): Promise<{ commit?: () => void; cancel?: () => Promise<void> | void }>;
    onBeforeApprovedPermission(call: unknown): Promise<void>;
    onApprovedPermissionReleased(call: unknown): void;
  };
}

interface WorkerOpts {
  threadOps?: Array<[string, unknown]>;
  turn?: (method: string, input: unknown) => Promise<unknown>;
  queued?: Array<Record<string, unknown>>;
  binding?: () => Promise<unknown>;
}

function worker(opts: WorkerOpts = {}): SqliteWorkerClient {
  return {
    acpOp: async (method: string) =>
      method === 'getThreadWorktree' ? (opts.binding?.() ?? null) : null,
    threadOp: async (method: string, input: unknown) => {
      opts.threadOps?.push([method, input]);
      if (method === 'listQueuedFollowups') return opts.queued ?? [];
      return null;
    },
    contextOp: async () => null,
    providerOp: async () => [],
    turn: async (method: string, input: unknown) => {
      if (method === 'openThread') return { rows: [], nextAfterSeq: null };
      return opts.turn ? opts.turn(method, input) : null;
    },
  } as unknown as SqliteWorkerClient;
}

function makeChat(root: string, w: SqliteWorkerClient, extra: Record<string, unknown> = {}) {
  const chat = new DurableChatService({
    worker: w,
    blobStore: new DiskBlobStore(join(root, '.blobs')),
    principalId: 'p',
    profileId: 'prof',
    defaultWorktreeRoot: root,
    ...extra,
  });
  const priv = chat as unknown as Priv;
  const launched: string[] = [];
  priv.launchTurnExecution = (input) => {
    launched.push(input.turnId);
  };
  return { chat, priv, launched };
}

const send = (chat: DurableChatService, id: string) =>
  chat.handleCommand({
    v: 1,
    id,
    type: 'thread.send',
    payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
  } as never);

describe('round 11: replayed thread.send separates admitted from launched', () => {
  test('a replay of an ended turn is a no-op acceptance', async () => {
    const root = tempDir('usagii-r11-replay-ended-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, launched } = makeChat(
      root,
      worker({
        threadOps,
        turn: async (m) =>
          m === 'startTurn' ? { turnId: T1, receipt: RECEIPT, replayed: true, open: false } : null,
      }),
    );
    const reply = await send(chat, 'cmd-1');
    expect(reply).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(launched).toEqual([]);
    expect(threadOps.map(([m]) => m)).not.toContain('upsertSearchDoc');
  });

  test('a replay of an open turn this process never launched finishes setup and launches it', async () => {
    const root = tempDir('usagii-r11-replay-open-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, launched } = makeChat(
      root,
      worker({
        threadOps,
        turn: async (m) =>
          m === 'startTurn' ? { turnId: T1, receipt: RECEIPT, replayed: true, open: true } : null,
      }),
    );
    const reply = await send(chat, 'cmd-1');
    expect(reply).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(threadOps.map(([m]) => m)).toContain('upsertSearchDoc');
    expect(launched).toEqual([T1]);
  });

  test('a failed setup is finished by the retry; a later replay never launches again', async () => {
    const root = tempDir('usagii-r11-replay-retry-');
    let calls = 0;
    let failSetup = true;
    const threadOps: Array<[string, unknown]> = [];
    const w = worker({
      threadOps,
      turn: async (m) => {
        if (m !== 'startTurn') return null;
        calls += 1;
        return { turnId: T1, receipt: RECEIPT, replayed: calls > 1, open: true };
      },
    });
    (w as unknown as { threadOp: (m: string, i: unknown) => Promise<unknown> }).threadOp = async (
      m,
      i,
    ) => {
      threadOps.push([m, i]);
      if (m === 'upsertSearchDoc' && failSetup) throw new Error('disk full');
      return null;
    };
    const { chat, launched } = makeChat(root, w);
    const first = await send(chat, 'cmd-1');
    expect(first.type).toBe('error');
    expect(launched).toEqual([]);

    failSetup = false;
    const retry = await send(chat, 'cmd-1');
    expect(retry).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(launched).toEqual([T1]);

    const again = await send(chat, 'cmd-1');
    expect(again).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(launched).toEqual([T1]);
  });
});

describe('round 11: queued follow-up recovery through the service', () => {
  test('a recovered row is re-dispatched with the same command id; an admitted one never launches again', async () => {
    const root = tempDir('usagii-r11-queue-');
    const threadOps: Array<[string, unknown]> = [];
    const commandIds: string[] = [];
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'first' };
    const row = {
      itemId: 'q1',
      threadId: THREAD,
      prompt: 'first',
      payloadJson: JSON.stringify(payload),
      createdAt: 1,
    };

    // Process 1: the send for q1 commits its turn, then the engine stops before the row is removed.
    const first = makeChat(
      root,
      worker({
        threadOps,
        turn: async (m, input) => {
          if (m !== 'startTurn') return null;
          commandIds.push((input as { commandId: string }).commandId);
          return { turnId: T1, receipt: RECEIPT };
        },
      }),
    );
    first.priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'first',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    // Admission blocks forever (the "stop"): capture and await the real command promise without
    // releasing the wrapper's reply, so the durable row must still be there.
    first.priv.turnQueue.setOnChange(undefined);
    const firstChat = first.chat as unknown as {
      handleCommand: (m: { id: string; payload: unknown }) => Promise<unknown>;
    };
    const original = firstChat.handleCommand.bind(first.chat);
    let firstCommandDone: Promise<unknown> | null = null;
    firstChat.handleCommand = (m) => {
      firstCommandDone = original(m);
      return new Promise(() => undefined);
    };
    first.priv.dispatchNextQueuedTurn(THREAD);
    if (!firstCommandDone) throw new Error('expected handleCommand to be invoked');
    await firstCommandDone;
    expect(first.launched).toEqual([T1]);
    const q1Ops = threadOps
      .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
      .map(([m]) => m);
    expect(q1Ops).toEqual(['putQueuedFollowup']);

    // Process 2: recovery loads the saved row through the worker and re-dispatches it. The store
    // reports the command as already started and its turn ended (recovery closed it).
    const recoveredOps: Array<[string, unknown]> = [];
    let markRowDeleted: (() => void) | undefined;
    const rowDeleted = new Promise<void>((res) => {
      markRowDeleted = res;
    });
    const baseSecondWorker = worker({
      threadOps: recoveredOps,
      queued: [row],
      turn: async (m, input) => {
        if (m !== 'startTurn') return null;
        commandIds.push((input as { commandId: string }).commandId);
        return { turnId: T1, receipt: RECEIPT, replayed: true, open: false };
      },
    });
    const baseThreadOp = baseSecondWorker.threadOp.bind(baseSecondWorker);
    (
      baseSecondWorker as unknown as { threadOp: (m: string, i: unknown) => Promise<unknown> }
    ).threadOp = async (m, i) => {
      const res = await baseThreadOp(m, i);
      if (m === 'deleteQueuedFollowup' && (i as { itemId?: string } | null)?.itemId === 'q1') {
        markRowDeleted?.();
      }
      return res;
    };
    const second = makeChat(root, baseSecondWorker);
    await second.priv.restoreQueuedFollowups();
    expect(second.priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1']);
    second.priv.dispatchNextQueuedTurn(THREAD);
    await rowDeleted;
    expect(commandIds).toHaveLength(2);
    expect(commandIds[1]).toBe(commandIds[0]);
    expect(second.launched).toEqual([]);
    // Settled as admitted: only now is the durable row removed.
    expect(
      recoveredOps
        .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
        .map(([m]) => m),
    ).toEqual(['deleteQueuedFollowup']);
    expect(second.priv.turnQueue.list(THREAD).queue).toEqual([]);
  });
});

describe('PR #53: a retransmitted send is matched on its pre-hook input', () => {
  test('startTurn receives the raw input next to the hook-rewritten prompt', async () => {
    const root = tempDir('usagii-pr53-raw-input-');
    const starts: Array<{ prompt: string; rawPrompt?: string }> = [];
    const { chat } = makeChat(
      root,
      worker({
        turn: async (m, input) => {
          if (m !== 'startTurn') return null;
          starts.push(input as { prompt: string; rawPrompt?: string });
          return { turnId: T1, receipt: RECEIPT, replayed: starts.length > 1, open: false };
        },
      }),
    );
    let runs = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        runs += 1;
        return { persisted: `${prompt} @${runs}`, effective: `${prompt} @${runs}` };
      };
    await send(chat, 'cmd-1');
    const again = await send(chat, 'cmd-1');
    expect(again).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    expect(starts.map((s) => [s.prompt, s.rawPrompt])).toEqual([
      ['hi @1', 'hi'],
      ['hi @2', 'hi'],
    ]);
  });

  test('a retry after a failed setup launches the prompt its turn.started journaled', async () => {
    const root = tempDir('usagii-pr53-setup-retry-');
    const startPrompts: string[] = [];
    let failPersist = true;
    const w = worker({
      turn: async (m, input) => {
        if (m !== 'startTurn') return null;
        startPrompts.push((input as { prompt: string }).prompt);
        return startPrompts.length === 1
          ? { turnId: T1, receipt: RECEIPT }
          : { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
      },
    });
    const threadOp = w.threadOp.bind(w);
    w.threadOp = async (method: string, input: unknown) => {
      if (method === 'upsertSearchDoc' && failPersist) {
        failPersist = false;
        throw new Error('disk full');
      }
      return threadOp(method, input);
    };
    const { chat, launched } = makeChat(root, w);
    // A prompt hook whose rewrite differs on every run (e.g. it stamps the time).
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        return { persisted: `${prompt} #${hookRuns}`, effective: `${prompt} #${hookRuns}` };
      };
    // The setup after admission fails: the open turn is kept for a same-command retry.
    expect(await send(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    const reply = await send(chat, 'cmd-1');
    expect(reply).toMatchObject({ type: 'thread.accepted', payload: { turnId: T1 } });
    // The retry reuses the admitted hook result: the journaled prompt is launched, not `hi #2`.
    expect(startPrompts).toEqual(['hi #1', 'hi #1']);
    expect(launched).toEqual([T1]);
    // The hooks still ran again for their current decision (authorization is re-checked).
    expect(hookRuns).toBe(2);
  });

  test('a retry launches the journaled text with the current hook context, not the stale one', async () => {
    const root = tempDir('usagii-pr53-setup-context-');
    let starts = 0;
    let failPersist = true;
    const w = worker({
      turn: async (m) => {
        if (m !== 'startTurn') return null;
        starts += 1;
        return starts === 1
          ? { turnId: T1, receipt: RECEIPT }
          : { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
      },
    });
    const threadOp = w.threadOp.bind(w);
    w.threadOp = async (method: string, input: unknown) => {
      if (method === 'upsertSearchDoc' && failPersist) {
        failPersist = false;
        throw new Error('disk full');
      }
      return threadOp(method, input);
    };
    const { chat, priv } = makeChat(root, w);
    const prompts: string[] = [];
    priv.launchTurnExecution = (input) => {
      prompts.push((input as unknown as { prompt: string }).prompt);
    };
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        const text = `${prompt} #${hookRuns}`;
        return { persisted: text, effective: `${text}\n\n[ctx ${hookRuns}]` };
      };
    expect(await send(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    expect(await send(chat, 'cmd-1')).toMatchObject({ type: 'thread.accepted' });
    expect(prompts).toEqual(['hi #1\n\n[ctx 2]']);
  });

  test('a retry re-checks the hooks: one that now blocks never launches the cached prompt', async () => {
    const root = tempDir('usagii-pr53-setup-reauth-');
    const startPrompts: string[] = [];
    let failPersist = true;
    const w = worker({
      turn: async (m, input) => {
        if (m !== 'startTurn') return null;
        startPrompts.push((input as { prompt: string }).prompt);
        return startPrompts.length === 1
          ? { turnId: T1, receipt: RECEIPT }
          : { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
      },
    });
    const threadOp = w.threadOp.bind(w);
    w.threadOp = async (method: string, input: unknown) => {
      if (method === 'upsertSearchDoc' && failPersist) {
        failPersist = false;
        throw new Error('disk full');
      }
      return threadOp(method, input);
    };
    const { chat, launched } = makeChat(root, w);
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        if (hookRuns > 1) throw new DurableChatError('prompt_blocked');
        return { persisted: `${prompt} #${hookRuns}`, effective: `${prompt} #${hookRuns}` };
      };
    expect(await send(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    expect(await send(chat, 'cmd-1')).toMatchObject({ type: 'error' });
    expect(launched).toEqual([]);
  });
});

describe('PR #53: a queued send retried after a busy launch resumes its admitted turn', () => {
  test('the retry reuses the first attempt’s hooked prompt, so a drifting hook never conflicts', async () => {
    const root = tempDir('usagii-pr53-queue-retry-');
    const startPrompts: string[] = [];
    let commandId: string | null = null;
    const { chat, priv, launched } = makeChat(
      root,
      worker({
        turn: async (m, input) => {
          if (m !== 'startTurn') return null;
          const i = input as { commandId: string; prompt: string };
          startPrompts.push(i.prompt);
          if (commandId === null) {
            commandId = i.commandId;
            return { turnId: T1, receipt: RECEIPT };
          }
          // The journal replays the same command only with the same `turn.started` payload.
          if (i.commandId !== commandId || i.prompt !== startPrompts[0]) {
            throw Object.assign(new Error('journal conflict'), { code: 'journal_conflict' });
          }
          return { turnId: T1, receipt: RECEIPT, replayed: true, open: true };
        },
      }),
    );
    // A prompt hook whose rewrite differs on every run (e.g. it stamps the time).
    let hookRuns = 0;
    (chat as unknown as { applyPromptHooks: (p: string) => Promise<unknown> }).applyPromptHooks =
      async (prompt: string) => {
        hookRuns += 1;
        return { persisted: `${prompt} #${hookRuns}`, effective: `${prompt} #${hookRuns}` };
      };
    // The first launch finds the thread busy; the queue retries the same command.
    let busy = true;
    priv.launchTurnExecution = (input) => {
      if (busy) {
        busy = false;
        throw new DurableChatError('thread_busy');
      }
      launched.push(input.turnId);
    };
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'next' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    priv.dispatchNextQueuedTurn(THREAD);
    for (let i = 0; i < 50 && launched.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(startPrompts).toEqual(['next #1', 'next #1']);
    expect(launched).toEqual([T1]);
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('a retry that fails for good retires the retained open turn instead of stranding it', async () => {
    const root = tempDir('usagii-pr53-queue-retire-');
    const finished: Array<Record<string, unknown>> = [];
    let starts = 0;
    const { priv, launched } = makeChat(
      root,
      worker({
        turn: async (m, input) => {
          if (m === 'finishTurn') {
            finished.push(input as Record<string, unknown>);
            return null;
          }
          if (m !== 'startTurn') return null;
          starts += 1;
          if (starts === 1) return { turnId: T1, receipt: RECEIPT };
          throw Object.assign(new Error('worker down'), { code: 'worker_failed' });
        },
      }),
    );
    priv.launchTurnExecution = () => {
      throw new DurableChatError('thread_busy');
    };
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'next' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'next',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    priv.dispatchNextQueuedTurn(THREAD);
    for (let i = 0; i < 50 && finished.length === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(starts).toBe(2);
    expect(launched).toEqual([]);
    expect(finished).toHaveLength(1);
    expect(finished[0]).toMatchObject({ turnId: T1, status: 'stopped', reason: 'interrupted' });
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });
});

describe('round 11: symbol rewind folder authority', () => {
  function symbolChat(root: string, binding: () => Promise<unknown>) {
    const calls: unknown[] = [];
    const record = {
      checkpointId: 'cp',
      worktreeRoot: root,
      kind: 'blobs',
    } as unknown as CheckpointRecord;
    const manager = {
      getCheckpoint: async () => record,
      rewindSymbol: async (...args: unknown[]) => {
        calls.push(args);
        return { reverted: true };
      },
    } as unknown as CheckpointManager;
    const { chat } = makeChat(root, worker({ binding }), { checkpointManager: manager });
    return { chat, calls };
  }
  const symbolInput = { threadId: THREAD, turnId: T1, filePath: 'sub/mod.ts', symbolName: 'f' };

  test('a failed binding read refuses instead of using the default root', async () => {
    const root = tempDir('usagii-r11-bind-fail-');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'mod.ts'), 'function f() {}\n');
    const { chat, calls } = symbolChat(root, async () => {
      throw new Error('worker down');
    });
    expect(await chat.rewindThreadSymbol(symbolInput)).toEqual({
      reverted: false,
      reason: 'worktree_mismatch',
    });
    expect(calls).toEqual([]);
  });

  test('a rebinding while the reservation is awaited refuses', async () => {
    const root = tempDir('usagii-r11-rebind-');
    mkdirSync(join(root, 'sub'));
    mkdirSync(join(root, 'other'));
    writeFileSync(join(root, 'sub', 'mod.ts'), 'function f() {}\n');
    let reads = 0;
    const { chat, calls } = symbolChat(root, async () => {
      reads += 1;
      return {
        threadId: THREAD,
        rootPath: join(root, reads === 1 ? 'sub' : 'other'),
        distro: null,
      };
    });
    expect(await chat.rewindThreadSymbol(symbolInput)).toEqual({
      reverted: false,
      reason: 'worktree_mismatch',
    });
    expect(calls).toEqual([]);
  });

  test('the bound folder is enforced again on the target resolved at the write', async () => {
    const root = tempDir('usagii-r11-write-check-');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'mod.ts'), 'function f() {}\n');
    const { chat, calls } = symbolChat(root, async () => ({
      threadId: THREAD,
      rootPath: join(root, 'sub'),
      distro: null,
    }));
    expect(await chat.rewindThreadSymbol(symbolInput)).toMatchObject({ reverted: true });
    const options = (calls[0] as unknown[])[4] as { targetAllowed: (p: string) => boolean };
    expect(options.targetAllowed(join(root, 'sub', 'mod.ts'))).toBe(true);
    expect(options.targetAllowed(join(root, 'elsewhere.ts'))).toBe(false);
  });
});

describe('round 11: provisional legacy snapshots shared with native edits', () => {
  test('a released native edit keeps the snapshot a cancelled brokered write created', async () => {
    const root = tempDir('usagii-r11-native-legacy-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async () => record,
      capturePreEditDetailed: async () => ({ record, captured: false }),
      discardIfUnreleased: async () => true,
      markReleased: () => undefined,
    } as unknown as CheckpointManager;
    const { chat, priv } = makeChat(root, worker(), { checkpointManager: manager });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    const prep = await hooks.onBeforeWrite(join(root, 'a.txt'));
    const call = {
      callId: 'n1',
      name: 'edit:file',
      title: 'Edit file',
      kind: 'edit',
      turnId: T1,
      paths: [join(root, 'a.txt')],
    };
    await hooks.onBeforeApprovedPermission(call);
    hooks.onApprovedPermissionReleased(call);
    // The native edit was applied; the broker then abandons its own write.
    writeFileSync(join(root, 'a.txt'), 'native');
    await prep.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    const res = chat
      .getCheckpointStore()
      .rewindTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a0');
  });
});

describe('round 13: native execute titles and rebound full-turn rewind', () => {
  test('mixed backtick execute title is classified as mutating (does not skip checkpoint)', async () => {
    const root = tempDir('usagii-r13-exec-title-');
    let ensured = 0;
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async () => {
        ensured += 1;
        return record;
      },
      capturePreEditDetailed: async () => ({ record, captured: true }),
      discardIfUnreleased: async () => true,
      markReleased: () => undefined,
    } as unknown as CheckpointManager;
    const { priv } = makeChat(root, worker(), { checkpointManager: manager });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    // First backtick span is read-only, second is mutating: must still trigger checkpointing.
    await hooks.onBeforeApprovedPermission({
      callId: 'c1',
      name: 'shell',
      title: 'Run `cat a.txt` then `rm -f b.txt`',
      kind: 'execute',
      turnId: T1,
    });
    expect(ensured).toBe(1);
    // A title that is solely one read-only backticked command stays non-mutating.
    await hooks.onBeforeApprovedPermission({
      callId: 'c2',
      name: 'shell',
      title: '`git status`',
      kind: 'execute',
      turnId: T1,
    });
    expect(ensured).toBe(1);
  });

  test('full-turn rewind refuses with worktree_mismatch after thread is rebound to a different checkout', async () => {
    const oldRoot = tempDir('usagii-r13-old-');
    const newRoot = tempDir('usagii-r13-new-');
    let rewoundCalled = false;
    const oldRecord = {
      checkpointId: 'cp-old',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: oldRoot,
      kind: 'blobs',
      blobCount: 1,
      rewoundAt: null,
      createdAt: 1,
    } as unknown as CheckpointRecord;
    const manager = {
      listCheckpoints: async () => [oldRecord],
      probeGitTopLevel: async () => ({ state: 'none' as const }),
      rewindToTurn: async () => {
        rewoundCalled = true;
        return {
          rewound: true,
          restoredFiles: [],
          removedFiles: [],
          skippedFiles: [],
          skippedReasons: {},
          rewoundTurnIds: [],
        };
      },
    } as unknown as CheckpointManager;
    const { chat } = makeChat(
      newRoot,
      worker({ binding: async () => ({ threadId: THREAD, rootPath: newRoot, distro: null }) }),
      { checkpointManager: manager },
    );
    const res = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('worktree_mismatch');
    expect(rewoundCalled).toBe(false);
  });
});
