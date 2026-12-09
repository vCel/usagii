/**
 * PR #6 CodeRabbit round 9 — capture-time evidence for `CheckpointManager`:
 * - a target first-touch blob of a path absent at capture is never written back (removal);
 * - a path that existed but was ignored at capture is never deleted when the turn drops its rule;
 * - `coversPath` / `capturePreEditDetailed` judge coverage by capture-time state, not current rules;
 * - symbol rewind requires the same lexical owner chain on both sides.
 */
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
  asAsyncCheckpointStore,
  type CheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { m0030TurnCheckpoints } from '../src/db/migrations/0030-turn-checkpoints';
import { m0031CheckpointRewindProgress } from '../src/db/migrations/0031-checkpoint-rewind-progress';
import { m0033CheckpointIgnoredAtCapture } from '../src/db/migrations/0033-checkpoint-ignored-at-capture';
import { MIGRATIONS } from '../src/db/migrations/index';
import { CHECKPOINT_TOUCHED_MAX_BYTES, CheckpointManager } from '../src/git/checkpoint-manager';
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
  const repo = tempDir('usagii-ev-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  for (const [name, body] of Object.entries(files)) writeFileSync(join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '--no-gpg-sign', '-qm', 'init');
  return repo;
}

const nativeExec: GitExecFn = isolatedNativeGitExec;
const nativeRoute = (root: string): GitRoute => ({ env: 'windows', command: ['git', '-C', root] });

function freshStore(): CheckpointStore {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  return createCheckpointStore(db);
}

