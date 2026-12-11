import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import {
  type AppearanceState,
  DEFAULT_APPEARANCE_SETTINGS,
  encodeMessage,
  PROTOCOL_VERSION,
  type ProjectRecord,
} from '@usagii/shared';
import { AppShell, createNoopChatIpc, createNoopWorkspaceIpc } from '../src/AppShell';
import type { AppearanceSessionIpc } from '../src/lib/appearance-session';
import { createEngineIpc, type WorkspaceSessionIpc } from '../src/lib/engine-ipc';
import type { MediaQueryListLike, MediaQueryPort } from '../src/theme/media-queries';

function createStaticMediaPort(): MediaQueryPort {
  const list = (media: string): MediaQueryListLike => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  return { matchMedia: list };
}

function createFakeAppearanceIpc(): AppearanceSessionIpc {
  const state: AppearanceState = {
    settings: { ...DEFAULT_APPEARANCE_SETTINGS },
    themes: [],
  };
  return {
    attach: async () => ({ pid: 1, engineVersion: '0.1.0', reattached: false, pipeName: 'test' }),
    getAppearance: async () => state,
    updateSettings: async (settings) => ({ ...state, settings }),
    scanThemes: async () => [],
    importTheme: async () => {
      throw new Error('unused');
    },
  };
}

const IDX_A = 'a'.repeat(64);
const IDX_B = 'b'.repeat(64);

