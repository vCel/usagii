import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { Dynamic } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { IndexTabsHost } from '../src/primitives';
import { PropertyGroup, PropertyRow } from '../src/primitives/form';
import { VerticalTabList } from '../src/primitives/tabs/VerticalTabList';
import { createSettingsRegistry } from '../src/registries';

const ROW_TOPS: Record<string, number> = { appearance: 24, browser: 80, diagnostics: 136 };

/** Gives `[data-vtab]` rows a laid-out box (the DOM shim has no layout); returns a restore function. */
function stubRowLayout(hidden: () => boolean = () => false): () => void {
  const proto = HTMLElement.prototype;
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  const top = Object.getOwnPropertyDescriptor(proto, 'offsetTop');
  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-vtab') && !hidden() ? 32 : 0;
    },
  });
  Object.defineProperty(proto, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      return ROW_TOPS[this.getAttribute('data-vtab') ?? ''] ?? 0;
    },
  });
  return () => {
    if (height) Object.defineProperty(proto, 'offsetHeight', height);
    if (top) Object.defineProperty(proto, 'offsetTop', top);
  };
}

type Id = 'appearance' | 'browser' | 'diagnostics';

const look = { id: 'look', label: 'Look' };
const workspace = { id: 'workspace', label: 'Workspace', description: 'Where work starts' };
const support = { id: 'support', label: 'Support' };

function makeRegistry() {
  return createSettingsRegistry<Id>([
    {
      id: 'appearance',
      label: 'Appearance',
      description: 'Theme, motion and contrast',
      icon: () => <span data-testid="icon-appearance" />,
      group: look,
      component: () => (
        <PropertyGroup label="Themes">
          <PropertyRow label="Color mode" settingId="appearance.mode">
            <button type="button">Dark</button>
          </PropertyRow>
        </PropertyGroup>
      ),
      entries: [
        { id: 'appearance.mode', label: 'Color mode', keywords: ['theme'] },
        { id: 'appearance.reduceMotion', label: 'Reduce motion' },
      ],
    },
    {
      id: 'browser',
      label: 'Browser',
      description: 'Homepage and browsing',
      icon: () => <span data-testid="icon-browser" />,
      group: workspace,
      component: () => (
        <PropertyGroup label="General">
          <PropertyRow label="Browser homepage" settingId="browser.homepage" layout="stacked">
            <input aria-label="Browser homepage" />
          </PropertyRow>
        </PropertyGroup>
      ),
      entries: [{ id: 'browser.homepage', label: 'Browser homepage', keywords: ['start page'] }],
    },
    {
      id: 'diagnostics',
      label: 'Diagnostics',
      icon: () => <span data-testid="icon-diagnostics" />,
      group: support,
      component: () => <p>diag</p>,
    },
  ]);
}

function mount() {
  const registry = makeRegistry();
  const [tab, setTab] = createSignal<Id>('appearance');
  const view = render(() => (
    <IndexTabsHost<Id>
      ariaLabel="Settings"
      title="Settings"
      navToggleLabel="Sections"
      tabs={registry.list().map((s) => ({
        id: s.id,
        label: s.label,
        description: s.description,
        icon: s.icon,
        group: s.group,
      }))}
      value={tab()}
      onChange={setTab}
      search={{
        label: 'Search settings',
        clearLabel: 'Clear search',
        resultsLabel: 'Matching settings',
        emptyLabel: 'No matching settings',
        query: (text) => registry.search(text),
      }}
    >
      <Dynamic component={registry.get(tab())?.component} />
    </IndexTabsHost>
  ));
  return { view, tab };
}

describe('SettingsRegistry', () => {
  test('search is case-insensitive, matches keywords, and lists section hits before setting hits', () => {
    const registry = makeRegistry();
    expect(registry.search('')).toEqual([]);
    expect(registry.search('THEME').map((hit) => hit.entryId)).toEqual(['appearance.mode']);
    const browser = registry.search('browser');
    expect(browser[0]?.sectionId).toBe('browser');
    expect(browser[0]).not.toHaveProperty('entryId');
    expect(browser[1]).toMatchObject({ sectionId: 'browser', entryId: 'browser.homepage' });
    expect(registry.search('start page')[0]?.sectionLabel).toBe('Browser');
  });

  test('re-registering an id replaces it in place and keeps tab order', () => {
    const registry = makeRegistry();
    registry.register({ id: 'browser', label: 'Web', component: () => null });
    expect(registry.list().map((s) => s.label)).toEqual(['Appearance', 'Web', 'Diagnostics']);
  });

  test('groups() lists each group once, in first-seen order', () => {
    expect(
      makeRegistry()
        .groups()
        .map((g) => g.id),
    ).toEqual(['look', 'workspace', 'support']);
  });

  test('sections expose icon, description and group metadata', () => {
    const browser = makeRegistry().get('browser');
    expect(browser?.description).toBe('Homepage and browsing');
    expect(browser?.group?.label).toBe('Workspace');
    expect(typeof browser?.icon).toBe('function');
  });
});

