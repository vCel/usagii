import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL } from '../../lib/sync-signal';

/** Layer kind reported to `<WebView2Surface />` for adaptive WGC resolution selection. */
export type OverlayKind = 'modal' | 'popover';

export interface OverlayRegistrationEntry {
  readonly id?: string;
  readonly kind: OverlayKind;
  readonly element: HTMLElement | null;
}

/** Exact viewport-space rounded rectangle and animation metadata of an intersecting popover surface (CSS px). */
export interface OverlayCutoutRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly radius: number;
  readonly borderRadius: number;
  readonly transformOrigin: string;
  readonly animating: boolean;
  /**
   * The overlay element itself when it opted into JS origin bloom (`data-motion-bloom="true"`), so the
   * cutout mirror can follow its rendered motion via {@link sampleOverlayBloomFrame}; otherwise `null`.
   */
  readonly bloomSource: HTMLElement | null;
}

/** Opt-in marker: the overlay animates through `animateOriginBloom` instead of CSS keyframes. */
export const MOTION_BLOOM_ATTR = 'data-motion-bloom';

/** Rendered motion of a JS-bloomed overlay, read from the element's live inline/computed styles. */
export interface OverlayBloomFrame {
  /** Uniform `scale(s)` of the rendered transform, or `'none'` at rest. */
  readonly transform: string;
  readonly opacity: string;
  readonly transformOrigin: string;
}

export function isMotionBloomElement(el: HTMLElement): boolean {
  return el.getAttribute(MOTION_BLOOM_ATTR) === 'true';
}

function readActualTransformOrigin(el: HTMLElement): string {
  const inline = el.style.transformOrigin?.trim();
  if (inline) return inline;
  if (typeof getComputedStyle === 'function') {
    const computed = getComputedStyle(el).transformOrigin?.trim();
    if (computed) return computed;
  }
  return '';
}

function toUniformScale(raw: string): string {
  const value = raw.trim();
  if (!value || value === 'none') return 'none';
  const matrix = /^matrix\(([^)]+)\)$/.exec(value);
  if (matrix?.[1]) {
    const scale = Number.parseFloat(matrix[1].split(',')[0] ?? '');
    if (Number.isFinite(scale)) return scale === 1 ? 'none' : `scale(${scale})`;
  }
  const scale = /^scale\(\s*([-\d.e]+)\s*\)$/.exec(value);
  if (scale?.[1]) {
    const parsed = Number.parseFloat(scale[1]);
    if (Number.isFinite(parsed)) return parsed === 1 ? 'none' : `scale(${parsed})`;
  }
  return value;
}

/**
 * Samples the frame a JS origin bloom is rendering right now. WAAPI values surface only in computed style,
 * so computed wins over inline; reading the same element keeps the mirror on the bloom's own timeline.
 */
export function sampleOverlayBloomFrame(el: HTMLElement): OverlayBloomFrame {
  const computed = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const rawTransform = computed?.transform?.trim() || el.style.transform || 'none';
  const rawOpacity = computed?.opacity?.trim() || el.style.opacity || '1';
  return {
    transform: toUniformScale(rawTransform),
    opacity: rawOpacity,
    transformOrigin: readActualTransformOrigin(el) || readTransformOrigin(el),
  };
}

export interface SurfaceIntersectionState {
  readonly active: boolean;
  readonly mode: OverlayKind | null;
  readonly intersectingIds: ReadonlySet<string>;
  readonly cutouts: readonly OverlayCutoutRect[];
}

interface InternalOverlay {
  readonly id: string;
  readonly kind: OverlayKind;
  readonly element: HTMLElement | null;
}

let overlaySeq = 1;
const overlays = new Map<string, InternalOverlay>();
const surfaces = new Map<string, () => DOMRectReadOnly | null>();
const pendingSurfaces = new Set<string>();
const taggedElements = new Set<HTMLElement>();
const pendingElements = new Set<HTMLElement>();
const [overlayVersion, setOverlayVersion] = createSignal(0, EXTERNAL_STORE_SIGNAL);

