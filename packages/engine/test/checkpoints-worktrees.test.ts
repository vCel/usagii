import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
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
import { agentEventSchema, CHECKPOINT_REF_PREFIX } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';
import {
  asAsyncCheckpointStore,
  type CheckpointStore,
  createCheckpointStore,
} from '../src/db/checkpoint-store';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import {
  CheckpointManager,
  type CheckpointManagerEvent,
  checkpointRefName,
  isMutatingCommand,
} from '../src/git/checkpoint-manager';
import {
  applyLineEnding,
  preferredLineEnding,
  resolveEditorconfigEol,
} from '../src/git/line-endings';
import type { GitExecFn } from '../src/git/service';
import type { GitRoute } from '../src/git/which-git';
import { WorktreeManager } from '../src/git/worktree-manager';
import { DurableChatService } from '../src/turns/durable-chat';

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

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function makeRepo(): string {
  const repo = tempDir('usagii-ckpt-');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'user.name', 'test');
  git(repo, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(repo, 'a.txt'), 'a\nb\nc\n');
  writeFileSync(join(repo, '.gitignore'), 'ignored.log\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'init');
  return repo;
}

/** Native git argv runner honouring `env` and `stdin` (the production runner does the same on Windows). */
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

/** Linux-hosted tests run git natively; production resolves `git.exe` / `wsl.exe -d` routes. */
const nativeRoute = (root: string): GitRoute => ({ env: 'windows', command: ['git', '-C', root] });

function setup(): {
  readonly store: CheckpointStore;
  readonly manager: CheckpointManager;
  readonly events: CheckpointManagerEvent[];
} {
  const db = new Database(':memory:', { strict: true });
  db.run('PRAGMA foreign_keys = ON');
  runMigrations(db, MIGRATIONS);
  let tick = 1_000;
  const store = createCheckpointStore(db, () => {
    tick += 1;
    return tick;
  });
  const events: CheckpointManagerEvent[] = [];
  const manager = new CheckpointManager({
    store: asAsyncCheckpointStore(store),
    execGit: nativeExec,
    resolveRoute: nativeRoute,
    onEvent: (e) => {
      events.push(e);
    },
    log: () => undefined,
  });
  return { store, manager, events };
}

/** Everything a checkpoint must never change in the user's repo. */
function userGitState(repo: string) {
  return {
    log: git(repo, 'log', '--format=%H %s'),
    stash: git(repo, 'stash', 'list'),
    head: git(repo, 'rev-parse', 'HEAD'),
    branches: git(repo, 'branch', '--list'),
    index: git(repo, 'ls-files', '--stage'),
    cached: git(repo, 'diff', '--cached'),
  };
}

const THREAD = '11111111-1111-4111-8111-111111111111';
const TURN_1 = '22222222-2222-4222-8222-222222222221';
const TURN_2 = '22222222-2222-4222-8222-222222222222';

describe('shared checkpoint contracts', () => {
  test('checkpoint AgentEvent variants parse and reject unknown keys', () => {
    expect(
      agentEventSchema.safeParse({
        v: 1,
        kind: 'checkpoint_created',
        turnId: TURN_1,
        threadId: THREAD,
        checkpointKind: 'git',
        blobCount: 2,
      }).success,
    ).toBe(true);
    expect(
      agentEventSchema.safeParse({
        v: 1,
        kind: 'checkpoint_rewound',
        turnId: TURN_1,
        threadId: THREAD,
        mode: 'symbol',
        rewoundTurnIds: [],
        restoredCount: 1,
        removedCount: 0,
        filePath: 'src/a.ts',
        symbolName: 'foo',
      }).success,
    ).toBe(true);
    expect(
      agentEventSchema.safeParse({
        v: 1,
        kind: 'checkpoint_rewound',
        turnId: TURN_1,
        threadId: THREAD,
        mode: 'turn',
        rewoundTurnIds: [],
        restoredCount: 0,
        removedCount: 0,
        filePath: '../escape.ts',
      }).success,
    ).toBe(false);
  });
});

describe('isMutatingCommand', () => {
  test('read-only commands are not mutating; anything else fails closed', () => {
    for (const cmd of ['ls -la', 'git status --porcelain', 'rg foo src', 'cat a.txt | wc -l']) {
      expect(isMutatingCommand(cmd)).toBe(false);
    }
    for (const cmd of [
      'bun install',
      'echo hi > a.txt',
      'git checkout -- .',
      'find . -delete',
      'ls && rm -rf x',
      'cat a | tee b',
      'node script.js',
    ]) {
      expect(isMutatingCommand(cmd)).toBe(true);
    }
  });
});

