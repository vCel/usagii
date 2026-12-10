// S11.27 pins the S11.31 contract:
// BrowserOverflowMenu({ session: PreviewTabSession, labels: BrowserOverflowLabels,
//   narrow: boolean, onOpenFind: () => void, device: { options: ReadonlyArray<{
//   id: string; label: string }>; value: string; onSelect: (id: string) => void;
//   onRotate: () => void } })
// FindBar({ session: PreviewTabSession, labels: BrowserFindLabels, open: boolean,
//   onClose: () => void })
// PreviewTabSession is the result of createPreviewTabSession. The labels below
// enumerate the two label types: all strings are resolved by the parent so the
// components do not import catalog keys. Device controls delegate to the parent
// because preset and rotation state live outside the tab session.
// Tab ids match ^preview-\d+$. Theme and clear data are preview-profile-wide;
// DevTools, hard reload, page zoom, find and the external URL use the active tab.
// Shift+Enter assumes a follow-up adds backwards?: boolean to session.find opts.
// The Ctrl+F shortcut belongs to S11.28, not these components.
import { afterEach, describe, expect, mock, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { BrowserOverflowMenu } from '../src/features/browser/BrowserOverflowMenu';
import { FindBar } from '../src/features/browser/FindBar';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

const labels = {
  menu: 'その他のプレビューツール',
  devtools: '開発者ツールを開く',
  zoomIn: '拡大',
  zoomOut: '縮小',
  zoomReset: '倍率をリセット',
  hardReload: '強制再読み込み',
  clearData: 'データを消去',
  clearDataNote: '消去はプレビュープロファイル全体に適用されます',
  find: 'ページ内を検索',
  theme: 'ページの配色',
  themeLight: 'ライト',
  themeDark: 'ダーク',
  themeSystem: 'システムに従う',
  device: 'プレビュー端末',
  deviceRotate: '端末を回転',
  openExternal: '外部ブラウザーで開く',
};

const findLabels = {
  find: 'ページ内の検索語',
  next: '次の一致',
  previous: '前の一致',
  close: '検索を閉じる',
  matchCase: '大文字と小文字を区別',
  unavailable: 'この環境ではページ内検索を利用できません',
};

const desktop = { id: 'desktop-1280', label: 'デスクトップ端末' };
const mobile = { id: 'mobile-iphone-emulated', label: 'モバイル端末' };
const deviceOptions = [desktop, mobile] as const;

function snapshot(index: number): PreviewTabSnapshot {
  const tabId = `preview-${index}`;
  return {
    tabId,
    label: tabId,
    url: `https://example.test/page-${index}`,
    title: `Page ${index}`,
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: true,
    canGoForward: true,
  };
}

const first = snapshot(1);
const second = snapshot(2);
let disposeSession: (() => void) | undefined;

afterEach(() => {
  cleanup();
  disposeSession?.();
  disposeSession = undefined;
});

async function loadSession(findUnsupported = false) {
  const fake = createRecordingPreviewTabIpc(({ cmd }) => {
    if (cmd === 'tab_list') return { tabs: [first, second], activeTabId: second.tabId };
    if (cmd === 'tab_find' && findUnsupported) throw { code: 'find_unsupported' };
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
  const callsFor = (command: string) =>
    fake.calls.filter(({ cmd }) => cmd === command).map(({ args }) => args);
  return { session, callsFor };
}

async function renderMenu(narrow = true) {
  const state = await loadSession();
  const onOpenFind = mock(() => {});
  const onRotate = mock(() => {});
  const [deviceValue, setDeviceValue] = createSignal(mobile.id);
  const onSelect = mock((id: string) => setDeviceValue(id));
  const view = render(() => (
    <BrowserOverflowMenu
      session={state.session}
      labels={labels}
      narrow={narrow}
      onOpenFind={onOpenFind}
      device={{
        options: deviceOptions,
        get value() {
          return deviceValue();
        },
        onSelect,
        onRotate,
      }}
    />
  ));
  const trigger = view.getByRole('button', { name: labels.menu });
  const openMenu = () => {
    if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger);
    return within(view.getByRole('menu'));
  };
  const choose = (name: string) => fireEvent.click(openMenu().getByRole('menuitem', { name }));
  return { ...state, view, trigger, openMenu, choose, onOpenFind, onSelect, onRotate };
}

const actionNames = [
  labels.devtools,
  labels.zoomIn,
  labels.zoomOut,
  labels.zoomReset,
  labels.hardReload,
  labels.clearData,
  labels.find,
  labels.deviceRotate,
  labels.openExternal,
];

function expectNoPrimaryControls(scope: ReturnType<typeof within>) {
  expect(scope.queryByRole('button', { name: /^(back|forward|reload)$/i })).toBeNull();
  expect(scope.queryByRole('menuitem', { name: /^(back|forward|reload)$/i })).toBeNull();
  expect(scope.queryByRole('textbox')).toBeNull();
  expect(scope.queryByRole('searchbox')).toBeNull();
}

describe('BrowserOverflowMenu', () => {
  test('keeps narrow secondary tools in the menu and leaves primary navigation to the parent', async () => {
    const { view, trigger, openMenu } = await renderMenu();
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(view.queryByRole('menu')).toBeNull();
    expect(view.getAllByRole('button')).toEqual([trigger]);
    expect(view.queryByRole('combobox')).toBeNull();
    expect(view.queryByRole('radiogroup')).toBeNull();
    expectNoPrimaryControls(view);

    const menu = openMenu();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(menu.getAllByRole('menuitem')[0]?.getAttribute('aria-label')).toBe(labels.openExternal);
    for (const name of actionNames) {
      expect(menu.getByRole('menuitem', { name })).toBe(view.getByRole('menuitem', { name }));
      expect(view.queryByRole('button', { name })).toBeNull();
    }
    expect(menu.queryByText(labels.clearDataNote)).toBeNull();
    expectNoPrimaryControls(view);
  });

  test('does not render primary navigation in wide mode either', async () => {
    const { view, openMenu } = await renderMenu(false);
    expectNoPrimaryControls(view);
    openMenu();
    expectNoPrimaryControls(view);
  });

  test('targets only the active preview for DevTools, hard reload and the external URL', async () => {
    const { session, choose, callsFor } = await renderMenu();
    expect(callsFor('tab_open_devtools')).toEqual([]);
    for (const tab of [second, first]) {
      await session.switchTab(tab.tabId);
      choose(labels.devtools);
      choose(labels.hardReload);
      choose(labels.openExternal);
    }
    const targets = [second, first].map(({ tabId }) => ({ tabId }));
    await waitFor(() =>
      expect(callsFor('open_external')).toEqual([{ url: second.url }, { url: first.url }]),
    );
    expect(callsFor('tab_hard_reload')).toEqual(targets);
    expect(callsFor('tab_open_devtools')).toEqual(targets);
    for (const target of callsFor('tab_open_devtools')) {
      expect(target?.tabId).toMatch(/^preview-\d+$/);
    }
  });

  test('applies 0.1 page zoom steps, clamps both limits, and resets only the active tab', async () => {
    const { session, choose, callsFor } = await renderMenu();
    await session.setZoom(first.tabId, 1.4);
    const expectZoom = async (name: string, zoom: number) => {
      choose(name);
      await waitFor(() => expect(session.activeTab()?.zoom).toBeCloseTo(zoom, 10));
      const call = callsFor('tab_set_zoom').at(-1);
      expect(call?.tabId).toBe(second.tabId);
      expect(call?.factor).toBeCloseTo(zoom, 10);
    };

    await expectZoom(labels.zoomIn, 1.1);
    await expectZoom(labels.zoomOut, 1);
    await session.setZoom(second.tabId, 1.95);
    await expectZoom(labels.zoomIn, 2);
    await session.setZoom(second.tabId, 0.55);
    await expectZoom(labels.zoomOut, 0.5);
    await expectZoom(labels.zoomReset, 1);
    expect(session.tabs().find(({ tabId }) => tabId === first.tabId)?.zoom).toBe(1.4);
  });

  test('clears shared preview data without a tab id and opens Find through the parent', async () => {
    const { choose, callsFor, onOpenFind } = await renderMenu();
    choose(labels.clearData);
    await waitFor(() => expect(callsFor('tab_clear_data')).toEqual([undefined]));
    choose(labels.find);
    expect(onOpenFind).toHaveBeenCalledTimes(1);
    expect(callsFor('tab_find')).toEqual([]);
  });

  test('omits the page color scheme selector and clear-data instructions from the overflow menu', async () => {
    const { openMenu } = await renderMenu();
    const menu = openMenu();
    expect(menu.queryByRole('group', { name: labels.theme })).toBeNull();
    expect(menu.queryByRole('radiogroup', { name: labels.theme })).toBeNull();
    expect(menu.queryByText(labels.clearDataNote)).toBeNull();
  });

  test('renders the supplied device selection and delegates preset changes and rotation', async () => {
    const { openMenu, choose, onSelect, onRotate } = await renderMenu();
    const menu = openMenu();
    const select = menu.queryByRole('combobox', { name: labels.device });
    if (select?.tagName === 'SELECT') {
      expect((select as HTMLSelectElement).value).toBe(mobile.id);
      expect(within(select).getByRole('option', { name: desktop.label })).toBeTruthy();
      expect(within(select).getByRole('option', { name: mobile.label })).toBeTruthy();
      fireEvent.change(select, { target: { value: desktop.id } });
    } else if (select) {
      fireEvent.click(select);
      const list = within(menu.getByRole('listbox'));
      expect(
        list
          .getByRole('option', { name: new RegExp(`^${mobile.label}`) })
          .getAttribute('aria-selected'),
      ).toBe('true');
      fireEvent.click(list.getByRole('option', { name: desktop.label }));
    } else {
      const group =
        menu.queryByRole('radiogroup', { name: labels.device }) ??
        menu.getByRole('group', { name: labels.device });
      const scope = within(group);
      const option = (name: string) =>
        scope.queryByRole('menuitemradio', { name }) ?? scope.getByRole('radio', { name });
      const selected = option(mobile.label);
      expect(
        selected.tagName === 'INPUT'
          ? (selected as HTMLInputElement).checked
          : selected.getAttribute('aria-checked') === 'true',
      ).toBe(true);
      fireEvent.click(option(desktop.label));
    }
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(desktop.id);
    choose(labels.deviceRotate);
    expect(onRotate).toHaveBeenCalledTimes(1);
  });

  test('applies the selected and danger state classes to menu items', async () => {
    const { openMenu } = await renderMenu();
    const menu = openMenu();
    const selected = menu.getByRole('menuitemradio', { name: mobile.label });
    const unselected = menu.getByRole('menuitemradio', { name: desktop.label });
    expect(selected.getAttribute('aria-checked')).toBe('true');
    expect(selected.classList.contains('bg-element-fill-selected')).toBe(true);
    expect(unselected.classList.contains('bg-element-fill-selected')).toBe(false);
    const clearData = menu.getByRole('menuitem', { name: labels.clearData });
    expect(clearData.classList.contains('ura-danger-item')).toBe(true);
    const find = menu.getByRole('menuitem', { name: labels.find });
    expect(find.classList.contains('ura-danger-item')).toBe(false);
  });

  test('arrows move focus, Escape returns it, and Enter activates the focused item', async () => {
    const { view, trigger, callsFor } = await renderMenu();
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const menu = view.getByRole('menu');
    const initialItem = document.activeElement;
    expect(initialItem).not.toBe(menu);
    expect(menu.contains(initialItem)).toBe(true);
    if (!initialItem) throw new Error('Expected an initially focused menu item');
    fireEvent.keyDown(initialItem, { key: 'ArrowDown' });
    const nextItem = document.activeElement;
    expect(nextItem).not.toBe(initialItem);
    expect(menu.contains(nextItem)).toBe(true);
    if (!nextItem) throw new Error('Expected the next focused menu item');
    fireEvent.keyDown(nextItem, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(initialItem);

    fireEvent.keyDown(initialItem, { key: 'Escape' });
    expect(view.queryByRole('menu')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
    expect(callsFor('tab_open_devtools')).toEqual([]);

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const devtools = view.getByRole('menuitem', { name: labels.devtools });
    devtools.focus();
    expect(document.activeElement).toBe(devtools);
    fireEvent.keyDown(devtools, { key: 'Enter' });
    fireEvent.keyUp(devtools, { key: 'Enter' });
    await waitFor(() => expect(callsFor('tab_open_devtools')).toEqual([{ tabId: second.tabId }]));
  });
});

async function renderFind(findUnsupported = false) {
  const state = await loadSession(findUnsupported);
  const [open, setOpen] = createSignal(false);
  const onClose = mock(() => setOpen(false));
  const view = render(() => (
    <FindBar session={state.session} labels={findLabels} open={open()} onClose={onClose} />
  ));
  const name = findLabels.find;
  const input = () =>
    view.queryByRole('searchbox', { name }) ?? view.getByRole('textbox', { name });
  return { ...state, view, input, setOpen, onClose };
}

describe('FindBar', () => {
  test('focuses the named search field on open and closes via Escape or the close button', async () => {
    const { view, input, setOpen, onClose } = await renderFind();
    expect(view.queryByLabelText(findLabels.find)).toBeNull();
    setOpen(true);
    await waitFor(() => expect(document.activeElement).toBe(input()));
    fireEvent.keyDown(input(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(view.queryByLabelText(findLabels.find)).toBeNull();

    setOpen(true);
    fireEvent.click(view.getByRole('button', { name: findLabels.close }));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(view.queryByLabelText(findLabels.find)).toBeNull();
  });

  test('searches both directions on the active tab with the current match-case setting', async () => {
    const { view, input, setOpen, session, callsFor } = await renderFind();
    setOpen(true);
    const field = input();
    const text = 'Example';
    const name = findLabels.matchCase;
    const toggle =
      view.queryByRole('checkbox', { name }) ??
      view.queryByRole('switch', { name }) ??
      view.getByRole('button', { name, pressed: false });
    const next = view.getByRole('button', { name: findLabels.next });
    const previous = view.getByRole('button', { name: findLabels.previous });

    fireEvent.input(field, { target: { value: text } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() =>
      expect(callsFor('tab_find')).toEqual([
        { tabId: second.tabId, text, opts: { matchCase: false } },
      ]),
    );

    fireEvent.click(toggle);
    await session.switchTab(first.tabId);
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    fireEvent.click(next);
    fireEvent.click(previous);
    await waitFor(() =>
      expect(callsFor('tab_find').slice(1)).toEqual([
        { tabId: first.tabId, text, opts: { matchCase: true, backwards: true } },
        { tabId: first.tabId, text, opts: { matchCase: true } },
        { tabId: first.tabId, text, opts: { matchCase: true, backwards: true } },
      ]),
    );
  });

  test('shows the supplied unavailable label when the runtime rejects find', async () => {
    const { view, input, setOpen, session } = await renderFind(true);
    setOpen(true);
    const field = input();
    expect(view.queryByText(findLabels.unavailable)).toBeNull();
    fireEvent.input(field, { target: { value: 'Example' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => {
      expect(session.errorCode()).toBe('find_unsupported');
      expect(view.getByText(findLabels.unavailable)).toBeTruthy();
    });
  });
});
