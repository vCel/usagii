import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { flush } from 'solid-js';
import { GlassPopover } from '../src/primitives/overlay/GlassPopover';
import {
  getSurfaceIntersection,
  type OverlayCutoutRect,
  registerOverlayBounds,
  registerSurfaceBounds,
  resetOverlayBoundsRegistry,
  sampleOverlayBloomFrame,
  setSurfacePending,
} from '../src/primitives/overlay/OverlayBoundsRegistry';
import {
  insetTransformOrigin,
  liveBloomCutout,
  MAX_LIVE_CUTOUT_SCALE,
  WebView2Surface,
} from '../src/primitives/webview-surface/WebView2Surface';

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  };
}

describe('OverlayBoundsRegistry, PopoverPortal & WebView2Surface', () => {
  afterEach(() => {
    cleanup();
    resetOverlayBoundsRegistry();
  });

  test('detects popover vs modal intersections and toggles data-webview-intersecting', () => {
    const surfaceRect = makeRect(500, 100, 600, 700);
    const unregisterSurface = registerSurfaceBounds('preview-slot', () => surfaceRect);

    const farPopover = document.createElement('div');
    farPopover.getBoundingClientRect = () => makeRect(40, 40, 200, 200);
    document.body.appendChild(farPopover);

    const nearPopover = document.createElement('div');
    nearPopover.getBoundingClientRect = () => makeRect(540, 120, 220, 180);
    document.body.appendChild(nearPopover);

    const unregFar = registerOverlayBounds({
      id: 'far-pop',
      kind: 'popover',
      element: farPopover,
    });
    expect(farPopover.getAttribute('data-webview-intersecting')).toBeNull();
    expect(getSurfaceIntersection(surfaceRect)).toEqual({
      active: false,
      mode: null,
      intersectingIds: new Set(),
      cutouts: [],
    });

    const unregNear = registerOverlayBounds({
      id: 'near-pop',
      kind: 'popover',
      element: nearPopover,
    });
    expect(nearPopover.getAttribute('data-webview-intersecting')).toBe('true');
    const popState = getSurfaceIntersection(surfaceRect);
    expect(popState.active).toBe(true);
    expect(popState.mode).toBe('popover');
    expect(popState.intersectingIds.has('near-pop')).toBe(true);
    expect(popState.cutouts).toHaveLength(1);
    expect(popState.cutouts[0]).toMatchObject({
      left: 540,
      top: 120,
      right: 760,
      bottom: 300,
    });

    // Modal takes precedence over active popovers.
    const unregModal = registerOverlayBounds({
      id: 'modal-1',
      kind: 'modal',
      element: null,
    });
    const modalState = getSurfaceIntersection(surfaceRect);
    expect(modalState.active).toBe(true);
    expect(modalState.mode).toBe('modal');

    unregModal();
    unregNear();
    expect(nearPopover.getAttribute('data-webview-intersecting')).toBeNull();
    unregFar();
    unregisterSurface();
    farPopover.remove();
    nearPopover.remove();
  });

  test('WebView2Surface stays idle with hidden canvas when no overlay intersects or in non-Tauri runtime', () => {
    let swapCalls = 0;
    const { container } = render(() => (
      <WebView2Surface
        surfaceId="test-surface"
        targetLabel="preview-0"
        active
        onSwapActiveChange={() => {
          swapCalls += 1;
        }}
      >
        <div data-testid="child">Child content</div>
      </WebView2Surface>
    ));

    const surface = container.querySelector('[data-webview2-surface="test-surface"]');
    const canvas = container.querySelector('[data-webview2-surface-canvas="true"]');
    expect(surface?.getAttribute('data-webview2-swapped')).toBe('false');
    expect(canvas?.getAttribute('data-has-frame')).toBe('false');
    expect(swapCalls).toBe(0);
  });

  test('GlassPopover portals into fixed root layer, defaults to shadowless, and supports opt-in shadow', () => {
    const { container, getAllByRole } = render(() => (
      <>
        <GlassPopover open onClose={() => undefined} ariaLabel="Default shadowless">
          <div>Item A</div>
        </GlassPopover>
        <GlassPopover open shadow onClose={() => undefined} ariaLabel="Opt-in shadow">
          <div>Item B</div>
        </GlassPopover>
      </>
    ));

    const dialogs = getAllByRole('dialog');
    expect(dialogs[0]?.getAttribute('data-shadow')).toBeNull();
    expect(dialogs[1]?.getAttribute('data-shadow')).toBe('true');
    expect(dialogs[0]?.className).toContain('pointer-events-auto');
    expect(dialogs[0]?.className).toContain('ura-popover-portal-surface');
    const layer = dialogs[0]?.closest('[data-popover-portal-layer="true"]');
    expect(layer?.parentElement === container).toBe(true);

    const appRoot = document.createElement('div');
    appRoot.id = 'root';
    document.body.appendChild(appRoot);
    try {
      const rootRender = render(
        () => (
          <GlassPopover open onClose={() => undefined} ariaLabel="App root portal">
            <div>Item Root</div>
          </GlassPopover>
        ),
        { container: appRoot },
      );
      const bodyLayer = Array.from(
        document.body.querySelectorAll('[data-popover-portal-layer="true"]'),
      ).find((el) => el.parentElement === document.body);
      expect(bodyLayer).toBeTruthy();
      expect(bodyLayer?.textContent).toContain('Item Root');
      rootRender.unmount();
    } finally {
      appRoot.remove();
    }
  });

  test('WebView2Surface applies exact per-popover cutouts on popover open and full-pane hide on modal open while isolating stale sessions', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    let captureCallIndex = 0;
    const pendingCaptures: Array<(res: unknown) => void> = [];

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        if (cmd === 'webview2_bridge_capture_frame') {
          captureCallIndex += 1;
          if (captureCallIndex === 1) {
            return new Promise((resolve) => {
              pendingCaptures.push(resolve);
            });
          }
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        if (cmd === 'webview2_bridge_set_visible' || cmd === 'webview2_bridge_set_cutouts') {
          return Promise.resolve(true);
        }
        if (cmd === 'webview2_bridge_start_screencast') {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      const pop = document.createElement('div');
      pop.style.borderRadius = '14px';
      pop.getBoundingClientRect = () => makeRect(120, 120, 180, 120);
      document.body.appendChild(pop);

      let slotEl: HTMLDivElement | undefined;
      render(() => (
        <WebView2Surface
          surfaceId="race-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      expect(slotEl).toBeDefined();
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      // Session 1 starts CapturePreview and stays pending.
      const unreg1 = registerOverlayBounds({
        id: 'pop-1',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 15));
      expect(calls.filter((c) => c.cmd === 'webview2_bridge_capture_frame')).toHaveLength(1);
      expect(pop.getAttribute('data-webview-pending')).toBe('true');

      // Cancel session 1 before capture resolves, then open session 2 immediately.
      unreg1();
      flush();
      const unreg2 = registerOverlayBounds({
        id: 'pop-2',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 45));

      // Resolve stale session 1 capture late; it must never hijack session 2.
      pendingCaptures[0]?.(new Uint8Array([1, 2, 3, 4]).buffer);
      await new Promise((r) => setTimeout(r, 30));

      expect(calls.filter((c) => c.cmd === 'webview2_bridge_capture_frame')).toHaveLength(2);

      // Popover mode uses exact per-dropdown cutouts (never hides/parks the full WebView2 pane).
      expect(calls.filter((c) => c.cmd === 'webview2_bridge_set_visible')).toHaveLength(0);
      const cutoutCalls = calls.filter(
        (c) =>
          c.cmd === 'webview2_bridge_set_cutouts' &&
          Array.isArray(c.args.cutouts) &&
          (c.args.cutouts as unknown[]).length > 0,
      );
      expect(cutoutCalls).toHaveLength(1);
      expect(cutoutCalls[0]?.args.cutouts).toEqual([
        { x: 20, y: 20, width: 180, height: 120, radius: 14 },
      ]);
      const activeGen = cutoutCalls[0]?.args.generation as number;
      expect(activeGen).toBeGreaterThan(1);
      expect(pop.getAttribute('data-webview-pending')).toBeNull();

      const screencastCalls = calls.filter((c) => c.cmd === 'webview2_bridge_start_screencast');
      const screencastRequest = (c: (typeof calls)[number]) =>
        c.args.request as Record<string, unknown>;
      const activeScreencasts = screencastCalls.filter(
        (c) => screencastRequest(c).generation === activeGen,
      );
      expect(activeScreencasts.length).toBeGreaterThanOrEqual(1);
      expect(activeScreencasts[0] && screencastRequest(activeScreencasts[0]).mode).toBe('popover');
      const canceledStops = calls.filter(
        (c) =>
          c.cmd === 'webview2_bridge_stop_screencast' && (c.args.generation as number) < activeGen,
      );
      expect(canceledStops.length).toBeGreaterThanOrEqual(1);

      // Close session 2 -> atomic swap-out clears cutouts BEFORE stop_screencast.
      unreg2();
      await new Promise((r) => setTimeout(r, 45));
      const clearIdx = calls.findIndex(
        (c) =>
          c.cmd === 'webview2_bridge_set_cutouts' &&
          Array.isArray(c.args.cutouts) &&
          (c.args.cutouts as unknown[]).length === 0 &&
          c.args.generation === activeGen,
      );
      const stopIdx = calls.findIndex(
        (c) => c.cmd === 'webview2_bridge_stop_screencast' && c.args.generation === activeGen,
      );
      expect(clearIdx).toBeGreaterThan(-1);
      expect(stopIdx).toBeGreaterThan(clearIdx);

      // Modal mode still uses full-surface offscreen parking (`set_visible(false)` -> `set_visible(true)`).
      const unregModal = registerOverlayBounds({
        id: 'modal-1',
        kind: 'modal',
        element: null,
      });
      await new Promise((r) => setTimeout(r, 45));
      const hideCalls = calls.filter(
        (c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === false,
      );
      expect(hideCalls).toHaveLength(1);
      unregModal();
      await new Promise((r) => setTimeout(r, 45));
      const showCalls = calls.filter(
        (c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === true,
      );
      expect(showCalls).toHaveLength(1);

      pop.remove();
    } finally {
      cleanup();
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('setSurfacePending toggles data-webview-pending only on intersecting popovers', () => {
    const surfaceRect = makeRect(300, 100, 500, 600);
    const unregSurface = registerSurfaceBounds('pending-surface', () => surfaceRect);

    const overlapping = document.createElement('div');
    overlapping.getBoundingClientRect = () => makeRect(320, 120, 180, 140);
    document.body.appendChild(overlapping);

    const nonOverlapping = document.createElement('div');
    nonOverlapping.getBoundingClientRect = () => makeRect(10, 10, 120, 80);
    document.body.appendChild(nonOverlapping);

    const unregPop1 = registerOverlayBounds({
      id: 'ov-1',
      kind: 'popover',
      element: overlapping,
    });
    const unregPop2 = registerOverlayBounds({
      id: 'ov-2',
      kind: 'popover',
      element: nonOverlapping,
    });

    setSurfacePending('pending-surface', true);
    expect(overlapping.getAttribute('data-webview-pending')).toBe('true');
    expect(nonOverlapping.getAttribute('data-webview-pending')).toBeNull();

    setSurfacePending('pending-surface', false);
    expect(overlapping.getAttribute('data-webview-pending')).toBeNull();

    unregPop1();
    unregPop2();
    unregSurface();
    overlapping.remove();
    nonOverlapping.remove();
  });

  test('WebView2Surface ignores margin-less offsets and locks canvas & screencast to full outer pane', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        if (cmd === 'webview2_bridge_capture_frame') {
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        if (cmd === 'webview2_bridge_set_visible' || cmd === 'webview2_bridge_set_cutouts') {
          return Promise.resolve(true);
        }
        if (cmd === 'webview2_bridge_start_screencast') {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      let slotEl: HTMLDivElement | undefined;
      render(() => (
        <WebView2Surface
          surfaceId="fullpane-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(500, 100, 744, 755);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.getBoundingClientRect = () => makeRect(520, 120, 140, 120);
      document.body.appendChild(pop);
      const unregPop = registerOverlayBounds({
        id: 'left-edge-pop',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 45));

      const screencast = calls.find((c) => c.cmd === 'webview2_bridge_start_screencast');
      expect(screencast).toBeDefined();
      const screencastRequest = screencast?.args.request as Record<string, unknown> | undefined;
      expect(screencastRequest?.logicalWidth).toBe(744);
      expect(screencastRequest?.logicalHeight).toBe(755);

      // Wheel and primary pointerdown on the swapped surface forward directly into Chromium via CDP.
      if (slotEl) {
        const wheelEv = new window.WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaX: 0,
          deltaY: 120,
        });
        Object.defineProperties(wheelEv, {
          clientX: { value: 720 },
          clientY: { value: 340 },
        });
        slotEl.dispatchEvent(wheelEv);

        const pointerEv = new window.PointerEvent('pointerdown', {
          bubbles: true,
          button: 0,
        });
        Object.defineProperties(pointerEv, {
          clientX: { value: 730 },
          clientY: { value: 360 },
        });
        slotEl.dispatchEvent(pointerEv);
      }
      await new Promise((r) => setTimeout(r, 15));
      const wheelCall = calls.find((c) => c.cmd === 'webview2_bridge_dispatch_wheel');
      expect(wheelCall?.args).toEqual({
        targetLabel: 'preview-0',
        x: 220,
        y: 240,
        deltaX: 0,
        deltaY: 120,
      });
      const clickCall = calls.find((c) => c.cmd === 'webview2_bridge_dispatch_click');
      expect(clickCall?.args).toEqual({
        targetLabel: 'preview-0',
        x: 230,
        y: 260,
      });

      unregPop();
      pop.remove();
    } finally {
      cleanup();
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('WebView2Surface still hides native HWND via 50ms fallback even when CapturePreview hangs or fails', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown> = {}) => {
        calls.push({ cmd, args });
        if (cmd === 'webview2_bridge_capture_frame') {
          return new Promise(() => undefined);
        }
        if (cmd === 'webview2_bridge_set_visible' || cmd === 'webview2_bridge_set_cutouts') {
          return Promise.resolve(true);
        }
        if (cmd === 'webview2_bridge_start_screencast') {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      let slotEl: HTMLDivElement | undefined;
      render(() => (
        <WebView2Surface
          surfaceId="timeout-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(400, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.getBoundingClientRect = () => makeRect(420, 120, 180, 140);
      document.body.appendChild(pop);
      const unregPop = registerOverlayBounds({
        id: 'timeout-pop',
        kind: 'popover',
        element: pop,
      });

      await new Promise((r) => setTimeout(r, 90));
      const cutoutCalls = calls.filter(
        (c) =>
          c.cmd === 'webview2_bridge_set_cutouts' &&
          Array.isArray(c.args.cutouts) &&
          (c.args.cutouts as unknown[]).length > 0,
      );
      expect(cutoutCalls).toHaveLength(1);
      expect(calls.some((c) => c.cmd === 'webview2_bridge_start_screencast')).toBe(true);
      expect(pop.getAttribute('data-webview-pending')).toBeNull();

      unregPop();
      await new Promise((r) => setTimeout(r, 35));
      pop.remove();
      cleanup();
    } finally {
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('applies 1px-inward-inset rounded cutout at integer DPI and expands to 100% canvas at fractional DPI', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const prevDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string) => {
        if (cmd === 'webview2_bridge_capture_frame') {
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        if (
          cmd === 'webview2_bridge_set_visible' ||
          cmd === 'webview2_bridge_set_cutouts' ||
          cmd === 'webview2_bridge_start_screencast'
        ) {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });

      let slotEl: HTMLDivElement | undefined;
      const { container } = render(() => (
        <WebView2Surface
          surfaceId="bleed-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.style.borderRadius = '14px';
      pop.setAttribute('data-placement', 'down');
      pop.setAttribute('data-align', 'end');
      pop.getBoundingClientRect = () => makeRect(120, 140, 200, 160);
      document.body.appendChild(pop);

      const unregPop = registerOverlayBounds({
        id: 'inset-pop',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 45));

      const cutoutEl = container.querySelector(
        '[data-webview2-surface-cutout="true"]',
      ) as HTMLElement;
      expect(cutoutEl).toBeTruthy();
      expect(cutoutEl.getAttribute('data-cutout-clipped')).toBe('true');
      expect(cutoutEl.getAttribute('data-fractional-dpi')).toBeNull();
      expect(cutoutEl.style.left).toBe('21px');
      expect(cutoutEl.style.top).toBe('41px');
      expect(cutoutEl.style.width).toBe('198px');
      expect(cutoutEl.style.height).toBe('158px');
      expect(cutoutEl.style.borderRadius).toBe('13px');
      expect(cutoutEl.style.transformOrigin).toBe('top right');

      // Fractional DPI (125% Windows scaling) expands the 0.25x swap canvas container to 100%.
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1.25 });
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 602, 500);
        window.dispatchEvent(new Event('resize'));
      }
      await new Promise((r) => setTimeout(r, 20));
      expect(cutoutEl.getAttribute('data-fractional-dpi')).toBe('true');
      expect(cutoutEl.getAttribute('data-cutout-clipped')).toBeNull();

      unregPop();
      pop.remove();
    } finally {
      cleanup();
      if (prevDpr) {
        Object.defineProperty(window, 'devicePixelRatio', prevDpr);
      } else {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
      }
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('registry reports actual origin and bloomSource only for data-motion-bloom overlays, with resting rect', () => {
    const surfaceRect = makeRect(100, 100, 600, 500);
    registerSurfaceBounds('bloom-registry', () => surfaceRect);

    const bloomPop = document.createElement('div');
    bloomPop.setAttribute('data-motion-bloom', 'true');
    bloomPop.setAttribute('data-placement', 'down');
    bloomPop.setAttribute('data-align', 'end');
    bloomPop.style.transformOrigin = '120px 0px';
    bloomPop.style.transform = 'scale(0.94)';
    bloomPop.getBoundingClientRect = () => makeRect(126, 140, 188, 150);
    Object.defineProperty(bloomPop, 'offsetWidth', { configurable: true, value: 200 });
    Object.defineProperty(bloomPop, 'offsetHeight', { configurable: true, value: 160 });
    bloomPop.style.left = '120px';
    bloomPop.style.top = '140px';
    document.body.appendChild(bloomPop);

    const legacyPop = document.createElement('div');
    legacyPop.setAttribute('data-placement', 'down');
    legacyPop.setAttribute('data-align', 'end');
    legacyPop.style.transformOrigin = '5px 5px';
    legacyPop.getBoundingClientRect = () => makeRect(400, 140, 100, 100);
    document.body.appendChild(legacyPop);

    registerOverlayBounds({ id: 'bloom', kind: 'popover', element: bloomPop });
    registerOverlayBounds({ id: 'legacy', kind: 'popover', element: legacyPop });
    const { cutouts } = getSurfaceIntersection(surfaceRect);
    expect(cutouts).toHaveLength(2);
    expect(cutouts[0]).toMatchObject({
      left: 120,
      top: 140,
      right: 320,
      bottom: 300,
      transformOrigin: '120px 0px',
      bloomSource: bloomPop,
    });
    expect(cutouts[1]).toMatchObject({ transformOrigin: 'top right', bloomSource: null });

    expect(sampleOverlayBloomFrame(bloomPop)).toEqual({
      transform: 'scale(0.94)',
      opacity: '1',
      transformOrigin: '120px 0px',
    });
    bloomPop.style.transform = 'matrix(0.97, 0, 0, 0.97, 0, 0)';
    bloomPop.style.opacity = '0.4';
    expect(sampleOverlayBloomFrame(bloomPop)).toMatchObject({
      transform: 'scale(0.97)',
      opacity: '0.4',
    });
    bloomPop.style.transform = 'none';
    expect(sampleOverlayBloomFrame(bloomPop).transform).toBe('none');

    bloomPop.style.removeProperty('transform-origin');
    expect(sampleOverlayBloomFrame(bloomPop).transformOrigin).not.toBe('');
    expect(insetTransformOrigin('120px 0px')).toBe('119px -1px');
    expect(insetTransformOrigin('top right')).toBe('top right');

    bloomPop.remove();
    legacyPop.remove();
  });

  test('mirrors JS bloom transform/opacity/origin onto the clipped cutout and disables its CSS animation', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const prevDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const cutoutCalls: unknown[] = [];

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown>) => {
        if (cmd === 'webview2_bridge_capture_frame') {
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        if (cmd === 'webview2_bridge_set_cutouts') {
          cutoutCalls.push(args?.cutouts);
          return Promise.resolve(true);
        }
        if (cmd === 'webview2_bridge_set_visible' || cmd === 'webview2_bridge_start_screencast') {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });

      let slotEl: HTMLDivElement | undefined;
      const { container } = render(() => (
        <WebView2Surface
          surfaceId="bloom-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.setAttribute('data-motion-bloom', 'true');
      pop.style.borderRadius = '14px';
      pop.style.transformOrigin = '150px 0px';
      pop.style.transform = 'scale(0.94)';
      pop.style.opacity = '0';
      pop.getBoundingClientRect = () => makeRect(120, 140, 200, 160);
      document.body.appendChild(pop);

      const unregPop = registerOverlayBounds({ id: 'bloom-pop', kind: 'popover', element: pop });
      await new Promise((r) => setTimeout(r, 45));

      const cutoutEl = container.querySelector(
        '[data-webview2-surface-cutout="true"]',
      ) as HTMLElement;
      expect(cutoutEl.getAttribute('data-cutout-clipped')).toBe('true');
      expect(cutoutEl.getAttribute('data-cutout-motion')).toBe('bloom');
      expect(cutoutEl.style.left).toBe('21px');
      expect(cutoutEl.style.top).toBe('41px');
      expect(cutoutEl.style.width).toBe('198px');
      expect(cutoutEl.style.height).toBe('158px');
      expect(cutoutEl.style.borderRadius).toBe('13px');
      expect(cutoutEl.style.animation).toContain('none');
      expect(cutoutEl.style.transition).toContain('none');
      expect(cutoutEl.style.transform).toBe('scale(0.94)');
      expect(cutoutEl.style.opacity).toBe('0');
      expect(cutoutEl.style.transformOrigin).toBe('149px -1px');
      // Native region keeps the resting rect regardless of the bloom's scale.
      expect(cutoutCalls.at(-1)).toEqual([{ x: 20, y: 40, width: 200, height: 160, radius: 14 }]);

      // Bloom advances on its own timeline; the mirror follows it frame by frame without a registry bump.
      // A real bloom is a running WAAPI animation, which is what wakes the idle mirror.
      pop.getAnimations = () => [{ playState: 'running' } as Animation];
      pop.style.transform = 'none';
      pop.style.opacity = '1';
      pop.style.transformOrigin = '40px 160px';
      await new Promise((r) => setTimeout(r, 40));
      expect(cutoutEl.style.transform).toBe('none');
      expect(cutoutEl.style.opacity).toBe('1');
      expect(cutoutEl.style.transformOrigin).toBe('39px 159px');

      // Exit bloom (`data-exiting="true"`) also mirrors opacity and scale frame-by-frame until unmounted.
      pop.getAnimations = () => [];
      pop.setAttribute('data-exiting', 'true');
      pop.style.transform = 'scale(0.84)';
      pop.style.opacity = '0.25';
      await new Promise((r) => setTimeout(r, 40));
      expect(cutoutEl.style.transform).toBe('scale(0.84)');
      expect(cutoutEl.style.opacity).toBe('0.25');

      pop.style.transform = 'scale(0.78)';
      pop.style.opacity = '0';
      await new Promise((r) => setTimeout(r, 40));
      expect(cutoutEl.style.transform).toBe('scale(0.78)');
      expect(cutoutEl.style.opacity).toBe('0');

      unregPop();
      await new Promise((r) => setTimeout(r, 20));
      expect(cutoutEl.getAttribute('data-cutout-motion')).toBeNull();
      expect(cutoutEl.style.transform).toBe('');
      expect(cutoutEl.style.opacity).toBe('');
      pop.remove();
    } finally {
      cleanup();
      if (prevDpr) {
        Object.defineProperty(window, 'devicePixelRatio', prevDpr);
      } else {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
      }
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('mirrors popover enter and exit opacity at fractional DPI without clipping the canvas', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const prevDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string) => {
        if (cmd === 'webview2_bridge_capture_frame') {
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        if (
          cmd === 'webview2_bridge_set_cutouts' ||
          cmd === 'webview2_bridge_set_visible' ||
          cmd === 'webview2_bridge_start_screencast'
        ) {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1.5 });

      let slotEl: HTMLDivElement | undefined;
      const { container } = render(() => (
        <WebView2Surface
          surfaceId="fractional-bloom-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.setAttribute('data-motion-bloom', 'true');
      pop.style.borderRadius = '14px';
      pop.style.transform = 'scale(0.82)';
      pop.style.opacity = '0';
      pop.getBoundingClientRect = () => makeRect(120, 140, 200, 160);
      document.body.appendChild(pop);

      const unregPop = registerOverlayBounds({
        id: 'fractional-bloom-pop',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 45));

      const cutoutEl = container.querySelector(
        '[data-webview2-surface-cutout="true"]',
      ) as HTMLElement;
      expect(cutoutEl.getAttribute('data-cutout-clipped')).toBeNull();
      expect(cutoutEl.getAttribute('data-fractional-dpi')).toBe('true');
      expect(cutoutEl.getAttribute('data-cutout-motion')).toBe('bloom');
      expect(cutoutEl.style.opacity).toBe('0');
      expect(cutoutEl.style.transform).toBe('');

      pop.getAnimations = () => [{ playState: 'running' } as Animation];
      pop.style.opacity = '1';
      await new Promise((r) => setTimeout(r, 40));
      expect(cutoutEl.style.opacity).toBe('1');

      pop.getAnimations = () => [];
      pop.setAttribute('data-exiting', 'true');
      pop.style.opacity = '0';
      await new Promise((r) => setTimeout(r, 40));
      expect(cutoutEl.style.opacity).toBe('0');

      unregPop();
      pop.remove();
    } finally {
      cleanup();
      if (prevDpr) {
        Object.defineProperty(window, 'devicePixelRatio', prevDpr);
      } else {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
      }
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('WebView2Surface batches ResizeObserver ticks into one rAF and deduplicates unchanged integer physical-pixel bounds', async () => {
    const prevRO = globalThis.ResizeObserver;
    let roCallback: ResizeObserverCallback | null = null;
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;

    let rectCalls = 0;
    let boxWidth = 400;
    const { container } = render(() => (
      <WebView2Surface
        surfaceId="raf-dedupe"
        targetLabel={null}
        active={false}
        refSlot={(el) => {
          el.getBoundingClientRect = () =>
            ({
              left: 10,
              top: 20,
              width: boxWidth,
              height: 300,
              right: 10 + boxWidth,
              bottom: 320,
              x: 10,
              y: 20,
              toJSON: () => ({}),
            }) as DOMRect;
        }}
        onRectChange={() => {
          rectCalls += 1;
        }}
      />
    ));

    try {
      // Initial synchronous mount measurement
      expect(rectCalls).toBe(1);

      const triggerResize = (): void => {
        (roCallback as ResizeObserverCallback | null)?.([], {} as ResizeObserver);
      };

      // Multiple ResizeObserver ticks in the same frame with unchanged integer bounds -> 0 extra calls
      triggerResize();
      triggerResize();
      triggerResize();
      await new Promise((r) => setTimeout(r, 30));
      expect(rectCalls).toBe(1);

      // Multiple ResizeObserver ticks in the same frame with changed bounds -> batched into 1 call
      boxWidth = 480;
      triggerResize();
      boxWidth = 520;
      triggerResize();
      await new Promise((r) => setTimeout(r, 30));
      expect(rectCalls).toBe(2);
      expect(container).toBeTruthy();
    } finally {
      cleanup();
      globalThis.ResizeObserver = prevRO;
    }
  });

  test('WebView2Surface closes decoded ImageBitmap after canvas draw', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const prevCreateBitmap = globalThis.createImageBitmap;
    let closeCount = 0;

    globalThis.createImageBitmap = (async () => ({
      width: 100,
      height: 100,
      close: () => {
        closeCount += 1;
      },
    })) as unknown as typeof createImageBitmap;

    win.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string) => {
        if (cmd === 'webview2_bridge_capture_frame') return [137, 80, 78, 71];
        return null;
      },
      transformCallback: () => 0,
    };
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      registerListener: async () => 1,
      unregisterListener: async () => undefined,
    };

    const pop = document.createElement('div');
    pop.getBoundingClientRect = () =>
      ({
        left: 20,
        top: 40,
        width: 180,
        height: 120,
        right: 200,
        bottom: 160,
        x: 20,
        y: 40,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(pop);

    try {
      render(() => (
        <WebView2Surface
          surfaceId="bitmap-close"
          targetLabel="preview-1"
          active
          refSlot={(el) => {
            el.getBoundingClientRect = () =>
              ({
                left: 0,
                top: 0,
                width: 600,
                height: 400,
                right: 600,
                bottom: 400,
                x: 0,
                y: 0,
                toJSON: () => ({}),
              }) as DOMRect;
          }}
        />
      ));
      const unregPop = registerOverlayBounds({ id: 'bitmap-pop', kind: 'popover', element: pop });
      await new Promise((r) => setTimeout(r, 60));
      expect(closeCount).toBeGreaterThanOrEqual(1);
      unregPop();
      pop.remove();
    } finally {
      cleanup();
      globalThis.createImageBitmap = prevCreateBitmap;
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('animates SetWindowRgn cutouts per-frame during active JS bloom without hiding native WebView2', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    const prevDpr = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];

    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener: () => undefined,
    };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: Record<string, unknown>) => {
        calls.push({ cmd, args });
        if (cmd === 'webview2_bridge_capture_frame') {
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        if (
          cmd === 'webview2_bridge_set_cutouts' ||
          cmd === 'webview2_bridge_set_visible' ||
          cmd === 'webview2_bridge_start_screencast'
        ) {
          return Promise.resolve(true);
        }
        return Promise.resolve(undefined);
      },
      transformCallback: () => 1,
    };

    try {
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });

      let slotEl: HTMLDivElement | undefined;
      render(() => (
        <WebView2Surface
          surfaceId="bloom-rgn-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.setAttribute('data-motion-bloom', 'true');
      pop.style.borderRadius = '15px';
      let currentRect = makeRect(120, 140, 200, 160);
      pop.getBoundingClientRect = () => currentRect;
      document.body.appendChild(pop);

      const unregPop = registerOverlayBounds({
        id: 'bloom-rgn-pop',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 20));
      // Once registered with resting rect (200x160), simulate an active bloom scaling from 0.8x -> 1.0x.
      currentRect = makeRect(140, 140, 160, 128);
      pop.getAnimations = () => [{ playState: 'running' } as Animation];
      // A real open bloom starts alongside PopoverPortal's inline positioning writes; that `style`
      // mutation wakes the parked pump (a registry notify would re-read this mock's live rect as resting).
      pop.style.transform = 'scale(0.8)';
      await new Promise((r) => setTimeout(r, 45));

      // Native WebView2 stays visible (never parked off-screen).
      expect(
        calls.some((c) => c.cmd === 'webview2_bridge_set_visible' && c.args.visible === false),
      ).toBe(false);
      const cutoutUpdates = calls
        .filter(
          (c) =>
            c.cmd === 'webview2_bridge_set_cutouts' &&
            Array.isArray(c.args.cutouts) &&
            (c.args.cutouts as unknown[]).length > 0,
        )
        .map((c) => (c.args.cutouts as Array<Record<string, number>>)[0]);
      expect(cutoutUpdates.at(-1)).toEqual({
        x: 40,
        y: 40,
        width: 160,
        height: 128,
        radius: 12,
      });

      // Settle back to resting rect when animation finishes.
      currentRect = makeRect(120, 140, 200, 160);
      pop.getAnimations = () => [];
      await new Promise((r) => setTimeout(r, 45));
      const finalCutouts = calls
        .filter(
          (c) =>
            c.cmd === 'webview2_bridge_set_cutouts' &&
            Array.isArray(c.args.cutouts) &&
            (c.args.cutouts as unknown[]).length > 0,
        )
        .map((c) => (c.args.cutouts as Array<Record<string, number>>)[0]);
      expect(finalCutouts.at(-1)).toEqual({
        x: 20,
        y: 40,
        width: 200,
        height: 160,
        radius: 15,
      });

      unregPop();
      pop.remove();
    } finally {
      cleanup();
      if (prevDpr) {
        Object.defineProperty(window, 'devicePixelRatio', prevDpr);
      } else {
        Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
      }
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });

  test('liveBloomCutout clamps the live/resting radius scale to [0, MAX_LIVE_CUTOUT_SCALE]', () => {
    const pop = document.createElement('div');
    document.body.appendChild(pop);
    let live = makeRect(100, 100, 800, 400);
    pop.getBoundingClientRect = () => live;
    pop.getAnimations = () => [{ playState: 'running' } as Animation];
    const resting: OverlayCutoutRect = {
      left: 100,
      top: 100,
      right: 300,
      bottom: 260,
      radius: 16,
      borderRadius: 16,
      transformOrigin: 'top left',
      animating: true,
      bloomSource: pop,
    };
    try {
      // 4x overshoot clamps to 1.5x; the rect itself still follows the live box.
      const over = liveBloomCutout(resting);
      expect(over.radius).toBe(16 * MAX_LIVE_CUTOUT_SCALE);
      expect(over.right).toBe(900);

      live = makeRect(150, 120, 100, 80);
      expect(liveBloomCutout(resting).radius).toBe(8);

      live = makeRect(150, 120, 0, 0);
      expect(liveBloomCutout(resting).radius).toBe(0);

      // Settled overlays keep the resting rect untouched.
      pop.getAnimations = () => [];
      expect(liveBloomCutout(resting)).toBe(resting);
    } finally {
      pop.remove();
    }
  });

  test('bloom frame pumps park once the bloom settles and wake on data-exiting', async () => {
    const win = window as unknown as Record<string, unknown>;
    const prevTauri = win.__TAURI_INTERNALS__;
    const prevEventInternals = win.__TAURI_EVENT_PLUGIN_INTERNALS__;
    win.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string) => {
        if (cmd === 'webview2_bridge_capture_frame') {
          return Promise.resolve(new Uint8Array([137, 80, 78, 71]).buffer);
        }
        return Promise.resolve(true);
      },
      transformCallback: () => 1,
    };

    try {
      let slotEl: HTMLDivElement | undefined;
      const { container } = render(() => (
        <WebView2Surface
          surfaceId="bloom-park-surface"
          targetLabel="preview-0"
          active
          refSlot={(el) => {
            slotEl = el;
          }}
        />
      ));
      if (slotEl) {
        slotEl.getBoundingClientRect = () => makeRect(100, 100, 600, 500);
        window.dispatchEvent(new Event('resize'));
      }

      const pop = document.createElement('div');
      pop.setAttribute('data-motion-bloom', 'true');
      pop.style.borderRadius = '12px';
      pop.getBoundingClientRect = () => makeRect(120, 140, 200, 160);
      let polls = 0;
      pop.getAnimations = () => {
        polls += 1;
        return [];
      };
      document.body.appendChild(pop);
      const unregPop = registerOverlayBounds({
        id: 'bloom-park-pop',
        kind: 'popover',
        element: pop,
      });
      await new Promise((r) => setTimeout(r, 80));
      const cutoutEl = container.querySelector(
        '[data-webview2-surface-cutout="true"]',
      ) as HTMLElement;
      expect(cutoutEl.getAttribute('data-cutout-motion')).toBe('bloom');

      // Static open popover: no further polling once settled.
      const settledPolls = polls;
      await new Promise((r) => setTimeout(r, 80));
      expect(polls).toBe(settledPolls);

      // Exit bloom wakes the parked mirror via the data-exiting MutationObserver.
      pop.style.opacity = '0.4';
      pop.setAttribute('data-exiting', 'true');
      await new Promise((r) => setTimeout(r, 40));
      expect(cutoutEl.style.opacity).toBe('0.4');

      // Reopen mid-exit, then settle and park again.
      pop.removeAttribute('data-exiting');
      pop.style.opacity = '1';
      await new Promise((r) => setTimeout(r, 80));
      expect(cutoutEl.style.opacity).toBe('1');
      const reparkedPolls = polls;
      await new Promise((r) => setTimeout(r, 80));
      expect(polls).toBe(reparkedPolls);

      unregPop();
      pop.remove();
    } finally {
      cleanup();
      if (prevTauri === undefined) {
        delete win.__TAURI_INTERNALS__;
      } else {
        win.__TAURI_INTERNALS__ = prevTauri;
      }
      if (prevEventInternals === undefined) {
        delete win.__TAURI_EVENT_PLUGIN_INTERNALS__;
      } else {
        win.__TAURI_EVENT_PLUGIN_INTERNALS__ = prevEventInternals;
      }
    }
  });
});
