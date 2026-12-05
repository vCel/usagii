import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { type AppearanceState, DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { createComponent } from 'solid-js';
import { AppShell } from '../src/AppShell';
import type { AppearanceSessionIpc } from '../src/lib/appearance-session';
import {
  createMemoryLayoutStorage,
  DEFAULT_WORKSPACE_LAYOUT,
  type LayoutStoragePort,
  parseWorkspaceLayoutSnapshot,
  type WorkspaceLayoutSnapshot,
} from '../src/lib/workspace-layout';
import type { MediaQueryListLike, MediaQueryPort } from '../src/theme/media-queries';

const LEFT = 'Resize left sidebar';
const SPLIT = 'Resize split pane';
const TERMINAL = 'Resize terminal';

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

function seededStorage(overrides: Partial<WorkspaceLayoutSnapshot> = {}) {
  return createMemoryLayoutStorage({
    ...DEFAULT_WORKSPACE_LAYOUT,
    splitOpen: true,
    splitTab: 'preview',
    terminalOpen: true,
    ...overrides,
  });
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

function saved(storage: LayoutStoragePort): WorkspaceLayoutSnapshot {
  return parseWorkspaceLayoutSnapshot(storage.load());
}

function separator(view: ReturnType<typeof render>, name: string): HTMLElement {
  return view.getByRole('separator', { name });
}

describe('splitter ARIA', () => {
  test('all three splitters are named, oriented separators with value bounds', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);

    const left = separator(view, LEFT);
    expect(left.classList.contains('ura-seam')).toBe(true);
    expect(left.getAttribute('aria-orientation')).toBe('vertical');
    expect(left.getAttribute('aria-valuenow')).toBe('260');
    expect(left.getAttribute('aria-valuemin')).toBe('220');
    expect(left.getAttribute('aria-valuemax')).toBe('420');
    expect(left.tabIndex).toBe(0);

    const split = separator(view, SPLIT);
    expect(split.classList.contains('ura-seam')).toBe(true);
    expect(split.getAttribute('aria-orientation')).toBe('vertical');
    expect(split.getAttribute('aria-valuenow')).toBe('0.5');
    expect(split.getAttribute('aria-valuemin')).toBe('0.3');
    expect(split.getAttribute('aria-valuemax')).toBe('0.7');

    const terminal = separator(view, TERMINAL);
    expect(terminal.classList.contains('ura-seam')).toBe(true);
    expect(terminal.getAttribute('aria-orientation')).toBe('horizontal');
    expect(terminal.getAttribute('aria-valuenow')).toBe('220');
    expect(terminal.getAttribute('aria-valuemin')).toBe('140');
    expect(terminal.getAttribute('aria-valuemax')).toBe('480');
    dispose();
  });

  test('split and terminal splitters only render when their region is open', async () => {
    const storage = createMemoryLayoutStorage();
    const { view, dispose } = await mountShell(storage);
    expect(view.queryAllByRole('separator', { name: LEFT })).toHaveLength(1);
    expect(view.queryAllByRole('separator', { name: SPLIT })).toHaveLength(0);
    expect(view.queryAllByRole('separator', { name: TERMINAL })).toHaveLength(0);
    dispose();
  });
});

describe('splitter keyboard resizing', () => {
  test('left drawer: Arrow 16px, Shift+Arrow 64px, Home/End, Enter resets', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);
    const left = separator(view, LEFT);

    fireEvent.keyDown(left, { key: 'ArrowRight' });
    expect(saved(storage).leftWidthPx).toBe(276);
    fireEvent.keyDown(left, { key: 'ArrowLeft' });
    expect(saved(storage).leftWidthPx).toBe(260);
    fireEvent.keyDown(left, { key: 'ArrowRight', shiftKey: true });
    expect(saved(storage).leftWidthPx).toBe(324);
    expect(separator(view, LEFT).getAttribute('aria-valuenow')).toBe('324');
    fireEvent.keyDown(left, { key: 'End' });
    expect(saved(storage).leftWidthPx).toBe(420);
    fireEvent.keyDown(left, { key: 'ArrowRight', shiftKey: true });
    expect(saved(storage).leftWidthPx).toBe(420);
    fireEvent.keyDown(left, { key: 'Home' });
    expect(saved(storage).leftWidthPx).toBe(220);
    fireEvent.keyDown(left, { key: 'ArrowLeft', shiftKey: true });
    expect(saved(storage).leftWidthPx).toBe(220);
    fireEvent.keyDown(left, { key: 'Enter' });
    expect(saved(storage).leftWidthPx).toBe(260);
    dispose();
  });

  test('split ratio: Arrow 2%, Shift+Arrow 10%, clamped to 0.30..0.70, double-click resets', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);
    const split = separator(view, SPLIT);

    // Moving the divider right widens chat, so the split pane share shrinks.
    fireEvent.keyDown(split, { key: 'ArrowRight' });
    expect(saved(storage).splitRatio).toBe(0.48);
    fireEvent.keyDown(split, { key: 'ArrowLeft', shiftKey: true });
    expect(saved(storage).splitRatio).toBe(0.58);
    fireEvent.keyDown(split, { key: 'Home' });
    expect(saved(storage).splitRatio).toBe(0.7);
    fireEvent.keyDown(split, { key: 'ArrowLeft', shiftKey: true });
    expect(saved(storage).splitRatio).toBe(0.7);
    fireEvent.keyDown(split, { key: 'End' });
    expect(saved(storage).splitRatio).toBe(0.3);
    fireEvent.keyDown(split, { key: 'ArrowRight', shiftKey: true });
    expect(saved(storage).splitRatio).toBe(0.3);
    fireEvent.dblClick(split);
    expect(saved(storage).splitRatio).toBe(0.5);
    dispose();
  });

  test('terminal: ArrowUp grows 16px, Shift 64px, clamped to 140..480, Enter resets', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);
    const terminal = separator(view, TERMINAL);

    fireEvent.keyDown(terminal, { key: 'ArrowUp' });
    expect(saved(storage).terminalHeightPx).toBe(236);
    fireEvent.keyDown(terminal, { key: 'ArrowDown', shiftKey: true });
    expect(saved(storage).terminalHeightPx).toBe(172);
    fireEvent.keyDown(terminal, { key: 'ArrowDown', shiftKey: true });
    expect(saved(storage).terminalHeightPx).toBe(140);
    fireEvent.keyDown(terminal, { key: 'End' });
    expect(saved(storage).terminalHeightPx).toBe(480);
    fireEvent.keyDown(terminal, { key: 'ArrowUp' });
    expect(saved(storage).terminalHeightPx).toBe(480);
    fireEvent.keyDown(terminal, { key: 'Home' });
    expect(saved(storage).terminalHeightPx).toBe(140);
    fireEvent.keyDown(terminal, { key: 'Enter' });
    expect(saved(storage).terminalHeightPx).toBe(220);
    dispose();
  });
});

