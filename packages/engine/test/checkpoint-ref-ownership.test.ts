import { Database } from 'bun:sqlite';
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
import {
  type AsyncCheckpointStore,
  asAsyncCheckpointStore,
  type CheckpointRecord,
  type CheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { m0032CheckpointRewindSteps } from '../src/db/migrations/0032-checkpoint-rewind-steps';
import { m0033CheckpointIgnoredAtCapture } from '../src/db/migrations/0033-checkpoint-ignored-at-capture';
import { MIGRATIONS } from '../src/db/migrations/index';
import { CheckpointManager, checkpointRefName } from '../src/git/checkpoint-manager';
import type { GitExecFn } from '../src/git/service';
import type { GitRoute } from '../src/git/which-git';

import { isolatedNativeGitExec, runIsolatedGit } from './helpers/isolated-git';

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

const git = runIsolatedGit;

function makeRepo(files: Record<string, string>): string {
  const repo = tempDir('usagii-refown-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '--no-gpg-sign', '-qm', 'init');
  return repo;
}

function checkpointRefs(repo: string): string[] {
  return git(repo, 'for-each-ref', '--format=%(refname)', 'refs/usagii-checkpoints/')
    .split(/\r?\n/)
    .filter((l) => l.length > 0);
}

const nativeExec: GitExecFn = isolatedNativeGitExec;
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
    // Observed inside the failing insert: the ref was pinned and its intent recorded first.
    const atInsert: { refs: string[]; intents: string[] }[] = [];
    const failing: AsyncCheckpointStore = {
      ...asAsyncCheckpointStore(store),
      insertCheckpoint: async () => {
        atInsert.push({
          refs: checkpointRefs(repo),
          intents: store.listRefIntents().map((i) => i.gitRef),
        });
        throw new Error('disk full');
      },
    };
    const manager = managerOver(failing);
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp).toBeNull();
    expect(atInsert).toEqual([
      { refs: [checkpointRefName(THREAD, T1)], intents: [checkpointRefName(THREAD, T1)] },
    ]);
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

describe('round 11: ref intents and capture robustness', () => {
  test('reconcile keeps the intent when Git cannot confirm the ref is absent', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const store = createCheckpointStore(freshDb());
    const ref = checkpointRefName(THREAD, T1);
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    store.recordRefIntent({
      gitRef: ref,
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      treeOid: head,
    });
    git(repo, 'update-ref', ref, head);
    const failingLookup: GitExecFn = async (argv, options) =>
      argv.includes('rev-parse') && argv.includes('--verify')
        ? { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' }
        : nativeExec(argv, options);
    await managerOver(asAsyncCheckpointStore(store), failingLookup).reconcileRefIntents();
    expect(store.listRefIntents().map((i) => i.gitRef)).toEqual([ref]);
    expect(checkpointRefs(repo)).toEqual([ref]);

    // Once Git answers, the orphan is removed.
    await managerOver(asAsyncCheckpointStore(store)).reconcileRefIntents();
    expect(store.listRefIntents()).toEqual([]);
    expect(checkpointRefs(repo)).toEqual([]);
  });

  test('a discard whose intent write fails keeps the checkpoint discardable', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    const base = asAsyncCheckpointStore(store);
    let failIntent = false;
    const flaky: AsyncCheckpointStore = {
      ...base,
      recordRefIntent: async (input) => {
        if (failIntent) throw new Error('disk full');
        return base.recordRefIntent(input);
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

  test('a rejected ignored-path lookup keeps the Git checkpoint (incomplete untracked capture)', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    writeFileSync(join(repo, 'u.txt'), 'untracked\n');
    const store = createCheckpointStore(freshDb());
    const rejecting: GitExecFn = async (argv, options) => {
      if (argv.includes('--ignored')) throw new Error('git timed out');
      return nativeExec(argv, options);
    };
    const cp = await managerOver(asAsyncCheckpointStore(store), rejecting).ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp?.kind).toBe('git');
    expect(cp?.untrackedComplete).toBe(false);
    expect(checkpointRefs(repo)).toEqual([checkpointRefName(THREAD, T1)]);
    // The untracked blobs captured before the rejection are kept.
    expect(store.listBlobs({ checkpointId: cp?.checkpointId ?? '' }).map((b) => b.relPath)).toEqual(
      ['u.txt'],
    );
  });

  test('a rejected untracked listing keeps the Git checkpoint too', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    writeFileSync(join(repo, 'a.txt'), 'dirty\n');
    const store = createCheckpointStore(freshDb());
    const rejecting: GitExecFn = async (argv, options) => {
      if (argv.includes('ls-files') && argv.includes('--others') && !argv.includes('--ignored')) {
        throw new Error('output overflow');
      }
      return nativeExec(argv, options);
    };
    const cp = await managerOver(asAsyncCheckpointStore(store), rejecting).ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp?.kind).toBe('git');
    expect(cp?.untrackedComplete).toBe(false);
  });

  test('migration 33 rollback is refused while ref intents remain', () => {
    const db = freshDb();
    const store = createCheckpointStore(db);
    store.recordRefIntent({
      gitRef: checkpointRefName(THREAD, T1),
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: 'C:/r',
      treeOid: 'a'.repeat(40),
    });
    expect(() => m0033CheckpointIgnoredAtCapture.down(db)).toThrow(/rollback refused/);
    expect(store.listRefIntents()).toHaveLength(1);
    store.deleteRefIntent({ gitRef: checkpointRefName(THREAD, T1) });
    m0033CheckpointIgnoredAtCapture.down(db);
    db.close();
  });
});

