import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import type { SupportedLocale } from '../../i18n/types';
import { createFlipList } from '../../primitives/motion';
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

/**
 * Props for {@link Tabs}.
 */
export interface TabsProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly tabs: readonly TabItem<T>[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly variant?: 'pills' | 'compact';
  readonly onChange: (value: T) => void;
}

const TAB_CLASS =
  'inline-flex items-center justify-center rounded-pill border border-solid border-transparent bg-element-fill-rest hover:bg-element-fill-hover hover:text-fg-primary aria-selected:bg-element-fill-selected aria-selected:border-border-strong aria-selected:text-fg-primary min-h-control-height px-control-padding-inline py-control-padding-block font-ui font-label text-body text-fg-secondary cursor-pointer disabled:cursor-not-allowed disabled:text-fg-disabled disabled:border-dashed disabled:border-border-strong focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

const PANEL_CLASS =
  'bg-bg-elevated rounded-panel border border-solid border-border-subtle p-3 text-body text-fg-secondary flex flex-col gap-2';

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

/**
 * Renders an accessible pill tablist and linked tabpanel with keyboard arrow/Home/End
 * navigation, roving tabIndex, and inline loading/error states.
 */
export function Tabs<T extends string = string>(props: TabsProps<T>): JSX.Element {
  const flipRef = createFlipList();
  const baseId = createPrimitiveId('tabs');
  const tabRefs: Array<HTMLButtonElement | undefined> = [];

  const isIndexDisabled = (index: number): boolean =>
    Boolean(props.disabled || props.tabs[index]?.disabled);

  const tabId = (id: string): string => `${baseId}-tab-${id}`;
  const panelId = (id: string): string => `${baseId}-panel-${id}`;

  const activeTab = createMemo(
    () => props.tabs.find((tab) => tab.id === props.value) ?? props.tabs[0],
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

  const isCompact = (): boolean => props.variant === 'compact';

  return (
    <div class={isCompact() ? 'flex flex-col font-ui' : 'flex flex-col gap-2 font-ui'}>
      <div
        ref={flipRef}
        role="tablist"
        aria-label={props.ariaLabel}
        class={isCompact() ? 'ura-tabs-compact-list' : 'relative flex flex-wrap gap-2'}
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
                class={isCompact() ? 'ura-tabs-compact-tab' : TAB_CLASS}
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
      </div>
      <div
        id={panelId(activeTab()?.id ?? props.value)}
        role="tabpanel"
        aria-labelledby={tabId(activeTab()?.id ?? props.value)}
        aria-busy={props.loading ? 'true' : undefined}
        class={isCompact() ? 'ura-tabs-compact-panel' : PANEL_CLASS}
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
