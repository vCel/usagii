import { Database } from 'bun:sqlite';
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
import {
  type AsyncCheckpointStore,
  asAsyncCheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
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
  const repo = tempDir('usagii-r12-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return repo;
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

function freshStore() {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  return createCheckpointStore(db);
}

function managerOver(store: AsyncCheckpointStore, execGit: GitExecFn = nativeExec) {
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

describe('round 12: checkpoint-manager correctness', () => {
  test('an unresolved ref intent for the same turn is preserved on recapture (falls back to blobs)', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = freshStore();
    const ref = checkpointRefName(THREAD, T1);
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    // Simulate a previous interrupted capture or failed discard whose ref is still locked.
    store.recordRefIntent({
      gitRef: ref,
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      treeOid: head,
    });
    git(repo, 'update-ref', ref, head);

    const lockedExec: GitExecFn = async (argv, options) => {
      if (argv.includes('update-ref') && argv.includes('-d')) {
        return { exitCode: 1, stdout: '', stderr: 'fatal: ref locked' };
      }
      return nativeExec(argv, options);
    };
    const manager = managerOver(asAsyncCheckpointStore(store), lockedExec);
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    // Falls back to file blobs instead of replacing or deleting the unresolved intent.
    expect(cp?.kind).toBe('blobs');
    expect(store.listRefIntents()).toEqual([
      { gitRef: ref, threadId: THREAD, turnId: T1, worktreeRoot: repo, treeOid: head },
    ]);
  });

  test('changing .git/info/exclude after capture still restores a pre-existing ignored file from a later first-touch blob', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const excludeFile = join(repo, '.git', 'info', 'exclude');
    writeFileSync(excludeFile, 'local.env\n');
    writeFileSync(join(repo, 'local.env'), 'secret-v0\n');
    const store = freshStore();
    const manager = managerOver(asAsyncCheckpointStore(store));

    const cp1 = await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp1?.untrackedComplete).toBe(true);
    expect(store.getCheckpointIgnoredPaths({ checkpointId: cp1?.checkpointId ?? '' })).toContain(
      'local.env',
    );

    // Turn 2 edits local.env through the broker (first-touch blob records secret-v0).
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: repo,
      filePath: join(repo, 'local.env'),
    });
    writeFileSync(join(repo, 'local.env'), 'secret-v2\n');

    // Before rewind, the repository-local exclude rule is removed (checkout does not restore it).
    writeFileSync(excludeFile, '');

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, 'local.env'), 'utf8')).toBe('secret-v0\n');
  });

  test('an untracked symlink to an in-worktree file is not captured as a regular file', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const link = join(repo, 'alias.txt');
    try {
      symlinkSync(join(repo, 'a.txt'), link);
    } catch {
      // File symlinks require Developer Mode or elevation on Windows.
      return;
    }
    const store = freshStore();
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(cp?.untrackedComplete).toBe(false);
    expect(
      store.listBlobs({ checkpointId: cp?.checkpointId ?? '' }).map((b) => b.relPath),
    ).not.toContain('alias.txt');
  });

  test('a directory with an untracked file created during beforeCheckout refuses the rewind instead of deleting it', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const store = freshStore();
    const base = asAsyncCheckpointStore(store);
    let injected = false;
    const racingStore: AsyncCheckpointStore = {
      ...base,
      markRewindTreePending: async (input) => {
        const res = await base.markRewindTreePending(input);
        if (input.pending && !injected) {
          injected = true;
          // Another process replaces the deleted tracked file with a directory holding user data.
          mkdirSync(join(repo, 'a.txt'));
          writeFileSync(join(repo, 'a.txt', 'user.txt'), 'keep me\n');
        }
        return res;
      },
    };
    const manager = managerOver(racingStore);
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    rmSync(join(repo, 'a.txt'));

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(false);
    expect(rew.skippedReasons._).toBe('untracked_conflict');
    expect(readFileSync(join(repo, 'a.txt', 'user.txt'), 'utf8')).toBe('keep me\n');
  });

  test('on a Windows root, core.ignorecase=false still protects a differently-cased tracked path from alias deletion', async () => {
    const repo = makeRepo({ 'Report.log': 'tracked\n' });
    git(repo, 'config', 'core.ignorecase', 'false');
    const store = freshStore();
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(cp?.treeOid).toBeTruthy();
    const priv = manager as unknown as {
      gitContext(root: string): Promise<unknown>;
      pathsAbsentFromTree(
        ctx: unknown,
        tree: string,
        paths: readonly string[],
      ): Promise<Set<string> | null>;
    };
    const ctx = await priv.gitContext(repo);
    const absent = await priv.pathsAbsentFromTree(ctx, cp?.treeOid as string, [
      'Report.log',
      'report.log',
    ]);
    if (process.platform === 'win32') {
      // Windows NTFS aliases names regardless of Git's core.ignorecase setting.
      expect(absent).toEqual(new Set());
    } else {
      // On POSIX (case-sensitive filesystem) with core.ignorecase=false, report.log is distinct.
      expect(absent).toEqual(new Set(['report.log']));
    }
  });

  test('on a case-insensitive checkout, a later absence blob whose name aliases a tracked target file does not delete it', async () => {
    const repo = makeRepo({ 'Foo.txt': 'original\n' });
    const store = freshStore();
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp1 = await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp1?.kind).toBe('git');
    // Turn 1 deletes Foo.txt; Turn 2 records an absence first-touch blob for `foo.txt` (case alias)
    // and then creates `foo.txt`.
    rmSync(join(repo, 'Foo.txt'));
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T2,
      worktreeRoot: repo,
      filePath: join(repo, 'foo.txt'),
    });
    writeFileSync(join(repo, 'foo.txt'), 'turn2\n');

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(existsSync(join(repo, 'Foo.txt'))).toBe(true);
    expect(readFileSync(join(repo, 'Foo.txt'), 'utf8')).toBe('original\n');
  });
});
