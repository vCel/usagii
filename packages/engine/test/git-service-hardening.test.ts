import { describe, expect, test } from 'bun:test';
import { type GitExecFn, GitService } from '../src/git/service';

const OID_MAIN = 'a'.repeat(40);
const OID_DETACHED = 'b'.repeat(40);
const OID_BARE = 'c'.repeat(40);
const PATCH = '--- a/f.ts\n+++ b/f.ts\n@@ -1 +1 @@\n-a\n+b\n';

function worktreeService(raw: string, calls: string[][]): GitService {
  const execGit: GitExecFn = async (argv) => {
    calls.push([...argv]);
    if (argv.includes('worktree')) {
      return { exitCode: 0, stdout: raw, stderr: '' };
    }
    if (argv.includes('rev-parse')) {
      return { exitCode: 0, stdout: `${OID_MAIN}\n`, stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  return new GitService({ execGit });
}

describe('GitService hardening: worktree -z parsing and per-repo index lock', () => {
  test('getStatus requests -z and parses NUL records with newline paths, detached and bare worktrees', async () => {
    const calls: string[][] = [];
    const raw = [
      `worktree C:\\repos\\main\0HEAD ${OID_MAIN}\0branch refs/heads/main\0\0`,
      `worktree C:\\repos\\odd\npath\0HEAD ${OID_DETACHED}\0detached\0\0`,
      `worktree C:\\repos\\bare.git\0HEAD ${OID_BARE}\0bare\0\0`,
    ].join('');
    const status = await worktreeService(raw, calls).getStatus('C:\\repos\\main');

    expect(
      calls.some(
        (argv) => argv.includes('worktree') && argv.includes('--porcelain') && argv.includes('-z'),
      ),
    ).toBe(true);
    expect(status.worktrees).toEqual([
      { path: 'C:\\repos\\main', branch: 'main', headOid: OID_MAIN, isMain: true },
      { path: 'C:\\repos\\odd\npath', branch: null, headOid: OID_DETACHED, isMain: false },
      { path: 'C:\\repos\\bare.git', branch: null, headOid: OID_BARE, isMain: false },
    ]);
  });

  test('still accepts the legacy newline worktree format', async () => {
    const calls: string[][] = [];
    const raw = [
      'worktree C:\\repos\\legacy',
      `HEAD ${OID_MAIN}`,
      'branch refs/heads/topic',
      '',
      'worktree C:\\repos\\legacy-two',
      `HEAD ${OID_DETACHED}`,
      'detached',
      '',
    ].join('\n');
    const status = await worktreeService(raw, calls).getStatus('C:\\repos\\legacy');

    expect(status.worktrees).toEqual([
      { path: 'C:\\repos\\legacy', branch: 'topic', headOid: OID_MAIN, isMain: true },
      { path: 'C:\\repos\\legacy-two', branch: null, headOid: OID_DETACHED, isMain: false },
    ]);
  });

  test('two concurrent applyHunk calls with the same version: exactly one applies', async () => {
    const repoPath = 'C:\\repo\\usagii';
    let state = 'v1';
    let applyCalls = 0;
    const git = new GitService({
      execGit: async (argv) => {
        if (argv.includes('apply')) {
          applyCalls += 1;
          state = 'v2';
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        return { exitCode: 0, stdout: state, stderr: '' };
      },
    });
    const expectedIndexVersion = await git.computeIndexVersion(repoPath);
    const input = {
      repoPath,
      mode: 'stage_hunk' as const,
      filePath: 'f.ts',
      hunkPatch: PATCH,
      expectedIndexVersion,
    };

    const results = await Promise.all([git.applyHunk(input), git.applyHunk(input)]);

    expect(applyCalls).toBe(1);
    expect(results.filter((r) => r.applied && !r.stale)).toHaveLength(1);
    expect(results.filter((r) => r.stale && !r.applied)).toHaveLength(1);
    expect(results.find((r) => r.stale)?.indexVersion).not.toBe(expectedIndexVersion);
    expect((git as unknown as { indexLocks: Map<string, unknown> }).indexLocks.size).toBe(0);
  });

  test('two concurrent commits with the same version: exactly one commits', async () => {
    const repoPath = 'C:\\repo\\usagii';
    let state = 'v1';
    let commitCalls = 0;
    const git = new GitService({
      execGit: async (argv) => {
        if (argv.includes('commit')) {
          commitCalls += 1;
          state = 'v2';
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        if (argv.includes('rev-parse') && !argv.includes('--verify')) {
          return { exitCode: 0, stdout: `${OID_MAIN}\n`, stderr: '' };
        }
        return { exitCode: 0, stdout: state, stderr: '' };
      },
    });
    const expectedIndexVersion = await git.computeIndexVersion(repoPath);
    const input = { repoPath, message: 'm', expectedIndexVersion };

    const results = await Promise.all([git.commit(input), git.commit(input)]);

    expect(commitCalls).toBe(1);
    expect(results.filter((r) => r.applied && !r.stale)).toHaveLength(1);
    expect(results.filter((r) => r.stale && !r.applied)).toHaveLength(1);
    expect(results.find((r) => r.applied)?.oid).toBe(OID_MAIN);
  });

  test('a rejected mutation releases the lock and a later mutation succeeds', async () => {
    const repoPath = 'C:\\repo\\usagii';
    let applyCalls = 0;
    const git = new GitService({
      execGit: async (argv) => {
        if (argv.includes('apply')) {
          applyCalls += 1;
          if (applyCalls === 1) {
            throw new Error('apply boom');
          }
          return { exitCode: 0, stdout: '', stderr: '' };
        }
        return { exitCode: 0, stdout: 'stable', stderr: '' };
      },
    });
    const expectedIndexVersion = await git.computeIndexVersion(repoPath);
    const input = {
      repoPath,
      mode: 'stage_hunk' as const,
      filePath: 'f.ts',
      hunkPatch: PATCH,
      expectedIndexVersion,
    };

    await expect(git.applyHunk(input)).rejects.toThrow('apply boom');
    const next = await git.applyHunk(input);

    expect(applyCalls).toBe(2);
    expect(next.applied).toBe(true);
    expect(next.stale).toBe(false);
    expect((git as unknown as { indexLocks: Map<string, unknown> }).indexLocks.size).toBe(0);
  });
});
