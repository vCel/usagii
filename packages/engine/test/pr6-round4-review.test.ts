import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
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
import { dirname, join, resolve } from 'node:path';
import { AcpAdapter } from '../src/acp/adapter';
import type { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { WorktreeBroker, type WritePreparation } from '../src/acp/worktree-broker';
import {
  type AcpApprovedPermissionCall,
  containedPermissionPaths,
} from '../src/adapters/acp/acp-adapter';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import { extractFileOutline, extractOutlineFallback } from '../src/context/ast-ledger';
import {
  type AsyncCheckpointStore,
  asAsyncCheckpointStore,
  type CheckpointRecord,
  type CheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { m0032CheckpointRewindSteps } from '../src/db/migrations/0032-checkpoint-rewind-steps';
import { MIGRATIONS } from '../src/db/migrations/index';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { CheckpointManager } from '../src/git/checkpoint-manager';
import { resolveEditorconfigEol } from '../src/git/line-endings';
import type { GitExecFn } from '../src/git/service';
import type { GitRoute } from '../src/git/which-git';
import { canonicalWorktreeKey } from '../src/git/worktree-key';
import { WorktreeManager } from '../src/git/worktree-manager';
import { MAX_PENDING_PER_THREAD, TurnQueue } from '../src/orchestrator/turn-queue';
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

function makeRepo(files: Record<string, string>): string {
  const repo = tempDir('usagii-r4-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return repo;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const nativeExec: GitExecFn = async (argv, options = {}) => {
  const proc = Bun.spawn([...argv], {
    stdin: options.stdin !== undefined ? new TextEncoder().encode(options.stdin) : 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, ...options.env },
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { exitCode, stdout, stderr };
};
const nativeRoute = (root: string): GitRoute => ({ env: 'windows', command: ['git', '-C', root] });

function freshStore(): CheckpointStore {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  return createCheckpointStore(db);
}

function managerOverAsync(store: AsyncCheckpointStore): CheckpointManager {
  return new CheckpointManager({
    store,
    execGit: nativeExec,
    resolveRoute: nativeRoute,
    log: () => undefined,
  });
}

function managerOver(store: CheckpointStore): CheckpointManager {
  return managerOverAsync(asAsyncCheckpointStore(store));
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222221';
const T2 = '22222222-2222-4222-8222-222222222222';
const T3 = '22222222-2222-4222-8222-222222222223';

function stubWorker(
  opts: { bindingRoot?: string; turn?: (method: string) => Promise<unknown> } = {},
): SqliteWorkerClient {
  return {
    acpOp: async (method: string) =>
      method === 'getThreadWorktree' && opts.bindingRoot
        ? { threadId: THREAD, rootPath: opts.bindingRoot, distro: null }
        : null,
    threadOp: async () => null,
    contextOp: async () => null,
    providerOp: async () => [],
    turn: opts.turn ?? (async () => null),
  } as unknown as SqliteWorkerClient;
}

interface Priv {
  checkpointManager: CheckpointManager;
  checkpointStore: TurnCheckpointStore;
  turnQueue: TurnQueue;
  deferredQueueThreads: Set<string>;
  buildCheckpointHooks(input: { threadId: string; turnId: string; worktreeRoot: string }): {
    onBeforeWrite(path: string): Promise<WritePreparation>;
    onBeforeApprovedPermission(call: AcpApprovedPermissionCall): Promise<void>;
    onApprovedPermissionReleased(call: AcpApprovedPermissionCall): void;
    onApprovedPermissionCancelled(call: AcpApprovedPermissionCall): Promise<void>;
  };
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

describe('round 4: provisional checkpoints until the mutation commits', () => {
  test('WorktreeBroker commits the preparation only after the write, and cancels it on a stop', async () => {
    const root = tempDir('usagii-r4-prep-');
    writeFileSync(join(root, 'a.txt'), 'old');
    const log: string[] = [];
    let gate: Promise<void> = Promise.resolve();
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeWrite: async () => {
        log.push('prepare');
        await gate;
        return {
          commit: () => log.push(`commit:${readFileSync(join(root, 'a.txt'), 'utf8')}`),
          cancel: async () => {
            log.push('cancel');
          },
        };
      },
    });
    await broker.writeTextFile({ path: 'a.txt', content: 'new' });
    // Committed after the write was performed.
    expect(log).toEqual(['prepare', 'commit:new']);

    log.length = 0;
    let open: () => void = () => {};
    gate = new Promise<void>((r) => {
      open = r;
    });
    const ac = new AbortController();
    const pending = broker.writeTextFile(
      { path: 'a.txt', content: 'newer' },
      { signal: ac.signal },
    );
    await sleep(5);
    ac.abort();
    open();
    await expect(pending).rejects.toMatchObject({ code: 'write_cancelled' });
    expect(log).toEqual(['prepare', 'cancel']);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('new');
  });

  test('DurableChatService hooks: a cancelled write discards only an unshared provisional checkpoint', async () => {
    const root = tempDir('usagii-r4-hooks-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { priv } = makeChat(root);
    const manager = priv.checkpointManager;

    // Lone cancelled write: nothing was mutated, so the checkpoint is dropped.
    const h1 = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    const p1 = await h1.onBeforeWrite(a);
    await p1.cancel?.();
    expect(await manager.getCheckpoint(THREAD, T1)).toBeNull();

    // One write committed, a concurrent one cancelled: the baseline is kept.
    const h2 = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T2, worktreeRoot: root });
    const pa = await h2.onBeforeWrite(a);
    const pb = await h2.onBeforeWrite(b);
    pa.commit?.();
    await pb.cancel?.();
    expect(await manager.getCheckpoint(THREAD, T2)).not.toBeNull();

    // A cancelled write while a native request of the turn is still pending keeps it; the
    // request's own cancel then drops it.
    const h3 = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T3, worktreeRoot: root });
    await h3.onBeforeApprovedPermission(editCall('n1', [a]));
    const p3 = await h3.onBeforeWrite(b);
    await p3.cancel?.();
    expect(await manager.getCheckpoint(THREAD, T3)).not.toBeNull();
    await h3.onApprovedPermissionCancelled(editCall('n1', [a]));
    expect(await manager.getCheckpoint(THREAD, T3)).toBeNull();
  });

  test('native permissions capture the named files for Git checkpoints too (an ignored file is restorable)', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'secret.env\n' });
    writeFileSync(join(repo, 'secret.env'), 'S0');
    const { chat, priv } = makeChat(repo, { checkpointManager: managerOver(freshStore()) });
    const hooks = priv.buildCheckpointHooks({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    const call = editCall('c1', [join(repo, 'secret.env')]);
    await hooks.onBeforeApprovedPermission(call);
    hooks.onApprovedPermissionReleased(call);
    const cp = (await priv.checkpointManager.getCheckpoint(THREAD, T1)) as CheckpointRecord;
    expect(cp.kind).toBe('git');
    const blobs = await priv.checkpointManager.listCheckpointBlobs(cp.checkpointId);
    expect(blobs.map((x) => [x.relPath, x.source])).toContainEqual(['secret.env', 'touched']);
    writeFileSync(join(repo, 'secret.env'), 'S1');
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, 'secret.env'), 'utf8')).toBe('S0');
  });

  test('AcpAdapter commits the release synchronously (a pending release promise never delays the reply)', async () => {
    const root = tempDir('usagii-r4-adapter-');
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
    const launch: LaunchResolution = {
      ...base,
      manifest: { ...base.manifest, harnessId: 'opencode' },
    };
    const order: string[] = [];
    const adapter = new AcpAdapter({
      launch,
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-r4',
      approvals: {
        requestApproval: async () => ({ decision: 'allow_once', reason: 'user_decision' }),
        cancelAllPending: () => undefined,
      } as unknown as ApprovalPolicyEngine,
      onBeforeApprovedPermission: async () => {
        await sleep(5);
        order.push('prepared');
      },
      onApprovedPermissionReleased: (() => {
        order.push('released');
        return new Promise<void>(() => {});
      }) as unknown as (call: AcpApprovedPermissionCall) => void,
    });
    const callback = (
      adapter as unknown as {
        handleClientCallback: (m: string, p: unknown, s: AbortSignal) => Promise<unknown>;
      }
    ).handleClientCallback.bind(adapter);
    const reply = await callback(
      'session/request_permission',
      {
        sessionId: 's',
        toolCall: { toolCallId: 'call-1', title: 'Edit file', kind: 'edit' },
        options: [{ optionId: 'allow', kind: 'allow_once' }],
      },
      new AbortController().signal,
    );
    expect(reply).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(order).toEqual(['prepared', 'released']);
    await adapter.dispose();
  });
});

