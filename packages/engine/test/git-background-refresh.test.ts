import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitBackgroundRefresher } from '../src/git/background-refresh';
import { GitService } from '../src/git/service';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGitSync(cwd: string, args: string[]): void {
  const proc = Bun.spawnSync(['git', ...args], {
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${proc.stderr.toString()}`);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('GitService FETCH_HEAD preservation & GitBackgroundRefresher', () => {
  test('backgroundFetch preserves FETCH_HEAD byte-for-byte and getAheadBehind uses local refs', async () => {
    const root = makeTempDir('usagii-git-bg-');
    const bareRemote = join(root, 'remote.git');
    const workRepo = join(root, 'work');
    const secondClone = join(root, 'other');

    runGitSync(root, ['init', '--bare', bareRemote]);
    runGitSync(root, ['clone', bareRemote, workRepo]);
    runGitSync(workRepo, ['config', 'user.email', 'test@usagii.dev']);
    runGitSync(workRepo, ['config', 'user.name', 'Test']);
    writeFileSync(join(workRepo, 'README.md'), 'init\n', 'utf8');
    runGitSync(workRepo, ['add', 'README.md']);
    runGitSync(workRepo, ['commit', '-m', 'init']);
    runGitSync(workRepo, ['push', '-u', 'origin', 'HEAD']);

    // Create 1 remote-only commit from a second clone so workRepo is 1 behind after fetch
    runGitSync(root, ['clone', bareRemote, secondClone]);
    runGitSync(secondClone, ['config', 'user.email', 'test@usagii.dev']);
    runGitSync(secondClone, ['config', 'user.name', 'Test']);
    writeFileSync(join(secondClone, 'remote.txt'), 'remote\n', 'utf8');
    runGitSync(secondClone, ['add', 'remote.txt']);
    runGitSync(secondClone, ['commit', '-m', 'remote commit']);
    runGitSync(secondClone, ['push']);

    // Create 1 local-only commit in workRepo so workRepo is 1 ahead
    writeFileSync(join(workRepo, 'local.txt'), 'local\n', 'utf8');
    runGitSync(workRepo, ['add', 'local.txt']);
    runGitSync(workRepo, ['commit', '-m', 'local commit']);

    const fetchHeadPath = join(workRepo, '.git', 'FETCH_HEAD');
    const sentinel = 'sentinel-fetch-head-bytes\n';
    writeFileSync(fetchHeadPath, sentinel, 'utf8');

    const git = new GitService();
    const refresher = new GitBackgroundRefresher({
      git,
      cooldownMs: 60_000,
    });

    const snapshot = await refresher.scheduleRefresh(workRepo);
    expect(snapshot?.fetched).toBe(true);
    expect(snapshot?.aheadBehind.ahead).toBe(1);
    expect(snapshot?.aheadBehind.behind).toBe(1);
    expect(existsSync(fetchHeadPath)).toBe(true);
    expect(readFileSync(fetchHeadPath, 'utf8')).toBe(sentinel);

    // Cooldown suppresses redundant immediate refresh
    expect(refresher.scheduleRefresh(workRepo)).toBeNull();
    expect(refresher.latest(workRepo)?.aheadBehind).toEqual(snapshot?.aheadBehind);
    refresher.dispose();
    expect(refresher.latest(workRepo)).toBeUndefined();
  });

  test('a failing refresh never surfaces an unhandled rejection and still starts the cooldown', async () => {
    let now = 1_000;
    let calls = 0;
    const refresher = new GitBackgroundRefresher({
      git: {
        backgroundFetch: async () => {
          calls += 1;
          throw new Error('remote down');
        },
        getAheadBehind: async () => ({ ahead: 0, behind: 0, upstream: null }),
      },
      cooldownMs: 30_000,
      now: () => now,
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    try {
      // Fire-and-forget, exactly as WorkspaceService calls it.
      void refresher.scheduleRefresh('/repo');
      await Bun.sleep(20);
      expect(unhandled).toEqual([]);
      expect(refresher.latest('/repo')).toBeUndefined();
      expect(refresher.scheduleRefresh('/repo')).toBeNull(); // cooldown after failure
      now += 30_001;
      await expect(refresher.scheduleRefresh('/repo')).rejects.toThrow('remote down');
      expect(calls).toBe(2);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      refresher.dispose();
    }
  });

  test('bounds cached snapshots and cooldown entries to maxEntries', async () => {
    let calls = 0;
    const refresher = new GitBackgroundRefresher({
      git: {
        backgroundFetch: async () => {
          calls += 1;
          return true;
        },
        getAheadBehind: async () => ({ ahead: 0, behind: 0, upstream: 'origin/main' }),
      },
      cooldownMs: 60_000,
      maxEntries: 2,
    });

    await refresher.scheduleRefresh('/repo-a');
    await refresher.scheduleRefresh('/repo-b');
    await refresher.scheduleRefresh('/repo-c');

    expect(refresher.latest('/repo-a')).toBeUndefined();
    expect(refresher.latest('/repo-b')?.repoPath).toBe('/repo-b');
    expect(refresher.latest('/repo-c')?.repoPath).toBe('/repo-c');
    // /repo-a was evicted from lastRunAt as well, so it can be scheduled again immediately
    expect(await refresher.scheduleRefresh('/repo-a')).not.toBeNull();
    expect(calls).toBe(4);
    refresher.dispose();
  });
});