function bumpOverlayVersion(): void {
  setOverlayVersion((value) => (value + 1) % 1_000_000);
}

function readBorderRadiusPx(el: HTMLElement): number {
  if (typeof getComputedStyle !== 'function') return 0;
  const raw = getComputedStyle(el).borderTopLeftRadius;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function readTransformOrigin(el: HTMLElement): string {
  const placement = el.getAttribute('data-placement');
  const align = el.getAttribute('data-align');
  if (placement === 'up' && align === 'end') return 'bottom right';
  if (placement === 'up' && align === 'start') return 'bottom left';
  if (placement === 'down' && align === 'end') return 'top right';
  if (placement === 'down' && align === 'start') return 'top left';
  // `placement="left"` blooms from the edge facing the anchor: the panel's right edge normally,
  // its left edge when `PopoverPortal` flipped it to the anchor's right (`data-flipped="true"`).
  if (placement === 'left') {
    return el.getAttribute('data-flipped') === 'true' ? 'center left' : 'center right';
  }
  if (typeof getComputedStyle === 'function') {
    const computed = getComputedStyle(el).transformOrigin?.trim();
    if (computed) return computed;
  }
  return 'top left';
}

function readAnimatingState(el: HTMLElement): boolean {
  if (
    el.getAttribute('data-exiting') === 'true' ||
    el.getAttribute('data-webview-pending') === 'true'
  ) {
    return true;
  }
  if (typeof el.getAnimations === 'function') {
    try {
      return el.getAnimations().some((anim) => anim.playState === 'running');
    } catch {
      return false;
    }
  }
  return el.getAttribute(MOTION_BLOOM_ATTR) === 'true';
}

function rectFromElement(el: HTMLElement): OverlayCutoutRect | null {
  if (!el.isConnected) return null;
  const radius = readBorderRadiusPx(el);
  const bloomSource = isMotionBloomElement(el) ? el : null;
  const transformOrigin = bloomSource
    ? readActualTransformOrigin(el) || readTransformOrigin(el)
    : readTransformOrigin(el);
  const animating = readAnimatingState(el);
  // Fixed portaled surfaces set exact integer inline `left`/`top` px; reading those with
  // `offsetWidth`/`offsetHeight` yields the exact resting box immune to open bloom/unfold transforms.
  const styleLeft = el.style.left;
  const styleTop = el.style.top;
  if (styleLeft.endsWith('px') && styleTop.endsWith('px')) {
    const parsedLeft = Number.parseFloat(styleLeft);
    const parsedTop = Number.parseFloat(styleTop);
    const ow = el.offsetWidth;
    const oh = el.offsetHeight;
    if (Number.isFinite(parsedLeft) && Number.isFinite(parsedTop) && ow > 0 && oh > 0) {
      return {
        left: parsedLeft,
        top: parsedTop,
        right: parsedLeft + ow,
        bottom: parsedTop + oh,
        radius,
        borderRadius: radius,
        transformOrigin,
        animating,
        bloomSource,
      };
    }
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) {
    return null;
  }
  const layoutW = Math.max(rect.width, el.offsetWidth);
  const layoutH = Math.max(rect.height, el.offsetHeight);
  return {
    left: Math.min(rect.left, rect.right - layoutW),
    right: Math.max(rect.right, rect.left + layoutW),
    top: Math.min(rect.top, rect.bottom - layoutH),
    bottom: Math.max(rect.bottom, rect.top + layoutH),
    radius,
    borderRadius: radius,
    transformOrigin,
    animating,
    bloomSource,
  };
}

function rectsIntersect(
  a: { left: number; top: number; right: number; bottom: number },
  b: DOMRectReadOnly,
  marginPx = 0,
): boolean {
  return (
    a.left - marginPx < b.right &&
    a.right + marginPx > b.left &&
    a.top - marginPx < b.bottom &&
    a.bottom + marginPx > b.top
  );
}

/**
 * Syncs `data-webview-intersecting="true"` and `data-webview-pending="true"` on un-dimmed
 * popovers intersecting live `<WebView2Surface />` slots, keeping borders aligned (`var(--ura-border-subtle)`)
 * and holding newly opened popovers invisible until Frame 0 is painted underneath.
 */
function syncIntersectingAttributes(): void {
  const nextIntersecting = new Set<HTMLElement>();
  const nextPending = new Set<HTMLElement>();

  if (surfaces.size > 0) {
    const activeSurfaces: Array<{ id: string; rect: DOMRectReadOnly }> = [];
    for (const [id, getRect] of surfaces.entries()) {
      const rect = getRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        activeSurfaces.push({ id, rect });
      }
    }

    if (activeSurfaces.length > 0) {
      for (const entry of overlays.values()) {
        if (entry.kind !== 'popover' || !entry.element) continue;
        const box = rectFromElement(entry.element);
        if (!box) continue;
        let touchesAny = false;
        let touchesPending = false;
        for (const s of activeSurfaces) {
          if (rectsIntersect(box, s.rect, 1)) {
            touchesAny = true;
            if (pendingSurfaces.has(s.id)) {
              touchesPending = true;
            }
          }
        }
        if (touchesAny) {
          nextIntersecting.add(entry.element);
        }
        if (touchesPending) {
          nextPending.add(entry.element);
        }
      }
    }
  }

  for (const prevEl of Array.from(taggedElements)) {
    if (!nextIntersecting.has(prevEl)) {
      prevEl.removeAttribute('data-webview-intersecting');
      taggedElements.delete(prevEl);
    }
  }
  for (const nextEl of nextIntersecting) {
    if (!taggedElements.has(nextEl)) {
      nextEl.setAttribute('data-webview-intersecting', 'true');
      taggedElements.add(nextEl);
    }
  }

  for (const prevPending of Array.from(pendingElements)) {
    if (!nextPending.has(prevPending)) {
      prevPending.removeAttribute('data-webview-pending');
      pendingElements.delete(prevPending);
    }
  }
  for (const nextPend of nextPending) {
    if (!pendingElements.has(nextPend)) {
      nextPend.setAttribute('data-webview-pending', 'true');
      pendingElements.add(nextPend);
    }
  }
}