function createStatefulWorkspaceIpc() {
  const projects: ProjectRecord[] = [];
  let staged = false;
  let forceStaleOnce = false;
  let commitCount = 0;
  let terminalOpen = false;
  let terminalData = 'C:\\repo> ';
  const calls = {
    importProject: 0,
    applyHunk: 0,
    commit: 0,
    blame: 0,
    terminalOpen: 0,
    terminalWrite: 0,
    terminalClose: 0,
    detailDiff: [] as string[],
  };

  const ipc: WorkspaceSessionIpc = {
    async importProject(rootPath, name) {
      calls.importProject += 1;
      const proj: ProjectRecord = {
        projectId: `proj-${calls.importProject}`,
        name: name ?? (rootPath.split('\\').pop() || 'repo'),
        rootPath,
        envKind: rootPath.startsWith('\\\\wsl') ? 'wsl' : 'windows',
        distro: rootPath.startsWith('\\\\wsl') ? 'Ubuntu-24.04' : null,
        defaultBranch: 'main',
        createdAt: 100,
        updatedAt: 200,
      };
      projects.unshift(proj);
      return { projects: [...projects], activeProjectId: proj.projectId };
    },
    async listProjects() {
      return { projects: [...projects], activeProjectId: projects[0]?.projectId ?? null };
    },
    async listExplorer(rootPath, relPath = '') {
      if (relPath === 'src') {
        return {
          rootPath,
          relPath: 'src',
          entries: [{ name: 'index.ts', relPath: 'src/index.ts', isDir: false, sizeBytes: 42 }],
        };
      }
      return {
        rootPath,
        relPath: '',
        entries: [
          { name: 'src', relPath: 'src', isDir: true, sizeBytes: 0 },
          { name: 'logo.bin', relPath: 'logo.bin', isDir: false, sizeBytes: 12 },
        ],
      };
    },
    async readExplorerFile(rootPath, relPath) {
      if (relPath === 'logo.bin') {
        return { rootPath, relPath, isBinary: true, truncated: true, content: '' };
      }
      return {
        rootPath,
        relPath,
        isBinary: false,
        truncated: false,
        content: 'export const version = 1;\n',
      };
    },
    async getGitStatus(repoPath) {
      return {
        repoPath,
        envKind: 'windows',
        branch: 'main',
        headOid: '0123456789abcdef',
        indexVersion: staged ? IDX_B : IDX_A,
        entries: [{ path: 'src/index.ts', indexStatus: staged ? 'M' : '.', worktreeStatus: 'M' }],
        worktrees: [
          { path: repoPath, branch: 'main', headOid: '0123456', isMain: true },
          { path: `${repoPath}-wt2`, branch: 'feat', headOid: '789abcd', isMain: false },
        ],
      };
    },
    async getGitDiff(input) {
      const match = input.staged === staged;
      // Summary requests carry no hunks; only a detail request for the file returns them.
      const isDetail = !input.summaryOnly && input.filePath !== undefined;
      if (isDetail && input.filePath) calls.detailDiff.push(input.filePath);
      const withHunks = isDetail && input.filePath === 'src/index.ts';
      return {
        repoPath: input.repoPath,
        staged: input.staged,
        indexVersion: staged ? IDX_B : IDX_A,
        files: match
          ? [
              {
                oldPath: 'src/index.ts',
                newPath: 'src/index.ts',
                status: 'modified',
                isBinary: false,
                addedCount: 1,
                removedCount: 1,
                hunks: withHunks
                  ? [
                      {
                        hunkId: 'hunk-1',
                        header: '@@ -1,1 +1,1 @@',
                        oldStart: 1,
                        oldLines: 1,
                        newStart: 1,
                        newLines: 1,
                        patch:
                          'diff --git a/src/index.ts b/src/index.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n',
                        lines: [
                          { kind: 'del', oldLine: 1, newLine: null, text: 'old' },
                          { kind: 'add', oldLine: null, newLine: 1, text: 'new' },
                        ],
                      },
                    ]
                  : [],
              },
            ]
          : [],
      };
    },
    async applyGitHunk(input) {
      calls.applyHunk += 1;
      if (forceStaleOnce) {
        forceStaleOnce = false;
        return { applied: false, stale: true, indexVersion: IDX_A, oid: null };
      }
      staged = input.mode === 'stage_hunk' || input.mode === 'stage_file';
      return { applied: true, stale: false, indexVersion: staged ? IDX_B : IDX_A, oid: null };
    },
    async commitGit(input) {
      calls.commit += 1;
      commitCount += 1;
      staged = false;
      return {
        applied: true,
        stale: false,
        indexVersion: input.expectedIndexVersion,
        oid: `commit-${commitCount}`,
      };
    },
    async getGitLog(input) {
      return {
        repoPath: input.repoPath,
        commits: [
          {
            oid: 'abcdef1234567890',
            shortOid: 'abcdef1',
            author: 'Alice',
            dateIso: '2026-11-22T10:00:00Z',
            subject: commitCount > 0 ? 'Commit from UI' : 'Initial commit',
          },
        ],
      };
    },
    async getGitBlame(input) {
      calls.blame += 1;
      return {
        repoPath: input.repoPath,
        filePath: input.filePath,
        lines: [
          {
            lineNumber: 1,
            oid: 'abcdef1234567890',
            author: 'Alice',
            summary: 'Initial',
            text: 'export const version = 1;',
          },
        ],
      };
    },
    async openTerminal(input) {
      calls.terminalOpen += 1;
      terminalOpen = true;
      return { terminalId: 'pty-ui-1', envKind: 'windows', cols: input.cols, rows: input.rows };
    },
    async writeTerminal(terminalId, data) {
      calls.terminalWrite += 1;
      terminalData += `\r\necho:${data.trim()}`;
      return { terminalId, ok: true };
    },
    async resizeTerminal(terminalId) {
      return { terminalId, ok: true };
    },
    async readTerminal(terminalId, afterByte) {
      const buf = new TextEncoder().encode(terminalData);
      const slice =
        afterByte >= buf.length ? '' : new TextDecoder().decode(buf.subarray(afterByte));
      return {
        terminalId,
        startByte: afterByte,
        nextByte: buf.length,
        data: slice,
        exited: !terminalOpen,
        exitCode: terminalOpen ? null : 0,
      };
    },
    async closeTerminal(terminalId) {
      calls.terminalClose += 1;
      terminalOpen = false;
      return { terminalId, ok: true };
    },
  };

  return {
    ipc,
    calls,
    triggerStaleOnce: () => {
      forceStaleOnce = true;
    },
  };
}