function managerOver(store: CheckpointStore, execGit: GitExecFn = nativeExec): CheckpointManager {
  return new CheckpointManager({
    store: asAsyncCheckpointStore(store),
    execGit,
    resolveRoute: nativeRoute,
    log: () => undefined,
  });
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222221';
const T2 = '22222222-2222-4222-8222-222222222222';

describe('capture-time evidence (round 9)', () => {
  test('records the ignored-and-present paths at capture (ignored dirs collapsed)', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': '*.log\nbuild/\nlocal.env\n' });
    writeFileSync(join(repo, 'local.env'), 'S0');
    for (const d of ['build', 'logs-only']) mkdirSync(join(repo, d));
    writeFileSync(join(repo, 'build', 'out.js'), 'x');
    writeFileSync(join(repo, 'logs-only', 'a.log'), 'x');
    const store = freshStore();
    const cp = await managerOver(store).ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
    });
    expect(cp?.untrackedComplete).toBe(true);
    // `logs-only/` itself is not ignored (only its file is), so it is not a collapsed entry.
    expect(store.getCheckpointIgnoredPaths({ checkpointId: cp?.checkpointId ?? '' })).toEqual([
      'build/',
      'local.env',
      'logs-only/a.log',
    ]);
  });

  test('a failed ignored listing marks the untracked capture incomplete (no unsafe deletion)', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'local.env\n' });
    const store = freshStore();
    const manager = managerOver(store, async (argv, opts) => {
      if (argv.includes('ls-files') && argv.includes('--ignored')) {
        return { exitCode: 128, stdout: '', stderr: 'fatal' };
      }
      return nativeExec(argv, opts);
    });
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    expect(cp?.untrackedComplete).toBe(false);
    expect(store.getCheckpointIgnoredPaths({ checkpointId: cp?.checkpointId ?? '' })).toBeNull();
  });

  test('a rejected untracked or ignored listing keeps the pinned Git checkpoint (incomplete)', async () => {
    for (const flag of ['--ignored', '--exclude-standard']) {
      const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'local.env\n' });
      writeFileSync(join(repo, 'a.txt'), 'dirty\n');
      const store = freshStore();
      const manager = managerOver(store, async (argv, opts) => {
        if (argv.includes('ls-files') && argv.includes(flag)) throw new Error('git timed out');
        return nativeExec(argv, opts);
      });
      const cp = await manager.ensureCheckpoint({
        threadId: THREAD,
        turnId: T1,
        worktreeRoot: repo,
      });
      expect(cp?.kind).toBe('git');
      expect(cp?.untrackedComplete).toBe(false);
      expect(store.getCheckpointIgnoredPaths({ checkpointId: cp?.checkpointId ?? '' })).toBeNull();
    }
  });

  test('#1093 a target first-touch blob of a file a terminal created after capture is not written back', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'ignored.log\n' });
    const store = freshStore();
    const manager = managerOver(store);
    // Terminal mutation first: the checkpoint is taken before the file exists.
    await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      release: true,
    });
    writeFileSync(join(repo, 'generated.txt'), 'terminal output\n');
    writeFileSync(join(repo, 'ignored.log'), 'terminal log\n');
    for (const name of ['generated.txt', 'ignored.log']) {
      await manager.capturePreEdit({
        threadId: THREAD,
        turnId: T1,
        worktreeRoot: repo,
        filePath: join(repo, name),
      });
      writeFileSync(join(repo, name), 'brokered edit\n');
    }

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(existsSync(join(repo, 'generated.txt'))).toBe(false);
    expect(existsSync(join(repo, 'ignored.log'))).toBe(false);
    expect(rew.restoredFiles).not.toContain('generated.txt');
    expect(rew.removedFiles).toEqual(expect.arrayContaining(['generated.txt', 'ignored.log']));
  });

  test('symbol rewind refuses a first-touch blob of a file created after capture', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'generated.ts\nkept.ts\n' });
    writeFileSync(join(repo, 'kept.ts'), 'export function k() { return 0; }\n');
    const store = freshStore();
    const manager = managerOver(store);
    await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      release: true,
    });
    // A terminal creates the ignored file after capture; a brokered edit then touches both files.
    writeFileSync(join(repo, 'generated.ts'), 'export function f() { return 1; }\n');
    for (const name of ['generated.ts', 'kept.ts']) {
      await manager.capturePreEdit({
        threadId: THREAD,
        turnId: T1,
        worktreeRoot: repo,
        filePath: join(repo, name),
      });
    }
    writeFileSync(join(repo, 'generated.ts'), 'export function f() { return 2; }\n');
    writeFileSync(join(repo, 'kept.ts'), 'export function k() { return 9; }\n');

    const created = await manager.rewindSymbol(THREAD, T1, 'generated.ts', 'f');
    expect(created).toMatchObject({ reverted: false, reason: 'symbol_not_in_checkpoint' });
    expect(readFileSync(join(repo, 'generated.ts'), 'utf8')).toContain('return 2');
    // A file ignored-and-present at capture keeps the blob fallback.
    const kept = await manager.rewindSymbol(THREAD, T1, 'kept.ts', 'k');
    expect(kept).toMatchObject({ reverted: true });
    expect(readFileSync(join(repo, 'kept.ts'), 'utf8')).toContain('return 0');
  });

  test('a later turn blob of an ignored file absent at the target capture is removed, not replayed', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': '*.log\n' });
    writeFileSync(join(repo, 'old.log'), 'O0');
    const store = freshStore();
    const manager = managerOver(store);
    await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      release: true,
    });
    // T1 (terminal) creates scratch.log; T2 then edits it and old.log through the broker.
    writeFileSync(join(repo, 'scratch.log'), 'S1');
    await Bun.sleep(5);
    for (const name of ['scratch.log', 'old.log']) {
      await manager.capturePreEdit({
        threadId: THREAD,
        turnId: T2,
        worktreeRoot: repo,
        filePath: join(repo, name),
      });
    }
    writeFileSync(join(repo, 'scratch.log'), 'S2');
    writeFileSync(join(repo, 'old.log'), 'O2');

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(existsSync(join(repo, 'scratch.log'))).toBe(false);
    expect(rew.removedFiles).toContain('scratch.log');
    // An ignored file present at the target capture still gets the later blob replayed.
    expect(readFileSync(join(repo, 'old.log'), 'utf8')).toBe('O0');
  });

  test('#1093 a pre-existing ignored file is still restored when the turn drops its rule', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'local.env\n' });
    writeFileSync(join(repo, 'local.env'), 'S0');
    const store = freshStore();
    const manager = managerOver(store);
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, '.gitignore'), '');
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: join(repo, 'local.env'),
    });
    writeFileSync(join(repo, 'local.env'), 'S1');
    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, 'local.env'), 'utf8')).toBe('S0');
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('local.env\n');
  });

  test('#1576 a file ignored at capture is never deleted when the turn removed its ignore rule', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'local.env\ncache/\n' });
    writeFileSync(join(repo, 'local.env'), 'S0');
    mkdirSync(join(repo, 'cache'));
    writeFileSync(join(repo, 'cache', 'blob.bin'), 'C0');
    const store = freshStore();
    const manager = managerOver(store);
    await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      release: true,
    });
    // The turn (terminal) drops the rules and creates a genuinely new file.
    writeFileSync(join(repo, '.gitignore'), '');
    writeFileSync(join(repo, 'new.txt'), 'new\n');

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, '.gitignore'), 'utf8')).toBe('local.env\ncache/\n');
    expect(readFileSync(join(repo, 'local.env'), 'utf8')).toBe('S0');
    expect(readFileSync(join(repo, 'cache', 'blob.bin'), 'utf8')).toBe('C0');
    expect(rew.removedFiles).not.toContain('local.env');
    expect(rew.removedFiles).not.toContain('cache/blob.bin');
    // A file the checkpoint proves absent is still removed.
    expect(existsSync(join(repo, 'new.txt'))).toBe(false);
    expect(rew.removedFiles).toContain('new.txt');
  });

  test('#1741 an oversized file ignored at capture is not reported covered after its rule is dropped', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n', '.gitignore': 'big.bin\n' });
    const big = new Uint8Array(CHECKPOINT_TOUCHED_MAX_BYTES + 1).fill(65);
    writeFileSync(join(repo, 'big.bin'), big);
    const store = freshStore();
    const manager = managerOver(store);
    const cp = await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      release: true,
    });
    if (!cp) throw new Error('no checkpoint');
    writeFileSync(join(repo, '.gitignore'), '');
    const res = await manager.capturePreEditDetailed({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: join(repo, 'big.bin'),
    });
    expect(res.record).not.toBeNull();
    expect(res.captured).toBe(false);
    expect(await manager.coversPath(cp, 'big.bin')).toBe(false);

    // A non-ignored oversized file created after capture is covered (the tree restore deletes it).
    writeFileSync(join(repo, 'huge-new.bin'), big);
    const created = await manager.capturePreEditDetailed({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      filePath: join(repo, 'huge-new.bin'),
    });
    expect(created.captured).toBe(true);
    expect(await manager.coversPath(cp, 'huge-new.bin')).toBe(true);

    // Rewinding keeps the uncaptured ignored file (no blob could restore it after a deletion).
    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(existsSync(join(repo, 'big.bin'))).toBe(true);
    expect(existsSync(join(repo, 'huge-new.bin'))).toBe(false);
  });

  test('strict coversPath throws on a failed Git probe instead of reporting "not covered"', async () => {
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const store = freshStore();
    const cp = await managerOver(store).ensureCheckpoint({
      threadId: THREAD,
      turnId: T1,
      worktreeRoot: repo,
      release: true,
    });
    if (!cp) throw new Error('no checkpoint');
    expect(await managerOver(store).coversPath(cp, 'a.txt', { strict: true })).toBe(true);
    const failing: GitExecFn = async (argv, options) =>
      argv.includes('ls-tree')
        ? { exitCode: 128, stdout: '', stderr: 'fatal: transient' }
        : nativeExec(argv, options);
    const flaky = managerOver(store, failing);
    // Non-strict keeps the per-file fallback; strict callers must refuse rather than guess.
    expect(await flaky.coversPath(cp, 'a.txt')).toBe(false);
    await expect(flaky.coversPath(cp, 'a.txt', { strict: true })).rejects.toThrow();
  });
});

