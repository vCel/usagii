import { expect, mock, test } from 'bun:test';
import type { PreviewTabEvent, PreviewTabSnapshot } from '@usagii/shared';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';

const firstId = 'preview-0';
const secondId = 'preview-1';
const url = 'https://example.test/';

function snapshot(tabId: string, canGoBack = false, canGoForward = false): PreviewTabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: '',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack,
    canGoForward,
  };
}

async function setup() {
  let emit: (event: PreviewTabEvent) => void = () => {};
  const ipc = {
    listTabs: async () => ({
      tabs: [snapshot(firstId), snapshot(secondId, true, true)],
      activeTabId: firstId,
    }),
    openTab: async () => snapshot('preview-2'),
    closeTab: async () => {},
    switchTab: async () => {},
    setZoom: async () => {},
    setTheme: async () => {},
    subscribeTabEvents(listener: (event: PreviewTabEvent) => void) {
      emit = listener;
      return () => {};
    },
    back: mock(async (_tabId: string) => {}),
    forward: mock(async (_tabId: string) => {}),
    reload: mock(async (_tabId: string) => {}),
    stop: mock(async (_tabId: string) => {}),
    hardReload: mock(async (_tabId: string) => {}),
    openDevtools: mock(async (_tabId: string) => {}),
    find: mock(async (_tabId: string, _text: string, _opts: { matchCase: boolean }) => ''),
    clearData: mock(async () => {}),
    openExternal: mock(async (_url: string) => {}),
  };
  const session = createPreviewTabSession({ ipc });
  await session.loadTabs();
  return { session, ipc, emit };
}

test('back and forward honor each target’s live history flags', async () => {
  const { session, ipc, emit } = await setup();
  expect(await session.back()).toBe(false);
  expect(await session.forward()).toBe(false);
  expect(ipc.back).not.toHaveBeenCalled();
  expect(ipc.forward).not.toHaveBeenCalled();
  expect(await session.back(secondId)).toBe(true);
  expect(await session.forward(secondId)).toBe(true);

  emit({
    kind: 'history_changed',
    tabId: firstId,
    navigationGeneration: 1,
    canGoBack: true,
    canGoForward: true,
  });
  expect(await session.back()).toBe(true);
  expect(await session.forward()).toBe(true);
  expect(ipc.back.mock.calls).toEqual([[secondId], [firstId]]);
  expect(ipc.forward.mock.calls).toEqual([[secondId], [firstId]]);
});

test('tab tools default to the active tab, accept an explicit tab, and reject unknown targets', async () => {
  const { session, ipc } = await setup();
  for (const action of ['reload', 'stop', 'hardReload', 'openDevtools'] as const) {
    expect(await session[action]()).toBe(true);
    expect(await session[action](secondId)).toBe(true);
    expect(await session[action]('main')).toBe(false);
    expect(ipc[action].mock.calls).toEqual([[firstId], [secondId]]);
  }
  const opts = { matchCase: true };
  expect(await session.find('needle', opts)).toBe(true);
  expect(await session.find('needle', opts, secondId)).toBe(true);
  expect(await session.find('needle', opts, 'main')).toBe(false);
  expect(ipc.find.mock.calls).toEqual([
    [firstId, 'needle', opts],
    [secondId, 'needle', opts],
  ]);
});

test('clears the shared profile without a tab id and opens only HTTP(S) URLs', async () => {
  const { session, ipc } = await setup();
  expect(await session.clearData()).toBe(true);
  expect(ipc.clearData.mock.calls).toEqual([[]]);
  for (const invalid of ['file:///tmp/page', 'javascript:void(0)', '//example.test', 'https:']) {
    expect(await session.openExternal(invalid)).toBe(false);
  }
  const httpUrl = 'http://example.test/';
  expect(await session.openExternal(url)).toBe(true);
  expect(await session.openExternal(httpUrl)).toBe(true);
  expect(ipc.openExternal.mock.calls).toEqual([[url], [httpUrl]]);
});