const roots: HTMLElement[] = [];

beforeEach(() => {
  window.localStorage.removeItem('usagii.layout.v1');
});

afterEach(() => {
  cleanup();
  for (const r of roots.splice(0)) {
    r.remove();
  }
});

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

describe('M4 GitWorkspace UI, IPC round-trips & noop fallbacks', () => {
  test('createEngineIpc round-trips all 15 M4 commands', async () => {
    const ipc = createEngineIpc(async (_cmd, args) => {
      const frame = JSON.parse(String(args?.rawJson));
      const reply = (type: string, payload: unknown) =>
        encodeMessage({ v: PROTOCOL_VERSION, id: frame.id, type, payload } as never);
      switch (frame.type) {
        case 'project.import':
        case 'project.list':
          return reply('project.list.result', { projects: [], activeProjectId: null });
        case 'explorer.list':
          return reply('explorer.list.result', { rootPath: 'C:\\repo', relPath: '', entries: [] });
        case 'explorer.read':
          return reply('explorer.read.result', {
            rootPath: 'C:\\repo',
            relPath: 'a.ts',
            isBinary: false,
            truncated: false,
            content: 'ok',
          });
        case 'git.status':
          return reply('git.status.result', {
            repoPath: 'C:\\repo',
            envKind: 'windows',
            branch: 'main',
            headOid: 'abc123',
            indexVersion: IDX_A,
            entries: [],
            worktrees: [],
          });
        case 'git.diff':
          return reply('git.diff.result', {
            repoPath: 'C:\\repo',
            staged: false,
            indexVersion: IDX_A,
            files: [],
          });
        case 'git.hunk.apply':
        case 'git.commit':
          return reply('git.mutation.result', {
            applied: true,
            stale: false,
            indexVersion: IDX_B,
            oid: 'abc123',
          });
        case 'git.log':
          return reply('git.log.result', { repoPath: 'C:\\repo', commits: [] });
        case 'git.blame':
          return reply('git.blame.result', { repoPath: 'C:\\repo', filePath: 'a.ts', lines: [] });
        case 'terminal.open':
          return reply('terminal.opened', {
            terminalId: 'pty-1',
            envKind: 'windows',
            cols: 80,
            rows: 24,
          });
        case 'terminal.write':
        case 'terminal.resize':
        case 'terminal.close':
          return reply('terminal.ack', { terminalId: 'pty-1', ok: true });
        case 'terminal.read':
          return reply('terminal.output', {
            terminalId: 'pty-1',
            startByte: 0,
            nextByte: 2,
            data: 'hi',
            exited: false,
            exitCode: null,
          });
        default:
          throw new Error(`unhandled ${frame.type}`);
      }
    });

    expect((await ipc.importProject('C:\\repo', 'Repo')).projects).toEqual([]);
    expect((await ipc.listProjects()).activeProjectId).toBeNull();
    expect((await ipc.listExplorer('C:\\repo', 'src')).entries).toEqual([]);
    expect((await ipc.readExplorerFile('C:\\repo', 'a.ts')).content).toBe('ok');
    expect((await ipc.getGitStatus('C:\\repo', 'Ubuntu')).branch).toBe('main');
    expect((await ipc.getGitDiff({ repoPath: 'C:\\repo', staged: false })).files).toEqual([]);
    expect(
      (
        await ipc.applyGitHunk({
          repoPath: 'C:\\repo',
          mode: 'stage_file',
          filePath: 'a.ts',
          expectedIndexVersion: IDX_A,
        })
      ).applied,
    ).toBe(true);
    expect(
      (
        await ipc.commitGit({
          repoPath: 'C:\\repo',
          message: 'msg',
          expectedIndexVersion: IDX_A,
        })
      ).oid,
    ).toBe('abc123');
    expect((await ipc.getGitLog({ repoPath: 'C:\\repo' })).commits).toEqual([]);
    expect((await ipc.getGitBlame({ repoPath: 'C:\\repo', filePath: 'a.ts' })).lines).toEqual([]);
    expect(
      (await ipc.openTerminal({ worktreeRoot: 'C:\\repo', cols: 80, rows: 24 })).terminalId,
    ).toBe('pty-1');
    expect((await ipc.writeTerminal('pty-1', 'ls\n')).ok).toBe(true);
    expect((await ipc.resizeTerminal('pty-1', 100, 30)).ok).toBe(true);
    expect((await ipc.readTerminal('pty-1', 0)).data).toBe('hi');
    expect((await ipc.closeTerminal('pty-1')).ok).toBe(true);
  });

  test('createEngineIpc round-trips branch, sync and lazy diff requests', async () => {
    const sent: { readonly type: string; readonly payload: Record<string, unknown> }[] = [];
    const ipc = createEngineIpc(async (_cmd, args) => {
      const frame = JSON.parse(String(args?.rawJson));
      sent.push({ type: frame.type, payload: frame.payload });
      const reply = (type: string, payload: unknown) =>
        encodeMessage({ v: PROTOCOL_VERSION, id: frame.id, type, payload } as never);
      switch (frame.type) {
        case 'git.branches':
          return reply('git.branches.result', {
            repoPath: 'C:\\repo',
            current: 'main',
            branches: ['main', 'feat/x'],
          });
        case 'git.branch.action':
        case 'git.sync':
          return reply('git.mutation.result', {
            applied: true,
            stale: false,
            indexVersion: IDX_B,
            oid: 'abc123',
          });
        case 'git.diff':
          return reply('git.diff.result', {
            repoPath: 'C:\\repo',
            staged: false,
            indexVersion: IDX_A,
            files: [],
          });
        default:
          throw new Error(`unhandled ${frame.type}`);
      }
    });

    expect(await ipc.getGitBranches?.({ repoPath: 'C:\\repo' })).toEqual({
      repoPath: 'C:\\repo',
      current: 'main',
      branches: ['main', 'feat/x'],
    });
    expect(
      (await ipc.gitBranchAction?.({ repoPath: 'C:\\repo', action: 'create', branch: 'feat/x' }))
        ?.applied,
    ).toBe(true);
    expect(
      (await ipc.gitSync?.({ repoPath: 'C:\\repo', action: 'push', branch: 'feat/x' }))?.oid,
    ).toBe('abc123');
    await ipc.getGitDiff({ repoPath: 'C:\\repo', staged: false, summaryOnly: true });
    await ipc.getGitDiff({
      repoPath: 'C:\\repo',
      staged: true,
      filePath: 'src/new.ts',
      oldFilePath: 'src/old.ts',
    });

    expect(sent).toEqual([
      { type: 'git.branches', payload: { repoPath: 'C:\\repo' } },
      {
        type: 'git.branch.action',
        payload: { repoPath: 'C:\\repo', action: 'create', branch: 'feat/x' },
      },
      { type: 'git.sync', payload: { repoPath: 'C:\\repo', action: 'push', branch: 'feat/x' } },
      { type: 'git.diff', payload: { repoPath: 'C:\\repo', staged: false, summaryOnly: true } },
      {
        type: 'git.diff',
        payload: {
          repoPath: 'C:\\repo',
          staged: true,
          filePath: 'src/new.ts',
          oldFilePath: 'src/old.ts',
        },
      },
    ]);
  });

  test('exercises createNoopWorkspaceIpc fallbacks', async () => {
    const noop = createNoopWorkspaceIpc();
    expect((await noop.importProject('C:\\r')).projects).toEqual([]);
    expect((await noop.listProjects()).projects).toEqual([]);
    expect((await noop.listExplorer('C:\\r')).entries).toEqual([]);
    expect((await noop.readExplorerFile('C:\\r', 'a')).content).toBe('');
    expect((await noop.getGitStatus('C:\\r')).branch).toBeNull();
    expect((await noop.getGitDiff({ repoPath: 'C:\\r', staged: false })).files).toEqual([]);
    expect(
      (
        await noop.applyGitHunk({
          repoPath: 'C:\\r',
          mode: 'stage_file',
          filePath: 'a',
          expectedIndexVersion: IDX_A,
        })
      ).applied,
    ).toBe(false);
    expect(
      (
        await noop.commitGit({
          repoPath: 'C:\\r',
          message: 'x',
          expectedIndexVersion: IDX_A,
        })
      ).applied,
    ).toBe(false);
    expect((await noop.getGitLog({ repoPath: 'C:\\r' })).commits).toEqual([]);
    expect((await noop.getGitBlame({ repoPath: 'C:\\r', filePath: 'a' })).lines).toEqual([]);
    expect(
      (await noop.openTerminal({ worktreeRoot: 'C:\\r', cols: 80, rows: 24 })).terminalId,
    ).toBe('pty-noop');
    expect((await noop.writeTerminal('pty-noop', 'x')).ok).toBe(false);
    expect((await noop.resizeTerminal('pty-noop', 80, 24)).ok).toBe(false);
    expect((await noop.readTerminal('pty-noop', 0)).exited).toBe(true);
    expect((await noop.closeTerminal('pty-noop')).ok).toBe(false);
  });

  test('drives Git view: import, explorer, unified/split diff, stale hunk recovery, commit, blame/history, and terminal', async () => {
    const ws = createStatefulWorkspaceIpc();
    const themeRoot = document.createElement('div');
    document.body.appendChild(themeRoot);
    roots.push(themeRoot);

    const view = render(() => (
      <AppShell
        showDiagnostics={false}
        ipc={createFakeAppearanceIpc()}
        chatIpc={createNoopChatIpc()}
        workspaceIpc={ws.ipc}
        pickFile={async () => null}
        mediaPort={createStaticMediaPort()}
        themeRoot={themeRoot}
        locale="en"
      />
    ));
    await flush();

    // Switch left rail to Git view: empty project hint, no cluttered Import project path input.
    fireEvent.click(view.getByRole('button', { name: 'Git' }));
    await flush();
    // GitWorkspace is a lazy import: wait for its first paint instead of reading it one tick after the click.
    expect(
      await view.findByText(
        'Import a Windows or WSL project folder to inspect files and Git changes.',
        {},
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(view.queryByLabelText('Import project path')).toBeNull();

    // Import project via Left Sidebar + Add Project menu.
    fireEvent.click(view.getByRole('button', { name: 'Chat' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: 'Add project' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: /Import from local folder/ }));
    await flush();
    const importBox = view.getByPlaceholderText('Folder path') as HTMLInputElement;
    fireEvent.input(importBox, { target: { value: 'C:\\repo\\demo' } });
    fireEvent.click(view.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(ws.calls.importProject).toBe(1));
    await flush();

    // Left Rail Explorer opens tree in left drawer; clicking a file previews it on the right pane.
    fireEvent.click(view.getByRole('button', { name: 'Explorer' }));
    await flush();
    // FileExplorerPane is a lazy import too.
    fireEvent.click(await view.findByText('logo.bin', {}, { timeout: 5000 }));
    await flush();
    expect(view.getByText('Binary file preview suppressed.')).toBeTruthy();

    fireEvent.click(view.getByText('src'));
    await flush();
    fireEvent.click(view.getByText('index.ts'));
    await flush();
    expect(view.getByText('export const version = 1;')).toBeTruthy();
    expect(view.getByRole('button', { name: 'Open in desktop app' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'Choose desktop app' })).toBeTruthy();

    // Trigger Blame from Right File Preview -> opens separate History & Blame tab.
    fireEvent.click(view.getByRole('button', { name: 'Blame' }));
    await waitFor(() => expect(ws.calls.blame).toBe(1));
    await flush();
    expect(view.getByText('Blame: src/index.ts')).toBeTruthy();
    const historyPane = document.querySelector<HTMLElement>('[data-git-section="history"]');
    expect(historyPane).not.toBeNull();
    if (historyPane) {
      expect(within(historyPane).getByText('Initial commit')).toBeTruthy();
      expect(within(historyPane).queryByRole('button', { name: /Initial commit/ })).toBeNull();
    }

    // Switch left rail to separate Git Changes section: files start collapsed (lazy), expand to inspect Split view, stale recovery, staging, and commit.
    fireEvent.click(view.getByRole('button', { name: 'Git' }));
    await flush();
    const gitDrawer = view.getByRole('complementary', { name: 'Git' });
    expect(gitDrawer.textContent).toContain('main');

    // File starts collapsed — zero diff hunks mounted and no detail request before expanding.
    expect(document.querySelector('[data-diff-hunk]')).toBeNull();
    expect(ws.calls.detailDiff).toEqual([]);
    fireEvent.click(
      within(gitDrawer).getByRole('button', { name: /Toggle diff for src\/index\.ts/ }),
    );
    await waitFor(() => expect(ws.calls.detailDiff).toContain('src/index.ts'));
    await waitFor(() => expect(document.querySelector('[data-diff-hunk]')).not.toBeNull());
    await flush();

    // Switch to Split view via More options popover menu.
    fireEvent.click(within(gitDrawer).getByRole('button', { name: 'More options' }));
    await flush();
    fireEvent.click(view.getByRole('menuitemradio', { name: 'Split' }));
    await flush();
    expect(document.querySelector('[data-diff-split="true"]')).not.toBeNull();

    ws.triggerStaleOnce();
    fireEvent.click(within(gitDrawer).getByRole('button', { name: 'Stage file' }));
    await waitFor(() => expect(ws.calls.applyHunk).toBe(1));
    await flush();
    expect(
      view.getByText('Index changed elsewhere. Refresh before applying hunks or committing.'),
    ).toBeTruthy();

    fireEvent.click(within(gitDrawer).getByRole('button', { name: 'Stage file' }));
    await waitFor(() => expect(ws.calls.applyHunk).toBe(2));
    await flush();

    fireEvent.click(within(gitDrawer).getByRole('button', { name: /Staged/ }));
    await flush();

    // Open top-bar Commit popover, type message, and submit via SplitMenuButton.
    fireEvent.click(within(gitDrawer).getByRole('button', { name: /Commit/ }));
    await flush();
    const commitBox = view.getByLabelText('Commit message') as HTMLTextAreaElement;
    fireEvent.input(commitBox, { target: { value: 'Ship M4 changes' } });
    await flush();
    fireEvent.click(view.getByRole('button', { name: 'Commit (Ctrl+Enter)' }));
    await waitFor(() => expect(ws.calls.commit).toBe(1));
    await flush();

    // Terminal panel: open from More options menu, start shell, send command, inspect output, close shell.
    fireEvent.click(within(gitDrawer).getByRole('button', { name: 'More options' }));
    await flush();
    fireEvent.click(view.getByRole('menuitem', { name: 'Terminal' }));
    await flush();
    // The terminal view is a lazy import: wait for it instead of reading it one tick after the toggle click.
    fireEvent.click(await view.findByRole('button', { name: 'Open shell' }, { timeout: 5000 }));
    await waitFor(() => expect(ws.calls.terminalOpen).toBe(1));
    await flush();

    const termInput = (await view.findByLabelText(
      'Terminal input',
      {},
      { timeout: 5000 },
    )) as HTMLInputElement;
    fireEvent.input(termInput, { target: { value: 'git status' } });
    fireEvent.click(view.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(ws.calls.terminalWrite).toBe(1));
    await flush();
    expect(document.querySelector('[data-terminal-output="true"]')?.textContent).toContain(
      'echo:git status',
    );

    fireEvent.click(view.getByRole('button', { name: 'Close shell' }));
    await waitFor(() => expect(ws.calls.terminalClose).toBe(1));
  });
});
