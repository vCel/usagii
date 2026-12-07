import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { killAndReapProcess } from '../src/acp/transport/process-tree';
import { DiskBlobStore } from '../src/blobs/disk-store';
import {
  asAsyncCheckpointStore,
  type CheckpointRecord,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { CheckpointManager } from '../src/git/checkpoint-manager';
import { canonicalWorktreeKey } from '../src/git/worktree-key';
import { DurableChatService } from '../src/turns/durable-chat';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '33333333-3333-4333-8333-333333333333';
const T1 = '22222222-2222-4222-8222-222222222221';

function stubWorker(
  opts: { binding?: () => Promise<unknown>; turn?: (method: string) => Promise<unknown> } = {},
): SqliteWorkerClient {
  return {
    acpOp: async (method: string) =>
      method === 'getThreadWorktree' ? (opts.binding?.() ?? null) : null,
    threadOp: async () => null,
    contextOp: async () => null,
    providerOp: async () => [],
    turn: opts.turn ?? (async () => null),
  } as unknown as SqliteWorkerClient;
}

describe('issue #37: durable rewind exclusion, rebind serialization, admission pin & POSIX group', () => {
  test('an unfinished durable rewind attempt blocks new turns and rebinding across restarts', async () => {
    const root = tempDir('usagii-i37-durable-');
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    const { record } = store.insertCheckpoint({
      checkpointId: 'cp-open',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      kind: 'blobs',
      gitRef: null,
      treeOid: null,
      headOid: null,
      untrackedComplete: false,
      blobs: [],
    });
    store.beginRewindAttempt({
      checkpointId: record.checkpointId,
      downstreamCheckpointIds: [record.checkpointId],
      targetTurnId: T1,
    });
    expect(store.listOpenRewindAttempts()).toHaveLength(1);

    // Fresh service (simulating restart: in-memory rewindingThreads/rewindingRoots are empty).
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      log: () => undefined,
    });
    const chat = new DurableChatService({
      worker: stubWorker(),
      blobStore: new DiskBlobStore(join(root, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: root,
      checkpointManager: manager,
    });

    // Same thread blocked.
    const sameThread = await chat.handleCommand({
      v: 1,
      id: 'cmd-1',
      type: 'thread.send',
      payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(sameThread).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });

    // Another thread sharing the same worktree root is also blocked.
    const otherThread = await chat.handleCommand({
      v: 1,
      id: 'cmd-2',
      type: 'thread.send',
      payload: { threadId: THREAD_B, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(otherThread).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });

    // Negative control: an unrelated thread on an unrelated root is NOT blocked by the attempt.
    const unrelatedRoot = tempDir('usagii-i37-unrelated-');
    let unrelatedStartCalled = false;
    const unrelatedChat = new DurableChatService({
      worker: stubWorker({
        turn: async (method: string) => {
          if (method === 'startTurn') {
            unrelatedStartCalled = true;
            throw new Error('reached_start_turn');
          }
          return null;
        },
      }),
      blobStore: new DiskBlobStore(join(unrelatedRoot, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: unrelatedRoot,
      checkpointManager: manager,
    });
    await unrelatedChat.handleCommand({
      v: 1,
      id: 'cmd-3',
      type: 'thread.send',
      payload: { threadId: THREAD_B, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(unrelatedStartCalled).toBe(true);

    // Live rewind blocks thread.worktree.set, and an in-flight rebind blocks beginRewind.
    const priv = chat as unknown as {
      rewindingThreads: Set<string>;
      rebindingThreads: Set<string>;
      beginRewind(threadId: string): void;
    };
    priv.rewindingThreads.add(THREAD);
    const rebindDuringLive = await chat.handleCommand({
      v: 1,
      id: 'cmd-4',
      type: 'thread.worktree.set',
      payload: { threadId: THREAD, rootPath: root },
    } as never);
    expect(rebindDuringLive).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });
    priv.rewindingThreads.delete(THREAD);

    priv.rebindingThreads.add(THREAD);
    expect(() => priv.beginRewind(THREAD)).toThrow(/thread_busy/);
    priv.rebindingThreads.delete(THREAD);

    db.close();
  });

  test('a queued follow-up blocked by an open durable rewind stays deferred and does not spin', async () => {
    const root = tempDir('usagii-i37-nospin-');
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    const { record } = store.insertCheckpoint({
      checkpointId: 'cp-spin',
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      kind: 'blobs',
      gitRef: null,
      treeOid: null,
      headOid: null,
      untrackedComplete: false,
      blobs: [],
    });
    store.beginRewindAttempt({
      checkpointId: record.checkpointId,
      downstreamCheckpointIds: [record.checkpointId],
      targetTurnId: T1,
    });
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      log: () => undefined,
    });
    const chat = new DurableChatService({
      worker: stubWorker(),
      blobStore: new DiskBlobStore(join(root, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: root,
      checkpointManager: manager,
    });
    const priv = chat as unknown as {
      turnQueue: {
        enqueue(item: Record<string, unknown>): unknown;
        list(t: string): { queue: { id: string }[] };
      };
      deferredQueueThreads: Set<string>;
      dispatchNextQueuedTurn(threadId: string): void;
    };
    let dispatches = 0;
    const origHandle = chat.handleCommand.bind(chat);
    (chat as unknown as { handleCommand: typeof origHandle }).handleCommand = (m) => {
      dispatches += 1;
      return origHandle(m);
    };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'follow-up',
      mode: 'queue',
      createdAt: 1,
      metadata: {
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'follow-up' },
      },
    });
    priv.dispatchNextQueuedTurn(THREAD);
    await new Promise((r) => setTimeout(r, 40));
    expect(dispatches).toBe(1);
    expect(priv.deferredQueueThreads.has(THREAD)).toBe(true);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1']);
    db.close();
  });

  test('rewindThreadFromTurn refuses with worktree_mismatch if the thread is rebound while awaiting reservation', async () => {
    const oldRoot = tempDir('usagii-i37-rebind-old-');
    const newRoot = tempDir('usagii-i37-rebind-new-');
    let reads = 0;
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
    const chat = new DurableChatService({
      worker: stubWorker({
        binding: async () => {
          reads += 1;
          return { threadId: THREAD, rootPath: reads === 1 ? oldRoot : newRoot, distro: null };
        },
      }),
      blobStore: new DiskBlobStore(join(oldRoot, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: oldRoot,
      checkpointManager: manager,
    });

    const res = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('worktree_mismatch');
    expect(rewoundCalled).toBe(false);
  });

  test('launchTurnExecution refuses if worktree key shifted into a rewinding root since admission', () => {
    const rootA = tempDir('usagii-i37-pin-a-');
    const rootB = tempDir('usagii-i37-pin-b-');
    const chat = new DurableChatService({
      worker: stubWorker(),
      blobStore: new DiskBlobStore(join(rootA, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: rootA,
    });
    const priv = chat as unknown as {
      rewindingRoots: Set<string>;
      launchTurnExecution(input: Record<string, unknown>): void;
    };
    priv.rewindingRoots.add(canonicalWorktreeKey(rootB));
    expect(() =>
      priv.launchTurnExecution({
        threadId: THREAD,
        turnId: T1,
        prompt: 'hi',
        presetId: 'builder',
        route: 'fake',
        harnessId: null,
        committedSeq: '1',
        worktreeRoot: rootB,
        pinnedWorktreeRootKey: canonicalWorktreeKey(rootA),
      }),
    ).toThrow(/thread_busy/);
  });

  test('killAndReapProcess still signals the POSIX process group even when the direct child already exited', async () => {
    const killedPids: number[] = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 4242,
      exitCode: 0,
      stdin: null,
      stdout: null,
      stderr: null,
      kill: () => true,
    });
    const res = await killAndReapProcess(child as never, {
      platform: 'linux',
      detached: true,
      killFn: (pid) => {
        killedPids.push(pid);
        return true;
      },
      isAlive: () => false,
    });
    expect(res.exited).toBe(true);
    // Only the negative pid (process group) is signaled after direct-child exit, never +pid.
    expect(killedPids).toEqual([-4242]);
  });
});
