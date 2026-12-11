import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { render } from '@solidjs/web';
import type { PreviewTabEvent, PreviewTabSnapshot } from '@usagii/shared';
import { flush } from 'solid-js';
import { createPreviewTabSession } from '../src/lib/preview-tab-session';
import {
  computeInnerBackdropStyle,
  createClonedBackdropBitmap,
  WebView2Surface,
  WebViewPopoverBackdrop,
} from '../src/primitives/webview-surface';

let disposers: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposers) {
    dispose();
  }
  disposers = [];
  document.body.innerHTML = '';
});

function makeTab(id: string, url: string): PreviewTabSnapshot {
  return {
    tabId: id,
    label: id,
    url,
    title: id,
    faviconUrl: null,
    loading: false,
    generation: 1,
    canGoBack: false,
    canGoForward: false,
  };
}

describe('dualview browser integration', () => {
  test('computeInnerBackdropStyle aligns paneRect inside popoverUnscaledRect with default blur', () => {
    const style = computeInnerBackdropStyle(
      { x: 400, y: 100, width: 800, height: 600 },
      { x: 520, y: 160, width: 240, height: 180 },
    );
    expect(style).toEqual({
      left: '-120px',
      top: '-60px',
      width: '800px',
      height: '600px',
      filter: 'blur(24px) saturate(160%)',
    });
  });

  test('createClonedBackdropBitmap returns null safely for empty or null inputs', async () => {
    expect(await createClonedBackdropBitmap(null)).toBeNull();
    expect(await createClonedBackdropBitmap(undefined)).toBeNull();
    expect(
      await createClonedBackdropBitmap({ width: 0, height: 10, close() {} } as ImageBitmap),
    ).toBeNull();
  });

  test('WebViewPopoverBackdrop mounts and disposes cleanly under Solid 2.0 dev mode', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const seen: Array<HTMLCanvasElement | null> = [];

    const dispose = render(
      () => (
        <WebViewPopoverBackdrop
          paneRect={{ x: 100, y: 50, width: 600, height: 400 }}
          popoverUnscaledRect={{ x: 140, y: 80, width: 200, height: 150 }}
          onCanvasReady={(canvas) => seen.push(canvas)}
        />
      ),
      container,
    );
    flush();

    const backdrop = container.querySelector('[data-webview-popover-backdrop="true"]');
    const canvas = container.querySelector('canvas');
    expect(backdrop).not.toBeNull();
    expect(canvas).not.toBeNull();
    expect(canvas?.style.left).toBe('-40px');
    expect(canvas?.style.top).toBe('-30px');
    expect(seen.length).toBe(1);
    expect(seen[0]).toBe(canvas);

    dispose();
    flush();
    expect(seen[seen.length - 1]).toBeNull();
  });

  test('WebView2Surface exposes data-webview2-mode and ignores NaN rects', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const rectCalls: DOMRect[] = [];

    const dispose = render(
      () => (
        <WebView2Surface
          surfaceId="surface-nan-test"
          targetLabel="preview-0"
          active
          mirrorOnResize
          onRectChange={(rect) => rectCalls.push(rect)}
        />
      ),
      container,
    );
    disposers.push(dispose);
    flush();

    const host = container.querySelector('[data-webview2-surface="surface-nan-test"]');
    expect(host?.getAttribute('data-webview2-mode')).toBe('native');

    if (host) {
      host.getBoundingClientRect = () =>
        ({
          left: Number.NaN,
          top: 0,
          right: 100,
          bottom: 100,
          width: 100,
          height: 100,
          x: Number.NaN,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect;
      window.dispatchEvent(new Event('resize'));
      flush();
    }
    expect(rectCalls.every((r) => Number.isFinite(r.left))).toBe(true);
  });

  test('preview tab session suspends previous tab on switch and auto-reloads once on process_failed', async () => {
    const tab0 = makeTab('preview-0', 'https://example.com/');
    const tab1 = makeTab('preview-1', 'https://example.org/');
    let eventListener: ((event: PreviewTabEvent) => void) | null = null;
    const emitEvent = (event: PreviewTabEvent): void => {
      eventListener?.(event);
    };
    const suspendCalls: Array<{ tabId: string; suspended: boolean }> = [];
    const reloadCalls: string[] = [];

    const session = createPreviewTabSession({
      ipc: {
        listTabs: async () => ({ tabs: [tab0, tab1], activeTabId: 'preview-0' }),
        openTab: async (url) => makeTab('preview-2', url),
        closeTab: async () => undefined,
        switchTab: async () => undefined,
        setZoom: async () => undefined,
        setTheme: async () => undefined,
        setTabSuspended: async (tabId, suspended) => {
          suspendCalls.push({ tabId, suspended });
        },
        reload: async (tabId) => {
          reloadCalls.push(tabId);
        },
        subscribeTabEvents: (listener) => {
          eventListener = listener;
          return () => {
            eventListener = null;
          };
        },
      },
    });

    await session.loadTabs();
    await session.switchTab('preview-1');

    expect(suspendCalls).toEqual([
      { tabId: 'preview-1', suspended: false },
      { tabId: 'preview-0', suspended: true },
    ]);

    emitEvent({
      tabId: 'preview-1',
      navigationGeneration: 1,
      kind: 'process_failed',
      failureKind: 3,
    });
    emitEvent({
      tabId: 'preview-1',
      navigationGeneration: 1,
      kind: 'process_failed',
      failureKind: 3,
    });
    expect(reloadCalls).toEqual(['preview-1']);

    emitEvent({
      tabId: 'preview-1',
      navigationGeneration: 2,
      kind: 'completed',
    });
    emitEvent({
      tabId: 'preview-1',
      navigationGeneration: 2,
      kind: 'process_failed',
      failureKind: 3,
    });
    expect(reloadCalls).toEqual(['preview-1', 'preview-1']);

    session.dispose();
  });
});
