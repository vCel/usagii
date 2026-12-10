import { createEffect, createSignal, getOwner, onCleanup } from 'solid-js';
import {
  canAnimate,
  isInstantMotion,
  LAYOUT_MOTION_END_EVENT,
  layoutMotionCount,
  type MotionHandle,
  motionAnimate,
} from './animate';
import type { SpringPresetName } from './springs';

/** Context handed to presence enter hooks. */
export interface PresenceEnterContext {
  /** Size of the exit ghost this enter interrupted (re-open mid-close), so the enter continues from it. */
  readonly interruptedRect: DOMRect | null;
}

/** Context handed to presence exit hooks. */
export interface PresenceExitContext {
  /**
   * The element's box measured while it was still laid out, before Solid removed it. Use this, not the ghost's
   * own rect: by the time the ghost is measured, siblings may already have reflowed around the removal
   * (e.g. Main Chat's flex-grow switching back to 1), which would make the exit start with a jump.
   */
  readonly rect: DOMRect;
}

/** Hooks for {@link createPresence}. */
export interface PresenceOptions {
  /** Runs once the element is mounted and laid out. */
  readonly enter?: (el: HTMLElement, ctx: PresenceEnterContext) => MotionHandle | undefined;
  /** Runs on a static clone ("ghost") left in the element's place after Solid unmounts it. */
  readonly exit?: (ghost: HTMLElement, ctx: PresenceExitContext) => MotionHandle | undefined;
  /** Animate the first mount after app boot too (default `false`: panels restored at startup just appear). */
  readonly appear?: boolean;
  /** Runs synchronously while the element renders, only when an enter animation will run. */
  readonly willEnter?: (el: HTMLElement) => void;
  /** Runs after the enter animation ends (or immediately if it didn't start); paired with `willEnter`. */
  readonly didEnter?: (el: HTMLElement) => void;
}

/** Motion could run once `el` is connected (WAAPI present, instant motion off). */
function motionPossible(el: HTMLElement): boolean {
  return typeof el.animate === 'function' && !isInstantMotion();
}

let booting = true;
if (typeof requestAnimationFrame === 'function') {
  requestAnimationFrame(() => requestAnimationFrame(() => (booting = false)));
} else {
  booting = false;
}

/** Root attributes that identify live hosts; stripped from ghosts so queries never resolve to one. */
function sanitizeGhost(ghost: HTMLElement): void {
  // Nested presences clean up first and may have left their own ghosts inside this subtree.
  for (const nested of ghost.querySelectorAll('[data-motion-ghost]')) nested.remove();
  for (const attr of [...ghost.attributes]) {
    if (attr.name.startsWith('data-') || attr.name === 'id') ghost.removeAttribute(attr.name);
  }
  for (const node of ghost.querySelectorAll('[id]')) node.removeAttribute('id');
  ghost.setAttribute('data-motion-ghost', 'true');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.setAttribute('inert', '');
  ghost.style.pointerEvents = 'none';
}

interface ScrollMark {
  readonly index: number;
  readonly top: number;
  readonly left: number;
}

function collectScroll(root: HTMLElement): ScrollMark[] {
  const marks: ScrollMark[] = [];
  const all = root.querySelectorAll<HTMLElement>('*');
  for (let i = 0; i < all.length; i++) {
    const node = all[i];
    if (node && (node.scrollTop !== 0 || node.scrollLeft !== 0)) {
      marks.push({ index: i, top: node.scrollTop, left: node.scrollLeft });
    }
  }
  return marks;
}

function applyScroll(root: HTMLElement, marks: readonly ScrollMark[]): void {
  if (marks.length === 0) return;
  const all = root.querySelectorAll<HTMLElement>('*');
  for (const mark of marks) {
    const node = all[mark.index];
    if (node) {
      node.scrollTop = mark.top;
      node.scrollLeft = mark.left;
    }
  }
}

/**
 * @primitive createPresence
 * @invariants
 * - Returns a `ref` callback; put it on the root element inside a `<Show>` to get enter/exit motion without
 *   changing how the host mounts (content still unmounts immediately — no stale props, no live native views).
 * - Exit runs on an inert, id-less, `data-*`-less clone left in place for the duration of the animation.
 * - Re-opening while a ghost is still leaving removes it and hands its rect to `enter` (continuous motion).
 * - Skips everything when reduced motion is on or WAAPI is missing (tests).
 * @consumers `SecondaryDrawerHost`, `RightSplitHost`, `BottomDrawerHost`, `GlassPopover`
 */
