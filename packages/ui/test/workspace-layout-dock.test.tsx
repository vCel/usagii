import { expect, test } from 'bun:test';
import { fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import {
  DEFAULT_APPEARANCE_SETTINGS,
  type PreviewTabSnapshot,
  type ProjectRecord,
} from '@usagii/shared';
import { flush } from 'solid-js';
import {
  AppShell,
  type AppShellProps,
  createNoopPreviewIpc,
  createNoopWorkspaceIpc,
} from '../src/AppShell';
import { createMemoryLayoutStorage, createWorkspaceLayout } from '../src/lib/workspace-layout';

function mountShell(overrides: Partial<AppShellProps> = {}) {
  const appearance = { settings: DEFAULT_APPEARANCE_SETTINGS, themes: [] };
  return render(() => (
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
      layoutStorage={createMemoryLayoutStorage()}
      restoreSidePaneOnLaunch
      mediaPort={{
        matchMedia: (media) => ({
          media,
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      }}
      pickFile={async () => null}
      themeRoot={document.createElement('div')}
      locale="en"
      {...overrides}
    />
  ));
}

const projects: ProjectRecord[] = ['a', 'b'].map((projectId) => ({
  projectId,
  name: projectId,
  rootPath: `C:\\${projectId}`,
  envKind: 'windows',
  distro: null,
  defaultBranch: 'main',
  createdAt: 0,
  updatedAt: 0,
}));

function workspaceIpc() {
  return {
    ...createNoopWorkspaceIpc(),
    listProjects: async () => ({ projects, activeProjectId: 'a' }),
  };
}

function openMoreOptionsIfNeeded(view: ReturnType<typeof render>): HTMLElement {
  const existing = view.queryByRole('combobox', { name: 'Project' });
  if (existing) return existing;
  fireEvent.click(view.getByRole('button', { name: 'More options' }));
  return view.getByRole('combobox', { name: 'Project' });
}

function selectProject(view: ReturnType<typeof render>, projectId: string) {
  const combobox = openMoreOptionsIfNeeded(view);
  fireEvent.click(combobox);
  const option = view.getByRole('option', { name: `${projectId} (windows)` });
  // Exercise pointerdown before click to verify parent GlassPopover does not dismiss on child portal.
  fireEvent.pointerDown(option);
  fireEvent.click(option);
  const trigger = view.queryByRole('button', { name: 'More options' });
  expect(trigger?.getAttribute('aria-pressed')).toBe('false');
}

function readSelectedProject(view: ReturnType<typeof render>): string {
  const existing = view.queryByRole('combobox', { name: 'Project' });
  if (existing) return existing.textContent ?? '';
  const trigger = view.getByRole('button', { name: 'More options' });
  fireEvent.click(trigger);
  const text = view.getByRole('combobox', { name: 'Project' }).textContent ?? '';
  fireEvent.click(trigger);
  return text;
}

test('switching projects restores their own split tab, openness, ratio and left panel', async () => {
  const storage = createMemoryLayoutStorage({
    version: 1,
    leftPanel: 'git',
    splitTab: 'preview',
    splitOpen: false,
    splitRatio: 0.42,
    byWorkspace: {
      a: { leftPanel: 'parallel', splitTab: 'git', splitOpen: true, splitRatio: 0.65 },
    },
  });
  const view = mountShell({ layoutStorage: storage, workspaceIpc: workspaceIpc() });
  const button = (name: string) => view.getByRole('button', { name });
  await waitFor(() => {
    expect(readSelectedProject(view)).toContain('a (windows)');
  });
  const ratio = () =>
    Number(
      view.getByRole('separator', { name: 'Resize split pane' }).getAttribute('aria-valuenow'),
    );
  expect(button('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(view.getByRole('heading', { name: 'Workspace & Git' })).toBeTruthy();
  expect(ratio()).toBeCloseTo(0.35);

  selectProject(view, 'b');
  await waitFor(() => {
    expect(readSelectedProject(view)).toContain('b (windows)');
  });
  expect(button('Git').getAttribute('aria-pressed')).toBe('true');
  expect(view.queryByRole('complementary', { name: 'Split workspace' })).toBeNull();
  fireEvent.click(button('Toggle side panes'));
  fireEvent.click(view.getByRole('button', { name: /^Browser tab\b/ }));
  // The browser pane is a lazy import: wait for it instead of reading it synchronously after the click.
  expect(
    await view.findByLabelText('Isolated Browser Preview', {}, { timeout: 5000 }),
  ).toBeTruthy();
  expect(ratio()).toBeCloseTo(0.58);

  selectProject(view, 'a');
  await waitFor(() => {
    expect(readSelectedProject(view)).toContain('a (windows)');
  });
  expect(button('Chat').getAttribute('aria-pressed')).toBe('true');
  expect(view.getByRole('heading', { name: 'Workspace & Git' })).toBeTruthy();
  expect(ratio()).toBeCloseTo(0.35);
  expect(storage.load()).toMatchObject({
    byWorkspace: {
      a: { splitTab: 'git', splitOpen: true, splitRatio: 0.65, leftPanel: 'parallel' },
      b: { splitTab: 'preview', splitOpen: true, splitRatio: 0.42, leftPanel: 'git' },
    },
  });
});

test('layout overrides use global fallbacks and evict the least recently used entry at 50', () => {
  const store = createWorkspaceLayout({
    storage: createMemoryLayoutStorage({
      version: 1,
      splitRatio: 0.61,
      splitTab: 'git',
      leftPanel: 'parallel',
      byWorkspace: { '0': { splitOpen: true } },
    }),
  });
  store.setActiveWorkspace('0');
  expect([store.splitOpen(), store.splitTab(), store.splitRatio(), store.leftPanel()]).toEqual([
    true,
    'git',
    0.61,
    'parallel',
  ]);
  for (let index = 1; index < 50; index++) {
    store.setActiveWorkspace(String(index));
    store.closeSplit();
  }
  store.setActiveWorkspace('0');
  store.setActiveWorkspace('50');
  store.openSplit('preview');
  const entries = store.snapshot().byWorkspace;
  expect(Object.keys(entries)).toHaveLength(50);
  expect(entries['0']).toBeDefined();
  expect(entries['1']).toBeUndefined();
  expect(entries['50']).toBeDefined();
});

test('Git round-trips between docks with the same panel session', async () => {
  const view = mountShell({ workspaceIpc: workspaceIpc() });
  const click = (name: string) => fireEvent.click(view.getByRole('button', { name }));
  const promote = () => click('Open in split view');
  const dock = () => click('Dock to left sidebar');

  click('Git');
  await view.findByRole('button', { name: 'More options' });
  selectProject(view, 'b');
  await waitFor(() => {
    expect(readSelectedProject(view)).toContain('b (windows)');
  });
  promote();
  expect(view.getByRole('complementary', { name: 'Split workspace' })).toBeTruthy();
  dock();
  expect(view.queryByRole('complementary', { name: 'Split workspace' })).toBeNull();
  expect(readSelectedProject(view)).toContain('b (windows)');
  promote();
  expect(readSelectedProject(view)).toContain('b (windows)');
});

test('the narrow sheet covers all preview tabs without changing the stored ratio or closing tabs', async () => {
  const visibility: Array<[string, boolean]> = [];
  const closed: string[] = [];
  const tabs: PreviewTabSnapshot[] = ['preview-1', 'preview-2', 'preview-3'].map((tabId) => ({
    tabId,
    label: tabId,
    url: `https://example.test/${tabId}`,
    title: tabId,
    faviconUrl: null,
    generation: 1,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  }));
  const hidden = tabs.map((tab): [string, boolean] => [tab.tabId, false]);
  const uncovered = tabs.map((tab): [string, boolean] => [tab.tabId, tab.tabId === 'preview-2']);
  const storage = createMemoryLayoutStorage({ version: 1, splitRatio: 0.63 });
  const originalWidth = window.innerWidth;
  const resize = (width: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
    flush();
  };

  try {
    resize(900);
    const view = mountShell({
      layoutStorage: storage,
      restoreSidePaneOnLaunch: true,
      previewIpc: {
        ...createNoopPreviewIpc(),
        listTabs: async () => ({ tabs, activeTabId: 'preview-2' }),
        setTabVisibility: async (tabId, visible) => void visibility.push([tabId, visible]),
        closeTab: async (tabId) => void closed.push(tabId),
      },
    });
    const byTab = (a: [string, boolean], b: [string, boolean]) => a[0].localeCompare(b[0]);
    const expectVisibility = async (calls: ReadonlyArray<[string, boolean]>) => {
      await waitFor(() =>
        expect(visibility.slice(-tabs.length).sort(byTab)).toEqual([...calls].sort(byTab)),
      );
      visibility.length = 0;
    };
    fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
    fireEvent.click(view.getByRole('button', { name: /^Browser tab\b/ }));
    await expectVisibility(uncovered);
    expect(view.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(view.getByRole('separator', { name: 'Resize split pane' })).toBeTruthy();
    const writes = storage.saveCount();

    resize(899);
    const sheet = view.getByRole('dialog', { name: 'Split workspace' });
    expect(
      await within(sheet).findByLabelText('Isolated Browser Preview', {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(view.queryByRole('separator', { name: 'Resize split pane' })).toBeNull();
    await expectVisibility(hidden);
    resize(900);
    expect(view.queryByRole('dialog', { name: 'Split workspace' })).toBeNull();
    await expectVisibility(uncovered);
    expect(storage.load()).toMatchObject({ splitRatio: 0.63 });
    expect(storage.saveCount()).toBe(writes);

    // Clicking Toggle side panes hides the browser pane cleanly without closing its tabs.
    fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
    await expectVisibility(hidden);
    expect(view.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();
    expect(closed).toEqual([]);
  } finally {
    resize(originalWidth);
  }
});
