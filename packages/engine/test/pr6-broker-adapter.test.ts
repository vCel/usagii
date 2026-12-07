import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BUILTIN_THEMES,
  type ColorTokenVar,
  evaluateThemeContrast,
  type ThemeColorMap,
  type ThemeSlotKind,
  type ThemeSnapshot,
} from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import type { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import type { AcpApprovedPermissionCall } from '../src/adapters/acp/acp-adapter';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { WorktreeManager } from '../src/git/worktree-manager';
import { SqliteAppearanceStore } from '../src/theme/store';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeLaunch(): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:mock',
    displayName: 'Mock ACP',
    command: process.execPath,
    args: ['--version'],
    envAllowlist: [],
  });
  registry.setCertification('custom:mock', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-11-22',
  });
  const base = registry.resolveLaunchable('custom:mock');
  return { ...base, manifest: { ...base.manifest, harnessId: 'opencode' } };
}

/** Approval engine stub that allows every request without prompting. */
const allowAll = {
  requestApproval: async () => ({ decision: 'allow_once', reason: 'user_decision' }),
  cancelAllPending: () => undefined,
} as unknown as ApprovalPolicyEngine;

type CallbackFn = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;

function callbackOf(adapter: AcpAdapter): CallbackFn {
  const target = adapter as unknown as { handleClientCallback: CallbackFn };
  return target.handleClientCallback.bind(adapter);
}

const PERMISSION_PARAMS = {
  sessionId: 'sess-1',
  toolCall: { toolCallId: 'call-1', title: 'Edit file', kind: 'edit' },
  options: [
    { optionId: 'allow', kind: 'allow_once' },
    { optionId: 'reject', kind: 'reject_once' },
  ],
};

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe('WorktreeBroker size cap after line-ending conversion (PR #6 finding 1)', () => {
  test('an LF payload under the cap that exceeds it as CRLF is rejected and the file is untouched', async () => {
    const root = tempDir('usagii-pr6-crlf-');
    const target = join(root, 'win.txt');
    writeFileSync(target, 'one\r\ntwo\r\n');
    const calls: string[] = [];
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => {
        calls.push('authorize');
        return true;
      },
      onBeforeWrite: () => {
        calls.push('onBeforeWrite');
      },
    });
    // 262,145 LF bytes pass the 512 KiB input cap but become 524,290 bytes as CRLF.
    const payload = '\n'.repeat(262_145);
    expect(Buffer.byteLength(payload, 'utf8')).toBeLessThanOrEqual(512 * 1024);

    await expect(broker.writeTextFile({ path: 'win.txt', content: payload })).rejects.toMatchObject(
      { code: 'size_limit' },
    );
    expect(readFileSync(target, 'utf8')).toBe('one\r\ntwo\r\n');
    expect(calls).toEqual([]);

    // A converted payload that still fits is written with CRLF as before.
    await broker.writeTextFile({ path: 'win.txt', content: 'a\nb\n' });
    expect(readFileSync(target, 'utf8')).toBe('a\r\nb\r\n');
  });
});

