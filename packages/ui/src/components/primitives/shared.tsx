import type { JSX } from '@solidjs/web';
import {
  type Accessor,
  createContext,
  createEffect,
  createSignal,
  For,
  Show,
  useContext,
} from 'solid-js';
import { type I18nInstance, resolveLocale, translate } from '../../i18n/catalog';
import type { CatalogKey, CatalogParams, SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../../lib/sync-signal';
// Direct-file import (not the `primitives/controls` barrel) so shared <-> ErrorBoundaryCard never cycles.
import { ErrorIcon, InlineAlert, WarningIcon } from '../../primitives/controls/InlineAlert';
import { createFlipList } from '../../primitives/motion';

/**
 * Translates a localized primitive catalog key with optional interpolation parameters.
 */
export type PrimitiveTranslateFn = (key: CatalogKey, params?: CatalogParams) => string;

/**
 * Props for {@link PrimitiveI18nProvider}.
 */
export interface PrimitiveI18nProviderProps {
  readonly i18n: I18nInstance;
  readonly children: JSX.Element;
}

/**
 * Props for {@link PrimitiveStatusNote}.
 */
export interface PrimitiveStatusNoteProps {
  readonly id?: string;
  readonly text?: string;
  readonly loading?: boolean;
  readonly locale?: SupportedLocale;
}

/**
 * Props for {@link PrimitiveErrorNote}.
 */
export interface PrimitiveErrorNoteProps {
  readonly id?: string;
  readonly message: string;
}

const PrimitiveI18nContext = createContext<I18nInstance | null>(null);

let nextPrimitiveId = 0;

/**
 * Provides a reactive 4-locale i18n instance to descendant UI primitives.
 */
export function PrimitiveI18nProvider(props: PrimitiveI18nProviderProps): JSX.Element {
  return <PrimitiveI18nContext value={props.i18n}>{props.children}</PrimitiveI18nContext>;
}

/**
 * Returns a reactive catalog lookup function preferring an explicit locale accessor,
 * then the nearest {@link PrimitiveI18nProvider}, then `document.documentElement.lang`.
 */
export function usePrimitiveTranslate(
  localeProp?: Accessor<SupportedLocale | undefined>,
): PrimitiveTranslateFn {
  const i18n = useContext(PrimitiveI18nContext);

  return (key: CatalogKey, params?: CatalogParams): string => {
    const explicitLocale = localeProp?.();
    if (explicitLocale !== undefined) {
      return translate(explicitLocale, key, params);
    }
    if (i18n) {
      return i18n.t(key, params);
    }
    const documentLang =
      typeof document !== 'undefined' ? document.documentElement.lang : undefined;
    return translate(resolveLocale(documentLang), key, params);
  };
}

/**
 * Returns an explicit non-empty id verbatim or generates a deterministic unique primitive id.
 */
export function createPrimitiveId(prefix: string, explicitId?: string): string {
  if (explicitId !== undefined && explicitId.length > 0) {
    return explicitId;
  }
  nextPrimitiveId += 1;
  return `ura-${prefix}-${nextPrimitiveId}`;
}

/**
 * Renders the 20x20 animated loading spinner icon with reduced-motion fallback.
 */
export function SpinnerIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon animate-spin motion-reduce:animate-none ura-motion-shimmer"
    >
      <circle cx="10" cy="10" r="7" stroke-opacity="0.25" />
      <path d="M10 3A7 7 0 0 1 17 10" />
    </svg>
  );
}

/**
 * The 20x20 safety warning/error icons live in `primitives/controls/InlineAlert.tsx` (primitives
 * layer) so `<PrimitiveErrorNote />` can render `<InlineAlert />` without a components <->
 * primitives import cycle; they are re-exported here for existing consumers (`Badge`, `ErrorBoundaryCard`).
 */
export { ErrorIcon, WarningIcon };

/**
 * Renders the 20x20 informational status icon.
 */
