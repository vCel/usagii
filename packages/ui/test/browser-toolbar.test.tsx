// S11.26 pins BrowserToolbar({ session: PreviewTabSession; history: PreviewHistory;
// labels: BrowserToolbarLabels; searchEngine?: string }) and LoadingBar({ active: boolean;
// label: string }) for S11.30. The parent resolves strings; neither component imports catalog keys.
// BrowserToolbarLabels = { back: string; forward: string; reload: string; stop: string;
// hardReload: string; address: string; openExternal: string; secure: string; insecure: string;
// suggestions: string; removeSuggestion: (title: string) => string }.
// The session and history are the results of createPreviewTabSession and createPreviewHistory.
// REQUIRED FOLLOW-UP: The session has no navigate method yet. Add
// session.navigate(url: string, id?: string): Promise<boolean>, defaulting to the active tab.
// Address submission (URL, search, or suggestion) uses that method, not openTab or direct IPC.
// The tests supply only that missing method on an otherwise real session.
import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { BrowserToolbar } from '../src/features/browser/BrowserToolbar';
import { LoadingBar } from '../src/features/browser/LoadingBar';
import { createPreviewHistory } from '../src/lib/preview-history';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

const labels = {
  back: '戻る',
  forward: '進む',
  reload: '再読み込み',
  stop: '読み込みを停止',
  hardReload: 'キャッシュを無視して再読み込み',
  address: 'アドレス',
  openExternal: '外部ブラウザーで開く',
  secure: '保護された接続',
  insecure: '保護されていない接続',
  suggestions: '履歴の候補',
  removeSuggestion: (title: string) => `履歴から「${title}」を削除`,
};
const loadingLabel = 'ページを読み込み中';
const firstId = 'preview-1';
const secondId = 'preview-2';
const secureUrl = 'https://example.test/secure';
const insecureUrl = 'http://example.test/insecure';

function snapshot(tabId: string, url: string): PreviewTabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: tabId,
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

let disposeSession: (() => void) | undefined;

afterEach(() => {
  cleanup();
  disposeSession?.();
  disposeSession = undefined;
});

async function renderToolbar(searchEngine?: string) {
  const fake = createRecordingPreviewTabIpc(({ cmd }) =>
    cmd === 'tab_list'
      ? {
          tabs: [snapshot(firstId, secureUrl), snapshot(secondId, insecureUrl)],
          activeTabId: firstId,
        }
      : undefined,
  );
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
  disposeSession = session.dispose;
  await session.loadTabs();

  const values = new Map<string, string>();
  const history = createPreviewHistory({
    projectId: 'toolbar-test',
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
  });
  const view = render(() => (
    <BrowserToolbar
      session={session}
      history={history}
      labels={labels}
      searchEngine={searchEngine}
    />
  ));
  const address = () => {
    const field =
      view.queryByRole('combobox', { name: labels.address }) ??
      view.getByRole('textbox', { name: labels.address });
    if (!(field instanceof window.HTMLInputElement)) throw new Error('Expected an address input');
    return field;
  };
  const button = (name: string) => view.getByRole('button', { name });
  return { view, address, button, fake, history, navigate, session };
}

async function renderEmptyToolbar() {
  const fake = createRecordingPreviewTabIpc(({ cmd, args }) => {
    if (cmd === 'tab_list') return { tabs: [], activeTabId: null };
    if (cmd === 'tab_open') return snapshot(firstId, String(args?.url));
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
  disposeSession = session.dispose;
  await session.loadTabs();
  fake.calls.length = 0;
  const values = new Map<string, string>();
  const history = createPreviewHistory({
    projectId: 'toolbar-empty-test',
    storage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
      removeItem: (key) => void values.delete(key),
    },
  });
  const view = render(() => <BrowserToolbar session={session} history={history} labels={labels} />);
  const address = () => {
    const field = view.getByRole('combobox', { name: labels.address });
    if (!(field instanceof window.HTMLInputElement)) throw new Error('Expected an address input');
    return field;
  };
  const disabled = (name: string) => {
    const control = view.getByRole('button', { name });
    return control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true';
  };
  return { view, address, disabled, fake, session };
}

function submit(input: HTMLInputElement, value: string, ctrlKey = false) {
  fireEvent.input(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey });
}

