import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { parseInlineBadgeSegments, stripInlineBadgeMarkup } from '../../lib/inline-badges';
import { SmartScrollArea } from '../controls/SmartScrollArea';
import { ArrowDown, ArrowUp, ArrowUpDown } from '../icon';

/** Sort state for {@link DataTable}. */
export interface DataTableSort {
  readonly columnIndex: number;
  readonly direction: 'asc' | 'desc';
}

/** Props for {@link DataTable}. */
export interface DataTableProps {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly sortable?: boolean;
  readonly sort?: DataTableSort | null;
  readonly onSortChange?: (next: DataTableSort | null) => void;
  readonly caption?: string;
  readonly emptyMessage?: string;
  readonly class?: string;
}

function compareCellValues(aRaw: string, bRaw: string): number {
  const aTrim = stripInlineBadgeMarkup(aRaw).trim();
  const bTrim = stripInlineBadgeMarkup(bRaw).trim();
  const aNum = Number(aTrim.replaceAll(',', ''));
  const bNum = Number(bTrim.replaceAll(',', ''));
  if (aTrim.length > 0 && bTrim.length > 0 && Number.isFinite(aNum) && Number.isFinite(bNum)) {
    return aNum - bNum;
  }
  return aTrim.localeCompare(bTrim, undefined, { numeric: true, sensitivity: 'base' });
}

function nextSortState(current: DataTableSort | null, columnIndex: number): DataTableSort | null {
  if (!current || current.columnIndex !== columnIndex) {
    return { columnIndex, direction: 'asc' };
  }
  if (current.direction === 'asc') {
    return { columnIndex, direction: 'desc' };
  }
  return null;
}

/**
 * @primitive DataTable
 * @invariants
 * - Generic, domain-free tabular display primitive with optional column sorting (`asc` -> `desc` -> unsorted).
 * - Uses `tabular-nums` alignment, keyboard-operable `<button type="button">` sort headers with `aria-sort`,
 *   and horizontal overflow containment via `<SmartScrollArea />`.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; zero raw color/length literals in TSX.
 * @consumers GenUI `Table` macro (`GenUiTable.tsx`), Diagnostics/Qualification metric tables, Usage breakdown views
 */
export function DataTable(props: DataTableProps): JSX.Element {
  const [uncontrolledSort, setUncontrolledSort] = createSignal<DataTableSort | null>(null);
  const isControlled = (): boolean => props.sort !== undefined;
  const activeSort = (): DataTableSort | null =>
    isControlled() ? (props.sort ?? null) : uncontrolledSort();

  const handleSortClick = (columnIndex: number): void => {
    if (!props.sortable) return;
    const next = nextSortState(activeSort(), columnIndex);
    if (!isControlled()) {
      setUncontrolledSort(next);
    }
    props.onSortChange?.(next);
  };

  const sortedRows = createMemo(() => {
    const sort = activeSort();
    if (!props.sortable || !sort) {
      return props.rows;
    }
    if (sort.columnIndex < 0 || sort.columnIndex >= props.columns.length) {
      return props.rows;
    }
    const factor = sort.direction === 'asc' ? 1 : -1;
    return props.rows
      .map((row, index) => ({ row, index }))
      .sort((left, right) => {
        const cmp = compareCellValues(
          left.row[sort.columnIndex] ?? '',
          right.row[sort.columnIndex] ?? '',
        );
        return cmp !== 0 ? cmp * factor : left.index - right.index;
      })
      .map((entry) => entry.row);
  });

  const ariaSortFor = (columnIndex: number): 'ascending' | 'descending' | 'none' | undefined => {
    if (!props.sortable) return undefined;
    const sort = activeSort();
    if (!sort || sort.columnIndex !== columnIndex) return 'none';
    return sort.direction === 'asc' ? 'ascending' : 'descending';
  };

  return (
    <SmartScrollArea
      class={cn('ura-data-table-frame', props.class)}
      viewportClass="overflow-x-auto"
      ariaLabel={props.caption}
    >
      <Show
        when={props.rows.length > 0}
        fallback={
          <div class="ura-data-table-empty font-ui text-caption text-fg-muted">
            {props.emptyMessage ?? 'No rows'}
          </div>
        }
      >
        <table class="ura-data-table font-ui">
          <Show when={props.caption}>
            {(caption) => <caption class="sr-only">{caption()}</caption>}
          </Show>
          <thead>
            <tr>
              <For each={props.columns}>
                {(column, index) => {
                  const sort = () => activeSort();
                  const isSorted = () => sort()?.columnIndex === index();
                  return (
                    <th scope="col" aria-sort={ariaSortFor(index())}>
                      <Show
                        when={props.sortable}
                        fallback={<span class="ura-data-table-head-label">{column}</span>}
                      >
                        <button
                          type="button"
                          class="ura-data-table-sort-btn"
                          data-sorted={isSorted() ? sort()?.direction : 'none'}
                          onClick={() => handleSortClick(index())}
                        >
                          <span class="truncate">{column}</span>
                          <Show
                            when={isSorted()}
                            fallback={
                              <ArrowUpDown
                                class="ura-data-table-sort-icon stroke-icon"
                                aria-hidden="true"
                              />
                            }
                          >
                            <Show
                              when={sort()?.direction === 'asc'}
                              fallback={
                                <ArrowDown
                                  class="ura-data-table-sort-icon stroke-icon"
                                  aria-hidden="true"
                                />
                              }
                            >
                              <ArrowUp
                                class="ura-data-table-sort-icon stroke-icon"
                                aria-hidden="true"
                              />
                            </Show>
                          </Show>
                        </button>
                      </Show>
                    </th>
                  );
                }}
              </For>
            </tr>
          </thead>
          <tbody>
            <For each={sortedRows()}>
              {(row) => (
                <tr>
                  <For each={props.columns}>
                    {(_, colIndex) => {
                      const raw = () => row[colIndex()] ?? '';
                      const segments = createMemo(() => parseInlineBadgeSegments(raw()));
                      return (
                        <td class={colIndex() === 0 ? 'font-ui font-label text-fg-primary' : 'font-code text-caption text-fg-secondary'}>
                          <Show when={raw().includes(':badge[')} fallback={raw()}>
                            <For each={segments()}>
                              {(seg) =>
                                seg.kind === 'badge' ? (
                                  <span
                                    class="ura-inline-badge"
                                    data-tone={seg.badge.tone}
                                    data-variant={seg.badge.variant}
                                    data-shape={seg.badge.shape}
                                  >
                                    {seg.badge.label}
                                  </span>
                                ) : (
                                  seg.text
                                )
                              }
                            </For>
                          </Show>
                        </td>
                      );
                    }}
                  </For>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </Show>
    </SmartScrollArea>
  );
}
