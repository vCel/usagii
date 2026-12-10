import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { PrimitiveErrorNote, PrimitiveStatusNote, usePrimitiveTranslate } from './shared';

/**
 * Per-row state passed to {@link ListProps.renderItem}.
 */
export interface ListItemRenderState {
  readonly selected: boolean;
  readonly active: boolean;
}

/**
 * Props for {@link List}.
 */
export interface ListProps<T> {
  readonly items: readonly T[];
  readonly getKey: (item: T, index: number) => string;
  readonly renderItem: (item: T, index: number, state: ListItemRenderState) => JSX.Element;
  readonly selectedKey?: string;
  readonly disabledKeys?: ReadonlySet<string>;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly emptyText?: string;
  readonly locale?: SupportedLocale;
  readonly onSelect?: (item: T, index: number) => void;
}

const VIEWPORT_CLASS =
  'bg-bg-elevated rounded-panel border border-solid border-border-subtle overflow-y-auto p-2 scrollbar-ura flex flex-col gap-1 font-ui';

const OPTION_CLASS =
  'flex items-center justify-between gap-2 rounded-pill border border-solid border-transparent bg-element-fill-rest hover:bg-element-fill-hover aria-selected:bg-element-fill-selected aria-selected:border-border-strong min-h-control-height px-3 py-control-padding-block text-body text-fg-primary cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:bg-transparent aria-disabled:text-fg-disabled focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

function findEnabledIndex(
  count: number,
  start: number,
  step: 1 | -1,
  isDisabled: (index: number) => boolean,
): number {
  for (let i = start; i >= 0 && i < count; i += step) {
    if (!isDisabled(i)) {
      return i;
    }
  }
  return -1;
}

/**
 * Renders a keyboard-navigable listbox with roving tabIndex, localized empty state,
 * and inline loading and error notes.
 */
export function List<T>(props: ListProps<T>): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [activeKey, setActiveKey] = createSignal<string | undefined>(undefined);
  const optionRefs = new Map<string, HTMLDivElement>();

  const isIndexDisabled = (index: number): boolean => {
    if (props.disabled) {
      return true;
    }
    const item = props.items[index];
    if (item === undefined) {
      return true;
    }
    return props.disabledKeys?.has(props.getKey(item, index)) ?? false;
  };

  const activeIndex = createMemo((): number => {
    const items = props.items;
    if (props.disabled || items.length === 0) {
      return -1;
    }
    const currentKey = activeKey();
    if (currentKey !== undefined) {
      const idx = items.findIndex((item, index) => props.getKey(item, index) === currentKey);
      if (idx >= 0 && !isIndexDisabled(idx)) {
        return idx;
      }
    }
    if (props.selectedKey !== undefined) {
      const idx = items.findIndex((item, index) => props.getKey(item, index) === props.selectedKey);
      if (idx >= 0 && !isIndexDisabled(idx)) {
        return idx;
      }
    }
    return findEnabledIndex(items.length, 0, 1, isIndexDisabled);
  });

  const moveFocus = (nextIndex: number): void => {
    if (nextIndex < 0) {
      return;
    }
    const nextItem = props.items[nextIndex];
    if (nextItem === undefined) {
      return;
    }
    const key = props.getKey(nextItem, nextIndex);
    setActiveKey(key);
    optionRefs.get(key)?.focus();
  };

  const selectIndex = (index: number): void => {
    if (isIndexDisabled(index)) {
      return;
    }
    const item = props.items[index];
    if (item === undefined) {
      return;
    }
    setActiveKey(props.getKey(item, index));
    props.onSelect?.(item, index);
  };

  const handleOptionKeyDown = (index: number, event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    const count = props.items.length;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, index + 1, 1, isIndexDisabled));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, index - 1, -1, isIndexDisabled));
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, 0, 1, isIndexDisabled));
    } else if (event.key === 'End') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, count - 1, -1, isIndexDisabled));
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectIndex(index);
    }
  };

  const emptyMessage = (): string =>
    props.emptyText !== undefined && props.emptyText.length > 0
      ? props.emptyText
      : t('primitive.emptyList');

  return (
    <div class="flex flex-col gap-2">
      <div
        role="listbox"
        aria-label={props.ariaLabel}
        aria-disabled={props.disabled ? 'true' : undefined}
        aria-busy={props.loading ? 'true' : undefined}
        class={VIEWPORT_CLASS}
      >
        <Show
          when={props.items.length > 0}
          fallback={<div class="px-3 py-2 text-caption text-fg-muted">{emptyMessage()}</div>}
        >
          <For each={props.items}>
            {(item, index) => {
              const key = () => props.getKey(item, index());
              const isSelected = () => key() === props.selectedKey;
              const isDisabled = () => isIndexDisabled(index());
              const isActive = () => index() === activeIndex() && !isDisabled();

              return (
                // biome-ignore lint/a11y/useFocusableInteractive: Solid 2.0 uses lowercase tabindex
                <div
                  ref={(el) => {
                    optionRefs.set(key(), el);
                  }}
                  role="option"
                  aria-selected={isSelected() ? 'true' : 'false'}
                  aria-disabled={isDisabled() ? 'true' : undefined}
                  tabindex={isActive() ? 0 : -1}
                  class={OPTION_CLASS}
                  onClick={() => selectIndex(index())}
                  onKeyDown={(event) => handleOptionKeyDown(index(), event)}
                >
                  {props.renderItem(item, index(), {
                    selected: isSelected(),
                    active: isActive(),
                  })}
                </div>
              );
            }}
          </For>
        </Show>
      </div>
      <Show when={props.loading}>
        <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
      </Show>
      <Show when={props.error !== undefined && props.error.length > 0}>
        <PrimitiveErrorNote message={props.error ?? ''} />
      </Show>
    </div>
  );
}
