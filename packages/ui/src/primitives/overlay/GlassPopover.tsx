import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal } from 'solid-js';
import { clampFloatingPopover, POPOVER_SURFACE_CLASS } from '../../components/primitives/shared';
import { cn } from '../../lib/cn';
import {
  notifyPopoverGeometryChanged,
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../modal/modal-overlay-bridge';
import { createPopoverBloom, PopoverPortal } from './PopoverPortal';

/** Props for {@link GlassPopover}. */
export interface GlassPopoverProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly id?: string;
  /**
   * Surface role. `'tooltip'` is for non-interactive hover/focus descriptions: the consumer must pass
   * `id` and point the anchor's `aria-describedby` at it while open.
   */
  readonly role?: 'menu' | 'listbox' | 'dialog' | 'tooltip';
  readonly ariaLabel?: string;
  /** Forwarded to `<PopoverPortal placement />`; `'left'` sits beside the anchor and flips right when cramped. */
  readonly placement?: 'down' | 'up' | 'left';
  readonly align?: 'start' | 'end';
  readonly originBloom?: boolean;
  readonly shadow?: boolean;
  readonly anchorEl?: () => HTMLElement | undefined;
  /** Pointer entered the surface; hover-intent consumers cancel their pending close here. */
  readonly onPointerEnter?: () => void;
  /** Pointer left the surface; hover-intent consumers schedule their close here. */
  readonly onPointerLeave?: () => void;
  /**
   * Layout classes merged onto the surface through `cn()`. Never pass a radius, background or
   * scrollbar-width class: it would replace `rounded-floating`, `bg-glass-floating-bg` or
   * `scrollbar-ura`, which hand-written rules in `index.css` also use as style hooks. Dropping
   * `rounded-floating` loses more than the radius, including the `data-webview-pending` guard
   * that keeps the surface invisible and click-through while a WebView2 native handoff is pending
   * (cleared when the handoff settles or after the 80 ms `PENDING_OVERLAY_SAFETY_MS` timeout).
   */
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive GlassPopover
 * @invariants
 * - Flat translucent glass (`--ura-glass-floating-bg`, `blur(24px)`, `1px solid var(--ura-border-subtle)`, zero top bevel, shadowless by default).
 * - `class` adds layout only: the surface's `rounded-floating`, `bg-glass-floating-bg` and `scrollbar-ura` are `index.css` style hooks that a conflicting class would silently drop, taking behaviour with them (e.g. the `data-webview-pending` WebView2 handoff guard rides on `rounded-floating`; see `DROPPABLE_STYLE_HOOKS` in `test/cn.test.ts` and `docs/PRIMITIVES.md`).
 * - Portals into a root `position: fixed; inset: 0; pointer-events: none; z-index: 50` layer via `<PopoverPortal />` so tall menus never shift parent layouts or alter scroll heights.
 * - Reports final post-layout bounds to `OverlayBoundsRegistry` via `ResizeObserver` + post-position `requestAnimationFrame`.
 * - Dismisses on Escape or outside pointerdown while ignoring clicks inside `anchorEl` or the portaled surface.
 * - Origin bloom (default, `originBloom={false}` opts out) is the retained WAAPI bloom of `<PopoverPortal bloom />`;
 *   the legacy CSS `data-origin-bloom` marker is never set, and bridge registration lasts until the exit ends.
 * - `placement="left"` delegates to `<PopoverPortal />` (beside the anchor, vertically centred, flips right when cramped).
 * - `onPointerEnter` / `onPointerLeave` fire for the surface itself so hover-intent consumers can bridge the
 *   anchor-to-surface gap; they never change open state on their own.
 * - `role="tooltip"` surfaces are descriptions, not dialogs: consumers pass `id`, link the anchor through
 *   `aria-describedby`, and keep interactive controls out of the surface.
 * @consumers `<PaneTabBar />` `+` / `More` menus, `<SplitMenuButton />`, `<InspectorContent />` branch menu, `<InspectorTitlebarButton />` narrow Inspector popover, quota ring popovers, Model/Harness switcher, `<SubagentInspectorCard />` step tooltip (`role="tooltip"`, `placement="left"`, pointer hover bridge)
 */
export function GlassPopover(props: GlassPopoverProps): JSX.Element {
  const [panelEl, setPanelEl] = createSignal<HTMLDivElement>();
  // Read `open` once, in the owned body: an expression prop compiles to a lazy memo, which must not be
  // created first inside an effect or ref callback (Solid 2.0 PRIMITIVE_IN_*_SCOPE).
  const isOpen = createMemo(() => Boolean(props.open));
  const bloom = createPopoverBloom(isOpen);
  const jsBloom = (): boolean => props.originBloom !== false;
  // Registration outlives `open` through the exit bloom so native views keep their cutout until it ends.
  const present = (): boolean => (jsBloom() ? bloom.present() : isOpen());

  createEffect(
    () => [present(), panelEl()] as const,
    ([isPresent, el]) => {
      if (!isPresent) {
        // The surface may render a tick before `present()` flips; only drop an element that already left the DOM.
        if (el && !el.isConnected) setPanelEl(undefined);
        return undefined;
      }
      if (!el) return undefined;
      setPopoverOverlayActive(true);
      const unregister = registerPopoverOverlayElement(el);
      const rafId =
        typeof requestAnimationFrame === 'function'
          ? requestAnimationFrame(() => notifyPopoverGeometryChanged())
          : undefined;
      return () => {
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        unregister();
        setPopoverOverlayActive(false);
      };
    },
  );

  createEffect(isOpen, (openNow) => {
    if (!openNow) return undefined;
    if (typeof document === 'undefined') return undefined;

    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (
        panelEl()?.contains(target) ||
        props.anchorEl?.()?.contains(target) ||
        (target instanceof Element && target.closest('[data-popover-portal-layer="true"]') !== null)
      ) {
        return;
      }
      props.onClose();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        props.onClose();
      }
    };

    const handleWindowBlur = (): void => {
      props.onClose();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', handleWindowBlur);
    };
  });

  return (
    <PopoverPortal
      open={isOpen()}
      anchorEl={props.anchorEl}
      panelEl={panelEl}
      placement={props.placement}
      align={props.align}
      bloom={jsBloom() ? bloom : undefined}
    >
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: role is constrained to 'menu' | 'listbox' | 'dialog' | 'tooltip', all of which support aria-label */}
      <div
        ref={(el) => {
          setPanelEl(el);
          clampFloatingPopover(el);
        }}
        id={props.id}
        role={props.role ?? 'dialog'}
        aria-label={props.ariaLabel}
        data-popover-surface="true"
        data-shadow={props.shadow ? 'true' : undefined}
        data-placement={props.placement ?? 'down'}
        data-align={props.align === 'end' ? 'end' : 'start'}
        onPointerEnter={() => props.onPointerEnter?.()}
        onPointerLeave={() => props.onPointerLeave?.()}
        class={cn(
          'ura-popover-portal-surface whitespace-nowrap',
          POPOVER_SURFACE_CLASS,
          props.class,
        )}
      >
        {props.children}
      </div>
    </PopoverPortal>
  );
}
