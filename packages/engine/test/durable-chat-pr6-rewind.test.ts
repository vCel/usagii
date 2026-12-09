import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_SUBAGENT_PROFILES, type SubagentProfile } from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { HarnessRegistry } from '../src/acp/registry';
import { WorktreeBroker, type WritePreparation } from '../src/acp/worktree-broker';
import {
  type AcpApprovedPermissionCall,
  containedPermissionPaths,
} from '../src/adapters/acp/acp-adapter';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import type { CheckpointRecord } from '../src/db/checkpoint-store';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import type { CheckpointManager, CheckpointRewindResult } from '../src/git/checkpoint-manager';
import {
  canonicalWorktreeKey,
  worktreeKeyContains,
  worktreeKeysOverlap,
} from '../src/git/worktree-key';
import { TurnQueue } from '../src/orchestrator/turn-queue';
import { DurableChatService } from '../src/turns/durable-chat';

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

function git(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
  return res.stdout.toString();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const THREAD = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '33333333-3333-4333-8333-333333333333';
const T1 = '22222222-2222-4222-8222-222222222221';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '22222222-2222-4222-8222-222222222223';

interface Priv {
  checkpointManager: CheckpointManager;
  checkpointStore: TurnCheckpointStore;
  activeTurns: Map<string, { worktreeRootKey?: string }>;
  rewindingRoots: Set<string>;
  rewindingThreads: Set<string>;
  worktreeHolds: Map<number, unknown>;
  deferredQueueThreads: Set<string>;
  turnQueue: TurnQueue;
  buildCheckpointHooks(input: { threadId: string; turnId: string; worktreeRoot: string }): {
    onBeforeWrite(path: string): Promise<WritePreparation>;
    onBeforeTerminal(cmd: string): Promise<WritePreparation | undefined>;
    onBeforeApprovedPermission(call: AcpApprovedPermissionCall): Promise<void>;
    onApprovedPermissionReleased(call: AcpApprovedPermissionCall): void;
    onApprovedPermissionCancelled(call: AcpApprovedPermissionCall): Promise<void>;
  };
  admitTurnLaunch(threadId: string, root: string | undefined): () => void;
  acquireWorktreeHold(hold: { kind: string; key?: string; settled?: Promise<void> }): () => void;
  dispatchNextQueuedTurn(threadId: string): void;
  endRewind(threadId: string, keys: readonly string[]): void;
  runSubagentForParent(
    parent: unknown,
    input: unknown,
  ): Promise<{ status: string; errorCode?: string }>;
}

function stubWorker(
  opts: {
    bindingRoot?: string;
    threadOps?: Array<[string, unknown]>;
    turn?: (method: string, input: unknown) => Promise<unknown>;
  } = {},
): SqliteWorkerClient {
  return {
    acpOp: async (method: string) =>
      method === 'getThreadWorktree' && opts.bindingRoot
        ? { threadId: THREAD, rootPath: opts.bindingRoot, distro: null }
        : null,
    threadOp: async (method: string, input: unknown) => {
      opts.threadOps?.push([method, input]);
      return null;
    },
    contextOp: async () => null,
    providerOp: async () => [],
    turn: opts.turn ?? (async () => null),
  } as unknown as SqliteWorkerClient;
}

function makeChat(
  root: string,
  extra: Partial<ConstructorParameters<typeof DurableChatService>[0]> = {},
): { chat: DurableChatService; priv: Priv } {
  const chat = new DurableChatService({
    worker: stubWorker(),
    blobStore: new DiskBlobStore(join(root, '.blobs')),
    principalId: 'p',
    profileId: 'prof',
    defaultWorktreeRoot: root,
    ...extra,
  });
  return { chat, priv: chat as unknown as Priv };
}

const editCall = (callId: string, paths?: string[]): AcpApprovedPermissionCall => ({
  callId,
  name: 'edit:file',
  title: 'Edit file',
  kind: 'edit',
  turnId: T1,
  ...(paths ? { paths } : {}),
});

describe('PR #6 round 4: DurableChatService checkpoint hooks (#1, #8)', () => {
  test('#1 brokered writes fall back to the legacy store when the shadow checkpoint did not capture the file; terminals release; native permissions ensure → release/discard', async () => {
    const root = tempDir('usagii-hooks-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const calls: string[] = [];
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async (i: { release?: boolean }) => {
        calls.push(`ensure:${i.release === true}`);
        return record;
      },
      capturePreEditDetailed: async (i: { release?: boolean }) => {
        calls.push(`capture:${i.release === true}`);
        return { record, captured: false };
      },
      discardIfUnreleased: async () => {
        calls.push('discard');
        return true;
      },
      markReleased: () => {
        calls.push('release');
      },
    } as unknown as CheckpointManager;
    const { chat, priv } = makeChat(root, { checkpointManager: manager });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });

    // Shadow row exists but the file was not captured -> legacy store saves it (before the
    // write); the capture stays provisional until the broker commits the write.
    const prep = await hooks.onBeforeWrite(join(root, 'a.txt'));
    expect(calls).toEqual(['capture:false']);
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    prep.commit?.();
    expect(calls).toEqual(['capture:false', 'release']);

    calls.length = 0;
    const termPrep = await hooks.onBeforeTerminal('rm -rf build');
    expect(await hooks.onBeforeTerminal('git status')).toBeUndefined();
    expect(calls).toEqual(['ensure:false']);
    termPrep?.commit?.();
    expect(calls).toEqual(['ensure:false', 'release']);

    // Two concurrent native edits: cancelling one must not discard the other's baseline.
    calls.length = 0;
    const c1 = editCall('c1', [join(root, 'a.txt')]);
    const c2 = editCall('c2');
    await hooks.onBeforeApprovedPermission(c1);
    await hooks.onBeforeApprovedPermission(c2);
    expect(calls).toEqual(['ensure:false', 'capture:false', 'ensure:false']);
    calls.length = 0;
    await hooks.onApprovedPermissionCancelled(c1);
    expect(calls).toEqual([]);
    // The release is a synchronous commit: no new capture after the final cancellation check.
    hooks.onApprovedPermissionReleased(c2);
    expect(calls).toEqual(['release']);

    // A lone cancelled native request discards its unreleased checkpoint.
    calls.length = 0;
    const c3 = editCall('c3');
    await hooks.onBeforeApprovedPermission(c3);
    await hooks.onApprovedPermissionCancelled(c3);
    expect(calls).toEqual(['ensure:false', 'discard']);

    // Read-only native permissions never checkpoint.
    calls.length = 0;
    await hooks.onBeforeApprovedPermission({ ...editCall('c4'), kind: 'read', name: 'read:x' });
    expect(calls).toEqual([]);
  });

  test('#8 a native edit in a non-Git root is rewindable when its paths are known, and not offered as a rewind point otherwise', async () => {
    const root = tempDir('usagii-native-blobs-');
    const fileA = join(root, 'a.txt');
    writeFileSync(fileA, 'a0');
    const { chat, priv } = makeChat(root);

    // Paths known: blob captured before approval, released on approval.
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    const call = editCall('c1', [fileA]);
    await hooks.onBeforeApprovedPermission(call);
    await hooks.onApprovedPermissionReleased(call);
    writeFileSync(fileA, 'a-native-edit');
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1]);
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(fileA, 'utf8')).toBe('a0');

    // Paths unknown: an empty `blobs` checkpoint is neither listed nor reported as rewound.
    const hooksB = priv.buildCheckpointHooks({
      threadId: THREAD_B,
      turnId: T2,
      worktreeRoot: root,
    });
    await hooksB.onBeforeApprovedPermission(editCall('c2'));
    await hooksB.onApprovedPermissionReleased(editCall('c2'));
    writeFileSync(fileA, 'a-unknown-edit');
    expect(await chat.listCheckpointTurnIds(THREAD_B)).toEqual([]);
    const rewB = await chat.rewindThreadFromTurn({ threadId: THREAD_B, turnId: T2 });
    expect(rewB.rewound).toBe(false);
    expect(rewB.skippedReasons?._).toBe('no_checkpoint');
    expect(readFileSync(fileA, 'utf8')).toBe('a-unknown-edit');

    // Cancelled before release: the checkpoint (and its blob) is discarded.
    const hooksC = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T3, worktreeRoot: root });
    await hooksC.onBeforeApprovedPermission(editCall('c3', [fileA]));
    await hooksC.onApprovedPermissionCancelled(editCall('c3', [fileA]));
    expect(await priv.checkpointManager.getCheckpoint(THREAD, T3)).toBeNull();
  });

  test('#8 containedPermissionPaths reads locations/rawInput and drops paths outside the worktree', () => {
    const root = tempDir('usagii-perm-paths-');
    writeFileSync(join(root, 'a.txt'), 'x');
    const outside = tempDir('usagii-perm-outside-');
    const paths = containedPermissionPaths(root, {
      toolCallId: 't',
      locations: [{ path: join(root, 'a.txt') }, { path: join(outside, 'x.txt') }],
      rawInput: { file_path: 'b.txt', paths: ['c.txt', 42] },
    });
    expect(paths).toEqual([join(root, 'a.txt'), join(root, 'b.txt'), join(root, 'c.txt')]);
    expect(containedPermissionPaths(root, { toolCallId: 't' })).toEqual([]);
  });
});

