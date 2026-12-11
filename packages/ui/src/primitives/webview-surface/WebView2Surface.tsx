import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, untrack } from 'solid-js';
import { cn } from '../../lib/cn';
import { LAYOUT_MOTION_END_EVENT, layoutMotionCount } from '../motion/animate';
import {
  getSurfaceIntersection,
  notifyOverlayBoundsChanged,
  type OverlayCutoutRect,
  type OverlayKind,
  registerSurfaceBounds,
  setSurfacePending,
} from '../overlay/OverlayBoundsRegistry';
import { type CanvasFramePresenter, createCanvasFramePresenter } from './canvas-presenter';

interface ScreencastFrameNotice {
  readonly surfaceId: string;
  readonly targetLabel: string;
  readonly generation: number;
  readonly mime: string;
  readonly data: string;
}

interface PhysicalCutoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
}

function computePhysicalCutouts(
  cutouts: readonly OverlayCutoutRect[],
  slotRect: DOMRectReadOnly | null,
  inset: WebView2ViewportInset | null | undefined,
  dpr: number,
): PhysicalCutoutRect[] {
  if (!slotRect || cutouts.length === 0) return [];
  const scale = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const wvLeft = slotRect.left + (inset?.left ?? 0);
  const wvTop = slotRect.top + (inset?.top ?? 0);
  const wvWidth = inset?.width ?? slotRect.width;
  const wvHeight = inset?.height ?? slotRect.height;
  if (wvWidth <= 0 || wvHeight <= 0) return [];
  const wvOriginX = Math.round(wvLeft * scale);
  const wvOriginY = Math.round(wvTop * scale);
  const wvPhysW = Math.max(1, Math.round(wvWidth * scale));
  const wvPhysH = Math.max(1, Math.round(wvHeight * scale));
  const result: PhysicalCutoutRect[] = [];
  for (const rect of cutouts) {
    const x1 = Math.round(rect.left * scale) - wvOriginX;
    const y1 = Math.round(rect.top * scale) - wvOriginY;
    const x2 = Math.round(rect.right * scale) - wvOriginX;
    const y2 = Math.round(rect.bottom * scale) - wvOriginY;
    if (x2 <= 0 || y2 <= 0 || x1 >= wvPhysW || y1 >= wvPhysH || x2 <= x1 || y2 <= y1) {
      continue;
    }
    result.push({
      x: x1,
      y: y1,
      width: x2 - x1,
      height: y2 - y1,
      radius: Math.max(0, Math.round(rect.radius * scale)),
    });
  }
  return result;
}

function isFractionalDpr(): boolean {
  if (typeof window === 'undefined') return false;
  const dpr = window.devicePixelRatio || 1;
  return Number.isFinite(dpr) && dpr % 1 !== 0;
}

interface CutoutWrapperBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly borderRadius: number;
  readonly transformOrigin: string;
  readonly canvasLeft: number;
  readonly canvasTop: number;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly bloomSource: HTMLElement | null;
}

function isOverlayBloomRunning(el: HTMLElement | null): boolean {
  if (!el?.isConnected) return false;
  if (el.getAttribute('data-exiting') === 'true') return true;
  return (
    typeof el.getAnimations === 'function' &&
    el.getAnimations().some((anim) => anim.playState === 'running')
  );
}

/** Upper bound for the live bloom scale applied to a cutout radius (overshoot springs peak well below this). */
export const MAX_LIVE_CUTOUT_SCALE = 1.5;

/**
 * Expands a bloomed overlay's resting rect by a small spring-overshoot margin so the native
 * `SetWindowRgn` cutout covers the entire `0.78 -> 1.03 -> 1.0` open bloom on Frame 0 without
 * async IPC lag cropping the popover mid-animation.
 */
function envelopeBloomCutout(cutout: OverlayCutoutRect): OverlayCutoutRect {
  if (!cutout.bloomSource) return cutout;
  const w = Math.max(0, cutout.right - cutout.left);
  const h = Math.max(0, cutout.bottom - cutout.top);
  const pad = Math.min(16, Math.max(6, Math.ceil(Math.max(w, h) * 0.04)));
  return {
    ...cutout,
    left: cutout.left - pad,
    top: cutout.top - pad,
    right: cutout.right + pad,
    bottom: cutout.bottom + pad,
  };
}

/**
 * Swaps a JS-bloomed cutout's resting rect for the overlay's live rendered rect while its bloom runs,
 * scaling the radius by the live/resting width ratio clamped to `[0, MAX_LIVE_CUTOUT_SCALE]`.
 */
export function liveBloomCutout(cutout: OverlayCutoutRect): OverlayCutoutRect {
  if (!cutout.bloomSource || !isOverlayBloomRunning(cutout.bloomSource)) return cutout;
  const live = cutout.bloomSource.getBoundingClientRect();
  const restingW = Math.max(1, cutout.right - cutout.left);
  const rawScale = live.width / restingW;
  const scale = Number.isFinite(rawScale)
    ? Math.min(MAX_LIVE_CUTOUT_SCALE, Math.max(0, rawScale))
    : 1;
  return {
    ...cutout,
    left: live.left,
    top: live.top,
    right: live.right,
    bottom: live.bottom,
    radius: cutout.radius * scale,
  };
}

/** Consecutive idle frames (no running bloom, rect unchanged) before a bloom frame pump parks itself. */
const BLOOM_PUMP_SETTLE_FRAMES = 2;

/** Handle for {@link startBloomFramePump}. */
interface BloomFramePump {
  /** Restarts the rAF loop if it parked (registry bump, reopen mid-exit). */
  readonly wake: () => void;
  readonly dispose: () => void;
}

/**
 * Runs `onFrame(animating)` once synchronously, then every animation frame while any `sources` bloom runs
 * or its rendered rect still moves, and parks after {@link BLOOM_PUMP_SETTLE_FRAMES} idle frames so a static
 * open popover costs nothing. A `MutationObserver` on `data-exiting` / `style` (exit start, reopen mid-exit,
 * open-time positioning) and explicit `wake()` calls restart it. Frame errors park the pump instead of throwing.
 */
function startBloomFramePump(
  sources: readonly HTMLElement[],
  onFrame: (animating: boolean) => void,
): BloomFramePump {
  let disposed = false;
  let frame: number | undefined;
  let idleFrames = 0;
  let lastRectKey: string | null = null;

  const sample = (): { animating: boolean; moved: boolean } => {
    const animating = sources.some((el) => isOverlayBloomRunning(el));
    const rectKey = sources
      .map((el) => {
        const r = el.getBoundingClientRect();
        return `${r.left},${r.top},${r.width},${r.height}`;
      })
      .join('|');
    const moved = lastRectKey !== null && rectKey !== lastRectKey;
    lastRectKey = rectKey;
    return { animating, moved };
  };

  const step = (): boolean => {
    try {
      const { animating, moved } = sample();
      onFrame(animating);
      idleFrames = animating || moved ? 0 : idleFrames + 1;
      return idleFrames < BLOOM_PUMP_SETTLE_FRAMES;
    } catch {
      return false;
    }
  };

  const tick = (): void => {
    frame = undefined;
    if (disposed) return;
    if (step()) schedule();
  };

  const schedule = (): void => {
    if (disposed || frame !== undefined || typeof requestAnimationFrame !== 'function') return;
    frame = requestAnimationFrame(tick);
  };

  const wake = (): void => {
    if (disposed) return;
    idleFrames = 0;
    schedule();
  };

  const observer =
    typeof MutationObserver === 'function' ? new MutationObserver(() => wake()) : null;
  for (const el of sources) {
    observer?.observe(el, { attributes: true, attributeFilter: ['data-exiting', 'style'] });
  }

  if (step()) schedule();

  return {
    wake,
    dispose: () => {
      disposed = true;
      observer?.disconnect();
      if (frame !== undefined && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(frame);
      }
      frame = undefined;
    },
  };
}