export function createPresence(options: PresenceOptions): (el: HTMLElement) => void {
  let ghost: HTMLElement | null = null;
  let exitHandle: MotionHandle | undefined;

  const killGhost = (): DOMRect | null => {
    if (!ghost) return null;
    const rect = ghost.isConnected ? ghost.getBoundingClientRect() : null;
    exitHandle?.stop();
    exitHandle = undefined;
    ghost.remove();
    ghost = null;
    return rect;
  };

  interface PendingMount {
    readonly el: HTMLElement;
    readonly entering: boolean;
    readonly didEnter: () => void;
  }

  const hasOwner = getOwner() !== null;
  const [mounted, setMounted] = createSignal<PendingMount | null>(null);
  let fallbackCleanup: (() => void) | undefined;

  const attachElement = (mount: PendingMount): (() => void) => {
    const { el, entering, didEnter } = mount;
    let enterHandle: MotionHandle | undefined;
    let cleanedUp = false;

    const interruptedRect = killGhost();
    if (!entering || !options.enter) {
      didEnter();
    } else {
      enterHandle = canAnimate(el) ? options.enter(el, { interruptedRect }) : undefined;
      if (!enterHandle) didEnter();
      else void enterHandle.finished.then(didEnter);
    }

    // Last painted box: the exit starts from what the user saw, even if siblings already reflowed this update.
    let paintedRect: DOMRect | null = el.isConnected ? el.getBoundingClientRect() : null;
    const resizeObserver =
      options.exit && typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (el.isConnected) paintedRect = el.getBoundingClientRect();
          })
        : null;
    resizeObserver?.observe(el);

    const runExitForRemoval = (parent: Node, prev: Node | null, next: Node | null): void => {
      if (cleanedUp) return;
      cleanedUp = true;
      resizeObserver?.disconnect();
      removalObserver?.disconnect();
      didEnter();
      killGhost();
      if (!options.exit || !motionPossible(el) || !parent.isConnected) {
        enterHandle?.stop();
        return;
      }
      const rect =
        enterHandle && !enterHandle.completed()
          ? (paintedRect ?? el.getBoundingClientRect())
          : (paintedRect ?? el.getBoundingClientRect());
      enterHandle?.stop();
      const scroll = collectScroll(el);
      const clone = el.cloneNode(true) as HTMLElement;
      sanitizeGhost(clone);
      if (prev?.parentNode === parent) parent.insertBefore(clone, prev.nextSibling);
      else if (next?.parentNode === parent) parent.insertBefore(clone, next);
      else if (parent.isConnected) parent.appendChild(clone);
      else return;
      ghost = clone;
      applyScroll(clone, scroll);
      const handle = options.exit?.(clone, { rect });
      exitHandle = handle;
      const done = (): void => {
        if (ghost === clone) {
          ghost = null;
          exitHandle = undefined;
        }
        clone.remove();
      };
      if (handle) void handle.finished.then(done);
      else done();
    };

    const parent = el.parentNode;
    const removalObserver =
      options.exit && parent && typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            for (const record of records) {
              for (const removed of record.removedNodes) {
                if (removed === el) {
                  runExitForRemoval(parent, record.previousSibling, record.nextSibling);
                  return;
                }
              }
            }
          })
        : null;
    if (removalObserver && parent) {
      removalObserver.observe(parent, { childList: true });
    }

    return () => {
      if (cleanedUp) return;
      cleanedUp = true;
      resizeObserver?.disconnect();
      removalObserver?.disconnect();
      didEnter();
      enterHandle?.stop();
      killGhost();
    };
  };

  if (hasOwner) {
    createEffect(
      () => mounted(),
      (mount) => {
        if (!mount) return undefined;
        return attachElement(mount);
      },
    );
  }

  return (el: HTMLElement) => {
    // Decided synchronously at render time so `willEnter` can hold coordinated UI in the same batch.
    const entering =
      Boolean(options.enter) &&
      (!booting || Boolean(options.appear) || ghost !== null) &&
      motionPossible(el);
    // willEnter/didEnter are strictly paired: exactly one didEnter per willEnter, even if the element is torn
    // down before it ever mounted (rapid toggling), so coordinated holds can't leak.
    let enterPending = entering;
    const didEnter = (): void => {
      if (!enterPending) return;
      enterPending = false;
      options.didEnter?.(el);
    };
    if (entering) options.willEnter?.(el);
    const mount: PendingMount = { el, entering, didEnter };
    if (hasOwner) {
      setMounted(mount);
      return;
    }
    fallbackCleanup?.();
    fallbackCleanup = undefined;
    queueMicrotask(() => {
      if (el.isConnected) {
        fallbackCleanup = attachElement(mount);
      } else {
        didEnter();
      }
    });
  };
}

