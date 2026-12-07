import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { m0007Projects } from '../src/db/migrations/0007-projects';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectStore } from '../src/db/project-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { defaultGitExec, GitService } from '../src/git/service';
import { EnginePipeServer } from '../src/pipe-server';
import { PtyTerminalManager } from '../src/pty/manager';
import { WorkspaceService } from '../src/workspace/service';

const tempDirs: string[] = [];
const workers: SqliteWorkerClient[] = [];

// Teardown removes up to two directories (repo + worktree), each allowed up to
// DIR_RELEASE_DEADLINE_MS, after closing the SQLite workers; Bun's default hook budget is 5 s.
const DIR_RELEASE_DEADLINE_MS = 5_000;
const TEARDOWN_TIMEOUT_MS = 20_000;

afterEach(async () => {
  while (workers.length > 0) {
    await workers.pop()?.close();
  }
  for (const dir of tempDirs.splice(0)) {
    await removeDirWhenReleased(dir, DIR_RELEASE_DEADLINE_MS);
  }
}, TEARDOWN_TIMEOUT_MS);

/**
 * Windows refuses to delete a directory a just-killed terminal child still holds as its cwd
 * (`EBUSY`/`EPERM`) until the process has fully exited, which is asynchronous to `kill()`.
 * Retry briefly instead of failing teardown; any other error, or a lock that outlives the
 * deadline, still fails the test.
 */
async function removeDirWhenReleased(dir: string, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    if (!existsSync(dir)) return;
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EBUSY' && code !== 'EPERM') || Date.now() > deadline) throw error;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

function sendPipeRequest(
  pipeName: string,
  type: string,
  payload: unknown,
  id: string,
): Promise<Message> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(pipeName);
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`timeout for ${type}`));
    }, 5_000);
    sock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        const line = buf.slice(0, nl).trim();
        sock.end();
        resolve(decodeMessage(line));
      }
    });
    sock.once('connect', () => {
      sock.write(`${JSON.stringify({ v: PROTOCOL_VERSION, id, type, payload })}\n`);
    });
  });
}