describe('round 4: exact native permission paths', () => {
  test('names are kept verbatim; names the host cannot represent are dropped', () => {
    const root = tempDir('usagii-r4-exact-');
    const paths = containedPermissionPaths(root, {
      rawInput: { paths: ['plain.txt', 'trail.txt '] },
    });
    if (process.platform === 'win32') {
      // NTFS would alias `trail.txt ` to `trail.txt`: refused instead of rewritten.
      expect(paths).toEqual([join(root, 'plain.txt')]);
    } else {
      expect(paths).toEqual([join(root, 'plain.txt'), join(root, 'trail.txt ')]);
    }
  });
});

describe('round 4: ast-ledger Python fallback spans', () => {
  test('offsets only when indentation provably bounds the symbol', () => {
    const src = [
      'def plain(a):',
      '    return a',
      '',
      '@decorated',
      'def deco(a):',
      '    return a',
      '',
      'def doc():',
      '    """Doc',
      'dedented docstring line',
      '    """',
      '    return 1',
      '',
      'def multi(',
      '    a,',
      '):',
      '    return a',
      '',
      'def commented():',
      '    x = 1',
      '# dedented comment inside the body',
      '    return x',
      '',
    ].join('\n');
    const byName = new Map(extractOutlineFallback('m.py', src).map((s) => [s.name, s]));
    const plain = byName.get('plain');
    expect(plain?.startIndex).toBe(0);
    expect(src.slice(plain?.startIndex, plain?.endIndex)).toBe('def plain(a):\n    return a');
    for (const name of ['deco', 'doc', 'multi', 'commented']) {
      const sym = byName.get(name);
      expect(sym).toBeDefined();
      // The line range still feeds the working set.
      expect(sym?.startLine).toBeGreaterThan(0);
      expect(sym?.startIndex).toBeUndefined();
      expect(sym?.endIndex).toBeUndefined();
    }
  });
});

