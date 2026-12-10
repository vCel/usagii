import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import { DEFAULT_APPEARANCE_SETTINGS, type ProjectRecord } from '@usagii/shared';
import { AppShell, createNoopChatIpc, createNoopWorkspaceIpc } from '../src/AppShell';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { createChatSession } from '../src/lib/chat-session';
import { AppearanceIpcError, type PayloadOf } from '../src/lib/engine-ipc';
import { createWorkspaceSession } from '../src/lib/workspace-session';

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('usagii.threadProjects');
  window.localStorage.removeItem('usagii.threadWorktrees');
});

test('the sidebar submits an explicit clone destination and retains the form after failure', async () => {
  const attempts: PayloadOf<'project.create'>[] = [];
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async createProject(input) {
      attempts.push(input);
      throw new AppearanceIpcError('destination_exists');
    },
  });
  const view = render(() => (
    <ThreadSidebar
      session={createChatSession(createNoopChatIpc())}
      workspaceSession={workspace}
      envKind="local"
      onToggleEnv={() => {}}
    />
  ));
  fireEvent.click(view.getByRole('button', { name: 'Add project' }));
  fireEvent.click(view.getByRole('button', { name: /Clone from Git URL/ }));
  fireEvent.input(view.getByLabelText('Clone from Git URL'), {
    target: { value: 'https://example.com/team/repo.git' },
  });
  const submit = view.getByRole<HTMLButtonElement>('button', { name: 'Add' });
  expect(submit.disabled).toBe(true);
  const rootPath = 'C:\\projects\\another folder';
  fireEvent.input(view.getByLabelText('New folder path'), { target: { value: rootPath } });
  fireEvent.click(submit);
  await waitFor(() => {
    expect(view.getByRole('alert').textContent).toContain('already exists');
  });
  expect(attempts).toEqual([{ mode: 'clone', rootPath, url: 'https://example.com/team/repo.git' }]);
  expect(view.getByLabelText<HTMLInputElement>('New folder path').value).toBe(rootPath);
});

const plainProject: ProjectRecord = {
  projectId: 'plain',
  name: 'Plain folder',
  rootPath: 'C:\\projects\\plain',
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 0,
  updatedAt: 0,
};

test('a local folder can be imported and opened even without a Git repository', async () => {
  const noGit = async () => {
    throw new AppearanceIpcError('git_failed');
  };
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async importProject() {
      return { projects: [plainProject], activeProjectId: plainProject.projectId };
    },
    getGitStatus: noGit,
    getGitDiff: noGit,
    getGitLog: noGit,
  });
  expect(await workspace.importProject(plainProject.rootPath)).toBe(true);
  expect(workspace.activeProjectId()).toBe(plainProject.projectId);
  expect(workspace.activeWorktreePath()).toBe(plainProject.rootPath);
  expect(workspace.gitStatus()).toBeNull();
});

test('a catalog write is not reported as success if its folder cannot be opened', async () => {
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async createProject() {
      return { projects: [plainProject], activeProjectId: plainProject.projectId };
    },
    async listExplorer() {
      throw new AppearanceIpcError('not_found');
    },
  });
  expect(await workspace.createProject({ mode: 'blank', rootPath: plainProject.rootPath })).toBe(
    false,
  );
  expect(workspace.activeProjectId()).toBeNull();
  expect(workspace.errorCode()).toBe('not_found');
});

test('a slow catalog write cannot overwrite a newer project selection', async () => {
  const other: ProjectRecord = {
    ...plainProject,
    projectId: 'other',
    name: 'Other folder',
    rootPath: 'C:\\projects\\other',
  };
  let release = () => {};
  const requestGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [other], activeProjectId: other.projectId };
    },
    async createProject() {
      await requestGate;
      return { projects: [plainProject, other], activeProjectId: plainProject.projectId };
    },
  });
  await workspace.load();
  const creating = workspace.createProject({ mode: 'blank', rootPath: plainProject.rootPath });
  await workspace.selectProject(other.projectId);
  release();
  expect(await creating).toBe(false);
  expect(workspace.activeWorktreePath()).toBe(other.rootPath);
  expect(workspace.projects()).toContain(plainProject);
});

