import type { JSX } from '@solidjs/web';
import { Portal } from '@solidjs/web';
import {
  type Accessor,
  createEffect,
  createMemo,
  createRenderEffect,
  createSignal,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { animateOriginBloom, canAnimate, type SpringPresetName, stopMotion } from '../motion';
import { MOTION_BLOOM_ATTR, notifyOverlayBoundsChanged } from './OverlayBoundsRegistry';

/**
 * Retained open/exit state shared by a bloom consumer and its {@link PopoverPortal}.
 * Create it with {@link createPopoverBloom} and pass it as the portal's `bloom` prop.
 */
export interface PopoverBloom {
  /** Open, or closed with its exit bloom still running. Gate bridge registration and panel refs on this. */
  readonly present: Accessor<boolean>;
  /** Closed with its exit bloom still running (panel is inert, `data-exiting="true"`). */
  readonly exiting: Accessor<boolean>;
}

interface PopoverBloomDriver {
  beginExit(): number;
  finishExit(token: number): void;
}

const BLOOM_DRIVER_KEY = Symbol.for('ura.popoverBloomDriver');

interface PopoverBloomInternal extends PopoverBloom {
  [BLOOM_DRIVER_KEY]?: PopoverBloomDriver;
}

function getBloomDriver(bloom: PopoverBloom | undefined): PopoverBloomDriver | undefined {
  return (bloom as PopoverBloomInternal | undefined)?.[BLOOM_DRIVER_KEY];
}

/**
 * @primitive createPopoverBloom
 * @invariants
 * - `present` turns true with `open` and only turns false when the exit bloom of the latest close finishes;
 *   every toggle bumps a token so a stale exit never disposes a reopened surface.
 * - Pure state: the owning {@link PopoverPortal} runs the motion on its retained panel.
 * - Consumers that opt in must drop the legacy `data-origin-bloom` marker so CSS keyframes never double the
 *   WAAPI bloom.
 * @consumers `<GlassPopover />`; next: `<Menu />`, `<ComposerPopover />`, `<BrowserOverflowMenu />`
 */
export function createPopoverBloom(open: Accessor<boolean>): PopoverBloom {
  const [retained, setRetained] = createSignal(untrack(open));
  let token = 0;
  let initialized = false;
  createRenderEffect(open, (isOpen) => {
    if (!initialized) {
      initialized = true;
      return;
    }
    token += 1;
    if (isOpen) setRetained(true);
  });
  const present = (): boolean => open() || retained();
  const bloom: PopoverBloomInternal = { present, exiting: () => retained() && !open() };
  bloom[BLOOM_DRIVER_KEY] = {
    beginExit: () => token,
    finishExit: (exitToken) => {
      if (exitToken === token && !untrack(open)) setRetained(false);
    },
  };
  return bloom;
}

/** Props for {@link PopoverPortal}. */
export interface PopoverPortalProps {
  readonly open: boolean;
  readonly mount?: Element | ShadowRoot;
  readonly anchorEl?: () => HTMLElement | undefined;
  readonly panelEl?: () => HTMLElement | undefined;
  /**
   * `'down'` / `'up'` flip vertically to the roomier side. `'left'` places the panel beside the
   * anchor's left edge, vertically centred on it, and flips to the anchor's right edge
   * (`data-flipped="true"`) only when the left side cannot fit the panel and the right side is roomier.
   */
  readonly placement?: 'down' | 'up' | 'left';
  readonly align?: 'start' | 'center' | 'end';
  readonly matchAnchorWidth?: boolean;
  /** Optional upper bound on panel width (px), still clamped to the viewport width. */
  readonly maxWidthPx?: number;
  readonly offsetPx?: number;
  /**
   * Opt-in retained origin bloom: the portal stays mounted while `panelEl` blooms out, reversing on the same
   * element when reopened mid-exit. Omitted keeps the immediate mount/unmount behaviour.
   */
  readonly bloom?: PopoverBloom;
  /** Optional spring preset for the open bloom (defaults to `'popover'`). */
  readonly bloomSpring?: SpringPresetName;
  readonly children: JSX.Element;
}

const authoredPointerEvents = new WeakMap<HTMLElement, string>();

function setBloomExiting(panel: HTMLElement, exiting: boolean): void {
  if (exiting) {
    if (!authoredPointerEvents.has(panel)) {
      authoredPointerEvents.set(panel, panel.style.getPropertyValue('pointer-events'));
    }
    panel.setAttribute('inert', '');
    panel.setAttribute('data-exiting', 'true');
    panel.style.setProperty('pointer-events', 'none');
    return;
  }
  if (!authoredPointerEvents.has(panel)) return;
  const authored = authoredPointerEvents.get(panel) ?? '';
  authoredPointerEvents.delete(panel);
  panel.removeAttribute('inert');
  panel.removeAttribute('data-exiting');
  if (authored) panel.style.setProperty('pointer-events', authored);
  else panel.style.removeProperty('pointer-events');
}

const VIEWPORT_MARGIN_PX = 8;
const DEFAULT_OFFSET_PX = 8;

function resolvePortalMount(
  explicitMount: Node | undefined,
  originEl: HTMLElement | undefined,
): Node | undefined {
  if (explicitMount) return explicitMount;
  if (typeof document === 'undefined') return undefined;
  if (originEl?.isConnected) {
    const modalHost = originEl.closest('[data-modal-host="true"]');
    if (modalHost) {
      return modalHost;
    }
    let cursor: HTMLElement | null = originEl;
    while (cursor?.parentElement && cursor.parentElement !== document.body) {
      cursor = cursor.parentElement;
    }
    if (cursor && cursor.parentElement === document.body && cursor.id !== 'root') {
      return cursor;
    }
  }
  return document.body;
}

/**
 * Syncs floating viewport position (`fixed`) for an open portaled surface without altering
 * parent scroll heights, then notifies `OverlayBoundsRegistry` on a post-position rAF.
 */
function syncAnchoredPopoverPosition(
  anchor: HTMLElement | undefined,
  panel: HTMLElement,
  opts: {
    readonly placement: 'down' | 'up' | 'left';
    readonly align: 'start' | 'center' | 'end';
    readonly matchAnchorWidth: boolean;
    readonly maxWidthPx?: number;
    readonly offsetPx: number;
  },
): void {
  if (typeof window === 'undefined' || !anchor || !anchor.isConnected || !panel.isConnected) {
    return;
  }
  const anchorRect = anchor.getBoundingClientRect();
  if (anchorRect.width <= 0 && anchorRect.height <= 0) {
    return;
  }

  panel.style.maxHeight = '';
  const viewportMaxW = Math.max(120, Math.floor(window.innerWidth - VIEWPORT_MARGIN_PX * 2));
  const effectiveMaxW =
    opts.maxWidthPx !== undefined
      ? Math.max(120, Math.min(opts.maxWidthPx, viewportMaxW))
      : viewportMaxW;
  panel.style.maxWidth = `${effectiveMaxW}px`;
  if (opts.matchAnchorWidth) {
    panel.style.minWidth = `${Math.round(anchorRect.width)}px`;
  } else {
    panel.style.minWidth = '';
  }

  const panelRect = panel.getBoundingClientRect();
  const panelW = Math.max(panelRect.width, panel.offsetWidth);
  const panelH = Math.max(panelRect.height, panel.offsetHeight);

  if (opts.placement === 'left') {
    const spaceLeft = anchorRect.left - opts.offsetPx - VIEWPORT_MARGIN_PX;
    const spaceRight = window.innerWidth - VIEWPORT_MARGIN_PX - (anchorRect.right + opts.offsetPx);
    const placeOnLeft = panelW <= spaceLeft || spaceLeft >= spaceRight;
    const availableH = Math.max(120, Math.floor(window.innerHeight - VIEWPORT_MARGIN_PX * 2));
    if (panelH > availableH) {
      panel.style.maxHeight = `${availableH}px`;
    }
    const clampedH = Math.min(panelH, availableH);
    const anchorCenterY = anchorRect.top + anchorRect.height / 2;
    const top = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(
        Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - VIEWPORT_MARGIN_PX - clampedH),
        anchorCenterY - clampedH / 2,
      ),
    );
    const rawLeft = placeOnLeft
      ? anchorRect.left - opts.offsetPx - panelW
      : anchorRect.right + opts.offsetPx;
    const left = Math.max(
      VIEWPORT_MARGIN_PX,
      Math.min(
        Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - VIEWPORT_MARGIN_PX - panelW),
        rawLeft,
      ),
    );
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    const originX = placeOnLeft ? Math.round(panelW) : 0;
    const originY = Math.max(0, Math.min(clampedH, Math.round(anchorCenterY - top)));
    panel.style.transformOrigin = `${originX}px ${originY}px`;
    panel.setAttribute('data-placement', 'left');
    panel.setAttribute('data-align', opts.align);
    // `data-flipped="true"` marks a left-placed panel that fell to the anchor's right edge for lack
    // of room; `OverlayBoundsRegistry` reads it to pick the matching `center left` origin.
    if (placeOnLeft) panel.removeAttribute('data-flipped');
    else panel.setAttribute('data-flipped', 'true');
    return;
  }
  panel.removeAttribute('data-flipped');

  const spaceBelow = window.innerHeight - VIEWPORT_MARGIN_PX - (anchorRect.bottom + opts.offsetPx);
  const spaceAbove = anchorRect.top - opts.offsetPx - VIEWPORT_MARGIN_PX;

  let effectivePlacement: 'down' | 'up' = opts.placement;
  if (opts.placement === 'down' && panelH > spaceBelow && spaceAbove > spaceBelow) {
    effectivePlacement = 'up';
  } else if (opts.placement === 'up' && panelH > spaceAbove && spaceBelow > spaceAbove) {
    effectivePlacement = 'down';
  }

  const availableH = Math.max(
    120,
    Math.floor(effectivePlacement === 'down' ? spaceBelow : spaceAbove),
  );
  if (panelH > availableH) {
    panel.style.maxHeight = `${availableH}px`;
  }
  const clampedH = Math.min(panelH, availableH);

  let top =
    effectivePlacement === 'down'
      ? anchorRect.bottom + opts.offsetPx
      : anchorRect.top - opts.offsetPx - clampedH;
  top = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - VIEWPORT_MARGIN_PX - clampedH), top),
  );

  let left =
    opts.align === 'end'
      ? anchorRect.right - panelW
      : opts.align === 'center'
        ? anchorRect.left + (anchorRect.width - panelW) / 2
        : anchorRect.left;
  left = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(Math.max(VIEWPORT_MARGIN_PX, window.innerWidth - VIEWPORT_MARGIN_PX - panelW), left),
  );

  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
  const originX = Math.max(
    0,
    Math.min(panelW, Math.round(anchorRect.left + anchorRect.width / 2 - left)),
  );
  const originY = effectivePlacement === 'up' ? Math.round(clampedH) : 0;
  panel.style.transformOrigin = `${originX}px ${originY}px`;
  panel.setAttribute('data-placement', effectivePlacement);
  panel.setAttribute('data-align', opts.align);
}