describe('CheckpointManager (real git)', () => {
  test('captures one snapshot per turn on a dirty tree without touching log, stash, index or HEAD', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'a.txt'), 'a\nDIRTY\nc\n');
    writeFileSync(join(repo, 'notes.md'), 'untracked\n');
    git(repo, 'add', 'a.txt');
    const before = userGitState(repo);
    const { store, manager, events } = setup();

    const [first, second] = await Promise.all([
      manager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_1, worktreeRoot: repo }),
      manager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_1, worktreeRoot: repo }),
    ]);
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_1, worktreeRoot: repo });

    expect(first?.checkpointId).toBe(second?.checkpointId as string);
    expect(first?.kind).toBe('git');
    expect(first?.untrackedComplete).toBe(true);
    expect(store.listCheckpoints({ threadId: THREAD })).toHaveLength(1);
    expect(events.filter((e) => e.kind === 'checkpoint_created')).toHaveLength(1);
    expect(userGitState(repo)).toEqual(before);

    const ref = checkpointRefName(THREAD, TURN_1);
    expect(ref.startsWith(`${CHECKPOINT_REF_PREFIX}/`)).toBe(true);
    const pinned = git(repo, 'rev-parse', ref).trim();
    expect(pinned).toBe(first?.treeOid as string);
    // The stash commit holds the dirty tracked content; untracked files ride in blobs.
    expect(git(repo, 'show', `${pinned}:a.txt`)).toBe('a\nDIRTY\nc\n');
    const blobs = store.listBlobs({ checkpointId: first?.checkpointId as string });
    expect(blobs.map((b) => [b.relPath, b.source])).toEqual([['notes.md', 'untracked']]);
  });

  test('full-turn rewind restores tracked, untracked and ignored files and deletes created files', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'a.txt'), 'a\nDIRTY\nc\n');
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    writeFileSync(join(repo, 'ignored.log'), 'log v1\n');
    const before = userGitState(repo);
    const { store, manager, events } = setup();

    // Turn 1 edits a tracked file, an untracked file, an ignored file and creates two files.
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: repo,
      filePath: join(repo, 'ignored.log'),
    });
    writeFileSync(join(repo, 'a.txt'), 'a\nAGENT\nc\n');
    writeFileSync(join(repo, 'notes.md'), 'agent rewrote\n');
    writeFileSync(join(repo, 'ignored.log'), 'log v2\n');
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'new.ts'), 'export {};\n');
    writeFileSync(join(repo, 'tracked-new.txt'), 'staged by agent\n');
    git(repo, 'add', 'tracked-new.txt');

    // Turn 2 (a terminal mutation) deletes the original tracked file.
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_2, worktreeRoot: repo });
    rmSync(join(repo, 'a.txt'));

    const result = await manager.rewindToTurn(THREAD, TURN_1);
    expect(result.rewound).toBe(true);
    expect(result.rewoundTurnIds).toEqual([TURN_1, TURN_2]);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nDIRTY\nc\n');
    expect(readFileSync(join(repo, 'notes.md'), 'utf8')).toBe('mine\n');
    expect(readFileSync(join(repo, 'ignored.log'), 'utf8')).toBe('log v1\n');
    expect(existsSync(join(repo, 'src', 'new.ts'))).toBe(false);
    expect(existsSync(join(repo, 'tracked-new.txt'))).toBe(false);
    expect(result.removedFiles).toEqual(expect.arrayContaining(['src/new.ts', 'tracked-new.txt']));
    expect(result.restoredFiles).toEqual(
      expect.arrayContaining(['a.txt', 'notes.md', 'ignored.log']),
    );

    // No history, stash or branch pollution; the only index change is the user's own `git add`.
    const after = userGitState(repo);
    expect(after.log).toBe(before.log);
    expect(after.stash).toBe('');
    expect(after.head).toBe(before.head);
    expect(after.branches).toBe(before.branches);
    expect(readdirSync(join(repo, '.git')).filter((f) => f.startsWith('usagii-rewind-'))).toEqual(
      [],
    );

    expect(store.listCheckpoints({ threadId: THREAD }).every((c) => c.rewoundAt !== null)).toBe(
      true,
    );
    const rewound = events.find((e) => e.kind === 'checkpoint_rewound');
    expect(rewound).toMatchObject({ mode: 'turn', rewoundTurnIds: [TURN_1, TURN_2] });
    // A rewound checkpoint cannot be rewound again.
    expect((await manager.rewindToTurn(THREAD, TURN_2)).rewound).toBe(false);
  });

  test('a clean tree pins HEAD and rewinds a later edit', async () => {
    const repo = makeRepo();
    const { manager } = setup();
    const cp = await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: repo,
    });
    expect(cp?.treeOid).toBe(git(repo, 'rev-parse', 'HEAD').trim());
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    await manager.rewindToTurn(THREAD, TURN_1);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('a\nb\nc\n');
    expect(git(repo, 'status', '--porcelain')).toBe('');
  });

  test('non-git roots fall back to first-touch file blobs', async () => {
    const root = tempDir('usagii-ckpt-plain-');
    writeFileSync(join(root, 'keep.txt'), 'original\n');
    const { manager } = setup();
    const target = join(root, 'keep.txt');
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: target,
    });
    writeFileSync(target, 'edit 1\n');
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: target,
    });
    writeFileSync(target, 'edit 2\n');
    const created = join(root, 'created.txt');
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: created,
    });
    writeFileSync(created, 'new\n');

    const cp = await manager.getCheckpoint(THREAD, TURN_1);
    expect(cp?.kind).toBe('blobs');
    const result = await manager.rewindToTurn(THREAD, TURN_1);
    expect(result.rewound).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('original\n');
    expect(existsSync(created)).toBe(false);
  });

  test('AST-scoped rollback splices one function and keeps sibling edits and CRLF endings', async () => {
    const repo = makeRepo();
    const original = [
      'export function alpha(): number {',
      '  return 1;',
      '}',
      '',
      'export const Beta = () => {',
      "  return 'beta';",
      '};',
      '',
    ].join('\r\n');
    writeFileSync(join(repo, 'mod.ts'), original);
    git(repo, 'add', 'mod.ts');
    git(repo, 'commit', '-qm', 'mod');
    const { manager, events } = setup();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_1, worktreeRoot: repo });

    const edited = [
      'export function alpha(): number {',
      '  const doubled = 2;',
      '  return doubled;',
      '}',
      '',
      'export const Beta = () => {',
      "  return 'BETA!';",
      '};',
      '',
      'export function gamma(): void {}',
      '',
    ].join('\r\n');
    writeFileSync(join(repo, 'mod.ts'), edited);

    const res = await manager.rewindSymbol(THREAD, TURN_1, 'mod.ts', 'alpha');
    expect(res).toMatchObject({ reverted: true, symbolName: 'alpha', startLine: 1, endLine: 3 });
    const now = readFileSync(join(repo, 'mod.ts'), 'utf8');
    expect(now).toBe(
      [
        'export function alpha(): number {',
        '  return 1;',
        '}',
        '',
        'export const Beta = () => {',
        "  return 'BETA!';",
        '};',
        '',
        'export function gamma(): void {}',
        '',
      ].join('\r\n'),
    );

    // Component bindings are addressable too.
    const beta = await manager.rewindSymbol(THREAD, TURN_1, 'mod.ts', 'Beta');
    expect(beta.reverted).toBe(true);
    expect(readFileSync(join(repo, 'mod.ts'), 'utf8')).toContain("return 'beta';");
    expect(readFileSync(join(repo, 'mod.ts'), 'utf8')).toContain('function gamma');

    expect(await manager.rewindSymbol(THREAD, TURN_1, 'mod.ts', 'gamma')).toEqual({
      reverted: false,
      reason: 'symbol_not_in_checkpoint',
    });
    expect(await manager.rewindSymbol(THREAD, TURN_1, '../x.ts', 'alpha')).toEqual({
      reverted: false,
      reason: 'invalid_path',
    });
    expect(
      events.filter((e) => e.kind === 'checkpoint_rewound' && e.mode === 'symbol'),
    ).toHaveLength(2);
  });
});