/** Re-expresses an overlay-box `transform-origin` in the 1px-inset wrapper's box; keywords pass through. */
export function insetTransformOrigin(origin: string): string {
  const parts = origin.trim().split(/\s+/);
  if (parts.length < 2 || parts.length > 3) return origin;
  const shifted = parts.slice(0, 2).map((part) => {
    if (!part.endsWith('px')) return null;
    const value = Number.parseFloat(part);
    return Number.isFinite(value) ? `${Math.round((value - 1) * 1000) / 1000}px` : null;
  });
  if (shifted.some((part) => part === null)) return origin;
  return [...shifted, ...parts.slice(2)].join(' ');
}

function computeCutoutWrapperBox(
  cutouts: readonly OverlayCutoutRect[],
  slotRect: DOMRectReadOnly | null,
  inset: WebView2ViewportInset | null | undefined,
): CutoutWrapperBox | null {
  if (!slotRect || cutouts.length !== 1 || slotRect.width <= 0 || slotRect.height <= 0) {
    return null;
  }
  const cutout = cutouts[0];
  if (!cutout) return null;
  const rawW = cutout.right - cutout.left;
  const rawH = cutout.bottom - cutout.top;
  if (rawW <= 2 || rawH <= 2) return null;
  // 1px inward inset so the overlay's 1px hairline border completely covers the cutout seam.
  const left = Math.round(cutout.left - slotRect.left) + 1;
  const top = Math.round(cutout.top - slotRect.top) + 1;
  const width = Math.max(1, Math.round(rawW) - 2);
  const height = Math.max(1, Math.round(rawH) - 2);
  const borderRadius = Math.max(0, Math.round(cutout.borderRadius) - 1);
  const baseLeft = inset?.left ?? 0;
  const baseTop = inset?.top ?? 0;
  const canvasWidth = inset?.width ?? Math.round(slotRect.width);
  const canvasHeight = inset?.height ?? Math.round(slotRect.height);
  return {
    left,
    top,
    width,
    height,
    borderRadius,
    transformOrigin: cutout.bloomSource
      ? insetTransformOrigin(cutout.transformOrigin)
      : cutout.transformOrigin,
    canvasLeft: baseLeft - left,
    canvasTop: baseTop - top,
    canvasWidth,
    canvasHeight,
    bloomSource: cutout.bloomSource ?? null,
  };
}

function serializeCutouts(cutouts: readonly PhysicalCutoutRect[]): string {
  if (cutouts.length === 0) return '';
  return cutouts.map((c) => `${c.x},${c.y},${c.width},${c.height},${c.radius}`).join(';');
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function waitNextFrame(): Promise<void> {
  return typeof requestAnimationFrame === 'function'
    ? new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    : Promise.resolve();
}

function parseCssColorToRgb(raw: string): { r: number; g: number; b: number } | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = Number.parseInt(hex.charAt(0) + hex.charAt(0), 16);
      const g = Number.parseInt(hex.charAt(1) + hex.charAt(1), 16);
      const b = Number.parseInt(hex.charAt(2) + hex.charAt(2), 16);
      if ([r, g, b].every((n) => Number.isFinite(n))) return { r, g, b };
      return null;
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = Number.parseInt(hex.slice(0, 2), 16);
      const g = Number.parseInt(hex.slice(2, 4), 16);
      const b = Number.parseInt(hex.slice(4, 6), 16);
      if ([r, g, b].every((n) => Number.isFinite(n))) return { r, g, b };
      return null;
    }
    return null;
  }
  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)/.exec(trimmed);
  if (rgbMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1]))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2]))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3]))));
    if ([r, g, b].every((n) => Number.isFinite(n))) return { r, g, b };
  }
  return null;
}

function toBlobPart(raw: unknown): Uint8Array | null {
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    return Uint8Array.from(raw);
  }
  return null;
}

function decodeBase64ToBytes(b64: string): Uint8Array | null {
  if (!b64 || typeof atob !== 'function') return null;
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function decodeImageSource(
  bytes: Uint8Array,
  mime: string,
): Promise<{
  readonly source: ImageBitmap | HTMLImageElement;
  readonly release: () => void;
} | null> {
  const blobBytes = new Uint8Array(bytes.byteLength);
  blobBytes.set(bytes);
  const blob = new Blob([blobBytes], { type: mime });
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(blob);
      return {
        source: bitmap,
        release: () => bitmap.close(),
      };
    } catch {
      return null;
    }
  }
  if (
    typeof Image === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    return await new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          release: () => URL.revokeObjectURL(url),
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }
  return null;
}

const CAPTURE_FALLBACK_TIMEOUT_MS = 80;
const PENDING_OVERLAY_SAFETY_MS = 160;

function delayValue<T>(ms: number, value: T): Promise<T> {
  return new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
}

