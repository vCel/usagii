import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { type AppearanceState, DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { createComponent, createRoot } from 'solid-js';
import { AppShell } from '../src/AppShell';
import type { AppearanceSessionIpc } from '../src/lib/appearance-session';
import {
  clampLeftWidth,
  clampSplitRatio,
  clampTerminalHeight,
  createLocalStorageLayoutPort,
  createMemoryLayoutStorage,
  createWorkspaceLayout,
  DEFAULT_LAYOUT_STORAGE_KEY,
  DEFAULT_WORKSPACE_LAYOUT,
  type LayoutStoragePort,
  parseWorkspaceLayoutSnapshot,
  type WorkspaceLayoutSnapshot,
  type WorkspaceLayoutStore,
} from '../src/lib/workspace-layout';
import type { MediaQueryListLike, MediaQueryPort } from '../src/theme/media-queries';

function withStore<T>(storage: LayoutStoragePort, fn: (store: WorkspaceLayoutStore) => T): T {
  return createRoot((dispose) => {
    try {
      return fn(createWorkspaceLayout({ storage }));
    } finally {
      dispose();
    }
  });
}

function savedSnapshot(storage: LayoutStoragePort): WorkspaceLayoutSnapshot {
  return parseWorkspaceLayoutSnapshot(storage.load());
}

describe('workspace layout defaults', () => {
  test('empty storage yields defaults', () => {
    withStore(createMemoryLayoutStorage(), (store) => {
      const { byWorkspace: _ignored, ...rest } = store.snapshot();
      const { byWorkspace: _defaults, ...expected } = DEFAULT_WORKSPACE_LAYOUT;
      expect(rest).toEqual(expected);
      expect(store.leftOpen()).toBe(true);
      expect(store.leftPanel()).toBe('threads');
      expect(store.splitOpen()).toBe(false);
      expect(store.activeSplitTab()).toBeNull();
      expect(store.effectiveInspectorOpen()).toBe(true);
      expect(store.terminalOpen()).toBe(false);
    });
  });

  test('corrupt payloads fall back to defaults without throwing', () => {
    const corrupt: unknown[] = [
      '{not json',
      'null',
      42,
      [],
      { version: 1, leftOpen: 'yes' },
      { version: 1, leftPanel: 'nope' },
      { version: 1, splitTab: 'unknown-pane' },
      { version: 1, leftWidthPx: '300' },
      { version: 1, byWorkspace: [] },
    ];
    for (const raw of corrupt) {
      expect(parseWorkspaceLayoutSnapshot(raw)).toEqual(DEFAULT_WORKSPACE_LAYOUT);
      withStore(createMemoryLayoutStorage(raw), (store) => {
        expect(store.snapshot()).toEqual(DEFAULT_WORKSPACE_LAYOUT);
      });
    }
  });

  test('unknown versions fall back to defaults', () => {
    for (const version of [0, 2, '1', undefined]) {
      const raw = { ...DEFAULT_WORKSPACE_LAYOUT, version, leftOpen: false, terminalOpen: true };
      expect(parseWorkspaceLayoutSnapshot(raw)).toEqual(DEFAULT_WORKSPACE_LAYOUT);
      expect(parseWorkspaceLayoutSnapshot(JSON.stringify(raw))).toEqual(DEFAULT_WORKSPACE_LAYOUT);
    }
  });

  test('a localStorage port that throws or is empty yields defaults', () => {
    const throwing = createLocalStorageLayoutPort({
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    });
    withStore(throwing, (store) => {
      expect(store.snapshot()).toEqual(DEFAULT_WORKSPACE_LAYOUT);
      expect(() => store.toggleTerminal()).not.toThrow();
    });
    const empty = createLocalStorageLayoutPort({ getItem: () => null, setItem: () => {} });
    withStore(empty, (store) => expect(store.snapshot()).toEqual(DEFAULT_WORKSPACE_LAYOUT));
  });
});

describe('workspace layout clamping', () => {
  test('leftWidthPx clamps to 220..420', () => {
    expect(clampLeftWidth(100)).toBe(220);
    expect(clampLeftWidth(220)).toBe(220);
    expect(clampLeftWidth(333)).toBe(333);
    expect(clampLeftWidth(420)).toBe(420);
    expect(clampLeftWidth(9999)).toBe(420);
    expect(clampLeftWidth(Number.NaN)).toBe(260);
    expect(parseWorkspaceLayoutSnapshot({ version: 1, leftWidthPx: 5 }).leftWidthPx).toBe(220);
    expect(parseWorkspaceLayoutSnapshot({ version: 1, leftWidthPx: 999 }).leftWidthPx).toBe(420);
    withStore(createMemoryLayoutStorage(), (store) => {
      store.setLeftWidthPx(10);
      expect(store.leftWidthPx()).toBe(220);
      store.setLeftWidthPx(10_000);
      expect(store.leftWidthPx()).toBe(420);
    });
  });

  test('splitRatio clamps to 0.30..0.70', () => {
    expect(clampSplitRatio(0)).toBe(0.3);
    expect(clampSplitRatio(0.3)).toBe(0.3);
    expect(clampSplitRatio(0.55)).toBe(0.55);
    expect(clampSplitRatio(0.7)).toBe(0.7);
    expect(clampSplitRatio(2)).toBe(0.7);
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(0.5);
    expect(parseWorkspaceLayoutSnapshot({ version: 1, splitRatio: 0.1 }).splitRatio).toBe(0.3);
    expect(parseWorkspaceLayoutSnapshot({ version: 1, splitRatio: 0.9 }).splitRatio).toBe(0.7);
    withStore(createMemoryLayoutStorage(), (store) => {
      store.setSplitRatio(-1);
      expect(store.splitRatio()).toBe(0.3);
      store.setSplitRatio(1);
      expect(store.splitRatio()).toBe(0.7);
    });
  });

  test('terminalHeightPx clamps to 140..480', () => {
    expect(clampTerminalHeight(0)).toBe(140);
    expect(clampTerminalHeight(140)).toBe(140);
    expect(clampTerminalHeight(300)).toBe(300);
    expect(clampTerminalHeight(480)).toBe(480);
    expect(clampTerminalHeight(2000)).toBe(480);
    expect(clampTerminalHeight(Number.NaN)).toBe(220);
    expect(parseWorkspaceLayoutSnapshot({ version: 1, terminalHeightPx: 1 }).terminalHeightPx).toBe(
      140,
    );
    expect(
      parseWorkspaceLayoutSnapshot({ version: 1, terminalHeightPx: 999 }).terminalHeightPx,
    ).toBe(480);
    withStore(createMemoryLayoutStorage(), (store) => {
      store.setTerminalHeightPx(1);
      expect(store.terminalHeightPx()).toBe(140);
      store.setTerminalHeightPx(10_000);
      expect(store.terminalHeightPx()).toBe(480);
    });
  });
});

describe('workspace layout persistence', () => {
  test('values round-trip through the in-memory port and toggles save immediately', () => {
    const storage = createMemoryLayoutStorage();
    withStore(storage, (store) => {
      store.toggleLeft();
      expect(storage.saveCount()).toBe(1);
      store.openLeftPanel('git');
      store.setLeftWidthPx(300);
      store.openSplit('parallel');
      store.setSplitRatio(0.62);
      store.toggleInspector();
      store.toggleTerminal();
      store.setTerminalHeightPx(333);
      expect(storage.saveCount()).toBe(8);
    });
    const expected = {
      version: 1,
      leftOpen: true,
      leftPanel: 'git',
      leftWidthPx: 300,
      splitOpen: true,
      splitTab: 'parallel',
      splitRatio: 0.62,
      inspectorOpen: false,
      terminalOpen: true,
      terminalHeightPx: 333,
    };
    expect(savedSnapshot(storage)).toMatchObject(expected);
    withStore(storage, (store) => {
      expect(store.snapshot()).toMatchObject(expected);
    });
  });

  test('the localStorage port uses usagii.layout.v1 and round-trips JSON', () => {
    const backing = new Map<string, string>();
    const port = createLocalStorageLayoutPort({
      getItem: (key) => backing.get(key) ?? null,
      setItem: (key, value) => {
        backing.set(key, value);
      },
    });
    expect(DEFAULT_LAYOUT_STORAGE_KEY).toBe('usagii.layout.v1');
    withStore(port, (store) => {
      store.toggleTerminal();
      store.openSplit('git');
    });
    expect([...backing.keys()]).toEqual(['usagii.layout.v1']);
    withStore(port, (store) => {
      expect(store.terminalOpen()).toBe(true);
      expect(store.activeSplitTab()).toBe('git');
    });
  });

  test('the inspector preference comes back when the split closes', () => {
    const storage = createMemoryLayoutStorage();
    withStore(storage, (store) => {
      expect(store.effectiveInspectorOpen()).toBe(true);
      store.openSplit('preview');
      expect(store.inspectorOpen()).toBe(true);
      expect(store.effectiveInspectorOpen()).toBe(false);
      expect(savedSnapshot(storage).inspectorOpen).toBe(true);
      store.closeSplit();
      expect(store.effectiveInspectorOpen()).toBe(true);

      store.toggleInspector();
      store.toggleSplit('git');
      store.toggleSplit('git');
      expect(store.inspectorOpen()).toBe(false);
      expect(store.effectiveInspectorOpen()).toBe(false);
    });
  });

  test('the last split tab is remembered while closed and restored on reopen', () => {
    const storage = createMemoryLayoutStorage();
    withStore(storage, (store) => {
      store.toggleSplit('preview');
      expect(store.activeSplitTab()).toBe('preview');
      store.toggleSplit('git');
      expect(store.activeSplitTab()).toBe('git');
      store.toggleSplit('git');
      expect(store.splitOpen()).toBe(false);
      expect(store.activeSplitTab()).toBeNull();
      expect(store.splitTab()).toBe('git');
      expect(savedSnapshot(storage)).toMatchObject({ splitOpen: false, splitTab: 'git' });
      store.openSplit();
      expect(store.activeSplitTab()).toBe('git');
      store.closeSplit();
    });
    withStore(storage, (store) => {
      expect(store.splitOpen()).toBe(false);
      store.toggleSplit();
      expect(store.activeSplitTab()).toBe('git');
    });
  });
});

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
  const state: AppearanceState = { settings: { ...DEFAULT_APPEARANCE_SETTINGS }, themes: [] };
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

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

async function mountShell(layoutStorage: LayoutStoragePort, restoreSidePaneOnLaunch = true) {
  const themeRoot = document.createElement('div');
  document.body.appendChild(themeRoot);
  const view = render(() =>
    createComponent(AppShell, {
      showDiagnostics: false,
      ipc: createFakeAppearanceIpc(),
      pickFile: async () => null,
      mediaPort: createStaticMediaPort(),
      themeRoot,
      locale: 'en',
      layoutStorage,
      restoreSidePaneOnLaunch,
    }),
  );
  await flush();
  return {
    view,
    dispose: () => {
      view.unmount();
      themeRoot.remove();
    },
  };
}

function pressed(view: ReturnType<typeof render>, name: string): string | null {
  return view.getByRole('button', { name }).getAttribute('aria-pressed');
}

describe('AppShell layout persistence', () => {
  test('defaults to Chat with the memory port and no split', async () => {
    const storage = createMemoryLayoutStorage();
    const { view, dispose } = await mountShell(storage);
    expect(pressed(view, 'Chat')).toBe('true');
    expect(view.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(pressed(view, 'Toggle side panes')).toBe('false');
    expect(pressed(view, 'Toggle terminal')).toBe('false');
    expect(view.queryAllByLabelText('Split workspace')).toHaveLength(0);
    expect(storage.saveCount()).toBe(0);
    dispose();
  });

  test('a real launch never reopens the side pane, but remembers its tab', async () => {
    const storage = createMemoryLayoutStorage({
      ...DEFAULT_WORKSPACE_LAYOUT,
      splitOpen: true,
      splitTab: 'preview',
    });
    const { view, dispose } = await mountShell(storage, false);
    expect(view.container.querySelector('[data-right-split-host]')).toBeNull();
    // The saved tab survives: it is what reopens when the user toggles the pane.
    expect(parseWorkspaceLayoutSnapshot(storage.load()).splitTab).toBe('preview');
    dispose();
  });
  test('remounting with the same storage port restores the layout', async () => {
    const storage = createMemoryLayoutStorage();
    const first = await mountShell(storage);
    fireEvent.click(first.view.getByRole('button', { name: 'Git' }));
    fireEvent.click(first.view.getByRole('button', { name: 'Toggle terminal' }));
    fireEvent.click(first.view.getByRole('button', { name: 'Toggle side panes' }));
    await flush();
    expect(storage.saveCount()).toBe(3);
    expect(pressed(first.view, 'Toggle side panes')).toBe('true');
    expect(first.view.queryAllByLabelText('Split workspace').length).toBeGreaterThan(0);
    first.dispose();

    const second = await mountShell(storage);
    expect(pressed(second.view, 'Git')).toBe('true');
    expect(pressed(second.view, 'Chat')).toBe('false');
    expect(pressed(second.view, 'Toggle terminal')).toBe('true');
    expect(pressed(second.view, 'Toggle side panes')).toBe('true');
    expect(second.view.queryAllByLabelText('Split workspace').length).toBeGreaterThan(0);

    fireEvent.click(second.view.getByRole('button', { name: 'Toggle side panes' }));
    await flush();
    expect(pressed(second.view, 'Toggle side panes')).toBe('false');
    expect(second.view.queryAllByLabelText('Split workspace')).toHaveLength(0);
    fireEvent.click(second.view.getByRole('button', { name: 'Toggle side panes' }));
    await flush();
    expect(pressed(second.view, 'Toggle side panes')).toBe('true');

    fireEvent.click(second.view.getByRole('button', { name: /^Browser tab\b/ }));
    await flush();
    fireEvent.click(second.view.getByRole('button', { name: 'Toggle side panes' }));
    await flush();
    expect(pressed(second.view, 'Toggle side panes')).toBe('false');
    expect(savedSnapshot(storage)).toMatchObject({ splitTab: 'preview' });
    second.dispose();
  });

  test('main workspace card omits split flex-grow unless side-by-side split is open', async () => {
    const storage = createMemoryLayoutStorage();
    const originalWidth = window.innerWidth;
    const resize = (width: number) => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      window.dispatchEvent(new Event('resize'));
    };

    try {
      resize(1280);
      const { view, dispose } = await mountShell(storage);
      // The chat/split ratio sits on the rounded main workspace card (drawer + Main Chat), which is the
      // stage's flex child beside the right split; Main Chat itself just fills the card.
      const chatPane = () =>
        view.container.querySelector('[data-workspace-canvas="true"]') as HTMLElement;
      expect(
        view.container.querySelector('[data-workspace-canvas="true"] [data-chat-pane="true"]'),
      ).not.toBeNull();
      expect(chatPane().style.flexGrow).toBe('');

      fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
      await flush();
      expect(chatPane().style.flexGrow).toBe('0.5');

      resize(800);
      await flush();
      expect(chatPane().style.flexGrow).toBe('');

      resize(1280);
      await flush();
      expect(chatPane().style.flexGrow).toBe('0.5');

      fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
      await flush();
      expect(chatPane().style.flexGrow).toBe('');
      dispose();
    } finally {
      resize(originalWidth);
    }
  });
});