type Axis = 'width' | 'height';
type Anchor = 'start' | 'end';

/** Which edge of its parent `el` hugs along `axis` (a right/bottom panel anchors at `end`). */
export function edgeAnchor(el: HTMLElement, axis: Axis): Anchor {
  const parent = el.parentElement;
  if (!parent) return 'start';
  const r = el.getBoundingClientRect();
  const p = parent.getBoundingClientRect();
  const [start, end, pStart, pEnd] =
    axis === 'width' ? [r.left, r.right, p.left, p.right] : [r.top, r.bottom, p.top, p.bottom];
  return Math.abs(pEnd - end) < Math.abs(start - pStart) ? 'end' : 'start';
}

/**
 * Anchor that makes a docked panel *slide*: content rides the moving (inner) edge and is clipped at the
 * docked edge, so a right pane slides in from the right as one piece instead of being wiped open.
 */
export function slideAnchor(el: HTMLElement, axis: Axis): Anchor {
  return edgeAnchor(el, axis) === 'end' ? 'start' : 'end';
}

/**
 * Pins `el`'s children at their current size along `axis` and anchors them to `anchor`, so while `el`
 * grows/shrinks its content stays rigid (no reflow) and is clipped on the other side. Returns a function
 * that restores every touched inline style.
 */
export function anchorContent(el: HTMLElement, axis: Axis, anchor: Anchor): () => void {
  const saved: [HTMLElement, string, string][] = [];
  const set = (node: HTMLElement, prop: string, value: string): void => {
    saved.push([node, prop, node.style.getPropertyValue(prop)]);
    node.style.setProperty(prop, value);
  };
  const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null;
  const isFlex = style?.display.includes('flex') ?? false;
  const column = style?.flexDirection.startsWith('column') ?? false;
  const mainIsAxis = isFlex && (column ? axis === 'height' : axis === 'width');
  for (const child of el.children) {
    if (!(child instanceof HTMLElement) || child.hasAttribute('data-motion-ghost')) continue;
    const size = child.getBoundingClientRect()[axis];
    if (mainIsAxis) set(child, 'flex', `0 0 ${size}px`);
    else set(child, axis, `${size}px`);
    set(child, axis === 'width' ? 'min-width' : 'min-height', `${size}px`);
  }
  set(el, 'overflow', 'hidden');
  if (anchor === 'end' && isFlex) {
    set(el, mainIsAxis ? 'justify-content' : 'align-items', 'flex-end');
  }
  return () => {
    for (let i = saved.length - 1; i >= 0; i--) {
      const [node, prop, prev] = saved[i] as [HTMLElement, string, string];
      if (prev) node.style.setProperty(prop, prev);
      else node.style.removeProperty(prop);
    }
  };
}

interface StyleLease {
  count: number;
  readonly originals: Map<string, string>;
}

const styleLeases = new WeakMap<HTMLElement, StyleLease>();

/**
 * Sets inline styles on `node` on behalf of one animation. Overlapping animations (an exit interrupted by a
 * re-open, spammed toggles) share the element: the first lease captures the original values, every lease may
 * overwrite the current ones, and only the *last* release restores the originals. Without this an interrupted
 * animation's late cleanup "restores" a neighbour to its pre-animation state underneath a running one.
 */
export function leaseStyles(
  node: HTMLElement,
  values: Readonly<Record<string, string>>,
): () => void {
  let lease = styleLeases.get(node);
  if (!lease) {
    lease = { count: 0, originals: new Map() };
    styleLeases.set(node, lease);
  }
  const owned = lease;
  owned.count += 1;
  for (const [prop, value] of Object.entries(values)) {
    if (!owned.originals.has(prop)) owned.originals.set(prop, node.style.getPropertyValue(prop));
    node.style.setProperty(prop, value);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    owned.count -= 1;
    if (owned.count > 0) return;
    for (const [prop, original] of owned.originals) {
      if (original) node.style.setProperty(prop, original);
      else node.style.removeProperty(prop);
    }
    styleLeases.delete(node);
  };
}

