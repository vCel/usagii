import { afterEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createIsolatedWorktree,
  type GitCommandOutput,
  type GitCommandRunner,
  mergeSubagentWorktree,
  resolveSubagentWorktreePath,
  snapshotWorkingTreeBase,
} from '../src/parallel/worktrees';

const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(['git', '-C', cwd, ...args], { stdout: 'pipe', stderr: 'pipe' });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
  return res.stdout.toString();
}

function makeRepo(): string {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), 'usagii-sub-snap-')));
  dirs.push(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'a.txt'), 'a\nb\nc\n');
  writeFileSync(join(repo, '.gitignore'), 'ignored.log\nbuild/\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return repo;
}

/** Index, stash list, HEAD, refs and status: everything the snapshot must not change. */
function repoState(repo: string) {
  return {
    status: git(repo, 'status', '--porcelain', '--untracked-files=all', '--ignored'),
    stash: git(repo, 'stash', 'list'),
    head: git(repo, 'rev-parse', 'HEAD'),
    refs: git(repo, 'for-each-ref'),
    index: git(repo, 'ls-files', '--stage'),
    cached: git(repo, 'diff', '--cached'),
  };
}

function tempIndexLeftovers(repo: string): string[] {
  return readdirSync(join(repo, '.git')).filter((f) => f.startsWith('usagii-snapshot-'));
}

function quietLog(): { readonly log: (m: string) => void; readonly messages: string[] } {
  const messages: string[] = [];
  return { log: (m) => messages.push(m), messages };
}

async function worktreeFor(repo: string, baseOid: string, runId: string): Promise<string> {
  const worktreePath = await resolveSubagentWorktreePath({ repoPath: repo, runId });
  await createIsolatedWorktree({
    repoPath: repo,
    worktreePath,
    branchName: `usagii-sub-${runId}`,
    baseOid,
  });
  return worktreePath;
}

