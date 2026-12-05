import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { DataTable, type DataTableSort } from '../src/primitives';

afterEach(cleanup);

describe('<DataTable /> primitive', () => {
  test('renders columns, rows, and empty state fallback', () => {
    const empty = render(() => (
      <DataTable columns={['Name', 'Count']} rows={[]} emptyMessage="Nothing here" />
    ));
    expect(empty.getByText('Nothing here')).toBeTruthy();

    const populated = render(() => (
      <DataTable
        caption="Metrics"
        columns={['Name', 'Count']}
        rows={[
          ['Alpha', '10'],
          ['Beta', '2'],
        ]}
      />
    ));
    expect(populated.getByText('Alpha')).toBeTruthy();
    expect(populated.getByText('10')).toBeTruthy();
  });

  test('cycles uncontrolled sort asc -> desc -> none with numeric awareness', () => {
    const view = render(() => (
      <DataTable
        sortable
        columns={['Item', 'Score']}
        rows={[
          ['C', '10'],
          ['A', '2'],
          ['B', '100'],
        ]}
      />
    ));

    const scoreBtn = view.getByRole('button', { name: 'Score' });
    const scoreHeader = scoreBtn.closest('th');
    expect(scoreHeader?.getAttribute('aria-sort')).toBe('none');

    const bodyOrder = () =>
      Array.from(view.container.querySelectorAll('tbody tr td:first-child')).map(
        (el) => el.textContent,
      );

    expect(bodyOrder()).toEqual(['C', 'A', 'B']);

    fireEvent.click(scoreBtn);
    expect(scoreHeader?.getAttribute('aria-sort')).toBe('ascending');
    expect(bodyOrder()).toEqual(['A', 'C', 'B']);

    fireEvent.click(scoreBtn);
    expect(scoreHeader?.getAttribute('aria-sort')).toBe('descending');
    expect(bodyOrder()).toEqual(['B', 'C', 'A']);

    fireEvent.click(scoreBtn);
    expect(scoreHeader?.getAttribute('aria-sort')).toBe('none');
    expect(bodyOrder()).toEqual(['C', 'A', 'B']);
  });

  test('supports controlled sort state via sort + onSortChange', () => {
    const [sort, setSort] = createSignal<DataTableSort | null>(null);
    const changes: Array<DataTableSort | null> = [];
    const view = render(() => (
      <DataTable
        sortable
        columns={['Name', 'Size']}
        rows={[
          ['zeta', '1'],
          ['alpha', '2'],
        ]}
        sort={sort()}
        onSortChange={(next) => {
          changes.push(next);
          setSort(next);
        }}
      />
    ));

    fireEvent.click(view.getByRole('button', { name: 'Name' }));
    expect(changes).toEqual([{ columnIndex: 0, direction: 'asc' }]);
    const firstRow = view.container.querySelector('tbody tr td:first-child');
    expect(firstRow?.textContent).toBe('alpha');
  });
});
