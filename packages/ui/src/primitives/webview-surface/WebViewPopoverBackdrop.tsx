import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal } from 'solid-js';

/** Minimal viewport-space rectangle used to align an inner popover backdrop canvas with a WebView2 pane. */
export interface BackdropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Computed inline positioning and pre-blur filter for an inner popover backdrop canvas. */
export interface InnerBackdropStyle {
  readonly left: string;
  readonly top: string;
  readonly width: string;
  readonly height: string;
  readonly filter: string;
}

/** Clones an `ImageBitmap` so callers can safely retain it across ticks after `onBackdropBitmap` returns. */
export async function createClonedBackdropBitmap(
  bmp: ImageBitmap | null | undefined,
): Promise<ImageBitmap | null> {
  if (!bmp || bmp.width <= 0 || bmp.height <= 0 || typeof createImageBitmap !== 'function') {
    return null;
  }
  try {
    return await createImageBitmap(bmp);
  } catch {
    return null;
  }
}

/** Computes the canvas offset and pre-blur filter aligning `paneRect` inside `popoverUnscaledRect`. */
export function computeInnerBackdropStyle(
  paneRect: BackdropRect,
  popoverUnscaledRect: BackdropRect,
  blurFilter = 'blur(24px) saturate(160%)',
): InnerBackdropStyle {
  return {
    left: `${paneRect.x - popoverUnscaledRect.x}px`,
    top: `${paneRect.y - popoverUnscaledRect.y}px`,
    width: `${paneRect.width}px`,
    height: `${paneRect.height}px`,
    filter: blurFilter,
  };
}

/** Props for {@link WebViewPopoverBackdrop}. */
export interface WebViewPopoverBackdropProps {
  readonly paneRect: BackdropRect | null;
  readonly popoverUnscaledRect: BackdropRect | null;
  readonly bitmap?: ImageBitmap | null;
  readonly tintStyle?: JSX.CSSProperties;
  readonly blurFilter?: string;
  readonly onCanvasReady?: (canvas: HTMLCanvasElement | null) => void;
}

/**
 * @primitive WebViewPopoverBackdrop
 * @invariants
 * - Inner pre-blurred `<canvas>` backdrop layer for shadowless popovers (`overflow: hidden; border-radius: inherit; pointer-events: none; z-index: -1`).
 * - Pre-blurs the `<canvas>` directly (`blur(24px) saturate(160%)` by default) so raw `0.25x` screencast frames cannot flash mid-fade or on fractional-DPI displays.
 * - Strict Solid 2.0: split `createEffect(compute, apply)` only, zero `onMount`/`onCleanup`/`splitProps`, zero signal writes inside disposal cleanups, and `WeakMap`-cached 2D canvas context.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<GlassPopover />`, `<GlassMenu />`, `<BrowserPreviewPanel />`, `SEP-1865` `ui://` embedded surfaces
 */
export function WebViewPopoverBackdrop(props: WebViewPopoverBackdropProps): JSX.Element {
  const [canvasEl, setCanvasEl] = createSignal<HTMLCanvasElement | null>(null);
  const ctxCache = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();

  const getOrCreateCtx = (canvas: HTMLCanvasElement): CanvasRenderingContext2D | null => {
    const existing = ctxCache.get(canvas);
    if (existing) return existing;
    if (typeof canvas.getContext !== 'function') return null;
    const created = canvas.getContext('2d', { alpha: true });
    if (created) ctxCache.set(canvas, created);
    return created;
  };

  createEffect(
    () => ({ canvas: canvasEl(), cb: props.onCanvasReady }),
    ({ canvas, cb }) => {
      cb?.(canvas);
      return () => cb?.(null);
    },
  );

  createEffect(
    () => ({ canvas: canvasEl(), bmp: props.bitmap ?? null }),
    ({ canvas, bmp }) => {
      if (!canvas) return;
      const ctx = getOrCreateCtx(canvas);
      if (!ctx) return;
      if (!bmp) {
        // Backdrop withdrawn: drop the last frame so stale pixels never linger.
        ctx.clearRect?.(0, 0, canvas.width, canvas.height);
        return;
      }
      // An empty or already-closed bitmap (width 0) keeps the previous frame.
      if (bmp.width <= 0 || bmp.height <= 0) return;
      if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
        canvas.width = bmp.width;
        canvas.height = bmp.height;
      }
      try {
        ctx.drawImage(bmp, 0, 0);
      } catch {
        // Closed/detached bitmap (`InvalidStateError`): skip the frame rather than crash the effect.
      }
    },
  );

  const backdropPos = createMemo(() => {
    const p = props.paneRect;
    const q = props.popoverUnscaledRect;
    if (!p || !q) return null;
    return computeInnerBackdropStyle(p, q, props.blurFilter);
  });

  return (
    <div
      data-webview-popover-backdrop="true"
      style={{
        position: 'absolute',
        inset: '0',
        overflow: 'hidden',
        'border-radius': 'inherit',
        'pointer-events': 'none',
        'z-index': '-1',
      }}
    >
      <canvas
        ref={(el) => {
          if (el) setCanvasEl(el);
        }}
        style={{
          position: 'absolute',
          left: backdropPos()?.left ?? '0px',
          top: backdropPos()?.top ?? '0px',
          width: backdropPos()?.width ?? '100%',
          height: backdropPos()?.height ?? '100%',
          filter: backdropPos()?.filter ?? 'blur(24px) saturate(160%)',
        }}
      />
      <div
        style={{
          position: 'absolute',
          inset: '0',
          ...props.tintStyle,
        }}
      />
    </div>
  );
}
