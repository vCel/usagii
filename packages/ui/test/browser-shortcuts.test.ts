// S11.28 pins createBrowserShortcuts({ session: PreviewTabSession, actions: {
// focusAddress: () => void; openFind: () => void; closeFind: () => void;
// isFindOpen: () => boolean; reloadModifiers?: never };
// isEditableTarget?: (t: EventTarget | null) => boolean }) for S11.32.
// It returns { handleKeyDown(event: KeyboardEvent): boolean;
// handleRelayedKey(key: RelayedKey): boolean; relayScript: string; dispose(): void }.
// RelayedKey = { key: string; code?: string; ctrlKey: boolean; shiftKey: boolean;
// altKey: boolean; metaKey: boolean; isComposing?: boolean }.
// Shell and native preview share one dispatcher; true lets callers preventDefault.
// The preview-only relay must not see ordinary typing as a shortcut. S11.51
// registers the layout shortcuts on this same relay later. Tab ids match ^preview-\d+$.
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { runInNewContext } from 'node:vm';
import { waitFor } from '@solidjs/testing-library';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { createBrowserShortcuts } from '../src/lib/browser-shortcuts';
import { isIMECompositionEvent } from '../src/lib/ime';
import { shouldOpenExternal } from '../src/lib/preview-address-bar';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

type Keystroke = KeyboardEventInit & { key: string };
type ShortcutSource = 'shell' | 'relayed';

const ctrl = (key: string, shiftKey = false): Keystroke => ({ key, ctrlKey: true, shiftKey });
const alt = (key: string): Keystroke => ({ key, altKey: true });
const escapeKey = { key: 'Escape' };

const tabKeys = [ctrl('t'), ctrl('w'), ctrl('T', true), ctrl('l'), ctrl('Tab'), ctrl('Tab', true)];
const navigationKeys = [
  [alt('ArrowLeft'), 'tab_back'],
  [alt('ArrowRight'), 'tab_forward'],
  [{ key: 'F5' }, 'tab_reload'],
  [ctrl('r'), 'tab_reload'],
  [ctrl('R', true), 'tab_hard_reload'],
] as const;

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

const first = snapshot(1);
const second = snapshot(2);
const third = snapshot(3);
const cleanup: Array<() => void> = [];

afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
});