/**
 * @primitive PopoverPortal
 * @invariants
 * - Mounts floating popover, menu, and listbox surfaces into a zero-reflow fixed portal layer (`position: fixed; inset: 0; pointer-events: none; z-index: 50`) on `document.body` (or the enclosing `[data-modal-host="true"]` when opened inside a modal dialog, or isolated test root under `document.body`) so tall menus never alter parent scroll heights, shift toolbars, or lose pointer events (`pointer-events: auto` on surface).
 * - Positions surfaces in fixed viewport coordinates from `anchorEl`, flips cleanly to avoid clipping, observes size/layout via `ResizeObserver` + post-position `requestAnimationFrame`, and reports final rects to `OverlayBoundsRegistry`.
 * - `placement="left"` sits `offsetPx` left of the anchor, vertically centred and viewport-clamped, with its
 *   transform origin on the edge facing the anchor; it flips to the anchor's right (`data-flipped="true"`,
 *   origin on the panel's left edge) only when the left side is too narrow and the right side is roomier.
 *   `data-placement` stays `"left"` either way.
 * - Opt-in `bloom` ({@link createPopoverBloom}): positions the panel, then runs `animateOriginBloom` from the
 *   inline resting-box origin; on close keeps the portal and panel mounted (inert, `pointer-events: none`,
 *   `data-exiting="true"`) until the latest exit finishes, restoring authored inline `pointer-events` on reopen.
 *   Without `bloom` the surface mounts and unmounts with `open` exactly as before.
 * - Zero imports from `features/*`, `adapters/*`, or domain schemas; grace-handles `0x0` HappyDOM test environments.
 * @consumers `<GlassPopover />`, `<GlassMenu />`, `<Menu />`, `<Select />`, `<BrowserOverflowMenu />`, `<BrowserToolbar />`, `<ComposerPopover />` (`ModelPicker`, `EffortPopover`, `IconPillMenu`); `placement="left"`: `<SubagentInspectorCard />` step tooltips via `<GlassPopover />`
 */
