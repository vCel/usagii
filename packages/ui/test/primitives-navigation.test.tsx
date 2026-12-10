import { beforeAll, describe, expect, mock, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { flush } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { CATALOGS, createI18n } from '../src/i18n/catalog';
import type { SupportedLocale } from '../src/i18n/types';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { createVirtualizer } from '../src/primitives/virtual';

const LIST_MODULE = '../src/components/primitives/List';
const VIRTUAL_LIST_MODULE = '../src/components/primitives/VirtualList';
const TABS_MODULE = '../src/components/primitives/Tabs';
const SEGMENTED_CONTROL_MODULE = '../src/components/primitives/SegmentedControl';

interface ListItemRenderState {
  readonly selected: boolean;
  readonly active: boolean;
}

interface ListProps<T> {
  readonly items: readonly T[];
  readonly getKey: (item: T, index: number) => string;
  readonly renderItem: (item: T, index: number, state: ListItemRenderState) => JSX.Element;
  readonly selectedKey?: string;
  readonly disabledKeys?: ReadonlySet<string>;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly emptyText?: string;
  readonly locale?: SupportedLocale;
  readonly onSelect?: (item: T, index: number) => void;
}

interface VirtualListProps<T> extends ListProps<T> {
  readonly estimateSize?: number;
  readonly overscan?: number;
  readonly initialViewportHeight?: number;
}

interface TabItem<T extends string = string> {
  readonly id: T;
  readonly label: JSX.Element;
  readonly panel: JSX.Element;
  readonly disabled?: boolean;
}

interface TabsProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly tabs: readonly TabItem<T>[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

interface SegmentOption<T extends string = string> {
  readonly value: T;
  readonly label: JSX.Element;
  readonly disabled?: boolean;
}

interface SegmentedControlProps<T extends string = string> {
  readonly ariaLabel: string;
  readonly options: readonly SegmentOption<T>[];
  readonly value: T;
  readonly disabled?: boolean;
  readonly loading?: boolean;
  readonly loadingText?: string;
  readonly error?: string;
  readonly locale?: SupportedLocale;
  readonly onChange: (value: T) => void;
}

interface ListModule {
  readonly List: <T>(props: ListProps<T>) => JSX.Element;
}

interface VirtualListModule {
  readonly VirtualList: <T>(props: VirtualListProps<T>) => JSX.Element;
}

interface TabsModule {
  readonly Tabs: <T extends string = string>(props: TabsProps<T>) => JSX.Element;
}

interface SegmentedControlModule {
  readonly SegmentedControl: <T extends string = string>(
    props: SegmentedControlProps<T>,
  ) => JSX.Element;
}

interface SampleRow {
  readonly id: string;
  readonly label: string;
}

function makeRows(count: number, prefix = 'item'): SampleRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    label: `Row ${prefix}-${index}`,
  }));
}

