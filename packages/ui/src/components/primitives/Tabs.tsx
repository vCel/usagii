import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { createFlipList, isInstantMotion, motionAnimate } from '../../primitives/motion';
import { createPrimitiveId, PrimitiveErrorNote, PrimitiveStatusNote } from './shared';

/**
 * Single tab definition passed to {@link Tabs}.
 */
export interface TabItem<T extends string = string> {
  readonly id: T;
  readonly label: JSX.Element;
  readonly panel: JSX.Element;
  readonly disabled?: boolean;
}

/** Supported density sizes for {@link Tabs}. */
export type TabsSize = 'regular' | 'compact';

/**
 * Props for {@link Tabs}.
 *
 * @primitive Tabs
 * @invariants
 * - Single hairline-underlined visual grammar in two sizes (`regular` 36px, `compact` 28px) with a
 *   spring-animated horizontal accent indicator matching `VerticalTabList`'s `activeLine`.
 * - Accepts legacy `variant?: 'pills' | 'compact'` for backwards compatibility (`compact` maps to
 *   `size="compact"`, `pills` maps to `size="regular"`).
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers GenUiTabs, FileExplorerPane, ChatInlineBlocks, SubagentInspectorCard, ComponentKitShowcase
 */
export interface TabsProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly tabs: readonly TabItem<T>[];
  readonly value: T;
  readonly size?: TabsSize;
  /** @deprecated Use `size="regular" | "compact"`. Kept for backwards compatibility. */
  readonly variant?: 'pills' | 'compact';
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

function findNextEnabledWrap(
  count: number,
  fromIndex: number,
  step: 1 | -1,
  isDisabled: (index: number) => boolean,
): number {
  for (let offset = 1; offset <= count; offset += 1) {
    const candidate = (fromIndex + step * offset + count) % count;
    if (!isDisabled(candidate)) {
      return candidate;
    }
  }
  return -1;
}

function findEdgeEnabled(
  count: number,
  fromEnd: boolean,
  isDisabled: (index: number) => boolean,
): number {
  if (fromEnd) {
    for (let i = count - 1; i >= 0; i -= 1) {
      if (!isDisabled(i)) {
        return i;
      }
    }
  } else {
    for (let i = 0; i < count; i += 1) {
      if (!isDisabled(i)) {
        return i;
      }
    }
  }
  return -1;
}

function currentTranslateX(el: HTMLElement): number {
  if (typeof getComputedStyle === 'undefined' || typeof DOMMatrixReadOnly === 'undefined') return 0;
  const transform = getComputedStyle(el).transform;
  if (!transform || transform === 'none') return 0;
  return new DOMMatrixReadOnly(transform).m41;
}

/**
 * Renders an accessible hairline-underlined tablist and linked tabpanel in two sizes
 * (`regular` / `compact`) with a spring-animated accent indicator, keyboard arrow/Home/End
 * navigation, roving tabIndex, and inline loading/error states.
 */