/** Centered device viewport inset inside the outer surface host (in CSS pixels). */
export interface WebView2ViewportInset {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Lifecycle state of the native-to-canvas mirror handoff. */
export type WebView2SurfaceMode = 'native' | 'priming' | 'mirrored' | 'restoring';

/** Props for {@link WebView2Surface}. */
export interface WebView2SurfaceProps {
  readonly surfaceId: string;
  readonly targetLabel: string | null;
  readonly active: boolean;
  readonly hiddenNative?: boolean;
  readonly viewportInset?: WebView2ViewportInset | null;
  readonly mirrorOnResize?: boolean;
  readonly resizeSettleMs?: number;
  readonly dataNativePreviewSlot?: boolean;
  readonly refSlot?: (el: HTMLDivElement) => void;
  readonly class?: string;
  readonly classList?: Record<string, boolean | undefined>;
  readonly onRectChange?: (rect: DOMRect) => void;
  readonly onSwapActiveChange?: (swapped: boolean) => void;
  readonly onSurfaceModeChange?: (mode: WebView2SurfaceMode) => void;
  readonly onIntersectionChange?: (state: { active: boolean; mode: OverlayKind | null }) => void;
  /**
   * Receives each decoded mirror frame for popover backdrops. The surface keeps ownership: the
   * bitmap stays open until the next `onBackdropBitmap` call or until the surface unmounts, so a
   * consumer may draw it later (e.g. from an effect) but must never `close()` it. Clone it with
   * `createClonedBackdropBitmap` to retain it longer.
   */
  readonly onBackdropBitmap?: (bitmap: ImageBitmap, paneRect: DOMRectReadOnly) => void;
  readonly children?: JSX.Element;
}

/**
 * @primitive WebView2Surface
 * @invariants
 * - Supports both full-pane Responsive bounds and centered `viewportInset` mobile emulation bounds inside the `--ura-bg-canvas` surface host with zero CSS layout transitions.
 * - Batches `ResizeObserver` and `window.resize` slot measurements into a single `requestAnimationFrame` and deduplicates unchanged integer physical-pixel bounds (`Math.round(val * devicePixelRatio)`), deferring mid-slide measurements until `ura:layoutmotionend`.
 * - Zero idle overhead: runs zero capture loops, screencasts, cutouts, or GPU uploads while no glass overlay intersects via `OverlayBoundsRegistry`.
 * - Screencast budget (`0.25x` for all overlay swaps): runs CDP `Page.startScreencast` at `format: "jpeg"`, `quality: 60`, `everyNthFrame: 2`, `maxWidth = max(64, round(paneCssWidth * 0.25))`, `maxHeight = max(64, round(paneCssHeight * 0.25))`, with immediate `Page.screencastFrameAck({ sessionId })` on every frame and `bitmap.close()` inside `try / finally` immediately after `ctx.drawImage(...)`, except the one frame lent to `onBackdropBitmap`, which closes when the next frame is lent or the surface unmounts.
 * - Edge-bleed & fractional-DPI rules:
 *   - Integer DPI (`window.devicePixelRatio % 1 === 0`): clips the swap `<canvas>` container (`overflow: hidden`) to a `1px` inward inset (`left + 1px`, `top + 1px`, `width - 2px`, `height - 2px`, `borderRadius - 1px`) synchronized with the overlay's `transformOrigin`, `scale`, and `opacity` (`--ura-ease-spring-soft`), while `WRY_WEBVIEW` subtracts the popover's rounded `SetWindowRgn` cutout (`RGN_DIFF`) so the overlay's `1px` border completely covers the seam and uncovered areas remain native WebView2.
 *   - JS origin bloom overlays (`data-motion-bloom="true"`): the clipped wrapper gets `data-cutout-motion="bloom"`, inline `animation: none; transition: none`, and per-frame mirrors the overlay's rendered uniform scale, opacity and actual transform origin (shifted `-1px` into the inset box) via `sampleOverlayBloomFrame`, while `webview2_bridge_set_cutouts` tracks the overlay's live `getBoundingClientRect()` (`liveBloomCutout`: radius scaled by live/resting width, clamped to `[0, MAX_LIVE_CUTOUT_SCALE]` = `[0, 1.5]`) per frame during active open/close blooms (`BLOOM_OPEN_DURATION_MS` / `BLOOM_CLOSE_DURATION_MS` curves, read from the overlay rather than re-timed) so native `SetWindowRgn` shrinks/grows with the menu, then settles once onto the resting rect so it stays crisp outside it. The mirror pump runs only while swapped in `popover` mode (bloom source = the clip box's, else the first bloom cutout's) and always mirrors opacity, plus transform / origin when a clip box exists. Both per-frame pumps park after 2 idle frames (no running animation, rect unchanged) and wake on `data-exiting` / `style` mutations of the overlay or an `OverlayBoundsRegistry` bump, so a static open popover runs zero rAF work.
 *   - Fractional DPI (`window.devicePixelRatio % 1 !== 0`, e.g. `125%` / `150%` Windows scaling): expands the `0.25x` swap `<canvas>` container to `100%` of `<WebView2Surface />` while an overlay is open so subpixel rounding never leaks along rounded edges, keeping `backdrop-filter: blur(24px)` intact.
 * - Full-pane dimmed modal handoff (`mode === 'modal'`): parks `WRY_WEBVIEW` offscreen (`(-32000, -32000)`) while keeping `ICoreWebView2Controller::IsVisible = true` until exit completes.
 * - Atomic swap-out: restores `WRY_WEBVIEW` region/position first, waits one `requestAnimationFrame`, calls `Page.stopScreencast`, and only then clears/hides `<canvas>`.
 * - Syncs active `--ura-bg-canvas` RGB to `ICoreWebView2Controller2::SetDefaultBackgroundColor`; the swap `<canvas>` (`.ura-webview2-surface-canvas`) paints `background-color: var(--ura-bg-canvas)` so an undrawn frame never shows through as transparent.
 * - Bottom-corner rounding of the native view is the host's job: `<BrowserPreviewPanel />` `resolveBottomRadii` reads the bottom-left/right radii (minus the `1px` border) of the enclosing `[data-right-pane-id]` / `[data-right-pane-group]` card when the slot sits flush (within `6px`) with its bottom corners, and sends them with the bounds (zero under `viewportInset` emulation).
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<BrowserPreviewPanel />`, `SEP-1865` `ui://` embedded surfaces, embedded plugin WebViews
 */
export function WebView2Surface(props: WebView2SurfaceProps): JSX.Element {
  let slotRef: HTMLDivElement | undefined;
  let cutoutRef: HTMLDivElement | undefined;
  let canvasRef: HTMLCanvasElement | undefined;
  let sessionSeq = 0;
  let lastRectKey = '';
  let measureRaf: number | undefined;
  let pendingAfterLayout = false;
  let pendingTimer: ReturnType<typeof setTimeout> | undefined;
  let lastBgSync: { target: string | null; r: number; g: number; b: number } | null = null;
  let lastScreencastConfig: {
    generation: number;
    mode: OverlayKind;
    logicalWidth: number;
    logicalHeight: number;
  } | null = null;

  interface ActiveSessionState {
    readonly generation: number;
    readonly targetLabel: string;
    readonly mode: OverlayKind;
    presenter: CanvasFramePresenter | null;
    hidNative: boolean;
    appliedCutouts: boolean;
    lastCutoutKey: string;
    startedScreencast: boolean;
    unlistenScreencast?: () => void;
    restoring?: Promise<boolean>;
  }

  let activeSession: ActiveSessionState | null = null;
  let canvasOwner: ActiveSessionState | null = null;
  // Releases the frame currently lent to `onBackdropBitmap` (see its prop docs).
  let lentBackdropRelease: (() => void) | null = null;
  const releaseLentBackdrop = (): void => {
    const release = lentBackdropRelease;
    lentBackdropRelease = null;
    release?.();
  };
  createEffect(
    () => undefined,
    () => releaseLentBackdrop,
  );

  const [slotRect, setSlotRect] = createSignal<DOMRect | null>(null);
  const [swapped, setSwapped] = createSignal(false);
  const [hasFrame, setHasFrame] = createSignal(false);
  const [resizing, setResizing] = createSignal(false);
  const [surfaceMode, setSurfaceMode] = createSignal<WebView2SurfaceMode>('native');
  let resizeGeneration = 0;
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;

  const intersection = createMemo(() => getSurfaceIntersection(slotRect()));
  const activeMode = createMemo(() => intersection().mode);
  const handoffReason = createMemo<OverlayKind | 'resize' | null>(
    () => activeMode() ?? (resizing() ? 'resize' : null),
  );

  const updateSurfaceMode = (next: WebView2SurfaceMode): void => {
    const prev = untrack(surfaceMode);
    if (prev === next) return;
    setSurfaceMode(next);
    props.onSurfaceModeChange?.(next);
  };

  const clearPendingFlag = (): void => {
    if (pendingTimer !== undefined) {
      clearTimeout(pendingTimer);
      pendingTimer = undefined;
    }
    setSurfacePending(props.surfaceId, false);
  };

  const armPendingFlag = (): void => {
    if (pendingTimer !== undefined) {
      clearTimeout(pendingTimer);
    }
    setSurfacePending(props.surfaceId, true);
    pendingTimer = setTimeout(() => {
      pendingTimer = undefined;
      setSurfacePending(props.surfaceId, false);
    }, PENDING_OVERLAY_SAFETY_MS);
  };

  const updateSwapped = (next: boolean): void => {
    const prev = untrack(swapped);
    setSwapped(next);
    if (!next) {
      setHasFrame(false);
    }
    if (prev !== next) {
      props.onSwapActiveChange?.(next);
    }
    if (next) {
      updateSurfaceMode('mirrored');
    } else {
      updateSurfaceMode('native');
    }
  };

  const disposeSessionResources = (sess: ActiveSessionState): void => {
    sess.unlistenScreencast?.();
    sess.unlistenScreencast = undefined;
    if (canvasOwner === sess) {
      sess.presenter?.clear();
      canvasOwner = null;
    }
    sess.presenter?.dispose();
    sess.presenter = null;
  };

  const syncBackgroundColor = (target: string | null): void => {
    if (!isTauriRuntime() || !slotRef || typeof getComputedStyle !== 'function') return;
    const cs = getComputedStyle(slotRef);
    const rgb =
      parseCssColorToRgb(cs.getPropertyValue('--ura-bg-canvas')) ??
      parseCssColorToRgb(cs.backgroundColor);
    if (!rgb) return;
    if (
      lastBgSync &&
      lastBgSync.target === target &&
      lastBgSync.r === rgb.r &&
      lastBgSync.g === rgb.g &&
      lastBgSync.b === rgb.b
    ) {
      return;
    }
    lastBgSync = { target, r: rgb.r, g: rgb.g, b: rgb.b };
    void import('@tauri-apps/api/core')
      .then(({ invoke }) =>
        invoke('webview2_bridge_set_background_color', {
          r: rgb.r,
          g: rgb.g,
          b: rgb.b,
          ...(target ? { targetLabel: target } : {}),
        }),
      )
      .catch(() => undefined);
  };

  const measureSlot = (): DOMRect | null => {
    if (!slotRef) return null;
    const rect = slotRef.getBoundingClientRect();
    if (
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.right) ||
      !Number.isFinite(rect.bottom) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height)
    ) {
      return null;
    }
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const physLeft = Math.round(rect.left * dpr);
    const physTop = Math.round(rect.top * dpr);
    const physW = Math.round(rect.width * dpr);
    const physH = Math.round(rect.height * dpr);
    const rectKey = `${physLeft}:${physTop}:${physW}:${physH}`;