export function PopoverPortal(props: PopoverPortalProps): JSX.Element {
  const [resolvedMount, setResolvedMount] = createSignal<Node>();
  let markerEl: HTMLSpanElement | undefined;

  createEffect(
    () => undefined,
    () => {
      setResolvedMount(resolvePortalMount(props.mount, props.anchorEl?.() ?? markerEl));
    },
  );

  // Hoisted so the lazy memo behind an expression `open` prop is created here, not in an effect.
  const isOpen = createMemo(() => Boolean(props.open));
  const shown = (): boolean => isOpen() || (props.bloom?.present() ?? false);

  const markedPanel = createMemo(() => {
    const bloom = props.bloom;
    return getBloomDriver(bloom) && shown() ? props.panelEl?.() : undefined;
  });

  // Native overlay registration can sample the panel before user effects run.
  createRenderEffect(markedPanel, (panel) => {
    if (!panel) return;
    const previous = panel.getAttribute(MOTION_BLOOM_ATTR);
    if (previous === 'true') return;
    panel.setAttribute(MOTION_BLOOM_ATTR, 'true');
    return () => {
      if (panel.getAttribute(MOTION_BLOOM_ATTR) !== 'true') return;
      if (previous === null) panel.removeAttribute(MOTION_BLOOM_ATTR);
      else panel.setAttribute(MOTION_BLOOM_ATTR, previous);
    };
  });

  const mountNode = (): Element | ShadowRoot | undefined => {
    if (!shown()) return undefined;
    if (props.mount) return props.mount;
    const liveOrigin = props.anchorEl?.() ?? markerEl;
    if (liveOrigin?.isConnected) {
      return resolvePortalMount(undefined, liveOrigin) as Element | ShadowRoot;
    }
    return resolvedMount() as Element | ShadowRoot | undefined;
  };

  const positionOpts = createMemo(() => ({
    placement: props.placement ?? 'down',
    align: props.align ?? 'start',
    matchAnchorWidth: Boolean(props.matchAnchorWidth),
    maxWidthPx: props.maxWidthPx,
    offsetPx: props.offsetPx ?? DEFAULT_OFFSET_PX,
  }));

  const syncPosition = (panel: HTMLElement): void => {
    syncAnchoredPopoverPosition(
      untrack(() => props.anchorEl?.()),
      panel,
      untrack(positionOpts),
    );
  };

  createEffect(
    () =>
      shown()
        ? { panel: props.panelEl?.(), anchor: props.anchorEl?.(), opts: positionOpts() }
        : null,
    (tracked) => {
      if (!tracked) return;
      const { panel, anchor } = tracked;
      if (!panel || typeof window === 'undefined') return;

      let rafId: number | undefined;
      const scheduleNotify = (): void => {
        if (typeof requestAnimationFrame !== 'function') {
          notifyOverlayBoundsChanged();
          return;
        }
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        rafId = requestAnimationFrame(() => {
          rafId = undefined;
          syncPosition(panel);
          notifyOverlayBoundsChanged();
        });
      };

      const updateNow = (): void => {
        syncPosition(panel);
        notifyOverlayBoundsChanged();
        scheduleNotify();
      };

      updateNow();

      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateNow) : null;
      ro?.observe(panel);
      if (anchor) {
        ro?.observe(anchor);
      }

      const onViewportChange = (): void => updateNow();
      const onScroll = (ev: Event): void => {
        const target = ev.target;
        if (target instanceof Node && panel.contains(target)) {
          return;
        }
        updateNow();
      };

      window.addEventListener('resize', onViewportChange);
      document.addEventListener('scroll', onScroll, { capture: true, passive: true });

      return () => {
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        ro?.disconnect();
        window.removeEventListener('resize', onViewportChange);
        document.removeEventListener('scroll', onScroll, { capture: true });
      };
    },
  );

  let bloomPanel: HTMLElement | undefined;
  let bloomOpen: boolean | undefined;
  let pendingBloomObserver: MutationObserver | undefined;

  const cancelPendingBloom = (): void => {
    pendingBloomObserver?.disconnect();
    pendingBloomObserver = undefined;
  };

  createEffect(
    () => {
      const driver = getBloomDriver(props.bloom);
      return driver ? { driver, open: isOpen(), panel: props.panelEl?.() } : null;
    },
    (tracked) => {
      if (!tracked) return;
      const { driver, open, panel } = tracked;
      if (panel !== bloomPanel) {
        cancelPendingBloom();
        bloomPanel = panel;
        bloomOpen = undefined;
      }
      if (!panel || (!open && bloomOpen === undefined)) {
        cancelPendingBloom();
        if (!open) driver.finishExit(driver.beginExit());
        return;
      }
      if (open === bloomOpen) return;
      bloomOpen = open;
      untrack(() => {
        cancelPendingBloom();
        if (open) {
          setBloomExiting(panel, false);
          // Position first: the origin comes from the untransformed resting box the sync writes inline,
          // which stays correct when reversing an exit that left the panel scaled down.
          syncPosition(panel);
          if (!canAnimate(panel)) return;
          // If WebView2 is still capturing Frame 0 (`data-webview-pending="true"`), wait until it
          // reveals the panel so the bloom plays from scale(0.78) instead of popping in mid-flight.
          if (
            panel.getAttribute('data-webview-pending') === 'true' &&
            typeof MutationObserver === 'function'
          ) {
            const obs = new MutationObserver(() => {
              if (panel.getAttribute('data-webview-pending') === 'true') return;
              cancelPendingBloom();
              if (bloomPanel === panel && bloomOpen === true && panel.isConnected) {
                animateOriginBloom(panel, { open: true, spring: props.bloomSpring });
              }
            });
            obs.observe(panel, { attributes: true, attributeFilter: ['data-webview-pending'] });
            pendingBloomObserver = obs;
            return;
          }
          animateOriginBloom(panel, { open: true, spring: props.bloomSpring });
          return;
        }
        const token = driver.beginExit();
        if (!canAnimate(panel)) {
          driver.finishExit(token);
          return;
        }
        setBloomExiting(panel, true);
        const handle = animateOriginBloom(panel, { open: false });
        void handle.finished.then(
          () => driver.finishExit(token),
          () => driver.finishExit(token),
        );
      });
    },
  );

  onCleanup(() => {
    cancelPendingBloom();
    if (bloomPanel) stopMotion(bloomPanel);
  });

  return (
    <>
      <span
        ref={(el) => {
          markerEl = el;
        }}
        class="hidden"
        aria-hidden="true"
      />
      <Show when={mountNode()} keyed>
        {(target) => (
          <Portal mount={target}>
            <div class="ura-popover-portal-layer" data-popover-portal-layer="true">
              {props.children}
            </div>
          </Portal>
        )}
      </Show>
    </>
  );
}