export function InfoIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 9V14" />
      <circle cx="10" cy="6.5" r="1" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Renders the 20x20 success checkmark-in-circle status icon.
 */
export function SuccessIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M6.5 10.2L9 12.7L13.8 7.5" />
    </svg>
  );
}

/**
 * Renders the 20x20 elevated safety shield icon.
 */
export function ElevatedIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M10 2L17 5V10.5C17 14.5 14 17.2 10 18.5C6 17.2 3 14.5 3 10.5V5L10 2Z" />
    </svg>
  );
}

/**
 * Renders the 20x20 neutral status ring-and-dot icon.
 */
export function NeutralIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <circle cx="10" cy="10" r="7" />
      <circle cx="10" cy="10" r="2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/**
 * Renders the 20x20 close cross control icon.
 */
export function CloseIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M5.5 5.5L14.5 14.5M14.5 5.5L5.5 14.5" />
    </svg>
  );
}

/**
 * Renders the 20x20 checkmark control icon.
 */
export function CheckIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path class="ura-check-path" d="M5 10L8 13L15 6" />
    </svg>
  );
}

/**
 * Renders the 20x20 downward chevron control icon.
 */
export function ChevronDownIcon(): JSX.Element {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class="shrink-0 stroke-icon"
    >
      <path d="M5.5 7.5L10 12L14.5 7.5" />
    </svg>
  );
}

/**
 * Renders a live status note with an optional loading spinner and localized loading fallback.
 */
export function PrimitiveStatusNote(props: PrimitiveStatusNoteProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const resolvedText = (): string => {
    if (props.text !== undefined && props.text.length > 0) {
      return props.text;
    }
    return props.loading ? t('primitive.loading') : '';
  };

  return (
    <span
      id={props.id}
      role="status"
      class="inline-flex items-center gap-2 text-caption font-ui text-fg-secondary"
    >
      <Show when={props.loading}>
        <SpinnerIcon />
      </Show>
      <span>{resolvedText()}</span>
    </span>
  );
}

/**
 * Renders an alert note pairing the error icon with locked safety error tokens
 * (delegates to the primitives-layer `{@link InlineAlert}`; exported name/props are unchanged).
 */
export function PrimitiveErrorNote(props: PrimitiveErrorNoteProps): JSX.Element {
  return <InlineAlert id={props.id} message={props.message} />;
}

/**
 * Universal frosted floating popover/dropdown surface classes (used by Select, Menu, BrowserOverflowMenu,
 * BrowserToolbar popovers, and ThreadSidebar menus).
 */
export const POPOVER_SURFACE_CLASS =
  'z-50 pointer-events-auto flex flex-col gap-1 p-1 rounded-floating bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating border-glass-hairline border-solid border-border-subtle shadow-floating overflow-y-auto scrollbar-ura smart-scroll';

/**
 * Universal interactive item row inside a floating popover/dropdown menu or listbox.
 */
export const POPOVER_ITEM_BASE_CLASS =
  'w-full flex items-center justify-between gap-3 px-3 py-2 rounded-control border-0 text-caption font-ui text-left transition-colors duration-fast ease-motion cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring';

/**
 * Universal section heading / group legend inside a floating popover.
 */
export const POPOVER_SECTION_LABEL_CLASS =
  'px-2 py-1 text-caption font-label text-fg-muted select-none';

/**
 * Universal composite pill field wrapper (owns the single border and focus-within transition so the inner input never draws a second inner outline).
 */
export const UNIVERSAL_PILL_FIELD_CLASS =
  'flex min-w-0 items-center gap-2 rounded-pill border-glass-hairline border-solid bg-bg-canvas px-3 transition-colors duration-fast ease-motion hover:border-border-strong focus-within:border-accent-solid';

/**
 * Universal bare `<input>` inside a composite pill/field wrapper (no inner outline ring).
 */
