import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL_VERSION } from '@usagii/shared';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import {
  ExternalAppCatalog,
  type ExternalAppLaunchOptions,
  type ExternalAppProbe,
  type ExternalTargetFs,
  launchExternalApp,
  listAvailableExternalApps,
  resolveExternalAppCommand,
  resolveExternalTarget,
} from '../src/workspace/external-apps';
import { WorkspaceService } from '../src/workspace/service';

function makeProbe(options: {
  readonly platform: NodeJS.Platform;
  readonly whichMap?: Record<string, string>;
  readonly existingPaths?: readonly string[];
  readonly env?: Record<string, string>;
  readonly onExists?: (path: string) => void;
}): ExternalAppProbe {
  const existing = new Set((options.existingPaths ?? []).map((p) => p.toLowerCase()));
  return {
    platform: options.platform,
    which: (name) => options.whichMap?.[name] ?? null,
    exists: (p) => {
      options.onExists?.(p);
      return existing.has(p.toLowerCase());
    },
    env: options.env ?? {},
  };
}

type Spawned = { readonly argv: readonly string[]; readonly options?: ExternalAppLaunchOptions };

function recordingLauncher(spawned: Spawned[], result = true) {
  return (argv: readonly string[], options?: ExternalAppLaunchOptions) => {
    spawned.push({ argv, options });
    return result;
  };
}

const WIN_EXPLORER_PROBE = (): ExternalAppProbe =>
  makeProbe({
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    whichMap: { explorer: 'C:\\Windows\\explorer.exe' },
  });