/**
 * @primitive OverlayBoundsRegistry
 * @invariants
 * - Domain-free reactive coordinator tracking full-screen `'modal'` and un-dimmed `'popover'` overlay bounds against mounted `<WebView2Surface />` slots.
 * - Reports post-Floating-UI resting bounds alongside computed `borderRadius`, `transformOrigin`, and active `animating` state so `<WebView2Surface />` can apply `1px`-inward-inset rounded cutouts (`overflow: hidden`) and synchronized `--ura-ease-spring-soft` scale/opacity transitions without corner bleed.
 * - Overlays opting into JS origin bloom (`data-motion-bloom="true"`) report their actual inline/computed `transformOrigin` before the placement fallback and expose `bloomSource`, so `<WebView2Surface />` mirrors the bloom's rendered frame via `sampleOverlayBloomFrame` instead of running its own timeline; bounds stay the resting rect for native registration.
 * - Maintains `data-webview-intersecting="true"` (`box-shadow: none`, `var(--ura-border-subtle)`) and `data-webview-pending="true"` during initial Frame 0 handoff so intersecting popovers open already blurred at `24px` from frame 1.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `<WebView2Surface />`, `<ModalHost />`, `<ModalShell />`, `<GlassPopover />`, `<GlassMenu />`, `<Select />`, `<Menu />`
 */