/**
 * While `el` is pinned to an explicit size, its growing siblings must absorb all remaining space. Flexbox
 * only hands out `sum(flex-grow)` of the free space when that sum is < 1 (e.g. chat `flex-grow: 0.5` beside
 * a pinned pane leaves half the row empty), so scale sibling grow factors up to sum to 1, keeping ratios.
 * Returns a release function (leased: safe under overlapping animations).
 */
export function fillSiblingGrow(el: HTMLElement): () => void {
  const parent = el.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return () => {};
  const growers: [HTMLElement, number][] = [];
  let total = 0;
  for (const child of parent.children) {
    if (
      child === el ||
      !(child instanceof HTMLElement) ||
      child.hasAttribute('data-motion-ghost')
    ) {
      continue;
    }
    const grow = Number.parseFloat(getComputedStyle(child).flexGrow) || 0;
    if (grow > 0) {
      growers.push([child, grow]);
      total += grow;
    }
  }
  if (total <= 0 || total >= 1) return () => {};
  const releases = growers.map(([node, grow]) =>
    leaseStyles(node, { 'flex-grow': String(grow / total) }),
  );
  return () => {
    for (const release of releases) release();
  };
}

/**
 * Pins `el`'s single growing sibling to exactly the rest of the row (`100% − size − fixed siblings`) while `el`
 * is sized by `sizeExpr`. Unlike {@link fillSiblingGrow} this can't be undone by someone rewriting the sibling's
 * inline `flex-grow` mid-animation (Solid re-applies the chat/split ratio when a pane opens). Falls back to
 * `fillSiblingGrow` when there isn't exactly one grower. Leased: safe under overlapping animations.
 */
export function pinRemainder(el: HTMLElement, sizeExpr: string): () => void {
  const parent = el.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return () => {};
  const siblings = [...parent.children].filter(
    (child): child is HTMLElement =>
      child !== el && child instanceof HTMLElement && !child.hasAttribute('data-motion-ghost'),
  );
  const growers = siblings.filter(
    (child) => (Number.parseFloat(getComputedStyle(child).flexGrow) || 0) > 0,
  );
  const grower = growers[0];
  if (growers.length !== 1 || !grower) return fillSiblingGrow(el);
  const fixed = siblings
    .filter((child) => child !== grower)
    .reduce((sum, child) => sum + child.getBoundingClientRect().width, 0);
  const remainder = `max(0px, calc(100% - ${sizeExpr} - ${fixed}px))`;
  return leaseStyles(grower, { 'min-width': remainder, 'max-width': remainder });
}
/** Marks an element whose box clips content mid-animation; native overlays inside must hide if clipped. */
export const MOTION_CLIP_ATTR = 'data-motion-clip';

/** Main axis of `el`'s parent flex container. */
function parentAxis(el: HTMLElement): Axis {
  const parent = el.parentElement;
  if (!parent || typeof getComputedStyle !== 'function') return 'width';
  return getComputedStyle(parent).flexDirection.startsWith('column') ? 'height' : 'width';
}

/** Shared-variable reveal: see {@link FlexPresenceOptions.reveal}. */
export interface RevealVarOptions {
  /** Registered `<length>` custom property animated on the panel's parent, e.g. `--ura-right-pane-reveal`. */
  readonly varName: string;
  /** True from the moment an enter/exit is decided until it settles. */
  readonly onActiveChange?: (active: boolean) => void;
}

/** Options for {@link flexPresence}. */
export interface FlexPresenceOptions {
  /** Inline `flex-grow` Solid owns at rest (re-applied after enter). `undefined` = none (CSS owns it). */
  readonly inlineGrow?: () => number | undefined;
  /** Skip enter/exit (e.g. a column whose parent is itself animating). */
  readonly skip?: (el: HTMLElement) => boolean;
  readonly spring?: SpringPresetName;
  /**
   * Drive the panel's size through a custom property on its parent instead of its own box, so siblings
   * (e.g. a context panel sized `max(0, W - var)`) can choreograph against the same value. The panel
   * renders above its siblings while it moves.
   */
  readonly reveal?: RevealVarOptions;
}