describe('round 4: CheckpointManager rewinds', () => {
  test('rewindSymbol treats `function` and `function_binding` as one kind', async () => {
    const root = tempDir('usagii-r4-kind-');
    const file = join(root, 'mod.ts');
    writeFileSync(
      file,
      'export const Foo = () => {\n  return 1;\n};\nexport function Bar() {\n  return 1;\n}\n',
    );
    const store = freshStore();
    const manager = managerOver(store);
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: file,
    });
    writeFileSync(
      file,
      'export const Foo = () => {\n  return 2;\n};\nexport function Bar() {\n  return 2;\n}\n',
    );
    const foo = await manager.rewindSymbol(THREAD, T1, 'mod.ts', 'Foo', { kind: 'function' });
    expect(foo).toMatchObject({ reverted: true });
    const bar = await manager.rewindSymbol(THREAD, T1, 'mod.ts', 'Bar', {
      kind: 'function_binding',
    });
    expect(bar).toMatchObject({ reverted: true });
    expect(readFileSync(file, 'utf8')).not.toContain('return 2');
  });

  test('a pending path with an unknown outcome is never replayed (conflict) unless already restored', async () => {
    const root = tempDir('usagii-r4-pending-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const store = freshStore();
    const manager = managerOver(store);
    const cp = (await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    })) as CheckpointRecord;
    writeFileSync(a, 'a1');
    // An earlier attempt crashed after marking a.txt pending.
    store.beginRewindAttempt({
      checkpointId: cp.checkpointId,
      downstreamCheckpointIds: [cp.checkpointId],
      targetTurnId: T1,
    });
    store.markRewindPathsPending({
      checkpointId: cp.checkpointId,
      relPaths: ['a.txt'],
      pending: true,
    });

    const first = await manager.rewindToTurn(THREAD, T1);
    expect(first.rewound).toBe(false);
    expect(first.skippedReasons._).toBe('rewind_attempt_reset');
    expect(first.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })).toBeNull();

    // Next rewind runs fresh and restores a.txt.
    const second = await manager.rewindToTurn(THREAD, T1);
    expect(second.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })).toBeNull();
  });

  test('a pending tree restore with an unknown outcome resets the attempt (no writes) unless the tree already matches', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const store = freshStore();
    const manager = managerOver(store);
    const cp = (await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    })) as CheckpointRecord;
    expect(cp.kind).toBe('git');
    writeFileSync(join(repo, 'a.txt'), 'a1\n');
    store.beginRewindAttempt({
      checkpointId: cp.checkpointId,
      downstreamCheckpointIds: [cp.checkpointId],
      targetTurnId: T1,
    });
    store.markRewindTreePending({ checkpointId: cp.checkpointId, pending: true });

    const refusedRun = await manager.rewindToTurn(THREAD, T1);
    expect(refusedRun.rewound).toBe(false);
    expect(refusedRun.skippedReasons._).toBe('rewind_attempt_reset');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a1\n');
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })).toBeNull();

    const ok = await manager.rewindToTurn(THREAD, T1);
    expect(ok.rewound).toBe(true);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a0\n');
  });

  test('a failed progress clear during auto-reset returns rewind_attempt_reset_failed and changes nothing', async () => {
    const root = tempDir('usagii-r4-reset-fail-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const store = freshStore();
    const failingAsyncStore = {
      ...asAsyncCheckpointStore(store),
      clearRewindProgress: async () => {
        throw new Error('disk full');
      },
    };
    const manager = new CheckpointManager({
      store: failingAsyncStore,
      execGit: nativeExec,
      resolveRoute: nativeRoute,
      log: () => undefined,
    });
    const cp = (await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    })) as CheckpointRecord;
    writeFileSync(a, 'a1');
    store.beginRewindAttempt({
      checkpointId: cp.checkpointId,
      downstreamCheckpointIds: [cp.checkpointId],
      targetTurnId: T1,
    });
    store.markRewindPathsPending({
      checkpointId: cp.checkpointId,
      relPaths: ['a.txt'],
      pending: true,
    });

    const res = await manager.rewindToTurn(THREAD, T1);
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons._).toBe('rewind_attempt_reset_failed');
    expect(res.skippedFiles).toEqual([]);
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })).not.toBeNull();
  });

  test('an unfinished attempt is bound to its target turn; another target resets it without writing', async () => {
    const root = tempDir('usagii-r4-target-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    const store = freshStore();
    const manager = managerOver(store);
    for (const f of [a, b]) {
      await manager.capturePreEdit({
        threadId: THREAD,
        turnId: T1,
        worktreeRoot: root,
        filePath: f,
      });
    }
    writeFileSync(a, 'a1');
    mkdirSync(b); // the turn-created file is now a directory: the attempt stays unfinished
    const first = await manager.rewindToTurn(THREAD, T1, {
      deferCompletion: true,
      targetTurnId: T1,
    });
    expect(first.rewound).toBe(false);
    expect(readFileSync(a, 'utf8')).toBe('a0');

    const other = await manager.rewindToTurn(THREAD, T1, { targetTurnId: T2 });
    expect(other.rewound).toBe(false);
    expect(other.skippedReasons._).toBe('rewind_attempt_reset');
    expect(other.skippedFiles).toEqual(['a.txt']);

    rmSync(b, { recursive: true });
    const again = await manager.rewindToTurn(THREAD, T1, { targetTurnId: T2 });
    expect(again.rewound).toBe(true);
  });

  test('a first-touch blob survives a turn that removed its ignore rule (target and later turns)', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'secret.env\nlater.env\n' });
    writeFileSync(join(repo, 'secret.env'), 'S0');
    writeFileSync(join(repo, 'later.env'), 'L0');
    const store = freshStore();
    const manager = managerOver(store);
    const cp1 = await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: join(repo, 'secret.env'),
    });
    expect(cp1?.untrackedComplete).toBe(true);
    writeFileSync(join(repo, 'secret.env'), 'S1');
    // Turn 2 (checkpoint taken first) drops both ignore rules, then edits later.env.
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: repo,
      filePath: join(repo, '.gitignore'),
    });
    writeFileSync(join(repo, '.gitignore'), '');
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: repo,
      filePath: join(repo, 'later.env'),
    });
    writeFileSync(join(repo, 'later.env'), 'L1');

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('secret.env\nlater.env\n');
    expect(readFileSync(join(repo, 'secret.env'), 'utf8')).toBe('S0');
    expect(readFileSync(join(repo, 'later.env'), 'utf8')).toBe('L0');
  });

  test.skipIf(process.platform === 'win32')(
    'restoring under a missing directory keeps a literal leading backslash in a POSIX name',
    async () => {
      const root = tempDir('usagii-r4-bs-');
      mkdirSync(join(root, 'dir'));
      const file = join(root, 'dir', '\\lead.txt');
      writeFileSync(file, 'v0');
      const store = freshStore();
      const manager = managerOver(store);
      await manager.capturePreEdit({
        threadId: THREAD,
        turnId: T1,
        worktreeRoot: root,
        filePath: file,
      });
      rmSync(join(root, 'dir'), { recursive: true });
      const rew = await manager.rewindToTurn(THREAD, T1);
      expect(rew.rewound).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe('v0');
      expect(existsSync(join(root, 'dir', 'lead.txt'))).toBe(false);
    },
  );
});