export function registerOverlayBounds(entry: OverlayRegistrationEntry): () => void {
  const id = entry.id ?? `overlay-${overlaySeq++}`;
  overlays.set(id, { id, kind: entry.kind, element: entry.element });
  syncIntersectingAttributes();
  bumpOverlayVersion();
  return () => {
    const existing = overlays.get(id);
    overlays.delete(id);
    if (existing?.element) {
      if (taggedElements.has(existing.element)) {
        existing.element.removeAttribute('data-webview-intersecting');
        taggedElements.delete(existing.element);
      }
      if (pendingElements.has(existing.element)) {
        existing.element.removeAttribute('data-webview-pending');
        pendingElements.delete(existing.element);
      }
    }
    syncIntersectingAttributes();
    bumpOverlayVersion();
  };
}

/** Registers a mounted `<WebView2Surface />` slot rectangle provider for attribute & intersection sync. */
export function registerSurfaceBounds(
  surfaceId: string,
  getRect: () => DOMRectReadOnly | null,
): () => void {
  surfaces.set(surfaceId, getRect);
  syncIntersectingAttributes();
  bumpOverlayVersion();
  return () => {
    surfaces.delete(surfaceId);
    pendingSurfaces.delete(surfaceId);
    syncIntersectingAttributes();
    bumpOverlayVersion();
  };
}

/** Marks whether a `<WebView2Surface />` is preparing Frame 0 for an intersecting overlay swap. */
export function setSurfacePending(surfaceId: string, pending: boolean): void {
  const changed = pending ? !pendingSurfaces.has(surfaceId) : pendingSurfaces.has(surfaceId);
  if (!changed) return;
  if (pending) {
    pendingSurfaces.add(surfaceId);
  } else {
    pendingSurfaces.delete(surfaceId);
  }
  syncIntersectingAttributes();
}

/** Triggers immediate re-evaluation of intersections and surface attributes after reflow/clamp. */
export function notifyOverlayBoundsChanged(): void {
  syncIntersectingAttributes();
  bumpOverlayVersion();
}

/**
 * Reactively evaluates whether any registered `'modal'` or intersecting `'popover'`
 * covers `surfaceRect`. Full-screen `'modal'` overlays take precedence over `'popover'`.
 */
export function getSurfaceIntersection(
  surfaceRect: DOMRectReadOnly | null,
  marginPx = 0,
): SurfaceIntersectionState {
  overlayVersion();
  const intersectingIds = new Set<string>();
  const cutouts: OverlayCutoutRect[] = [];
  let hasModal = false;

  const hasValidRect = Boolean(surfaceRect && (surfaceRect.width > 0 || surfaceRect.height > 0));

  for (const entry of overlays.values()) {
    if (entry.kind === 'modal') {
      if (entry.element) {
        const box = rectFromElement(entry.element);
        if (!box || !hasValidRect || (surfaceRect && rectsIntersect(box, surfaceRect, marginPx))) {
          hasModal = true;
          intersectingIds.add(entry.id);
        }
      } else {
        hasModal = true;
        intersectingIds.add(entry.id);
      }
      continue;
    }

    if (!entry.element || !hasValidRect || !surfaceRect) continue;
    const box = rectFromElement(entry.element);
    if (!box) continue;
    if (rectsIntersect(box, surfaceRect, marginPx)) {
      intersectingIds.add(entry.id);
      cutouts.push(box);
    }
  }

  if (hasModal) {
    return { active: true, mode: 'modal', intersectingIds, cutouts };
  }
  if (intersectingIds.size > 0) {
    return { active: true, mode: 'popover', intersectingIds, cutouts };
  }
  return { active: false, mode: null, intersectingIds, cutouts };
}

/** Clears registry state (intended strictly for unit test isolation). */
export function resetOverlayBoundsRegistry(): void {
  overlays.clear();
  surfaces.clear();
  pendingSurfaces.clear();
  for (const el of taggedElements) {
    el.removeAttribute('data-webview-intersecting');
  }
  taggedElements.clear();
  for (const el of pendingElements) {
    el.removeAttribute('data-webview-pending');
  }
  pendingElements.clear();
  bumpOverlayVersion();
}