describe('v33 ignored listing storage', () => {
  test('in-memory stores built from the v30/v31 DDL get the column; rows without a listing read null', () => {
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    m0030TurnCheckpoints.up(db);
    m0031CheckpointRewindProgress.up(db);
    const store = createCheckpointStore(db);
    const base = {
      threadId: THREAD,
      worktreeRoot: '/r',
      kind: 'git' as const,
      gitRef: null,
      treeOid: null,
      headOid: null,
      untrackedComplete: true,
      blobs: [],
    };
    store.insertCheckpoint({
      ...base,
      checkpointId: 'c1',
      turnId: T1,
      ignoredPaths: ['z.env', 'build/'],
    });
    store.insertCheckpoint({ ...base, checkpointId: 'c2', turnId: T2 });
    expect(store.getCheckpointIgnoredPaths({ checkpointId: 'c1' })).toEqual(['build/', 'z.env']);
    expect(store.getCheckpointIgnoredPaths({ checkpointId: 'c2' })).toBeNull();
    expect(store.getCheckpointIgnoredPaths({ checkpointId: 'missing' })).toBeNull();
  });

  test('migration 33 is idempotent and rolls back by dropping the column', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const cols = () =>
      db
        .query<{ name: string }, []>("SELECT name FROM pragma_table_info('turn_checkpoints')")
        .all()
        .map((c) => c.name);
    expect(cols()).toContain('ignored_paths_json');
    m0033CheckpointIgnoredAtCapture.up(db);
    expect(cols().filter((c) => c === 'ignored_paths_json')).toHaveLength(1);
    m0033CheckpointIgnoredAtCapture.down(db);
    expect(cols()).not.toContain('ignored_paths_json');
  });
});

