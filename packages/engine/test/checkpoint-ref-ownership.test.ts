import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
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
  type AsyncCheckpointStore,
  asAsyncCheckpointStore,
  type CheckpointRecord,
  type CheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { m0032CheckpointRewindSteps } from '../src/db/migrations/0032-checkpoint-rewind-steps';
import { MIGRATIONS } from '../src/db/migrations/index';
import { CheckpointManager, checkpointRefName } from '../src/git/checkpoint-manager';
import type { GitExecFn } from '../src/git/service';
import type { GitRoute } from '../src/git/which-git';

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

function git(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
  return res.stdout.toString();
}

function makeRepo(files: Record<string, string>): string {
  const repo = tempDir('usagii-refown-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return repo;
}

function checkpointRefs(repo: string): string[] {
  return git(repo, 'for-each-ref', '--format=%(refname)', 'refs/usagii-checkpoints/')
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
}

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

function freshDb(): Database {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  return db;
}

function managerOver(
  store: AsyncCheckpointStore,
  execGit: GitExecFn = nativeExec,
): CheckpointManager {
  return new CheckpointManager({
    store,
    execGit,
    resolveRoute: nativeRoute,
    log: () => undefined,
  });
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222221';
const T2 = '22222222-2222-4222-8222-222222222222';

describe('pre-v32 rewind attempts after upgrade', () => {
  test('an open v31 attempt survives the upgrade with a null target', () => {
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = OFF');
    runMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 31),
    );
    db.run(
      `INSERT INTO checkpoint_rewind_attempts (checkpoint_id, downstream_json, started_at, updated_at)
       VALUES ('cp', '["cp"]', 1, 1)`,
    );
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    expect(store.getRewindProgress({ checkpointId: 'cp' })?.targetTurnId).toBeNull();
    db.close();
  });

  test('an unfinished v31 attempt (no target, no step records) is reset without writing, never resumed', async () => {
    const root = tempDir('usagii-refown-v31-');
    const a = join(root, 'a.txt');
    writeFileSync(a, 'a0');
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = (await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: a,
    })) as CheckpointRecord;
    writeFileSync(a, 'a1');
    // A v31 attempt restored a.txt and exited before recording it; the user edited a.txt since.
    store.beginRewindAttempt({
      checkpointId: cp.checkpointId,
      downstreamCheckpointIds: [cp.checkpointId],
    });
    writeFileSync(a, 'a-user');
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })?.targetTurnId).toBeNull();

    const first = await manager.rewindToTurn(THREAD, T1);
    expect(first.rewound).toBe(false);
    expect(first.skippedReasons._).toBe('rewind_attempt_reset');
    expect(readFileSync(a, 'utf8')).toBe('a-user');
    expect(store.getRewindProgress({ checkpointId: cp.checkpointId })).toBeNull();

    const fresh = await manager.rewindToTurn(THREAD, T1);
    expect(fresh.rewound).toBe(true);
    expect(readFileSync(a, 'utf8')).toBe('a0');
  });

  test('a v32 down/up round trip keeps done rows done and never invents a pending or done path', () => {
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = OFF');
    runMigrations(db, MIGRATIONS);
    db.run(
      `INSERT INTO checkpoint_rewind_attempts (checkpoint_id, downstream_json, started_at, updated_at, target_turn_id)
       VALUES ('cp', '[]', 1, 1, 't')`,
    );
    db.run(
      `INSERT INTO checkpoint_rewind_progress (checkpoint_id, rel_path, completed_at, state)
       VALUES ('cp', 'a.txt', 1, 'pending'), ('cp', 'b.txt', 1, 'done')`,
    );
    expect(() => m0032CheckpointRewindSteps.down(db)).toThrow(/rollback refused/);
    db.run(`DELETE FROM checkpoint_rewind_progress WHERE state = 'pending'`);
    m0032CheckpointRewindSteps.down(db);
    m0032CheckpointRewindSteps.up(db);
    const store = createCheckpointStore(db);
    const progress = store.getRewindProgress({ checkpointId: 'cp' });
    expect(progress?.completedPaths).toEqual(['b.txt']);
    expect(progress?.pendingPaths).toEqual([]);
    // The rolled-back attempt lost its target: a later rewind resets it instead of resuming.
    expect(progress?.targetTurnId).toBeNull();
    db.close();
  });
});

