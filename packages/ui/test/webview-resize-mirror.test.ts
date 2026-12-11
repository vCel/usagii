import './setup-dom';
import { expect, mock, test } from 'bun:test';
import { cleanup, render, waitFor } from '@solidjs/testing-library';
import { createComponent, createSignal, flush } from 'solid-js';
import {
  registerOverlayBounds,
  resetOverlayBoundsRegistry,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import {
  createClonedBackdropBitmap,
  WebView2Surface,
  WebViewPopoverBackdrop,
} from '../src/primitives/webview-surface';

test.each([
  true,
  false,
  null,
  'decode-failure',
  'modal',
  'retry',
  'retired',
  'unknown_target',
] as const)(
  'keeps native visible without a resize frame and retains a painted mirror until restore (%s)',
  async (restoreSucceeded) => {
    const win = window as unknown as Record<string, unknown>;
    const previousTauri = win.__TAURI_INTERNALS__;
    const previousEvents = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const previousObserver = globalThis.ResizeObserver;
    const previousBitmap = globalThis.ImageBitmap;
    const previousCreateBitmap = globalThis.createImageBitmap;
    const previousGetContext = window.HTMLCanvasElement.prototype.getContext;
    window.HTMLCanvasElement.prototype.getContext = (() => ({
      drawImage: () => undefined,
      fillRect: () => undefined,
    })) as unknown as typeof previousGetContext;
    const phases: string[] = [];
    const handoff: string[] = [];
    const stopScreencast = mock(() => undefined);
    let width = 400;
    let resize = (): void => {
      throw new Error('Expected an observed preview surface');
    };
    const restore = Promise.withResolvers<boolean>();

    class FrameBitmap {
      readonly width = 120;
      readonly height = 80;
      readonly close = mock(() => {});
    }
    const frame = new FrameBitmap();
    const delivered: Array<{ bitmap: ImageBitmap; geometry: number[]; closed: boolean }> = [];
    const backdrop = (bitmap: ImageBitmap, rect: DOMRectReadOnly): void => {
      delivered.push({
        bitmap,
        geometry: [rect.left, rect.top, rect.width, rect.height],
        closed: frame.close.mock.calls.length > 0,
      });
    };
    globalThis.ImageBitmap = FrameBitmap as unknown as typeof ImageBitmap;
    globalThis.createImageBitmap = async () => {
      if (restoreSucceeded === 'decode-failure') throw new Error('Could not decode frame');
      return frame as unknown as ImageBitmap;
    };
    globalThis.ResizeObserver = class {
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this as unknown as ResizeObserver);
      }
      observe(): void {}
      disconnect(): void {}
    } as unknown as typeof ResizeObserver;
    win.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (command: string, args: { visible?: boolean }) => {
        if (command === 'plugin:event|listen') return 1;
        if (command === 'webview2_bridge_stop_screencast') stopScreencast();
        if (command === 'webview2_bridge_capture_frame') {
          return restoreSucceeded === null || restoreSucceeded === 'modal'
            ? null
            : [137, 80, 78, 71];
        }
        if (command === 'webview2_bridge_set_visible') {
          if (args.visible) {
            handoff.push('show');
            if (
              handoff.filter((step) => step === 'show').length > 1 &&
              restoreSucceeded === 'retry'
            )
              return true;
            return restore.promise;
          }
          handoff.push('hide');
          return true;
        }
        return null;
      },
    };
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };

    try {
      const { container } = render(() =>
        createComponent(WebView2Surface, {
          surfaceId: 'resize-mirror',
          targetLabel: 'preview-1',
          active: true,
          mirrorOnResize: true,
          resizeSettleMs: 150,
          viewportInset: { left: 10, top: 20, width: 120, height: 80 },
          refSlot: (host) => {
            host.getBoundingClientRect = () => new window.DOMRect(20, 30, width, 300);
          },
          onSurfaceModeChange: (mode) => phases.push(mode),
          onRectChange: (rect) => handoff.push(`bounds:${rect.width}`),
          onBackdropBitmap: backdrop,
        }),
      );
      const surface = container.querySelector('[data-webview2-surface="resize-mirror"]');
      const mode = () => surface?.getAttribute('data-webview2-mode');
      expect(mode()).toBe('native');
      resize();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      expect(phases).toEqual([]);
      expect(handoff).toEqual(['bounds:400']);

      width = 460;
      resize();
      flush();
      expect(mode()).toBe('priming');
      if (restoreSucceeded === 'modal') {
        const overlay = document.createElement('div');
        overlay.getBoundingClientRect = () => new window.DOMRect(20, 30, 520, 300);
        const unregister = registerOverlayBounds({ kind: 'modal', element: overlay });
        flush();
        await waitFor(() => expect(handoff).toContain('hide'));
        unregister();
        return;
      }
      if (restoreSucceeded === null || restoreSucceeded === 'decode-failure') {
        await waitFor(() => expect(stopScreencast).toHaveBeenCalledTimes(1));
        expect(mode()).toBe('native');
        expect(handoff).not.toContain('hide');
        return;
      }
      await waitFor(() => expect(handoff).toContain('hide'));
      expect(mode()).toBe('mirrored');
      expect(delivered).toEqual([{ bitmap: frame, geometry: [30, 50, 120, 80], closed: false }]);
      // The lent backdrop frame stays open for asynchronous consumers until replaced or unmount.
      expect(frame.close).not.toHaveBeenCalled();

      width = 520;
      resize();
      flush();
      expect(mode()).toBe('mirrored');
      await waitFor(() => expect(handoff).toContain('show'));
      expect(mode()).toBe('restoring');
      expect(handoff).toEqual(['bounds:400', 'hide', 'bounds:520', 'show']);
      if (restoreSucceeded === false || restoreSucceeded === 'retry')
        restore.reject('restore_bounds_failed');
      else if (restoreSucceeded === 'unknown_target') restore.reject('unknown_target');
      else restore.resolve(restoreSucceeded !== 'retired');
      expect(phases.slice(0, 3)).toEqual(['priming', 'mirrored', 'restoring']);
      if (restoreSucceeded) {
        await waitFor(() => expect(mode()).toBe('native'));
        expect(stopScreencast).toHaveBeenCalledTimes(1);
        expect(phases.filter((phase) => phase === 'native')).toHaveLength(1);
      } else {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        expect(mode()).toBe('restoring');
        expect(surface?.getAttribute('data-webview2-swapped')).toBe('true');
        expect(stopScreencast).not.toHaveBeenCalled();
      }
      cleanup();
      expect(frame.close).toHaveBeenCalledTimes(1);
    } finally {
      restore.resolve(true);
      cleanup();
      resetOverlayBoundsRegistry();
      globalThis.ResizeObserver = previousObserver;
      window.HTMLCanvasElement.prototype.getContext = previousGetContext;
      if (previousBitmap === undefined) Reflect.deleteProperty(globalThis, 'ImageBitmap');
      else globalThis.ImageBitmap = previousBitmap;
      if (previousCreateBitmap === undefined)
        Reflect.deleteProperty(globalThis, 'createImageBitmap');
      else globalThis.createImageBitmap = previousCreateBitmap;
      if (previousTauri === undefined) delete win.__TAURI_INTERNALS__;
      else win.__TAURI_INTERNALS__ = previousTauri;
      if (previousEvents === undefined) delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      else win.__TAURI_EVENT_PLUGIN_INTERNALS__ = previousEvents;
    }
  },
);