export function Tabs<T extends string = string>(props: TabsProps<T>): JSX.Element {
  const flipRef = createFlipList();
  const baseId = createPrimitiveId('tabs');
  const tabRefs: Array<HTMLButtonElement | undefined> = [];
  let listEl: HTMLDivElement | undefined;
  let lineEl: HTMLSpanElement | undefined;
  let prevLeft: number | null = null;
  let prevWidth: number | null = null;

  const resolvedSize = createMemo<TabsSize>(() => {
    if (props.size) return props.size;
    return props.variant === 'compact' ? 'compact' : 'regular';
  });

  const isIndexDisabled = (index: number): boolean =>
    Boolean(props.disabled || props.tabs[index]?.disabled);

  const tabId = (id: string): string => `${baseId}-tab-${id}`;
  const panelId = (id: string): string => `${baseId}-panel-${id}`;

  const activeTab = createMemo(
    () => props.tabs.find((tab) => tab.id === props.value) ?? props.tabs[0],
  );

  const tabIdsKey = createMemo(() => props.tabs.map((tab) => tab.id).join('\0'));

  const placeLine = (animate: boolean): void => {
    if (!lineEl || !listEl) return;
    const activeIndex = props.tabs.findIndex((tab) => tab.id === props.value);
    const activeBtn = activeIndex >= 0 ? tabRefs[activeIndex] : undefined;
    if (!activeBtn) {
      lineEl.style.visibility = 'hidden';
      prevLeft = null;
      prevWidth = null;
      return;
    }

    const listRect = listEl.getBoundingClientRect();
    const btnRect = activeBtn.getBoundingClientRect();
    if (btnRect.width <= 0) {
      lineEl.style.visibility = 'hidden';
      return;
    }

    const left = btnRect.left - listRect.left + listEl.scrollLeft;
    const width = btnRect.width;
    const fromLeft = prevLeft;
    const fromWidth = prevWidth;
    prevLeft = left;
    prevWidth = width;

    lineEl.style.left = `${left}px`;
    lineEl.style.width = `${width}px`;
    lineEl.style.visibility = 'visible';

    if (!animate || fromLeft === null || fromWidth === null || isInstantMotion()) {
      lineEl.style.transform = '';
      return;
    }
    const dx = fromLeft - left + currentTranslateX(lineEl);
    const sx = width > 0 ? fromWidth / width : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(sx - 1) < 0.01) return;
    void motionAnimate(
      lineEl,
      { transform: [`translateX(${dx}px) scaleX(${sx})`, 'none'] },
      { spring: 'soft' },
    );
  };

  let hasInitialized = false;
  createEffect(
    () => [props.value, tabIdsKey(), resolvedSize()] as const,
    () => {
      if (!hasInitialized) {
        hasInitialized = true;
        return;
      }
      placeLine(true);
    },
  );

  createEffect(
    () => undefined,
    () => {
      placeLine(false);
      if (typeof ResizeObserver === 'undefined' || !listEl) return;
      const resize = new ResizeObserver(() => placeLine(false));
      resize.observe(listEl);
      return () => resize.disconnect();
    },
  );

  const activateIndex = (index: number): void => {
    if (index < 0 || isIndexDisabled(index)) {
      return;
    }
    const next = props.tabs[index];
    if (next === undefined) {
      return;
    }
    props.onChange(next.id);
    tabRefs[index]?.focus();
  };

  const handleKeyDown = (index: number, event: KeyboardEvent): void => {
    if (props.disabled) {
      return;
    }
    const count = props.tabs.length;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      activateIndex(findNextEnabledWrap(count, index, 1, isIndexDisabled));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      activateIndex(findNextEnabledWrap(count, index, -1, isIndexDisabled));
    } else if (event.key === 'Home') {
      event.preventDefault();
      activateIndex(findEdgeEnabled(count, false, isIndexDisabled));
    } else if (event.key === 'End') {
      event.preventDefault();
      activateIndex(findEdgeEnabled(count, true, isIndexDisabled));
    }
  };

  const isCompact = (): boolean => resolvedSize() === 'compact';

  return (
    <div class="flex flex-col font-ui" data-tabs-size={resolvedSize()}>
      <div
        ref={(el) => {
          listEl = el;
          flipRef(el);
        }}
        role="tablist"
        aria-label={props.ariaLabel}
        data-size={resolvedSize()}
        class={isCompact() ? 'ura-tabs-list ura-tabs-compact-list' : 'ura-tabs-list'}
      >
        <For each={props.tabs}>
          {(tab, index) => {
            const isSelected = () => tab.id === props.value;
            const isDisabled = () => isIndexDisabled(index());

            return (
              <button
                data-flip-item
                ref={(el) => {
                  tabRefs[index()] = el;
                }}
                type="button"
                role="tab"
                id={tabId(tab.id)}
                aria-selected={isSelected() ? 'true' : 'false'}
                aria-controls={panelId(tab.id)}
                disabled={isDisabled()}
                aria-disabled={isDisabled() ? 'true' : undefined}
                tabindex={isSelected() && !isDisabled() ? 0 : -1}
                class={isCompact() ? 'ura-tabs-tab ura-tabs-compact-tab' : 'ura-tabs-tab'}
                onClick={() => {
                  if (!isDisabled()) {
                    props.onChange(tab.id);
                  }
                }}
                onKeyDown={(event) => handleKeyDown(index(), event)}
              >
                {tab.label}
              </button>
            );
          }}
        </For>
        <span
          ref={lineEl}
          aria-hidden="true"
          data-tabs-active-line="true"
          class="ura-tabs-active-line"
        />
      </div>
      <div
        id={panelId(activeTab()?.id ?? props.value)}
        role="tabpanel"
        aria-labelledby={tabId(activeTab()?.id ?? props.value)}
        aria-busy={props.loading ? 'true' : undefined}
        class={isCompact() ? 'ura-tabs-panel ura-tabs-compact-panel' : 'ura-tabs-panel'}
      >
        <Show when={props.loading}>
          <PrimitiveStatusNote loading text={props.loadingText} locale={props.locale} />
        </Show>
        <Show when={props.error !== undefined && props.error.length > 0}>
          <PrimitiveErrorNote message={props.error ?? ''} />
        </Show>
        {activeTab()?.panel}
      </div>
    </div>
  );
}