describe('splitter pointer drag', () => {
  test('a drag updates live but saves the layout exactly once, on pointer-up', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);
    const left = separator(view, LEFT);
    const before = storage.saveCount();

    fireEvent.pointerDown(left, { button: 0, clientX: 500, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 520, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 540, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 2000, clientY: 10 });
    fireEvent.pointerMove(window, { clientX: 560, clientY: 10 });
    expect(storage.saveCount()).toBe(before);
    expect(separator(view, LEFT).getAttribute('aria-valuenow')).toBe('320');

    fireEvent.pointerUp(window, { clientX: 560, clientY: 10 });
    expect(storage.saveCount()).toBe(before + 1);
    expect(saved(storage).leftWidthPx).toBe(320);

    fireEvent.pointerMove(window, { clientX: 600, clientY: 10 });
    expect(storage.saveCount()).toBe(before + 1);
    dispose();
  });

  test('a terminal drag clamps to 140..480 and saves once', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);
    const terminal = separator(view, TERMINAL);
    const before = storage.saveCount();

    fireEvent.pointerDown(terminal, { button: 0, clientX: 10, clientY: 600 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: -400 });
    expect(separator(view, TERMINAL).getAttribute('aria-valuenow')).toBe('480');
    fireEvent.pointerMove(window, { clientX: 10, clientY: 900 });
    expect(separator(view, TERMINAL).getAttribute('aria-valuenow')).toBe('140');
    fireEvent.pointerUp(window, { clientX: 10, clientY: 900 });
    expect(storage.saveCount()).toBe(before + 1);
    expect(saved(storage).terminalHeightPx).toBe(140);
    dispose();
  });

  test('the left pane follows leftWidthPx live through an inline custom property', async () => {
    const storage = seededStorage();
    const { view, dispose } = await mountShell(storage);
    const spacer = view.container.querySelector<HTMLElement>('[data-layout-left-pane]');
    expect(spacer?.style.getPropertyValue('--ura-sidebar-width')).toBe('260px');

    fireEvent.pointerDown(separator(view, LEFT), { button: 0, clientX: 100, clientY: 0 });
    fireEvent.pointerMove(window, { clientX: 140, clientY: 0 });
    expect(spacer?.style.getPropertyValue('--ura-sidebar-width')).toBe('300px');
    fireEvent.pointerUp(window, { clientX: 140, clientY: 0 });
    dispose();
  });
});

describe('preview pointer-events guard', () => {
  for (const name of [LEFT, SPLIT, TERMINAL]) {
    test(`dragging "${name}" makes the single preview slot inert until pointer-up`, async () => {
      const storage = seededStorage();
      const { view, dispose } = await mountShell(storage);
      const slots = view.container.querySelectorAll<HTMLElement>('[data-native-preview-slot]');
      // Every tab webview is positioned over this one rect, so guarding it guards them all.
      expect(slots).toHaveLength(1);
      const slot = slots[0] as HTMLElement;
      const guard = (): Element | null => slot.closest('.pointer-events-none');

      expect(guard()).toBeNull();
      fireEvent.pointerDown(separator(view, name), { button: 0, clientX: 300, clientY: 300 });
      expect(guard()).not.toBeNull();
      fireEvent.pointerMove(window, { clientX: 310, clientY: 290 });
      expect(guard()).not.toBeNull();
      fireEvent.pointerUp(window, { clientX: 310, clientY: 290 });
      expect(guard()).toBeNull();
      dispose();
    });
  }
});
