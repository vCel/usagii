import { type MotionHandle, motionAnimate } from './animate';
import type { SpringPresetName } from './springs';

/** Uniform scale an origin bloom grows from (and shrinks back to). */
export const BLOOM_FROM_SCALE = 0.86;
export const BLOOM_OPEN_DURATION_MS = 385;
export const BLOOM_CLOSE_DURATION_MS = 225;
export const BLOOM_OPEN_EASE = [0.34, 1.32, 0.64, 1] as const;
export const BLOOM_CLOSE_EASE = [0.7, 0, 0.84, 0] as const;

/** Minimal rect shape, so DOMRects and registry snapshots both qualify. */
export interface BloomRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * @primitive bloomOrigin
 * @invariants
 * - Pure geometry: the trigger's centre expressed in the surface's own box, clamped to its edges, rounded to
 *   whole pixels. A surface below its trigger blooms from its top edge, a flipped one from its bottom edge.
 * - The single source for the origin used by `animateOriginBloom` and native cutout bounds sync
 *   (`OverlayBoundsRegistry` / `WebView2Surface`), so the HTML surface and its native hole scale alike.
 * @consumers `animateOriginBloom`; `PopoverPortal`, `OverlayBoundsRegistry` (phase 3 rewire)
 */
export function bloomOrigin(trigger: BloomRect, surface: BloomRect): { x: number; y: number } {
  const clamp = (value: number, max: number): number =>
    Math.round(Math.max(0, Math.min(max, value)));
  return {
    x: clamp(trigger.left + trigger.width / 2 - surface.left, surface.width),
    y: clamp(trigger.top + trigger.height / 2 - surface.top, surface.height),
  };
}

/** `transform-origin` value for {@link bloomOrigin}. */
export function bloomOriginCss(trigger: BloomRect, surface: BloomRect): string {
  const { x, y } = bloomOrigin(trigger, surface);
  return `${x}px ${y}px`;
}

/** Options for {@link animateOriginBloom}. */
export interface OriginBloomOptions {
  /** `true` blooms in, `false` shrinks back out (styles kept so retained exit DOM stays invisible). */
  readonly open: boolean;
  /** Element or rect the surface grows out of; omitted keeps the surface's CSS `transform-origin`. */
  readonly trigger?: Element | BloomRect;
  readonly spring?: SpringPresetName;
}

const BLOOM_TRANSFORM = `scale(${BLOOM_FROM_SCALE})`;
const originalOrigins = new WeakMap<HTMLElement, string>();
const latestBloom = new WeakMap<HTMLElement, MotionHandle>();

/**
 * @primitive animateOriginBloom
 * @invariants
 * - Animates only uniform `transform: scale(0.86)` ↔ `none` and `opacity` through `motionAnimate` using
 *   the `popover` spring (`300ms`, `bounce: 0.18`) on open and `BLOOM_CLOSE_EASE` on close, so native
 *   WebView2 `liveBloomCutout` scaling mirrors the HTML surface 1:1 and reversals continue from current values.
 * - A trigger sets a temporary inline `transform-origin` from {@link bloomOrigin}; the previous value is
 *   restored when the bloom ends, even if a reversal replaced it.
 * - Open settles by clearing inline styles; close keeps the end state for exit DOM still mounted.
 * @consumers `Presence` (default motion); `GlassPopover`, `GlassMenu`, `ModalHost`
 */
export function animateOriginBloom(el: HTMLElement, options: OriginBloomOptions): MotionHandle {
  if (options.trigger) {
    const triggerRect =
      'getBoundingClientRect' in options.trigger
        ? options.trigger.getBoundingClientRect()
        : options.trigger;
    if (!originalOrigins.has(el)) originalOrigins.set(el, el.style.transformOrigin);
    el.style.transformOrigin = bloomOriginCss(triggerRect, el.getBoundingClientRect());
  }
  const handle = options.open
    ? motionAnimate(
        el,
        { opacity: [0, 1], transform: [BLOOM_TRANSFORM, 'none'] },
        { spring: options.spring ?? 'popover', interruptFromCurrent: true },
      )
    : motionAnimate(
        el,
        { opacity: [1, 0], transform: ['none', BLOOM_TRANSFORM] },
        options.spring
          ? { spring: options.spring, interruptFromCurrent: true }
          : {
              duration: BLOOM_CLOSE_DURATION_MS / 1000,
              ease: BLOOM_CLOSE_EASE,
              interruptFromCurrent: true,
            },
      );
          ? { spring: options.spring, settle: 'keep', interruptFromCurrent: true }
          : {
              duration: BLOOM_CLOSE_DURATION_MS / 1000,
              ease: BLOOM_CLOSE_EASE,
              settle: 'keep',
              interruptFromCurrent: true,
            },
      );
  latestBloom.set(el, handle);
  void handle.finished.then(() => {
    // A reversal's bloom owns the origin now; only the last bloom on `el` may restore it.
    if (latestBloom.get(el) !== handle) return;
    latestBloom.delete(el);
    if (!originalOrigins.has(el)) return;
    el.style.transformOrigin = originalOrigins.get(el) ?? '';
    originalOrigins.delete(el);
  });
  return handle;
}