export const PANE_OPEN_DURATION_MS = 525;
export const PANE_CLOSE_DURATION_MS = 325;
export const PANE_OPEN_EASE = [0.08, 0.96, 0.22, 1] as const;
export const PANE_CLOSE_EASE = [0.83, 0, 0.17, 1] as const;

/**
 * @primitive createDeferredAfterLayoutMotion
 * @invariants
 * - Defers heavy pane-body hydration until `LAYOUT_MOTION_END_EVENT` + 1 `requestAnimationFrame` so the final
 *   slide frame paints before heavy JS initializes.
 * - Cancels pending listener, rAF, and fallback timer immediately in `onCleanup` if closed mid-slide.
 * - Resolves synchronously when instant motion is active, WAAPI is absent (unit tests), or `layoutMotionCount() === 0`.
 * @consumers `<PaneContainer />`, `<BottomDrawerHost />`
 */
export function createDeferredAfterLayoutMotion(fallbackMs = PANE_OPEN_DURATION_MS + 60): {
  readonly ready: () => boolean;
  readonly wasDeferred: () => boolean;
} {
  const canDefer =
    !isInstantMotion() &&
    typeof document !== 'undefined' &&
    typeof HTMLElement !== 'undefined' &&
    typeof HTMLElement.prototype.animate === 'function';
  if (!canDefer) {
    return { ready: () => true, wasDeferred: () => false };
  }
  const [ready, setReady] = createSignal(false);
  const [wasDeferred, setWasDeferred] = createSignal(false);
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rafId: number | undefined;
  let listener: (() => void) | undefined;

  const clearPending = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    if (listener && typeof document !== 'undefined') {
      document.removeEventListener(LAYOUT_MOTION_END_EVENT, listener);
      listener = undefined;
    }
  };

  const finishImmediate = (): void => {
    if (disposed) return;
    clearPending();
    setReady(true);
  };

  const finishAfterPaint = (): void => {
    if (disposed) return;
    clearPending();
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(() => {
        rafId = undefined;
        if (!disposed) setReady(true);
      });
    } else {
      setReady(true);
    }
  };

  createEffect(
    () => undefined,
    () => {
      queueMicrotask(() => {
        if (disposed) return;
        if (layoutMotionCount() === 0) {
          finishImmediate();
          return;
        }
        setWasDeferred(true);
        listener = () => finishAfterPaint();
        document.addEventListener(LAYOUT_MOTION_END_EVENT, listener, { once: true });
        timer = setTimeout(finishAfterPaint, fallbackMs);
      });
    },
  );

  onCleanup(() => {
    disposed = true;
    clearPending();
  });

  return { ready, wasDeferred };
}

/**
 * Presence preset for a `flex-basis: 0` column sized by `flex-grow` (right split host, split columns).
 * Enter: the column glides from 0 to its resting size with content pinned to the edge it docks against
 * (`P4 · yui540 Whip-Slide`) while neighbours glide smoothly in sync via `--ura-right-pane-reveal` / `pinRemainder`.
 * Exit: its ghost glides back into that edge while siblings glide back to fill the space.
 */
