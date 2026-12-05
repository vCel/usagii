import { expect, test } from 'bun:test';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { PreviewIpcError } from '../src/lib/preview-ipc';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

test.each(['find_unsupported', 'unsupported'])('keeps the preview IPC code %s', (code) => {
  expect(new PreviewIpcError(code).code).toBe(code);
});

test('maps an unknown preview IPC code to operation_failed', () => {
  expect(new PreviewIpcError('unknown_preview_code').code).toBe('operation_failed');
});

test('surfaces find_unsupported in the tab session when the IPC port rejects find', async () => {
  const tab: PreviewTabSnapshot = {
    tabId: 'preview-1',
    label: 'preview-1',
    url: 'https://example.test',
    title: 'Example',
    faviconUrl: null,
    generation: 0,
    loading: false,
    canGoBack: false,
    canGoForward: false,
  };
  const { port } = createRecordingPreviewTabIpc(({ cmd }) => {
    if (cmd === 'tab_list') return { tabs: [tab], activeTabId: tab.tabId };
    if (cmd === 'tab_find') throw { code: 'find_unsupported' };
    return undefined;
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
  try {
    await session.loadTabs();
    expect(await session.find('Example', { matchCase: false })).toBe(false);
    expect(session.errorCode()).toBe('find_unsupported');
  } finally {
    session.dispose();
  }
});
