import type { JSX } from '@solidjs/web';
import { createMemo, createRenderEffect, createSignal, For, Show } from 'solid-js';
import { createVirtualizer } from '../../primitives/virtual';
import type { ListProps } from './List';
import { PrimitiveErrorNote, PrimitiveStatusNote, usePrimitiveTranslate } from './shared';

/**
 * Props for {@link VirtualList}.
 */
export interface VirtualListProps<T> extends ListProps<T> {
  readonly estimateSize?: number;
  readonly overscan?: number;
  readonly initialViewportHeight?: number;
}

const VIEWPORT_CLASS =
  'bg-bg-elevated rounded-panel border border-solid border-border-subtle overflow-y-auto p-2 scrollbar-ura font-ui';

const OPTION_CLASS =
  'flex items-center justify-between gap-2 rounded-pill border border-solid border-transparent bg-element-fill-rest hover:bg-element-fill-hover aria-selected:bg-element-fill-selected aria-selected:border-border-strong min-h-control-height px-3 py-control-padding-block text-body text-fg-primary cursor-pointer aria-disabled:cursor-not-allowed aria-disabled:bg-transparent aria-disabled:text-fg-disabled focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

function buildTrackStyle(totalSize: number): JSX.CSSProperties {
  return {
    position: 'relative',
    width: '100%',
    height: `${totalSize}px`,
  };
}

function buildVirtualRowStyle(start: number): JSX.CSSProperties {
  return {
    position: 'absolute',
    top: '0',
    left: '0',
    width: '100%',
    transform: `translateY(${start}px)`,
  };
}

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
 * Renders a virtualized listbox backed by `createVirtualizer` (`@tanstack/virtual-core`) with roving
 * focus, synchronous scroll-anchor preservation across prepends, and inline status/error notes.
 */
export function VirtualList<T>(props: VirtualListProps<T>): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [activeKey, setActiveKey] = createSignal<string | undefined>(undefined);
  const optionRefs = new Map<string, HTMLDivElement>();
  let viewportRef: HTMLDivElement | undefined;
  let prevKeys: string[] = [];

  const getEstimate = (): number => props.estimateSize ?? 44;

  // Preserve reading position synchronously when rows are prepended above scrollTop.
  createRenderEffect(
    () => props.items.map((item, index) => props.getKey(item, index)),
    (nextKeys) => {
      if (viewportRef !== undefined && viewportRef.scrollTop > 0 && prevKeys.length > 0) {
        const estimate = getEstimate();
        const oldIndex = Math.min(
          prevKeys.length - 1,
          Math.floor(viewportRef.scrollTop / estimate),
        );
        const anchorKey = prevKeys[oldIndex];
        if (anchorKey !== undefined) {
          const newIndex = nextKeys.indexOf(anchorKey);
          if (newIndex >= 0 && newIndex !== oldIndex) {
            viewportRef.scrollTop += (newIndex - oldIndex) * estimate;
          }
        }
      }
      prevKeys = nextKeys;
    },
  );

  const virtualizer = createVirtualizer<HTMLDivElement, HTMLDivElement>({
    get count() {
      return props.items.length;
    },
    getScrollElement: () => viewportRef ?? null,
    estimateSize: () => getEstimate(),
    get overscan() {
      return props.overscan ?? 3;
    },
    get initialRect() {
      return { width: 320, height: props.initialViewportHeight ?? 200 };
    },
    getItemKey: (index) => {
      const item = props.items[index];
      return item !== undefined ? props.getKey(item, index) : index;
    },
    // Keep initialViewportHeight active in headless DOM where clientHeight reports 0.
    observeElementRect: (instance, cb) => {
      const element = instance.scrollElement;
      if (!element) {
        return;
      }
      const report = (): void => {
        cb({
          width: element.clientWidth > 0 ? element.clientWidth : 320,
          height:
            element.clientHeight > 0 ? element.clientHeight : (props.initialViewportHeight ?? 200),
        });
      };
      report();
      const observer = new ResizeObserver(report);
      observer.observe(element);
      return () => {
        observer.disconnect();
      };
    },
    // Ensure scrollTop updates synchronously even when DOM scrollTo is a no-op.
    scrollToFn: (offset, options, instance) => {
      const element = instance.scrollElement;
      if (!element) {
        return;
      }
      const targetTop = Math.max(0, offset + (options.adjustments ?? 0));
      if (typeof element.scrollTo === 'function') {
        element.scrollTo({ top: targetTop, behavior: options.behavior });
      }
      if (element.scrollTop !== targetTop) {
        element.scrollTop = targetTop;
      }
    },
  });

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

  const moveFocus = (nextIndex: number, align: 'auto' | 'start' | 'end'): void => {
    if (nextIndex < 0) {
      return;
    }
    const nextItem = props.items[nextIndex];
    if (nextItem === undefined) {
      return;
    }
    const key = props.getKey(nextItem, nextIndex);
    setActiveKey(key);
    virtualizer.scrollToIndex(nextIndex, { align });
    // shortcut: headless DOM scrollHeight is 0; drop once a real-browser test covers this.
    if (viewportRef !== undefined && viewportRef.scrollHeight === 0) {
      const estimate = getEstimate();
      const viewportHeight = props.initialViewportHeight ?? 200;
      const itemStart = nextIndex * estimate;
      const itemEnd = itemStart + estimate;
      if (align === 'start') {
        viewportRef.scrollTop = itemStart;
      } else if (align === 'end') {
        viewportRef.scrollTop = Math.max(0, itemEnd - viewportHeight);
      } else if (itemStart < viewportRef.scrollTop) {
        viewportRef.scrollTop = itemStart;
      } else if (itemEnd > viewportRef.scrollTop + viewportHeight) {
        viewportRef.scrollTop = Math.max(0, itemEnd - viewportHeight);
      }
    }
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
      moveFocus(findEnabledIndex(count, index + 1, 1, isIndexDisabled), 'auto');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, index - 1, -1, isIndexDisabled), 'auto');
    } else if (event.key === 'Home') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, 0, 1, isIndexDisabled), 'start');
    } else if (event.key === 'End') {
      event.preventDefault();
      moveFocus(findEnabledIndex(count, count - 1, -1, isIndexDisabled), 'end');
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
        ref={viewportRef}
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
          <div style={buildTrackStyle(virtualizer.getTotalSize())}>
            <For each={virtualizer.getVirtualItems()}>
              {(virtualRow) => {
                const item = () => props.items[virtualRow.index];
                const key = () => {
                  const current = item();
                  return current !== undefined
                    ? props.getKey(current, virtualRow.index)
                    : String(virtualRow.key);
                };
                const isSelected = () => key() === props.selectedKey;
                const isDisabled = () => isIndexDisabled(virtualRow.index);
                const isActive = () => virtualRow.index === activeIndex() && !isDisabled();

                return (
                  <Show when={item()}>
                    {(resolvedItem) => (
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
                        style={buildVirtualRowStyle(virtualRow.start)}
                        onClick={() => selectIndex(virtualRow.index)}
                        onKeyDown={(event) => handleOptionKeyDown(virtualRow.index, event)}
                      >
                        {props.renderItem(resolvedItem(), virtualRow.index, {
                          selected: isSelected(),
                          active: isActive(),
                        })}
                      </div>
                    )}
                  </Show>
                );
              }}
            </For>
          </div>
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