describe('AcpAdapter approved-permission lifecycle (PR #6 finding 2)', () => {
  test('stop while onBeforeApprovedPermission awaits replies cancelled and calls onApprovedPermissionCancelled', async () => {
    const root = tempDir('usagii-pr6-perm-stop-');
    const hookEntered = deferred();
    const releaseHook = deferred();
    const cancelled: AcpApprovedPermissionCall[] = [];
    const released: AcpApprovedPermissionCall[] = [];
    const adapter = new AcpAdapter({
      launch: makeLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-pr6-perm',
      approvals: allowAll,
      onBeforeApprovedPermission: async () => {
        hookEntered.resolve();
        await releaseHook.promise;
      },
      onApprovedPermissionCancelled: async (call) => {
        cancelled.push(call);
        throw new Error('cleanup failure must be swallowed');
      },
      onApprovedPermissionReleased: (call) => {
        released.push(call);
      },
    });

    const pending = callbackOf(adapter)(
      'session/request_permission',
      PERMISSION_PARAMS,
      new AbortController().signal,
    );
    await hookEntered.promise;
    await adapter.requestStop();
    releaseHook.resolve();

    expect(await pending).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(released).toEqual([]);
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toMatchObject({ callId: 'call-1', kind: 'edit', title: 'Edit file' });
    await adapter.dispose();
  });

  test('harness abort while the hook awaits also reports cancelled; an approved reply calls onApprovedPermissionReleased first', async () => {
    const root = tempDir('usagii-pr6-perm-abort-');
    const order: string[] = [];
    let abortDuringHook: (() => void) | undefined;
    const adapter = new AcpAdapter({
      launch: makeLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-pr6-perm-2',
      approvals: allowAll,
      onBeforeApprovedPermission: () => {
        order.push('before');
        abortDuringHook?.();
      },
      onApprovedPermissionCancelled: (call) => {
        order.push(`cancelled:${call.callId}`);
      },
      onApprovedPermissionReleased: (call) => {
        order.push(`released:${call.callId}`);
        throw new Error('release failure must be swallowed');
      },
    });
    const callback = callbackOf(adapter);

    const ac = new AbortController();
    abortDuringHook = () => ac.abort();
    expect(await callback('session/request_permission', PERMISSION_PARAMS, ac.signal)).toEqual({
      outcome: { outcome: 'cancelled' },
    });
    expect(order).toEqual(['before', 'cancelled:call-1']);

    order.length = 0;
    abortDuringHook = undefined;
    expect(
      await callback('session/request_permission', PERMISSION_PARAMS, new AbortController().signal),
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
    expect(order).toEqual(['before', 'released:call-1']);
    await adapter.dispose();
  });
});

describe('AcpAdapter stop vs approved terminal/create (PR #6 finding 3)', () => {
  test('requestStop while onBeforeTerminal awaits blocks the spawn (broker epoch bumped by teardown)', async () => {
    const root = tempDir('usagii-pr6-term-stop-');
    const hookEntered = deferred();
    const releaseHook = deferred();
    const adapter = new AcpAdapter({
      launch: makeLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: root,
      threadId: 'thread-pr6-term',
      approvals: allowAll,
      onBeforeTerminal: async () => {
        hookEntered.resolve();
        await releaseHook.promise;
      },
    });

    const marker = join(root, 'spawned.txt');
    const pending = callbackOf(adapter)(
      'terminal/create',
      {
        sessionId: 'sess-1',
        command: process.execPath,
        args: ['-e', "require('node:fs').writeFileSync('spawned.txt', 'x')"],
      },
      // Never aborted: only the epoch bump from requestStop() -> teardown -> disposeAll() can stop it.
      new AbortController().signal,
    );
    await hookEntered.promise;
    await adapter.requestStop();
    releaseHook.resolve();

    await expect(pending).rejects.toThrow('Worktree broker blocked: terminal_failed');
    await new Promise((r) => setTimeout(r, 200));
    expect(existsSync(marker)).toBe(false);
    await adapter.dispose();
  });

  // Real process: Windows only (a POSIX temp root has no distro, so it cannot be spawned there).
  test.skipIf(process.platform !== 'win32')(
    'a terminal that really started is killed by disposeAll',
    async () => {
      const root = tempDir('usagii-pr6-term-dispose-');
      const broker = new WorktreeBroker({
        worktreeRoot: root,
        authorizeMutation: async () => true,
      });
      const { terminalId } = await broker.terminalCreate({
        command: process.execPath,
        args: ['-e', "process.stdout.write('ready\\n'); setInterval(() => {}, 1000)"],
      });
      // Readiness: the child actually started (a failed spawn never prints).
      for (let i = 0; i < 200 && !broker.terminalOutput(terminalId).output.includes('ready'); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(broker.terminalOutput(terminalId).output).toContain('ready');
      expect(broker.terminalOutput(terminalId).exitStatus).toBeNull();
      const exited = broker.terminalWaitForExit(terminalId);
      await broker.disposeAll();
      const status = await exited;
      // Killed (non-zero code or a signal), not a spawn error (-1) or a clean exit.
      expect(status.exitCode === -1).toBe(false);
      expect(status.exitCode !== 0 || status.signal !== null).toBe(true);
      expect(() => broker.terminalOutput(terminalId)).toThrow();
    },
  );

  test('disposeAll kills a started terminal on every platform (fake process, injected fs)', async () => {
    const killed: string[] = [];
    const fakeSpawn = (() => {
      const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
      const stream = (): EventEmitter => Object.assign(new EventEmitter(), { destroy() {} });
      Object.assign(child, {
        pid: undefined,
        exitCode: null,
        stdin: null,
        stdout: stream(),
        stderr: stream(),
        kill: (signal: string) => {
          killed.push(signal);
          setTimeout(() => child.emit('exit', null, signal), 0);
          return true;
        },
      });
      setTimeout(() => (child.stdout as EventEmitter).emit('data', Buffer.from('ready\n')), 0);
      return child;
    }) as unknown as typeof import('node:child_process').spawn;
    const broker = new WorktreeBroker({
      worktreeRoot: 'C:\\repo',
      authorizeMutation: async () => true,
      spawnImpl: fakeSpawn,
      fs: {
        realpathSync: () => 'C:\\repo',
        existsSync: () => true,
        statSync: () => ({ size: 0 }),
        readFileSync: () => '',
        writeFileSync: () => undefined,
        mkdirSync: () => undefined,
      },
    });
    const { terminalId } = await broker.terminalCreate({ command: 'node', args: ['serve.js'] });
    for (let i = 0; i < 50 && !broker.terminalOutput(terminalId).output.includes('ready'); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(broker.terminalOutput(terminalId).output).toContain('ready');
    const exited = broker.terminalWaitForExit(terminalId);
    await broker.disposeAll();
    expect(await exited).toEqual({ exitCode: null, signal: 'SIGKILL' });
    expect(killed).toEqual(['SIGKILL']);
    expect(() => broker.terminalOutput(terminalId)).toThrow();
  });
});

describe('WorktreeManager.removeWorktree deleteBranch pre-validation (PR #6 finding 4)', () => {
  function makeManager(
    showRefExit: number,
    listing = 'worktree C:/repo\0HEAD abc\0\0worktree C:/repo-feat\0HEAD def\0\0',
    markerFiles: Record<string, string> = {},
  ) {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('list')) return { exitCode: 0, stdout: listing, stderr: '' };
        if (argv.includes('show-ref')) return { exitCode: showRefExit, stdout: '', stderr: '' };
        if (argv.includes('--git-path')) {
          const stdout = argv
            .flatMap((a, i) => (argv[i - 1] === '--git-path' ? [`C:/repo/.git/${a}`] : []))
            .join('\n');
          return { exitCode: 0, stdout, stderr: '' };
        }
        // `rev-parse` would DWIM-resolve a same-named tag: the preflight must not rely on it.
        if (argv.includes('rev-parse')) return { exitCode: 0, stdout: '', stderr: '' };
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'windows', command: ['git.exe', '-C', 'C:\\repo'] }),
      readTextFile: (p) => markerFiles[p] ?? null,
    });
    return { manager, calls };
  }

  test('an invalid branch name is rejected before any git call', async () => {
    const { manager, calls } = makeManager(0);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'bad..name',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls).toHaveLength(0);
  });

  test('a missing branch is rejected before `worktree remove`', async () => {
    const { manager, calls } = makeManager(1);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/gone',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
    expect(calls.some((argv) => argv.includes('-D'))).toBe(false);
  });

  test('a valid existing branch is verified, then the worktree removed, then the branch deleted', async () => {
    const { manager, calls } = makeManager(0);
    await manager.removeWorktree({
      repoPath: 'C:\\repo',
      worktreePath: 'C:\\repo-feat',
      deleteBranch: 'usagii/feat',
    });
    const steps = calls
      .filter((argv) => !argv.includes('--git-path'))
      .map((argv) => argv.slice(3).join(' '));
    expect(steps).toEqual([
      'worktree list --porcelain -z',
      'show-ref --verify --quiet refs/heads/usagii/feat',
      'worktree remove C:/repo-feat',
      'branch -D usagii/feat',
    ]);
  });

  test('a branch a detached worktree is rebasing is refused before `worktree remove`', async () => {
    const { manager, calls } = makeManager(
      0,
      'worktree C:/repo\0HEAD abc\0branch refs/heads/main\0\0worktree C:/repo-feat\0HEAD def\0\0worktree C:/repo-rb\0HEAD 123\0detached\0\0',
      { 'C:/repo/.git/rebase-merge/head-name': 'refs/heads/usagii/feat\n' },
    );
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/feat',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
  });

  test('ownership that cannot be established (failed probe) refuses the combined removal', async () => {
    const calls: string[][] = [];
    const manager = new WorktreeManager({
      execGit: async (argv) => {
        calls.push([...argv]);
        if (argv.includes('list')) {
          return {
            exitCode: 0,
            stdout:
              'worktree C:/repo\0HEAD abc\0branch refs/heads/main\0\0worktree C:/repo-feat\0HEAD def\0\0worktree C:/repo-rb\0HEAD 123\0detached\0\0',
            stderr: '',
          };
        }
        if (argv.includes('--git-path')) return { exitCode: 128, stdout: '', stderr: 'fatal' };
        return { exitCode: 0, stdout: '', stderr: '' };
      },
      resolveRoute: () => ({ env: 'windows', command: ['git.exe', '-C', 'C:\\repo'] }),
      readTextFile: () => null,
    });
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/feat',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
  });

  test('a tag-only name (no exact local branch ref) is rejected before `worktree remove`', async () => {
    const { manager, calls } = makeManager(1);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'v1.0',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('rev-parse'))).toBe(false);
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);
  });

  test('a branch checked out in another worktree is rejected before `worktree remove`', async () => {
    const listing =
      'worktree C:/repo\0HEAD abc\0branch refs/heads/usagii/feat\0\0' +
      'worktree C:/repo-feat\0HEAD def\0branch refs/heads/other\0\0';
    const { manager, calls } = makeManager(0, listing);
    await expect(
      manager.removeWorktree({
        repoPath: 'C:\\repo',
        worktreePath: 'C:\\repo-feat',
        deleteBranch: 'usagii/feat',
      }),
    ).rejects.toMatchObject({ code: 'invalid_worktree' });
    expect(calls.some((argv) => argv.includes('remove'))).toBe(false);

    // Checked out only in the worktree being removed: allowed.
    const own =
      'worktree C:/repo\0HEAD abc\0branch refs/heads/main\0\0' +
      'worktree C:/repo-feat\0HEAD def\0branch refs/heads/usagii/feat\0\0';
    const ok = makeManager(0, own);
    await ok.manager.removeWorktree({
      repoPath: 'C:\\repo',
      worktreePath: 'C:\\repo-feat',
      deleteBranch: 'usagii/feat',
    });
    expect(ok.calls.some((argv) => argv.includes('-D'))).toBe(true);
  });
});