export const UNIVERSAL_BARE_INPUT_CLASS =
  'min-w-0 flex-1 border-0 bg-transparent font-ui text-caption text-fg-primary placeholder:text-fg-muted outline-none focus:outline-none focus-visible:outline-none disabled:cursor-not-allowed disabled:text-fg-disabled';

function attachCustomPopoverScrollbar(panelEl: HTMLElement): () => void {
  let thumb = panelEl.querySelector<HTMLDivElement>('[data-custom-scrollbar="true"]');
  if (!thumb) {
    thumb = document.createElement('div');
    thumb.setAttribute('aria-hidden', 'true');
    thumb.setAttribute('data-custom-scrollbar', 'true');
    thumb.className = 'ura-custom-scrollbar-thumb';
    panelEl.appendChild(thumb);
  }
  const activeThumb = thumb;

  const syncScrollbar = (): void => {
    const { scrollTop, scrollHeight, clientHeight } = panelEl;
    if (clientHeight <= 0 || scrollHeight <= clientHeight + 1) {
      activeThumb.style.display = 'none';
      panelEl.setAttribute('data-at-edge', 'true');
      return;
    }
    const atTop = scrollTop <= 1;
    const atBottom = scrollTop + clientHeight >= scrollHeight - 1;
    panelEl.setAttribute('data-at-edge', atTop || atBottom ? 'true' : 'false');
    activeThumb.style.display = 'block';
    const inset = 6;
    const trackH = Math.max(24, clientHeight - inset * 2);
    const thumbH = Math.max(20, Math.round((clientHeight / scrollHeight) * trackH));
    const maxScroll = Math.max(1, scrollHeight - clientHeight);
    const thumbOffset = Math.round((scrollTop / maxScroll) * (trackH - thumbH));
    activeThumb.style.height = `${thumbH}px`;
    activeThumb.style.top = `${Math.round(scrollTop + inset + thumbOffset)}px`;
  };

  if (panelEl.getAttribute('data-ura-scrollbar-bound') !== 'true') {
    panelEl.setAttribute('data-ura-scrollbar-bound', 'true');
    panelEl.setAttribute('data-hovered', 'false');
    panelEl.setAttribute('data-at-edge', 'true');
    panelEl.addEventListener('pointerenter', () => {
      panelEl.setAttribute('data-hovered', 'true');
      syncScrollbar();
    });
    panelEl.addEventListener('pointerleave', () => {
      panelEl.setAttribute('data-hovered', 'false');
    });
    panelEl.addEventListener('scroll', syncScrollbar, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => syncScrollbar());
      ro.observe(panelEl);
    }
    activeThumb.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      activeThumb.setAttribute('data-dragging', 'true');
      const startY = ev.clientY;
      const startScrollTop = panelEl.scrollTop;
      const { scrollHeight, clientHeight } = panelEl;
      const inset = 6;
      const trackH = Math.max(24, clientHeight - inset * 2);
      const thumbH = Math.max(20, Math.round((clientHeight / scrollHeight) * trackH));
      const scrollableTrack = Math.max(1, trackH - thumbH);
      const maxScroll = Math.max(1, scrollHeight - clientHeight);

      const onMove = (moveEv: PointerEvent): void => {
        const dy = moveEv.clientY - startY;
        panelEl.scrollTop = Math.min(
          maxScroll,
          Math.max(0, startScrollTop + (dy / scrollableTrack) * maxScroll),
        );
      };
      const onUp = (): void => {
        activeThumb.removeAttribute('data-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  return syncScrollbar;
}

/**
 * Clamps a mounted floating popover/dropdown element so it never overflows or gets clipped by
 * the viewport or any `overflow: hidden | clip | auto | scroll` ancestor container.
 * In unit-test DOM environments where layout rects are 0x0, this is a no-op.
 */
export function clampFloatingPopover(panelEl: HTMLElement | null | undefined): void {
  if (!panelEl || typeof window === 'undefined') {
    return;
  }

  const syncScrollbar = attachCustomPopoverScrollbar(panelEl);

  if (panelEl.classList.contains('ura-popover-portal-surface')) {
    syncScrollbar();
    return;
  }

  const applyClamp = (): void => {
    if (!panelEl.isConnected) {
      return;
    }
    panelEl.style.transform = '';
    const rect = panelEl.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      syncScrollbar();
      return;
    }

    const margin = 8;
    let boundLeft = margin;
    let boundTop = margin;
    let boundRight = Math.max(margin, window.innerWidth - margin);
    let boundBottom = Math.max(margin, window.innerHeight - margin);

    let ancestor: HTMLElement | null = panelEl.parentElement;
    while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
      const style = window.getComputedStyle(ancestor);
      const clipsX =
        style.overflowX === 'hidden' ||
        style.overflowX === 'clip' ||
        style.overflowX === 'auto' ||
        style.overflowX === 'scroll';
      const clipsY =
        style.overflowY === 'hidden' ||
        style.overflowY === 'clip' ||
        style.overflowY === 'auto' ||
        style.overflowY === 'scroll';
      if (clipsX || clipsY) {
        const ancRect = ancestor.getBoundingClientRect();
        if (ancRect.width > 0 && ancRect.height > 0) {
          if (clipsX) {
            boundLeft = Math.max(boundLeft, ancRect.left + margin);
            boundRight = Math.min(boundRight, ancRect.right - margin);
          }
          if (clipsY) {
            boundTop = Math.max(boundTop, ancRect.top + margin);
            boundBottom = Math.min(boundBottom, ancRect.bottom - margin);
          }
        }
      }
      ancestor = ancestor.parentElement;
    }

    const availableWidth = Math.max(120, boundRight - boundLeft);
    if (rect.width > availableWidth) {
      panelEl.style.maxWidth = `${Math.floor(availableWidth)}px`;
    }

    const updatedRect = panelEl.getBoundingClientRect();
    let dx = 0;
    if (updatedRect.right > boundRight) {
      dx = boundRight - updatedRect.right;
    }
    if (updatedRect.left + dx < boundLeft) {
      dx = boundLeft - updatedRect.left;
    }
    if (Math.abs(dx) >= 1) {
      panelEl.style.transform = `translateX(${Math.round(dx)}px)`;
    }

    if (updatedRect.bottom > boundBottom) {
      const maxH = Math.max(120, boundBottom - Math.max(boundTop, updatedRect.top));
      panelEl.style.maxHeight = `${Math.floor(maxH)}px`;
    }
    syncScrollbar();
  };

  applyClamp();
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => applyClamp());
  }
}