describe('round 11: symbol rewind evidence and write-time authority', () => {
  test('a first-touch blob of a file the capture proves absent is not pre-turn source', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n' });
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.untrackedComplete).toBe(true);
    // A terminal creates gen.ts during the turn; a brokered edit then captures its contents.
    const gen = join(repo, 'gen.ts');
    writeFileSync(gen, 'export function f() {\n  return 1;\n}\n');
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: gen,
    });
    writeFileSync(gen, 'export function f() {\n  return 2;\n}\n');
    const res = await manager.rewindSymbol(THREAD, T1, 'gen.ts', 'f');
    expect(res).toEqual({ reverted: false, reason: 'symbol_not_in_checkpoint' });
    expect(readFileSync(gen, 'utf8')).toContain('return 2');
  });

  test('the caller authority check runs on the target resolved at the write', async () => {
    const root = tempDir('usagii-r11-symbol-');
    const mod = join(root, 'mod.ts');
    writeFileSync(mod, 'export function f() {\n  return 1;\n}\n');
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: mod,
    });
    writeFileSync(mod, 'export function f() {\n  return 2;\n}\n');
    const seen: string[] = [];
    const refused = await manager.rewindSymbol(THREAD, T1, 'mod.ts', 'f', {
      targetAllowed: (p) => {
        seen.push(p);
        return false;
      },
    });
    expect(refused).toEqual({ reverted: false, reason: 'worktree_mismatch' });
    expect(seen).toEqual([realpathSync.native(mod)]);
    expect(readFileSync(mod, 'utf8')).toContain('return 2');
    const ok = await manager.rewindSymbol(THREAD, T1, 'mod.ts', 'f', { targetAllowed: () => true });
    expect(ok).toMatchObject({ reverted: true });
    expect(readFileSync(mod, 'utf8')).toContain('return 1');
  });

  test('a source that became a directory is a typed refusal, not a thrown error', async () => {
    const root = tempDir('usagii-r2-symbol-dir-');
    const mod = join(root, 'mod.ts');
    writeFileSync(mod, 'export function f() {\n  return 1;\n}\n');
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: mod,
    });
    rmSync(mod);
    mkdirSync(mod);
    expect(await manager.rewindSymbol(THREAD, T1, 'mod.ts', 'f')).toEqual({
      reverted: false,
      reason: 'file_missing',
    });
  });
});

describe('PR #53: fallback symbol rewind with an enclosing span of unknown extent', () => {
  // `.kt` has no tree-sitter grammar here, so rewindSymbol goes through the brace fallback. The
  // enclosing function's template interpolation leaves its extent unknown (header-only lines).
  const withOwner = (owner: string, ret: number): string =>
    [
      `function ${owner}() {\n  const s = \`$`,
      `{1}\`\n  function f() { return ${ret}; }\n  return f\n}\n`,
    ].join('');

  test('a nested symbol is never rewound across an owner whose extent is unknown', async () => {
    const root = tempDir('usagii-pr53-owner-');
    const mod = join(root, 'mod.kt');
    writeFileSync(mod, withOwner('A', 1));
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: mod,
    });
    // The owner is renamed: A.f must not be written over B.f.
    writeFileSync(mod, withOwner('B', 2));
    expect(await manager.rewindSymbol(THREAD, T1, 'mod.kt', 'f')).toEqual({
      reverted: false,
      reason: 'unsupported_span',
    });
    expect(readFileSync(mod, 'utf8')).toBe(withOwner('B', 2));
  });

  test('a class header continued on the next line keeps its owner span (no cross-owner rewind)', async () => {
    const root = tempDir('usagii-pr53-class-');
    const mod = join(root, 'mod.kt');
    const src = (owner: string, ret: number): string =>
      `class ${owner}\n  extends Base {\n  f() {\n    return ${ret};\n  }\n}\n`;
    writeFileSync(mod, src('A', 1));
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: mod,
    });
    writeFileSync(mod, src('B', 2));
    expect(await manager.rewindSymbol(THREAD, T1, 'mod.kt', 'f')).toMatchObject({
      reverted: false,
    });
    expect(readFileSync(mod, 'utf8')).toBe(src('B', 2));
  });

  test('a declaration that provably ended without a body does not block a later rewind', async () => {
    const root = tempDir('usagii-pr53-ended-');
    const mod = join(root, 'mod.kt');
    const src = (ret: number): string => `const g = () => 1\nfunction f() {\n  return ${ret};\n}\n`;
    writeFileSync(mod, src(1));
    const store = createCheckpointStore(freshDb());
    const manager = managerOver(asAsyncCheckpointStore(store));
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: root,
      filePath: mod,
    });
    writeFileSync(mod, src(2));
    expect(await manager.rewindSymbol(THREAD, T1, 'mod.kt', 'f')).toMatchObject({ reverted: true });
    expect(readFileSync(mod, 'utf8')).toBe(src(1));
  });
});
