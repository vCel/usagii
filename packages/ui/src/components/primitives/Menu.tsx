import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, flush, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import {
  notifyPopoverGeometryChanged,
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../../primitives/modal/modal-overlay-bridge';
import { createPopoverBloom, PopoverPortal } from '../../primitives/overlay/PopoverPortal';
import {
  clampFloatingPopover,
  createPrimitiveId,
  POPOVER_ITEM_BASE_CLASS,
  POPOVER_SURFACE_CLASS,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from './shared';

/**
 * Action entry rendered inside {@link Menu}.
 */
export interface MenuItem {
  readonly id: string;
  readonly label: JSX.Element;
  readonly shortcut?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly onSelect?: () => void;
}

/**
 * Props for {@link Menu}.
 */
export interface MenuProps {
  readonly id?: string;
  readonly label: JSX.Element;
  readonly ariaLabel?: string;
  readonly tooltip?: string;
  readonly triggerClass?: string;
  readonly items: readonly MenuItem[];
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly variant?: 'default' | 'ghost';
  readonly placement?: 'down' | 'up';
  readonly align?: 'start' | 'end';
  readonly locale?: SupportedLocale;
  readonly onOpenChange?: (open: boolean) => void;
}

function findFirstEnabledIndex(items: readonly MenuItem[]): number {
  return items.findIndex((item) => !item.disabled);
}

function findLastEnabledIndex(items: readonly MenuItem[]): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (!items[i]?.disabled) {
      return i;
    }
  }
  return -1;
}