function splitTooltipAndShortcut(
  rawText: string,
  explicitShortcut?: string | null,
): { readonly label: string; readonly shortcut?: string } {
  if (explicitShortcut) {
    return { label: rawText, shortcut: explicitShortcut };
  }
  const match = /^(.*?)\s*\(([^()]{1,24})\)\s*$/.exec(rawText);
  if (match?.[1] && match[2]) {
    return { label: match[1].trim(), shortcut: match[2].trim() };
  }
  return { label: rawText };
}

/**
 * Global custom frosted-glass tooltip overlay that intercepts native `title` and `data-tooltip`
 * attributes across interactive controls so every tooltip matches the v1.1 flat glass aesthetic,
 * plus spawns opt-in click ring bursts on controls carrying `data-ripple="true"`.
 */
export function GlobalGlassTooltip(): JSX.Element {
  const [active, setActive] = createSignal<{
    text: string;
    shortcut?: string;
    anchor: HTMLElement;
  } | null>(null);
  let tooltipRef: HTMLDivElement | undefined;

  const restoreTitle = (anchor: HTMLElement | undefined): void => {
    if (!anchor) return;
    const saved = anchor.getAttribute('data-ura-tooltip');
    if (saved !== null) {
      anchor.setAttribute('title', saved);
      anchor.removeAttribute('data-ura-tooltip');
    }
  };

  const clear = (): void => {
    const prev = active();
    if (prev) {
      restoreTitle(prev.anchor);
      setActive(null);
    }
  };

  const activate = (el: HTMLElement | null): void => {
    if (!el || el.closest('[role="tooltip"], [data-global-tooltip="true"]')) {
      clear();
      return;
    }
    if (el.getAttribute('aria-expanded') === 'true') {
      clear();
      return;
    }
    const rawText =
      el.getAttribute('data-tooltip') ??
      el.getAttribute('title') ??
      el.getAttribute('data-ura-tooltip');
    if (!rawText) {
      clear();
      return;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 && rect.height <= 0) {
      return;
    }

    const parsed = splitTooltipAndShortcut(rawText, el.getAttribute('data-shortcut'));
    const prev = active();
    if (prev && prev.anchor !== el) {
      restoreTitle(prev.anchor);
    }
    if (el.hasAttribute('title')) {
      el.setAttribute('data-ura-tooltip', rawText);
      el.removeAttribute('title');
    }
    if (
      !prev ||
      prev.anchor !== el ||
      prev.text !== parsed.label ||
      prev.shortcut !== parsed.shortcut
    ) {
      setActive({ text: parsed.label, shortcut: parsed.shortcut, anchor: el });
    }
  };

  createEffect(
    () => undefined,
    () => {
      if (typeof document === 'undefined') return;

      const findTooltipAnchor = (target: EventTarget | null): HTMLElement | null => {
        if (!(target instanceof Element)) return null;
        return target.closest<HTMLElement>('[data-tooltip], [title], [data-ura-tooltip]');
      };

      const onPointerOver = (event: PointerEvent): void => {
        const el = findTooltipAnchor(event.target);
        if (el) {
          activate(el);
        } else {
          clear();
        }
      };

      const onPointerOut = (event: PointerEvent): void => {
        const current = active();
        if (!current) return;
        const related = event.relatedTarget;
        if (related instanceof Node && current.anchor.contains(related)) return;
        clear();
      };

      const onPointerDown = (event: PointerEvent): void => {
        clear();
        if (!(event.target instanceof Element)) return;
        const rippleBtn = event.target.closest<HTMLElement>('[data-ripple="true"]');
        if (rippleBtn && !rippleBtn.hasAttribute('disabled')) {
          const rect = rippleBtn.getBoundingClientRect();
          if (rect.width > 0 || rect.height > 0) {
            const ring = document.createElement('span');
            ring.className = 'ura-kinetic-ring';
            ring.style.left = `${event.clientX}px`;
            ring.style.top = `${event.clientY}px`;
            document.body.appendChild(ring);
            setTimeout(() => ring.remove(), 380);
          }
        }
      };

      const onFocusIn = (event: FocusEvent): void => {
        const el = findTooltipAnchor(event.target);
        if (!el) return;
        try {
          if (!el.matches(':focus-visible')) return;
        } catch {
          return;
        }
        activate(el);
      };

      const onFocusOut = (event: FocusEvent): void => {
        const current = active();
        if (!current) return;
        const related = event.relatedTarget;
        if (related instanceof Node && current.anchor.contains(related)) return;
        clear();
      };

      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
          clear();
        }
      };

      const onScroll = (): void => {
        clear();
      };

      document.addEventListener('pointerover', onPointerOver, true);
      document.addEventListener('pointerout', onPointerOut, true);
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('focusin', onFocusIn, true);
      document.addEventListener('focusout', onFocusOut, true);
      document.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('scroll', onScroll, { capture: true, passive: true });

      return () => {
        document.removeEventListener('pointerover', onPointerOver, true);
        document.removeEventListener('pointerout', onPointerOut, true);
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('focusin', onFocusIn, true);
        document.removeEventListener('focusout', onFocusOut, true);
        document.removeEventListener('keydown', onKeyDown, true);
        document.removeEventListener('scroll', onScroll, { capture: true });
        restoreTitle(active()?.anchor);
      };
    },
  );

  createEffect(active, (current) => {
    const el = tooltipRef;
    if (!current || !el || typeof window === 'undefined') return;

    const position = (): void => {
      if (!el.isConnected || !current.anchor.isConnected) return;
      const aRect = current.anchor.getBoundingClientRect();
      const tRect = el.getBoundingClientRect();
      const gap = 8;
      const margin = 8;

      let left: number;
      let top: number;

      if (current.anchor.closest('nav')) {
        left = aRect.right + gap;
        top = aRect.top + (aRect.height - tRect.height) / 2;
      } else {
        left = aRect.left + (aRect.width - tRect.width) / 2;
        top = aRect.bottom + gap;
        if (top + tRect.height > window.innerHeight - margin) {
          top = aRect.top - gap - tRect.height;
        }
      }

      const maxLeft = Math.max(margin, window.innerWidth - margin - tRect.width);
      const maxTop = Math.max(margin, window.innerHeight - margin - tRect.height);
      left = Math.min(maxLeft, Math.max(margin, left));
      top = Math.min(maxTop, Math.max(margin, top));

      // Native WebView2 HWNDs sit above HTML DOM layers: flip tooltips away from visible native slots.
      const nativeSlot = document.querySelector<HTMLElement>(
        '[data-native-preview-slot="true"][data-native-preview-hidden="false"]',
      );
      if (nativeSlot) {
        const sRect = nativeSlot.getBoundingClientRect();
        if (sRect.width > 0 && sRect.height > 0) {
          const pad = 4;
          const overlapsNative =
            left + tRect.width > sRect.left - pad &&
            left < sRect.right + pad &&
            top + tRect.height > sRect.top - pad &&
            top < sRect.bottom + pad;
          if (overlapsNative) {
            const flippedTop = aRect.top - gap - tRect.height;
            if (flippedTop >= margin && flippedTop + tRect.height <= sRect.top - pad) {
              top = flippedTop;
            } else {
              // Prefer placing beside the anchor (e.g. top-bar buttons sit above the native slot)
              // before falling back to clearing the entire native slot on the left.
              const besideTop = Math.min(
                maxTop,
                Math.max(margin, aRect.top + (aRect.height - tRect.height) / 2),
              );
              const besideClearOfNative = besideTop + tRect.height <= sRect.top - pad;
              const besideLeft = aRect.left - gap - tRect.width;
              const besideRight = aRect.right + gap;
              if (besideClearOfNative && besideLeft >= margin) {
                left = besideLeft;
                top = besideTop;
              } else if (
                besideClearOfNative &&
                besideRight + tRect.width <= window.innerWidth - margin
              ) {
                left = besideRight;
                top = besideTop;
              } else {
                const leftOfSlot = sRect.left - gap - tRect.width;
                if (leftOfSlot >= margin) {
                  left = leftOfSlot;
                }
              }
            }
          }
        }
      }

      el.style.left = `${Math.round(left)}px`;
      el.style.top = `${Math.round(top)}px`;
    };

    position();
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => position());
    }
  });

  return (
    <Show when={active()}>
      {(current) => (
        <div
          ref={tooltipRef}
          data-global-tooltip="true"
          aria-hidden="true"
          class="ura-glass-tooltip fixed pointer-events-none select-none px-3 py-1.5 rounded-floating bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating border-glass-hairline border-solid border-border-subtle shadow-floating text-caption font-ui text-fg-primary max-w-sidebar inline-flex items-center gap-2 whitespace-normal"
        >
          <span>{current().text}</span>
          <Show when={current().shortcut}>
            {(shortcut) => (
              <span class="px-1 py-0 rounded-control bg-element-fill-rest font-code text-caption text-fg-muted shrink-0">
                {shortcut()}
              </span>
            )}
          </Show>
        </div>
      )}
    </Show>
  );
}

