import { createSignal, flush } from 'solid-js';
import {
  notifyOverlayBoundsChanged,
  registerOverlayBounds,
  resetOverlayBoundsRegistry,
} from '../overlay/OverlayBoundsRegistry';

let currentCount = 0;
let popoverCount = 0;
const popoverElements = new Map<HTMLElement, () => void>();
let unregisterGlobalModalOverlay: (() => void) | null = null;
const [activeOverlayCount, rawSetActiveOverlayCount] = createSignal(0);
const [activePopoverCount, rawSetActivePopoverCount] = createSignal(0);
const [popoverGeometryVersion, rawSetPopoverGeometryVersion] = createSignal(0);
const setActiveOverlayCount: typeof rawSetActiveOverlayCount = (next) =>
  flush(() => rawSetActiveOverlayCount(next));
const setActivePopoverCount: typeof rawSetActivePopoverCount = (next) =>
  flush(() => rawSetActivePopoverCount(next));
const setPopoverGeometryVersion: typeof rawSetPopoverGeometryVersion = (next) =>
  flush(() => rawSetPopoverGeometryVersion(next));
const listeners = new Set<(active: boolean) => void>();

export interface PopoverCutoutRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
}

const POPOVER_CORNER_RADIUS_PX = 14;

function bumpPopoverGeometry(): void {
  setPopoverGeometryVersion((value) => (value + 1) % 1_000_000);
}

/** Triggers reactive re-evaluation of overlapping popover geometry (e.g. after clamping/reflow). */
export function notifyPopoverGeometryChanged(): void {
  notifyOverlayBoundsChanged();
  bumpPopoverGeometry();
}

function notifyListeners(nextActive: boolean): void {
  for (const listener of listeners) {
    listener(nextActive);
  }
}

/**
 * Returns `true` when one or more `<ModalShell />` / `<ModalHost />` overlays are active.
 * Native `WebView2` browser panes subscribe to this state to snapshot/hide and prevent z-index clipping.
 */
export function isModalOverlayActive(): boolean {
  return activeOverlayCount() > 0;
}

/** Returns `true` when any floating menu or popover overlay is active. */
export function isPopoverOverlayActive(): boolean {
  return activePopoverCount() > 0;
}

/** Returns `true` when either a modal or a floating popover overlay is active. */
export function isAnyOverlayActive(): boolean {
  return activeOverlayCount() > 0 || activePopoverCount() > 0;
}

/**
 * Reference-counted coordinator signaling whether any modal overlay is currently covering the workspace.
 * Passing `true` increments the active modal count; `false` decrements (clamped at `0`).
 */
export function setModalOverlayActive(active: boolean): void {
  const prevActive = currentCount > 0;
  currentCount = active ? currentCount + 1 : Math.max(0, currentCount - 1);
  setActiveOverlayCount(currentCount);
  const nextActive = currentCount > 0;
  if (nextActive && !unregisterGlobalModalOverlay) {
    unregisterGlobalModalOverlay = registerOverlayBounds({
      id: '__modal_host__',
      kind: 'modal',
      element: null,
    });
  } else if (!nextActive && unregisterGlobalModalOverlay) {
    const cleanup = unregisterGlobalModalOverlay;
    unregisterGlobalModalOverlay = null;
    cleanup();
  }
  if (prevActive !== nextActive) {
    notifyListeners(nextActive);
  }
}

/**
 * Reference-counted coordinator signaling whether any floating popover/menu is open over the workspace.
 * Native `WebView2` browser panes hide while true so desktop HWND surfaces never clip over HTML popovers.
 */
export function setPopoverOverlayActive(active: boolean): void {
  popoverCount = active ? popoverCount + 1 : Math.max(0, popoverCount - 1);
  setActivePopoverCount(popoverCount);
  bumpPopoverGeometry();
}

/**
 * Registers a floating popover surface element for spatial overlap detection against
 * native HWND surfaces (such as WebView2 preview panes).
 */