/** Symlinks need Developer Mode or admin on Windows; skip the escape checks when unavailable. */
function canSymlink(): boolean {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-extapp-symlink-probe-'));
  try {
    writeFileSync(join(dir, 'a'), 'a');
    symlinkSync(join(dir, 'a'), join(dir, 'b'));
    return true;
  } catch {
    return false;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** In-memory WSL file system keyed by `\\wsl.localhost\...` paths (case-insensitive). */
function fakeWslFs(entries: Record<string, { readonly real?: string; readonly dir: boolean }>) {
  const map = new Map(Object.entries(entries).map(([k, v]) => [k.toLowerCase(), { ...v, key: k }]));
  const get = (p: string) => {
    const hit = map.get(p.toLowerCase());
    if (!hit) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return hit;
  };
  const fs: ExternalTargetFs = {
    realpathSync: (p) => get(p).real ?? get(p).key,
    existsSync: (p) => map.has(p.toLowerCase()),
    isDirectory: (p) => get(p).dir,
  };
  return fs;
}

describe('External desktop-app detector & launcher', () => {
  test('detects installed Windows IDEs, file explorers, and terminals without assuming missing apps', () => {
    const probe = makeProbe({
      platform: 'win32',
      env: {
        LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
        ProgramFiles: 'C:\\Program Files',
        SystemRoot: 'C:\\Windows',
      },
      whichMap: {
        code: 'C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd',
        wt: 'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe',
      },
      existingPaths: [
        'C:\\Users\\dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
        'C:\\Users\\dev\\AppData\\Local\\Programs\\cursor\\Cursor.exe',
        'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\Common7\\IDE\\devenv.exe',
        'C:\\Windows\\explorer.exe',
        'C:\\Users\\dev\\AppData\\Local\\Microsoft\\WindowsApps\\files-stable.exe',
        'C:\\Program Files\\GPSoftware\\Directory Opus\\dopusrt.exe',
      ],
    });

    const result = listAvailableExternalApps(probe);
    const ids = result.apps.map((a) => a.id);

    expect(ids).toEqual([
      'vscode',
      'cursor',
      'visualstudio',
      'file-explorer',
      'files-app',
      'dopus',
      'windows-terminal',
    ]);
    expect(result.defaultAppId).toBe('vscode');
    expect(ids).not.toContain('sublime');
    expect(ids).not.toContain('totalcmd');
  });

  test('never launches Windows .cmd/.bat shims: uses the real .exe near the shim or skips the app', () => {
    const shimOnly = makeProbe({
      platform: 'win32',
      whichMap: {
        code: 'D:\\Tools\\VSCode\\bin\\code.cmd',
        cursor: 'D:\\Tools\\cursor\\resources\\app\\bin\\cursor.cmd',
        windsurf: 'D:\\Tools\\Windsurf\\bin\\windsurf.bat',
      },
      existingPaths: ['D:\\Tools\\VSCode\\Code.exe', 'D:\\Tools\\cursor\\Cursor.exe'],
    });

    const listed = listAvailableExternalApps(shimOnly);
    expect(listed.apps.map((a) => a.id)).toEqual(['vscode', 'cursor']);

    const target = { fullPath: 'C:\\repo\\100%&^.ts', isDir: false };
    expect(resolveExternalAppCommand('vscode', target, shimOnly)?.argv).toEqual([
      'D:\\Tools\\VSCode\\Code.exe',
      'C:\\repo\\100%&^.ts',
    ]);
    expect(resolveExternalAppCommand('cursor', target, shimOnly)?.argv[0]).toBe(
      'D:\\Tools\\cursor\\Cursor.exe',
    );
    // The .bat with no .exe nearby is not offered at all.
    expect(resolveExternalAppCommand('windsurf', target, shimOnly)).toBeNull();
  });

  test('detects macOS Finder and installed .app bundles with open -a / -R arguments', () => {
    const probe = makeProbe({
      platform: 'darwin',
      whichMap: { open: '/usr/bin/open' },
      existingPaths: ['/Applications/Cursor.app', '/Applications/iTerm.app'],
    });

    const listed = listAvailableExternalApps(probe);
    expect(listed.apps.map((a) => a.id)).toEqual(['cursor', 'file-explorer', 'iterm']);
    expect(listed.apps.find((a) => a.id === 'file-explorer')?.label).toBe('Finder');
    expect(listed.defaultAppId).toBe('cursor');

    const ideCmd = resolveExternalAppCommand(
      'cursor',
      { fullPath: '/repo/src/index.ts', isDir: false },
      probe,
    );
    expect(ideCmd?.argv).toEqual(['open', '-a', '/Applications/Cursor.app', '/repo/src/index.ts']);

    const finderCmd = resolveExternalAppCommand(
      'file-explorer',
      { fullPath: '/repo/src/index.ts', isDir: false },
      probe,
    );
    expect(finderCmd?.argv).toEqual(['/usr/bin/open', '-R', '/repo/src/index.ts']);
  });

  test('Explorer gets /select,"<path>" verbatim so commas and spaces survive', () => {
    const probe = WIN_EXPLORER_PROBE();
    const file = resolveExternalAppCommand(
      'file-explorer',
      { fullPath: 'C:\\repo\\a,b c.ts', isDir: false },
      probe,
    );
    expect(file).toEqual({
      appId: 'file-explorer',
      argv: ['C:\\Windows\\explorer.exe', '/select,"C:\\repo\\a,b c.ts"'],
      windowsVerbatimArguments: true,
    });

    const dir = resolveExternalAppCommand(
      'file-explorer',
      { fullPath: 'C:\\repo\\src', isDir: true },
      probe,
    );
    expect(dir).toEqual({
      appId: 'file-explorer',
      argv: ['C:\\Windows\\explorer.exe', 'C:\\repo\\src'],
    });

    // A `"` cannot be quoted for Explorer: open the containing folder without verbatim mode.
    const quoted = resolveExternalAppCommand(
      'file-explorer',
      { fullPath: '\\\\wsl.localhost\\Ubuntu\\repo\\say "hi".txt', isDir: false },
      probe,
    );
    expect(quoted).toEqual({
      appId: 'file-explorer',
      argv: ['C:\\Windows\\explorer.exe', '\\\\wsl.localhost\\Ubuntu\\repo'],
    });
  });

  test('ExternalAppCatalog probes once per TTL and rescans after a failed launch', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-extapp-cache-'));
    try {
      writeFileSync(join(root, 'README.md'), '# hi\n');
      let existsCalls = 0;
      let clock = 0;
      const probe = makeProbe({
        platform: 'win32',
        env: { SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' },
        whichMap: { explorer: 'C:\\Windows\\explorer.exe' },
        onExists: () => {
          existsCalls += 1;
        },
      });
      const catalog = new ExternalAppCatalog(probe, { ttlMs: 1_000, now: () => clock });

      catalog.list();
      const afterFirstScan = existsCalls;
      expect(afterFirstScan).toBeGreaterThan(0);
      catalog.list();
      launchExternalApp(
        { worktreeRoot: root, relPath: 'README.md', appId: 'file-explorer' },
        catalog,
        () => true,
      );
      expect(existsCalls).toBe(afterFirstScan);

      clock = 1_000;
      catalog.list();
      expect(existsCalls).toBe(afterFirstScan * 2);

      const res = launchExternalApp(
        { worktreeRoot: root, relPath: 'README.md', appId: 'file-explorer' },
        catalog,
        () => false,
      );
      expect(res).toEqual({ opened: false, appId: 'file-explorer' });
      catalog.list();
      expect(existsCalls).toBe(afterFirstScan * 3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('launches contained workspace files directly without a shell and blocks traversal escapes', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-extapp-'));
    try {
      writeFileSync(join(root, 'README.md'), '# hello\n');
      const spawned: Spawned[] = [];
      const catalog = new ExternalAppCatalog(WIN_EXPLORER_PROBE());

      const res = launchExternalApp(
        { worktreeRoot: root, relPath: 'README.md', appId: 'file-explorer' },
        catalog,
        recordingLauncher(spawned),
      );
      expect(res).toEqual({ opened: true, appId: 'file-explorer' });
      expect(spawned).toHaveLength(1);
      expect(spawned[0]?.argv[0]).toBe('C:\\Windows\\explorer.exe');
      expect(spawned[0]?.argv[1]).toStartWith('/select,"');
      expect(spawned[0]?.argv[1]).toEndWith('README.md"');
      expect(spawned[0]?.options).toEqual({ windowsVerbatimArguments: true });

      expect(() =>
        launchExternalApp(
          { worktreeRoot: root, relPath: '..\\secret.txt', appId: 'file-explorer' },
          catalog,
          () => true,
        ),
      ).toThrow();
      expect(() =>
        launchExternalApp(
          { worktreeRoot: root, relPath: '../secret.txt', appId: 'file-explorer' },
          catalog,
          () => true,
        ),
      ).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('rejects relative roots, bad distros, and NUL bytes as path_denied', () => {
    expect(() => resolveExternalTarget('relative/repo', 'a.ts')).toThrow(
      expect.objectContaining({ code: 'path_denied' }),
    );
    expect(() =>
      resolveExternalTarget('/home/dev/repo', 'a.ts', 'bad\\distro', { platform: 'win32' }),
    ).toThrow(expect.objectContaining({ code: 'path_denied' }));
    expect(() => resolveExternalTarget('/home/dev/repo', 'a\0.ts')).toThrow(
      expect.objectContaining({ code: 'path_denied' }),
    );
    // WSL UNC paths only exist on Windows hosts.
    expect(() =>
      resolveExternalTarget('/home/dev/repo', 'a.ts', 'Ubuntu', { platform: 'linux' }),
    ).toThrow(expect.objectContaining({ code: 'path_denied' }));
  });

  test.skipIf(process.platform !== 'win32')(
    'projects WSL targets to \\\\wsl.localhost and blocks escapes, missing files, and absolute paths',
    () => {
      const base = '\\\\wsl.localhost\\Ubuntu\\home\\dev\\repo';
      const fs = fakeWslFs({
        [base]: { dir: true },
        [`${base}\\src`]: { dir: true },
        [`${base}\\src\\app.ts`]: { dir: false },
        [`${base}\\escape.txt`]: { real: '\\\\wsl.localhost\\Ubuntu\\etc\\secret', dir: false },
        '\\\\wsl.localhost\\Ubuntu\\etc\\secret': { dir: false },
      });
      const opts = { platform: 'win32' as const, fs };

      const dirTarget = resolveExternalTarget('/home/dev/repo', 'src', 'Ubuntu', opts);
      expect(dirTarget).toEqual({ fullPath: `${base}\\src`, isDir: true });

      const fileTarget = resolveExternalTarget('/home/dev/repo', 'src/app.ts', 'Ubuntu', opts);
      expect(fileTarget).toEqual({ fullPath: `${base}\\src\\app.ts`, isDir: false });

      expect(() => resolveExternalTarget('/home/dev/repo', 'escape.txt', 'Ubuntu', opts)).toThrow();
      expect(() => resolveExternalTarget('/home/dev/repo', 'missing.ts', 'Ubuntu', opts)).toThrow();
      expect(() =>
        resolveExternalTarget('/home/dev/repo', '/etc/passwd', 'Ubuntu', opts),
      ).toThrow();
      expect(() => resolveExternalTarget('/home/dev/repo', '../../etc', 'Ubuntu', opts)).toThrow();

      // A WSL folder opens directly in Explorer rather than through /select,.
      const spawned: Spawned[] = [];
      const res = launchExternalApp(
        {
          worktreeRoot: '/home/dev/repo',
          relPath: 'src',
          appId: 'file-explorer',
          distro: 'Ubuntu',
        },
        new ExternalAppCatalog(WIN_EXPLORER_PROBE()),
        recordingLauncher(spawned),
        { fs },
      );
      expect(res).toEqual({ opened: true, appId: 'file-explorer' });
      expect(spawned).toEqual([
        { argv: ['C:\\Windows\\explorer.exe', `${base}\\src`], options: undefined },
      ]);
    },
  );

  test.skipIf(!canSymlink())('blocks local symlink escapes and nonexistent paths', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-extapp-link-'));
    const outside = mkdtempSync(join(tmpdir(), 'usagii-extapp-outside-'));
    try {
      mkdirSync(join(root, 'src'));
      writeFileSync(join(outside, 'secret.txt'), 'secret\n');
      symlinkSync(join(outside, 'secret.txt'), join(root, 'escape.txt'));

      expect(resolveExternalTarget(root, 'src').isDir).toBe(true);
      expect(() => resolveExternalTarget(root, 'escape.txt')).toThrow();
      expect(() => resolveExternalTarget(root, 'does-not-exist.ts')).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('passes filenames with spaces, commas, and leading hyphens safely as direct argv', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-extapp-chars-'));
    try {
      const names = ['my file.ts', 'a,b.ts', '-leading-dash.ts'];
      for (const name of names) {
        writeFileSync(join(root, name), 'ok\n');
      }
      const catalog = new ExternalAppCatalog(WIN_EXPLORER_PROBE());
      for (const name of names) {
        const spawned: Spawned[] = [];
        const res = launchExternalApp(
          { worktreeRoot: root, relPath: name, appId: 'file-explorer' },
          catalog,
          recordingLauncher(spawned),
        );
        expect(res).toEqual({ opened: true, appId: 'file-explorer' });
        expect(spawned).toHaveLength(1);
        expect(spawned[0]?.argv).toHaveLength(2);
        expect(spawned[0]?.argv[0]).toBe('C:\\Windows\\explorer.exe');
        expect(spawned[0]?.argv[1]).toStartWith('/select,"');
        expect(spawned[0]?.argv[1]).toEndWith(`${name}"`);
        // Canonical resolved path never starts with '-' even for '-leading-dash.ts'.
        const target = resolveExternalTarget(root, name);
        expect(target.fullPath.startsWith('-')).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test('WorkspaceService answers workspace.openExternal on a bad root with invalid_worktree', async () => {
    const spawned: Spawned[] = [];
    const workspace = new WorkspaceService({
      worker: {} as SqliteWorkerClient,
      externalAppProbe: WIN_EXPLORER_PROBE(),
      externalAppLauncher: recordingLauncher(spawned),
    });
    const reply = await workspace.handleCommand({
      v: PROTOCOL_VERSION,
      id: 'req-1',
      type: 'workspace.openExternal',
      payload: { worktreeRoot: 'relative/repo', relPath: 'a.ts', appId: 'file-explorer' },
    });
    expect(reply).toEqual({
      v: PROTOCOL_VERSION,
      id: 'req-1',
      type: 'error',
      payload: { code: 'invalid_worktree', message: 'path_denied' },
    });
    expect(spawned).toHaveLength(0);
  });
});