export type ToastTone = 'info' | 'success' | 'warning' | 'error' | 'action';

interface ToastEntry {
  readonly id: number;
  readonly tone: ToastTone;
  readonly message: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
}

let nextToastId = 0;
const [globalToasts, rawSetGlobalToasts] = createSignal<readonly ToastEntry[]>(
  [],
  EXTERNAL_STORE_SIGNAL,
);
const setGlobalToasts: typeof rawSetGlobalToasts = (next) =>
  syncFlush(() => rawSetGlobalToasts(next));
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

function clearToastTimer(id: number): void {
  const existingTimer = toastTimers.get(id);
  if (existingTimer !== undefined) {
    clearTimeout(existingTimer);
    toastTimers.delete(id);
  }
}

export function dismissToast(id: number): void {
  clearToastTimer(id);
  setGlobalToasts((prev) => prev.filter((item) => item.id !== id));
}

/**
 * Spawns a transient bottom-right frosted-glass toast notification (up to 3 visible).
 */
export function spawnToast(
  tone: ToastTone,
  message: string,
  actionLabel?: string,
  onAction?: () => void,
): number {
  nextToastId += 1;
  const id = nextToastId;
  setGlobalToasts((prev) => {
    const oldest = prev[0];
    if (prev.length >= 3 && oldest) clearToastTimer(oldest.id);
    return [...prev.slice(-2), { id, tone, message, actionLabel, onAction }];
  });
  const timer = setTimeout(() => dismissToast(id), 4200);
  toastTimers.set(id, timer);
  return id;
}