describe('PR #6 round 4: rewind reservations (#2, #9, #10, #14)', () => {
  test('#2 canonical keys: \\\\?\\ prefixes and case agree on Windows; overlap is segment-wise', () => {
    const root = tempDir('usagii-key-');
    if (process.platform === 'win32') {
      expect(canonicalWorktreeKey(`\\\\?\\${root}`)).toBe(canonicalWorktreeKey(root));
      expect(canonicalWorktreeKey(`${root.toUpperCase()}\\`)).toBe(canonicalWorktreeKey(root));
      expect(canonicalWorktreeKey('\\\\?\\UNC\\srv\\share\\x')).toBe('//srv/share/x');
    }
    expect(worktreeKeysOverlap('c:/repo', 'c:/repo/sub')).toBe(true);
    expect(worktreeKeysOverlap('c:/repo/sub', 'c:/repo')).toBe(true);
    expect(worktreeKeysOverlap('c:/repo', 'c:/repo-wt')).toBe(false);
    expect(worktreeKeyContains('c:/repo/sub', 'c:/repo')).toBe(false);
  });

  test('#2 a turn on a subdirectory blocks a rewind of the enclosing root, and a rewind blocks launches on any spelling or subdirectory of its root', async () => {
    const root = tempDir('usagii-overlap-');
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    writeFileSync(join(root, 'a.txt'), 'a1');

    priv.activeTurns.set(THREAD_B, { worktreeRootKey: canonicalWorktreeKey(join(root, 'sub')) });
    await expect(chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 })).rejects.toMatchObject(
      { code: 'thread_busy' },
    );
    priv.activeTurns.delete(THREAD_B);

    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    expect(() => priv.admitTurnLaunch(THREAD_B, join(root, 'sub'))).toThrow();
    if (process.platform === 'win32') {
      expect(() => priv.admitTurnLaunch(THREAD_B, `\\\\?\\${root}`)).toThrow();
    }
    priv.rewindingRoots.clear();
    expect(priv.worktreeHolds.size).toBe(0);

    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(priv.rewindingRoots.size).toBe(0);
  });

  test('#9 a send holds its thread and root from before startTurn: a competing rewind is refused, and a refused send writes no turn row', async () => {
    const root = tempDir('usagii-admit-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    let releaseStart: ((v: unknown) => void) | undefined;
    const turnCalls: string[] = [];
    const worker = stubWorker({
      turn: (method) => {
        turnCalls.push(method);
        if (method === 'startTurn') {
          return new Promise((_, reject) => {
            releaseStart = () => reject(new Error('worker down'));
          });
        }
        return Promise.resolve(null);
      },
    });
    const { chat, priv } = makeChat(root, { worker });
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD_B,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    const send = (id: string) =>
      chat.handleCommand({
        v: 1,
        id,
        type: 'thread.send',
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
      } as never);

    const pending = send('cmd-1');
    for (let i = 0; i < 50 && !releaseStart; i += 1) await sleep(5);
    expect(turnCalls).toEqual(['startTurn']);
    // While the send sits in startTurn: same-thread and same-root rewinds are refused.
    await expect(chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 })).rejects.toMatchObject(
      { code: 'thread_busy' },
    );
    await expect(
      chat.rewindThreadFromTurn({ threadId: THREAD_B, turnId: T1 }),
    ).rejects.toMatchObject({ code: 'thread_busy' });
    releaseStart?.(undefined);
    expect((await pending).type).toBe('error');
    expect(priv.worktreeHolds.size).toBe(0);

    // A send that loses to a rewind's root reservation never calls startTurn.
    turnCalls.length = 0;
    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    const refused = await send('cmd-2');
    expect(refused).toMatchObject({ type: 'error', payload: { code: 'thread_busy' } });
    expect(turnCalls).toEqual([]);
    priv.rewindingRoots.clear();
  });

  test('#10 a write-role subagent run holds its root for the whole run and is refused while the root is being rewound', async () => {
    const root = tempDir('usagii-subagent-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const registry = new HarnessRegistry();
    registry.setCertification(
      'gemini-cli',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-11-24',
      },
      'gemini',
    );
    const implement = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
    if (!implement) throw new Error('implement profile missing');
    const profile: SubagentProfile = { ...implement, harnessId: 'gemini-cli' };
    let duringRun: Promise<unknown> | undefined;
    let runs = 0;
    let chatRef: DurableChatService | undefined;
    const orchestrator = {
      subscribeUpdates: () => () => undefined,
      getStoredProfile: async () => profile,
      getSettings: async () => ({ isDefault: false, settings: { enableSubagents: true } }),
      getEffectiveMaxParallel: () => 2,
      abortRunsForTurn: async () => undefined,
      executeRun: async () => {
        runs += 1;
        duringRun = chatRef?.rewindThreadFromTurn({ threadId: THREAD_B, turnId: T1 }).then(
          () => 'rewound',
          (err: { code?: string }) => err.code,
        );
        await duringRun;
        return {
          state: { status: 'completed', runId: 'run-1', returnEnvelope: 'ok' },
          returnTokens: 1,
        };
      },
    };
    const { chat, priv } = makeChat(root, {
      registry,
      subagentOrchestrator: orchestrator as never,
    });
    chatRef = chat;
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD_B,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    const parent = {
      threadId: THREAD,
      turnId: T2,
      parentHarnessId: 'gemini-cli',
      permission: null,
      presetId: 'builder',
      worktreeRoot: root,
      approvals: new ApprovalPolicyEngine({ defaultMode: 'allow' }),
      isActive: () => true,
    };
    const outcome = await priv.runSubagentForParent(parent, { profileId: 'implement', task: 't' });
    expect(outcome.status).toBe('completed');
    expect(await duringRun).toBe('thread_busy');
    expect(priv.worktreeHolds.size).toBe(0);

    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    const refused = await priv.runSubagentForParent(parent, { profileId: 'implement', task: 't' });
    expect(refused).toMatchObject({ status: 'refused', errorCode: 'thread_busy' });
    expect(runs).toBe(1);
    priv.rewindingRoots.clear();
  });

  test('#10b a read-only subagent with hook commands is held like a writer; a hook-free one is not', async () => {
    const root = tempDir('usagii-subagent-ro-hooks-');
    const registry = new HarnessRegistry();
    registry.setCertification(
      'gemini-cli',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-11-24',
      },
      'gemini',
    );
    const explore = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore');
    if (!explore) throw new Error('explore profile missing');
    let profile: SubagentProfile = {
      ...explore,
      harnessId: 'gemini-cli',
      hooks: [
        { event: 'onTurnCompleted', action: 'command', command: 'echo gen', timeoutMs: 1000 },
      ],
    };
    let runs = 0;
    let holdsDuringRun = -1;
    let privRef: Priv | undefined;
    const orchestrator = {
      subscribeUpdates: () => () => undefined,
      getStoredProfile: async () => profile,
      getSettings: async () => ({ isDefault: false, settings: { enableSubagents: true } }),
      getEffectiveMaxParallel: () => 2,
      abortRunsForTurn: async () => undefined,
      executeRun: async () => {
        runs += 1;
        holdsDuringRun = privRef?.worktreeHolds.size ?? -1;
        return {
          state: { status: 'completed', runId: `run-${runs}`, returnEnvelope: 'ok' },
          returnTokens: 1,
        };
      },
    };
    const { priv } = makeChat(root, { registry, subagentOrchestrator: orchestrator as never });
    privRef = priv;
    const parent = {
      threadId: THREAD,
      turnId: T2,
      parentHarnessId: 'gemini-cli',
      permission: null,
      presetId: 'builder',
      worktreeRoot: root,
      approvals: new ApprovalPolicyEngine({ defaultMode: 'allow' }),
      isActive: () => true,
    };
    const held = await priv.runSubagentForParent(parent, { profileId: 'explore', task: 't' });
    expect(held.status).toBe('completed');
    expect(holdsDuringRun).toBe(1);
    expect(priv.worktreeHolds.size).toBe(0);

    priv.rewindingRoots.add(canonicalWorktreeKey(root));
    const refused = await priv.runSubagentForParent(parent, { profileId: 'explore', task: 't' });
    expect(refused).toMatchObject({ status: 'refused', errorCode: 'thread_busy' });
    expect(runs).toBe(1);

    // Hook-free read-only runs stay outside the write hold, even during a rewind.
    profile = {
      ...profile,
      hooks: [{ event: 'onBeforeToolCall', action: 'block', timeoutMs: 1000 }],
    };
    const free = await priv.runSubagentForParent(parent, { profileId: 'explore', task: 't' });
    expect(free.status).toBe('completed');
    expect(holdsDuringRun).toBe(0);
    priv.rewindingRoots.clear();
  });

  test('#14 a rewind waits for an overlapping finished turn whose adapter is still tearing down', async () => {
    const root = tempDir('usagii-settle-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    writeFileSync(join(root, 'a.txt'), 'a1');
    let finishTeardown: (() => void) | undefined;
    const teardown = new Promise<void>((r) => {
      finishTeardown = r;
    });
    const release = priv.acquireWorktreeHold({
      kind: 'settle',
      key: canonicalWorktreeKey(root),
      settled: teardown,
    });
    void teardown.finally(release);

    let done = false;
    const rewinding = chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 }).then((r) => {
      done = true;
      return r;
    });
    await sleep(30);
    expect(done).toBe(false);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a1');
    finishTeardown?.();
    const rew = await rewinding;
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a0');
  });
});