describe('round 4: DurableChatService rewind durability', () => {
  test('legacy progress of a mixed rewind survives a restart; a retry never rewrites finished paths', async () => {
    const root = tempDir('usagii-r4-restart-');
    const a = join(root, 'a.txt');
    const c = join(root, 'c.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    writeFileSync(c, 'c0');
    const store = freshStore();
    const first = makeChat(root, { checkpointManager: managerOver(store) });
    await first.priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: c,
    });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: d,
    });
    writeFileSync(a, 'a1');
    writeFileSync(c, 'c1');
    mkdirSync(d);
    const partial = await first.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(partial.rewound).toBe(false);
    expect(readFileSync(c, 'utf8')).toBe('c0');

    // "Restart": fresh service and manager over the same durable store.
    writeFileSync(a, 'a-user');
    writeFileSync(c, 'c-user');
    rmSync(d, { recursive: true });
    const second = makeChat(root, { checkpointManager: managerOver(store) });
    const done = await second.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(done.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect(readFileSync(c, 'utf8')).toBe('c-user');
  });

  test('an unfinished legacy rewind in a descendant root still blocks parent admission after a restart', async () => {
    const outer = tempDir('usagii-r4-legacy-desc-');
    const repo = join(outer, 'repo');
    const sub = join(repo, 'sub');
    const other = join(outer, 'other');
    const fallback = join(outer, 'default');
    for (const dir of [sub, other, fallback]) mkdirSync(dir, { recursive: true });
    const legacyRewindRootsPath = join(outer, 'profile', 'legacy-rewind-roots.json');
    const d = join(sub, 'd.txt');
    const first = makeChat(fallback, { legacyRewindRootsPath });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: sub,
      filePath: d,
    });
    // A directory where the snapshot expects no file makes the legacy restore skip: partial.
    mkdirSync(d);
    const partial = first.chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: sub });
    expect(partial.rewound).toBe(false);
    expect(first.priv.checkpointStore.hasOpenRewindAttempt(sub)).toBe(true);

    // "Restart": a fresh service has no in-memory legacy roots, only the persisted index.
    const second = makeChat(fallback, { legacyRewindRootsPath });
    const blocking = (
      second.chat as unknown as {
        isDurableRewindBlocking(
          threadId: string | undefined,
          rootKey: string | undefined,
          worktreeRoot?: string,
        ): Promise<boolean>;
      }
    ).isDurableRewindBlocking.bind(second.chat);
    const OTHER_THREAD = '33333333-3333-4333-8333-333333333333';
    expect(await blocking(OTHER_THREAD, canonicalWorktreeKey(repo), repo)).toBe(true);
    expect(await blocking(OTHER_THREAD, canonicalWorktreeKey(other), other)).toBe(false);
  });

  test('an unreadable legacy rewind index is never treated as empty: admission and legacy rewinds fail closed until it loads', async () => {
    const outer = tempDir('usagii-r4-legacy-corrupt-');
    const repo = join(outer, 'repo');
    const fallback = join(outer, 'default');
    for (const dir of [repo, fallback]) mkdirSync(dir, { recursive: true });
    const legacyRewindRootsPath = join(outer, 'profile', 'legacy-rewind-roots.json');
    mkdirSync(dirname(legacyRewindRootsPath), { recursive: true });
    writeFileSync(legacyRewindRootsPath, '["C:/half-writ');
    const a = join(repo, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeChat(fallback, { legacyRewindRootsPath });
    const blocking = (
      chat as unknown as {
        isDurableRewindBlocking(
          threadId: string | undefined,
          rootKey: string | undefined,
          worktreeRoot?: string,
        ): Promise<boolean>;
      }
    ).isDurableRewindBlocking.bind(chat);
    const OTHER_THREAD = '33333333-3333-4333-8333-333333333333';
    expect(await blocking(OTHER_THREAD, canonicalWorktreeKey(repo), repo)).toBe(true);

    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: a,
    });
    writeFileSync(a, 'a1');
    const refused = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(refused.rewound).toBe(false);
    expect(refused.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    // The unknown inventory is never overwritten.
    expect(readFileSync(legacyRewindRootsPath, 'utf8')).toBe('["C:/half-writ');

    // Recovered (the file is removed): admission reloads it and opens again.
    rmSync(legacyRewindRootsPath);
    expect(await blocking(OTHER_THREAD, canonicalWorktreeKey(repo), repo)).toBe(false);
  });

  test('a legacy rewind whose root registration cannot be written restores nothing, and a retry registers again', () => {
    const outer = tempDir('usagii-r4-legacy-regfail-');
    const repo = join(outer, 'repo');
    const fallback = join(outer, 'default');
    for (const dir of [repo, fallback]) mkdirSync(dir, { recursive: true });
    // The index's parent is a file, so the registration write fails.
    const blocker = join(outer, 'profile');
    writeFileSync(blocker, 'not a directory');
    const legacyRewindRootsPath = join(blocker, 'legacy-rewind-roots.json');
    const a = join(repo, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeChat(fallback, { legacyRewindRootsPath });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: a,
    });
    writeFileSync(a, 'a1');

    const refused = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(refused.rewound).toBe(false);
    expect(refused.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(priv.checkpointStore.hasOpenRewindAttempt(repo)).toBe(false);
    const single = chat.rewindTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(single.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');

    // Once the index is writable, the retry persists the registration again and rewinds.
    rmSync(blocker);
    const done = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(done.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('a legacy rewind reloads an inventory that was unreadable at startup once it is repaired', () => {
    const outer = tempDir('usagii-r4-legacy-reload-');
    const repo = join(outer, 'repo');
    const fallback = join(outer, 'default');
    for (const dir of [repo, fallback]) mkdirSync(dir, { recursive: true });
    const legacyRewindRootsPath = join(outer, 'legacy-rewind-roots.json');
    writeFileSync(legacyRewindRootsPath, '["C:/half-writ');
    const a = join(repo, 'a.txt');
    writeFileSync(a, 'a0');
    const { chat, priv } = makeChat(fallback, { legacyRewindRootsPath });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: a,
    });
    writeFileSync(a, 'a1');

    // Still corrupt: registration is refused and nothing is restored or overwritten.
    const refused = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(refused.skippedReasons?._).toBe('rewind_registration_failed');
    expect(readFileSync(a, 'utf8')).toBe('a1');
    expect(readFileSync(legacyRewindRootsPath, 'utf8')).toBe('["C:/half-writ');

    // Repaired without any admission check in between: the rewind reloads it and proceeds.
    writeFileSync(legacyRewindRootsPath, '[]');
    const done = chat.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(done.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('a failed durable completion reports rewound:false, keeps progress, and a retry only completes', async () => {
    const root = tempDir('usagii-r4-complete-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const store = freshStore();
    const base = asAsyncCheckpointStore(store);
    let failMark = true;
    const flaky: AsyncCheckpointStore = {
      ...base,
      markRewound: async (input) => {
        if (failMark) {
          failMark = false;
          throw new Error('disk full');
        }
        return base.markRewound(input);
      },
    };
    const manager = managerOverAsync(flaky);
    const { chat } = makeChat(root, { checkpointManager: manager });
    await manager.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: a });
    writeFileSync(a, 'a1');

    const first = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(first.rewound).toBe(false);
    expect(first.skippedReasons?._).toBe('completion_failed');
    expect(first.skippedFiles).toEqual([]);
    expect(readFileSync(a, 'utf8')).toBe('a0');
    expect((await manager.getCheckpoint(THREAD, T1))?.rewoundAt).toBeNull();

    writeFileSync(a, 'a-user');
    const retry = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(retry.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect((await manager.getCheckpoint(THREAD, T1))?.rewoundAt).not.toBeNull();
  });

  test('legacy snapshots of a distinct nested checkout are never merged into the outer rewind', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const nested = join(repo, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q', '-b', 'main');
    writeFileSync(join(nested, 'x.txt'), 'x0');
    const { chat, priv } = makeChat(repo, {
      worker: stubWorker({ bindingRoot: nested }),
      checkpointManager: managerOver(freshStore()),
    });
    const cp = await priv.checkpointManager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp?.kind).toBe('git');
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: nested,
      filePath: join(nested, 'x.txt'),
    });
    writeFileSync(join(nested, 'x.txt'), 'x1');
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(rew.restoredFiles).not.toContain('nested/x.txt');
    expect(readFileSync(join(nested, 'x.txt'), 'utf8')).toBe('x1');
  });

  test('symbol rewind: a nested checkout inside the root is a mismatch', async () => {
    const root = tempDir('usagii-r4-sym-nested-');
    writeFileSync(join(root, 'mod.ts'), 'export function f() { return 1; }\n');
    const nested = join(root, 'nested');
    mkdirSync(nested);
    git(nested, 'init', '-q', '-b', 'main');
    const { chat, priv } = makeChat(root);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: join(root, 'mod.ts'),
    });
    writeFileSync(join(root, 'mod.ts'), 'export function f() { return 2; }\n');
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
      worktreePath: nested,
    });
    expect(res).toEqual({ reverted: false, reason: 'worktree_mismatch' });
    expect(readFileSync(join(root, 'mod.ts'), 'utf8')).toContain('return 2');
  });

  test('symbol rewind: a Linux-form worktreePath is read in the checkpoint distro', async () => {
    const root = tempDir('usagii-r4-sym-wsl-');
    const unc = '\\\\wsl.localhost\\Ubuntu\\home\\u\\repo';
    const seen: string[] = [];
    const stub = {
      getCheckpoint: async () => ({ worktreeRoot: unc }) as CheckpointRecord,
      probeGitTopLevel: async (p: string) => {
        seen.push(p);
        return { state: 'repo', top: unc };
      },
      rewindSymbol: async () => ({
        reverted: true,
        filePath: 'mod.ts',
        symbolName: 'f',
        startLine: 1,
        endLine: 1,
        unchanged: false,
      }),
    } as unknown as CheckpointManager;
    // The thread is bound to the repo in its Linux spelling (the file must lie in that folder).
    const { chat } = makeChat(root, {
      checkpointManager: stub,
      worker: stubWorker({ bindingRoot: '/home/u/repo' }),
    });
    const res = await chat.rewindThreadSymbol({
      threadId: THREAD,
      turnId: T1,
      filePath: 'mod.ts',
      symbolName: 'f',
      worktreePath: '/home/u/repo/sub',
    });
    expect(res).toMatchObject({ reverted: true });
    expect(seen).toContain('\\\\wsl.localhost\\Ubuntu\\home\\u\\repo\\sub');
  });

  test('a legacy turn whose shadow row is rewound is no longer listed; legacy-only turns are', async () => {
    const root = tempDir('usagii-r4-list-');
    const a = join(root, 'a.txt');
    const b = join(root, 'b.txt');
    writeFileSync(a, 'a0');
    writeFileSync(b, 'b0');
    const { chat, priv } = makeChat(root);
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: b,
    });
    await sleep(5);
    await priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: a,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: root,
      filePath: b,
    });
    writeFileSync(a, 'a1');
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1, T2]);
    const rew = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T2 });
    expect(rew.rewound).toBe(true);
    expect(await chat.listCheckpointTurnIds(THREAD)).toEqual([T1]);
  });

  test('a launch that fails in startTurn resumes follow-ups deferred meanwhile', async () => {
    const root = tempDir('usagii-r4-resume-');
    const turnCalls: string[] = [];
    const worker = stubWorker({
      turn: async (method) => {
        turnCalls.push(method);
        if (method === 'startTurn') throw new Error('worker down');
        return null;
      },
    });
    const { chat, priv } = makeChat(root, { worker });
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'follow-up' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'follow-up',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    priv.deferredQueueThreads.add(THREAD);
    const reply = await chat.handleCommand({
      v: 1,
      id: 'cmd-1',
      type: 'thread.send',
      payload: { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'hi' },
    } as never);
    expect(reply.type).toBe('error');
    for (let i = 0; i < 50 && turnCalls.length < 2; i += 1) await sleep(5);
    expect(turnCalls).toEqual(['startTurn', 'startTurn']);
    expect(priv.deferredQueueThreads.has(THREAD)).toBe(false);
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });
});

