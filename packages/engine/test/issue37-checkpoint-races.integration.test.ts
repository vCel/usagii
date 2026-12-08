import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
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
import { CheckpointManager } from '../src/git/checkpoint-manager';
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
  const repo = tempDir('usagii-i37-repo-');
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

function managerOver(store: AsyncCheckpointStore) {
  return new CheckpointManager({
    store,
    execGit: nativeExec,
    resolveRoute: nativeRoute,
    log: () => undefined,
  });
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const T1 = '22222222-2222-4222-8222-222222222221';

describe('issue #37: temporary-index capture & planned-only rewind', () => {
  test('capture runs git stash create on a temporary index copy so .git/index bytes never change', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n', 'b.txt': 'b0\n' });
    // Stage a change AND make a.txt stat-dirty (different mtime, identical bytes).
    writeFileSync(join(repo, 'b.txt'), 'b-staged\n');
    git(repo, 'add', 'b.txt');
    const future = new Date(Date.now() + 60_000);
    utimesSync(join(repo, 'a.txt'), future, future);

    const indexPath = join(repo, '.git', 'index');
    const indexBefore = readFileSync(indexPath);

    const store = freshStore();
    const manager = managerOver(asAsyncCheckpointStore(store));
    const cp = await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    expect(cp?.kind).toBe('git');
    // Real .git/index must be byte-for-byte unchanged.
    expect(Buffer.compare(readFileSync(indexPath), indexBefore)).toBe(0);

    // And the staged content WAS captured in the shadow snapshot.
    writeFileSync(join(repo, 'b.txt'), 'b-after-turn\n');
    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('b-staged\n');
  });

  test('rewind applies only planned paths so an external edit to an unrelated file during beforeCheckout is preserved', async () => {
    const repo = makeRepo({ 'a.txt': 'a0\n', 'b.txt': 'b0\n' });
    const store = freshStore();
    const base = asAsyncCheckpointStore(store);
    let savedDuringWait = false;
    const racingStore: AsyncCheckpointStore = {
      ...base,
      markRewindTreePending: async (input) => {
        const res = await base.markRewindTreePending(input);
        if (input.pending && !savedDuringWait) {
          savedDuringWait = true;
          // External editor saves unrelated tracked file `b.txt` after planning, before checkout.
          writeFileSync(join(repo, 'b.txt'), 'external-editor-save\n');
        }
        return res;
      },
    };
    const manager = managerOver(racingStore);
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: T1, worktreeRoot: repo });
    // Only `a.txt` was modified by the turn.
    writeFileSync(join(repo, 'a.txt'), 'a-turn1\n');

    const rew = await manager.rewindToTurn(THREAD, T1);
    expect(rew.rewound).toBe(true);
    expect(savedDuringWait).toBe(true);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a0\n');
    expect(readFileSync(join(repo, 'b.txt'), 'utf8')).toBe('external-editor-save\n');
  });
});