test('clones a borrowed backdrop frame and tolerates decoding failure without closing the source', async () => {
  const previous = globalThis.createImageBitmap;
  const makeBitmap = () => ({ width: 80, height: 60, close: mock(() => {}) });
  const source = makeBitmap();
  const clone = makeBitmap();
  const createBitmap = mock(async () => clone as unknown as ImageBitmap);
  globalThis.createImageBitmap = createBitmap;
  try {
    expect(await createClonedBackdropBitmap(source as unknown as ImageBitmap)).toBe(
      clone as unknown as ImageBitmap,
    );
    expect(createBitmap).toHaveBeenCalledWith(source);
    createBitmap.mockRejectedValueOnce(new Error('Invalid bitmap'));
    expect(await createClonedBackdropBitmap(source as unknown as ImageBitmap)).toBeNull();
    expect(source.close).not.toHaveBeenCalled();
  } finally {
    if (previous === undefined) Reflect.deleteProperty(globalThis, 'createImageBitmap');
    else globalThis.createImageBitmap = previous;
  }
});

test('draws valid backdrop updates at bitmap dimensions and ignores empty frames', () => {
  const [bitmap, setBitmap] = createSignal<ImageBitmap | null>(null);
  const drawImage = mock((_frame: ImageBitmap, _x: number, _y: number) => {});
  const getContext = mock(() => ({ drawImage }));
  const frame = (width: number, height: number) => ({ width, height }) as ImageBitmap;
  try {
    const { container } = render(() =>
      createComponent(WebViewPopoverBackdrop, {
        paneRect: null,
        popoverUnscaledRect: null,
        get bitmap() {
          return bitmap();
        },
        onCanvasReady: (canvas) => {
          if (canvas) Object.defineProperty(canvas, 'getContext', { value: getContext });
        },
      }),
    );
    const canvas = container.querySelector('canvas');
    expect(canvas).not.toBeNull();
    const first = frame(80, 60);
    setBitmap(first);
    flush();
    expect([canvas?.width, canvas?.height]).toEqual([80, 60]);

    setBitmap(frame(80, 0));
    flush();
    expect([canvas?.width, canvas?.height]).toEqual([80, 60]);
    expect(drawImage.mock.calls).toEqual([[first, 0, 0]]);

    const next = frame(120, 90);
    setBitmap(next);
    flush();
    expect([canvas?.width, canvas?.height]).toEqual([120, 90]);
    expect(drawImage.mock.calls).toEqual([
      [first, 0, 0],
      [next, 0, 0],
    ]);
    expect(getContext).toHaveBeenCalledTimes(1);
  } finally {
    cleanup();
  }
});