describe('PR #6 round 4: mixed shadow + legacy rewinds (#3, #4, #5, #6, #11, #12)', () => {
  test('#3 a thread bound to a subdirectory of a Git checkout restores legacy snapshots from its own root', async () => {
    const repo = tempDir('usagii-subdir-');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    git(repo, 'config', 'user.name', 'test');
    git(repo, 'config', 'core.autocrlf', 'false');
    const sub = join(repo, 'sub');
    mkdirSync(sub);
    writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
    writeFileSync(join(sub, 't.txt'), 't0\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'init');
    writeFileSync(join(sub, 'ignored.log'), 'log0\n');

    const { chat, priv } = makeChat(repo, { worker: stubWorker({ bindingRoot: sub }) });
    const cp = await priv.checkpointManager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: sub,
    });
    expect(cp?.kind).toBe('git');
    // The ignored file's pre-edit bytes live only in the legacy store, under the bound subdir.
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: sub,
      filePath: join(sub, 'ignored.log'),
    });
    writeFileSync(join(sub, 't.txt'), 't1\n');
    writeFileSync(join(sub, 'ignored.log'), 'log1\n');

    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(sub, 't.txt'), 'utf8')).toBe('t0\n');
    expect(readFileSync(join(sub, 'ignored.log'), 'utf8')).toBe('log0\n');
    expect(rew.restoredFiles).toContain('sub/ignored.log');
    expect(rew.restoredFiles).toContain('sub/t.txt');
    // The Git tree restore never deletes the legacy store's own (untracked) files.
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, sub)).toBe(true);
  });

  test('#6 the earliest snapshot per path wins across both stores (legacy T1 a, shadow T2 b0, legacy T3 b1 → b0)', async () => {
    const root = tempDir('usagii-earliest-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeChat(root);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    writeFileSync(a, 'a1');
    await sleep(5);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(b, 'b1');
    await sleep(5);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T3,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(b, 'b2');

    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect(readFileSync(b, 'utf8')).toBe('b0');
    expect(rew.turnsIncluded).toBe(3);
    // The later shadow checkpoint is completed (marked rewound) only after both stores succeeded.
    expect((await priv.checkpointManager.getCheckpoint(THREAD, T2))?.rewoundAt).not.toBeNull();
  });

  test('#4 a mixed rewind stays retryable until both stores succeed and a retry never rewrites finished paths', async () => {
    const root = tempDir('usagii-retry-');
    const a = join(root, 'a.txt');
    const c = join(root, 'c.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    writeFileSync(c, 'c0');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: c,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: d,
    });
    writeFileSync(a, 'a1');
    writeFileSync(c, 'c1');
    mkdirSync(d); // the turn-created file is now a directory: the legacy restore must skip it

    const first = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(first.rewound).toBe(false);
    expect(first.skippedFiles).toContain('d.txt');
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect(readFileSync(c, 'utf8')).toBe('c0');
    expect((await priv.checkpointManager.getCheckpoint(THREAD, T1))?.rewoundAt).toBeNull();

    // The user edits restored files before retrying; the retry must not clobber them.
    writeFileSync(a, 'a-user');
    writeFileSync(c, 'c-user');
    rmSync(d, { recursive: true });
    const second = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(second.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect(readFileSync(c, 'utf8')).toBe('c-user');
    expect((await priv.checkpointManager.getCheckpoint(THREAD, T1))?.rewoundAt).not.toBeNull();
  });

  test('#5 a shadow refusal before writing leaves legacy snapshots unapplied', async () => {
    const root = tempDir('usagii-refuse-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(a, 'a1');
    writeFileSync(b, 'b1');
    (
      priv.checkpointManager as unknown as {
        rewindToTurn: () => Promise<CheckpointRewindResult>;
      }
    ).rewindToTurn = async () => ({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      skippedFiles: [],
      skippedReasons: { _: 'untracked_conflict' },
      refusal: 'untracked_conflict',
      rewoundTurnIds: [],
    });
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(false);
    expect(rew.skippedReasons?._).toBe('untracked_conflict');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(readFileSync(b, 'utf8')).toBe('b1');
  });

  test('#5c a bound root retargeted (junction) during the shadow restore stops the legacy restore', async () => {
    const base = tempDir('usagii-pin-');
    const checkoutA = join(base, 'A');
    const checkoutB = join(base, 'B');
    mkdirSync(checkoutA);
    mkdirSync(checkoutB);
    const ws = join(base, 'ws');
    symlinkSync(checkoutA, ws, 'junction');
    writeFileSync(join(ws, 'a.txt'), 'a0');
    writeFileSync(join(ws, 'b.txt'), 'b0');
    writeFileSync(join(checkoutB, 'b.txt'), 'B-own');
    const { chat, priv } = makeChat(ws);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: ws,
      filePath: join(ws, 'a.txt'),
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: ws,
      filePath: join(ws, 'b.txt'),
    });
    writeFileSync(join(ws, 'b.txt'), 'b1');
    (
      priv.checkpointManager as unknown as {
        rewindToTurn: () => Promise<CheckpointRewindResult>;
      }
    ).rewindToTurn = async () => {
      // The workspace junction now points at another checkout.
      rmSync(ws, { recursive: false, force: true });
      symlinkSync(checkoutB, ws, 'junction');
      return {
        rewound: true,
        restoredFiles: ['a.txt'],
        removedFiles: [],
        skippedFiles: [],
        skippedReasons: {},
        rewoundTurnIds: [T1],
      };
    };
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(false);
    expect(readFileSync(join(checkoutB, 'b.txt'), 'utf8')).toBe('B-own');
    expect(readFileSync(join(checkoutA, 'b.txt'), 'utf8')).toBe('b1');
    // The shadow changes already made are still reported.
    expect(rew.restoredFiles).toEqual(['a.txt']);
    expect(rew.skippedReasons?.['b.txt']).toBe('worktree_changed');
  });

  test('#5b a shadow skip of a file named `_` is file-specific: legacy snapshots still restore', async () => {
    const root = tempDir('usagii-underscore-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(b, 'b1');
    (
      priv.checkpointManager as unknown as {
        rewindToTurn: () => Promise<CheckpointRewindResult>;
      }
    ).rewindToTurn = async () => ({
      rewound: false,
      restoredFiles: [],
      removedFiles: [],
      // A checkpointed file literally named `_` that is now a directory: not a refusal.
      skippedFiles: ['_'],
      skippedReasons: { _: 'now_a_directory' },
      rewoundTurnIds: [T1],
    });
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(false);
    expect(readFileSync(b, 'utf8')).toBe('b0');
    expect(rew.restoredFiles).toContain('b.txt');
    expect(rew.skippedFiles).toEqual(['_']);
    expect(rew.skippedReasons?._).toBe('now_a_directory');
  });

  test('#11 listCheckpointTurnIds merges both stores chronologically', async () => {
    const root = tempDir('usagii-list-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeChat(root);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    await sleep(5);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: a,
    });
    await sleep(5);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T3,
      worktreeRoot: root,
      filePath: a,
    });
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1, T2, T3]);
  });

  test('#12 symbol rewind refuses with worktree_mismatch when the caller worktree is not the checkpoint root', async () => {
    const root = tempDir('usagii-symbol-');
    mkdirSync(join(root, 'sub'));
    const other = tempDir('usagii-symbol-other-');
    writeFileSync(join(root, 'mod.ts'), 'export function f() { return 1; }\n');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'mod.ts'),
    });
    writeFileSync(join(root, 'mod.ts'), 'export function f() { return 2; }\n');

    const reply = await chat.handleCommand({
      v: 1,
      id: 'sym-1',
      type: 'turn.rewind.symbol',
      payload: {
        threadId: THREAD,
        turnId: T1,
        filePath: 'mod.ts',
        symbolName: 'f',
        worktreePath: other,
      },
    } as never);
    expect(reply).toMatchObject({
      type: 'turn.rewind.symbol.result',
      payload: { reverted: false, reason: 'worktree_mismatch' },
    });
    expect(readFileSync(join(root, 'mod.ts'), 'utf8')).toContain('return 2');

    const inside = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
      worktreePath: join(root, 'sub'),
    });
    expect(inside).toMatchObject({ reverted: true });
    expect(readFileSync(join(root, 'mod.ts'), 'utf8')).toContain('return 1');
  });
});