describe('BrowserToolbar', () => {
  test('back and forward follow the active tab history flags and target that tab', async () => {
    const { button, fake, session } = await renderToolbar();
    const disabled = (name: string) => {
      const control = button(name);
      return control.matches(':disabled') || control.getAttribute('aria-disabled') === 'true';
    };
    expect(disabled(labels.back)).toBe(true);
    expect(disabled(labels.forward)).toBe(true);

    fake.emit({
      kind: 'history_changed',
      tabId: secondId,
      navigationGeneration: 1,
      canGoBack: true,
      canGoForward: false,
    });
    expect(disabled(labels.back)).toBe(true);
    await session.switchTab(secondId);
    expect(disabled(labels.back)).toBe(false);
    expect(disabled(labels.forward)).toBe(true);
    fireEvent.click(button(labels.back));
    await waitFor(() =>
      expect(fake.calls).toContainEqual({ cmd: 'tab_back', args: { tabId: secondId } }),
    );

    fake.emit({
      kind: 'history_changed',
      tabId: secondId,
      navigationGeneration: 1,
      canGoBack: false,
      canGoForward: true,
    });
    expect(disabled(labels.back)).toBe(true);
    expect(disabled(labels.forward)).toBe(false);
    fireEvent.click(button(labels.forward));
    await waitFor(() =>
      expect(fake.calls).toContainEqual({ cmd: 'tab_forward', args: { tabId: secondId } }),
    );
  });

  test('reload becomes stop and shows the loading bar only for the active tab', async () => {
    const { button, view, fake, session } = await renderToolbar();
    fireEvent.click(button(labels.reload));
    await waitFor(() =>
      expect(fake.calls).toContainEqual({ cmd: 'tab_reload', args: { tabId: firstId } }),
    );
    fake.emit({ kind: 'started', tabId: secondId, navigationGeneration: 1 });
    expect(button(labels.reload)).toBeTruthy();
    expect(view.queryByRole('progressbar')).toBeNull();

    await session.switchTab(secondId);
    expect(view.queryByRole('button', { name: labels.reload })).toBeNull();
    expect(view.getByRole('progressbar')).toBeTruthy();
    fireEvent.click(button(labels.stop));
    await waitFor(() =>
      expect(fake.calls).toContainEqual({ cmd: 'tab_stop', args: { tabId: secondId } }),
    );
    fake.emit({ kind: 'completed', tabId: secondId, navigationGeneration: 1 });
    expect(button(labels.reload)).toBeTruthy();
    expect(view.queryByRole('button', { name: labels.stop })).toBeNull();
    expect(view.queryByRole('progressbar')).toBeNull();
  });

  test('the reload control exposes a named hard reload action in its context menu', async () => {
    const { button, view, fake } = await renderToolbar();
    fireEvent.contextMenu(button(labels.reload));
    fireEvent.click(
      view.queryByRole('menuitem', { name: labels.hardReload }) ?? button(labels.hardReload),
    );
    await waitFor(() =>
      expect(fake.calls).toContainEqual({ cmd: 'tab_hard_reload', args: { tabId: firstId } }),
    );
    expect(fake.calls.some(({ cmd }) => cmd === 'tab_reload')).toBe(false);
  });

  test('shows and selects the committed URL and reflects its security on tab switch', async () => {
    const { view, address, session } = await renderToolbar();
    const indicator = (label: string) => view.queryByLabelText(label) ?? view.queryByText(label);
    expect(address().value).toBe(secureUrl);
    expect(indicator(labels.secure)).toBeTruthy();
    address().setSelectionRange(0, 0);
    address().focus();
    expect(address().selectionStart).toBe(0);
    expect(address().selectionEnd).toBe(secureUrl.length);

    address().blur();
    await session.switchTab(secondId);
    expect(address().value).toBe(insecureUrl);
    expect(indicator(labels.insecure)).toBeTruthy();
    expect(indicator(labels.secure)).toBeNull();
  });

  test.each([
    ['docs.example.test/guide', 'https://docs.example.test/guide', undefined],
    ['solid signals', 'https://duckduckgo.com/?q=solid%20signals', undefined],
    [
      '? example.test',
      'https://search.example.test/?q=example.test',
      'https://search.example.test/?q={query}',
    ],
  ])('submits %s through the session navigation path', async (value, expected, engine) => {
    const { address, navigate } = await renderToolbar(engine);
    submit(address(), value);
    await waitFor(() => expect(navigate.mock.calls.map(([url]) => url)).toEqual([expected]));
    expect(navigate.mock.calls[0]?.[1] ?? firstId).toBe(firstId);
  });

  test('marks invalid input without navigating', async () => {
    const { address, navigate } = await renderToolbar();
    submit(address(), 'file:///preview-test.html');
    await waitFor(() => expect(address().getAttribute('aria-invalid')).toBe('true'));
    expect(navigate).not.toHaveBeenCalled();
  });

  test('opens the current URL externally by Ctrl+Enter without navigating; the button lives in the overflow menu', async () => {
    const { address, fake, navigate, view } = await renderToolbar();
    const externalCalls = () => fake.calls.filter(({ cmd }) => cmd === 'open_external');
    const expected = { cmd: 'open_external', args: { url: secureUrl } };
    expect(view.queryByRole('button', { name: labels.openExternal })).toBeNull();
    address().focus();
    fireEvent.keyDown(address(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(externalCalls()).toEqual([expected]));
    expect(navigate).not.toHaveBeenCalled();
  });

  test('filters history, moves the highlight with arrow keys, and opens the highlighted URL', async () => {
    const { address, history, navigate, view } = await renderToolbar();
    const first = { url: 'https://example.test/a', title: 'Guide Alpha', visitedAt: 3 };
    const second = { url: 'https://example.test/guide-beta', title: 'Beta docs', visitedAt: 2 };
    history.record(first);
    history.record(second);
    history.record({ url: 'https://example.test/other', title: 'Other docs', visitedAt: 1 });
    const suggest = spyOn(history, 'suggest');
    const moveSelection = spyOn(history, 'moveSelection');
    address().focus();
    fireEvent.input(address(), { target: { value: 'guide' } });

    const list = within(view.getByRole('listbox', { name: labels.suggestions }));
    expect(suggest).toHaveBeenCalledWith('guide');
    expect(list.getAllByRole('option')).toHaveLength(2);
    const selected = (title: string) =>
      list.getByRole('option', { name: new RegExp(title), selected: true });
    fireEvent.keyDown(address(), { key: 'ArrowDown' });
    expect(selected(first.title)).toBeTruthy();
    fireEvent.keyDown(address(), { key: 'ArrowDown' });
    expect(selected(second.title)).toBeTruthy();
    fireEvent.keyDown(address(), { key: 'ArrowUp' });
    expect(selected(first.title)).toBeTruthy();
    expect(moveSelection.mock.calls).toEqual([[1], [1], [-1]]);
    fireEvent.keyDown(address(), { key: 'Enter' });
    await waitFor(() => expect(navigate.mock.calls.map(([url]) => url)).toEqual([first.url]));
  });

  test('removes a history row by its named control and closes suggestions on Escape', async () => {
    const { address, history, navigate, view } = await renderToolbar();
    const removed = { url: 'https://example.test/a', title: 'Guide Alpha', visitedAt: 2 };
    history.record(removed);
    history.record({ url: 'https://example.test/b', title: 'Guide Beta', visitedAt: 1 });
    const remove = spyOn(history, 'remove');
    address().focus();
    fireEvent.input(address(), { target: { value: 'guide' } });
    const listbox = () => view.queryByRole('listbox', { name: labels.suggestions });
    expect(listbox()).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: labels.removeSuggestion(removed.title) }));
    expect(remove).toHaveBeenCalledWith(removed.url);
    expect(view.queryByRole('option', { name: /Guide Alpha/ })).toBeNull();
    expect(view.getByRole('option', { name: /Guide Beta/ })).toBeTruthy();
    fireEvent.keyDown(address(), { key: 'Escape' });
    expect(listbox()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('BrowserToolbar with no tab', () => {
  test('keeps the address field usable while back, forward and reload stay disabled', async () => {
    const { address, disabled, fake } = await renderEmptyToolbar();
    expect(address().matches(':disabled')).toBe(false);
    expect(address().value).toBe('');
    expect(disabled(labels.back)).toBe(true);
    expect(disabled(labels.forward)).toBe(true);
    expect(disabled(labels.reload)).toBe(true);
    expect(fake.calls).toEqual([]);
  });

  test('typing a URL and pressing Enter opens the first tab through the session', async () => {
    const { address, disabled, fake, session } = await renderEmptyToolbar();
    submit(address(), 'docs.example.test/guide');
    const target = 'https://docs.example.test/guide';
    await waitFor(() => expect(session.activeTabId()).toBe(firstId));
    expect(fake.calls.filter(({ cmd }) => cmd === 'tab_open' || cmd === 'tab_navigate')).toEqual([
      { cmd: 'tab_open', args: { url: target } },
    ]);
    await waitFor(() => expect(address().value).toBe(target));
    expect(disabled(labels.reload)).toBe(false);
    expect(disabled(labels.back)).toBe(true);
  });

  test('invalid input with no tab is marked without opening a tab', async () => {
    const { address, fake } = await renderEmptyToolbar();
    submit(address(), 'file:///preview-test.html');
    await waitFor(() => expect(address().getAttribute('aria-invalid')).toBe('true'));
    expect(fake.calls.some(({ cmd }) => cmd === 'tab_open')).toBe(false);
  });
});

describe('LoadingBar', () => {
  test('exposes a named progressbar only while active and does not animate with reduced motion', () => {
    const original = window.matchMedia;
    const reducedMotion = (query: string) =>
      Object.defineProperty(original(query), 'matches', {
        value: query === '(prefers-reduced-motion: reduce)',
        configurable: true,
      });
    const windowMedia = spyOn(window, 'matchMedia').mockImplementation(reducedMotion);
    const globalMedia = spyOn(globalThis, 'matchMedia').mockImplementation(reducedMotion);
    try {
      const [active, setActive] = createSignal(false);
      const view = render(() => <LoadingBar active={active()} label={loadingLabel} />);
      const progress = () => view.queryByRole('progressbar', { name: loadingLabel });
      expect(progress()).toBeNull();
      setActive(true);
      const bar = view.getByRole('progressbar', { name: loadingLabel });
      for (const element of [bar, ...bar.querySelectorAll('*')]) {
        const { animationName, animationDuration } = getComputedStyle(element);
        expect(
          !animationName ||
            animationName === 'none' ||
            (Boolean(animationDuration) &&
              animationDuration.split(',').every((duration) => Number.parseFloat(duration) === 0)),
        ).toBe(true);
      }
      setActive(false);
      expect(progress()).toBeNull();
    } finally {
      globalMedia.mockRestore();
      windowMedia.mockRestore();
    }
  });
});
