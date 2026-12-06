import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultGitExec, GitService, type GitServiceError } from '../src/git/service';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

async function runRealGit(repo: string, args: readonly string[]): Promise<string> {
  const res = await defaultGitExec(['git', '-C', repo, ...args]);
  if (res.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  }
  return res.stdout;
}

describe('M4 GitService on a real git repo (integration: spawns git.exe)', () => {
  test('executes full status, multi-hunk staging with stale lock check, unstage, commit, log, and blame on real repo', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-m4-git-'));
    tempDirs.push(dir);
    await runRealGit(dir, ['init', '-b', 'main']);
    await runRealGit(dir, ['config', 'user.email', 'test@usagii.local']);
    await runRealGit(dir, ['config', 'user.name', 'Usagii Test']);

    const lines: string[] = [];
    for (let i = 1; i <= 25; i += 1) {
      lines.push(`line-${i}`);
    }
    writeFileSync(join(dir, 'app.txt'), `${lines.join('\n')}\n`, 'utf8');
    await runRealGit(dir, ['add', 'app.txt']);
    await runRealGit(dir, ['commit', '-m', 'Initial commit']);

    // Modify 2 well-separated hunks so git produces 2 distinct hunks.
    lines[1] = 'line-2-edited';
    lines[22] = 'line-23-edited';
    writeFileSync(join(dir, 'app.txt'), `${lines.join('\n')}\n`, 'utf8');

    const git = new GitService();
    const status = await git.getStatus(dir);
    expect(status.envKind).toBe('windows');
    expect(status.branch).toBe('main');
    expect(status.entries.some((e) => e.path === 'app.txt' && e.worktreeStatus === 'M')).toBe(true);
    expect(status.worktrees.length).toBeGreaterThanOrEqual(1);

    const unstaged = await git.getDiff({ repoPath: dir, staged: false });
    expect(unstaged.files.length).toBe(1);
    const firstHunk = unstaged.files[0]?.hunks[0];
    expect(unstaged.files[0]?.hunks.length).toBe(2);
    expect(firstHunk).toBeDefined();

    // Stale index version is refused cleanly before modifying Git.
    const staleAttempt = await git.applyHunk({
      repoPath: dir,
      mode: 'stage_hunk',
      filePath: 'app.txt',
      hunkPatch: firstHunk?.patch,
      expectedIndexVersion: '0'.repeat(64),
    });
    expect(staleAttempt.applied).toBe(false);
    expect(staleAttempt.stale).toBe(true);

    // Stage only hunk 1 with matching index version.
    const stagedOne = await git.applyHunk({
      repoPath: dir,
      mode: 'stage_hunk',
      filePath: 'app.txt',
      hunkPatch: firstHunk?.patch,
      expectedIndexVersion: unstaged.indexVersion,
    });
    expect(stagedOne.applied).toBe(true);
    expect(stagedOne.stale).toBe(false);

    const stagedDiff = await git.getDiff({ repoPath: dir, staged: true, filePath: 'app.txt' });
    expect(stagedDiff.files[0]?.hunks.length).toBe(1);
    const unstagedAfter = await git.getDiff({ repoPath: dir, staged: false });
    expect(unstagedAfter.files[0]?.hunks.length).toBe(1);

    // Unstage hunk, then stage whole file & commit.
    const unstagedRes = await git.applyHunk({
      repoPath: dir,
      mode: 'unstage_hunk',
      filePath: 'app.txt',
      hunkPatch: stagedDiff.files[0]?.hunks[0]?.patch,
      expectedIndexVersion: stagedDiff.indexVersion,
    });
    expect(unstagedRes.applied).toBe(true);

    const stageFileRes = await git.applyHunk({
      repoPath: dir,
      mode: 'stage_file',
      filePath: 'app.txt',
      expectedIndexVersion: unstagedRes.indexVersion,
    });
    expect(stageFileRes.applied).toBe(true);

    // Commit refuses stale version, succeeds with current version.
    const staleCommit = await git.commit({
      repoPath: dir,
      message: 'Should fail',
      expectedIndexVersion: 'f'.repeat(64),
    });
    expect(staleCommit.stale).toBe(true);

    const committed = await git.commit({
      repoPath: dir,
      message: 'Apply edited lines',
      expectedIndexVersion: stageFileRes.indexVersion,
    });
    expect(committed.applied).toBe(true);
    expect(committed.oid).toMatch(/^[0-9a-f]{40}$/);

    const log = await git.getLog({ repoPath: dir, limit: 10, filePath: 'app.txt' });
    expect(log.length).toBe(2);
    expect(log[0]?.subject).toBe('Apply edited lines');

    const blame = await git.getBlame({ repoPath: dir, filePath: 'app.txt' });
    expect(blame.length).toBe(25);
    expect(blame[1]?.text).toBe('line-2-edited');

    let badWorktreeCode = '';
    try {
      await git.getStatus('relative\\repo');
    } catch (err) {
      badWorktreeCode = (err as GitServiceError).code;
    }
    expect(badWorktreeCode).toBe('invalid_worktree');
  }, 15_000);

  test('lists checked-out history without commits unique to other branches or stashes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-m4-git-'));
    tempDirs.push(dir);
    await runRealGit(dir, ['init', '-b', 'main']);
    await runRealGit(dir, ['config', 'user.email', 'test@usagii.local']);
    await runRealGit(dir, ['config', 'user.name', 'Usagii Test']);
    writeFileSync(join(dir, 'app.txt'), 'initial\n');
    await runRealGit(dir, ['add', 'app.txt']);
    await runRealGit(dir, ['commit', '-m', 'Initial commit']);
    const initialOid = (await runRealGit(dir, ['rev-parse', 'HEAD'])).trim();
    await runRealGit(dir, ['switch', '-c', 'side']);
    await runRealGit(dir, ['commit', '--allow-empty', '-m', 'Side branch only']);
    await runRealGit(dir, ['switch', 'main']);
    await runRealGit(dir, ['commit', '--allow-empty', '-m', 'Main branch only']);
    writeFileSync(join(dir, 'app.txt'), 'stashed\n');
    await runRealGit(dir, ['stash', 'push', '-m', 'Stash only']);

    const git = new GitService();
    const commits = await git.getLog({ repoPath: dir });
    expect(commits.map((commit) => commit.subject)).toEqual(['Main branch only', 'Initial commit']);
    expect(commits[0]?.parents).toEqual([initialOid]);
    expect(commits[0]?.refs).toContain('main');

    await runRealGit(dir, ['switch', '--detach', initialOid]);
    expect((await git.getLog({ repoPath: dir })).map((commit) => commit.oid)).toEqual([initialOid]);
  });
});