describe('IndexTabsHost', () => {
  test('renders icon rows in a vertical tablist with no numeral, strip or tint marker', () => {
    const { view } = mount();
    const list = view.getByRole('tablist', { name: 'Settings' });
    expect(list.getAttribute('aria-orientation')).toBe('vertical');
    const appearance = view.getByRole('tab', { name: 'Appearance' });
    expect(appearance.getAttribute('aria-selected')).toBe('true');
    expect(appearance.textContent).toBe('Appearance');
    expect(appearance.querySelector('[data-testid="icon-appearance"]')).not.toBeNull();
    expect(
      view.container.querySelector(
        '.ura-vtab-index-marker, .ura-vtab-index-strip, .ura-index-sheet-marker',
      ),
    ).toBeNull();
    expect(view.container.querySelector('.ura-index-sheet')?.hasAttribute('data-tint')).toBe(false);
  });

  test('group labels are visible but not tabs, and the tabpanel is labelled by the active tab', () => {
    const { view } = mount();
    expect(view.getAllByRole('tab')).toHaveLength(3);
    const label = view.getByText('Workspace');
    expect(label.getAttribute('aria-hidden')).toBe('true');
    const appearance = view.getByRole('tab', { name: 'Appearance' });
    expect(view.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(appearance.id);
  });

  test('sidebar shows the title; the header shows the active section and its description; the body scrolls', () => {
    const { view } = mount();
    expect(view.container.querySelector('.ura-index-brand')?.textContent).toBe('Settings');
    const head = view.container.querySelector('.ura-index-sheet-head');
    expect(head?.querySelector('h2')?.textContent).toBe('Appearance');
    expect(head?.querySelector('.ura-index-sheet-description')?.textContent).toBe(
      'Theme, motion and contrast',
    );
    const body = view.container.querySelector('.ura-index-sheet .ura-scrollbar-viewport');
    expect(body?.querySelector('[data-setting-id="appearance.mode"]')).not.toBeNull();
  });

  test('ArrowDown/ArrowUp/Home/End move focus across groups; click or Enter selects (manual activation)', () => {
    const { view, tab } = mount();
    const focused = () => document.activeElement?.textContent;
    fireEvent.keyDown(view.getByRole('tab', { name: 'Appearance' }), { key: 'ArrowDown' });
    expect(focused()).toBe('Browser');
    fireEvent.keyDown(view.getByRole('tab', { name: 'Browser' }), { key: 'End' });
    expect(focused()).toBe('Diagnostics');
    fireEvent.keyDown(view.getByRole('tab', { name: 'Diagnostics' }), { key: 'ArrowUp' });
    expect(focused()).toBe('Browser');
    fireEvent.keyDown(view.getByRole('tab', { name: 'Browser' }), { key: 'Home' });
    expect(focused()).toBe('Appearance');
    // Browsing never switched the page.
    expect(tab()).toBe('appearance');
    fireEvent.click(view.getByRole('tab', { name: 'Diagnostics' }));
    expect(tab()).toBe('diagnostics');
    expect(view.getByRole('heading', { level: 2 }).textContent).toBe('Diagnostics');
  });

  test('narrow navigation toggle is an accessible disclosure that never hides the active page', () => {
    const { view } = mount();
    const root = view.container.querySelector('.ura-index');
    const toggle = view.getByRole('button', { name: /Sections/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(root?.getAttribute('data-nav-open')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(root?.getAttribute('data-nav-open')).toBe('true');
    const controlled = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(controlled?.classList.contains('ura-index-tabs')).toBe(true);
    expect(view.container.querySelector('[data-setting-id="appearance.mode"]')).not.toBeNull();
  });

  test('search replaces the tabs with results; picking a hit jumps to the section and flashes the setting', async () => {
    const { view, tab } = mount();
    const input = view.getByRole('searchbox', { name: 'Search settings' });
    fireEvent.input(input, { target: { value: 'homepage' } });
    expect(view.container.querySelector('.ura-index-tabs')?.hasAttribute('hidden')).toBe(true);
    const results = view.getByRole('list', { name: 'Matching settings' });
    const hit = results.querySelector('button') as HTMLButtonElement;
    expect(hit.textContent).toContain('Browser homepage');
    fireEvent.click(hit);
    expect(tab()).toBe('browser');
    expect((input as HTMLInputElement).value).toBe('');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const row = view.container.querySelector('[data-setting-id="browser.homepage"]');
    expect(row?.getAttribute('data-setting-flash')).toBe('true');
  });

  test('explicit tab activation closes the narrow navigation and moves focus to the disclosure', () => {
    const { view, tab } = mount();
    const toggle = view.getByRole('button', { name: /Sections/ });
    fireEvent.click(toggle);
    const root = view.container.querySelector('.ura-index');
    fireEvent.click(view.getByRole('tab', { name: 'Browser' }));
    expect(tab()).toBe('browser');
    expect(root?.getAttribute('data-nav-open')).toBe('false');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle);
    expect(view.container.querySelector('.ura-index-tabs')?.contains(document.activeElement)).toBe(
      false,
    );
  });

  test('arrow-key browsing keeps the narrow navigation open and focused on the moved row', () => {
    const { view, tab } = mount();
    const toggle = view.getByRole('button', { name: /Sections/ });
    fireEvent.click(toggle);
    fireEvent.keyDown(view.getByRole('tab', { name: 'Appearance' }), { key: 'ArrowDown' });
    expect(tab()).toBe('appearance');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.getAttribute('role')).toBe('tab');
    expect(document.activeElement?.textContent).toBe('Browser');
  });

  test('search selection closes the navigation and focuses the chosen setting', async () => {
    const { view } = mount();
    const toggle = view.getByRole('button', { name: /Sections/ });
    fireEvent.click(toggle);
    fireEvent.input(view.getByRole('searchbox', { name: 'Search settings' }), {
      target: { value: 'homepage' },
    });
    fireEvent.click(
      view.getByRole('list', { name: 'Matching settings' }).querySelector('button') as HTMLElement,
    );
    expect(view.container.querySelector('.ura-index')?.getAttribute('data-nav-open')).toBe('false');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Browser homepage');
  });

  test('one decorative active line is anchored to the selected row and follows selection, not focus', () => {
    const restore = stubRowLayout();
    try {
      const { view, tab } = mount();
      const lines = view.container.querySelectorAll<HTMLElement>('[data-vtab-active-line]');
      expect(lines).toHaveLength(1);
      const line = lines[0] as HTMLElement;
      expect(line.getAttribute('aria-hidden')).toBe('true');
      expect(line.closest('[role="tab"]')).toBeNull();
      expect(line.parentElement?.getAttribute('role')).toBe('tablist');
      expect(line.parentElement?.lastElementChild).toBe(line);
      expect(line.style.visibility).toBe('');
      expect(line.style.top).toBe('32px');
      expect(line.style.transition).toBe('');

      fireEvent.keyDown(view.getByRole('tab', { name: 'Appearance' }), { key: 'ArrowDown' });
      expect(line.style.top).toBe('32px');
      expect(document.activeElement?.textContent).toBe('Browser');

      fireEvent.click(view.getByRole('tab', { name: 'Diagnostics' }));
      expect(tab()).toBe('diagnostics');
      expect(line.style.top).toBe('144px');
      expect(view.getAllByRole('tab')).toHaveLength(3);
    } finally {
      restore();
    }
  });

  test('the active line hides while its row has no box and re-anchors once it does', () => {
    let hidden = true;
    const restore = stubRowLayout(() => hidden);
    try {
      const { view } = mount();
      const line = view.container.querySelector<HTMLElement>('[data-vtab-active-line]');
      expect(line?.style.visibility).toBe('hidden');
      hidden = false;
      fireEvent.click(view.getByRole('tab', { name: 'Browser' }));
      expect(line?.style.visibility).toBe('');
      expect(line?.style.top).toBe('88px');
    } finally {
      restore();
    }
  });

  test('the standard list variant draws no active line unless asked', () => {
    const view = render(() => (
      <>
        <VerticalTabList
          ariaLabel="Sessions"
          items={[{ id: 'a', label: 'A' }]}
          activeId="a"
          onSelect={() => {}}
          activeLine
        />
        <VerticalTabList
          ariaLabel="Index"
          variant="index"
          items={[{ id: 'a', label: 'A' }]}
          activeId="a"
          onSelect={() => {}}
        />
      </>
    ));
    expect(view.container.querySelector('[data-vtab-active-line]')).toBeNull();
  });

  test('no match shows the empty status, and Escape clears the query', () => {
    const { view } = mount();
    const input = view.getByRole('searchbox', { name: 'Search settings' });
    fireEvent.input(input, { target: { value: 'zzz' } });
    expect(view.getByRole('status').textContent).toBe('No matching settings');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect((input as HTMLInputElement).value).toBe('');
    expect(view.getByRole('tab', { name: 'Appearance' })).toBeTruthy();
  });
});