test('both worktree entry points bind the checked-out path; failed thread creation keeps the selected project', async () => {
  const projectA: ProjectRecord = {
    projectId: 'alpha',
    name: 'Alpha',
    rootPath: 'C:\\projects\\alpha',
    envKind: 'windows',
    distro: null,
    defaultBranch: 'main',
    createdAt: 0,
    updatedAt: 0,
  };
  const projectB: ProjectRecord = {
    ...projectA,
    projectId: 'bravo',
    name: 'Bravo',
    rootPath: 'C:\\projects\\bravo',
  };
  const operations: string[] = [];
  const worktreePath = 'C:\\projects\\checked-out-bravo';
  const threadId = '11111111-1111-4111-8111-111111111111';
  const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
  const workspaceIpc = {
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [projectA, projectB], activeProjectId: projectA.projectId };
    },
    async listExplorer(rootPath: string, relPath = '') {
      operations.push(`explore:${rootPath}`);
      return { rootPath, relPath, entries: [] };
    },
    async createProjectWorktree(projectId: string) {
      operations.push(`checkout:${projectId}`);
      return { worktreePath, branch: 'usagii/test' };
    },
  };
  const chat = createNoopChatIpc();
  const view = render(() => (
    <AppShell
      ipc={{
        attach: async () => ({
          pid: 1,
          engineVersion: '0.1.0',
          reattached: false,
          pipeName: 'test',
        }),
        getAppearance: async () => appearance,
        updateSettings: async (settings) => ({ ...appearance, settings }),
        scanThemes: async () => [],
        importTheme: async () => {
          throw new Error('unused');
        },
      }}
      locale="en"
      pickFile={async () => null}
      themeRoot={document.documentElement}
      mediaPort={{
        matchMedia: (media) => ({
          media,
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      }}
      workspaceIpc={workspaceIpc}
      chatIpc={{
        ...chat,
        async createThread(title) {
          operations.push(`thread:${title}`);
          if (title !== 'New worktree session') throw new Error('thread creation failed');
          return { threadId, turnId: null, firstSeq: '1', lastSeq: '1' };
        },
        async setThreadWorktree(id, rootPath) {
          operations.push(`bind:${id}:${rootPath}`);
          return chat.setThreadWorktree(id, rootPath);
        },
      }}
    />
  ));

  await waitFor(() => expect(operations).toEqual([`explore:${projectA.rootPath}`]));
  const newInBravo = view.getByRole<HTMLButtonElement>('button', { name: 'New session in Bravo' });
  fireEvent.click(newInBravo);
  await waitFor(() => {
    expect(operations.at(-1)).toBe('thread:New session');
    expect(newInBravo.disabled).toBe(false);
  });
  expect(operations).not.toContain(`explore:${projectB.rootPath}`);

  fireEvent.click(view.getByRole('button', { name: 'New worktree session in Bravo' }));
  const checkout = [
    'checkout:bravo',
    'thread:New worktree session',
    `bind:${threadId}:${worktreePath}`,
    `explore:${worktreePath}`,
  ];
  await waitFor(() => expect(newInBravo.disabled).toBe(false));
  expect(operations.slice(2)).toEqual(checkout);

  fireEvent.click(view.getByRole('button', { name: 'Add project' }));
  fireEvent.click(view.getByRole('button', { name: 'New worktree session' }));
  await waitFor(() => expect(newInBravo.disabled).toBe(false));
  expect(operations.slice(6)).toEqual(checkout);
});

test('a git log reply for a superseded project selection is dropped', async () => {
  const other: ProjectRecord = {
    ...plainProject,
    projectId: 'other',
    name: 'Other folder',
    rootPath: 'C:\\projects\\other',
  };
  const commitFor = (repoPath: string) => ({
    oid: repoPath === other.rootPath ? 'bbbbbbbb' : 'aaaaaaaa',
    shortOid: repoPath === other.rootPath ? 'bbbbbbb' : 'aaaaaaa',
    author: 'dev',
    dateIso: '2026-01-01T00:00:00Z',
    subject: `log for ${repoPath}`,
  });
  let gateNext = false;
  let release = () => {};
  const workspace = createWorkspaceSession({
    ...createNoopWorkspaceIpc(),
    async listProjects() {
      return { projects: [plainProject, other], activeProjectId: plainProject.projectId };
    },
    async getGitLog({ repoPath }) {
      if (gateNext) {
        gateNext = false;
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return { repoPath, commits: [commitFor(repoPath)] };
    },
  });
  await workspace.load();
  expect(workspace.activeWorktreePath()).toBe(plainProject.rootPath);
  gateNext = true;
  const staleLoad = workspace.loadLog();
  await workspace.selectProject(other.projectId);
  expect(workspace.commits().map((c) => c.subject)).toEqual([`log for ${other.rootPath}`]);
  release();
  await staleLoad;
  expect(workspace.activeWorktreePath()).toBe(other.rootPath);
  expect(workspace.commits().map((c) => c.subject)).toEqual([`log for ${other.rootPath}`]);
});