describe('round 4: legacy-only rewind progress (TurnCheckpointStore)', () => {
  test('progress survives a restart, binds the target, and skips finished paths', () => {
    const root = tempDir('usagii-r4-legacy-');
    const a = join(root, 'a.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    const store = new TurnCheckpointStore();
    store.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: a });
    store.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: d });
    store.capturePreEdit({ threadId: THREAD, turnId: T2, worktreeRoot: root, filePath: a });
    writeFileSync(a, 'a1');
    mkdirSync(d);
    const first = store.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(first.rewound).toBe(false);
    expect(readFileSync(a, 'utf8')).toBe('a0');

    writeFileSync(a, 'a-user');
    rmSync(d, { recursive: true });
    const restarted = new TurnCheckpointStore();
    const other = restarted.rewindFromTurn({ threadId: THREAD, turnId: T2, worktreeRoot: root });
    expect(other.rewound).toBe(false);
    expect(other.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(other.skippedFiles).toEqual(['a.txt']);
    expect(readFileSync(a, 'utf8')).toBe('a-user');

    // Attempt was reset: the next rewind runs fresh and restores from T2.
    const fresh = restarted.rewindFromTurn({ threadId: THREAD, turnId: T2, worktreeRoot: root });
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });
});

describe('round 8: legacy-only rewind progress is bound to its checkpoint range', () => {
  test('a retry over the same range skips finished paths; a range that gained a turn resets', async () => {
    const root = tempDir('usagii-r8-legacy-');
    const a = join(root, 'a.txt');
    const d = join(root, 'd.txt');
    writeFileSync(a, 'a0');
    const store = new TurnCheckpointStore();
    store.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: a });
    store.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: d });
    writeFileSync(a, 'a1');
    mkdirSync(d);
    const first = store.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(first.rewound).toBe(false);
    expect(readFileSync(a, 'utf8')).toBe('a0');

    // Same range: the finished path is skipped (never rewritten), the obstructed one still fails.
    writeFileSync(a, 'a-user');
    const same = store.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(same.rewound).toBe(false);
    expect(same.skippedReasons?._).toBeUndefined();
    expect(readFileSync(a, 'utf8')).toBe('a-user');

    // A later turn edits the finished path: the range changed, so the attempt resets unwritten.
    // Manifests sort by creation time; keep T2 strictly later than T1.
    await sleep(5);
    writeFileSync(a, 'a-before-t2');
    store.capturePreEdit({ threadId: THREAD, turnId: T2, worktreeRoot: root, filePath: a });
    writeFileSync(a, 'a-t2');
    rmSync(d, { recursive: true });
    const grown = store.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(grown.rewound).toBe(false);
    expect(grown.skippedReasons?._).toBe('rewind_attempt_reset');
    expect(readFileSync(a, 'utf8')).toBe('a-t2');

    // The fresh attempt undoes T2's edit too.
    const fresh = store.rewindFromTurn({ threadId: THREAD, turnId: T1, worktreeRoot: root });
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });
});

