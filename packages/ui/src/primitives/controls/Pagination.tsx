import type { JSX } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { ChevronLeft, ChevronRight } from '../icon';

/** Props for {@link Pagination}. */
export interface PaginationProps {
  /** Current 1-based page number. */
  readonly page: number;
  /** Total number of pages (>= 1). */
  readonly totalPages: number;
  /** Invoked with the next 1-based page number when the user navigates. */
  readonly onPageChange: (nextPage: number) => void;
  /** Optional total item count; when paired with `pageSize`, renders `"Showing X–Y of Z"`. */
  readonly totalItems?: number;
  /** Optional items per page used to compute the `"Showing X–Y of Z"` summary. */
  readonly pageSize?: number;
  /** Optional accessible label for the pagination navigation landmark. */
  readonly ariaLabel?: string;
  /** Optional layout classes merged onto the outer container via `cn()`. */
  readonly class?: string;
}

type PageSlot = number | 'ellipsis-left' | 'ellipsis-right';

/** Computes compact page slots with ellipses for large page counts. */
export function computePaginationSlots(page: number, totalPages: number): readonly PageSlot[] {
  if (!Number.isSafeInteger(totalPages) || totalPages < 1) return [];
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const slots: PageSlot[] = [1];
  const start = Math.max(2, page - 1);
  const end = Math.min(totalPages - 1, page + 1);
  if (start > 2) slots.push('ellipsis-left');
  for (let p = start; p <= end; p += 1) slots.push(p);
  if (end < totalPages - 1) slots.push('ellipsis-right');
  slots.push(totalPages);
  return slots;
}

/**
 * @primitive Pagination
 * @invariants
 * - Renders a quiet embedded pagination bar (`9999px` pill page buttons, `tabular-nums`, `1px` top hairline).
 * - Clamps navigation strictly within `1..totalPages` and renders nothing when `totalPages <= 1`.
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiTable`, `DataTable`, long `StatusCards` / Inspector / Settings lists
 */
export function Pagination(props: PaginationProps): JSX.Element {
  const safeTotal = (): number => {
    const total = Math.floor(props.totalPages);
    return Number.isSafeInteger(total) ? Math.max(1, total) : 1;
  };
  const safePage = (): number => Math.max(1, Math.min(safeTotal(), Math.floor(props.page)));
  const slots = createMemo(() => computePaginationSlots(safePage(), safeTotal()));

  const rangeText = createMemo<string | null>(() => {
    const total = props.totalItems;
    const size = props.pageSize;
    if (total === undefined || size === undefined || total <= 0 || size <= 0) return null;
    const start = (safePage() - 1) * size + 1;
    const end = Math.min(total, safePage() * size);
    return `${start}–${end} of ${total}`;
  });

  const goTo = (next: number): void => {
    const clamped = Math.max(1, Math.min(safeTotal(), next));
    if (clamped !== safePage()) {
      props.onPageChange(clamped);
    }
  };

  return (
    <Show when={safeTotal() > 1}>
      <nav
        aria-label={props.ariaLabel ?? 'Pagination'}
        data-pagination="true"
        class={cn('ura-pagination', props.class)}
      >
        <Show when={rangeText()} fallback={<span />}>
          {(text) => <span class="ura-pagination-range">{text()}</span>}
        </Show>

        <div class="ura-pagination-pages">
          <button
            type="button"
            class="ura-page-btn"
            aria-label="Previous page"
            disabled={safePage() <= 1}
            onClick={() => goTo(safePage() - 1)}
          >
            <ChevronLeft class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
          </button>

          <For each={slots()}>
            {(slot) =>
              typeof slot === 'number' ? (
                <button
                  type="button"
                  class="ura-page-btn"
                  aria-current={slot === safePage() ? 'page' : undefined}
                  onClick={() => goTo(slot)}
                >
                  {slot}
                </button>
              ) : (
                <span class="ura-pagination-ellipsis" aria-hidden="true">
                  …
                </span>
              )
            }
          </For>

          <button
            type="button"
            class="ura-page-btn"
            aria-label="Next page"
            disabled={safePage() >= safeTotal()}
            onClick={() => goTo(safePage() + 1)}
          >
            <ChevronRight class="w-3.5 h-3.5 stroke-icon" aria-hidden="true" />
          </button>
        </div>
      </nav>
    </Show>
  );
}
