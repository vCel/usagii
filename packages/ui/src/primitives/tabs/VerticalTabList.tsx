import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, For, Show } from 'solid-js';
import { MiddleTruncate } from '../controls/MiddleTruncate';
import { X } from '../icon';
import { canAnimate, createFlipList, currentTranslate, motionAnimate, stopMotion } from '../motion';

const ACTIVE_LINE_HEIGHT = 16;

/** Group heading shown above the first row of its group (`index` variant only). */
export interface VerticalTabGroup {
  readonly id: string;
  readonly label: string;
}

/** One row of {@link VerticalTabList}. */
export interface VerticalTabItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  /** Secondary line or badge text (e.g. "exited"), shown muted after the label. */
  readonly detail?: string;
  readonly closable?: boolean;
  /** `index` variant: the group this row is listed under. */
  readonly group?: VerticalTabGroup;
}

/** Props for {@link VerticalTabList}. */
export interface VerticalTabListProps {
  readonly ariaLabel: string;
  readonly items: readonly VerticalTabItem[];
  readonly activeId: string | null;
  readonly onSelect: (id: string) => void;
  /** Fires only on pointer click or Enter/Space activation, not on arrow-key browsing. */
  readonly onActivate?: (id: string) => void;
  readonly onClose?: (id: string) => void;
  readonly closeLabel?: string;
  /**
   * `list` (default): flat stacked rows. `index`: compact icon rows in groups, each group headed by a
   * non-interactive label; the active row takes a fill and heavier weight (`<IndexTabsHost />`).
   */
  readonly variant?: 'list' | 'index';
  /** Optional `aria-controls` target (the panel the tabs drive). */
  readonly controls?: string;
  /** Optional id prefix so a panel can reference the active tab via `aria-labelledby`. */
  readonly idPrefix?: string;
  /**
   * `automatic` (default): arrow keys move focus and select. `manual`: arrow keys only move focus; click, Enter or
   * Space select (WAI-ARIA manual activation), for hosts where selecting can be costly or guarded.
   */
  readonly activation?: 'automatic' | 'manual';
  /**
   * `index` variant only: one accent line beside the active row that slides to each newly selected row on the
   * `soft` spring. Off by default, so hosts that do not ask for it render unchanged.
   */
  readonly activeLine?: boolean;
  /** Truncate long single-line labels in the middle (`head…tail`) instead of at the end. */
  readonly middleTruncate?: boolean;
}

/**
 * @primitive VerticalTabList
 * @invariants
 * - Stacked list rows (`8px` radius, never pills) in a `role="tablist"` with `aria-orientation="vertical"`.
 * - Roving tab stop: only the active row is tabbable; ArrowUp/ArrowDown/Home/End move and select (`activation="manual"`:
 *   move focus only, click/Enter/Space select), Delete closes the focused closable row. Arrow keys cross group headings.
 * - Close buttons overlay the fixed icon slot and appear only on hover or keyboard focus (shared
 *   `.ura-strip-tab` grammar with `<PaneTabBar />`), so revealing them never shifts the label.
 * - Rows enter, leave and reorder with FLIP motion (`createFlipList`).
 * - Domain-free: takes generic `{ id, label, icon, group }` items, never feature schemas.
 * - `variant="index"` renders icon rows; group headings are `aria-hidden` and never tab stops, so the accessible
 *   names stay the row labels. The active row is marked by fill and weight, never by colour alone.
 * - `activeLine` (index variant): a single `aria-hidden`, non-interactive line, centred on the active row's offset
 *   box and kept last in the list, glides between rows by a transform-only FLIP on the `soft` spring (no CSS
 *   transition). Selection and item changes animate; resizes re-anchor instantly; while the active row measures
 *   zero (collapsed narrow navigation, hidden during search) the line is hidden until it can be placed again.
 * @consumers Terminal sessions (`features/terminal`), `<IndexTabsHost />` (Settings hub), future browser vertical
 *   tabs, subagent/session lists
 */