describe('PR #6 round 4: queued follow-ups vs rewinds (#7)', () => {
  test('a follow-up is not taken while a rewind holds the thread, and a thread_busy send is put back at the front and re-dispatched', async () => {
    const root = tempDir('usagii-queue-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, priv } = makeChat(root, { worker: stubWorker({ threadOps }) });
    const payload = (prompt: string) => ({
      threadId: THREAD,
      presetId: 'builder',
      route: 'fake',
      prompt,
    });
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'first',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload: payload('first') },
    });
    priv.turnQueue.enqueue({
      id: 'q2',
      threadId: THREAD,
      prompt: 'second',
      mode: 'queue',
      createdAt: 2,
      metadata: { payload: payload('second') },
    });

    // The thread itself is rewinding: nothing is taken from the queue.
    priv.rewindingThreads.add(THREAD);
    priv.dispatchNextQueuedTurn(THREAD);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1', 'q2']);
    expect(priv.deferredQueueThreads.has(THREAD)).toBe(true);
    priv.rewindingThreads.delete(THREAD);

    // Another thread's rewind holds the root: the send answers thread_busy -> restored in front.
    const sent: string[] = [];
    let busy = true;
    (
      chat as unknown as { handleCommand: (m: { payload: { prompt: string } }) => unknown }
    ).handleCommand = async (m) => {
      sent.push(m.payload.prompt);
      return busy
        ? { v: 1, id: 'x', type: 'error', payload: { code: 'thread_busy', message: 'busy' } }
        : { v: 1, id: 'x', type: 'thread.accepted', payload: {} };
    };
    priv.deferredQueueThreads.clear();
    priv.rewindingRoots.add('c:/elsewhere');
    priv.dispatchNextQueuedTurn(THREAD);
    await sleep(5);
    expect(sent).toEqual(['first']);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q1', 'q2']);
    // q1's durable mirror is kept while its send waits for admission (a restart then re-seeds it);
    // a thread_busy refusal leaves the row as is.
    const q1Ops = () =>
      threadOps
        .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
        .map(([m]) => m);
    expect(q1Ops()).toEqual(['putQueuedFollowup']);

    // Releasing the rewind re-dispatches the deferred follow-up, in order.
    busy = false;
    priv.rewindingRoots.clear();
    priv.endRewind(THREAD_B, []);
    await sleep(5);
    expect(sent).toEqual(['first', 'first']);
    expect(priv.turnQueue.list(THREAD).queue.map((q) => q.id)).toEqual(['q2']);
    // Admitted: only now is the durable row removed.
    expect(q1Ops()).toEqual(['putQueuedFollowup', 'deleteQueuedFollowup']);
  });

  test('a follow-up whose send is waiting for admission survives a restart; its re-dispatch reuses the command id', async () => {
    const root = tempDir('usagii-queue-restart-');
    const threadOps: Array<[string, unknown]> = [];
    const { chat, priv } = makeChat(root, { worker: stubWorker({ threadOps }) });
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'first',
      mode: 'queue',
      createdAt: 1,
      metadata: {
        payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'first' },
      },
    });
    const ids: string[] = [];
    let admit: (() => void) | undefined;
    (chat as unknown as { handleCommand: (m: { id: string }) => unknown }).handleCommand = (m) => {
      ids.push(m.id);
      return new Promise((resolve) => {
        admit = () => resolve({ v: 1, id: m.id, type: 'thread.accepted', payload: {} });
      });
    };
    priv.dispatchNextQueuedTurn(THREAD);
    await sleep(5);
    // "Engine stops" here: the send is waiting for admission and the durable row still exists.
    const ops = threadOps
      .filter(([, i]) => (i as { itemId?: string } | null)?.itemId === 'q1')
      .map(([m]) => m);
    expect(ops).toEqual(['putQueuedFollowup']);

    // A restarted engine re-seeds the row and dispatches it with the same command id, so an
    // admission that had already committed replays instead of starting a second turn.
    const second = makeChat(root, { worker: stubWorker({ threadOps: [] }) });
    second.priv.turnQueue.restore([
      {
        id: 'q1',
        threadId: THREAD,
        prompt: 'first',
        mode: 'queue',
        createdAt: 1,
        metadata: {
          payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'first' },
        },
      },
    ]);
    (second.chat as unknown as { handleCommand: (m: { id: string }) => unknown }).handleCommand =
      async (m) => {
        ids.push(m.id);
        return { v: 1, id: m.id, type: 'thread.accepted', payload: {} };
      };
    second.priv.dispatchNextQueuedTurn(THREAD);
    await sleep(5);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    admit?.();
  });

  test('TurnQueue.unshiftQueuedTurn restores an item at the front; its durable row is never dropped', () => {
    const puts: string[] = [];
    const deletes: string[] = [];
    const queue = new TurnQueue({
      put: (item) => puts.push(item.id),
      delete: (id) => deletes.push(id),
      clear: () => undefined,
    });
    queue.enqueue({ id: 'a', threadId: 't', prompt: 'a', mode: 'queue', createdAt: 1 });
    queue.enqueue({ id: 'b', threadId: 't', prompt: 'b', mode: 'queue', createdAt: 2 });
    const shifted = queue.shiftQueuedTurn('t');
    if (!shifted) throw new Error('expected an item');
    queue.unshiftQueuedTurn(shifted);
    queue.unshiftQueuedTurn(shifted);
    expect(queue.list('t').queue.map((q) => q.id)).toEqual(['a', 'b']);
    expect(puts).toEqual(['a', 'b']);
    expect(deletes).toEqual([]);
    const again = queue.shiftQueuedTurn('t');
    if (!again) throw new Error('expected an item');
    queue.settleQueuedTurn('t', again);
    expect(deletes).toEqual(['a']);
  });
});