export function flexPresence(opts: FlexPresenceOptions): (el: HTMLElement) => void {
  const reveal = opts.reveal;
  let lastTarget = 0;
  let enterInFlight = 0;
  let activeCount = 0;
  let notified = false;
  let scheduled = false;
  const heldEnters = new WeakSet<HTMLElement>();
  const hold = (delta: 1 | -1): void => {
    activeCount = Math.max(0, activeCount + delta);
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      const active = activeCount > 0;
      if (active === notified) return;
      notified = active;
      reveal?.onActiveChange?.(active);
    });
  };
  const restoreGrow = (node: HTMLElement): void => {
    const value = opts.inlineGrow?.();
    if (value === undefined) node.style.removeProperty('flex-grow');
    else node.style.flexGrow = String(value);
  };
  const lift = (node: HTMLElement): void => {
    node.style.position = 'relative';
    node.style.zIndex = '2';
  };
  return createPresence({
    willEnter: (el) => {
      if (!reveal || opts.skip?.(el)) return;
      heldEnters.add(el);
      hold(1);
    },
    didEnter: (el) => {
      if (heldEnters.delete(el)) hold(-1);
    },
    enter: (el, { interruptedRect }) => {
      if (opts.skip?.(el)) return;
      const axis = parentAxis(el);
      const measured = el.getBoundingClientRect()[axis];
      const target = interruptedRect && lastTarget > 0 ? lastTarget : measured;
      if (target <= 0) return;
      lastTarget = target;
      enterInFlight += 1;
      if (Math.abs(measured - target) > 0.5) el.style.flex = `0 0 ${target}px`;
      const from = interruptedRect ? Math.min(interruptedRect[axis], target) : 0;
      const unpin = anchorContent(el, axis, slideAnchor(el, axis));
      const unfill = reveal ? pinRemainder(el, `var(${reveal.varName})`) : fillSiblingGrow(el);
      el.setAttribute(MOTION_CLIP_ATTR, 'true');
      const finish = (node: HTMLElement): void => {
        enterInFlight = Math.max(0, enterInFlight - 1);
        unpin();
        unfill();
        node.removeAttribute(MOTION_CLIP_ATTR);
        node.style.removeProperty('flex');
        node.style.removeProperty('position');
        node.style.removeProperty('z-index');
        restoreGrow(node);
      };
      if (reveal && el.parentElement) {
        const stage = el.parentElement;
        el.style.flex = `0 0 var(${reveal.varName})`;
        lift(el);
        const handle = motionAnimate(
          stage,
          { [reveal.varName]: [`${from}px`, `${target}px`] },
          { duration: PANE_OPEN_DURATION_MS / 1000, ease: PANE_OPEN_EASE, layout: true },
        );
        void handle.finished.then(() => finish(el));
        return handle;
      }
      el.style.flex = `0 0 ${from}px`;
      const handle = motionAnimate(
        el,
        { flexBasis: [`${from}px`, `${target}px`] },
        {
          duration: PANE_OPEN_DURATION_MS / 1000,
          ease: PANE_OPEN_EASE,
          layout: true,
          settle: 'keep',
        },
      );
      void handle.finished.then(() => finish(el));
      return handle;
    },
    exit: (ghost, { rect }) => {
      if (opts.skip?.(ghost)) return;
      const axis = parentAxis(ghost);
      const size = rect[axis];
      if (size <= 0) return;
      if (enterInFlight === 0) lastTarget = size;
      ghost.style.flex = `0 0 ${size}px`;
      ghost.style.setProperty(axis === 'width' ? 'min-width' : 'min-height', '0px');
      anchorContent(ghost, axis, slideAnchor(ghost, axis));
      const unfill = reveal
        ? pinRemainder(ghost, `var(${reveal.varName})`)
        : fillSiblingGrow(ghost);
      ghost.style.setProperty(axis === 'width' ? 'min-width' : 'min-height', '0px');
      let handle: MotionHandle;
      if (reveal && ghost.parentElement) {
        hold(1);
        ghost.style.flex = `0 0 var(${reveal.varName})`;
        lift(ghost);
        handle = motionAnimate(
          ghost.parentElement,
          { [reveal.varName]: [`${size}px`, '0px'] },
          { duration: PANE_CLOSE_DURATION_MS / 1000, ease: PANE_CLOSE_EASE, layout: true },
        );
        void handle.finished.then(() => hold(-1));
      } else {
        ghost.style.flex = `0 0 ${size}px`;
        handle = motionAnimate(
          ghost,
          { flexBasis: [`${size}px`, '0px'] },
          {
            duration: PANE_CLOSE_DURATION_MS / 1000,
            ease: PANE_CLOSE_EASE,
            layout: true,
            settle: 'keep',
          },
        );
      }
      void handle.finished.then(unfill);
      return handle;
    },
  });
}

/** Number of live (non-ghost) siblings of `el` (inclusive) matching `selector`. */
export function liveSiblingCount(el: HTMLElement, selector: string): number {
  const parent = el.parentElement;
  if (!parent) return 0;
  let count = 0;
  for (const child of parent.children) {
    if (child.matches(selector) && !child.hasAttribute('data-motion-ghost')) count += 1;
  }
  return count;
}

/** Presence preset for floating/overlay surfaces: fade + small slide/scale, no layout change. */
export function fadePresence(
  from: { x?: number; y?: number; scale?: number } = { y: 6, scale: 0.98 },
  spring: SpringPresetName = 'soft',
): (el: HTMLElement) => void {
  const start = `translate(${from.x ?? 0}px, ${from.y ?? 0}px) scale(${from.scale ?? 1})`;
  return createPresence({
    enter: (el) => motionAnimate(el, { opacity: [0, 1], transform: [start, 'none'] }, { spring }),
    exit: (ghost) =>
      motionAnimate(
        ghost,
        { opacity: [1, 0], transform: ['none', start] },
        { duration: 0.14, ease: [0.7, 0, 0.84, 0], settle: 'keep' },
      ),
  });
}