describe('symbol rewind lexical owner (round 9)', () => {
  async function symbolCase(before: string, after: string, symbol: string, kind?: string) {
    const repo = makeRepo({ 'mod.ts': before });
    const store = freshStore();
    const manager = managerOver(store);
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    writeFileSync(join(repo, 'mod.ts'), after);
    const res = await manager.rewindSymbol(
      THREAD,
      T1,
      'mod.ts',
      symbol,
      kind ? { kind } : undefined,
    );
    return { res, text: readFileSync(join(repo, 'mod.ts'), 'utf8') };
  }

  test('#1233 a top-level checkpoint declaration never replaces a nested one (and vice versa)', async () => {
    const topLevel = 'function f() {\n  return 1;\n}\nfunction wrapper() {\n  return 0;\n}\n';
    const nested = 'function wrapper() {\n  function f() {\n    return 2;\n  }\n  return f();\n}\n';
    const down = await symbolCase(topLevel, nested, 'f');
    expect(down.res.reverted).toBe(false);
    expect(down.text).toBe(nested);

    const up = await symbolCase(nested, topLevel, 'f');
    expect(up.res.reverted).toBe(false);
    expect(up.text).toBe(topLevel);
  });

  test('#1233 nested bindings under differently named owners do not match', async () => {
    const before = 'function a() {\n  function f() {\n    return 1;\n  }\n  return f();\n}\n';
    const after = 'function b() {\n  function f() {\n    return 2;\n  }\n  return f();\n}\n';
    const res = await symbolCase(before, after, 'f');
    expect(res.res.reverted).toBe(false);
    expect(res.text).toBe(after);
  });

  test('#1211 a kind filter never pairs an older nested binding with a whole current declaration', async () => {
    const before = 'function Foo() {\n  const Foo = () => 1;\n  return Foo();\n}\n';
    const after = 'const Foo = () => {\n  const Foo = () => 2;\n  return Foo();\n};\n';
    const res = await symbolCase(before, after, 'Foo', 'function_binding');
    // With tree-sitter the exact-kind filter keeps only the nested checkpoint binding: refused.
    // The regex fallback reports both outer declarations alike (same owner): whole-declaration
    // rewind. Either way the nested binding is never written over the whole declaration.
    expect(res.text).not.toContain('const Foo = () => 1;\n};');
    expect(res.text.startsWith('const Foo = () => 1;')).toBe(false);
    if (res.res.reverted) expect(res.text.startsWith(before.trimEnd())).toBe(true);
    else expect(res.text).toBe(after);
  });

  test('#1211 owner check: a nested checkpoint binding never pairs with a top-level one', async () => {
    const before = 'function wrap() {\n  const Foo = () => 1;\n  return Foo();\n}\n';
    const after = 'const Foo = () => 2;\nfunction wrap() {\n  return 0;\n}\n';
    const res = await symbolCase(before, after, 'Foo');
    expect(res.res.reverted).toBe(false);
    expect(res.text).toBe(after);
  });

  test('the same nested binding under the same owner still rewinds', async () => {
    const before = 'function wrapper() {\n  function f() {\n    return 1;\n  }\n  return f();\n}\n';
    const after =
      'function wrapper() {\n  function f() {\n    return 2;\n  }\n  return f() + 1;\n}\n';
    const res = await symbolCase(before, after, 'f');
    expect(res.res.reverted).toBe(true);
    expect(res.text).toBe(
      'function wrapper() {\n  function f() {\n    return 1;\n  }\n  return f() + 1;\n}\n',
    );
  });

  test('a top-level declaration edited in place still rewinds', async () => {
    const res = await symbolCase(
      'function f() {\n  return 1;\n}\nconst x = 1;\n',
      'function f() {\n  return 2;\n}\nconst x = 2;\n',
      'f',
    );
    expect(res.res.reverted).toBe(true);
    expect(res.text).toBe('function f() {\n  return 1;\n}\nconst x = 2;\n');
  });
});
