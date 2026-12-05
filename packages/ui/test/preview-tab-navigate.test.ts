import { expect, test } from 'bun:test';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

const activeId = 'preview-1';
const otherId = 'preview-2';
const url = 'https://example.test/';

function snapshot(tabId: string): PreviewTabSnapshot {
  return {
    tabId,
    label: tabId,
    url,
    title: '',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
}

async function setup(navigateFailure?: Error) {
  const { port, calls } = createRecordingPreviewTabIpc(({ cmd }) => {
    if (cmd === 'tab_list') {
      return { tabs: [snapshot(activeId), snapshot(otherId)], activeTabId: activeId };
    }
    if (cmd === 'tab_navigate' && navigateFailure) throw navigateFailure;
  });
  const { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents } = port;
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
    ipc: { ...port, listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents },
  });
  await session.loadTabs();
  calls.length = 0;
  return { session, calls };
}

test('navigateTab invokes tab_navigate with the target tab and URL', async () => {
  const { port, calls } = createRecordingPreviewTabIpc();
  await port.navigateTab?.(activeId, url);
  expect(calls).toStrictEqual([{ cmd: 'tab_navigate', args: { tabId: activeId, url } }]);
});

test('navigation normalizes the URL and defaults to the active tab', async () => {
  const { session, calls } = await setup();
  const httpUrl = 'http://example.test/';
  expect(await session.navigate(' https://example.test ')).toBe(true);
  expect(await session.navigate(httpUrl, otherId)).toBe(true);
  expect(calls).toStrictEqual([
    { cmd: 'tab_navigate', args: { tabId: activeId, url } },
    { cmd: 'tab_navigate', args: { tabId: otherId, url: httpUrl } },
  ]);
});

test('navigation rejects non-HTTP(S) and blocked targets without calling IPC', async () => {
  const { session, calls } = await setup();
  for (const target of [
    'ftp://example.test/',
    'javascript:void(0)',
    'file:///example.html',
    'data:text/plain,example',
    'tauri://localhost/',
    'http://localhost:1420/',
  ]) {
    expect(await session.navigate(target)).toBe(false);
  }
  expect(calls).toStrictEqual([]);
});

test('navigation surfaces only the port error code and returns false', async () => {
  const failure = Object.assign(new Error('private diagnostic'), { code: 'stale_navigation' });
  const { session, calls } = await setup(failure);
  expect(await session.navigate(url)).toBe(false);
  expect(session.errorCode()).toBe('stale_navigation');
  expect(calls).toStrictEqual([{ cmd: 'tab_navigate', args: { tabId: activeId, url } }]);
});

test('IPC find passes both find options through unchanged', async () => {
  const { port, calls } = createRecordingPreviewTabIpc();
  await port.find?.(activeId, 'needle', { matchCase: true, backwards: true });
  expect(calls).toStrictEqual([
    {
      cmd: 'tab_find',
      args: { tabId: activeId, text: 'needle', opts: { matchCase: true, backwards: true } },
    },
  ]);
});

test('session find forwards find options unchanged to the target tab', async () => {
  const { session, calls } = await setup();
  expect(await session.find('needle', { matchCase: false, backwards: false }, otherId)).toBe(true);
  expect(calls).toStrictEqual([
    {
      cmd: 'tab_find',
      args: { tabId: otherId, text: 'needle', opts: { matchCase: false, backwards: false } },
    },
  ]);
});