/** Options for {@link sizePresence}. */
export interface SizePresenceOptions {
  readonly axis: Axis;
  readonly spring?: SpringPresetName;
  readonly appear?: boolean;
  /** Optional registered `<length>` custom property kept in lockstep with the sliding panel size. */
  readonly reveal?: {
    readonly varName: string;
    readonly target?: (el: HTMLElement) => HTMLElement | null;
  };
}

/**
 * Presence preset for a panel with an intrinsic CSS size (drawer width, drawer height): grows from 0 with its
 * content pinned to the edge it docks against (`P4 · yui540 Whip-Slide`), and its ghost glides back into that
 * edge on exit, so neighbouring flex content glides smoothly instead of jumping.
 */
export function sizePresence(opts: SizePresenceOptions): (el: HTMLElement) => void {
  const { axis, reveal } = opts;
  const minProp = axis === 'width' ? 'min-width' : 'min-height';
  return createPresence({
    appear: opts.appear,
    enter: (el, { interruptedRect }) => {
      const target = el.getBoundingClientRect()[axis];
      if (target <= 0) return;
      const from = interruptedRect ? Math.min(interruptedRect[axis], target) : 0;
      const unpin = anchorContent(el, axis, slideAnchor(el, axis));
      el.setAttribute(MOTION_CLIP_ATTR, 'true');
      el.style.setProperty(minProp, '0px');
      const revealHost = reveal ? (reveal.target?.(el) ?? el.parentElement) : null;
      const revealHandle =
        reveal && revealHost
          ? motionAnimate(
              revealHost,
              { [reveal.varName]: [`${from}px`, `${target}px`] },
              {
                duration: PANE_OPEN_DURATION_MS / 1000,
                ease: PANE_OPEN_EASE,
                settle: (node) => {
                  node.style.setProperty(reveal.varName, `${target}px`);
                },
              },
            )
          : undefined;
      const handle = motionAnimate(
        el,
        { [axis]: [from, target] },
        {
          duration: PANE_OPEN_DURATION_MS / 1000,
          ease: PANE_OPEN_EASE,
          layout: true,
          settle: (node) => {
            unpin();
            node.removeAttribute(MOTION_CLIP_ATTR);
            node.style.removeProperty(axis);
            node.style.removeProperty(minProp);
          },
        },
      );
      if (!revealHandle) return handle;
      return {
        finished: Promise.all([handle.finished, revealHandle.finished]).then(() => undefined),
        stop: () => {
          handle.stop();
          revealHandle.stop();
        },
        completed: () => handle.completed() && revealHandle.completed(),
      };
    },
    exit: (ghost, { rect }) => {
      const size = rect[axis];
      if (size <= 0) return;
      ghost.style.flexShrink = '0';
      ghost.style.flexGrow = '0';
      ghost.style.flexBasis = 'auto';
      ghost.style.setProperty(axis, `${size}px`);
      ghost.style.setProperty(minProp, '0px');
      anchorContent(ghost, axis, slideAnchor(ghost, axis));
      const revealHost = reveal ? (reveal.target?.(ghost) ?? ghost.parentElement) : null;
      const revealHandle =
        reveal && revealHost
          ? motionAnimate(
              revealHost,
              { [reveal.varName]: [`${size}px`, '0px'] },
              {
                duration: PANE_CLOSE_DURATION_MS / 1000,
                ease: PANE_CLOSE_EASE,
                settle: (node) => {
                  node.style.setProperty(reveal.varName, '0px');
                },
              },
            )
          : undefined;
      const handle = motionAnimate(
        ghost,
        { [axis]: [size, 0] },
        {
          duration: PANE_CLOSE_DURATION_MS / 1000,
          ease: PANE_CLOSE_EASE,
          layout: true,
          settle: 'keep',
        },
      );
      if (!revealHandle) return handle;
      return {
        finished: Promise.all([handle.finished, revealHandle.finished]).then(() => undefined),
        stop: () => {
          handle.stop();
          revealHandle.stop();
        },
        completed: () => handle.completed() && revealHandle.completed(),
      };
    },
  });
}
