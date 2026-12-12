import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { cn } from '../../lib/cn';
import {
  notifyPopoverGeometryChanged,
  registerPopoverOverlayElement,
  setPopoverOverlayActive,
} from '../../primitives/modal/modal-overlay-bridge';
import { createPopoverBloom, PopoverPortal } from '../../primitives/overlay/PopoverPortal';
import {
  CheckIcon,
  ChevronDownIcon,
  clampFloatingPopover,
  createPrimitiveId,
  POPOVER_ITEM_BASE_CLASS,
  POPOVER_SECTION_LABEL_CLASS,
  POPOVER_SURFACE_CLASS,
  PrimitiveErrorNote,
  PrimitiveStatusNote,
  usePrimitiveTranslate,
} from './shared';

/**
 * Option entry rendered inside {@link Select}.
 */
export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly group?: string;
  readonly detail?: JSX.Element;
  readonly badge?: JSX.Element;
  readonly disabled?: boolean;
}

/**
 * Props for {@link Select}.
 */
export interface SelectProps<T extends string = string> {
  readonly id?: string;
  readonly label: JSX.Element;
  readonly hideLabel?: boolean;
  readonly value: T;
  readonly displayValue?: string;
  readonly compact?: boolean;
  readonly menuClass?: string;
  /** Minimum width of the listbox in px; for wide menus such as device presets. */
  readonly menuMinWidth?: number;
  readonly options: readonly SelectOption<T>[];
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  /** `icon`: a 32px circular icon-only trigger (design guide: composer/toolbar icon pill); needs `icon`. */
  readonly variant?: 'default' | 'ghost' | 'icon';
  /** Glyph shown by the `icon` variant; the selected label moves to the tooltip. */
  readonly icon?: JSX.Element;
  readonly placement?: 'down' | 'up';
  readonly align?: 'start' | 'end';
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

function findFirstEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  return options.findIndex((option) => !option.disabled);
}

function findLastEnabledIndex<T extends string>(options: readonly SelectOption<T>[]): number {
  for (let i = options.length - 1; i >= 0; i -= 1) {
    if (!options[i]?.disabled) {
      return i;
    }
  }
  return -1;
}

function findNextEnabledIndex<T extends string>(
  options: readonly SelectOption<T>[],
  currentIndex: number,
  delta: 1 | -1,
): number {
  const count = options.length;
  if (count === 0) {
    return -1;
  }
  const start = currentIndex < 0 ? (delta === 1 ? -1 : count) : currentIndex;
  for (let step = 1; step <= count; step += 1) {
    const candidate = (start + delta * step + count * step) % count;
    if (!options[candidate]?.disabled) {
      return candidate;
    }
  }
  return -1;
}

/**
 * @primitive Select
 * @invariants
 * - `12px` (`rounded-control`) recessed dropdown field (`36px` default / `28px` compact) with a shared rotating chevron and a frosted translucent floating listbox (`rounded-floating`, `8px` list rows, `.smart-scroll`).
 * - Uses the retained origin bloom of `<PopoverPortal bloom />` and registers with `OverlayBoundsRegistry` through exit so `<WebView2Surface />` swaps atomically without layout shifts or clipping.
 * - Supports optional `compact` sizing, `displayValue`, and grouped/detailed option items (`group`, `detail`) while preserving full ARIA combobox semantics.
 * @consumers `AppearancePanel`, `DeviceEmulationBar`, composer/settings option pickers
 */