/** Real git through `Bun.spawn`, honouring `env`, so a test can make one step fail. */
function realRunner(failWhen?: (argv: readonly string[]) => boolean): {
  readonly runner: GitCommandRunner;
  readonly calls: string[][];
} {
  const calls: string[][] = [];
  const runner: GitCommandRunner = async (argv, options): Promise<GitCommandOutput> => {
    calls.push([...argv]);
    if (failWhen?.(argv)) return { exitCode: 1, stdout: '', stderr: 'injected failure' };
    const proc = Bun.spawn([...argv], {
      stdin: options?.stdin !== undefined ? new TextEncoder().encode(options.stdin) : 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      ...(options?.env ? { env: { ...process.env, ...options.env } } : {}),
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { exitCode, stdout, stderr };
  };
  return { runner, calls };
}

describe('snapshotWorkingTreeBase with untracked files (real git)', () => {
  test('untracked files are in the worktree; ignored files are not; user state is untouched', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'a.txt'), 'a\nPARENT\nc\n'); // unstaged tracked edit
    writeFileSync(join(repo, 'staged.txt'), 'staged\n');
    git(repo, 'add', 'staged.txt'); // staged new file
    writeFileSync(join(repo, 'fresh.txt'), 'fresh\n'); // untracked
    mkdirSync(join(repo, 'dir', 'deep'), { recursive: true });
    writeFileSync(join(repo, 'dir', 'deep', 'new [1].txt'), 'nested\n'); // untracked, glob chars
    writeFileSync(join(repo, 'ignored.log'), 'secret\n'); // ignored
    mkdirSync(join(repo, 'build'));
    writeFileSync(join(repo, 'build', 'out.js'), 'built\n'); // ignored dir
    git(repo, 'stash', 'push', '-q', '--', 'a.txt');
    writeFileSync(join(repo, 'a.txt'), 'a\nPARENT\nc\n');
    const before = repoState(repo);
    const workTree = readFileSync(join(repo, 'a.txt'), 'utf8');

    const { log, messages } = quietLog();
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo, log });
    expect(messages).toEqual([]);

    expect(repoState(repo)).toEqual(before);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe(workTree);
    expect(tempIndexLeftovers(repo)).toEqual([]);
    expect(git(repo, 'rev-parse', `${baseOid}^`).trim()).toBe(before.head.trim());

    const wt = await worktreeFor(repo, baseOid, 'snap1');
    expect(readFileSync(join(wt, 'a.txt'), 'utf8')).toBe('a\nPARENT\nc\n');
    expect(readFileSync(join(wt, 'staged.txt'), 'utf8')).toBe('staged\n');
    expect(readFileSync(join(wt, 'fresh.txt'), 'utf8')).toBe('fresh\n');
    expect(readFileSync(join(wt, 'dir', 'deep', 'new [1].txt'), 'utf8')).toBe('nested\n');
    expect(existsSync(join(wt, 'ignored.log'))).toBe(false);
    expect(existsSync(join(wt, 'build', 'out.js'))).toBe(false);
  });

  test('merge-back of a claimed edit works and untracked parent files are not worker edits', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'scratch.txt'), 'user scratch\n'); // untracked in the parent
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo, log: quietLog().log });
    const wt = await worktreeFor(repo, baseOid, 'snap2');
    expect(readFileSync(join(wt, 'scratch.txt'), 'utf8')).toBe('user scratch\n');
    writeFileSync(join(wt, 'a.txt'), 'a\nWORKER\nc\n');

    const res = await mergeSubagentWorktree({
      repoPath: repo,
      worktreePath: wt,
      baseOid,
      claimFilePaths: ['a.txt'],
    });
    expect(res.status).toBe('applied');
    expect(res.changedFiles).toEqual(['a.txt']);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nWORKER\nc\n');
    expect(readFileSync(join(repo, 'scratch.txt'), 'utf8')).toBe('user scratch\n');
    expect(
      git(repo, 'status', '--porcelain')
        .split('\n')
        .filter((l) => l.length > 0)
        .sort(),
    ).toEqual([' M a.txt', '?? scratch.txt']);
  });

  test('a worker may edit a claimed file that is untracked in the parent', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'draft.txt'), 'one\n');
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo, log: quietLog().log });
    const wt = await worktreeFor(repo, baseOid, 'snap3');
    writeFileSync(join(wt, 'draft.txt'), 'one\ntwo\n');
    const res = await mergeSubagentWorktree({
      repoPath: repo,
      worktreePath: wt,
      baseOid,
      claimFilePaths: ['draft.txt'],
    });
    expect(res.status).toBe('applied');
    expect(readFileSync(join(repo, 'draft.txt'), 'utf8')).toBe('one\ntwo\n');
    expect(git(repo, 'status', '--porcelain', '--', 'draft.txt').trim()).toBe('?? draft.txt');
  });

  test('a clean tree with no untracked files keeps HEAD as the base', async () => {
    const repo = makeRepo();
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo, log: quietLog().log });
    expect(baseOid).toBe(git(repo, 'rev-parse', 'HEAD').trim());
  });

  test('a failing temp-index step falls back to the tracked-only base, temp index removed', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'a.txt'), 'a\nPARENT\nc\n');
    writeFileSync(join(repo, 'fresh.txt'), 'fresh\n');
    const before = repoState(repo);
    const { runner, calls } = realRunner((argv) => argv.includes('write-tree'));
    const { log, messages } = quietLog();
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo, runner, log });

    expect(messages.some((m) => m.includes('write-tree'))).toBe(true);
    expect(calls.some((c) => c.includes('read-tree'))).toBe(true);
    expect(repoState(repo)).toEqual(before);
    expect(tempIndexLeftovers(repo)).toEqual([]);
    // Tracked-only (`stash create`) base: has the tracked edit, lacks the untracked file.
    expect(git(repo, 'show', `${baseOid}:a.txt`)).toBe('a\nPARENT\nc\n');
    expect(() => git(repo, 'show', `${baseOid}:fresh.txt`)).toThrow();
  });

  test('a runner that drops env never writes an index and falls back', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'fresh.txt'), 'fresh\n');
    git(repo, 'add', 'fresh.txt');
    writeFileSync(join(repo, 'other.txt'), 'other\n');
    const before = repoState(repo);
    const { runner: inner } = realRunner();
    const calls: string[][] = [];
    const envDropping: GitCommandRunner = (argv, options) => {
      calls.push([...argv]);
      return inner(argv, options?.stdin !== undefined ? { stdin: options.stdin } : undefined);
    };
    const { log, messages } = quietLog();
    const baseOid = await snapshotWorkingTreeBase({ repoPath: repo, runner: envDropping, log });

    expect(messages.some((m) => m.includes('GIT_INDEX_FILE'))).toBe(true);
    expect(calls.some((c) => c.includes('read-tree') || c.includes('add'))).toBe(false);
    expect(repoState(repo)).toEqual(before);
    expect(() => git(repo, 'show', `${baseOid}:other.txt`)).toThrow();
  });

  test('size guards fall back to tracked-only and log', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'one.txt'), '1\n');
    writeFileSync(join(repo, 'two.txt'), '2\n');
    const files = quietLog();
    const byCount = await snapshotWorkingTreeBase({
      repoPath: repo,
      maxUntrackedFiles: 1,
      log: files.log,
    });
    expect(byCount).toBe(git(repo, 'rev-parse', 'HEAD').trim());
    expect(files.messages.some((m) => m.includes('untracked files exceed 1'))).toBe(true);

    const bytes = quietLog();
    const byBytes = await snapshotWorkingTreeBase({
      repoPath: repo,
      maxUntrackedBytes: 3,
      log: bytes.log,
    });
    expect(byBytes).toBe(git(repo, 'rev-parse', 'HEAD').trim());
    expect(bytes.messages.some((m) => m.includes('bytes'))).toBe(true);
    expect(tempIndexLeftovers(repo)).toEqual([]);
  });
});

