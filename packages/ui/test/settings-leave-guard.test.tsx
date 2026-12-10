import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, within } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { createEffect } from 'solid-js';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { ActionCardGrid } from '../src/primitives/controls';
import {
  type IndexLeaveGuardApi,
  IndexTabsHost,
  useIndexSubpage,
  useLeaveGuard,
} from '../src/primitives/tabs';

afterEach(() => {
  cleanup();
});

type Tab = 'one' | 'two';

/** A page with one draft field; typing makes it dirty. Optionally opens a sub-page on mount. */
function DraftPage(props: { readonly withSubpage?: boolean }): JSX.Element {
  const [draft, setDraft] = createSignal('');
  const [inSubpage, setInSubpage] = createSignal(false);
  useLeaveGuard(() => draft().length > 0);
  const announce = useIndexSubpage();
  createEffect(
    () => undefined,
    () => {
      if (props.withSubpage) {
        setInSubpage(true);
        announce({ title: 'Detail', onBack: () => setInSubpage(false) });
      }
    },
  );
  return (
    <div>
      <input aria-label="Draft" value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} />
      <p>{inSubpage() ? 'in sub-page' : 'on main page'}</p>
    </div>
  );
}

function mount(options: { readonly withSubpage?: boolean; readonly confirm?: boolean } = {}) {
  const [tab, setTab] = createSignal<Tab>('one');
  const asked: Array<() => void> = [];
  let api: IndexLeaveGuardApi | undefined;
  const view = render(() => (
    <IndexTabsHost<Tab>
      ariaLabel="Settings"
      tabs={[
        { id: 'one', label: 'One' },
        { id: 'two', label: 'Two' },
      ]}
      value={tab()}
      onChange={setTab}
      confirmLeave={options.confirm === false ? undefined : (proceed) => asked.push(proceed)}
      leaveGuardRef={(guard) => {
        api = guard;
      }}
    >
      {tab() === 'one' ? <DraftPage withSubpage={options.withSubpage} /> : <p>Page two</p>}
    </IndexTabsHost>
  ));
  const type = (value: string) =>
    fireEvent.input(view.getByLabelText('Draft'), { target: { value } });
  return { view, tab, asked, type, guard: () => api };
}

describe('IndexTabsHost leave guard', () => {
  test('a clean page switches sections immediately', () => {
    const { view, tab, asked } = mount();
    fireEvent.click(view.getByRole('tab', { name: 'Two' }));
    expect(tab()).toBe('two');
    expect(asked).toHaveLength(0);
  });

  test('a dirty page asks first; nothing changes until the confirm proceeds', () => {
    const { view, tab, asked, type } = mount();
    type('unsaved');
    fireEvent.click(view.getByRole('tab', { name: 'Two' }));
    expect(asked).toHaveLength(1);
    expect(tab()).toBe('one');
    expect((view.getByLabelText('Draft') as HTMLInputElement).value).toBe('unsaved');
    asked[0]?.();
    expect(tab()).toBe('two');
  });

  test('leaving a sub-page (header link or Escape) is guarded too', () => {
    const { view, asked, type } = mount({ withSubpage: true });
    expect(view.getByText('in sub-page')).toBeTruthy();
    type('unsaved');
    const crumb = view.container.querySelector<HTMLButtonElement>('.ura-index-crumb');
    if (crumb === null) throw new Error('no breadcrumb');
    fireEvent.click(crumb);
    expect(asked).toHaveLength(1);
    expect(view.getByText('in sub-page')).toBeTruthy();
    fireEvent.keyDown(view.getByLabelText('Draft'), { key: 'Escape' });
    expect(asked).toHaveLength(2);
    asked[1]?.();
    expect(view.getByText('on main page')).toBeTruthy();
  });

  test('the shell close goes through the same check (leaveGuardRef)', () => {
    const { asked, type, guard } = mount();
    let closed = 0;
    guard()?.requestLeave(() => {
      closed += 1;
    });
    expect(closed).toBe(1);
    type('unsaved');
    guard()?.requestLeave(() => {
      closed += 1;
    });
    expect(closed).toBe(1);
    asked[0]?.();
    expect(closed).toBe(2);
  });

  test('arrow keys only move focus between sections, so a dirty page is never prompted for browsing', () => {
    const { view, tab, asked, type } = mount();
    type('unsaved');
    const one = view.getByRole('tab', { name: 'One' });
    one.focus();
    fireEvent.keyDown(one, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(view.getByRole('tab', { name: 'Two' }));
    expect(tab()).toBe('one');
    expect(asked).toHaveLength(0);
  });

  test('goToSection leaves a sub-page of the already-active section (Discard really discards)', () => {
    const { view, tab, asked, type, guard } = mount({ withSubpage: true });
    type('unsaved');
    guard()?.goToSection('one');
    expect(asked).toHaveLength(1);
    expect(view.getByText('in sub-page')).toBeTruthy();
    asked[0]?.();
    expect(tab()).toBe('one');
    expect(view.getByText('on main page')).toBeTruthy();
    expect(view.container.querySelector('.ura-index-crumb')).toBeNull();
  });

  test('without confirmLeave the host leaves even when dirty', () => {
    const { view, tab, type } = mount({ confirm: false });
    type('unsaved');
    fireEvent.click(view.getByRole('tab', { name: 'Two' }));
    expect(tab()).toBe('two');
  });
});

describe('ActionCardGrid', () => {
  test('renders a labelled list of button cards that open by id, with chips and an empty state', () => {
    const opened: string[] = [];
    const [items, setItems] = createSignal([
      {
        id: 'a',
        label: 'Alpha',
        description: 'Models: 2',
        chips: [{ label: 'Key saved', tone: 'success' as const }],
      },
      { id: 'b', label: 'Beta', disabled: true },
    ]);
    const view = render(() => (
      <ActionCardGrid
        ariaLabel="Providers"
        items={items()}
        onOpen={(id) => opened.push(id)}
        empty={<p>Nothing here</p>}
      />
    ));
    const list = within(view.getByRole('list', { name: 'Providers' }));
    expect(list.getAllByRole('listitem')).toHaveLength(2);
    const alpha = list.getByRole('button', { name: /^Alpha/ });
    expect(alpha.textContent).toContain('Key saved');
    expect(alpha.querySelector('[data-tone="success"]')).not.toBeNull();
    fireEvent.click(alpha);
    const beta = list.getByRole<HTMLButtonElement>('button', { name: /^Beta/ });
    expect(beta.disabled).toBe(true);
    fireEvent.click(beta);
    expect(opened).toEqual(['a']);
    setItems([]);
    expect(view.queryByRole('list')).toBeNull();
    expect(view.getByText('Nothing here')).toBeTruthy();
  });
});