export function Select<T extends string = string>(props: SelectProps<T>): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const triggerId = createPrimitiveId('select', props.id);
  const listboxId = `${triggerId}-listbox`;
  const errorId = `${triggerId}-error`;
  const statusId = `${triggerId}-status`;
  const optionId = (index: number): string => `${triggerId}-option-${index}`;

  const [open, setOpen] = createSignal(false);
  const bloom = createPopoverBloom(open);
  const [activeIndex, setActiveIndex] = createSignal(-1);
  const [listboxEl, setListboxEl] = createSignal<HTMLDivElement>();
  let rootEl: HTMLDivElement | undefined;
  let triggerEl: HTMLButtonElement | undefined;

  const hasError = (): boolean => props.error !== undefined && props.error.length > 0;
  const isIcon = (): boolean => props.variant === 'icon' && props.icon !== undefined;
  const selectedOption = (): SelectOption<T> | undefined =>
    props.options.find((option) => option.value === props.value);
  const triggerLabel = (): string => props.displayValue ?? selectedOption()?.label ?? '';

  const initialActiveIndex = (): number => {
    const currentIdx = props.options.findIndex(
      (option) => option.value === props.value && !option.disabled,
    );
    return currentIdx >= 0 ? currentIdx : findFirstEnabledIndex(props.options);
  };

  const activeDescendantId = (): string | undefined => {
    const idx = activeIndex();
    return open() && idx >= 0 ? optionId(idx) : undefined;
  };

  const openListbox = (): void => {
    if (props.disabled) {
      return;
    }
    setActiveIndex(initialActiveIndex());
    setOpen(true);
  };

  const closeListbox = (restoreFocus: boolean): void => {
    setOpen(false);
    setActiveIndex(-1);
    if (restoreFocus) {
      triggerEl?.focus();
    }
  };

  const commitIndex = (index: number): void => {
    const option = props.options[index];
    if (!open() || !option || option.disabled) {
      return;
    }
    props.onChange(option.value);
    closeListbox(true);
  };

  const toggleListbox = (): void => {
    if (open()) {
      closeListbox(false);
    } else {
      openListbox();
    }
  };

  const handleKeyDown = (event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    switch (event.key) {
      case 'ArrowDown': {
        event.preventDefault();
        if (!open()) {
          openListbox();
        } else {
          setActiveIndex(findNextEnabledIndex(props.options, activeIndex(), 1));
        }
        break;
      }
      case 'ArrowUp': {
        event.preventDefault();
        if (!open()) {
          openListbox();
        } else {
          setActiveIndex(findNextEnabledIndex(props.options, activeIndex(), -1));
        }
        break;
      }
      case 'Home': {
        if (open()) {
          event.preventDefault();
          setActiveIndex(findFirstEnabledIndex(props.options));
        }
        break;
      }
      case 'End': {
        if (open()) {
          event.preventDefault();
          setActiveIndex(findLastEnabledIndex(props.options));
        }
        break;
      }
      case 'Enter':
      case ' ': {
        if (open()) {
          event.preventDefault();
          commitIndex(activeIndex());
        }
        break;
      }
      case 'Escape': {
        if (open()) {
          event.preventDefault();
          closeListbox(true);
        }
        break;
      }
      default:
        break;
    }
  };

  createEffect(
    () => [bloom.present(), listboxEl()] as const,
    ([isPresent, el]) => {
      if (!isPresent) {
        if (el && !el.isConnected) setListboxEl(undefined);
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
    () => open(),
    (openNow) => {
      if (!openNow) {
        return undefined;
      }
      const handlePointerDown = (event: PointerEvent): void => {
        const target = event.target;
        if (target instanceof Node && (rootEl?.contains(target) || listboxEl()?.contains(target))) {
          return;
        }
        closeListbox(false);
      };
      const handleWindowBlur = (): void => {
        closeListbox(false);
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
      class={cn(
        'relative flex flex-col font-ui',
        !props.hideLabel && 'gap-2',
        Boolean(props.compact) && 'min-w-0',
      )}
    >
      <label
        for={triggerId}
        class={cn('text-body font-label text-fg-primary', Boolean(props.hideLabel) && 'sr-only')}
      >
        {props.label}
      </label>
      <button
        ref={(el) => {
          triggerEl = el;
        }}
        id={triggerId}
        type="button"
        role="combobox"
        disabled={props.disabled}
        aria-haspopup="listbox"
        aria-expanded={open() ? 'true' : 'false'}
        aria-controls={listboxId}
        aria-activedescendant={activeDescendantId()}
        aria-busy={props.loading ? 'true' : undefined}
        aria-invalid={hasError() ? 'true' : undefined}
        aria-describedby={hasError() ? errorId : undefined}
        title={
          isIcon() && typeof props.label === 'string'
            ? `${props.label}: ${triggerLabel()}`
            : undefined
        }
        class={cn(
          'border border-solid flex items-center gap-2 font-label focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring disabled:bg-element-fill-rest disabled:text-fg-disabled disabled:cursor-not-allowed transition-colors duration-fast ease-motion cursor-pointer',
          !isIcon() && 'w-full justify-between',
          props.variant !== 'ghost' &&
            !isIcon() &&
            'ura-select-trigger rounded-control bg-bg-canvas min-h-control-height px-control-padding-inline py-control-padding-block text-body text-fg-primary hover:bg-element-fill-hover hover:border-border-strong focus-visible:border-accent-solid',
          Boolean(props.compact) && !isIcon() && 'ura-select-compact',
          props.variant !== 'ghost' && !isIcon() && !hasError() && 'border-border-subtle',
          props.variant === 'ghost' &&
            !hasError() &&
            'rounded-pill bg-transparent border-transparent px-3 py-1 text-caption text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary',
          isIcon() &&
            !hasError() &&
            'rounded-pill w-8 h-8 p-0 justify-center bg-transparent border-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-expanded:bg-element-fill-selected aria-expanded:text-fg-primary',
          hasError() && 'border-safety-error-border',
        )}
        onClick={toggleListbox}
        onKeyDown={handleKeyDown}
      >
        <Show
          when={isIcon()}
          fallback={
            <>
              <span class="truncate">{triggerLabel()}</span>
              <span
                class="ura-chevron ura-select-chevron inline-flex shrink-0 text-fg-muted"
                data-open={open() ? 'true' : 'false'}
              >
                <ChevronDownIcon />
              </span>
            </>
          }
        >
          {props.icon}
        </Show>
      </button>
      <PopoverPortal
        open={open()}
        bloom={bloom}
        anchorEl={() => triggerEl}
        panelEl={listboxEl}
        placement={props.placement}
        align={props.align}
        matchAnchorWidth
      >
        <div
          ref={(el) => {
            setListboxEl(el);
            clampFloatingPopover(el);
          }}
          id={listboxId}
          role="listbox"
          aria-hidden={!open() ? 'true' : undefined}
          class={cn(
            'ura-popover-portal-surface whitespace-nowrap',
            POPOVER_SURFACE_CLASS,
            props.menuClass,
          )}
          style={props.menuMinWidth ? { 'min-width': `${props.menuMinWidth}px` } : undefined}
        >
          <Show
            when={props.options.length > 0}
            fallback={
              <div class="px-3 py-2 text-caption text-fg-muted">{t('primitive.emptyList')}</div>
            }
          >
            <For each={props.options}>
              {(option, index) => {
                const isSelected = (): boolean => option.value === props.value;
                const isActive = (): boolean => index() === activeIndex();
                const prevGroup = (): string | undefined =>
                  index() > 0 ? props.options[index() - 1]?.group : undefined;
                const showGroupHeader = (): boolean =>
                  Boolean(option.group && option.group !== prevGroup());
                return (
                  <>
                    <Show when={showGroupHeader()}>
                      <div
                        role="presentation"
                        class={cn(
                          POPOVER_SECTION_LABEL_CLASS,
                          index() > 0 && 'ura-divider-t mt-1 pt-2',
                        )}
                      >
                        {option.group}
                      </div>
                    </Show>
                    {/* biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex */}
                    <div
                      id={optionId(index())}
                      role="option"
                      tabindex={-1}
                      aria-selected={isSelected() ? 'true' : 'false'}
                      aria-disabled={option.disabled ? 'true' : undefined}
                      style={{ '--ura-row-i': String(index()) }}
                      class={cn(
                        'ura-cascade-row',
                        POPOVER_ITEM_BASE_CLASS,
                        isSelected() && 'bg-element-fill-selected text-fg-primary',
                        !isSelected() && isActive() && 'bg-element-fill-hover text-fg-primary',
                        !isSelected() &&
                          !isActive() &&
                          !option.disabled &&
                          'bg-transparent text-fg-primary hover:bg-element-fill-hover',
                        Boolean(option.disabled) &&
                          'bg-transparent text-fg-disabled cursor-not-allowed',
                      )}
                      onClick={() => commitIndex(index())}
                      onKeyDown={(event) => {
                        if (open()) handleKeyDown(event);
                      }}
                    >
                      <span class="inline-flex items-center gap-2">
                        <span>{option.label}</span>
                        <Show when={option.badge}>{option.badge}</Show>
                      </span>
                      <Show
                        when={option.detail !== undefined}
                        fallback={
                          <Show when={isSelected()}>
                            <span class="inline-flex items-center gap-1 text-caption text-fg-secondary">
                              <CheckIcon />
                              <span>{t('primitive.selected')}</span>
                            </span>
                          </Show>
                        }
                      >
                        <span class="ml-auto font-code text-caption text-fg-muted shrink-0">
                          {option.detail}
                        </span>
                      </Show>
                    </div>
                  </>
                );
              }}
            </For>
          </Show>
        </div>
      </PopoverPortal>
      <Show when={props.loading}>
        <PrimitiveStatusNote id={statusId} loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error}>
        {(message) => <PrimitiveErrorNote id={errorId} message={message()} />}
      </Show>
    </div>
  );
}