describe('M4 PtyTerminalManager, Migration v7, and WorkspaceService', () => {
  test('applies and rolls back migration 0007 (project) cleanly', () => {
    const db = new Database(':memory:', { strict: true });
    const v6 = MIGRATIONS.slice(0, 6);
    runMigrations(db, v6);
    expect(runMigrations(db, MIGRATIONS.slice(0, 7))).toEqual([7]);

    const store = createProjectStore(db, () => 1234);
    const saved = store.upsertProject({
      projectId: 'proj-1',
      name: 'usagii',
      rootPath: 'C:\\repo\\usagii',
      envKind: 'windows',
      distro: null,
      defaultBranch: 'main',
    });
    expect(saved.projectId).toBe('proj-1');
    expect(store.listProjects().length).toBe(1);
    expect(store.getProject({ projectId: 'proj-1' })?.name).toBe('usagii');
    expect(store.getProject({ projectId: 'missing' })).toBeNull();

    m0007Projects.down(db);
    const exists = db
      .query<{ cnt: number }, []>(
        "SELECT count(*) AS cnt FROM sqlite_master WHERE type='table' AND name='project'",
      )
      .get();
    expect(exists?.cnt).toBe(0);
    db.close();
  });

  test('PtyTerminalManager spawns Windows/WSL shells, enforces bounded ring buffer, and kills child before close (K7)', async () => {
    const events: string[] = [];
    const seenCommands: string[][] = [];
    let emitChunk: ((data: string) => void) | undefined;

    const mgr = new PtyTerminalManager({
      baseEnv: { SYSTEMROOT: 'C:\\Windows', PATH: 'C:\\Windows\\System32' },
      spawnImpl: (command, options) => {
        seenCommands.push([...command]);
        let resolveExited: ((code: number) => void) | undefined;
        const exited = new Promise<number>((r) => {
          resolveExited = r;
        });
        emitChunk = (data: string) => {
          options.terminal.data(terminal, data);
        };
        const terminal = {
          write: (data: string) => events.push(`write:${data}`),
          resize: (c: number, r: number) => events.push(`resize:${c}x${r}`),
          close: () => events.push('terminal.close'),
        };
        return {
          terminal,
          exited,
          kill: () => {
            events.push('proc.kill');
            queueMicrotask(() => {
              events.push('proc.exited');
              resolveExited?.(0);
            });
          },
        };
      },
    });

    const wslOpened = mgr.open({
      worktreeRoot: '\\\\wsl.localhost\\Ubuntu-24.04\\home\\dev\\repo',
      cols: 1000, // clamped to 400
      rows: 1, // clamped to 5
    });
    expect(wslOpened.envKind).toBe('wsl');
    expect(wslOpened.cols).toBe(400);
    expect(wslOpened.rows).toBe(5);
    expect(seenCommands[0]).toEqual([
      'wsl.exe',
      '-d',
      'Ubuntu-24.04',
      '--cd',
      '/home/dev/repo',
      '--',
      'sh',
    ]);

    expect(mgr.write(wslOpened.terminalId, 'pwd\n')).toBe(true);
    expect(mgr.resize(wslOpened.terminalId, 90, 30)).toBe(true);
    emitChunk?.('A'.repeat(270_000));
    const read1 = mgr.read(wslOpened.terminalId, 0);
    expect(read1).not.toBeNull();
    expect(read1?.startByte).toBeGreaterThan(0);
    expect(read1?.nextByte).toBe(270_000);
    expect(mgr.read('missing-pty', 0)).toBeNull();

    await mgr.close(wslOpened.terminalId);
    // K7 ordering: kill -> exited -> terminal.close.
    expect(events).toEqual([
      'write:pwd\n',
      'resize:90x30',
      'proc.kill',
      'proc.exited',
      'terminal.close',
    ]);
    await mgr.disposeAll();
  });

  test('WorkspaceService handles project/explorer/git/terminal over EnginePipeServer with safe error codes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-m4-ws-'));
    tempDirs.push(dir);
    await defaultGitExec(['git', '-C', dir, 'init', '-b', 'main']);
    await defaultGitExec(['git', '-C', dir, 'config', 'user.email', 'ws@usagii.local']);
    await defaultGitExec(['git', '-C', dir, 'config', 'user.name', 'WS']);
    writeFileSync(join(dir, 'README.md'), '# Usagii M4\n', 'utf8');
    await defaultGitExec(['git', '-C', dir, 'add', 'README.md']);
    await defaultGitExec(['git', '-C', dir, 'commit', '-m', 'init']);

    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);

    const workspace = new WorkspaceService({
      worker,
      git: new GitService(),
      pty: new PtyTerminalManager({
        spawnImpl: () => {
          let resExit: ((c: number) => void) | undefined;
          return {
            terminal: { write: () => {}, resize: () => {}, close: () => {} },
            exited: new Promise<number>((r) => {
              resExit = r;
            }),
            kill: () => resExit?.(0),
          };
        },
      }),
    });

    const pipeName = `\\\\.\\pipe\\usagii-m4-test-${process.pid}-${Date.now()}`;
    const server = new EnginePipeServer({ pipeName, workspace });
    await server.listen();

    try {
      const imp = await sendPipeRequest(
        pipeName,
        'project.import',
        { rootPath: dir, name: 'Demo' },
        'id-1',
      );
      expect(imp.type).toBe('project.list.result');
      const listed = await sendPipeRequest(pipeName, 'project.list', {}, 'id-2');
      expect(listed.type).toBe('project.list.result');
      if (imp.type !== 'project.list.result') throw new Error('Project import failed');

      const worktree = await sendPipeRequest(
        pipeName,
        'project.worktree.create',
        { projectId: imp.payload.activeProjectId },
        'worktree-create',
      );
      expect(worktree.type).toBe('project.worktree.created');
      if (worktree.type === 'project.worktree.created') {
        tempDirs.push(worktree.payload.worktreePath);
        expect(readFileSync(join(worktree.payload.worktreePath, 'README.md'), 'utf8')).toContain(
          '# Usagii M4',
        );
      }

      const blankPath = join(dir, 'blank project');
      const blank = await sendPipeRequest(
        pipeName,
        'project.create',
        { mode: 'blank', rootPath: blankPath, name: 'Blank' },
        'project-create',
      );
      expect(blank.type).toBe('project.list.result');
      if (blank.type === 'project.list.result') {
        expect(
          blank.payload.projects.find((p) => p.projectId === blank.payload.activeProjectId),
        ).toMatchObject({ rootPath: blankPath, name: 'Blank' });
      }
      expect(existsSync(join(blankPath, '.git'))).toBe(true);
      writeFileSync(join(blankPath, 'keep.txt'), 'keep');
      const collision = await sendPipeRequest(
        pipeName,
        'project.create',
        { mode: 'blank', rootPath: blankPath },
        'project-collision',
      );
      expect(collision).toMatchObject({ type: 'error', payload: { code: 'destination_exists' } });
      expect(readFileSync(join(blankPath, 'keep.txt'), 'utf8')).toBe('keep');

      const unsafePath = join(dir, 'unsafe');
      const unsafeClone = await sendPipeRequest(
        pipeName,
        'project.create',
        { mode: 'clone', rootPath: unsafePath, url: 'file:///local/repo' },
        'project-clone-unsafe',
      );
      expect(unsafeClone.type).toBe('error');
      expect(existsSync(unsafePath)).toBe(false);

      const expList = await sendPipeRequest(pipeName, 'explorer.list', { rootPath: dir }, 'id-3');
      expect(expList.type).toBe('explorer.list.result');
      const expRead = await sendPipeRequest(
        pipeName,
        'explorer.read',
        { rootPath: dir, relPath: 'README.md' },
        'id-4',
      );
      expect(expRead.type).toBe('explorer.read.result');

      const st = await sendPipeRequest(pipeName, 'git.status', { repoPath: dir }, 'id-5');
      expect(st.type).toBe('git.status.result');
      // No upstream configured: local-only ahead/behind, validated by the shared result schema.
      expect((st.payload as { aheadBehind?: unknown }).aheadBehind).toEqual({
        ahead: 0,
        behind: 0,
        upstream: null,
      });

      const termOpen = await sendPipeRequest(
        pipeName,
        'terminal.open',
        { worktreeRoot: dir, cols: 80, rows: 24 },
        'id-6',
      );
      expect(termOpen.type).toBe('terminal.opened');
      const terminalId = (termOpen.payload as { terminalId: string }).terminalId;

      const termRead = await sendPipeRequest(
        pipeName,
        'terminal.read',
        { terminalId, afterByte: 0 },
        'id-7',
      );
      expect(termRead.type).toBe('terminal.output');
      const termClose = await sendPipeRequest(pipeName, 'terminal.close', { terminalId }, 'id-8');
      expect(termClose.type).toBe('terminal.ack');

      const badImport = await sendPipeRequest(
        pipeName,
        'project.import',
        { rootPath: 'relative\\bad' },
        'id-9',
      );
      expect(badImport.type).toBe('error');
      expect((badImport.payload as { code: string }).code).toBe('invalid_worktree');
    } finally {
      await server.close();
      await workspace.disposeAll();
    }
  });
});
