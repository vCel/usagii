import { createEffect, createSignal, type JSX, on, Show } from 'solid-js';
import { ChevronLeft, Plus } from '../icon';
import { motionAnimate } from '../motion/animate';
import { type VerticalTabItem, VerticalTabList } from '../tabs/VerticalTabList';

/** One list entry of {@link ListDetailHost}: the same shape as a Settings sidebar row. */
export type ListDetailItem = Pick<VerticalTabItem, 'id' | 'label' | 'icon' | 'detail' | 'group'>;

/** Trailing "add" row under the list (e.g. "New subagent", "Add provider"). */
export interface ListDetailAddAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly disabled?: boolean;
}

/** Props for {@link ListDetailHost}. */
export interface ListDetailHostProps {
  readonly items: readonly ListDetailItem[];
  /** Controlled selection; `null` (or an id not in `items`) shows `emptyDetail`. */
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
  /**
   * Detail for the selected id, mounted once per selected id (an edit that changes the item keeps
   * the detail mounted, so inputs keep focus); read live data by id inside.
   */
  readonly renderDetail: (id: string) => JSX.Element;
  /** Accessible name of the list (a vertical tablist). */
  readonly listLabel: string;
  readonly addAction?: ListDetailAddAction;
  readonly emptyDetail?: JSX.Element;
  /** Label of the narrow-layout Back button (default `listLabel`). */
  readonly backLabel?: string;
  /** Truncate long single-line list labels in the middle (`head…tail`) instead of at the end. */
  readonly middleTruncate?: boolean;
}

/**
 * @primitive ListDetailHost
 * @invariants
 * - Domain-free, controlled list + detail split: the caller owns `items`, `selectedId` and the
 *   detail content; the host owns layout, selection semantics and motion. Zero `features/*`,
 *   `adapters/*` or shared-schema imports.
 * - The list is a `<VerticalTabList variant="index" activeLine />`: the Settings sidebar's own row
 *   grammar (32px `8px`-radius rows, 16px icons, sentence-case group labels, accent-subtle fill and
 *   one sliding accent line). ↑/↓/Home/End select; click / Enter / Space also open the detail on
 *   narrow layouts. An optional `addAction` renders one muted "+" row after the list.
 * - Flat: no outer card. A sticky list column and the detail sit side by side, divided by a single
 *   `--ura-border-subtle` hairline; both size to content (the page scrolls, never a nested
 *   scroller). Below a `720px` container width it is one column: the list, and opening a row swaps
 *   to the detail with a Back button (focus returns to the row).
 * - Selection change re-enters the detail with a critically damped `pane` spring (opacity + 6px
 *   rise); instant / reduced motion applies the end state at once (`motionAnimate`).
 * @consumers `SubagentsSettingsPanel` (Settings › Subagents); intended for Providers, Harnesses and
 *   Extensions settings
 */
export function ListDetailHost(props: ListDetailHostProps): JSX.Element {
  const [detailOpen, setDetailOpen] = createSignal(false);
  let listEl: HTMLDivElement | undefined;
  let detailEl: HTMLDivElement | undefined;

  const hasSelection = (): boolean =>
    props.selectedId !== null && props.items.some((item) => item.id === props.selectedId);
  const selectedLabel = (): string =>
    props.items.find((item) => item.id === props.selectedId)?.label ?? props.listLabel;

  const back = (): void => {
    setDetailOpen(false);
    const id = props.selectedId;
    if (!id) return;
    queueMicrotask(() => {
      const row = Array.from(listEl?.querySelectorAll<HTMLElement>('[data-vtab]') ?? []).find(
        (node) => node.getAttribute('data-vtab') === id,
      );
      row?.querySelector<HTMLElement>('[role="tab"]')?.focus();
    });
  };

  createEffect(
    on(
      () => props.selectedId,
      (id, prev) => {
        if (prev === undefined || id === prev || !detailEl) return;
        motionAnimate(
          detailEl,
          { opacity: [0, 1], transform: ['translateY(6px)', 'translateY(0px)'] },
          { spring: 'pane' },
        );
      },
    ),
  );

  return (
    <div class="ura-list-detail" data-detail-open={detailOpen() ? 'true' : 'false'}>
      <div class="ura-list-detail-grid">
        <div ref={(el) => (listEl = el)} class="ura-list-detail-list">
          <VerticalTabList
            variant="index"
            activeLine
            middleTruncate={props.middleTruncate}
            ariaLabel={props.listLabel}
            items={props.items}
            activeId={hasSelection() ? props.selectedId : null}
            onSelect={(id) => {
              if (id !== props.selectedId) props.onSelect(id);
            }}
            onActivate={() => setDetailOpen(true)}
          />
          <Show when={props.addAction}>
            {(action) => (
              <button
                type="button"
                class="ura-list-detail-add"
                disabled={action().disabled}
                onClick={() => action().onClick()}
              >
                <span aria-hidden="true" class="ura-vtab-index-icon">
                  <Plus class="stroke-icon" />
                </span>
                <span class="truncate">{action().label}</span>
              </button>
            )}
          </Show>
        </div>

        <section class="ura-list-detail-pane" aria-label={selectedLabel()}>
          <button type="button" class="ura-list-detail-back" onClick={back}>
            <ChevronLeft class="stroke-icon w-4 h-4" aria-hidden="true" />
            {props.backLabel ?? props.listLabel}
          </button>
          <div ref={(el) => (detailEl = el)} class="ura-list-detail-body">
            <Show
              when={hasSelection() ? props.selectedId : null}
              keyed
              fallback={props.emptyDetail}
            >
              {(id) => props.renderDetail(id)}
            </Show>
          </div>
        </section>
      </div>
    </div>
  );
}