describe('round 4: TurnQueue in-flight follow-ups', () => {
  test('a shifted follow-up keeps its slot until settled; a thread_busy unshift adds none', () => {
    const queue = new TurnQueue();
    const item = (id: string) => ({
      id,
      threadId: 't',
      prompt: id,
      mode: 'queue' as const,
      createdAt: 1,
    });
    for (let i = 0; i < MAX_PENDING_PER_THREAD; i += 1) {
      expect(queue.enqueue(item(`i${i}`)).accepted).toBe(true);
    }
    const shifted = queue.shiftQueuedTurn('t');
    if (!shifted) throw new Error('expected an item');
    // In flight: still counts against the cap.
    expect(queue.enqueue(item('extra')).accepted).toBe(false);
    queue.unshiftQueuedTurn(shifted);
    expect(queue.list('t').queue).toHaveLength(MAX_PENDING_PER_THREAD);
    expect(queue.enqueue(item('extra')).accepted).toBe(false);

    const again = queue.shiftQueuedTurn('t');
    if (!again) throw new Error('expected an item');
    queue.settleQueuedTurn('t', again);
    expect(queue.enqueue(item('extra')).accepted).toBe(true);
  });
});

describe('round 4: WSL worktree keys', () => {
  test('equivalent spellings within a distro share a key; distro and Linux case are kept apart', () => {
    const k = canonicalWorktreeKey('\\\\wsl$\\Ubuntu\\home\\u\\repo');
    expect(canonicalWorktreeKey('\\\\wsl.localhost\\Ubuntu\\home\\u\\.\\repo\\')).toBe(k);
    expect(canonicalWorktreeKey('\\\\wsl.localhost\\Ubuntu\\home\\u\\x\\..\\repo')).toBe(k);
    expect(canonicalWorktreeKey('\\\\wsl.localhost\\Ubuntu\\home\\u\\Repo')).not.toBe(k);
    expect(canonicalWorktreeKey('\\\\wsl.localhost\\Debian\\home\\u\\repo')).not.toBe(k);
  });
});

// The nested-binding case needs the tree-sitter grammar (the line fallback reports no `function_binding`).
const hasBindingParser = (
  await extractFileOutline('probe.ts', 'const Foo = () => 1;\n', { includeFunctionBindings: true })
).some((s) => s.kind === 'function_binding');