describe('PR #6 round 4: WorktreeBroker write vs stop (#15)', () => {
  test('writeTextFile never writes when disposeAll or the RPC signal fires during onBeforeWrite', async () => {
    const root = tempDir('usagii-write-stop-');
    writeFileSync(join(root, 'a.txt'), 'old');
    let releaseHook: (() => void) | undefined;
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeWrite: () =>
        new Promise<void>((res) => {
          releaseHook = res;
        }),
    });
    const pending = broker.writeTextFile({ path: 'a.txt', content: 'new' });
    await sleep(10);
    await broker.disposeAll();
    releaseHook?.();
    await expect(pending).rejects.toMatchObject({ code: 'write_cancelled' });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('old');

    const ac = new AbortController();
    const pending2 = broker.writeTextFile({ path: 'a.txt', content: 'new' }, { signal: ac.signal });
    await sleep(10);
    ac.abort();
    releaseHook?.();
    await expect(pending2).rejects.toMatchObject({ code: 'write_cancelled' });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('old');
  });
});

describe('PR #6 review: symbol rewind stays inside the thread bound folder', () => {
  const SRC1 = 'export function f() { return 1; }\n';
  const SRC2 = 'export function f() { return 2; }\n';

  /** Checkpoint captured at `root` (e.g. the Git top level) for `rel`, then edited. */
  async function capturedEdit(priv: Priv, root: string, rel: string): Promise<string> {
    const file = join(root, rel);
    writeFileSync(file, SRC1);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: file,
    });
    writeFileSync(file, SRC2);
    return file;
  }

  test('a file of the checkpoint root outside the bound subfolder is refused, with or without worktreePath', async () => {
    const root = tempDir('usagii-symbol-bound-');
    const app = join(root, 'app');
    mkdirSync(app);
    const { chat, priv } = makeChat(root, { worker: stubWorker({ bindingRoot: app }) });
    const outside = await capturedEdit(priv, root, 'other.ts');

    const omitted = await chat.handleCommand({
      v: 1,
      id: 'sym-bound-1',
      type: 'turn.rewind.symbol',
      payload: { threadId: THREAD, turnId: T1, filePath: 'other.ts', symbolName: 'f' },
    } as never);
    expect(omitted).toMatchObject({
      type: 'turn.rewind.symbol.result',
      payload: { reverted: false, reason: 'worktree_mismatch' },
    });
    // worktreePath proves the checkout, not the folder: still refused.
    const withPath = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'other.ts',
      symbolName: 'f',
      worktreePath: app,
    });
    expect(withPath).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(outside, 'utf8')).toBe(SRC2);
  });

  test('a file inside the bound subfolder rewinds (worktreePath omitted)', async () => {
    const root = tempDir('usagii-symbol-bound-in-');
    const app = join(root, 'app');
    mkdirSync(app);
    const { chat, priv } = makeChat(root, { worker: stubWorker({ bindingRoot: app }) });
    const inside = await capturedEdit(priv, root, join('app', 'mod.ts'));
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'app/mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: true });
    expect(readFileSync(inside, 'utf8')).toBe(SRC1);
  });

  test('a directory link inside the bound folder cannot carry the target out of it', async () => {
    const root = tempDir('usagii-symbol-bound-link-');
    const app = join(root, 'app');
    const secret = join(root, 'secret');
    mkdirSync(app);
    mkdirSync(secret);
    symlinkSync(secret, join(app, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    const { chat, priv } = makeChat(root, { worker: stubWorker({ bindingRoot: app }) });
    const target = await capturedEdit(priv, root, join('secret', 'mod.ts'));
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'app/link/mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(target, 'utf8')).toBe(SRC2);
  });

  test('a failed binding read is refused, not treated as an unbound thread', async () => {
    const root = tempDir('usagii-symbol-binding-fail-');
    const failing = stubWorker();
    Object.assign(failing, {
      acpOp: async () => {
        throw new Error('worker unavailable');
      },
    });
    const { chat, priv } = makeChat(root, { worker: failing });
    const file = await capturedEdit(priv, root, 'mod.ts');
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(file, 'utf8')).toBe(SRC2);
  });

  test('with no known bound folder the symbol rewind is refused before any write', async () => {
    const root = tempDir('usagii-symbol-unbound-');
    const { chat, priv } = makeChat(root, { defaultWorktreeRoot: undefined });
    const file = await capturedEdit(priv, root, 'mod.ts');
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
    });
    expect(res).toMatchObject({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(file, 'utf8')).toBe(SRC2);
  });
});