export function registerPopoverOverlayElement(el: HTMLElement): () => void {
  if (!popoverElements.has(el)) {
    const unregisterOverlay = registerOverlayBounds({ kind: 'popover', element: el });
    popoverElements.set(el, unregisterOverlay);
    bumpPopoverGeometry();
  }
  return () => {
    const unregisterOverlay = popoverElements.get(el);
    if (unregisterOverlay) {
      popoverElements.delete(el);
      unregisterOverlay();
      bumpPopoverGeometry();
    }
  };
}

function computePopoverBounds(el: HTMLElement): {
  left: number;
  top: number;
  right: number;
  bottom: number;
} | null {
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
  };
}

/**
 * Returns `true` when any active floating popover lacks a registered DOM element
 * so native HWND surfaces conservatively hide until spatial cutouts can be computed.
 */
export function hasUntrackedPopoverOverlay(): boolean {
  popoverGeometryVersion();
  return activePopoverCount() > popoverElements.size;
}

/**
 * Computes logical-pixel rounded cutout rects for all active popovers overlapping `targetRect`,
 * enabling Win32 `RGN_DIFF` clipping so native WebView2 panes stay live and unfrozen beneath menus.
 */
export function getOverlappingPopoverCutouts(
  targetRect: DOMRectReadOnly | null,
  marginPx = 2,
): readonly PopoverCutoutRect[] {
  popoverGeometryVersion();
  if (!targetRect || (targetRect.width <= 0 && targetRect.height <= 0)) {
    return [];
  }
  const cutouts: PopoverCutoutRect[] = [];
  for (const el of popoverElements.keys()) {
    if (!el.isConnected) continue;
    const box = computePopoverBounds(el);
    if (!box) continue;
    const overlaps =
      box.left - marginPx < targetRect.right &&
      box.right + marginPx > targetRect.left &&
      box.top - marginPx < targetRect.bottom &&
      box.bottom + marginPx > targetRect.top;
    if (!overlaps) continue;
    cutouts.push({
      x: Math.round(box.left - marginPx),
      y: Math.round(box.top - marginPx),
      width: Math.max(1, Math.round(box.right - box.left + marginPx * 2)),
      height: Math.max(1, Math.round(box.bottom - box.top + marginPx * 2)),
      radius: POPOVER_CORNER_RADIUS_PX,
    });
  }
  return cutouts;
}

/**
 * Returns `true` when any active floating popover spatially overlaps `targetRect`
 * (or when an active popover lacks spatial bounds / `targetRect` has zero area).
 */
export function doesAnyPopoverOverlapRect(
  targetRect: DOMRectReadOnly | null,
  marginPx = 0,
): boolean {
  popoverGeometryVersion();
  if (popoverElements.size === 0) {
    return activePopoverCount() > 0;
  }
  if (!targetRect) return false;
  const targetZero = targetRect.width <= 0 && targetRect.height <= 0;
  for (const el of popoverElements.keys()) {
    if (!el.isConnected) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      if (targetZero) return true;
      continue;
    }
    if (targetZero) return true;
    const box = computePopoverBounds(el);
    if (!box) continue;
    const overlaps =
      box.left - marginPx < targetRect.right &&
      box.right + marginPx > targetRect.left &&
      box.top - marginPx < targetRect.bottom &&
      box.bottom + marginPx > targetRect.top;
    if (overlaps) return true;
  }
  return activePopoverCount() > popoverElements.size;
}

/** Subscribes to transitions in modal overlay visibility; returns an unsubscribe callback. */
export function subscribeModalOverlayActive(listener: (active: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Resets the reference counters (intended strictly for unit test isolation). */
export function resetModalOverlayState(): void {
  const wasActive = currentCount > 0;
  currentCount = 0;
  popoverCount = 0;
  for (const unregister of popoverElements.values()) {
    unregister();
  }
  popoverElements.clear();
  if (unregisterGlobalModalOverlay) {
    unregisterGlobalModalOverlay();
    unregisterGlobalModalOverlay = null;
  }
  resetOverlayBoundsRegistry();
  setActiveOverlayCount(0);
  setActivePopoverCount(0);
  bumpPopoverGeometry();
  if (wasActive) {
    notifyListeners(false);
  }
}