describe('round 6: review fixes', () => {
  test.skipIf(!hasBindingParser)(
    'rewindSymbol refuses when the kind filter selects a binding nested in a same-name declaration',
    async () => {
      const root = tempDir('usagii-r6-nested-');
      const file = join(root, 'mod.ts');
      writeFileSync(file, 'function Foo() {\n  const Foo = () => 1;\n  return Foo();\n}\n');
      const store = freshStore();
      const manager = managerOver(store);
      await manager.capturePreEdit({
        threadId: THREAD,
        turnId: T1,
        worktreeRoot: root,
        filePath: file,
      });
      const current = 'const Foo = () => {\n  const Foo = () => 2;\n  return Foo();\n};\n';
      writeFileSync(file, current);
      const res = await manager.rewindSymbol(THREAD, T1, 'mod.ts', 'Foo', {
        kind: 'function_binding',
      });
      expect(res).toMatchObject({ reverted: false, reason: 'symbol_ambiguous' });
      expect(readFileSync(file, 'utf8')).toBe(current);
    },
  );

  test('WorktreeBroker.disposeAll waits for a release that already unregistered its terminal', async () => {
    const root = tempDir('usagii-r6-release-');
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      baseEnv: process.env,
    });
    // A fake child (terminal spawning is Windows/WSL-only) that exits 50 ms after being killed.
    const proc = new EventEmitter() as EventEmitter & {
      pid: undefined;
      exitCode: number | null;
      kill: () => boolean;
    };
    proc.pid = undefined;
    proc.exitCode = null;
    proc.kill = () => {
      setTimeout(() => {
        proc.exitCode = 137;
        proc.emit('exit', 137, null);
      }, 50);
      return true;
    };
    const terminalId = 'term-1';
    (broker as unknown as { terminals: Map<string, unknown> }).terminals.set(terminalId, {
      id: terminalId,
      command: 'fake',
      args: [],
      proc,
      job: null,
      chunks: [],
      totalBytes: 0,
      truncated: false,
      exitCode: null,
      signal: null,
      exited: new Promise(() => undefined),
    });
    let releaseDone = false;
    const release = broker.terminalRelease(terminalId).then(() => {
      releaseDone = true;
    });
    await broker.disposeAll();
    expect(releaseDone).toBe(true);
    expect(broker.survivingTerminalCount).toBe(0);
    await release;
  });

  test('a queued send refused while a since-released hold blocked it is re-dispatched', async () => {
    const root = tempDir('usagii-r6-stall-');
    const { chat, priv } = makeChat(root);
    const payload = { threadId: THREAD, presetId: 'builder', route: 'fake', prompt: 'follow-up' };
    priv.turnQueue.enqueue({
      id: 'q1',
      threadId: THREAD,
      prompt: 'follow-up',
      mode: 'queue',
      createdAt: 1,
      metadata: { payload },
    });
    const replies = ['thread_busy', 'ok'];
    const sends: number[] = [];
    (chat as unknown as { handleCommand: (m: unknown) => Promise<unknown> }).handleCommand =
      async () => {
        sends.push(sends.length);
        const next = replies.shift();
        return next === 'thread_busy'
          ? { type: 'error', payload: { code: 'thread_busy' } }
          : { type: 'thread.accepted', payload: {} };
      };
    (priv as unknown as { dispatchNextQueuedTurn(t: string): void }).dispatchNextQueuedTurn(THREAD);
    for (let i = 0; i < 50 && sends.length < 2; i += 1) await sleep(5);
    expect(sends).toHaveLength(2);
    expect(priv.turnQueue.list(THREAD).queue).toEqual([]);
  });

  test('v32 rollback is refused before any DDL while an attempt holds a pending step', () => {
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = OFF');
    runMigrations(db, MIGRATIONS);
    db.run(
      `INSERT INTO checkpoint_rewind_attempts (checkpoint_id, downstream_json, started_at, updated_at)
       VALUES ('cp', '[]', 1, 1)`,
    );
    db.run(
      `INSERT INTO checkpoint_rewind_progress (checkpoint_id, rel_path, completed_at, state)
       VALUES ('cp', 'a.txt', 1, 'pending')`,
    );
    expect(() => m0032CheckpointRewindSteps.down(db)).toThrow(/rollback refused/);
    const cols = db
      .query<{ name: string }, []>(
        `SELECT name FROM pragma_table_info('checkpoint_rewind_progress')`,
      )
      .all()
      .map((c) => c.name);
    expect(cols).toContain('state');
    db.run(`UPDATE checkpoint_rewind_progress SET state = 'done'`);
    expect(() => m0032CheckpointRewindSteps.down(db)).not.toThrow();
    db.close();
  });

  test('TurnQueue drops a late requeue whose reservation a clear (or a newer dispatch) took', () => {
    const queue = new TurnQueue();
    const item = (id: string) => ({
      id,
      threadId: 't',
      prompt: id,
      mode: 'queue' as const,
      createdAt: 1,
    });
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');
    queue.clear('t');
    expect(queue.unshiftQueuedTurn(first)).toBe(false);
    expect(queue.list('t').queue).toEqual([]);

    // Same id re-queued and shifted again: the old dispatch's callbacks cannot touch the new slot.
    queue.enqueue(item('a'));
    const second = queue.shiftQueuedTurn('t');
    if (!second) throw new Error('expected an item');
    expect(queue.settleQueuedTurn('t', first)).toBe(false);
    expect(queue.unshiftQueuedTurn(first)).toBe(false);
    expect(queue.unshiftQueuedTurn(second)).toBe(true);
    expect(queue.list('t').queue.map((q) => q.id)).toEqual(['a']);
  });
});