test('returns false and surfaces only a code when the port rejects', async () => {
  const { session, ipc } = await setup();
  ipc.hardReload.mockRejectedValueOnce(
    Object.assign(new Error('private diagnostic'), { code: 'stale_navigation' }),
  );
  expect(await session.hardReload()).toBe(false);
  expect(session.errorCode()).toBe('stale_navigation');
  ipc.clearData.mockRejectedValueOnce(new Error('private diagnostic'));
  expect(await session.clearData()).toBe(false);
  expect(session.errorCode()).toBe('operation_failed');
  expect(await session.hardReload()).toBe(true);
  expect(session.errorCode()).toBeNull();
});

async function setupEmpty() {
  const opened = snapshot('preview-9');
  const ipc = {
    listTabs: async () => ({ tabs: [] as PreviewTabSnapshot[], activeTabId: null }),
    openTab: mock(async (_url: string) => opened),
    closeTab: async () => {},
    switchTab: async () => {},
    setZoom: async () => {},
    setTheme: async () => {},
    subscribeTabEvents: () => () => {},
    navigateTab: mock(async (_tabId: string, _url: string) => {}),
    back: mock(async (_tabId: string) => {}),
    forward: mock(async (_tabId: string) => {}),
    reload: mock(async (_tabId: string) => {}),
    stop: mock(async (_tabId: string) => {}),
  };
  const session = createPreviewTabSession({ ipc });
  await session.loadTabs();
  return { session, ipc, opened };
}

test('navigate with no active tab opens the first tab at the validated URL', async () => {
  const { session, ipc, opened } = await setupEmpty();
  expect(session.activeTab()).toBeNull();
  expect(await session.navigate(' https://example.test ')).toBe(true);
  expect(ipc.openTab.mock.calls).toEqual([[url]]);
  expect(ipc.navigateTab).not.toHaveBeenCalled();
  expect(session.activeTabId()).toBe(opened.tabId);
  expect(await session.navigate('http://example.test/next')).toBe(true);
  expect(ipc.navigateTab.mock.calls).toEqual([[opened.tabId, 'http://example.test/next']]);
  expect(ipc.openTab).toHaveBeenCalledTimes(1);
});

test('navigate with no tab rejects invalid URLs and unknown targets without opening a tab', async () => {
  const { session, ipc } = await setupEmpty();
  expect(await session.navigate('file:///example.html')).toBe(false);
  expect(session.errorCode()).not.toBeNull();
  expect(await session.navigate(url, 'missing')).toBe(false);
  expect(ipc.openTab).not.toHaveBeenCalled();
  expect(session.tabs()).toEqual([]);
});

test('back, forward, reload and stop do nothing with no tab', async () => {
  const { session, ipc } = await setupEmpty();
  for (const action of ['back', 'forward', 'reload', 'stop'] as const) {
    expect(await session[action]()).toBe(false);
    expect(ipc[action]).not.toHaveBeenCalled();
  }
  expect(ipc.openTab).not.toHaveBeenCalled();
});

test('the active snapshot reflects per-tab loading events and is null without a selection', async () => {
  const { session, emit } = await setup();
  expect(session.activeTab()).toMatchObject({ tabId: firstId, loading: false });
  expect(await session.reload()).toBe(true);
  expect(session.activeTab()?.loading).toBe(false);
  emit({ kind: 'started', tabId: firstId, navigationGeneration: 1 });
  expect(session.activeTab()?.loading).toBe(true);
  emit({ kind: 'started', tabId: secondId, navigationGeneration: 1 });
  emit({ kind: 'completed', tabId: firstId, navigationGeneration: 1 });
  expect(session.tabs().map((tab) => tab.loading)).toEqual([false, true]);
  await session.switchTab(secondId);
  expect(session.activeTab()).toMatchObject({ tabId: secondId, loading: true });
  expect(await session.stop()).toBe(true);
  expect(session.activeTab()?.loading).toBe(true);
  emit({
    kind: 'failed',
    tabId: secondId,
    navigationGeneration: 1,
    errorCode: 'operation_failed',
  });
  expect(session.activeTab()?.loading).toBe(false);
  session.dispose();
  expect(session.activeTab()).toBeNull();
  expect(await session.reload()).toBe(false);
});
