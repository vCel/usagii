import type { JsonPatchOp } from '@usagii/shared';
import { createMemo, type JSX } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { DataTable, type DataTableSort } from '../../primitives/display/DataTable';

export interface GenUiTableProps {
  readonly cols: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly sortable?: boolean;
  readonly blockState: Readonly<Record<string, unknown>>;
  readonly onLocalPatch: (patches: readonly JsonPatchOp[]) => void;
}

/**
 * Renders a GenUI `Table` macro using `<DataTable />` inside `<CollapsibleCard />`,
 * syncing sort state through non-blocking `/state` RFC 6902 patches.
 */
export function GenUiTable(props: GenUiTableProps): JSX.Element {
  const t = usePrimitiveTranslate();

  const sort = createMemo<DataTableSort | null>(() => {
    const col = props.blockState.sortCol;
    const dir = props.blockState.sortDir;
    if (typeof col === 'number' && Number.isInteger(col) && (dir === 'asc' || dir === 'desc')) {
      return { columnIndex: col, direction: dir };
    }
    return null;
  });

  const handleSortChange = (next: DataTableSort | null): void => {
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

  return (
    <div class="ura-genui-bare">
      <DataTable
        columns={props.cols}
        rows={props.rows}
        sortable={props.sortable}
        sort={sort()}
        onSortChange={handleSortChange}
        emptyMessage={t('genui.table.empty')}
      />
    </div>
  );
}