describe('round 7: review fixes', () => {
  function fakeTerminal(broker: WorktreeBroker, survive: boolean) {
    const proc = new EventEmitter() as EventEmitter & {
      pid: undefined;
      exitCode: number | null;
      kill: () => boolean;
    };
    proc.pid = undefined;
    proc.exitCode = null;
    proc.kill = () => {
      if (!survive) {
        setTimeout(() => {
          proc.exitCode = 137;
          proc.emit('exit', 137, null);
        }, 10);
      }
      return true;
    };
    let resolveExit: (v: { exitCode: number | null; signal: string | null }) => void = () => {};
    const term = {
      id: 't1',
      command: 'fake',
      args: [],
      proc,
      job: null,
      chunks: [],
      totalBytes: 0,
      truncated: false,
      exitCode: null as number | null,
      signal: null,
      exited: new Promise((r) => {
        resolveExit = r;
      }),
    };
    proc.once('exit', (code: number) => {
      term.exitCode = code;
      resolveExit({ exitCode: code, signal: null });
    });
    // Mirrors the broker: an `error` (e.g. a failed kill) also settles `exited` with -1.
    proc.once('error', () => {
      term.exitCode = -1;
      resolveExit({ exitCode: -1, signal: null });
    });
    (broker as unknown as { terminals: Map<string, unknown> }).terminals.set('t1', term);
    return { proc, term };
  }

  test('a surviving terminal is cleared, and waiters released, once it later exits', async () => {
    const broker = new WorktreeBroker({
      worktreeRoot: tempDir('usagii-r7-survivor-'),
      authorizeMutation: async () => true,
      baseEnv: process.env,
    });
    const { proc } = fakeTerminal(broker, true);
    // Survives both reap deadlines (no exit event, no pid to probe -> treated as gone by the OS
    // probe), so mark it a survivor directly through the private reap result path.
    (broker as unknown as { markSurvivor(t: unknown): void }).markSurvivor(
      (broker as unknown as { terminals: Map<string, unknown> }).terminals.get('t1'),
    );
    expect(broker.survivingTerminalCount).toBe(1);
    let released = false;
    const wait = broker.whenNoSurvivingTerminals().then(() => {
      released = true;
    });
    await sleep(5);
    expect(released).toBe(false);
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    await wait;
    expect(released).toBe(true);
    expect(broker.survivingTerminalCount).toBe(0);
  });

  test('a failed kill (error event) never clears a survivor that is still running', async () => {
    const broker = new WorktreeBroker({
      worktreeRoot: tempDir('usagii-r8-survivor-'),
      authorizeMutation: async () => true,
      baseEnv: process.env,
    });
    const { proc, term } = fakeTerminal(broker, true);
    // A failed kill makes Node emit `error`, which settles `exited` (-1) while the child runs on.
    (broker as unknown as { markSurvivor(t: unknown): void }).markSurvivor(term);
    expect(broker.survivingTerminalCount).toBe(1);
    proc.emit('error', new Error('kill EPERM'));
    await sleep(5);
    expect(broker.survivingTerminalCount).toBe(1);
    proc.exitCode = 0;
    proc.emit('exit', 0, null);
    await broker.whenNoSurvivingTerminals();
    expect(broker.survivingTerminalCount).toBe(0);
  });

  test('a restore never writes through a symlink that replaced the captured file', async () => {
    if (process.platform === 'win32') return;
    const root = tempDir('usagii-r7-symlink-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'captured');
    writeFileSync(join(root, 'b.txt'), 'sibling');
    const store = freshStore();
    const manager = managerOver(store);
    await manager.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: a });
    rmSync(a);
    symlinkSync(join(root, 'b.txt'), a);
    const res = await manager.rewindToTurn(THREAD, T1);
    expect(res.restoredFiles).not.toContain('a.txt');
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('sibling');
  });

  test('a skipped path named `__proto__` stays reported (null-prototype reasons)', async () => {
    if (process.platform === 'win32') return;
    const root = tempDir('usagii-r7-proto-');
    const p = join(root, '__proto__');
    writeFileSync(p, 'x');
    const store = freshStore();
    const manager = managerOver(store);
    await manager.capturePreEdit({ threadId: THREAD, turnId: T1, worktreeRoot: root, filePath: p });
    rmSync(p);
    mkdirSync(p);
    const res = await manager.rewindToTurn(THREAD, T1);
    expect(res.skippedFiles).toContain('__proto__');
    expect(res.rewound).toBe(false);
  });

  test('TurnQueue.enqueue is idempotent for an id that is buffered or in flight', () => {
    const queue = new TurnQueue();
    const item = { id: 'dup', threadId: 't', prompt: 'p', mode: 'queue' as const, createdAt: 1 };
    expect(queue.enqueue(item).accepted).toBe(true);
    expect(queue.enqueue(item)).toMatchObject({ accepted: true, position: 0 });
    expect(queue.list('t').queue).toHaveLength(1);
    const shifted = queue.shiftQueuedTurn('t');
    if (!shifted) throw new Error('expected an item');
    expect(queue.enqueue(item).accepted).toBe(true);
    expect(queue.list('t').queue).toHaveLength(0);
    expect(queue.unshiftQueuedTurn(shifted)).toBe(true);
  });

  test('WSL worktree removal keeps a literal backslash distinct from a separator', async () => {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('list')) {
          return {
            exitCode: 0,
            stdout:
              'worktree /work/main\0HEAD a\0branch refs/heads/main\0\0worktree /work/team/feature\0HEAD b\0\0worktree /work/team\\feature\0HEAD c\0\0',
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'wsl', distro: 'Ubuntu', command: ['git', '-C', '/work/main'] }),
    });
    await manager.removeWorktree({
      repoPath: '/work/main',
      worktreePath: '/work/team\\feature',
      distro: 'Ubuntu',
    });
    const remove = calls.find((argv) => argv.includes('remove'));
    expect(remove?.at(-1)).toBe('/work/team\\feature');
  });

  test('.editorconfig that is not a bounded regular file is never read', () => {
    let reads = 0;
    const fsWith = (stat: { size: number; isFile: () => boolean }) => ({
      existsSync: (p: string) => p === resolve('/r/.editorconfig'),
      readFileSync: () => {
        reads += 1;
        return '[*]\nend_of_line = crlf\n';
      },
      statSync: () => stat,
    });
    expect(
      resolveEditorconfigEol('/r', '/r/a.txt', fsWith({ size: 10, isFile: () => false })),
    ).toBeNull();
    expect(
      resolveEditorconfigEol(
        '/r',
        '/r/a.txt',
        fsWith({ size: 10 * 1024 * 1024, isFile: () => true }),
      ),
    ).toBeNull();
    expect(reads).toBe(0);
    // A small regular file is read exactly once and applied.
    expect(resolveEditorconfigEol('/r', '/r/a.txt', fsWith({ size: 24, isFile: () => true }))).toBe(
      'crlf',
    );
    expect(reads).toBe(1);
  });
});

describe('round 10: write-ahead legacy steps of a mixed rewind', () => {
  async function interrupted(root: string) {
    const a = join(root, 'a.txt');
    const c = join(root, 'c.txt');
    writeFileSync(a, 'a0');
    writeFileSync(c, 'c0');
    const store = freshStore();
    const base = asAsyncCheckpointStore(store);
    // The legacy restore of c.txt lands, then recording it fails (as if the engine stopped).
    const flaky: AsyncCheckpointStore = {
      ...base,
      markRewindLegacyPathsCompleted: async () => {
        throw new Error('disk full');
      },
    };
    const first = makeChat(root, { checkpointManager: managerOverAsync(flaky) });
    await first.priv.checkpointManager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    });
    first.priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: c,
    });
    writeFileSync(a, 'a1');
    writeFileSync(c, 'c1');
    await first.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 }).catch(() => null);
    expect(readFileSync(c, 'utf8')).toBe('c0');
    const cp = (await managerOver(store).getCheckpoint(THREAD, T1)) as CheckpointRecord;
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })?.legacyPendingPaths).toEqual([
      'c.txt',
    ]);
    return { store, c };
  }

  test('a pending legacy path the user edited since resets the attempt without writing', async () => {
    const root = tempDir('usagii-r10-pending-edit-');
    const { store, c } = await interrupted(root);
    writeFileSync(c, 'c-user');
    const second = makeChat(root, { checkpointManager: managerOver(store) });
    const res = await second.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(false);
    expect(res.skippedReasons?._).toBe('rewind_attempt_reset');
    // Every path the cleared attempt restored (shadow a.txt) or may have (legacy c.txt).
    expect(res.skippedFiles).toEqual(['a.txt', 'c.txt']);
    expect(readFileSync(c, 'utf8')).toBe('c-user');
  });

  test('a pending legacy path already at its snapshot counts as done on retry', async () => {
    const root = tempDir('usagii-r10-pending-ok-');
    const { store, c } = await interrupted(root);
    const second = makeChat(root, { checkpointManager: managerOver(store) });
    const res = await second.chat.rewindThreadFromTurn({ threadId: THREAD, turnId: T1 });
    expect(res.rewound).toBe(true);
    expect(readFileSync(c, 'utf8')).toBe('c0');
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('a0');
  });
});
