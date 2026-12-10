import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import type { GitDiffFile, ThreadListItem } from '@usagii/shared';
import { createNoopChatIpc, createNoopWorkspaceIpc } from '../src/AppShell';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { Inspector } from '../src/features/inspector';
import { createChatSession } from '../src/lib/chat-session';
import type { PayloadOf } from '../src/lib/engine-ipc';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { createWorkspaceSession } from '../src/lib/workspace-session';
import { CollapsibleCard } from '../src/primitives/inline-block';
import { Collapse } from '../src/primitives/motion/Collapse';

afterEach(cleanup);

test('Collapse keeps children mounted, forwards root ID, class, and ref, and toggles hidden', () => {
  const [open, setOpen] = createSignal(false);
  let root: HTMLDivElement | undefined;
  const view = render(() => (
    <Collapse
      id="details"
      class="consumer-class"
      ref={(node) => {
        root = node;
      }}
      open={open()}
    >
      <button type="button">First action</button>
      <button type="button">Second action</button>
    </Collapse>
  ));
  const first = view.getByText('First action');
  const second = view.getByText('Second action');
  expect(root?.id).toBe('details');
  expect(root?.classList.contains('consumer-class')).toBe(true);
  expect(first.parentElement).toBe(root ?? null);
  expect(second.parentElement).toBe(root ?? null);
  expect(root?.hidden).toBe(true);
  expect(view.queryByRole('button', { name: 'First action' })).toBeNull();

  setOpen(true);
  expect(root?.hidden).toBe(false);
  expect(view.getByRole('button', { name: 'First action' })).toBe(first);

  setOpen(false);
  expect(root?.hidden).toBe(true);
  expect(view.queryByRole('button', { name: 'First action' })).toBeNull();
  expect(view.getByText('First action')).toBe(first);
  expect(view.getByText('Second action')).toBe(second);
});

test('CollapsibleCard hides its initially closed content without remounting it', () => {
  const view = render(() => (
    <CollapsibleCard title="Reasoning" defaultOpen={false}>
      <button type="button">Read more</button>
    </CollapsibleCard>
  ));

  const trigger = view.getByRole('button', { name: 'Reasoning' });
  const bodyId = trigger.getAttribute('aria-controls') ?? '';
  const content = view.getByText('Read more');
  const body = content.closest('.ura-accordion');
  const chevron = trigger.querySelector('.ura-chevron');
  expect(body?.id).toBe(bodyId);
  expect(body?.getAttribute('data-open')).toBe('false');
  expect(chevron?.getAttribute('data-open')).toBe('false');
  expect(body?.hasAttribute('inert')).toBe(true);
  expect(view.queryByRole('button', { name: 'Read more' }) === null).toBe(true);

  fireEvent.click(trigger);
  expect(body?.getAttribute('data-open')).toBe('true');
  expect(chevron?.getAttribute('data-open')).toBe('true');
  expect(body?.hasAttribute('inert')).toBe(false);
  expect(view.getByRole('button', { name: 'Read more' })).toBe(content);
  fireEvent.click(trigger);
  expect(view.queryByRole('button', { name: 'Read more' }) === null).toBe(true);
  expect(body?.getAttribute('data-open')).toBe('false');
  expect(body?.hasAttribute('inert')).toBe(true);
  expect(view.getByText('Read more')).toBe(content);
});