function findNextEnabledIndex(
  items: readonly MenuItem[],
  currentIndex: number,
  delta: 1 | -1,
): number {
  const count = items.length;
  if (count === 0) {
    return -1;
  }
  const start = currentIndex < 0 ? (delta === 1 ? -1 : count) : currentIndex;
  for (let step = 1; step <= count; step += 1) {
    const candidate = (start + delta * step + count * step) % count;
    if (!items[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

/**
 * Frosted floating action menu with pill trigger, roving focus, and trigger focus restoration.
 */
export function Menu(props: MenuProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const menuId = createPrimitiveId('menu', props.id);
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(Boolean(props.defaultOpen));
  const [activeIndex, setActiveIndex] = createSignal(findFirstEnabledIndex(props.items));
  const [menuEl, setMenuEl] = createSignal<HTMLDivElement>();

  let rootEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;
  const itemEls: Array<HTMLButtonElement | undefined> = [];

  const isControlled = (): boolean => props.open !== undefined;
  const isOpen = (): boolean => {
    if (props.disabled) {
      return false;
    }
    return isControlled() ? Boolean(props.open) : uncontrolledOpen();
  };
  const bloom = createPopoverBloom(() => isOpen() && props.variant === 'ghost');
  const present = (): boolean => (props.variant === 'ghost' ? bloom.present() : isOpen());
  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;

  const setOpen = (next: boolean): void => {
    if (props.disabled || next === isOpen()) {
      return;
    }
    if (!isControlled()) {
      setUncontrolledOpen(next);
    }
    props.onOpenChange?.(next);
  };

  const focusItemAt = (index: number): void => {
    if (index < 0) {
      return;
    }
    setActiveIndex(index);
    itemEls[index]?.focus();
  };

  const closeMenu = (restoreFocus: boolean): void => {
    setOpen(false);
    if (props.variant !== 'ghost') itemEls.length = 0;
    if (restoreFocus) {
      triggerEl?.focus();
    }
  };

  const openMenu = (focusTarget: 'none' | 'first' | 'last'): void => {
    if (props.disabled) {
      return;
    }
    const targetIndex =
      focusTarget === 'last'
        ? findLastEnabledIndex(props.items)
        : findFirstEnabledIndex(props.items);
    flush(() => {
      setActiveIndex(targetIndex);
      setOpen(true);
    });
    if (focusTarget !== 'none' && targetIndex >= 0) {
      itemEls[targetIndex]?.focus();
    }
  };

  const selectItem = (item: MenuItem): void => {
    if (!isOpen() || item.disabled) {
      return;
    }
    item.onSelect?.();
    closeMenu(true);
  };

  const handleTriggerClick = (): void => {
    if (isOpen()) {
      closeMenu(false);
    } else {
      openMenu('none');
    }
  };

  const handleTriggerKeyDown = (event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    switch (event.key) {
      case 'ArrowDown':
      case 'Enter':
      case ' ': {
        event.preventDefault();
        openMenu('first');
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        openMenu('last');
        break;
      }
      case 'Escape': {
        if (isOpen()) {
          event.preventDefault();
          closeMenu(true);
        }
        break;
      }
      default:
        break;
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent): void => {
    if (!isOpen()) return;
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        focusItemAt(findNextEnabledIndex(props.items, activeIndex(), 1));
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        focusItemAt(findNextEnabledIndex(props.items, activeIndex(), -1));
        break;
      }
      case 'Home': {
        event.preventDefault();
        focusItemAt(findFirstEnabledIndex(props.items));
        break;
      }
      case 'End': {
        event.preventDefault();
        focusItemAt(findLastEnabledIndex(props.items));
        break;
      }
      case 'Escape': {
        event.preventDefault();
        closeMenu(true);
        break;
      }
      default:
        break;
    }
  };

  createEffect(
    () => [present(), menuEl()] as const,
    ([isPresent, el]) => {
      if (!isPresent) {
        if (el && !el.isConnected) setMenuEl(undefined);
        itemEls.length = 0;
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

  createEffect(
    () => isOpen(),
    (openNow) => {
      if (!openNow) {
        return undefined;
      }
      const handlePointerDown = (event: PointerEvent): void => {
        const target = event.target;
        if (target instanceof Node && (rootEl?.contains(target) || menuEl()?.contains(target))) {
          return;
        }
        closeMenu(false);
      };
      const handleWindowBlur = (): void => {
        closeMenu(false);
      };
      document.addEventListener('pointerdown', handlePointerDown);
      window.addEventListener('blur', handleWindowBlur);
      return () => {
        document.removeEventListener('pointerdown', handlePointerDown);
        window.removeEventListener('blur', handleWindowBlur);
      };
    },
  );

  return (
    <div
      ref={(el) => {
        rootEl = el;
      }}
      class="relative inline-flex flex-col items-start gap-2 font-ui"
    >
      <button
        ref={(el) => {
          triggerEl = el;
        }}
        type="button"
        disabled={props.disabled}
        aria-label={props.ariaLabel}
        data-tooltip={props.tooltip}
        aria-haspopup="menu"
        aria-expanded={isOpen() ? 'true' : 'false'}
        aria-controls={isOpen() ? menuId : undefined}
        aria-busy={props.loading ? 'true' : undefined}
        class={cn(
          'ura-pressable inline-flex items-center justify-center gap-2 rounded-pill border-solid font-label active:bg-element-fill-selected focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:bg-bg-subtle disabled:border-border-subtle disabled:text-fg-muted disabled:cursor-not-allowed cursor-pointer',
          props.variant !== 'ghost' &&
            'min-h-control-height px-control-padding-inline py-control-padding-block bg-element-fill-rest border-glass-hairline border-border-strong text-body text-fg-primary hover:bg-element-fill-hover',
          props.variant === 'ghost' &&
            'w-8 h-8 border-0 bg-transparent text-caption text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary',
          props.triggerClass,
        )}
        onClick={handleTriggerClick}
        onKeyDown={handleTriggerKeyDown}
      >
        {props.label}
      </button>
      <PopoverPortal
        open={isOpen()}
        anchorEl={() => triggerEl}
        panelEl={menuEl}
        placement={props.placement}
        align={props.align}
        bloom={props.variant === 'ghost' ? bloom : undefined}
        matchAnchorWidth
      >
        <div
          ref={(el) => {
            setMenuEl(el);
            clampFloatingPopover(el);
          }}
          id={menuId}
          role="menu"
          data-placement={props.placement === 'up' ? 'up' : 'down'}
          data-align={props.align === 'end' ? 'end' : 'start'}
          class={cn(
            'ura-popover-portal-surface whitespace-nowrap',
            POPOVER_SURFACE_CLASS,
            hasError() ? 'border-safety-error-border' : 'border-border-subtle',
          )}
          onKeyDown={handleMenuKeyDown}
        >
          <Show
            when={props.items.length > 0}
            fallback={
              <div class="px-3 py-2 text-caption text-fg-muted">{t('primitive.emptyList')}</div>
            }
          >
            <For each={props.items}>
              {(item, index) => (
                <button
                  ref={(el) => {
                    itemEls[index()] = el;
                  }}
                  type="button"
                  role="menuitem"
                  disabled={item.disabled}
                  aria-disabled={item.disabled ? 'true' : undefined}
                  tabindex={isOpen() && index() === activeIndex() && !item.disabled ? 0 : -1}
                  class={cn(
                    'ura-cascade-row',
                    POPOVER_ITEM_BASE_CLASS,
                    Boolean(item.danger) && !item.disabled && 'text-safety-error-fg',
                    !item.danger && !item.disabled && 'text-fg-primary',
                    !item.disabled &&
                      'bg-transparent hover:bg-element-fill-hover active:bg-element-fill-selected',
                    Boolean(item.disabled) && 'bg-transparent text-fg-disabled cursor-not-allowed',
                  )}
                  onClick={() => selectItem(item)}
                  onKeyDown={(event) => {
                    if (isOpen() && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                      selectItem(item);
                    }
                  }}
                >
                  <span>{item.label}</span>
                  <Show when={item.shortcut}>
                    {(shortcut) => (
                      <span class="text-caption text-fg-muted font-code">{shortcut()}</span>
                    )}
                  </Show>
                </button>
              )}
            </For>
          </Show>
        </div>
      </PopoverPortal>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>{(message) => <PrimitiveErrorNote message={message()} />}</Show>
    </div>
  );
}