describe('checkpoint ref ownership', () => {
  test('a successful capture leaves its ref owned by the row and no intent behind', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(checkpointRefs(repo)).toEqual([checkpointRefName(THREAD, T1)]);
    expect(store.listRefIntents()).toEqual([]);
  });

  test('a failed row insert after pinning deletes the ref', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    const failing: AsyncCheckpointStore = {
      ...asAsyncCheckpointStore(store),
      insertCheckpoint: async () => {
        throw new Error('disk full');
      },
    };
    const manager = managerOver(failing);
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp).toBeNull();
    expect(checkpointRefs(repo)).toEqual([]);
    expect(store.listRefIntents()).toEqual([]);
  });

  test('a ref pinned by a capture that stopped before its row is reconciled by the next capture', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    // The earlier process recorded its intent and pinned the ref, then stopped before the insert.
    const orphanRef = checkpointRefName(THREAD, T1);
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    store.recordRefIntent({
      gitRef: orphanRef,
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      treeOid: head,
    });
    git(repo, 'update-ref', orphanRef, head);

    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T2, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(checkpointRefs(repo)).toEqual([checkpointRefName(THREAD, T2)]);
    expect(store.listRefIntents()).toEqual([]);
  });

  test('reconciling an intent whose row exists keeps the ref', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    const first = managerOver(asAsyncCheckpointStore(store));
    const cp = (await first.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    })) as CheckpointRecord;
    // A stale intent for an owned ref (e.g. a discard that stopped before deleting the row).
    store.recordRefIntent({
      gitRef: cp.gitRef as string,
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      treeOid: cp.treeOid as string,
    });
    const second = managerOver(asAsyncCheckpointStore(store));
    await second.reconcileRefIntents();
    expect(checkpointRefs(repo)).toEqual([checkpointRefName(THREAD, T1)]);
    expect(store.listRefIntents()).toEqual([]);
  });

  test('discard removes the row and the ref; a failed ref delete is replayed on the next start', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    let failRefDelete = true;
    const flakyExec: GitExecFn = async (argv, options) => {
      if (failRefDelete && argv.includes('update-ref') && argv.includes('-d')) {
        return { exitCode: 1, stdout: '', stderr: 'locked' };
      }
      return nativeExec(argv, options);
    };
    const manager = managerOver(asAsyncCheckpointStore(store), flakyExec);
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(await manager.discardIfUnreleased(THREAD, T1)).toBe(true);
    expect(store.getCheckpoint({ threadId: THREAD, turnId: T1 })).toBeNull();
    // The ref delete failed: the durable intent still names it.
    expect(checkpointRefs(repo)).toEqual([checkpointRefName(THREAD, T1)]);
    expect(store.listRefIntents().map((i) => i.gitRef)).toEqual([checkpointRefName(THREAD, T1)]);

    failRefDelete = false;
    const restarted = managerOver(asAsyncCheckpointStore(store));
    await restarted.reconcileRefIntents();
    expect(checkpointRefs(repo)).toEqual([]);
    expect(store.listRefIntents()).toEqual([]);
  });

  test('a ref lookup that fails without proving absence keeps the intent and the ref', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const store = createCheckpointStore(freshDb());
    const orphanRef = checkpointRefName(THREAD, T1);
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    store.recordRefIntent({
      gitRef: orphanRef,
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      treeOid: head,
    });
    git(repo, 'update-ref', orphanRef, head);
    const brokenLookup: GitExecFn = async (argv, options) =>
      argv.includes('--verify') && argv.includes(orphanRef)
        ? { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' }
        : nativeExec(argv, options);
    await managerOver(asAsyncCheckpointStore(store), brokenLookup).reconcileRefIntents();
    expect(checkpointRefs(repo)).toEqual([orphanRef]);
    expect(store.listRefIntents().map((i) => i.gitRef)).toEqual([orphanRef]);

    await managerOver(asAsyncCheckpointStore(store)).reconcileRefIntents();
    expect(checkpointRefs(repo)).toEqual([]);
    expect(store.listRefIntents()).toEqual([]);
  });

  test('a failed intent write keeps the checkpoint discardable', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    let failIntent = false;
    const flaky: AsyncCheckpointStore = {
      ...asAsyncCheckpointStore(store),
      recordRefIntent: async (input) => {
        if (failIntent) throw new Error('disk full');
        store.recordRefIntent(input);
      },
    };
    const manager = managerOver(flaky);
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    failIntent = true;
    expect(await manager.discardIfUnreleased(THREAD, T1)).toBe(false);
    expect(store.getCheckpoint({ threadId: THREAD, turnId: T1 })).not.toBeNull();
    failIntent = false;
    expect(await manager.discardIfUnreleased(THREAD, T1)).toBe(true);
    expect(store.getCheckpoint({ threadId: THREAD, turnId: T1 })).toBeNull();
    expect(checkpointRefs(repo)).toEqual([]);
  });

  test('a clean discard leaves neither ref nor intent', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store: CheckpointStore = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(await manager.discardIfUnreleased(THREAD, T1)).toBe(true);
    expect(checkpointRefs(repo)).toEqual([]);
    expect(store.listRefIntents()).toEqual([]);
  });
});
