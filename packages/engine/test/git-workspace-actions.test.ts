import { describe, expect, test } from 'bun:test';
import { type GitExecFn, GitService, parseNumstatDiff } from '../src/git/service';

const REPO = 'C:\\repo\\usagii';
const OID = 'a'.repeat(40);

type Reply = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };
const ok = (stdout = ''): Reply => ({ exitCode: 0, stdout, stderr: '' });
const fail = (): Reply => ({ exitCode: 1, stdout: '', stderr: 'fatal' });

/** Index-version reads (`status`, `diff --cached --raw`, `rev-parse --verify HEAD`) stay stable. */
function isIndexVersionRead(argv: readonly string[]): boolean {
  return (
    argv.includes('status') ||
    (argv.includes('--cached') && argv.includes('--raw')) ||
    (argv.includes('rev-parse') && argv.includes('--verify') && argv.includes('HEAD'))
  );
}

/** Returns the git subcommand and its args, dropping the executor prefix (`git.exe -C …`). */
function gitArgs(argv: readonly string[], sub: string): readonly string[] {
  const i = argv.indexOf(sub);
  return i === -1 ? [] : argv.slice(i);
}

function scriptedService(
  respond: (argv: readonly string[]) => Reply | undefined,
  calls: string[][],
  options: { readonly headExists?: boolean } = {},
): GitService {
  const headExists = options.headExists ?? true;
  const execGit: GitExecFn = async (argv) => {
    calls.push([...argv]);
    const scripted = respond(argv);
    if (scripted) return scripted;
    if (argv.includes('rev-parse') && argv.includes('--verify') && argv.includes('HEAD')) {
      return headExists ? ok(`${OID}\n`) : fail();
    }
    if (argv.includes('rev-parse') && argv.includes('HEAD')) return ok(`${OID}\n`);
    return ok('');
  };
  return new GitService({ execGit });
}