export function VerticalTabList(props: VerticalTabListProps): JSX.Element {
  const flipRef = createFlipList();
  const isIndex = (): boolean => props.variant === 'index';
  let listEl: HTMLDivElement | undefined;
  let lineEl: HTMLSpanElement | undefined;
  let lineTop: number | null = null;
  const showLine = (): boolean => isIndex() && props.activeLine === true;

  const placeLine = (animate: boolean): void => {
    if (!showLine() || !lineEl || !listEl) return;
    const row = Array.from(listEl.querySelectorAll<HTMLElement>('[data-vtab]')).find(
      (node) =>
        node.getAttribute('data-vtab') === props.activeId &&
        !node.hasAttribute('data-motion-ghost'),
    );
    if (!row || row.offsetHeight === 0) {
      stopMotion(lineEl);
      lineEl.style.transform = '';
      lineEl.style.visibility = 'hidden';
      lineTop = null;
      return;
    }
    const top = row.offsetTop + (row.offsetHeight - ACTIVE_LINE_HEIGHT) / 2;
    const from = lineTop;
    lineEl.style.visibility = '';
    // Same anchor: leave any in-flight glide alone (a resize must not cut a selection animation short).
    if (from !== null && Math.abs(from - top) < 0.5) return;
    lineEl.style.top = `${top}px`;
    lineTop = top;
    if (!animate || from === null || !canAnimate(lineEl)) {
      stopMotion(lineEl);
      lineEl.style.transform = '';
      return;
    }
    const dy = from - top + currentTranslate(lineEl).y;
    if (Math.abs(dy) < 0.5) return;
    void motionAnimate(lineEl, { transform: [`translateY(${dy}px)`, 'none'] }, { spring: 'soft' });
  };

  const itemIds = createMemo<readonly string[]>(() => props.items.map((item) => item.id));
  const itemById = createMemo(() => {
    const map = new Map<string, VerticalTabItem>();
    for (const item of props.items) map.set(item.id, item);
    return map;
  });

  let hasInitialized = false;
  createEffect(
    () => [props.activeId, itemIds().join('\0'), showLine()] as const,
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

  const focusRow = (id: string): void => {
    const rows = Array.from(listEl?.querySelectorAll<HTMLElement>('[data-vtab]') ?? []);
    const row = rows.find((node) => node.getAttribute('data-vtab') === id);
    row?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent, index: number): void => {
    const items = props.items;
    let next: number | null = null;
    if (event.key === 'ArrowDown') next = Math.min(items.length - 1, index + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = items.length - 1;
    else if (event.key === 'Delete') {
      const item = items[index];
      if (item && item.closable !== false && props.onClose) {
        event.preventDefault();
        props.onClose(item.id);
      }
      return;
    }
    if (next === null) return;
    event.preventDefault();
    const target = items[next];
    if (!target) return;
    if (props.activation !== 'manual') props.onSelect(target.id);
    focusRow(target.id);
  };

  return (
    <div
      ref={(el) => {
        listEl = el;
        flipRef(el);
      }}
      role="tablist"
      aria-label={props.ariaLabel}
      aria-orientation="vertical"
      data-vertical-tab-list="true"
      data-variant={isIndex() ? 'index' : 'list'}
      class={
        isIndex()
          ? 'ura-vtab-index-list relative flex flex-col min-h-0'
          : 'relative flex flex-col gap-1 p-1 min-h-0 overflow-y-auto smart-scroll'
      }
    >
      <For each={itemIds()}>
        {(itemId, index) => {
          const item = (): VerticalTabItem =>
            itemById().get(itemId) ?? { id: itemId, label: itemId };
          const isActive = (): boolean => itemId === props.activeId;
          const closable = (): boolean => item().closable !== false && Boolean(props.onClose);
          const startsGroup = (): boolean => {
            const current = item();
            return (
              isIndex() &&
              current.group !== undefined &&
              (index() === 0 || props.items[index() - 1]?.group?.id !== current.group.id)
            );
          };
          // One reactive class string (no `classList`), so state changes never drop variant classes.
          const rowClass = (): string => {
            if (isIndex()) {
              return `ura-vtab-index ${isActive() ? 'text-fg-primary' : 'text-fg-secondary hover:text-fg-primary'}`;
            }
            return `ura-strip-tab ura-vtab flex h-8 shrink-0 items-center ${
              isActive()
                ? 'bg-element-fill-selected text-fg-primary'
                : 'bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary'
            }`;
          };
          return (
            <>
              <Show when={startsGroup()}>
                <div aria-hidden="true" class="ura-vtab-group-label">
                  {item().group?.label}
                </div>
              </Show>
              <div
                data-flip-item
                data-vtab={itemId}
                data-active={isActive() ? 'true' : 'false'}
                class={rowClass()}
                onAuxClick={(event) => {
                  if (event.button !== 1 || !closable()) return;
                  event.preventDefault();
                  props.onClose?.(itemId);
                }}
              >
                <button
                  type="button"
                  role="tab"
                  id={props.idPrefix ? `${props.idPrefix}-${itemId}` : undefined}
                  aria-controls={props.controls}
                  aria-selected={isActive() ? 'true' : 'false'}
                  tabindex={isActive() || (props.activeId === null && index() === 0) ? 0 : -1}
                  onClick={() => {
                    props.onSelect(itemId);
                    props.onActivate?.(itemId);
                  }}
                  onKeyDown={(event) => handleKeyDown(event, index())}
                  class={
                    isIndex()
                      ? 'ura-vtab-index-select'
                      : 'ura-tab-select flex h-full min-w-0 flex-1 items-center gap-2 border-0 bg-transparent text-caption font-label text-inherit cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring'
                  }
                >
                  <Show when={Boolean(item().icon) || closable()}>
                    <span
                      aria-hidden="true"
                      class={isIndex() ? 'ura-vtab-index-icon' : 'ura-tab-icon-slot'}
                    >
                      {item().icon?.()}
                    </span>
                  </Show>
                  <Show
                    when={props.middleTruncate}
                    fallback={
                      <span class="truncate min-w-0 flex-1 text-left" title={item().label}>
                        {item().label}
                      </span>
                    }
                  >
                    <MiddleTruncate text={item().label} class="min-w-0 flex-1 text-left" />
                  </Show>
                  <Show when={item().detail}>
                    {(detail) => <span class="ura-vtab-detail">{detail()}</span>}
                  </Show>
                </button>
                <Show when={closable()}>
                  <button
                    type="button"
                    tabindex={-1}
                    aria-label={`${props.closeLabel ?? 'Close'} ${item().label}`}
                    title={`${props.closeLabel ?? 'Close'} ${item().label}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      props.onClose?.(itemId);
                    }}
                    class="ura-tab-close border-0 bg-transparent text-fg-muted hover:text-fg-primary hover:bg-element-fill-hover cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring"
                  >
                    <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
                  </button>
                </Show>
              </div>
            </>
          );
        }}
      </For>
      <Show when={showLine()}>
        <span
          ref={(el) => {
            lineEl = el;
          }}
          aria-hidden="true"
          data-vtab-active-line="true"
          class="ura-vtab-active-line"
          style={{
            '--ura-vtab-active-line-height': `${ACTIVE_LINE_HEIGHT}px`,
            visibility: 'hidden',
          }}
        />
      </Show>
    </div>
  );
}