function expectClasses(element: Element, expected: readonly string[]): void {
  const tokens = new Set((element.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
  for (const token of expected) {
    expect(tokens.has(token), `expected class "${token}" on ${element.tagName}`).toBe(true);
  }
}

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected item at index ${index}`);
  }
  return item;
}

const LIST_VIEWPORT_CLASSES = [
  'bg-bg-elevated',
  'rounded-panel',
  'border-border-subtle',
  'overflow-y-auto',
  'p-2',
  'scrollbar-ura',
] as const;

const LIST_OPTION_CLASSES = [
  'rounded-pill',
  'bg-element-fill-rest',
  'hover:bg-element-fill-hover',
  'aria-selected:bg-element-fill-selected',
  'aria-selected:border-border-strong',
  'min-h-control-height',
] as const;

describe('List primitive', () => {
  let listMod: ListModule;

  beforeAll(async () => {
    listMod = (await import(LIST_MODULE)) as unknown as ListModule;
  });

  test('renders listbox viewport, pill options with token classes, and selected state', () => {
    const items = makeRows(3);
    const { getByRole, getAllByRole } = render(() => (
      <listMod.List
        items={items}
        getKey={(item) => item.id}
        selectedKey="item-1"
        ariaLabel="Session history"
        renderItem={(item, _index, state) => (
          <span
            data-selected={String(state.selected)}
            data-active={String(state.active)}
          >{`${item.label}`}</span>
        )}
      />
    ));

    const listbox = getByRole('listbox');
    expect(listbox.getAttribute('aria-label')).toBe('Session history');
    expectClasses(listbox, LIST_VIEWPORT_CLASSES);

    const options = getAllByRole('option');
    expect(options).toHaveLength(3);
    for (const option of options) {
      expectClasses(option, LIST_OPTION_CLASSES);
    }

    expect(options[0]?.getAttribute('aria-selected')).toBe('false');
    expect(options[1]?.getAttribute('aria-selected')).toBe('true');
    expect(options[2]?.getAttribute('aria-selected')).toBe('false');
    expect(options[1]?.getAttribute('tabindex')).toBe('0');
    expect(options[0]?.getAttribute('tabindex')).toBe('-1');
    expect(options[2]?.getAttribute('tabindex')).toBe('-1');
    expect(options[1]?.querySelector('span')?.getAttribute('data-selected')).toBe('true');
  });

  test('renders localized empty state and supports explicit emptyText and provider locales', () => {
    document.documentElement.lang = 'en';
    const first = render(() => (
      <listMod.List
        items={[] as SampleRow[]}
        getKey={(item) => item.id}
        ariaLabel="Empty list"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(first.queryAllByRole('option')).toHaveLength(0);
    expect(first.getByRole('listbox').textContent).toContain(CATALOGS.en['primitive.emptyList']);
    first.unmount();

    const i18n = createI18n('ja');
    const second = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <listMod.List
          items={[] as SampleRow[]}
          getKey={(item) => item.id}
          ariaLabel="Localized empty list"
          renderItem={(item) => <span>{item.label}</span>}
        />
      </PrimitiveI18nProvider>
    ));

    expect(second.getByRole('listbox').textContent).toContain(CATALOGS.ja['primitive.emptyList']);
    second.unmount();

    const third = render(() => (
      <listMod.List
        items={[] as SampleRow[]}
        getKey={(item) => item.id}
        ariaLabel="Custom empty list"
        emptyText="No themes imported"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(third.getByRole('listbox').textContent).toContain('No themes imported');
  });

  test('manages roving tabIndex, skips disabled items on arrow/Home/End, and selects via Enter/Space/click', () => {
    const items = makeRows(4);
    const onSelect = mock((_item: SampleRow, _index: number) => {});
    const disabledKeys = new Set<string>(['item-1']);

    const { getAllByRole } = render(() => (
      <listMod.List
        items={items}
        getKey={(item) => item.id}
        disabledKeys={disabledKeys}
        ariaLabel="Navigable rows"
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const options = getAllByRole('option');
    expect(at(options, 0).getAttribute('tabindex')).toBe('0');
    expect(at(options, 1).getAttribute('aria-disabled')).toBe('true');
    expect(at(options, 1).getAttribute('tabindex')).toBe('-1');

    at(options, 0).focus();
    fireEvent.keyDown(at(options, 0), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(at(options, 2));
    expect(at(options, 2).getAttribute('tabindex')).toBe('0');
    expect(at(options, 0).getAttribute('tabindex')).toBe('-1');

    fireEvent.keyDown(at(options, 2), { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(items[2], 2);

    fireEvent.keyDown(at(options, 2), { key: 'End' });
    expect(document.activeElement).toBe(at(options, 3));
    expect(at(options, 3).getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(at(options, 3), { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith(items[3], 3);

    fireEvent.keyDown(at(options, 3), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(at(options, 2));

    fireEvent.keyDown(at(options, 2), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(at(options, 0));

    fireEvent.keyDown(at(options, 3), { key: 'Home' });
    expect(document.activeElement).toBe(at(options, 0));

    fireEvent.click(at(options, 1));
    expect(onSelect).toHaveBeenCalledTimes(2);

    fireEvent.click(at(options, 3));
    expect(onSelect).toHaveBeenCalledTimes(3);
    expect(onSelect).toHaveBeenLastCalledWith(items[3], 3);
  });

  test('renders disabled, loading, and error states cleanly', () => {
    const items = makeRows(2);
    const onSelect = mock((_item: SampleRow, _index: number) => {});

    const disabledView = render(() => (
      <listMod.List
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Disabled list"
        disabled
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const disabledListbox = disabledView.getByRole('listbox');
    expect(disabledListbox.getAttribute('aria-disabled')).toBe('true');
    const disabledOptions = disabledView.getAllByRole('option');
    for (const option of disabledOptions) {
      expect(option.getAttribute('aria-disabled')).toBe('true');
      expect(option.getAttribute('tabindex')).toBe('-1');
    }
    fireEvent.click(disabledOptions[0] as HTMLElement);
    fireEvent.keyDown(disabledOptions[0] as HTMLElement, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const loadingView = render(() => (
      <listMod.List
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Loading list"
        loading
        locale="zh-Hans"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(loadingView.getByRole('listbox').getAttribute('aria-busy')).toBe('true');
    const status = loadingView.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain(CATALOGS['zh-Hans']['primitive.loading']);
    loadingView.unmount();

    const errorView = render(() => (
      <listMod.List
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Error list"
        loading
        loadingText="Fetching history"
        error="Failed to load rows"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(errorView.getByRole('status').textContent).toContain('Fetching history');
    const alert = errorView.getByRole('alert');
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(alert.textContent).toContain('Failed to load rows');
    expectClasses(alert, ['border-safety-error-border', 'text-safety-error-fg']);
  });
});

describe('VirtualList primitive', () => {
  let virtualListMod: VirtualListModule;

  beforeAll(async () => {
    virtualListMod = (await import(VIRTUAL_LIST_MODULE)) as unknown as VirtualListModule;
  });

  test('renders only the virtualized window slice via @tanstack/solid-virtual on 200 items', () => {
    expect(typeof createVirtualizer).toBe('function');

    const items = makeRows(200);
    const { getByRole, getAllByRole } = render(() => (
      <virtualListMod.VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Virtual history"
        estimateSize={40}
        initialViewportHeight={160}
        overscan={2}
        selectedKey="item-1"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox');
    expect(viewport.getAttribute('aria-label')).toBe('Virtual history');
    expectClasses(viewport, LIST_VIEWPORT_CLASSES);

    const options = getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThan(20);
    for (const option of options) {
      expectClasses(option, LIST_OPTION_CLASSES);
    }

    const renderedText = options.map((option) => option.textContent ?? '');
    expect(renderedText.some((text) => text.includes('Row item-0'))).toBe(true);
    expect(renderedText.some((text) => text.includes('Row item-150'))).toBe(false);
  });

  test('re-applies a changed overscan option while the item count stays fixed', () => {
    const items = makeRows(200);
    const [overscan, setOverscan] = createSignal(0);
    const { getAllByRole } = render(() => (
      <virtualListMod.VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Overscan virtual history"
        estimateSize={40}
        initialViewportHeight={160}
        overscan={overscan()}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const before = getAllByRole('option').length;
    expect(before).toBeLessThanOrEqual(5);

    setOverscan(10);
    flush();

    const after = getAllByRole('option');
    expect(after.length).toBe(before + 10);
    expect(after.some((option) => option.textContent?.includes('Row item-10'))).toBe(true);
  });

  test('updates the rendered virtual window around index 10 when scrollTop changes', () => {
    const items = makeRows(200);
    const { getByRole, getAllByRole } = render(() => (
      <virtualListMod.VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Scrollable virtual history"
        estimateSize={40}
        initialViewportHeight={160}
        overscan={2}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox') as HTMLElement;
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);

    const options = getAllByRole('option');
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThan(20);

    const renderedText = options.map((option) => option.textContent ?? '');
    expect(renderedText.some((text) => text.includes('Row item-10'))).toBe(true);
    expect(renderedText.some((text) => text.includes('Row item-0'))).toBe(false);
  });

  test('preserves scrollTop anchor when items are prepended and leaves scrollTop unchanged on append', () => {
    const estimateSize = 40;
    const [items, setItems] = createSignal<SampleRow[]>(makeRows(200));

    const { getByRole } = render(() => (
      <virtualListMod.VirtualList
        items={items()}
        getKey={(item) => item.id}
        ariaLabel="Anchored virtual history"
        estimateSize={estimateSize}
        initialViewportHeight={160}
        overscan={2}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox') as HTMLElement;
    viewport.scrollTop = 400;
    fireEvent.scroll(viewport);

    const prepended = makeRows(5, 'prepended');
    setItems((current) => [...prepended, ...current]);
    expect(viewport.scrollTop).toBe(400 + 5 * estimateSize);

    fireEvent.scroll(viewport);
    const renderedAfterPrepend = Array.from(viewport.querySelectorAll('[role="option"]')).map(
      (option) => option.textContent ?? '',
    );
    expect(renderedAfterPrepend.some((text) => text.includes('Row item-10'))).toBe(true);

    const appended = makeRows(5, 'appended');
    setItems((current) => [...current, ...appended]);
    expect(viewport.scrollTop).toBe(400 + 5 * estimateSize);
  });

  test('supports ArrowDown, ArrowUp, Home, End, Enter, Space and scrolls offscreen targets into view', () => {
    const items = makeRows(200);
    const onSelect = mock((_item: SampleRow, _index: number) => {});
    const disabledKeys = new Set<string>(['item-1']);

    const { getByRole, getAllByRole } = render(() => (
      <virtualListMod.VirtualList
        items={items}
        getKey={(item) => item.id}
        disabledKeys={disabledKeys}
        ariaLabel="Keyboard virtual history"
        estimateSize={40}
        initialViewportHeight={160}
        overscan={2}
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    const viewport = getByRole('listbox') as HTMLElement;
    const initialOptions = getAllByRole('option');
    expect(initialOptions[0]?.getAttribute('tabindex')).toBe('0');

    (initialOptions[0] as HTMLElement).focus();
    fireEvent.keyDown(initialOptions[0] as HTMLElement, { key: 'ArrowDown' });
    const afterDown = getAllByRole('option').find((option) =>
      (option.textContent ?? '').includes('Row item-2'),
    );
    expect(afterDown?.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(afterDown as HTMLElement, { key: 'ArrowUp' });
    const afterUp = getAllByRole('option').find((option) =>
      (option.textContent ?? '').includes('Row item-0'),
    );
    expect(afterUp?.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(afterUp as HTMLElement, { key: 'End' });
    expect(viewport.scrollTop).toBeGreaterThan(0);
    fireEvent.scroll(viewport);

    const lastOption = getAllByRole('option').find((option) =>
      (option.textContent ?? '').includes('Row item-199'),
    );
    expect(lastOption).toBeTruthy();
    expect(lastOption?.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(lastOption as HTMLElement, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenLastCalledWith(items[199], 199);

    fireEvent.keyDown(lastOption as HTMLElement, { key: 'Home' });
    expect(viewport.scrollTop).toBe(0);
    fireEvent.scroll(viewport);

    const firstOption = getAllByRole('option').find((option) =>
      (option.textContent ?? '').includes('Row item-0'),
    );
    expect(firstOption).toBeTruthy();
    expect(firstOption?.getAttribute('tabindex')).toBe('0');

    fireEvent.keyDown(firstOption as HTMLElement, { key: ' ' });
    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenLastCalledWith(items[0], 0);
  });

  test('renders disabled, loading, error, and empty states', () => {
    const onSelect = mock((_item: SampleRow, _index: number) => {});

    const emptyView = render(() => (
      <virtualListMod.VirtualList
        items={[] as SampleRow[]}
        getKey={(item) => item.id}
        ariaLabel="Empty virtual list"
        locale="zh-Hant"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(emptyView.queryAllByRole('option')).toHaveLength(0);
    expect(emptyView.getByRole('listbox').textContent).toContain(
      CATALOGS['zh-Hant']['primitive.emptyList'],
    );
    emptyView.unmount();

    const items = makeRows(10);
    const disabledView = render(() => (
      <virtualListMod.VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Disabled virtual list"
        estimateSize={40}
        initialViewportHeight={160}
        disabled
        onSelect={onSelect}
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(disabledView.getByRole('listbox').getAttribute('aria-disabled')).toBe('true');
    const disabledOptions = disabledView.getAllByRole('option');
    expect(disabledOptions[0]?.getAttribute('aria-disabled')).toBe('true');
    expect(disabledOptions[0]?.getAttribute('tabindex')).toBe('-1');
    fireEvent.click(disabledOptions[0] as HTMLElement);
    expect(onSelect).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const statusErrorView = render(() => (
      <virtualListMod.VirtualList
        items={items}
        getKey={(item) => item.id}
        ariaLabel="Status virtual list"
        estimateSize={40}
        initialViewportHeight={160}
        loading
        loadingText="Loading rows 105-120"
        error="Failed to load virtual slice"
        renderItem={(item) => <span>{item.label}</span>}
      />
    ));

    expect(statusErrorView.getByRole('listbox').getAttribute('aria-busy')).toBe('true');
    const status = statusErrorView.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain('Loading rows 105-120');
    const alert = statusErrorView.getByRole('alert');
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(alert.textContent).toContain('Failed to load virtual slice');
    expectClasses(alert, ['border-safety-error-border', 'text-safety-error-fg']);
  });
});

describe('Tabs primitive', () => {
  let tabsMod: TabsModule;

  beforeAll(async () => {
    tabsMod = (await import(TABS_MODULE)) as unknown as TabsModule;
  });

  type SectionId = 'appearance' | 'shortcuts' | 'safety' | 'diagnostics';

  const sampleTabs: readonly TabItem<SectionId>[] = [
    { id: 'appearance', label: 'Appearance', panel: <p>Appearance panel body</p> },
    { id: 'shortcuts', label: 'Shortcuts', panel: <p>Shortcuts panel body</p>, disabled: true },
    { id: 'safety', label: 'Safety', panel: <p>Safety panel body</p> },
    { id: 'diagnostics', label: 'Diagnostics', panel: <p>Diagnostics panel body</p> },
  ];

  test('renders tablist, pill tabs with springy press classes, and linked tabpanel ARIA', () => {
    const [activeTab, setActiveTab] = createSignal<SectionId>('appearance');

    const { getByRole, getAllByRole } = render(() => (
      <tabsMod.Tabs
        ariaLabel="Settings sections"
        tabs={sampleTabs}
        value={activeTab()}
        onChange={setActiveTab}
      />
    ));

    const tablist = getByRole('tablist');
    expect(tablist.getAttribute('aria-label')).toBe('Settings sections');

    const tabs = getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    for (const tab of tabs) {
      expect(tab.tagName).toBe('BUTTON');
      expect(tab.getAttribute('type')).toBe('button');
      expectClasses(tab, [
        'rounded-pill',
        'bg-element-fill-rest',
        'aria-selected:bg-element-fill-selected',
        'aria-selected:border-border-strong',
      ]);
    }

    const panel = getByRole('tabpanel');
    expectClasses(panel, ['bg-bg-elevated', 'rounded-panel']);
    expect(panel.textContent).toContain('Appearance panel body');

    const firstTab = tabs[0] as HTMLButtonElement;
    expect(firstTab.getAttribute('aria-selected')).toBe('true');
    expect(firstTab.getAttribute('tabindex')).toBe('0');
    expect(firstTab.id.length).toBeGreaterThan(0);
    expect(panel.id.length).toBeGreaterThan(0);
    expect(firstTab.getAttribute('aria-controls')).toBe(panel.id);
    expect(panel.getAttribute('aria-labelledby')).toBe(firstTab.id);

    expect(tabs[1]?.hasAttribute('disabled')).toBe(true);
    expect(tabs[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(tabs[1]?.getAttribute('tabindex')).toBe('-1');
    expect(tabs[2]?.getAttribute('aria-selected')).toBe('false');
    expect(tabs[2]?.getAttribute('tabindex')).toBe('-1');
  });

  test('moves focus and selection with ArrowRight, ArrowLeft, Home, End while skipping disabled tabs and wrapping', () => {
    const [activeTab, setActiveTab] = createSignal<SectionId>('appearance');
    const onChange = mock((next: SectionId) => {
      setActiveTab(next);
    });

    const { getAllByRole, getByRole } = render(() => (
      <tabsMod.Tabs
        ariaLabel="Keyboard tabs"
        tabs={sampleTabs}
        value={activeTab()}
        onChange={onChange}
      />
    ));

    const tabs = getAllByRole('tab') as HTMLButtonElement[];
    at(tabs, 0).focus();

    fireEvent.keyDown(at(tabs, 0), { key: 'ArrowRight' });
    expect(activeTab()).toBe('safety');
    expect(document.activeElement).toBe(at(tabs, 2));
    expect(at(tabs, 2).getAttribute('aria-selected')).toBe('true');
    expect(at(tabs, 2).getAttribute('tabindex')).toBe('0');
    expect(getByRole('tabpanel').textContent).toContain('Safety panel body');

    fireEvent.keyDown(at(tabs, 2), { key: 'ArrowRight' });
    expect(activeTab()).toBe('diagnostics');
    expect(document.activeElement).toBe(at(tabs, 3));

    fireEvent.keyDown(at(tabs, 3), { key: 'ArrowRight' });
    expect(activeTab()).toBe('appearance');
    expect(document.activeElement).toBe(at(tabs, 0));

    fireEvent.keyDown(at(tabs, 0), { key: 'ArrowLeft' });
    expect(activeTab()).toBe('diagnostics');
    expect(document.activeElement).toBe(at(tabs, 3));

    fireEvent.keyDown(at(tabs, 3), { key: 'Home' });
    expect(activeTab()).toBe('appearance');
    expect(document.activeElement).toBe(at(tabs, 0));

    fireEvent.keyDown(at(tabs, 0), { key: 'End' });
    expect(activeTab()).toBe('diagnostics');
    expect(document.activeElement).toBe(at(tabs, 3));

    fireEvent.click(at(tabs, 1));
    expect(activeTab()).toBe('diagnostics');

    fireEvent.click(at(tabs, 2));
    expect(activeTab()).toBe('safety');
  });

  test('renders disabled, loading, and error states', () => {
    const onChange = mock((_next: SectionId) => {});

    const disabledView = render(() => (
      <tabsMod.Tabs
        ariaLabel="Disabled tabs"
        tabs={sampleTabs}
        value="appearance"
        disabled
        onChange={onChange}
      />
    ));

    const disabledTabs = disabledView.getAllByRole('tab') as HTMLButtonElement[];
    for (const tab of disabledTabs) {
      expect(tab.disabled).toBe(true);
      expect(tab.getAttribute('aria-disabled')).toBe('true');
    }
    fireEvent.click(disabledTabs[2] as HTMLElement);
    fireEvent.keyDown(disabledTabs[0] as HTMLElement, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const loadingView = render(() => (
      <tabsMod.Tabs
        ariaLabel="Loading tabs"
        tabs={sampleTabs}
        value="appearance"
        loading
        locale="ja"
        onChange={onChange}
      />
    ));

    expect(loadingView.getByRole('tabpanel').getAttribute('aria-busy')).toBe('true');
    const status = loadingView.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain(CATALOGS.ja['primitive.loading']);
    loadingView.unmount();

    const errorView = render(() => (
      <tabsMod.Tabs
        ariaLabel="Error tabs"
        tabs={sampleTabs}
        value="appearance"
        loading
        loadingText="Loading theme settings"
        error="Could not load Appearance settings"
        onChange={onChange}
      />
    ));

    expect(errorView.getByRole('status').textContent).toContain('Loading theme settings');
    const alert = errorView.getByRole('alert');
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(alert.textContent).toContain('Could not load Appearance settings');
    expectClasses(alert, ['border-safety-error-border', 'text-safety-error-fg']);
  });
});

describe('SegmentedControl primitive', () => {
  let segmentedMod: SegmentedControlModule;

  beforeAll(async () => {
    segmentedMod = (await import(SEGMENTED_CONTROL_MODULE)) as unknown as SegmentedControlModule;
  });

  type Density = 'comfortable' | 'compact' | 'spacious' | 'dense';

  const densityOptions: readonly SegmentOption<Density>[] = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact', disabled: true },
    { value: 'spacious', label: 'Spacious' },
    { value: 'dense', label: 'Dense' },
  ];

  test('renders grouped pill track and aria-pressed segment buttons with token classes', () => {
    const [density, setDensity] = createSignal<Density>('comfortable');

    const { container, getAllByRole } = render(() => (
      <segmentedMod.SegmentedControl
        ariaLabel="List density"
        options={densityOptions}
        value={density()}
        onChange={setDensity}
      />
    ));

    const track = container.querySelector('fieldset, [role="group"]');
    expect(track).toBeTruthy();
    expect(track?.getAttribute('aria-label')).toBe('List density');
    expectClasses(track as Element, [
      'ura-segmented-track',
      'rounded-pill',
      'bg-element-fill-rest',
      'border-border-subtle',
      'p-1',
    ]);
    expect(track?.querySelector('.ura-segmented-indicator')).toBeTruthy();

    const buttons = getAllByRole('button') as HTMLButtonElement[];
    expect(buttons).toHaveLength(4);
    for (const button of buttons) {
      expect(button.getAttribute('type')).toBe('button');
      expectClasses(button, ['ura-segmented-btn', 'rounded-pill', 'bg-transparent']);
    }

    expect(buttons[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0]?.getAttribute('tabindex')).toBe('0');
    expect(buttons[1]?.disabled).toBe(true);
    expect(buttons[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(buttons[1]?.getAttribute('tabindex')).toBe('-1');
    expect(buttons[2]?.getAttribute('aria-pressed')).toBe('false');
    expect(buttons[2]?.getAttribute('tabindex')).toBe('-1');
  });

  test('supports roving tabIndex, ArrowRight, ArrowLeft, Home, End skipping disabled options, and click', () => {
    const [density, setDensity] = createSignal<Density>('comfortable');
    const onChange = mock((next: Density) => {
      setDensity(next);
    });

    const { getAllByRole } = render(() => (
      <segmentedMod.SegmentedControl
        ariaLabel="Keyboard density"
        options={densityOptions}
        value={density()}
        onChange={onChange}
      />
    ));

    const buttons = getAllByRole('button') as HTMLButtonElement[];
    at(buttons, 0).focus();

    fireEvent.keyDown(at(buttons, 0), { key: 'ArrowRight' });
    expect(density()).toBe('spacious');
    expect(document.activeElement).toBe(at(buttons, 2));
    expect(at(buttons, 2).getAttribute('aria-pressed')).toBe('true');
    expect(at(buttons, 2).getAttribute('tabindex')).toBe('0');
    expect(at(buttons, 0).getAttribute('aria-pressed')).toBe('false');
    expect(at(buttons, 0).getAttribute('tabindex')).toBe('-1');

    fireEvent.keyDown(at(buttons, 2), { key: 'ArrowRight' });
    expect(density()).toBe('dense');
    expect(document.activeElement).toBe(at(buttons, 3));

    fireEvent.keyDown(at(buttons, 3), { key: 'ArrowRight' });
    expect(density()).toBe('comfortable');
    expect(document.activeElement).toBe(at(buttons, 0));

    fireEvent.keyDown(at(buttons, 0), { key: 'ArrowLeft' });
    expect(density()).toBe('dense');
    expect(document.activeElement).toBe(at(buttons, 3));

    fireEvent.keyDown(at(buttons, 3), { key: 'Home' });
    expect(density()).toBe('comfortable');
    expect(document.activeElement).toBe(at(buttons, 0));

    fireEvent.keyDown(at(buttons, 0), { key: 'End' });
    expect(density()).toBe('dense');
    expect(document.activeElement).toBe(at(buttons, 3));

    fireEvent.click(at(buttons, 1));
    expect(density()).toBe('dense');

    fireEvent.click(at(buttons, 2));
    expect(density()).toBe('spacious');
  });

  test('renders disabled, loading, and error states', () => {
    const onChange = mock((_next: Density) => {});

    const disabledView = render(() => (
      <segmentedMod.SegmentedControl
        ariaLabel="Disabled density"
        options={densityOptions}
        value="comfortable"
        disabled
        onChange={onChange}
      />
    ));

    const disabledButtons = disabledView.getAllByRole('button') as HTMLButtonElement[];
    for (const button of disabledButtons) {
      expect(button.disabled).toBe(true);
      expect(button.getAttribute('aria-disabled')).toBe('true');
    }
    fireEvent.click(disabledButtons[2] as HTMLElement);
    fireEvent.keyDown(disabledButtons[0] as HTMLElement, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenCalledTimes(0);
    disabledView.unmount();

    const loadingView = render(() => (
      <segmentedMod.SegmentedControl
        ariaLabel="Loading density"
        options={densityOptions}
        value="comfortable"
        loading
        locale="zh-Hans"
        onChange={onChange}
      />
    ));

    const loadingTrack = loadingView.container.querySelector('fieldset, [role="group"]');
    expect(loadingTrack?.getAttribute('aria-busy')).toBe('true');
    const status = loadingView.getByRole('status');
    expect(status.querySelector('svg')).toBeTruthy();
    expect(status.textContent).toContain(CATALOGS['zh-Hans']['primitive.loading']);
    loadingView.unmount();

    const errorView = render(() => (
      <segmentedMod.SegmentedControl
        ariaLabel="Error density"
        options={densityOptions}
        value="comfortable"
        loading
        loadingText="Switching density"
        error="Density preference failed to save"
        onChange={onChange}
      />
    ));

    expect(errorView.getByRole('status').textContent).toContain('Switching density');
    const alert = errorView.getByRole('alert');
    expect(alert.querySelector('svg')).toBeTruthy();
    expect(alert.textContent).toContain('Density preference failed to save');
    expectClasses(alert, ['border-safety-error-border', 'text-safety-error-fg']);
  });
});