    setSlotRect((prev) => {
      if (
        prev &&
        Math.round(prev.left * dpr) === physLeft &&
        Math.round(prev.top * dpr) === physTop &&
        Math.round(prev.width * dpr) === physW &&
        Math.round(prev.height * dpr) === physH
      ) {
        return prev;
      }
      notifyOverlayBoundsChanged();
      return rect;
    });
    if (rectKey !== lastRectKey) {
      lastRectKey = rectKey;
      props.onRectChange?.(rect);
    }
    return rect;
  };

  const scheduleMeasureSlot = (): void => {
    if (layoutMotionCount() > 0) {
      pendingAfterLayout = true;
      return;
    }
    if (typeof requestAnimationFrame !== 'function') {
      measureSlot();
      return;
    }
    if (measureRaf !== undefined) return;
    measureRaf = requestAnimationFrame(() => {
      measureRaf = undefined;
      measureSlot();
    });
  };

  const handleHostResized = (): void => {
    if (
      props.mirrorOnResize &&
      lastRectKey !== '' &&
      props.active &&
      props.targetLabel &&
      !props.hiddenNative &&
      isTauriRuntime() &&
      layoutMotionCount() === 0
    ) {
      if (slotRef) {
        const rect = slotRef.getBoundingClientRect();
        if (
          Number.isFinite(rect.left) &&
          Number.isFinite(rect.top) &&
          Number.isFinite(rect.width) &&
          Number.isFinite(rect.height)
        ) {
          const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
          const nextKey = `${Math.round(rect.left * dpr)}:${Math.round(rect.top * dpr)}:${Math.round(rect.width * dpr)}:${Math.round(rect.height * dpr)}`;
          if (nextKey === lastRectKey) {
            scheduleMeasureSlot();
            return;
          }
        }
      }
      const gen = ++resizeGeneration;
      if (!untrack(resizing)) {
        setResizing(true);
      }
      if (resizeTimer !== undefined) {
        clearTimeout(resizeTimer);
      }
      const settleMs =
        typeof props.resizeSettleMs === 'number' &&
        Number.isFinite(props.resizeSettleMs) &&
        props.resizeSettleMs >= 0
          ? props.resizeSettleMs
          : 120;
      resizeTimer = setTimeout(() => {
        resizeTimer = undefined;
        if (resizeGeneration !== gen) return;
        measureSlot();
        const finish = (): void => {
          if (resizeGeneration !== gen) return;
          setResizing(false);
        };
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(finish);
        } else {
          finish();
        }
      }, settleMs);
      return;
    }
    scheduleMeasureSlot();
  };

  createEffect(
    () => undefined,
    () => {
      measureSlot();
      const unregisterSurface = registerSurfaceBounds(props.surfaceId, () =>
        slotRef ? slotRef.getBoundingClientRect() : null,
      );
      const observer =
        typeof ResizeObserver !== 'undefined' && slotRef
          ? new ResizeObserver(() => handleHostResized())
          : null;
      if (observer && slotRef) {
        observer.observe(slotRef);
      }
      const themeObserver =
        typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
          ? new MutationObserver(() => syncBackgroundColor(props.targetLabel))
          : null;
      if (themeObserver && typeof document !== 'undefined') {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-mode', 'style', 'class'],
        });
      }
      const onResize = (): void => {
        scheduleMeasureSlot();
      };
      const onLayoutMotionEnd = (): void => {
        if (!pendingAfterLayout) return;
        pendingAfterLayout = false;
        scheduleMeasureSlot();
      };
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', onResize, { passive: true });
      }
      if (typeof document !== 'undefined') {
        document.addEventListener(LAYOUT_MOTION_END_EVENT, onLayoutMotionEnd);
      }
      return () => {
        sessionSeq += 1;
        resizeGeneration += 1;
        if (resizeTimer !== undefined) {
          clearTimeout(resizeTimer);
          resizeTimer = undefined;
        }
        pendingAfterLayout = false;
        if (measureRaf !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(measureRaf);
          measureRaf = undefined;
        }
        if (typeof document !== 'undefined') {
          document.removeEventListener(LAYOUT_MOTION_END_EVENT, onLayoutMotionEnd);
        }
        clearPendingFlag();
        if (activeSession) {
          const leftover = activeSession;
          activeSession = null;
          if (
            (leftover.hidNative || leftover.appliedCutouts || leftover.startedScreencast) &&
            isTauriRuntime()
          ) {
            void import('@tauri-apps/api/core')
              .then(async ({ invoke }) => {
                if (leftover.appliedCutouts) {
                  await invoke('webview2_bridge_set_cutouts', {
                    surfaceId: props.surfaceId,
                    targetLabel: leftover.targetLabel,
                    cutouts: [],
                    generation: leftover.generation,
                  }).catch(() => undefined);
                }
                if (leftover.hidNative) {
                  await invoke('webview2_bridge_set_visible', {
                    surfaceId: props.surfaceId,
                    targetLabel: leftover.targetLabel,
                    visible: true,
                    generation: leftover.generation,
                  }).catch(() => undefined);
                }
                if (leftover.startedScreencast) {
                  await invoke('webview2_bridge_stop_screencast', {
                    surfaceId: props.surfaceId,
                    targetLabel: leftover.targetLabel,
                    generation: leftover.generation,
                  }).catch(() => undefined);
                }
              })
              .catch(() => undefined);
          }
          disposeSessionResources(leftover);
        }
        unregisterSurface();
        observer?.disconnect();
        themeObserver?.disconnect();
        if (typeof window !== 'undefined') {
          window.removeEventListener('resize', onResize);
        }
      };
    },
  );

  createEffect(
    () => props.targetLabel,
    (target) => syncBackgroundColor(target),
  );

  createEffect(intersection, (state) => {
    props.onIntersectionChange?.({ active: state.active, mode: state.mode });
  });

  const paintBytesOntoCanvas = async (
    sess: ActiveSessionState,
    bytes: Uint8Array,
    mime: string,
    myToken: number,
    requirePaint: boolean,
  ): Promise<boolean> => {
    const measured = untrack(slotRect) ?? measureSlot();
    const inset = props.viewportInset;
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const pixelW = Math.max(1, Math.round((inset?.width ?? measured?.width ?? 1) * dpr));
    const pixelH = Math.max(1, Math.round((inset?.height ?? measured?.height ?? 1) * dpr));

    if (!sess.presenter && canvasRef) {
      sess.presenter = createCanvasFramePresenter(canvasRef);
    }

    const decoded = await decodeImageSource(bytes, mime);
    if (sessionSeq !== myToken && (activeSession !== sess || !sess.hidNative)) {
      decoded?.release();
      return false;
    }
    if (decoded) {
      let lent = false;
      try {
        if (
          props.onBackdropBitmap &&
          measured &&
          typeof ImageBitmap !== 'undefined' &&
          decoded.source instanceof ImageBitmap
        ) {
          const backdropRect: DOMRectReadOnly = inset
            ? (() => {
                const left = measured.left + inset.left;
                const top = measured.top + inset.top;
                const width = inset.width;
                const height = inset.height;
                const right = left + width;
                const bottom = top + height;
                return {
                  x: left,
                  y: top,
                  left,
                  top,
                  width,
                  height,
                  right,
                  bottom,
                  toJSON: () => ({ x: left, y: top, left, top, width, height, right, bottom }),
                };
              })()
            : measured;
          // Lend the frame instead of closing it in `finally`: consumers draw it asynchronously.
          const previous = lentBackdropRelease;
          lentBackdropRelease = decoded.release;
          lent = true;
          try {
            props.onBackdropBitmap(decoded.source, backdropRect);
          } finally {
            previous?.();
          }
        }
        if (sess.presenter) {
          const bgRgb = lastBgSync ? { r: lastBgSync.r, g: lastBgSync.g, b: lastBgSync.b } : null;
          const painted = sess.presenter.drawSource(decoded.source, pixelW, pixelH, bgRgb);
          if (painted) canvasOwner = sess;
          return painted;
        }
      } finally {
        if (!lent) decoded.release();
      }
    }
    // Test DOM environments without createImageBitmap / Canvas 2D still advance the swap cleanly.
    return !requirePaint && bytes.byteLength > 0;
  };

  const restoreSession = (session: ActiveSessionState): Promise<boolean> => {
    if (session.restoring) return session.restoring;
    const restore = async (): Promise<boolean> => {
      if (!isTauriRuntime()) return true;
      const { invoke } = await import('@tauri-apps/api/core');
      const args = {
        surfaceId: props.surfaceId,
        targetLabel: session.targetLabel,
        generation: session.generation,
      };
      if (session.appliedCutouts) {
        session.appliedCutouts = false;
        await invoke('webview2_bridge_set_cutouts', { ...args, cutouts: [] }).catch(
          () => undefined,
        );
      }
      if (session.hidNative) {
        // false means this generation no longer owns the native park.
        await invoke<boolean>('webview2_bridge_set_visible', {
          ...args,
          visible: true,
        }).catch((error: unknown) => {
          if (error !== 'unknown_target') throw error;
        });
        session.hidNative = false;
      }
      await waitNextFrame();
      if (session.startedScreencast) {
        await invoke('webview2_bridge_stop_screencast', args).catch(() => undefined);
      }
      return true;
    };
    session.restoring = restore()
      .catch(() => false)
      .finally(() => {
        session.restoring = undefined;
      });
    return session.restoring;
  };

  // Start/stop Chromium-native handoff only on intersection lifecycle/mode transitions.
  createEffect(
    () => [(() => props.active)(), (() => props.targetLabel)(), handoffReason()] as const,
    ([isActive, targetLabel, reason]) => {
      const resizeOnly = reason === 'resize';
      const mode = resizeOnly ? 'modal' : reason;
      const myToken = ++sessionSeq;
      const measured = untrack(slotRect) ?? measureSlot();
      let cancelled = false;

      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      let retries = 0;
      const transition = async () => {
        const prior = activeSession;
        if (prior) {
          clearPendingFlag();
          if (prior.hidNative || prior.appliedCutouts || prior.startedScreencast) {
            updateSurfaceMode('restoring');
            if (!(await restoreSession(prior))) {
              if (
                !cancelled &&
                sessionSeq === myToken &&
                activeSession === prior &&
                prior.hidNative &&
                retries < 3
              ) {
                retryTimer = setTimeout(
                  () => {
                    if (
                      !cancelled &&
                      sessionSeq === myToken &&
                      activeSession === prior &&
                      prior.hidNative
                    )
                      void transition();
                  },
                  100 * 2 ** retries++,
                );
              }
              return;
            }
          }
          if (cancelled || sessionSeq !== myToken) return;
          activeSession = null;
          disposeSessionResources(prior);
        }
        if (
          !isActive ||
          !targetLabel ||
          !mode ||
          !isTauriRuntime() ||
          !measured ||
          measured.width <= 1 ||
          measured.height <= 1
        ) {
          clearPendingFlag();
          lastScreencastConfig = null;
          updateSwapped(false);
          return;
        }

        let paintedFrame = false;
        const session: ActiveSessionState = {
          generation: myToken,
          targetLabel,
          mode,
          presenter: null,
          hidNative: false,
          appliedCutouts: false,
          lastCutoutKey: '',
          startedScreencast: false,
        };
        activeSession = session;
        lastScreencastConfig = null;
        armPendingFlag();
        updateSurfaceMode('priming');

        const inset = props.viewportInset;
        const logicalWidth = Math.max(1, Math.round(inset?.width ?? measured.width));
        const logicalHeight = Math.max(1, Math.round(inset?.height ?? measured.height));

        try {
          const [{ invoke }, { listen }] = await Promise.all([
            import('@tauri-apps/api/core'),
            import('@tauri-apps/api/event'),
          ]);
          if (cancelled || sessionSeq !== myToken) return;

          session.unlistenScreencast = await listen<ScreencastFrameNotice>(
            'webview2-surface:screencast-frame',
            (event) => {
              const payload = event.payload;
              if (
                ((cancelled || sessionSeq !== myToken) &&
                  (activeSession !== session || !session.hidNative)) ||
                payload.surfaceId !== props.surfaceId ||
                payload.generation !== myToken
              ) {
                return;
              }
              const bytes = decodeBase64ToBytes(payload.data);
              if (!bytes) return;
              void paintBytesOntoCanvas(
                session,
                bytes,
                payload.mime || 'image/jpeg',
                myToken,
                resizeOnly,
              ).then((ok) => {
                if (ok && !cancelled && sessionSeq === myToken) {
                  paintedFrame = true;
                  if (!resizeOnly || session.hidNative) {
                    setHasFrame(true);
                    updateSwapped(true);
                  }
                }
              });
            },
          );
          if (cancelled || sessionSeq !== myToken) {
            disposeSessionResources(session);
            return;
          }

          // 1. Simultaneously start CDP Page.startScreencast (live updates) and fast 50ms-capped CapturePreview.
          lastScreencastConfig = {
            generation: myToken,
            mode,
            logicalWidth,
            logicalHeight,
          };
          session.startedScreencast = true;
          void invoke('webview2_bridge_start_screencast', {
            request: {
              surfaceId: props.surfaceId,
              targetLabel,
              mode,
              logicalWidth,
              logicalHeight,
              generation: myToken,
            },
          }).catch(() => undefined);

          const capturePromise = invoke<unknown>('webview2_bridge_capture_frame', {
            targetLabel,
          }).catch(() => null);
          const rawFrame = await Promise.race([
            capturePromise,
            delayValue<unknown>(CAPTURE_FALLBACK_TIMEOUT_MS, null),
          ]);
          if (cancelled || sessionSeq !== myToken) {
            if (session.startedScreencast) {
              void invoke('webview2_bridge_stop_screencast', {
                surfaceId: props.surfaceId,
                targetLabel,
                generation: myToken,
              }).catch(() => undefined);
            }
            disposeSessionResources(session);
            return;
          }

          const pngBytes = toBlobPart(rawFrame);
          if (pngBytes && pngBytes.byteLength > 0) {
            const painted = await paintBytesOntoCanvas(
              session,
              pngBytes,
              'image/png',
              myToken,
              resizeOnly,
            );
            paintedFrame ||= painted;
            if (cancelled || sessionSeq !== myToken) {
              if (session.startedScreencast) {
                void invoke('webview2_bridge_stop_screencast', {
                  surfaceId: props.surfaceId,
                  targetLabel,
                  generation: myToken,
                }).catch(() => undefined);
              }
              disposeSessionResources(session);
              return;
            }
          } else if (!resizeOnly) {
            // If CapturePreview missed the initial budget, still paint it when it arrives so a
            // static page does not stay black behind the cutout waiting for a screencast frame.
            void capturePromise.then(async (lateRaw) => {
              if (cancelled || sessionSeq !== myToken || untrack(hasFrame)) return;
              const lateBytes = toBlobPart(lateRaw);
              if (!lateBytes || lateBytes.byteLength === 0) return;
              const latePainted = await paintBytesOntoCanvas(
                session,
                lateBytes,
                'image/png',
                myToken,
                false,
              );
              if (latePainted && !cancelled && sessionSeq === myToken) {
                setHasFrame(true);
              }
            });
          }
          if (resizeOnly && !paintedFrame) {
            await restoreSession(session);
            if (cancelled || sessionSeq !== myToken) return;
            clearPendingFlag();
            activeSession = null;
            disposeSessionResources(session);
            updateSwapped(false);
            return;
          }
          if (paintedFrame) setHasFrame(true);
          updateSwapped(true);
          if (paintedFrame) await waitNextFrame();
          if (cancelled || sessionSeq !== myToken) {
            if (session.startedScreencast) {
              void invoke('webview2_bridge_stop_screencast', {
                surfaceId: props.surfaceId,
                targetLabel,
                generation: myToken,
              }).catch(() => undefined);
            }
            disposeSessionResources(session);
            return;
          }

          // 2. Popovers punch an exact rounded-rect cutout strictly behind each dropdown so the rest
          // of the side pane remains live native WebView2; full-screen modals park offscreen.
          if (mode === 'popover') {
            const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
            const liveRect = untrack(slotRect) ?? measureSlot();
            const initialCutouts = untrack(intersection).cutouts.map(envelopeBloomCutout);
            const physCutouts = computePhysicalCutouts(
              initialCutouts,
              liveRect,
              props.viewportInset,
              dpr,
            );
            const applied = await invoke<boolean>('webview2_bridge_set_cutouts', {
              surfaceId: props.surfaceId,
              targetLabel,
              cutouts: physCutouts,
              generation: myToken,
            });
            if (cancelled || sessionSeq !== myToken) {
              if (applied) {
                void invoke('webview2_bridge_set_cutouts', {
                  surfaceId: props.surfaceId,
                  targetLabel,
                  cutouts: [],
                  generation: myToken,
                }).catch(() => undefined);
              }
              if (session.startedScreencast) {
                void invoke('webview2_bridge_stop_screencast', {
                  surfaceId: props.surfaceId,
                  targetLabel,
                  generation: myToken,
                }).catch(() => undefined);
              }
              disposeSessionResources(session);
              return;
            }
            if (!applied) {
              clearPendingFlag();
              if (activeSession === session) activeSession = null;
              if (session.startedScreencast) {
                void invoke('webview2_bridge_stop_screencast', {
                  surfaceId: props.surfaceId,
                  targetLabel,
                  generation: myToken,
                }).catch(() => undefined);
              }
              disposeSessionResources(session);
              updateSwapped(false);
              return;
            }
            session.appliedCutouts = true;
            session.lastCutoutKey = serializeCutouts(physCutouts);
            clearPendingFlag();
            return;
          }

          const hidden = await invoke<boolean>('webview2_bridge_set_visible', {
            surfaceId: props.surfaceId,
            targetLabel,
            visible: false,
            generation: myToken,
          });
          if (cancelled || sessionSeq !== myToken) {
            if (hidden) {
              void invoke('webview2_bridge_set_visible', {
                surfaceId: props.surfaceId,
                targetLabel,
                visible: true,
                generation: myToken,
              }).catch(() => undefined);
            }
            if (session.startedScreencast) {
              void invoke('webview2_bridge_stop_screencast', {
                surfaceId: props.surfaceId,
                targetLabel,
                generation: myToken,
              }).catch(() => undefined);
            }
            disposeSessionResources(session);
            return;
          }

          if (!hidden) {
            clearPendingFlag();
            if (activeSession === session) activeSession = null;
            if (session.startedScreencast) {
              void invoke('webview2_bridge_stop_screencast', {
                surfaceId: props.surfaceId,
                targetLabel,
                generation: myToken,
              }).catch(() => undefined);
            }
            disposeSessionResources(session);
            updateSwapped(false);
            return;
          }

          session.hidNative = true;
          clearPendingFlag();
        } catch {
          if (!cancelled && sessionSeq === myToken) clearPendingFlag();
          if (session.appliedCutouts || session.hidNative || session.startedScreencast) {
            void import('@tauri-apps/api/core')
              .then(async ({ invoke }) => {
                if (session.appliedCutouts) {
                  await invoke('webview2_bridge_set_cutouts', {
                    surfaceId: props.surfaceId,
                    targetLabel,
                    cutouts: [],
                    generation: myToken,
                  }).catch(() => undefined);
                }
                if (session.hidNative) {
                  await invoke('webview2_bridge_set_visible', {
                    surfaceId: props.surfaceId,
                    targetLabel,
                    visible: true,
                    generation: myToken,
                  }).catch(() => undefined);
                }
                if (session.startedScreencast) {
                  await invoke('webview2_bridge_stop_screencast', {
                    surfaceId: props.surfaceId,
                    targetLabel,
                    generation: myToken,
                  }).catch(() => undefined);
                }
              })
              .catch(() => undefined);
          }
          if (!cancelled && sessionSeq === myToken) {
            if (activeSession === session) {
              activeSession = null;
            }
            disposeSessionResources(session);
            updateSwapped(false);
          }
        }
      };
      void transition();

      return () => {
        cancelled = true;
        clearTimeout(retryTimer);
      };
    },
  );

  // Shared compute for the cutout/screencast effects below: a fresh object, so each re-runs on every change.
  const trackedCutoutInputs = () => ({
    isSwapped: swapped(),
    state: intersection(),
    rect: slotRect(),
    inset: props.viewportInset,
  });

  // Sync native SetWindowRgn cutouts per-frame while any JS origin bloom overlay is actively animating,
  // then settle once onto the resting rect so native WebView2 stays crisp outside the menu.
  createEffect(trackedCutoutInputs, ({ isSwapped, state, rect, inset }) => {
    const sess = activeSession;
    if (
      !isSwapped ||
      !sess ||
      sess.mode !== 'popover' ||
      state.mode !== 'popover' ||
      !rect ||
      !isTauriRuntime()
    ) {
      return;
    }
    const bloomCutouts = state.cutouts.filter((c) => c.bloomSource !== null);
    if (bloomCutouts.length === 0) return;

    let wasAnimating = false;
    const pushCutouts = (cutouts: readonly OverlayCutoutRect[]): void => {
      if (!sess.appliedCutouts || activeSession !== sess || sess.restoring) return;
      const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
      const physCutouts = computePhysicalCutouts(cutouts, rect, inset, dpr);
      const key = serializeCutouts(physCutouts);
      if (key === sess.lastCutoutKey) return;
      sess.lastCutoutKey = key;
      void import('@tauri-apps/api/core')
        .then(({ invoke }) => {
          if (!sess.appliedCutouts || activeSession !== sess || sess.restoring) return;
          return invoke('webview2_bridge_set_cutouts', {
            surfaceId: props.surfaceId,
            targetLabel: sess.targetLabel,
            cutouts: physCutouts,
            generation: sess.generation,
          });
        })
        .catch(() => undefined);
    };

    // Re-created on every registry bump (this effect tracks `intersection()`); parks once the bloom settles.
    // Never chase open/close blooms per-frame with async SetWindowRgn IPC (it lags 1-3 frames and
    // crops the popover). Frame 0 punches the overshoot envelope; once the open bloom settles, snap
    // once onto the exact resting rect. Keep it steady during close (`data-exiting="true"`) until unmount.
    const sources = bloomCutouts.map((c) => c.bloomSource as HTMLElement);
    const pump = startBloomFramePump(sources, (anyAnimating) => {
      if (anyAnimating) {
        wasAnimating = true;
      } else if (wasAnimating) {
        wasAnimating = false;
        if (sources.some((el) => el.dataset.exiting === 'true')) return;
        pushCutouts(state.cutouts);
      }
    });
    return pump.dispose;
  });

  // Keep per-popover cutout region synced if popover bounds, slot rect, or mobile inset change while open.
  createEffect(trackedCutoutInputs, ({ isSwapped, state, rect, inset }) => {
    const sess = activeSession;
    if (
      !isSwapped ||
      !sess?.appliedCutouts ||
      sess.restoring ||
      sess.mode !== 'popover' ||
      state.mode !== 'popover' ||
      !rect ||
      !isTauriRuntime()
    ) {
      return;
    }
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const effectiveCutouts = state.cutouts.map((c) =>
      c.bloomSource &&
      isOverlayBloomRunning(c.bloomSource) &&
      c.bloomSource.dataset.exiting !== 'true'
        ? envelopeBloomCutout(c)
        : c,
    );
    const physCutouts = computePhysicalCutouts(effectiveCutouts, rect, inset, dpr);
    const key = serializeCutouts(physCutouts);
    if (key === sess.lastCutoutKey) return;
    sess.lastCutoutKey = key;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) => {
        if (!sess.appliedCutouts || activeSession !== sess || sess.restoring) return;
        return invoke('webview2_bridge_set_cutouts', {
          surfaceId: props.surfaceId,
          targetLabel: sess.targetLabel,
          cutouts: physCutouts,
          generation: sess.generation,
        });
      })
      .catch(() => undefined);
  });

  // Update CDP screencast scale/dimensions if overlay mode flips, inset changes, or container resizes while active.
  createEffect(trackedCutoutInputs, ({ isSwapped, state, rect, inset }) => {
    const sess = activeSession;
    if (
      !isSwapped ||
      (!sess?.hidNative && !sess?.appliedCutouts) ||
      !state.active ||
      !rect ||
      !isTauriRuntime()
    ) {
      return;
    }
    const nextW = Math.round(inset?.width ?? rect.width);
    const nextH = Math.round(inset?.height ?? rect.height);
    if (nextW <= 1 || nextH <= 1) return;
    const nextMode = state.mode ?? 'popover';
    if (
      lastScreencastConfig &&
      lastScreencastConfig.generation === sess.generation &&
      lastScreencastConfig.mode === nextMode &&
      lastScreencastConfig.logicalWidth === nextW &&
      lastScreencastConfig.logicalHeight === nextH
    ) {
      return;
    }
    lastScreencastConfig = {
      generation: sess.generation,
      mode: nextMode,
      logicalWidth: nextW,
      logicalHeight: nextH,
    };
    void import('@tauri-apps/api/core')
      .then(({ invoke }) =>
        invoke('webview2_bridge_start_screencast', {
          request: {
            surfaceId: props.surfaceId,
            targetLabel: sess.targetLabel,
            mode: nextMode,
            logicalWidth: nextW,
            logicalHeight: nextH,
            generation: sess.generation,
          },
        }),
      )
      .catch(() => undefined);
  });

  const resolveCanvasHitRect = (): DOMRect | null => {
    if (canvasRef && !canvasRef.classList.contains('hidden')) {
      const cRect = canvasRef.getBoundingClientRect();
      if (cRect.width > 0 && cRect.height > 0) return cRect;
    }
    if (slotRef) {
      const sRect = slotRef.getBoundingClientRect();
      if (props.viewportInset) {
        return {
          left: sRect.left + props.viewportInset.left,
          top: sRect.top + props.viewportInset.top,
          right: sRect.left + props.viewportInset.left + props.viewportInset.width,
          bottom: sRect.top + props.viewportInset.top + props.viewportInset.height,
          width: props.viewportInset.width,
          height: props.viewportInset.height,
          x: sRect.left + props.viewportInset.left,
          y: sRect.top + props.viewportInset.top,
          toJSON: () => ({}),
        };
      }
      if (sRect.width > 0 && sRect.height > 0) return sRect;
    }
    return null;
  };

  const handleWheel = (event: WheelEvent): void => {
    const targetLabel = props.targetLabel;
    if (!swapped() || !targetLabel || !isTauriRuntime()) return;
    const hitRect = resolveCanvasHitRect();
    if (!hitRect) return;
    const x = event.clientX - hitRect.left;
    const y = event.clientY - hitRect.top;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < 0 || y < 0 || x > hitRect.width || y > hitRect.height) return;
    event.preventDefault();
    const scale = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? hitRect.height : 1;
    const deltaX = event.deltaX * scale;
    const deltaY = event.deltaY * scale;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) =>
        invoke('webview2_bridge_dispatch_wheel', {
          targetLabel,
          x,
          y,
          deltaX,
          deltaY,
        }),
      )
      .catch(() => undefined);
  };

  const handlePointerDown = (event: PointerEvent): void => {
    const targetLabel = props.targetLabel;
    if (!swapped() || event.button !== 0 || !targetLabel || !isTauriRuntime()) return;
    const hitRect = resolveCanvasHitRect();
    if (!hitRect) return;
    const x = event.clientX - hitRect.left;
    const y = event.clientY - hitRect.top;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (x < 0 || y < 0 || x > hitRect.width || y > hitRect.height) return;
    void import('@tauri-apps/api/core')
      .then(({ invoke }) =>
        invoke('webview2_bridge_dispatch_click', {
          targetLabel,
          x,
          y,
        }),
      )
      .catch(() => undefined);
  };

  const fractionalDpr = createMemo(() => {
    slotRect();
    return isFractionalDpr();
  });

  const cutoutWrapperBox = createMemo<CutoutWrapperBox | null>(() => {
    if (!swapped() || activeMode() !== 'popover' || fractionalDpr()) {
      return null;
    }
    const box = computeCutoutWrapperBox(intersection().cutouts, slotRect(), props.viewportInset);
    // Keep bloomed popovers unclipped at full slot size and opacity: 1 so the crisp 1x canvas
    // seamlessly fills the SetWindowRgn cutout during open/close animations without a dark gap.
    if (box?.bloomSource) return null;
    return box;
  });

  const canvasStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    const clip = cutoutWrapperBox();
    if (clip) {
      return {
        left: `${clip.canvasLeft}px`,
        top: `${clip.canvasTop}px`,
        width: `${clip.canvasWidth}px`,
        height: `${clip.canvasHeight}px`,
      };
    }
    if (props.viewportInset) {
      return {
        left: `${props.viewportInset.left}px`,
        top: `${props.viewportInset.top}px`,
        width: `${props.viewportInset.width}px`,
        height: `${props.viewportInset.height}px`,
      };
    }
    return undefined;
  });

  const cutoutStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    const clip = cutoutWrapperBox();
    if (!clip) return undefined;
    const base = {
      left: `${clip.left}px`,
      top: `${clip.top}px`,
      width: `${clip.width}px`,
      height: `${clip.height}px`,
      'border-radius': `${clip.borderRadius}px`,
    };
    // JS-bloomed overlays: the mirror pump owns transform/opacity/origin, so the CSS keyframe and
    // transition on `.ura-webview2-surface-cutout[data-cutout-clipped]` must not run a second timeline.
    if (clip.bloomSource) return { ...base, animation: 'none', transition: 'none' };
    return { ...base, 'transform-origin': clip.transformOrigin };
  });

  const bloomSource = createMemo(() => {
    if (!swapped() || activeMode() !== 'popover') return null;
    return (
      cutoutWrapperBox()?.bloomSource ??
      intersection().cutouts.find((c) => c.bloomSource)?.bloomSource ??
      null
    );
  });

  let mirrorPump: BloomFramePump | undefined;
  createEffect(bloomSource, (source) => {
    const wrapper = cutoutRef;
    if (!source || !wrapper) return;
    // With a crisp 1x unclipped canvas underlay inside the SetWindowRgn cutout, the canvas must
    // stay at opacity: 1 with no transform so the popover blooms and fades cleanly over it.
    wrapper.style.removeProperty('transform');
    wrapper.style.removeProperty('opacity');
    wrapper.style.removeProperty('transform-origin');
    mirrorPump = undefined;
    return () => {
      if (mirrorPump) mirrorPump = undefined;
    };
  });

  // Registry bumps (open-time positioning, bounds changes) restart a parked mirror pump.
  let initializedIntersection = false;
  createEffect(intersection, () => {
    if (!initializedIntersection) {
      initializedIntersection = true;
      return;
    }
    mirrorPump?.wake();
  });

  return (
    <div
      ref={(el) => {
        slotRef = el;
        props.refSlot?.(el);
      }}
      data-webview2-surface={props.surfaceId}
      data-webview2-swapped={swapped() ? 'true' : 'false'}
      data-webview2-mode={surfaceMode()}
      data-native-preview-slot={props.dataNativePreviewSlot ? 'true' : undefined}
      data-native-preview-hidden={
        props.dataNativePreviewSlot ? (props.hiddenNative ? 'true' : 'false') : undefined
      }
      aria-hidden={props.hiddenNative ? 'true' : undefined}
      class={cn('relative flex flex-col overflow-hidden', props.class, props.classList)}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
    >
      <div
        ref={(el) => {
          cutoutRef = el;
        }}
        data-webview2-surface-cutout="true"
        data-cutout-clipped={cutoutWrapperBox() ? 'true' : undefined}
        data-cutout-motion={bloomSource() ? 'bloom' : undefined}
        data-fractional-dpi={fractionalDpr() ? 'true' : undefined}
        style={cutoutStyle()}
        class={cn('ura-webview2-surface-cutout', (!swapped() || !hasFrame()) && 'hidden')}
      >
        <canvas
          ref={(el) => {
            canvasRef = el;
          }}
          data-webview2-surface-canvas="true"
          data-has-frame={hasFrame() ? 'true' : 'false'}
          data-inset={cutoutWrapperBox() || props.viewportInset ? 'true' : undefined}
          style={canvasStyle()}
          class={cn('ura-webview2-surface-canvas', (!swapped() || !hasFrame()) && 'hidden')}
        />
      </div>
      {props.children}
    </div>
  );
}