describe('SqliteAppearanceStore backfills tokens added after import (PR #6 finding 6)', () => {
  const NEW_TOKENS: readonly ColorTokenVar[] = [
    '--ura-diff-add-bg',
    '--ura-diff-add-fg',
    '--ura-diff-remove-bg',
  ];

  function insertOldSnapshot(
    db: Database,
    themeId: string,
    slotKind: ThemeSlotKind,
    base: ThemeColorMap,
  ): void {
    const tokens: Record<string, string> = { ...base, '--ura-fg-primary': '#ABCDEF' };
    const snapshot: Omit<ThemeSnapshot, 'tokens'> & { tokens: Record<string, string> } = {
      themeId,
      label: `Old ${slotKind}`,
      sourcePath: 'Z:\\__usagii_nonexistent_source__\\old.jsonc',
      sourceApp: 'file',
      digest: '3'.repeat(64),
      slotKind,
      tokens,
      tokenColors: [],
      failingAaPairs: evaluateThemeContrast(tokens as ThemeColorMap),
    };
    // Pre-change snapshot: the diff tokens did not exist when it was imported.
    for (const name of NEW_TOKENS) delete tokens[name];
    db.run(
      `INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json)
       VALUES (?1, ?2, ?3, ?4, ?5)`,
      [themeId, snapshot.sourcePath, snapshot.sourceApp, snapshot.digest, JSON.stringify(snapshot)],
    );
  }

  test('an old snapshot missing the diff tokens loads with built-in fills and keeps stored colours', () => {
    const db = new Database(':memory:', { strict: true });
    try {
      runMigrations(db, MIGRATIONS);
      const darkId = `import-${'c'.repeat(64)}`;
      const hcId = `import-${'d'.repeat(64)}`;
      insertOldSnapshot(db, darkId, 'dark', BUILTIN_THEMES['usagii-dark']);
      insertOldSnapshot(db, hcId, 'hc-light', BUILTIN_THEMES['high-contrast']);

      const state = new SqliteAppearanceStore(db).getState();
      const dark = state.themes.find((t) => t.themeId === darkId);
      const hc = state.themes.find((t) => t.themeId === hcId);
      expect(dark?.tokens['--ura-fg-primary']).toBe('#ABCDEF');
      expect(hc?.tokens['--ura-fg-primary']).toBe('#ABCDEF');
      for (const name of NEW_TOKENS) {
        expect(dark?.tokens[name]).toBe(BUILTIN_THEMES['usagii-dark'][name]);
        expect(hc?.tokens[name]).toBe(BUILTIN_THEMES['high-contrast'][name]);
      }
    } finally {
      db.close();
    }
  });

  test('a stored diff colour is never overwritten by the backfill', () => {
    const db = new Database(':memory:', { strict: true });
    try {
      runMigrations(db, MIGRATIONS);
      const themeId = `import-${'e'.repeat(64)}`;
      const tokens = { ...BUILTIN_THEMES['usagii-warm-light'], '--ura-diff-add-bg': '#123456' };
      const snapshot = {
        themeId,
        label: 'Partial light',
        sourcePath: 'Z:\\__usagii_nonexistent_source__\\partial.jsonc',
        sourceApp: 'file',
        digest: '4'.repeat(64),
        slotKind: 'light',
        tokens: { ...tokens } as Record<string, string>,
        tokenColors: [],
        failingAaPairs: evaluateThemeContrast(tokens),
      };
      delete snapshot.tokens['--ura-diff-remove-bg'];
      db.run(
        `INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json)
         VALUES (?1, ?2, ?3, ?4, ?5)`,
        [
          themeId,
          snapshot.sourcePath,
          snapshot.sourceApp,
          snapshot.digest,
          JSON.stringify(snapshot),
        ],
      );
      const [theme] = new SqliteAppearanceStore(db).getState().themes;
      expect(theme?.tokens['--ura-diff-add-bg']).toBe('#123456');
      expect(theme?.tokens['--ura-diff-remove-bg']).toBe(
        BUILTIN_THEMES['usagii-warm-light']['--ura-diff-remove-bg'],
      );
    } finally {
      db.close();
    }
  });
});