describe('GitService workspace actions: summaries, bulk index modes, branches and sync', () => {
  test('parseNumstatDiff keeps added, deleted, renamed and binary entries with empty hunks', () => {
    const numstat = [
      '1\t0\tadded.txt',
      '0\t3\tgone.txt',
      '2\t1\t',
      'old.ts',
      'new.ts',
      '-\t-\tlogo.png',
      '0\t0\tempty.txt',
      '',
    ].join('\u0000');
    const statuses = new Map([
      ['added.txt', 'added' as const],
      ['gone.txt', 'deleted' as const],
      ['new.ts', 'renamed' as const],
      ['logo.png', 'modified' as const],
      ['empty.txt', 'added' as const],
    ]);

    expect(parseNumstatDiff(numstat, statuses)).toEqual([
      {
        oldPath: 'added.txt',
        newPath: 'added.txt',
        status: 'added',
        isBinary: false,
        addedCount: 1,
        removedCount: 0,
        hunks: [],
      },
      {
        oldPath: 'gone.txt',
        newPath: 'gone.txt',
        status: 'deleted',
        isBinary: false,
        addedCount: 0,
        removedCount: 3,
        hunks: [],
      },
      {
        oldPath: 'old.ts',
        newPath: 'new.ts',
        status: 'renamed',
        isBinary: false,
        addedCount: 2,
        removedCount: 1,
        hunks: [],
      },
      {
        oldPath: 'logo.png',
        newPath: 'logo.png',
        status: 'modified',
        isBinary: true,
        addedCount: 0,
        removedCount: 0,
        hunks: [],
      },
      {
        oldPath: 'empty.txt',
        newPath: 'empty.txt',
        status: 'added',
        isBinary: false,
        addedCount: 0,
        removedCount: 0,
        hunks: [],
      },
    ]);
    // Without a status map, a rename is still detected from the two paths.
    expect(parseNumstatDiff('2\t1\t\u0000old.ts\u0000new.ts\u0000')[0]?.status).toBe('renamed');
  });

  test('getDiff summaryOnly runs --numstat and --name-status and maps statuses from git', async () => {
    const calls: string[][] = [];
    const git = scriptedService((argv) => {
      if (argv.includes('--numstat')) return ok('1\t0\tadded.txt\u00000\t2\tgone.txt\u0000');
      if (argv.includes('--name-status')) return ok('A\u0000added.txt\u0000D\u0000gone.txt\u0000');
      return undefined;
    }, calls);

    const res = await git.getDiff({ repoPath: REPO, staged: true, summaryOnly: true });

    expect(calls.map((c) => gitArgs(c, 'diff')).filter((a) => a.includes('--numstat'))).toEqual([
      ['diff', '--numstat', '-z', '--cached'],
    ]);
    expect(calls.map((c) => gitArgs(c, 'diff')).filter((a) => a.includes('--name-status'))).toEqual(
      [['diff', '--name-status', '-z', '--cached']],
    );
    expect(calls.some((c) => c.includes('--no-color'))).toBe(false);
    expect(res.files.map((f) => [f.newPath, f.status, f.hunks.length])).toEqual([
      ['added.txt', 'added', 0],
      ['gone.txt', 'deleted', 0],
    ]);
  });

  test('getDiff detail request for a rename passes both literal pathspecs', async () => {
    const calls: string[][] = [];
    const git = scriptedService(() => undefined, calls);

    await git.getDiff({
      repoPath: REPO,
      staged: false,
      filePath: 'src/new.ts',
      oldFilePath: 'src/old.ts',
    });

    const diffCall = calls.map((c) => gitArgs(c, 'diff')).find((a) => a.includes('--no-color'));
    expect(diffCall).toEqual([
      'diff',
      '--no-color',
      '--',
      ':(literal)src/old.ts',
      ':(literal)src/new.ts',
    ]);
  });

  test('stage_all, unstage_all and revert_file run the expected git commands', async () => {
    const run = async (
      mode: 'stage_all' | 'unstage_all' | 'revert_file',
      headExists: boolean,
      filePath?: string,
    ): Promise<string[][]> => {
      const calls: string[][] = [];
      const git = scriptedService(() => undefined, calls, { headExists });
      const expectedIndexVersion = await git.computeIndexVersion(REPO);
      calls.length = 0;
      const res = await git.applyHunk({
        repoPath: REPO,
        mode,
        expectedIndexVersion,
        ...(filePath ? { filePath } : {}),
      });
      expect(res).toMatchObject({ applied: true, stale: false });
      return calls.filter((c) => !isIndexVersionRead(c));
    };

    expect((await run('stage_all', true)).map((c) => gitArgs(c, 'add'))).toEqual([['add', '-A']]);
    expect((await run('unstage_all', true)).map((c) => gitArgs(c, 'reset'))).toEqual([
      ['reset', 'HEAD'],
    ]);
    // Unborn HEAD: only index entries are removed; the working tree is kept.
    expect((await run('unstage_all', false)).map((c) => gitArgs(c, 'rm'))).toEqual([
      ['rm', '-r', '-f', '--cached', '--ignore-unmatch', '.'],
    ]);
    expect(
      (await run('revert_file', true, 'src/a b.ts')).map((c) => gitArgs(c, 'checkout')),
    ).toEqual([['checkout', '--', ':(literal)src/a b.ts']]);
  });

  test('bulk index modes do nothing when the index version is stale', async () => {
    const calls: string[][] = [];
    const git = scriptedService(() => undefined, calls);

    const res = await git.applyHunk({
      repoPath: REPO,
      mode: 'stage_all',
      expectedIndexVersion: '0'.repeat(64),
    });

    expect(res).toMatchObject({ applied: false, stale: true });
    expect(calls.some((c) => c.includes('add'))).toBe(false);
  });

  test('revert_file without a file path is refused before running git', async () => {
    const calls: string[][] = [];
    const git = scriptedService(() => undefined, calls);
    const expectedIndexVersion = await git.computeIndexVersion(REPO);

    await expect(
      git.applyHunk({ repoPath: REPO, mode: 'revert_file', expectedIndexVersion }),
    ).rejects.toThrow();
    expect(calls.some((c) => c.includes('checkout'))).toBe(false);
  });

  test('listBranches reports the current branch and keeps git order', async () => {
    const calls: string[][] = [];
    const git = scriptedService((argv) => {
      if (argv.includes('branch')) return ok(' \tfeat/x\n*\tmain\n \tfix/y\n');
      return undefined;
    }, calls);

    expect(await git.listBranches(REPO)).toEqual({
      current: 'main',
      branches: ['feat/x', 'main', 'fix/y'],
    });

    const failing = scriptedService((argv) => (argv.includes('branch') ? fail() : undefined), []);
    expect(await failing.listBranches(REPO)).toEqual({ current: null, branches: [] });
  });

  test('branchAction uses git switch for checkout and switch -c for create', async () => {
    const calls: string[][] = [];
    const git = scriptedService(() => undefined, calls);

    const checkout = await git.branchAction({
      repoPath: REPO,
      action: 'checkout',
      branch: 'feat/x',
    });
    const create = await git.branchAction({ repoPath: REPO, action: 'create', branch: 'fix/y' });

    expect(calls.map((c) => gitArgs(c, 'switch')).filter((a) => a.length > 0)).toEqual([
      ['switch', 'feat/x'],
      ['switch', '-c', 'fix/y'],
    ]);
    expect(checkout).toMatchObject({ applied: true, stale: false, oid: OID });
    expect(create.applied).toBe(true);
  });

  test('sync builds explicit refspecs and remote arguments for each action', async () => {
    const argsFor = async (
      action: 'pull' | 'pull_origin' | 'push' | 'fetch' | 'fetch_origin' | 'stash_pop',
      branch?: string,
    ): Promise<readonly string[]> => {
      const calls: string[][] = [];
      const git = scriptedService(() => undefined, calls);
      await git.sync({ repoPath: REPO, action, ...(branch ? { branch } : {}) });
      const sub = action.startsWith('stash') ? 'stash' : (action.split('_')[0] ?? action);
      return calls.map((c) => gitArgs(c, sub)).find((a) => a.length > 0) ?? [];
    };

    expect(await argsFor('push', 'feat/x')).toEqual([
      'push',
      'origin',
      'refs/heads/feat/x:refs/heads/feat/x',
    ]);
    expect(await argsFor('push')).toEqual(['push']);
    expect(await argsFor('pull', 'main')).toEqual(['pull', 'origin', 'main']);
    expect(await argsFor('pull_origin')).toEqual(['pull', 'origin']);
    expect(await argsFor('fetch', 'main')).toEqual(['fetch', 'origin', 'main']);
    expect(await argsFor('fetch_origin')).toEqual(['fetch', 'origin']);
    expect(await argsFor('stash_pop')).toEqual(['stash', 'pop']);
  });

  test('stash_push reports applied only when git creates a new stash', async () => {
    const stashService = (before: string | null, after: string | null): GitService => {
      let pushed = false;
      return scriptedService((argv) => {
        if (argv.includes('stash') && argv.includes('push')) {
          pushed = true;
          return ok('');
        }
        if (argv.includes('refs/stash')) {
          const oid = pushed ? after : before;
          return oid ? ok(`${oid}\n`) : fail();
        }
        return undefined;
      }, []);
    };

    // Clean worktree: `git stash push -u` succeeds without creating a stash.
    expect(
      (await stashService(null, null).sync({ repoPath: REPO, action: 'stash_push' })).applied,
    ).toBe(false);
    expect(
      (
        await stashService('b'.repeat(40), 'b'.repeat(40)).sync({
          repoPath: REPO,
          action: 'stash_push',
        })
      ).applied,
    ).toBe(false);
    expect(
      (await stashService(null, 'c'.repeat(40)).sync({ repoPath: REPO, action: 'stash_push' }))
        .applied,
    ).toBe(true);
    expect(
      (
        await stashService('b'.repeat(40), 'c'.repeat(40)).sync({
          repoPath: REPO,
          action: 'stash_push',
        })
      ).applied,
    ).toBe(true);
  });

  test('a failed sync command rejects instead of reporting success', async () => {
    const git = scriptedService((argv) => (argv.includes('push') ? fail() : undefined), []);
    await expect(git.sync({ repoPath: REPO, action: 'push', branch: 'main' })).rejects.toThrow();
  });
});
