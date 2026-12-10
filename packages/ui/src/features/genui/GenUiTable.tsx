import type { JSX } from '@solidjs/web';
import type { JsonPatchOp } from '@usagii/shared';
import { createMemo, createSignal, Show } from 'solid-js';
import { Badge } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { stripInlineBadgeMarkup } from '../../lib/inline-badges';
import { Pagination } from '../../primitives/controls/Pagination';
import { DataTable, type DataTableSort } from '../../primitives/display/DataTable';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiTableProps {
  readonly title?: string;
  readonly cols: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly sortable?: boolean;
  readonly pageSize?: number;
  readonly blockState: Readonly<Record<string, unknown>>;
  readonly onLocalPatch: (patches: readonly JsonPatchOp[]) => void;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders a GenUI `Table` macro embedded via `<EmbeddedSection />` with `<DataTable />` and
 * conditional `<Pagination />`, syncing sort state through non-blocking `/state` RFC 6902 patches.
 */
export function GenUiTable(props: GenUiTableProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [page, setPage] = createSignal(1);

  const sort = createMemo<DataTableSort | null>(() => {
    const col = props.blockState.sortCol;
    const dir = props.blockState.sortDir;
    if (typeof col === 'number' && Number.isInteger(col) && (dir === 'asc' || dir === 'desc')) {
      return { columnIndex: col, direction: dir };
    }
    return null;
  });

  const handleSortChange = (next: DataTableSort | null): void => {
    setPage(1);
    if (!next) {
      props.onLocalPatch([
        { op: 'add', path: '/state/sortCol', value: null },
        { op: 'add', path: '/state/sortDir', value: null },
      ]);
      return;
    }
    props.onLocalPatch([
      { op: 'add', path: '/state/sortCol', value: next.columnIndex },
      { op: 'add', path: '/state/sortDir', value: next.direction },
    ]);
  };

  const totalPages = createMemo(() => {
    const size = props.pageSize;
    if (!size || size <= 0 || props.rows.length <= size) return 1;
    return Math.ceil(props.rows.length / size);
  });

  const compareCell = (aRaw: string, bRaw: string): number => {
    const a = stripInlineBadgeMarkup(aRaw);
    const b = stripInlineBadgeMarkup(bRaw);
    const na = Number(a.replaceAll(',', '').trim());
    const nb = Number(b.replaceAll(',', '').trim());
    if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(na) && Number.isFinite(nb)) {
      return na - nb;
    }
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  };

  const sortedRows = createMemo(() => {
    const active = sort();
    if (!active || !props.sortable) return props.rows;
    const mul = active.direction === 'asc' ? 1 : -1;
    return [...props.rows].sort(
      (r1, r2) => mul * compareCell(r1[active.columnIndex] ?? '', r2[active.columnIndex] ?? ''),
    );
  });

  const visibleRows = createMemo(() => {
    const rows = sortedRows();
    const size = props.pageSize;
    if (!size || size <= 0 || rows.length <= size) return rows;
    const clampedPage = Math.max(1, Math.min(totalPages(), page()));
    const start = (clampedPage - 1) * size;
    return rows.slice(start, start + size);
  });

  return (
    <EmbeddedSection
      title={props.title}
      badge={
        <Show when={props.title && props.sortable}>
          <Badge tone="neutral">Sortable</Badge>
        </Show>
      }
      onQuote={props.onQuote}
    >
      <DataTable
        columns={props.cols}
        rows={visibleRows()}
        sortable={props.sortable}
        sort={sort()}
        onSortChange={handleSortChange}
        emptyMessage={t('genui.table.empty')}
      />
      <Show when={totalPages() > 1 && props.pageSize}>
        {(size) => (
          <Pagination
            page={page()}
            totalPages={totalPages()}
            totalItems={props.rows.length}
            pageSize={size()}
            onPageChange={setPage}
          />
        )}
      </Show>
    </EmbeddedSection>
  );
}