describe('round 10: provisional legacy snapshots of brokered writes', () => {
  function hooksWithUncapturedShadow(root: string) {
    const record = { checkpointId: 'cp-1', kind: 'blobs' } as unknown as CheckpointRecord;
    const manager = {
      ensureCheckpoint: async () => record,
      capturePreEditDetailed: async () => ({ record, captured: false }),
      discardIfUnreleased: async () => true,
      markReleased: () => undefined,
    } as unknown as CheckpointManager;
    const { chat, priv } = makeChat(root, { checkpointManager: manager });
    return {
      chat,
      hooks: priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root }),
    };
  }

  test('a cancelled write removes the legacy snapshot it captured', async () => {
    const root = tempDir('usagii-r10-legacy-cancel-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const prep = await hooks.onBeforeWrite(join(root, 'a.txt'));
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    await prep.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(false);
  });

  test('a snapshot shared with a committed write survives the other write being cancelled', async () => {
    const root = tempDir('usagii-r10-legacy-shared-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const first = await hooks.onBeforeWrite(join(root, 'a.txt'));
    const second = await hooks.onBeforeWrite(join(root, 'a.txt'));
    first.commit?.();
    await second.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
  });

  test('a native edit released while a brokered write holds the snapshot keeps it after the broker cancels', async () => {
    const root = tempDir('usagii-r11-legacy-native-');
    const file = join(root, 'a.txt');
    writeFileSync(file, 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const brokered = await hooks.onBeforeWrite(file);
    const call = editCall('native-1', [file]);
    await hooks.onBeforeApprovedPermission(call);
    hooks.onApprovedPermissionReleased(call);
    await brokered.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
  });

  test('a cancelled write discards its own entry even if the path became a link to another captured file', async () => {
    if (process.platform === 'win32') return; // file symlinks need privileges on Windows
    const root = tempDir('usagii-r11-legacy-link-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const writeA = await hooks.onBeforeWrite(a);
    const writeB = await hooks.onBeforeWrite(b);
    writeB.commit?.();
    rmSync(a);
    symlinkSync(b, a);
    await writeA.cancel?.();
    const store = chat.getCheckpointStore() as unknown as {
      loadManifest(root: string, thread: string, turn: string): { files: Record<string, unknown> };
    };
    expect(Object.keys(store.loadManifest(root, THREAD, T1).files)).toEqual(['b.txt']);
  });

  test('cancelling one of two pending writes keeps the snapshot for the other', async () => {
    const root = tempDir('usagii-r10-legacy-two-');
    writeFileSync(join(root, 'a.txt'), 'a0');
    const { chat, hooks } = hooksWithUncapturedShadow(root);
    const first = await hooks.onBeforeWrite(join(root, 'a.txt'));
    const second = await hooks.onBeforeWrite(join(root, 'a.txt'));
    await first.cancel?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
    second.commit?.();
    expect(chat.getCheckpointStore().hasTurnCheckpoint(THREAD, T1, root)).toBe(true);
  });
});
