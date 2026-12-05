// S11.51 registers the four layout chords (Ctrl+B drawer, Ctrl+` terminal, Ctrl+I
// inspector, Ctrl+\ split) on the SAME dispatcher and relay as the browser set.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { waitFor } from '@solidjs/testing-library';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { JA_CATALOG } from '../src/i18n/locales/ja';
import { ZH_HANS_CATALOG } from '../src/i18n/locales/zh-Hans';
import { ZH_HANT_CATALOG } from '../src/i18n/locales/zh-Hant';
import { createBrowserShortcuts } from '../src/lib/browser-shortcuts';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createMemoryLayoutStorage, createWorkspaceLayout } from '../src/lib/workspace-layout';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

type Keystroke = KeyboardEventInit & { key: string };
type Source = 'shell' | 'relayed';

const ctrl = (key: string, shiftKey = false): Keystroke => ({ key, ctrlKey: true, shiftKey });

const layoutChords = {
  drawer: ctrl('b'),
  terminal: ctrl('`'),
  inspector: ctrl('i'),
  split: ctrl('\\'),
} as const;

function snapshot(index: number): PreviewTabSnapshot {
  const tabId = `preview-${index}`;
  return {
    tabId,
    label: tabId,
    url: `https://example.test/page-${index}`,
    title: tabId,
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: true,
    canGoForward: true,
  };
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

async function setup(isEditableTarget?: (target: EventTarget | null) => boolean) {
  const fake = createRecordingPreviewTabIpc(({ cmd, args }) => {
    if (cmd === 'tab_list') return { tabs: [snapshot(1), snapshot(2)], activeTabId: 'preview-1' };
    if (cmd === 'tab_open') return { ...snapshot(3), url: args?.url };
    return undefined;
  });
  const { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents } =
    fake.port;
  if (
    !listTabs ||
    !openTab ||
    !closeTab ||
    !switchTab ||
    !setZoom ||
    !setTheme ||
    !subscribeTabEvents
  ) {
    throw new Error('Recording IPC is missing the preview tab commands');
  }
  const session = createPreviewTabSession({
    ipc: {
      ...fake.port,
      listTabs,
      openTab,
      closeTab,
      switchTab,
      setZoom,
      setTheme,
      subscribeTabEvents,
    },
  });
  cleanup.push(session.dispose);
  await session.loadTabs();
  fake.calls.length = 0;

  const store = createWorkspaceLayout({ storage: createMemoryLayoutStorage() });
  const layout = {
    toggleLeft: mock(() => store.toggleLeft()),
    toggleTerminal: mock(() => store.toggleTerminal()),
    toggleInspector: mock(() => store.toggleInspector()),
    toggleSplit: mock(() => store.toggleSplit()),
  };
  const actions = {
    focusAddress: mock(() => {}),
    openFind: mock(() => {}),
    closeFind: mock(() => {}),
    isFindOpen: () => false,
  };
  const shortcuts = createBrowserShortcuts({
    session,
    actions,
    layout,
    ...(isEditableTarget ? { isEditableTarget } : {}),
  });
  cleanup.push(shortcuts.dispose);
  const press = (source: Source, init: Keystroke, target?: EventTarget) => {
    if (source === 'relayed') {
      return shortcuts.handleRelayedKey({
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        metaKey: false,
        ...init,
      });
    }
    const event = new KeyboardEvent('keydown', init);
    if (target) Object.defineProperty(event, 'target', { value: target });
    return shortcuts.handleKeyDown(event);
  };
  return { fake, session, store, layout, actions, shortcuts, press };
}

describe.each(['shell', 'relayed'] as const)('%s layout shortcuts', (source) => {
  test('Ctrl+B toggles the left drawer', async () => {
    const { store, layout, press } = await setup();
    const before = store.leftOpen();
    expect(press(source, layoutChords.drawer)).toBe(true);
    expect(store.leftOpen()).toBe(!before);
    expect(press(source, layoutChords.drawer)).toBe(true);
    expect(store.leftOpen()).toBe(before);
    expect(layout.toggleLeft).toHaveBeenCalledTimes(2);
  });

  test('Ctrl+` toggles the bottom terminal', async () => {
    const { store, press } = await setup();
    expect(store.terminalOpen()).toBe(false);
    expect(press(source, layoutChords.terminal)).toBe(true);
    expect(store.terminalOpen()).toBe(true);
    expect(press(source, layoutChords.terminal)).toBe(true);
    expect(store.terminalOpen()).toBe(false);
  });

  test('Ctrl+I toggles the inspector', async () => {
    const { store, press } = await setup();
    const before = store.inspectorOpen();
    expect(press(source, layoutChords.inspector)).toBe(true);
    expect(store.inspectorOpen()).toBe(!before);
  });

  test('Ctrl+\\ toggles the split, reopening on the remembered split tab', async () => {
    const { store, press } = await setup();
    store.openSplit('git');
    store.closeSplit();
    expect(store.splitOpen()).toBe(false);
    expect(press(source, layoutChords.split)).toBe(true);
    expect(store.splitOpen()).toBe(true);
    expect(store.splitTab()).toBe('git');
    expect(store.activeSplitTab()).toBe('git');
    expect(press(source, layoutChords.split)).toBe(true);
    expect(store.splitOpen()).toBe(false);
  });

  test('layout chords never act with Shift, Alt or without Control', async () => {
    const { layout, press } = await setup();
    for (const key of ['b', '`', 'i', '\\']) {
      expect(press(source, { ...ctrl(key), shiftKey: true })).toBe(false);
      expect(press(source, { ...ctrl(key), altKey: true })).toBe(false);
      expect(press(source, { key })).toBe(false);
    }
    for (const toggle of Object.values(layout)) expect(toggle).not.toHaveBeenCalled();
  });

  test('ignores every layout chord during IME composition', async () => {
    const { layout, press } = await setup();
    for (const chord of Object.values(layoutChords)) {
      expect(press(source, { ...chord, isComposing: true })).toBe(false);
    }
    for (const toggle of Object.values(layout)) expect(toggle).not.toHaveBeenCalled();
  });

  test('browser chords keep working unchanged in the same dispatcher', async () => {
    const { fake, session, actions, layout, press } = await setup();
    expect(press(source, ctrl('l'))).toBe(true);
    expect(press(source, ctrl('f'))).toBe(true);
    expect(actions.focusAddress).toHaveBeenCalledTimes(1);
    expect(actions.openFind).toHaveBeenCalledTimes(1);
    expect(press(source, ctrl('Tab'))).toBe(true);
    await waitFor(() => expect(session.activeTabId()).toBe('preview-2'));
    for (const [key, cmd] of [
      [{ key: 'F5' }, 'tab_reload'],
      [ctrl('r'), 'tab_reload'],
      [ctrl('R', true), 'tab_hard_reload'],
      [{ key: 'ArrowLeft', altKey: true }, 'tab_back'],
      [{ key: 'ArrowRight', altKey: true }, 'tab_forward'],
    ] as const) {
      fake.calls.length = 0;
      expect(press(source, key)).toBe(true);
      await waitFor(() => expect(fake.calls).toEqual([{ cmd, args: { tabId: 'preview-2' } }]));
    }
    expect(press(source, ctrl('t'))).toBe(true);
    await waitFor(() => expect(session.activeTabId()).toBe('preview-3'));
    expect(press(source, ctrl('w'))).toBe(true);
    await waitFor(() => expect(session.activeTabId()).not.toBe('preview-3'));
    expect(press(source, ctrl('T', true))).toBe(true);
    for (const toggle of Object.values(layout)) expect(toggle).not.toHaveBeenCalled();
  });
});

test('shell layout chords are ignored in an editable target while browser chords still act', async () => {
  const field = document.createElement('textarea');
  const { store, layout, actions, press } = await setup((target) => target === field);
  const before = {
    left: store.leftOpen(),
    terminal: store.terminalOpen(),
    inspector: store.inspectorOpen(),
    split: store.splitOpen(),
  };
  for (const chord of Object.values(layoutChords)) {
    expect(press('shell', chord, field)).toBe(false);
  }
  for (const toggle of Object.values(layout)) expect(toggle).not.toHaveBeenCalled();
  expect({
    left: store.leftOpen(),
    terminal: store.terminalOpen(),
    inspector: store.inspectorOpen(),
    split: store.splitOpen(),
  }).toEqual(before);
  expect(press('shell', ctrl('l'), field)).toBe(true);
  expect(actions.focusAddress).toHaveBeenCalledTimes(1);
});

test('shell IME frames with legacy keyCode 229 never toggle the layout', async () => {
  const { layout, shortcuts } = await setup();
  for (const chord of Object.values(layoutChords)) {
    const event = new KeyboardEvent('keydown', chord);
    Object.defineProperty(event, 'keyCode', { value: 229 });
    expect(shortcuts.handleKeyDown(event)).toBe(false);
  }
  for (const toggle of Object.values(layout)) expect(toggle).not.toHaveBeenCalled();
});

test('browser chords stay inactive in the shell when the preview is hidden, layout chords do not', async () => {
  const fake = createRecordingPreviewTabIpc(() => undefined);
  const session = createPreviewTabSession({ ipc: fake.port as never });
  cleanup.push(session.dispose);
  const actions = {
    focusAddress: mock(() => {}),
    openFind: mock(() => {}),
    closeFind: mock(() => {}),
    isFindOpen: () => false,
  };
  const toggleLeft = mock(() => {});
  const shortcuts = createBrowserShortcuts({
    session,
    actions,
    layout: {
      toggleLeft,
      toggleTerminal: () => {},
      toggleInspector: () => {},
      toggleSplit: () => {},
    },
    isBrowserActive: () => false,
  });
  cleanup.push(shortcuts.dispose);
  expect(shortcuts.handleKeyDown(new KeyboardEvent('keydown', ctrl('l')))).toBe(false);
  expect(shortcuts.handleKeyDown(new KeyboardEvent('keydown', ctrl('b')))).toBe(true);
  expect(shortcuts.handleRelayedKey({ ...ctrl('l') })).toBe(true);
  expect(actions.focusAddress).toHaveBeenCalledTimes(1);
  expect(toggleLeft).toHaveBeenCalledTimes(1);
});

test('the injected relay posts the four layout chords, but not from editable page fields', async () => {
  const { shortcuts } = await setup();
  const listeners: EventListener[] = [];
  const addEventListener = (_type: string, listener: EventListener) => listeners.push(listener);
  const webview = { postMessage: mock((_payload: unknown) => {}) };
  const browser = {
    addEventListener,
    document: { addEventListener },
    chrome: { webview },
    KeyboardEvent,
    Element,
    HTMLElement,
  };
  runInNewContext(shortcuts.relayScript, { ...browser, window: browser, self: browser });
  const keydown = listeners[0];
  if (!keydown) throw new Error('Expected one preview keydown listener');
  const press = (init: Keystroke, target?: unknown) => {
    const event = new KeyboardEvent('keydown', { cancelable: true, ...init });
    if (target) Object.defineProperty(event, 'target', { value: target });
    keydown(event);
    return event.defaultPrevented;
  };
  for (const chord of Object.values(layoutChords)) expect(press(chord)).toBe(true);
  expect(
    webview.postMessage.mock.calls.map(([payload]) => (payload as { key: string }).key),
  ).toEqual(['b', '`', 'i', '\\']);
  for (const target of [
    { tagName: 'INPUT' },
    { tagName: 'TEXTAREA' },
    { tagName: 'SELECT' },
    { tagName: 'DIV', isContentEditable: true },
  ]) {
    for (const chord of Object.values(layoutChords)) expect(press(chord, target)).toBe(false);
  }
  for (const key of ['b', '`', 'i', '\\']) {
    press({ ...ctrl(key), shiftKey: true });
    press({ ...ctrl(key), altKey: true });
    press({ ...ctrl(key), isComposing: true });
  }
  expect(webview.postMessage).toHaveBeenCalledTimes(4);
  expect(press(ctrl('t'), { tagName: 'INPUT' })).toBe(true);
  expect(webview.postMessage).toHaveBeenCalledTimes(5);
});

test('every layout shortcut has a localized title hint in all four locales', () => {
  const keys = [
    ['shell.shortcutHint.sidebar', 'Ctrl+B'],
    ['shell.shortcutHint.terminal', 'Ctrl+`'],
    ['shell.shortcutHint.inspector', 'Ctrl+I'],
    ['shell.shortcutHint.split', 'Ctrl+\\'],
  ] as const;
  for (const catalog of [EN_CATALOG, JA_CATALOG, ZH_HANS_CATALOG, ZH_HANT_CATALOG]) {
    for (const [key, chord] of keys) {
      const value = (catalog as Record<string, string>)[key];
      expect(typeof value).toBe('string');
      expect(value).toContain(chord);
    }
  }
});
