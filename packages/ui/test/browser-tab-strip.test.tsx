// S11.25 pins BrowserTabStrip({ session: PreviewTabSession, labels: BrowserTabStripLabels })
// for S11.29. PreviewTabSession is the result of createPreviewTabSession. The parent
// resolves all labels so the strip does not import catalog keys:
// BrowserTabStripLabels = { tabList: string; newTab: string; closeTab: (title: string) => string;
// loading: string; untitled: string }.
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { PreviewTabSnapshot } from '@usagii/shared';
import { BrowserTabStrip } from '../src/features/browser/BrowserTabStrip';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

const labels = {
  tabList: 'プレビューのタブ',
  newTab: 'タブを追加',
  closeTab: (title: string) => `「${title}」を閉じる`,
  loading: 'ページを読み込み中',
  untitled: '無題のページ',
};

const faviconUrl = 'https://example.test/favicon.ico';
const longTitle = 'An intentionally long page title that must remain intact even in a narrow tab';

function snapshot(index: number, title = `Page ${index}`): PreviewTabSnapshot {
  const tabId = `preview-${index}`;
  return {
    tabId,
    label: tabId,
    url: `https://example.test/page-${index}`,
    title,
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

async function renderStrip(tabs: readonly PreviewTabSnapshot[], activeTabId = tabs[0]?.tabId) {
  const opened = snapshot(9, '');
  const fake = createRecordingPreviewTabIpc(({ cmd, args }) => {
    if (cmd === 'tab_list') return { tabs, activeTabId: activeTabId ?? null };
    if (cmd === 'tab_open') return { ...opened, url: args?.url ?? opened.url };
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
    ipc: { listTabs, openTab, closeTab, switchTab, setZoom, setTheme, subscribeTabEvents },
  });
  disposeSession = session.dispose;
  await session.loadTabs();
  const view = render(() => <BrowserTabStrip session={session} labels={labels} />);
  const list = within(view.getByRole('tablist', { name: labels.tabList }));
  return { view, list, session, fake, opened };
}

describe('BrowserTabStrip', () => {
  test('tracks tab roots for FLIP as tabs are opened and closed', async () => {
    const { view, session, opened } = await renderStrip([snapshot(0)]);
    const roots = view.getByRole('tablist', { name: labels.tabList }).children;
    expect(Array.from(roots, (root) => root.hasAttribute('data-flip-item'))).toEqual([true]);

    await session.openTab('http://127.0.0.1:4173/');
    expect(Array.from(roots, (root) => root.hasAttribute('data-flip-item'))).toEqual([true, true]);

    await session.closeTab(opened.tabId);
    expect(Array.from(roots, (root) => root.hasAttribute('data-flip-item'))).toEqual([true]);
  });

  test('renders eight tabs with preview ids and only the active tab selected and tabbable', async () => {
    const snapshots = Array.from({ length: 8 }, (_, index) => snapshot(index));
    const { list } = await renderStrip(snapshots, 'preview-3');
    const tabs = list.getAllByRole('tab');

    expect(tabs).toHaveLength(8);
    for (const [index, tab] of tabs.entries()) {
      expect(tab.id).toMatch(/^preview-\d+$/);
      expect(tab.getAttribute('aria-selected')).toBe(index === 3 ? 'true' : 'false');
      expect(tab.tabIndex).toBe(index === 3 ? 0 : -1);
    }
  });

  test('wraps keyboard focus, jumps to the edges, and activates only on Enter or Space', async () => {
    const { list, fake } = await renderStrip([snapshot(0), snapshot(1), snapshot(2)]);
    const first = list.getByRole('tab', { name: 'Page 0' });
    const middle = list.getByRole('tab', { name: 'Page 1' });
    const last = list.getByRole('tab', { name: 'Page 2' });
    first.focus();

    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(middle);
    fireEvent.keyDown(middle, { key: 'End' });
    expect(document.activeElement).toBe(last);
    fireEvent.keyDown(last, { key: 'Home' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'End' });
    expect(document.activeElement).toBe(last);
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(last.getAttribute('aria-selected')).toBe('false');
    expect(first.tabIndex).toBe(0);
    expect(last.tabIndex).toBe(-1);

    fireEvent.keyDown(last, { key: 'Enter' });
    fireEvent.keyUp(last, { key: 'Enter' });
    await waitFor(() => expect(last.getAttribute('aria-selected')).toBe('true'));
    expect(first.getAttribute('aria-selected')).toBe('false');
    expect(last.tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);

    fireEvent.keyDown(last, { key: 'Home' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: ' ' });
    fireEvent.keyUp(first, { key: ' ' });
    await waitFor(() => expect(first.getAttribute('aria-selected')).toBe('true'));
    expect(fake.calls.filter(({ cmd }) => cmd === 'tab_switch')).toEqual([
      { cmd: 'tab_switch', args: { tabId: 'preview-2' } },
      { cmd: 'tab_switch', args: { tabId: 'preview-0' } },
    ]);
  });

  test('keeps the full title in the DOM and title attribute, with optional decorative favicons', async () => {
    const { list } = await renderStrip([
      { ...snapshot(0, longTitle), faviconUrl },
      { ...snapshot(1, ''), url: 'about:blank' },
    ]);
    const titled = list.getByRole('tab', { name: longTitle });
    const untitled = list.getByRole('tab', { name: labels.untitled });
    const title = list.getByTitle(longTitle);
    expect(titled.contains(title)).toBe(true);
    expect(within(titled).getAllByText(longTitle).length).toBeGreaterThanOrEqual(1);
    const icon = titled.querySelector('img');
    expect(icon?.getAttribute('src')).toBe(faviconUrl);
    expect(icon?.getAttribute('alt')).toBe('');
    const close = list.getByRole<HTMLButtonElement>('button', { name: labels.closeTab(longTitle) });
    expect(close.tabIndex).toBe(0);
    expect(close.matches('.ura-tab-close')).toBe(true);
    expect(titled.firstElementChild).toBe(icon?.closest('.ura-tab-icon-slot') ?? null);
    expect(close.parentElement).toBe(titled.parentElement);
    expect(untitled.querySelector('img')).toBeNull();
  });

  test('exposes the localized loading indicator only on the tab that is loading', async () => {
    const { list, fake } = await renderStrip([{ ...snapshot(0), loading: true }, snapshot(1)]);
    const hasLoadingIndicator = (tab: HTMLElement) => {
      const scope = within(tab);
      const busy = tab.matches('[aria-busy="true"]') || tab.querySelector('[aria-busy="true"]');
      const status = scope.queryByRole('status');
      return Boolean(
        scope.queryByRole('status', { name: labels.loading }) ||
          ((status || busy) &&
            (tab.getAttribute('aria-label')?.includes(labels.loading) ||
              scope.queryByLabelText(labels.loading) ||
              scope.queryByText(labels.loading))),
      );
    };
    const first = () => list.getByRole('tab', { name: /Page 0/ });
    const second = () => list.getByRole('tab', { name: /Page 1/ });
    expect(hasLoadingIndicator(first())).toBe(true);
    expect(hasLoadingIndicator(second())).toBe(false);

    fake.emit({ tabId: 'preview-0', navigationGeneration: 1, kind: 'completed' });
    fake.emit({ tabId: 'preview-1', navigationGeneration: 1, kind: 'started' });
    expect(hasLoadingIndicator(first())).toBe(false);
    expect(hasLoadingIndicator(second())).toBe(true);
  });

  test('opens DuckDuckGo from the named new-tab control and switches tabs on click', async () => {
    const { view, list, session, fake, opened } = await renderStrip([snapshot(0)]);

    fireEvent.click(view.getByRole('button', { name: labels.newTab }));
    await waitFor(() => expect(session.activeTabId()).toBe(opened.tabId));
    expect(fake.calls.filter(({ cmd }) => cmd === 'tab_open')).toEqual([
      { cmd: 'tab_open', args: { url: 'https://duckduckgo.com/' } },
    ]);
    expect(list.getByRole('tab', { name: 'duckduckgo.com' }).getAttribute('aria-selected')).toBe(
      'true',
    );

    fireEvent.click(list.getByRole('tab', { name: 'Page 0' }));
    await waitFor(() => expect(session.activeTabId()).toBe('preview-0'));
    expect(fake.calls).toContainEqual({ cmd: 'tab_switch', args: { tabId: 'preview-0' } });
  });

  test('closes inactive tabs by named close control or middle-click without switching to them', async () => {
    const { view, list, session, fake } = await renderStrip([
      snapshot(0),
      snapshot(1, ''),
      snapshot(2),
    ]);
    expect(view.getByRole('button', { name: labels.closeTab('Page 0') })).toBeTruthy();
    expect(view.getByRole('button', { name: labels.closeTab('Page 2') })).toBeTruthy();

    const waitForTabToClose = (name: string) =>
      waitFor(() => {
        // Avoid formatting a live DOM node while the asynchronous close is still pending.
        if (list.queryByRole('tab', { name }) !== null) {
          throw new Error(`Tab ${name} is still present`);
        }
      });

    fireEvent.click(view.getByRole('button', { name: labels.closeTab('example.test') }));
    await waitForTabToClose('example.test');
    expect(list.queryByRole('tab', { name: 'example.test' })).toBeNull();
    fireEvent(
      list.getByRole('button', { name: labels.closeTab('Page 2') }),
      new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }),
    );
    await waitForTabToClose('Page 2');
    expect(list.queryByRole('tab', { name: 'Page 2' })).toBeNull();

    expect(session.activeTabId()).toBe('preview-0');
    expect(fake.calls.filter(({ cmd }) => cmd === 'tab_close' || cmd === 'tab_switch')).toEqual([
      { cmd: 'tab_close', args: { tabId: 'preview-1' } },
      { cmd: 'tab_close', args: { tabId: 'preview-2' } },
    ]);
  });
});