/**
 * Global bottom-right stacked frosted-glass toast viewport.
 */
export function GlobalToastStack(): JSX.Element {
  const flipRef = createFlipList();
  return (
    <div
      ref={flipRef}
      data-toast-stack="true"
      aria-live="polite"
      class="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-sidebar pointer-events-none"
    >
      <For each={globalToasts()}>
        {(toast) => (
          <div
            data-flip-item={toast.id}
            role="status"
            class={cn(
              'ura-toast-card pointer-events-auto rounded-field bg-glass-floating-bg backdrop-blur-glass-floating backdrop-saturate-glass-floating border-glass-hairline border-solid shadow-floating overflow-hidden relative',
              (toast.tone === 'info' || toast.tone === 'action') && 'border-border-subtle',
              toast.tone === 'success' && 'border-status-success-border',
              toast.tone === 'warning' && 'border-safety-warning-border',
              toast.tone === 'error' && 'border-safety-error-border',
            )}
          >
            <div class="px-3 py-2 flex items-center justify-between gap-2">
              <div class="flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  class={cn(
                    'size-2 rounded-pill shrink-0',
                    (toast.tone === 'info' || toast.tone === 'action') && 'bg-accent-solid',
                    toast.tone === 'success' && 'bg-status-success-fg',
                    toast.tone === 'warning' && 'bg-safety-warning-fg',
                    toast.tone === 'error' && 'bg-safety-error-solid',
                  )}
                />
                <span class="text-caption font-ui text-fg-primary truncate">{toast.message}</span>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <Show when={toast.actionLabel}>
                  {(label) => (
                    <button
                      type="button"
                      onClick={() => {
                        toast.onAction?.();
                        dismissToast(toast.id);
                      }}
                      class="px-2 py-1 rounded-pill border-0 bg-element-fill-rest hover:bg-element-fill-hover text-caption font-label text-fg-primary cursor-pointer"
                    >
                      {label()}
                    </button>
                  )}
                </Show>
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  onClick={() => dismissToast(toast.id)}
                  class="size-5 rounded-pill border-0 bg-transparent hover:bg-element-fill-hover text-fg-secondary hover:text-fg-primary flex items-center justify-center cursor-pointer"
                >
                  ×
                </button>
              </div>
            </div>
            <div class="w-full bg-element-fill-rest ura-toast-progress-track">
              <div class="ura-toast-progress w-full" />
            </div>
          </div>
        )}
      </For>
    </div>
  );
}
