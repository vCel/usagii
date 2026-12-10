import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { ListDetailHost, type ListDetailItem } from '../src/primitives/list-detail';

const ITEMS = ['alpha', 'beta', 'gamma'] as const;

function setup(options: { readonly onAdd?: () => void; readonly addDisabled?: boolean } = {}) {
  const [selected, setSelected] = createSignal<string | null>('alpha');
  const [items, setItems] = createSignal<readonly ListDetailItem[]>(
    ITEMS.map((id) => ({ id, label: id.toUpperCase(), group: { id: 'g', label: 'Group' } })),
  );
  let detailMounts = 0;
  const view = render(() => (
    <ListDetailHost
      items={items()}
      selectedId={selected()}
      onSelect={setSelected}
      renderDetail={(id) => {
        detailMounts += 1;
        const label = () => items().find((item) => item.id === id)?.label ?? id;
        return <input aria-label="detail input" value={label()} />;
      }}
      listLabel="Things"
      backLabel="All things"
      emptyDetail={<p>Nothing selected</p>}
      addAction={
        options.onAdd
          ? { label: 'Add thing', onClick: options.onAdd, disabled: options.addDisabled }
          : undefined
      }
    />
  ));
  return { ...view, selected, setSelected, setItems, mounts: () => detailMounts };
}

describe('ListDetailHost', () => {
  afterEach(() => cleanup());

  test('index tablist semantics, roving tabindex, and keyboard selection', () => {
    const { getByRole, selected } = setup();
    expect(getByRole('tablist', { name: 'Things' })).toBeTruthy();
    const alpha = getByRole('tab', { name: 'ALPHA' });
    expect(alpha.getAttribute('aria-selected')).toBe('true');
    expect(alpha.tabIndex).toBe(0);
    expect(getByRole('tab', { name: 'BETA' }).tabIndex).toBe(-1);

    fireEvent.keyDown(alpha, { key: 'ArrowDown' });
    expect(selected()).toBe('beta');
    fireEvent.keyDown(getByRole('tab', { name: 'BETA' }), { key: 'End' });
    expect(selected()).toBe('gamma');
    fireEvent.keyDown(getByRole('tab', { name: 'GAMMA' }), { key: 'Home' });
    expect(selected()).toBe('alpha');
    fireEvent.keyDown(getByRole('tab', { name: 'ALPHA' }), { key: 'ArrowUp' });
    expect(selected()).toBe('alpha');
  });

  test('clicking a tab selects it; the detail region names the item and survives item replacement', () => {
    const { getByRole, setItems, mounts } = setup();
    fireEvent.click(getByRole('tab', { name: 'GAMMA' }));
    expect(getByRole('region', { name: 'GAMMA' })).toBeTruthy();
    const mountsAfterSelect = mounts();
    // Edits replace item objects; the detail for the same id must not remount (keeps focus).
    setItems((prev) => prev.map((item) => ({ ...item, label: `${item.label}!` })));
    expect(mounts()).toBe(mountsAfterSelect);
    expect((getByRole('textbox', { name: 'detail input' }) as HTMLInputElement).value).toBe(
      'GAMMA!',
    );
  });

  test('activating a tab opens the detail (narrow layout state) and Back returns to the list', () => {
    const { getByRole, container } = setup();
    const host = container.querySelector('.ura-list-detail') as HTMLElement;
    expect(host.dataset.detailOpen).toBe('false');
    fireEvent.click(getByRole('tab', { name: 'ALPHA' }));
    expect(host.dataset.detailOpen).toBe('true');
    fireEvent.click(getByRole('button', { name: 'All things' }));
    expect(host.dataset.detailOpen).toBe('false');
  });

  test('empty selection shows the fallback and addAction triggers its handler', () => {
    let added = 0;
    const { getByRole, getByText, setSelected } = setup({ onAdd: () => (added += 1) });
    setSelected(null);
    expect(getByText('Nothing selected')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Add thing' }));
    expect(added).toBe(1);
  });
});