test('clears the backdrop when the bitmap is withdrawn and survives a closed bitmap', () => {
  const [bitmap, setBitmap] = createSignal<ImageBitmap | null>(null);
  const drawImage = mock((_frame: ImageBitmap, _x: number, _y: number) => {});
  const clearRect = mock((_x: number, _y: number, _w: number, _h: number) => {});
  const getContext = mock(() => ({ drawImage, clearRect }));
  const frame = (width: number, height: number) => ({ width, height }) as ImageBitmap;
  try {
    const { container } = render(() =>
      createComponent(WebViewPopoverBackdrop, {
        paneRect: null,
        popoverUnscaledRect: null,
        get bitmap() {
          return bitmap();
        },
        onCanvasReady: (canvas) => {
          if (canvas) Object.defineProperty(canvas, 'getContext', { value: getContext });
        },
      }),
    );
    expect(container.querySelector('canvas')).not.toBeNull();
    setBitmap(frame(80, 60));
    flush();
    expect(drawImage).toHaveBeenCalledTimes(1);

    clearRect.mockClear();
    setBitmap(null);
    flush();
    expect(clearRect.mock.calls).toEqual([[0, 0, 80, 60]]);

    drawImage.mockImplementationOnce(() => {
      throw new DOMException('The image source is detached', 'InvalidStateError');
    });
    expect(() => {
      setBitmap(frame(80, 60));
      flush();
    }).not.toThrow();
    expect(drawImage).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
  }
});