test('Inspector Changes hides diff actions until expanded and keeps them mounted when closed', () => {
  const files: GitDiffFile[] = [
    {
      oldPath: 'src/app.ts',
      newPath: 'src/app.ts',
      status: 'modified',
      isBinary: false,
      addedCount: 3,
      removedCount: 1,
      hunks: [],
    },
  ];
  const view = render(() => {
    const session = createChatSession(createNoopChatIpc());
    const workspaceSession = {
      ...createWorkspaceSession(createNoopWorkspaceIpc()),
      diffFiles: () => files,
    };
    return <Inspector session={session} workspaceSession={workspaceSession} open />;
  });

  const trigger = view.getByRole('button', { name: /^Changes/ });
  const filePath = view.getByText('src/app.ts');
  const file = () => view.queryByRole('button', { name: /^src\/app\.ts/ });
  expect(file() === null).toBe(true);

  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  expect(file()).not.toBeNull();

  fireEvent.click(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(file() === null).toBe(true);
  expect(filePath.closest('[hidden]')?.id).toBe(trigger.getAttribute('aria-controls') ?? '');
  expect(view.getByText('src/app.ts')).toBe(filePath);
});

test('ThreadSidebar collapses pinned and active rows without listing standalone worktrees', () => {
  const threads: ThreadListItem[] = [
    {
      threadId: 'pinned',
      title: 'Pinned thread',
      pinned: true,
      archived: false,
      updatedAt: 0,
      activeTurnId: null,
    },
    {
      threadId: 'active',
      title: 'Active thread',
      pinned: false,
      archived: false,
      updatedAt: 0,
      activeTurnId: null,
    },
  ];
  const status: PayloadOf<'git.status.result'> = {
    repoPath: 'repo',
    envKind: 'windows',
    branch: 'feature',
    headOid: null,
    indexVersion: '0'.repeat(64),
    entries: [],
    worktrees: [{ path: 'repo/feature', branch: 'feature', headOid: null, isMain: false }],
  };
  const view = render(() => {
    const session = {
      ...createChatSession(createNoopChatIpc()),
      threads: () => threads,
      activeThreadId: () => 'active',
    };
    const workspaceSession = {
      ...createWorkspaceSession(createNoopWorkspaceIpc()),
      activeProjectId: () => 'repo',
      activeWorktreePath: () => 'repo/feature',
      projects: () => [
        {
          projectId: 'repo',
          name: 'Repo',
          rootPath: 'repo',
          envKind: 'windows' as const,
          distro: null,
          defaultBranch: 'main',
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      gitStatus: () => status,
    };
    return (
      <ThreadSidebar
        session={session}
        workspaceSession={workspaceSession}
        envKind="local"
        onToggleEnv={() => {}}
      />
    );
  });

  expect(view.queryByText('Worktrees') === null).toBe(true);
  expect(view.queryByRole('button', { name: 'feature' }) === null).toBe(true);
  const active = view.getByRole('button', { name: /Active thread/ });
  const branch = view.getByRole('img', { name: 'feature' });
  expect(branch.getAttribute('title')).toBe('feature');
  expect(branch.previousElementSibling).toBe(view.getByText('Active thread'));
  expect(active.contains(branch)).toBe(true);

  for (const [group, text] of [
    [/^Pinned/, 'Pinned thread'],
    [/^Workspace/, 'Active thread'],
  ] as const) {
    // Group toggles carry aria-expanded; thread-row buttons do not (and may share a prefix).
    const trigger = view.getByRole('button', { name: group, expanded: true });
    const row = view.getByText(text);
    const name = new RegExp(`^${text}`);
    expect(view.getByRole('button', { name }).contains(row)).toBe(true);

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('button', { name })).toBeNull();
    expect(row.closest('[hidden]')?.id).toBe(trigger.getAttribute('aria-controls') ?? '');
    expect(view.getByText(text)).toBe(row);

    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByRole('button', { name }).contains(row)).toBe(true);
  }
});

test('ThreadSidebar keeps orphaned chats visible and honors Active and per-project collapse', () => {
  const projectThread: ThreadListItem = {
    threadId: 'assigned',
    title: 'Project chat',
    pinned: false,
    archived: false,
    updatedAt: 0,
    activeTurnId: null,
  };
  const project = {
    projectId: 'current',
    name: 'Current project',
    rootPath: 'C:\\projects\\current',
    envKind: 'windows' as const,
    distro: null,
    defaultBranch: 'main',
    createdAt: 0,
    updatedAt: 0,
  };
  window.localStorage.setItem(
    'usagii.threadProjects',
    JSON.stringify({ assigned: 'current', orphan: 'missing' }),
  );
  try {
    const view = render(() => (
      <ThreadSidebar
        session={{
          ...createChatSession(createNoopChatIpc()),
          threads: () => [
            projectThread,
            { ...projectThread, threadId: 'orphan', title: 'Orphan chat' },
          ],
        }}
        workspaceSession={{
          ...createWorkspaceSession(createNoopWorkspaceIpc()),
          projects: () => [project],
        }}
        envKind="local"
        onToggleEnv={() => {}}
      />
    ));
    expect(view.getByRole('button', { name: /Orphan chat/ })).toBeTruthy();
    const projectRow = view.getByRole('button', { name: /Project chat/ });
    // Rows are list items holding two sibling buttons; no ARIA option wraps interactive content.
    expect(view.queryAllByRole('option')).toHaveLength(0);
    const rowItem = projectRow.closest('li');
    if (!rowItem) throw new Error('expected the thread row to be a list item');
    const more = within(rowItem).getByRole('button', { name: 'More session actions' });
    expect(projectRow.contains(more)).toBe(false);
    const trigger = view.getByRole('button', { name: 'Sessions in Current project' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('button', { name: /Project chat/ })).toBeNull();
    fireEvent.click(trigger);
    expect(view.getByRole('button', { name: /Project chat/ })).toBe(projectRow);
    fireEvent.click(view.getByRole('button', { name: 'Session filter' }));
    fireEvent.click(view.getByRole('checkbox', { name: 'Active' }));
    expect(view.queryByRole('button', { name: /Project chat/ })).toBeNull();
    expect(view.queryByRole('button', { name: /Orphan chat/ })).toBeNull();
  } finally {
    window.localStorage.removeItem('usagii.threadProjects');
  }
});