describe('snapshotWorkingTreeBase WSL argv', () => {
  test('WSL routes set GIT_INDEX_FILE via `env` inside the distro and rm the temp index', async () => {
    const calls: string[][] = [];
    const runner: GitCommandRunner = async (argv, options) => {
      calls.push([...argv]);
      expect(options?.env).toBeUndefined();
      const envArg = argv.find((a) => a.startsWith('GIT_INDEX_FILE='));
      if (argv.includes('stash')) return { exitCode: 0, stdout: '', stderr: '' };
      if (argv.includes('HEAD') && argv.includes('rev-parse'))
        return { exitCode: 0, stdout: `${'a'.repeat(40)}\n`, stderr: '' };
      if (argv.includes('--show-toplevel'))
        return { exitCode: 0, stdout: '/home/me/proj\n', stderr: '' };
      if (argv.includes('ls-files')) return { exitCode: 0, stdout: 'new.txt\0', stderr: '' };
      if (argv.includes('--absolute-git-dir'))
        return { exitCode: 0, stdout: '/home/me/proj/.git\n', stderr: '' };
      if (argv.includes('--git-path'))
        return { exitCode: 0, stdout: `${envArg?.slice('GIT_INDEX_FILE='.length)}\n`, stderr: '' };
      if (argv.includes('write-tree'))
        return { exitCode: 0, stdout: `${'b'.repeat(40)}\n`, stderr: '' };
      if (argv.includes('commit-tree'))
        return { exitCode: 0, stdout: `${'c'.repeat(40)}\n`, stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    };
    const oid = await snapshotWorkingTreeBase({
      repoPath: '/home/me/proj',
      distro: 'Ubuntu',
      runner,
      log: quietLog().log,
    });
    expect(oid).toBe('c'.repeat(40));
    expect(calls.every((c) => c[0] === 'wsl.exe')).toBe(true);
    const addCall = calls.find((c) => c.includes('add'));
    expect(addCall?.includes('env')).toBe(true);
    const envArg = addCall?.find((a) => a.startsWith('GIT_INDEX_FILE='));
    expect(envArg).toMatch(/^GIT_INDEX_FILE=\/home\/me\/proj\/\.git\/usagii-snapshot-.+\.index$/);
    const rmCall = calls.at(-1);
    expect(rmCall?.slice(-3)).toEqual(['rm', '-f', envArg?.slice('GIT_INDEX_FILE='.length) ?? '']);
  });
});
