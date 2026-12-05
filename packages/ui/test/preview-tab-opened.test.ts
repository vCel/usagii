import { describe, expect, test } from 'bun:test';
import type { PreviewTabEvent, PreviewTabSnapshot } from '@usagii/shared';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';

function snapshot(index: number): PreviewTabSnapshot {
  const tabId = `preview-${index}`;
  return {
    tabId,
    label: tabId,
    url: `https://example.test/page-${index}`,
    title: tabId,
    faviconUrl: null,
    loading: false,
    generation: 0,
    canGoBack: false,
    canGoForward: false,
  };
}

function setup(initial: PreviewTabSnapshot[], activeTabId: string | null) {
  let listener: ((event: PreviewTabEvent) => void) | undefined;
  const calls: string[] = [];
  const session = createPreviewTabSession({
    ipc: {
      listTabs: async () => ({ tabs: initial, activeTabId }),
      openTab: async (url) => ({ ...snapshot(9), url }),
      closeTab: async (tabId) => {
        calls.push(`close:${tabId}`);
      },
      switchTab: async (tabId) => {
        calls.push(`switch:${tabId}`);
      },
      setZoom: async () => undefined,
      setTheme: async () => undefined,
      subscribeTabEvents: (next) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    },
  });
  const emit = (event: PreviewTabEvent) => listener?.(event);
  return { session, emit, calls };
}

const opened = (tab: PreviewTabSnapshot, openerTabId?: string): PreviewTabEvent => ({
  tabId: tab.tabId,
  navigationGeneration: 0,
  kind: 'tab_opened',
  tab,
  ...(openerTabId ? { openerTabId } : {}),
});
const closed = (tabId: string): PreviewTabEvent => ({
  tabId,
  navigationGeneration: 0,
  kind: 'tab_closed',
});
const ids = (tabs: readonly { tabId: string }[]) => tabs.map((tab) => tab.tabId);

describe('native tab lifecycle events', () => {
  test('a native tab_opened adds the tab once and keeps the active tab', async () => {
    const { session, emit } = setup([snapshot(1), snapshot(2)], 'preview-1');
    await session.loadTabs();

    emit(opened(snapshot(3), 'preview-1'));
    emit(opened(snapshot(3), 'preview-1'));
    emit(opened(snapshot(2)));

    expect(ids(session.tabs())).toEqual(['preview-1', 'preview-2', 'preview-3']);
    expect(session.tabs()[2]).toEqual({ ...snapshot(3), zoom: 1 });
    expect(session.activeTabId()).toBe('preview-1');

    emit({
      tabId: 'preview-3',
      navigationGeneration: 1,
      kind: 'title_changed',
      title: 'Popup',
    });
    expect(session.tabs()[2]?.title).toBe('Popup');
    session.dispose();
  });

  test('a tab_opened whose snapshot names another tab is ignored', async () => {
    const { session, emit } = setup([snapshot(1)], 'preview-1');
    await session.loadTabs();
    emit({ ...opened(snapshot(4)), tabId: 'preview-5' });
    expect(ids(session.tabs())).toEqual(['preview-1']);
    session.dispose();
  });

  test('a lifecycle event received while tabs load is replayed without duplicates', async () => {
    let listener: ((event: PreviewTabEvent) => void) | undefined;
    const session = createPreviewTabSession({
      ipc: {
        listTabs: async () => {
          listener?.(opened(snapshot(2)));
          listener?.(opened(snapshot(3)));
          return { tabs: [snapshot(1), snapshot(2)], activeTabId: 'preview-2' };
        },
        openTab: async () => snapshot(9),
        closeTab: async () => undefined,
        switchTab: async () => undefined,
        setZoom: async () => undefined,
        setTheme: async () => undefined,
        subscribeTabEvents: (next) => {
          listener = next;
          return () => undefined;
        },
      },
    });
    await session.loadTabs();
    expect(ids(session.tabs())).toEqual(['preview-1', 'preview-2', 'preview-3']);
    expect(session.activeTabId()).toBe('preview-2');
    session.dispose();
  });

  test('a native tab_closed removes the tab and picks a neighbour when it was active', async () => {
    const { session, emit, calls } = setup([snapshot(1), snapshot(2), snapshot(3)], 'preview-2');
    await session.loadTabs();

    emit(closed('preview-1'));
    expect(ids(session.tabs())).toEqual(['preview-2', 'preview-3']);
    expect(session.activeTabId()).toBe('preview-2');

    emit(closed('preview-2'));
    expect(ids(session.tabs())).toEqual(['preview-3']);
    expect(session.activeTabId()).toBe('preview-3');

    emit(closed('preview-7'));
    emit(closed('preview-3'));
    expect(session.tabs()).toEqual([]);
    expect(session.activeTabId()).toBeNull();
    expect(calls).toEqual([]);
    session.dispose();
  });

  test('a tab closed natively can be reopened from the closed-tab history', async () => {
    const { session, emit } = setup([snapshot(1), snapshot(2)], 'preview-1');
    await session.loadTabs();
    emit(closed('preview-2'));
    expect(await session.reopenClosedTab()).toBe(true);
    expect(session.tabs().at(-1)?.url).toBe(snapshot(2).url);
    session.dispose();
  });

  test('lifecycle events after dispose are ignored', async () => {
    const { session, emit } = setup([snapshot(1)], 'preview-1');
    await session.loadTabs();
    session.dispose();
    emit(opened(snapshot(2)));
    expect(session.tabs()).toEqual([]);
  });
});