/**
 * Exercises the production WSL route on a Linux host: argv arrives as
 * `wsl.exe -d Test --exec [env K=V] git -C <linux path> …` and runs natively once the prefix is
 * stripped; UNC probes (`\\wsl.localhost\Test\…`) map back to the Linux path.
 */
const wslRoute = (root: string): GitRoute => ({
  env: 'wsl',
  distro: 'Test',
  command: ['git', '-C', root],
});
const wslShimExec: GitExecFn = (argv, options) => {
  expect(argv.slice(0, 4)).toEqual(['wsl.exe', '-d', 'Test', '--exec']);
  return nativeExec(argv.slice(4), options);
};
const uncToLinux = (p: string): string =>
  p.replace(/^\\\\wsl\.localhost\\Test/, '').replaceAll('\\', '/');

describe('WorktreeManager lifecycle (real git over the WSL route)', () => {
  test.skipIf(process.platform === 'win32')(
    'creates a branch worktree and a detached worktree, polls status safely, then removes both',
    async () => {
      const repo = makeRepo();
      const manager = new WorktreeManager({
        execGit: wslShimExec,
        resolveRoute: wslRoute,
        pathExists: (p) => existsSync(uncToLinux(p)),
      });

      const branched = await manager.createWorktree({ repoPath: repo, slug: 'feature' });
      expect(branched.worktreePath).toBe(`${repo}-feature`);
      dirs.push(branched.worktreePath);
      expect(branched.branch).toBe('usagii/feature');
      expect(branched.detached).toBe(false);
      expect(branched.headOid).toBe(git(repo, 'rev-parse', 'HEAD').trim());

      const detached = await manager.createWorktree({
        repoPath: repo,
        slug: 'scratch',
        detach: true,
      });
      dirs.push(detached.worktreePath);
      expect(detached.detached).toBe(true);
      expect(git(detached.worktreePath, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('HEAD');

      writeFileSync(join(branched.worktreePath, 'a.txt'), 'edited\n');
      writeFileSync(join(branched.worktreePath, 'new.txt'), 'new\n');
      const fetchHead = join(repo, '.git', 'FETCH_HEAD');
      writeFileSync(fetchHead, 'deadbeef\t\tbranch main of origin\n');
      const wtGitDir = git(branched.worktreePath, 'rev-parse', '--absolute-git-dir').trim();
      const indexBefore = readFileSync(join(wtGitDir, 'index'));

      const [a, b] = await Promise.all([
        manager.pollStatusSafe({ worktreePath: branched.worktreePath }),
        manager.pollStatusSafe({ worktreePath: branched.worktreePath }),
      ]);
      expect(a).toBe(b);
      expect(a).toMatchObject({
        skipped: false,
        branch: 'usagii/feature',
        changedCount: 1,
        untrackedCount: 1,
        dirty: true,
      });
      // Status never fetched (FETCH_HEAD intact) and never refreshed the worktree index.
      expect(readFileSync(fetchHead, 'utf8')).toBe('deadbeef\t\tbranch main of origin\n');
      expect(readFileSync(join(wtGitDir, 'index'))).toEqual(indexBefore);

      // A held index lock skips the poll instead of contending with the other git process.
      const lock = join(wtGitDir, 'index.lock');
      writeFileSync(lock, '');
      expect(await manager.pollStatusSafe({ worktreePath: branched.worktreePath })).toEqual({
        skipped: true,
        reason: 'index_locked',
      });
      rmSync(lock);

      await expect(
        manager.removeWorktree({ repoPath: repo, worktreePath: repo }),
      ).rejects.toMatchObject({
        code: 'invalid_worktree',
      });
      await expect(
        manager.removeWorktree({ repoPath: repo, worktreePath: branched.worktreePath }),
      ).rejects.toMatchObject({ code: 'git_failed' });
      await manager.removeWorktree({
        repoPath: repo,
        worktreePath: branched.worktreePath,
        force: true,
        deleteBranch: 'usagii/feature',
      });
      await manager.removeWorktree({ repoPath: repo, worktreePath: detached.worktreePath });
      expect(existsSync(branched.worktreePath)).toBe(false);
      expect(existsSync(detached.worktreePath)).toBe(false);
      expect(git(repo, 'branch', '--list', 'usagii/*')).toBe('');
      expect(git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
    },
  );

  test('rejects a WSL UNC worktreePath from a different distro before calling git', async () => {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'wsl', distro: 'Ubuntu', command: ['git', '-C', '/repo'] }),
    });
    await expect(
      manager.removeWorktree({
        repoPath: '\\\\wsl.localhost\\Ubuntu\\repo',
        worktreePath: '\\\\wsl.localhost\\Debian\\repo-feat',
        force: true,
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls).toHaveLength(0);
  });
});

describe('line ending preservation on brokered writes', () => {
  test('CRLF files stay CRLF, new files follow .editorconfig, mixed content is left alone', async () => {
    const root = tempDir('usagii-eol-');
    writeFileSync(
      join(root, '.editorconfig'),
      'root = true\n\n[*]\nend_of_line = lf\n\n[*.{bat,cmd}]\nend_of_line = crlf\n',
    );
    writeFileSync(join(root, 'win.txt'), 'one\r\ntwo\r\n');
    const broker = new WorktreeBroker({ worktreeRoot: root, authorizeMutation: async () => true });

    await broker.writeTextFile({ path: 'win.txt', content: 'one\ntwo\nthree\n' });
    expect(readFileSync(join(root, 'win.txt'), 'utf8')).toBe('one\r\ntwo\r\nthree\r\n');

    await broker.writeTextFile({ path: 'run.cmd', content: 'echo a\necho b\n' });
    expect(readFileSync(join(root, 'run.cmd'), 'utf8')).toBe('echo a\r\necho b\r\n');

    await broker.writeTextFile({ path: 'src/new.ts', content: 'a\r\nb\r\n' });
    expect(readFileSync(join(root, 'src', 'new.ts'), 'utf8')).toBe('a\nb\n');

    expect(applyLineEnding('a\r\nb\nc', 'crlf')).toBe('a\r\nb\r\nc');
    const fs = { existsSync, readFileSync: (p: string) => readFileSync(p, 'utf8') };
    expect(
      preferredLineEnding({
        rootDir: root,
        absPath: join(root, 'x.md'),
        existing: 'a\r\nb\nc\r\nd\n',
        fs,
      }),
    ).toBe('lf');
  });

  test('.editorconfig glob matching runs in bounded time on pathological wildcard patterns', () => {
    const root = tempDir('usagii-redos-');
    const evil = `${'*a'.repeat(16)}b`;
    writeFileSync(join(root, '.editorconfig'), `root = true\n\n[${evil}]\nend_of_line = crlf\n`);
    const fs = { existsSync, readFileSync: (p: string) => readFileSync(p, 'utf8') };
    const start = performance.now();
    const eol = resolveEditorconfigEol(root, join(root, `${'a'.repeat(32)}.txt`), fs);
    const elapsedMs = performance.now() - start;
    expect(eol).toBeNull();
    expect(elapsedMs).toBeLessThan(100);
  });

  test('a mutating terminal command reaches onBeforeTerminal after approval and before it spawns', async () => {
    const root = tempDir('usagii-term-');
    const order: string[] = [];
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => {
        order.push('approved');
        return true;
      },
      onBeforeTerminal: (line) => {
        order.push(`hook:${line}`);
      },
      spawnImpl: (() => {
        order.push('spawn');
        throw new Error('spawn stubbed');
      }) as never,
    });
    // On a Linux host the spawn spec refuses a POSIX root (Windows/WSL only) after the hook ran.
    await broker.terminalCreate({ command: 'git', args: ['--version'] }).catch(() => undefined);
    expect(order.slice(0, 2)).toEqual(['approved', 'hook:git --version']);
  });

  test('terminalCreate does not spawn if disposeAll or abort signal fires during onBeforeTerminal', async () => {
    const root = tempDir('usagii-term-stop-');
    let spawned = false;
    let releaseHook: (() => void) | undefined;
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeTerminal: () =>
        new Promise<void>((res) => {
          releaseHook = res;
        }),
      spawnImpl: (() => {
        spawned = true;
        throw new Error('should not spawn');
      }) as never,
    });

    const ac = new AbortController();
    const pending = broker.terminalCreate(
      { command: 'git', args: ['status'] },
      { signal: ac.signal },
    );
    // Wait until onBeforeTerminal is awaiting, then dispose + abort.
    await new Promise((r) => setTimeout(r, 10));
    await broker.disposeAll();
    ac.abort();
    releaseHook?.();
    await expect(pending).rejects.toMatchObject({ code: 'terminal_failed' });
    expect(spawned).toBe(false);
  });
});