async function setup(isEditableTarget?: (target: EventTarget | null) => boolean) {
  const fake = createRecordingPreviewTabIpc(({ cmd, args }) => {
    if (cmd === 'tab_list') return { tabs: [first, second, third], activeTabId: second.tabId };
    if (cmd === 'tab_open') return { ...snapshot(4), url: args?.url };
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
  const tabSession = createPreviewTabSession({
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
  const navigate = mock(async (_url: string, _id?: string) => true);
  const session = Object.assign(tabSession, { navigate });
  cleanup.push(session.dispose);
  await session.loadTabs();
  fake.calls.length = 0;

  let findOpen = false;
  const actions = {
    focusAddress: mock(() => {}),
    openFind: mock(() => {
      findOpen = true;
    }),
    closeFind: mock(() => {
      findOpen = false;
    }),
    isFindOpen: () => findOpen,
  };
  const shortcuts = createBrowserShortcuts({
    session,
    actions,
    ...(isEditableTarget ? { isEditableTarget } : {}),
  });
  cleanup.push(shortcuts.dispose);
  const press = (source: ShortcutSource, init: Keystroke) =>
    source === 'shell'
      ? shortcuts.handleKeyDown(new KeyboardEvent('keydown', init))
      : shortcuts.handleRelayedKey({
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
          metaKey: false,
          ...init,
        });
  return { fake, session, actions, shortcuts, press };
}

describe.each(['shell', 'relayed'] as const)('%s shortcuts', (source) => {
  test('opens one new tab, closes the active tab, and reopens the last closed URL', async () => {
    const { fake, session, press } = await setup();
    const open = spyOn(session, 'openTab');
    expect(press(source, ctrl('t'))).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(session.activeTabId()).toBe('preview-4'));
    expect(fake.calls).toContainEqual({
      cmd: 'tab_open',
      args: { url: 'https://duckduckgo.com/' },
    });

    await session.switchTab(second.tabId);
    fake.calls.length = 0;
    expect(press(source, ctrl('w'))).toBe(true);
    await waitFor(() => expect(session.activeTabId()).toBe(third.tabId));
    expect(fake.calls).toContainEqual({ cmd: 'tab_close', args: { tabId: second.tabId } });

    const reopen = spyOn(session, 'reopenClosedTab');
    fake.calls.length = 0;
    expect(press(source, ctrl('T', true))).toBe(true);
    expect(reopen).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(
        fake.calls.filter(({ cmd }) => cmd !== 'tab_set_visibility' && cmd !== 'tab_set_suspended'),
      ).toEqual([{ cmd: 'tab_open', args: { url: second.url } }]),
    );
  });

  test('cycles both ways through tab order, wrapping at each end', async () => {
    const { fake, session, press } = await setup();
    const cycle = [
      [ctrl('Tab'), third.tabId],
      [ctrl('Tab'), first.tabId],
      [ctrl('Tab', true), third.tabId],
      [ctrl('Tab', true), second.tabId],
    ] as const;
    for (const [key, tabId] of cycle) {
      expect(press(source, key)).toBe(true);
      await waitFor(() => expect(session.activeTabId()).toBe(tabId));
    }
    // Each switch may re-hide only the newly shown tab while the pane is covered; tab order is
    // asserted on tab_switch alone.
    expect(
      fake.calls.filter(({ cmd }) => cmd !== 'tab_set_visibility' && cmd !== 'tab_set_suspended'),
    ).toEqual(cycle.map(([, tabId]) => ({ cmd: 'tab_switch', args: { tabId } })));
    // Visibility is diffed against what native tab_switch already did: one correction per switch at most.
    expect(fake.calls.filter(({ cmd }) => cmd === 'tab_set_visibility')).toEqual(
      cycle.map(([, tabId]) => ({ cmd: 'tab_set_visibility', args: { tabId, visible: false } })),
    );
  });

  test.each(navigationKeys)('dispatches %j as %s to the current active tab', async (key, cmd) => {
    const { fake, session, press } = await setup();
    for (const { tabId } of [second, first]) {
      if (session.activeTabId() !== tabId) await session.switchTab(tabId);
      fake.calls.length = 0;
      expect(press(source, key)).toBe(true);
      await waitFor(() => expect(fake.calls).toEqual([{ cmd, args: { tabId } }]));
    }
  });

  test('focuses the address field and opens find through shell actions', async () => {
    const { fake, actions, press } = await setup();
    expect(press(source, ctrl('l'))).toBe(true);
    expect(press(source, ctrl('f'))).toBe(true);
    expect(actions.focusAddress).toHaveBeenCalledTimes(1);
    expect(actions.openFind).toHaveBeenCalledTimes(1);
    expect(fake.calls).toEqual([]);
  });

  test('Escape prefers stopping the active load, otherwise closes find if open', async () => {
    const { fake, actions, press } = await setup();
    expect(press(source, escapeKey)).toBe(false);
    expect(press(source, ctrl('f'))).toBe(true);
    for (const { tabId } of [first, second]) {
      fake.emit({ kind: 'started', tabId, navigationGeneration: 1 });
    }
    expect(press(source, escapeKey)).toBe(true);
    await waitFor(() =>
      expect(fake.calls).toEqual([{ cmd: 'tab_stop', args: { tabId: second.tabId } }]),
    );
    expect(actions.closeFind).not.toHaveBeenCalled();

    fake.emit({ kind: 'completed', tabId: second.tabId, navigationGeneration: 1 });
    expect(press(source, escapeKey)).toBe(true);
    expect(actions.closeFind).toHaveBeenCalledTimes(1);
    expect(press(source, escapeKey)).toBe(false);
  });

  test('does not handle unknown keys, Enter, or composition frames', async () => {
    const { fake, actions, session, press } = await setup();
    const externalEnter = ctrl('Enter');
    expect(shouldOpenExternal(externalEnter)).toBe(true);
    for (const key of [
      { key: 'x' },
      ctrl('x'),
      { key: 'Enter' },
      externalEnter,
      { ...externalEnter, isComposing: true },
      { ...ctrl('t'), isComposing: true },
      { ...ctrl('l'), isComposing: true },
    ]) {
      expect(press(source, key)).toBe(false);
    }
    expect(actions.focusAddress).not.toHaveBeenCalled();
    expect(session.navigate).not.toHaveBeenCalled();
    expect(fake.calls).toEqual([]);
  });

  test.each([
    ['MacIntel', true],
    ['Win32', false],
  ] as const)(
    'treats Meta as Control on %s only when it indicates Mac',
    async (platform, handled) => {
      const original = Object.getOwnPropertyDescriptor(navigator, 'platform');
      Object.defineProperty(navigator, 'platform', { configurable: true, value: platform });
      cleanup.push(() => {
        if (original) Object.defineProperty(navigator, 'platform', original);
        else Reflect.deleteProperty(navigator, 'platform');
      });
      const { actions, press } = await setup();
      expect(press(source, { key: 'l', metaKey: true })).toBe(handled);
      expect(actions.focusAddress).toHaveBeenCalledTimes(Number(handled));
    },
  );
});

test('shell also ignores IME confirmation frames with legacy keyCode 229', async () => {
  const { shortcuts, session, actions } = await setup();
  for (const key of ['l', 'Enter']) {
    const event = new KeyboardEvent('keydown', ctrl(key));
    Object.defineProperty(event, 'keyCode', { value: 229 });
    expect(isIMECompositionEvent(event)).toBe(true);
    expect(shortcuts.handleKeyDown(event)).toBe(false);
  }
  expect(session.navigate).not.toHaveBeenCalled();
  expect(actions.focusAddress).not.toHaveBeenCalled();
});

test('address field keeps typing, Escape and Alt+arrow but permits browser shortcuts', async () => {
  const address = document.createElement('input');
  const { fake, session, shortcuts, actions } = await setup((target) => target === address);
  const press = (key: Keystroke) => {
    const event = new KeyboardEvent('keydown', key);
    Object.defineProperty(event, 'target', { value: address });
    return shortcuts.handleKeyDown(event);
  };
  fake.emit({ kind: 'started', tabId: second.tabId, navigationGeneration: 1 });
  for (const key of [{ key: 't' }, ctrl('a'), escapeKey, alt('ArrowLeft'), alt('ArrowRight')]) {
    expect(press(key)).toBe(false);
  }
  expect(fake.calls).toEqual([]);

  expect(press(ctrl('l'))).toBe(true);
  expect(press(ctrl('f'))).toBe(true);
  expect(actions.focusAddress).toHaveBeenCalledTimes(1);
  expect(actions.openFind).toHaveBeenCalledTimes(1);
  expect(press({ key: 'F5' })).toBe(true);
  await waitFor(() =>
    expect(fake.calls).toEqual([{ cmd: 'tab_reload', args: { tabId: second.tabId } }]),
  );
  expect(press(ctrl('Tab'))).toBe(true);
  await waitFor(() => expect(session.activeTabId()).toBe(third.tabId));
  expect(press(ctrl('t'))).toBe(true);
  await waitFor(() => expect(session.activeTabId()).toBe('preview-4'));
  expect(press(ctrl('w'))).toBe(true);
  await waitFor(() => expect(session.activeTabId()).toBe(third.tabId));
});

test('dispose disables both shell and native dispatch without acting again', async () => {
  const { fake, shortcuts, actions, press } = await setup();
  expect(press('shell', ctrl('l'))).toBe(true);
  shortcuts.dispose();
  for (const source of ['shell', 'relayed'] as const) {
    expect(press(source, ctrl('l'))).toBe(false);
    expect(press(source, ctrl('t'))).toBe(false);
  }
  expect(actions.focusAddress).toHaveBeenCalledTimes(1);
  expect(fake.calls).toEqual([]);
});

test('injected relay installs one keydown listener and posts only allowlisted chords to the preview host', async () => {
  const { shortcuts } = await setup();
  const { relayScript } = shortcuts;
  expect(typeof relayScript).toBe('string');
  expect(relayScript).not.toMatch(
    /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|eval|Function)\b/,
  );
  const listeners = new Map<string, EventListener[]>();
  const addEventListener = (type: string, listener: EventListener) => {
    listeners.set(type, [...(listeners.get(type) ?? []), listener]);
  };
  const ipc = { postMessage: mock((_payload: unknown) => {}) };
  const webview = { postMessage: mock((_payload: unknown) => {}) };
  const browser = {
    addEventListener,
    document: { addEventListener },
    navigator: { platform: 'Win32' },
    ipc,
    chrome: { webview },
    KeyboardEvent,
    Element,
    HTMLElement,
  };
  runInNewContext(relayScript, { ...browser, window: browser, self: browser }, { timeout: 1000 });
  expect([...listeners.keys()]).toEqual(['keydown']);
  expect(listeners.get('keydown')).toHaveLength(1);
  const keydown = listeners.get('keydown')?.[0];
  if (!keydown) throw new Error('Expected one preview keydown listener');

  const messages = () => ipc.postMessage.mock.calls.length + webview.postMessage.mock.calls.length;
  expect(messages()).toBe(0);
  const press = (init: Keystroke) =>
    keydown(new KeyboardEvent('keydown', { cancelable: true, ...init }));
  const allowed = [
    ...tabKeys,
    ...navigationKeys.map(([key]) => key),
    ctrl('f'),
    escapeKey,
    ctrl('b'),
    ctrl('i'),
    ctrl('\\'),
    ctrl('`'),
  ];
  for (const [index, key] of allowed.entries()) {
    press(key);
    expect(messages()).toBe(index + 1);
  }
  expect([ipc, webview].filter((host) => host.postMessage.mock.calls.length > 0)).toHaveLength(1);

  const characters = Array.from({ length: 95 }, (_, index) => String.fromCharCode(32 + index));
  for (const key of [...characters, 'あ', 'é', 'Enter']) {
    press({ key });
    if (!/^[bfilrtw\\`]$/i.test(key)) press(ctrl(key));
  }
  press({ ...ctrl('t'), isComposing: true });
  const ime = new KeyboardEvent('keydown', ctrl('t'));
  Object.defineProperty(ime, 'keyCode', { value: 229 });
  expect(isIMECompositionEvent(ime)).toBe(true);
  keydown(ime);
  expect(messages()).toBe(allowed.length);
});