describe('PR #6 review hardening regressions', () => {
  test('isMutatingCommand rejects mutating git options like --output and reflog expire', () => {
    expect(isMutatingCommand('git diff --output=changes.patch')).toBe(true);
    expect(isMutatingCommand('git diff --output changes.patch')).toBe(true);
    expect(isMutatingCommand('git diff --ext-diff')).toBe(true);
    expect(isMutatingCommand('git reflog expire --all')).toBe(true);
    expect(isMutatingCommand('git -c core.fsmonitor=evil status')).toBe(true);
    expect(isMutatingCommand('git status --porcelain')).toBe(false);
    expect(isMutatingCommand('git diff --stat -- a.txt')).toBe(false);
  });

  test.skipIf(process.platform === 'win32')(
    'capturePreEdit does not record absence when an existing file fails to read',
    async () => {
      const root = tempDir('usagii-unreadable-');
      const file = join(root, 'secret.txt');
      writeFileSync(file, 'original\n');
      chmodSync(file, 0o200);
      try {
        const { manager, store } = setup();
        const res = await manager.capturePreEdit({
          threadId: THREAD,
          turnId: TURN_1,
          worktreeRoot: root,
          filePath: file,
        });
        expect(res).toBeNull();
        const cp = store.getCheckpoint({ threadId: THREAD, turnId: TURN_1 });
        expect(cp).not.toBeNull();
        expect(store.listBlobs({ checkpointId: cp!.checkpointId })).toEqual([]);
      } finally {
        chmodSync(file, 0o600);
      }
    },
  );

  test('rewindToTurn does not replay blobs from another worktree or mark its checkpoints rewound', async () => {
    const wtA = tempDir('usagii-wtA-');
    const wtB = tempDir('usagii-wtB-');
    writeFileSync(join(wtA, 'settings.json'), '{"a":1}\n');
    writeFileSync(join(wtB, 'settings.json'), '{"b":2}\n');

    const { manager, store } = setup();
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: wtA,
      filePath: join(wtA, 'settings.json'),
    });
    writeFileSync(join(wtA, 'settings.json'), '{"a":99}\n');

    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_2,
      worktreeRoot: wtB,
      filePath: join(wtB, 'settings.json'),
    });
    writeFileSync(join(wtB, 'settings.json'), '{"b":99}\n');

    const res = await manager.rewindToTurn(THREAD, TURN_1);
    expect(res.rewound).toBe(true);
    expect(res.rewoundTurnIds).toEqual([TURN_1]);
    expect(readFileSync(join(wtA, 'settings.json'), 'utf8')).toBe('{"a":1}\n');
    expect(readFileSync(join(wtB, 'settings.json'), 'utf8')).toBe('{"b":99}\n');
    expect(store.getCheckpoint({ threadId: THREAD, turnId: TURN_2 })?.rewoundAt).toBeNull();
  });

  test('partial rewind stays retryable and retry does not overwrite already-restored files', async () => {
    const root = tempDir('usagii-partial-');
    const fileA = join(root, 'a.txt');
    const fileB = join(root, 'b.txt');
    writeFileSync(fileA, 'v1\n');

    const { manager, store } = setup();
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: fileA,
    });
    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: fileB,
    });
    writeFileSync(fileA, 'v2\n');
    // Replace turn-created `b.txt` with a directory so attempt 1 skips it.
    mkdirSync(fileB);
    writeFileSync(join(fileB, 'keep.txt'), 'keep\n');

    const first = await manager.rewindToTurn(THREAD, TURN_1);
    expect(first.rewound).toBe(false);
    expect(first.restoredFiles).toEqual(['a.txt']);
    expect(first.skippedFiles).toEqual(['b.txt']);
    expect(first.skippedReasons['b.txt']).toBe('now_a_directory');
    expect(store.getCheckpoint({ threadId: THREAD, turnId: TURN_1 })?.rewoundAt).toBeNull();

    // User edits `a.txt` after partial restore and moves directory `b.txt` out of the way.
    writeFileSync(fileA, 'user-edit-after-partial\n');
    rmSync(fileB, { recursive: true, force: true });
    writeFileSync(fileB, 'turn-created\n');

    const retry = await manager.rewindToTurn(THREAD, TURN_1);
    expect(retry.rewound).toBe(true);
    expect(retry.removedFiles).toEqual(['b.txt']);
    expect(existsSync(fileB)).toBe(false);
    // Already-restored `a.txt` was NOT overwritten on retry.
    expect(readFileSync(fileA, 'utf8')).toBe('user-edit-after-partial\n');
    expect(store.getCheckpoint({ threadId: THREAD, turnId: TURN_1 })?.rewoundAt).not.toBeNull();
  });

  test('rewindSymbol splices exact span, keeps same-line siblings and mixed EOLs, and detects concurrent edits', async () => {
    const repo = makeRepo();
    const before = 'function f() { return 1; } const sibling = 1;\r\nconst tail = 2;\n';
    writeFileSync(join(repo, 'mix.ts'), before);
    git(repo, 'add', 'mix.ts');
    git(repo, 'commit', '-qm', 'mix');

    const { manager } = setup();
    await manager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_1, worktreeRoot: repo });

    const after = 'function f() { return 999; } const sibling = 2;\r\nconst tail = 3;\n';
    writeFileSync(join(repo, 'mix.ts'), after);

    const res = await manager.rewindSymbol(THREAD, TURN_1, 'mix.ts', 'f');
    expect(res).toMatchObject({ reverted: true, symbolName: 'f', startLine: 1, endLine: 1 });
    expect(readFileSync(join(repo, 'mix.ts'), 'utf8')).toBe(
      'function f() { return 1; } const sibling = 2;\r\nconst tail = 3;\n',
    );

    // Concurrent edit during rewindSymbol is rejected with `file_changed`.
    writeFileSync(join(repo, 'mix.ts'), before);
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    let mutatedDuringCatFile = false;
    const racingManager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      resolveRoute: nativeRoute,
      execGit: async (argv, opts) => {
        const out = await nativeExec(argv, opts);
        if (!mutatedDuringCatFile && argv.includes('cat-file')) {
          mutatedDuringCatFile = true;
          writeFileSync(
            join(repo, 'mix.ts'),
            'function f() { return 999; } const sibling = 42;\r\nconst tail = 3;\n',
          );
        }
        return out;
      },
      log: () => {},
    });
    await racingManager.ensureCheckpoint({ threadId: THREAD, turnId: TURN_1, worktreeRoot: repo });
    writeFileSync(join(repo, 'mix.ts'), after);
    const conflict = await racingManager.rewindSymbol(THREAD, TURN_1, 'mix.ts', 'f');
    expect(conflict).toEqual({ reverted: false, reason: 'file_changed' });
    expect(readFileSync(join(repo, 'mix.ts'), 'utf8')).toContain('const sibling = 42;');
  });

  test('captureOnce falls back to blobs instead of pinning HEAD when git stash create fails', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'a.txt'), '<<<<<<< conflict\n');
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      resolveRoute: nativeRoute,
      execGit: async (argv, opts) => {
        if (argv.includes('stash') && argv.includes('create')) {
          return { exitCode: 128, stdout: '', stderr: 'unmerged files' };
        }
        return nativeExec(argv, opts);
      },
      log: () => {},
    });
    const cp = await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: repo,
      filePath: join(repo, 'a.txt'),
    });
    expect(cp?.kind).toBe('blobs');
    expect(cp?.treeOid).toBeNull();
    writeFileSync(join(repo, 'a.txt'), 'agent edit\n');
    const rew = await manager.rewindToTurn(THREAD, TURN_1);
    expect(rew.rewound).toBe(true);
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('<<<<<<< conflict\n');
  });

  test.skipIf(process.platform === 'win32')(
    'preserves trailing-space Git filenames through capture and restore',
    async () => {
      const repo = makeRepo();
      writeFileSync(join(repo, 'notes.txt'), 'plain\n');
      writeFileSync(join(repo, 'notes.txt '), 'trailing-space\n');

      const { manager } = setup();
      const cp = await manager.ensureCheckpoint({
        threadId: THREAD,
        turnId: TURN_1,
        worktreeRoot: repo,
      });
      expect(cp?.untrackedComplete).toBe(true);

      writeFileSync(join(repo, 'notes.txt'), 'plain-edited\n');
      writeFileSync(join(repo, 'notes.txt '), 'trailing-edited\n');

      const rew = await manager.rewindToTurn(THREAD, TURN_1);
      expect(rew.rewound).toBe(true);
      expect(readFileSync(join(repo, 'notes.txt'), 'utf8')).toBe('plain\n');
      expect(readFileSync(join(repo, 'notes.txt '), 'utf8')).toBe('trailing-space\n');
    },
  );

  test('refuses Git restore before checkout when tracked file collides with an uncaptured untracked directory', async () => {
    const repo = makeRepo();
    writeFileSync(join(repo, 'collision'), 'tracked-v1\n');
    git(repo, 'add', 'collision');
    git(repo, 'commit', '-qm', 'add collision file');
    // Force incomplete untracked capture via maxUntrackedFiles: 0.
    writeFileSync(join(repo, 'pre-untracked.txt'), 'hi\n');
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      execGit: nativeExec,
      resolveRoute: nativeRoute,
      maxUntrackedFiles: 0,
      log: () => {},
    });

    const cp = await manager.ensureCheckpoint({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: repo,
    });
    expect(cp?.untrackedComplete).toBe(false);

    // Replace tracked file `collision` with an untracked directory containing user data.
    rmSync(join(repo, 'collision'));
    mkdirSync(join(repo, 'collision'));
    writeFileSync(join(repo, 'collision', 'precious.txt'), 'do-not-delete\n');
    writeFileSync(join(repo, 'a.txt'), 'edited-a\n');

    const rew = await manager.rewindToTurn(THREAD, TURN_1);
    expect(rew.rewound).toBe(false);
    expect(rew.skippedReasons._).toBe('untracked_conflict');
    // Nothing was deleted or modified before refusal.
    expect(readFileSync(join(repo, 'collision', 'precious.txt'), 'utf8')).toBe('do-not-delete\n');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('edited-a\n');
  });

  test('refuses rewind before writing when ls-tree fails', async () => {
    const repo = makeRepo();
    const db = new Database(':memory:', { strict: true });
    db.run('PRAGMA foreign_keys = ON');
    runMigrations(db, MIGRATIONS);
    const store = createCheckpointStore(db);
    let failLsTree = false;
    const manager = new CheckpointManager({
      store: asAsyncCheckpointStore(store),
      resolveRoute: nativeRoute,
      execGit: async (argv, opts) => {
        if (failLsTree && argv.includes('ls-tree')) {
          return { exitCode: 128, stdout: '', stderr: 'bad object' };
        }
        return nativeExec(argv, opts);
      },
      log: () => {},
    });

    await manager.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: repo,
      filePath: join(repo, 'a.txt'),
    });
    writeFileSync(join(repo, 'a.txt'), 'changed\n');
    failLsTree = true;

    const rew = await manager.rewindToTurn(THREAD, TURN_1);
    expect(rew.rewound).toBe(false);
    expect(rew.skippedReasons._).toBe('git_failed');
    expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('changed\n');
  });

  test('DurableChatService merges legacy snapshots when a shadow row exists and across pre-v30 + shadow turns (#12)', async () => {
    const root = tempDir('usagii-merged-');
    const fileA = join(root, 'a.txt');
    const fileB = join(root, 'b.txt');
    writeFileSync(fileA, 'a-v0\n');
    writeFileSync(fileB, 'b-v0\n');

    const stubWorker = {
      acpOp: async () => null,
      threadOp: async () => null,
      contextOp: async () => null,
    } as unknown as SqliteWorkerClient;

    const chat = new DurableChatService({
      worker: stubWorker,
      blobStore: new DiskBlobStore(join(root, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: root,
    });
    const priv = chat as unknown as {
      checkpointManager: CheckpointManager;
      checkpointStore: TurnCheckpointStore;
    };

    // Scenario A: shadow row exists for TURN_1 (0 blobs, simulating failed putBlobs),
    // while legacy TurnCheckpointStore captured `a.txt`.
    await priv.checkpointManager.ensureCheckpoint({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
    });
    priv.checkpointStore.capturePreEdit({
      threadId: THREAD,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: fileA,
    });
    writeFileSync(fileA, 'a-edited\n');

    const rewA = await chat.rewindThreadFromTurn({ threadId: THREAD, turnId: TURN_1 });
    expect(rewA.rewound).toBe(true);
    expect(rewA.restoredFiles).toContain('a.txt');
    expect(readFileSync(fileA, 'utf8')).toBe('a-v0\n');

    // Scenario B: pre-v30 legacy TURN_1 followed by shadow-only TURN_2 on a fresh thread.
    const thread2 = '22222222-2222-4222-8222-222222222222';
    writeFileSync(fileA, 'a-v0\n');
    writeFileSync(fileB, 'b-v0\n');
    priv.checkpointStore.capturePreEdit({
      threadId: thread2,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: fileA,
    });
    writeFileSync(fileA, 'a-after-t1\n');
    await priv.checkpointManager.capturePreEdit({
      threadId: thread2,
      turnId: TURN_2,
      worktreeRoot: root,
      filePath: fileA,
    });
    await priv.checkpointManager.capturePreEdit({
      threadId: thread2,
      turnId: TURN_2,
      worktreeRoot: root,
      filePath: fileB,
    });
    writeFileSync(fileA, 'a-after-t2\n');
    writeFileSync(fileB, 'b-after-t2\n');

    const rewB = await chat.rewindThreadFromTurn({ threadId: thread2, turnId: TURN_1 });
    expect(rewB.rewound).toBe(true);
    // Earliest pre-edit snapshot (TURN_1 legacy) wins for `a.txt`, and TURN_2 shadow restores `b.txt`.
    expect(readFileSync(fileA, 'utf8')).toBe('a-v0\n');
    expect(readFileSync(fileB, 'utf8')).toBe('b-v0\n');
  });

  test('DurableChatService captures native mutations only on onBeforeApprovedPermission, not interceptToolCall (#13)', async () => {
    const root = tempDir('usagii-perm-');
    const stubWorker = {
      acpOp: async () => null,
      threadOp: async () => null,
      contextOp: async () => null,
      turn: async () => ({ duplicate: false, seq: '1' }),
    } as unknown as SqliteWorkerClient;
    const registry = new HarnessRegistry();
    registry.setCertification(
      'gemini-cli',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '9.0.0',
        capabilityTestDate: '2026-11-24',
      },
      'gemini',
    );
    let capturedHooks: {
      interceptToolCall?: (call: {
        callId: string;
        name: string;
        arguments: Record<string, unknown>;
      }) => Promise<{ blocked: boolean }>;
      onBeforeApprovedPermission?: (call: {
        callId: string;
        name: string;
        title: string;
        kind: string;
        turnId: string;
      }) => Promise<void> | void;
    } = {};

    const chat = new DurableChatService({
      worker: stubWorker,
      blobStore: new DiskBlobStore(join(root, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      registry,
      defaultWorktreeRoot: root,
      acpAdapterFactory: (input) => {
        capturedHooks = {
          interceptToolCall: input.interceptToolCall,
          onBeforeApprovedPermission: input.onBeforeApprovedPermission,
        };
        return {
          probe: async () => ({
            routeKind: 'officialBinary',
            observableTurnEnd: true,
            toolIntents: true,
            enforceableReadOnly: false,
            modelSelection: true,
            systemPrefixControl: false,
            images: false,
            usage: false,
            nativeApprovals: true,
          }),
          start: () =>
            (async function* () {
              yield { kind: 'done', reason: 'completed' } as const;
            })(),
          requestStop: async () => ({ stopped: true, reason: 'requested' as const }),
          settle: async () => ({
            outcome: 'completed' as const,
            observedEffects: [],
            usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' as const },
          }),
        };
      },
    });
    const priv = chat as unknown as {
      checkpointManager: CheckpointManager;
      launchTurnExecution: (input: Record<string, unknown>) => void;
    };
    const launch = registry.resolveLaunchable('gemini-cli');
    priv.launchTurnExecution({
      threadId: THREAD,
      turnId: TURN_1,
      prompt: 'hi',
      presetId: 'builder',
      route: 'acp',
      harnessId: 'gemini-cli',
      launch,
      committedSeq: null,
      pendingHandoff: null,
      contextCheckpoint: null,
    });

    // Pre-approval interceptToolCall must NOT create a checkpoint.
    await capturedHooks.interceptToolCall?.({
      callId: 'c1',
      name: 'edit:foo',
      arguments: { kind: 'edit', title: 'Edit foo' },
    });
    expect(await priv.checkpointManager.getCheckpoint(THREAD, TURN_1)).toBeNull();

    // Post-approval onBeforeApprovedPermission creates the checkpoint.
    await capturedHooks.onBeforeApprovedPermission?.({
      callId: 'c1',
      name: 'edit:foo',
      title: 'Edit foo',
      kind: 'edit',
      turnId: TURN_1,
    });
    expect(await priv.checkpointManager.getCheckpoint(THREAD, TURN_1)).not.toBeNull();
  });

  test('DurableChatService reserves shared defaultWorktreeRoot across threads during rewind (#17)', async () => {
    const root = tempDir('usagii-shared-root-');
    writeFileSync(join(root, 'a.txt'), 'v1\n');
    const threadA = THREAD;
    const threadB = '33333333-3333-4333-8333-333333333333';
    const stubWorker = {
      acpOp: async () => null,
      threadOp: async () => null,
      contextOp: async () => null,
    } as unknown as SqliteWorkerClient;
    const chat = new DurableChatService({
      worker: stubWorker,
      blobStore: new DiskBlobStore(join(root, '.blobs')),
      principalId: 'p',
      profileId: 'prof',
      defaultWorktreeRoot: root,
    });
    const priv = chat as unknown as {
      checkpointManager: CheckpointManager;
      activeTurns: Map<string, { worktreeRootKey?: string }>;
      rewindingRoots: Set<string>;
    };
    await priv.checkpointManager.capturePreEdit({
      threadId: threadA,
      turnId: TURN_1,
      worktreeRoot: root,
      filePath: join(root, 'a.txt'),
    });
    writeFileSync(join(root, 'a.txt'), 'v2\n');

    // Thread B has an active turn on the same defaultWorktreeRoot -> thread A rewind must refuse.
    const rootKey = root.replaceAll('\\', '/').replace(/\/+$/, '');
    priv.activeTurns.set(threadB, { worktreeRootKey: rootKey });
    await expect(
      chat.rewindThreadFromTurn({ threadId: threadA, turnId: TURN_1 }),
    ).rejects.toMatchObject({ code: 'thread_busy' });
    await expect(
      chat.rewindThreadSymbol({
        threadId: threadA,
        turnId: TURN_1,
        filePath: 'a.txt',
        symbolName: 'f',
      }),
    ).rejects.toMatchObject({ code: 'thread_busy' });
    priv.activeTurns.delete(threadB);

    // Once thread B finishes, thread A's rewind succeeds and releases the root reservation.
    const rew = await chat.rewindThreadFromTurn({ threadId: threadA, turnId: TURN_1 });
    expect(rew.rewound).toBe(true);
    expect(priv.rewindingRoots.size).toBe(0);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('v1\n');
  });
});
