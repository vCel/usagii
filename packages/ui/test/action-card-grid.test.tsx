import { describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { ActionCardGrid, type ActionCardItem } from '../src/primitives/controls/ActionCardGrid';

type FooterItem = ActionCardItem & { readonly footer?: () => unknown };

const plainItems: readonly ActionCardItem[] = [
  { id: 'alpha', label: 'Alpha', description: 'First card' },
  { id: 'beta', label: 'Beta' },
];

describe('ActionCardGrid', () => {
  test('a card without a footer renders the same role, name and children as before', () => {
    const { getAllByRole, getByRole, container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={plainItems} onOpen={() => {}} />
    ));

    expect(getByRole('list', { name: 'Providers' })).toBeTruthy();
    const buttons = getAllByRole('button');
    expect(buttons.map((b) => b.querySelector('.ura-choice-card-label')?.textContent)).toEqual([
      'Alpha',
      'Beta',
    ]);
    const alpha = getByRole('button', { name: /Alpha/ });
    expect(alpha.querySelector('.ura-choice-card-description')?.textContent).toBe('First card');
    expect(container.querySelector('.ura-action-card-footer')).toBeNull();
  });

  test('a plain card carries its error mark and tooltip on its single button', () => {
    const onOpen: string[] = [];
    const items: readonly ActionCardItem[] = [
      { id: 'alpha', label: 'Alpha', error: true, title: 'Unavailable' },
    ];
    const { getByRole, container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={items} onOpen={(id) => onOpen.push(id)} />
    ));

    expect(container.querySelector('.ura-action-card-split')).toBeNull();
    const button = getByRole('button', { name: /Alpha/ });
    expect(button.getAttribute('data-error')).toBe('true');
    expect(button.getAttribute('title')).toBe('Unavailable');
    fireEvent.click(button);
    expect(onOpen).toEqual(['alpha']);
  });

  test('a split card keeps the error mark and tooltip on the surface, not the open target', () => {
    const items: readonly FooterItem[] = [
      {
        id: 'alpha',
        label: 'Alpha',
        error: true,
        title: 'Unavailable',
        footer: () => <span>Meta</span>,
      },
    ];
    const { getByRole, container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={items} onOpen={() => {}} />
    ));

    const surface = container.querySelector('.ura-action-card-split');
    expect(surface?.getAttribute('data-error')).toBe('true');
    expect(surface?.getAttribute('title')).toBe('Unavailable');
    const button = getByRole('button', { name: /Alpha/ });
    expect(button.getAttribute('data-error')).toBeNull();
    expect(button.getAttribute('title')).toBeNull();
  });

  test('a card with a footer renders the footer after the body and keeps the click target unchanged', () => {
    const onOpen: string[] = [];
    const items: readonly FooterItem[] = [
      { id: 'alpha', label: 'Alpha', description: 'First card', footer: () => <span>Meta A</span> },
    ];
    const { getByRole, container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={items} onOpen={(id) => onOpen.push(id)} />
    ));

    const button = getByRole('button', { name: /Alpha/ });
    const footer = container.querySelector('.ura-action-card-footer');
    expect(footer).not.toBeNull();
    expect(footer?.textContent).toContain('Meta A');
    expect(
      button.compareDocumentPosition(footer as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(button);
    expect(onOpen).toEqual(['alpha']);
  });

  test('density="tall" adds the tall class and keeps the item order', () => {
    const { container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={plainItems} onOpen={() => {}} />
    ));
    const list = container.querySelector('ul') as HTMLElement;
    expect(list.classList.contains('ura-action-grid-tall')).toBe(false);

    const tall = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={plainItems} density="tall" onOpen={() => {}} />
    ));
    const tallList = tall.container.querySelector('ul') as HTMLElement;
    expect(tallList.classList.contains('ura-action-grid-tall')).toBe(true);
    expect(
      tall
        .getAllByRole('button')
        .map((b) => b.querySelector('.ura-choice-card-label')?.textContent),
    ).toEqual(['Alpha', 'Beta']);
  });

  test('the grid marks a one-column layout below the narrow breakpoint through a data attribute', () => {
    const { container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={plainItems} onOpen={() => {}} />
    ));
    const list = container.querySelector('ul') as HTMLElement;
    expect(list.getAttribute('data-narrow-columns')).toBe('1');
  });
});

type SplitItem = ActionCardItem & {
  readonly trailing?: () => unknown;
  readonly footer?: () => unknown;
};

const INTERACTIVE_SELECTOR = 'button, a[href], input, select, textarea, [role="switch"]';

describe('ActionCardGrid split-action cards', () => {
  test('a trailing control is a sibling of the open target, never a descendant of it', () => {
    const items: readonly SplitItem[] = [
      {
        id: 'alpha',
        label: 'Alpha',
        trailing: () => (
          <button type="button" role="switch" aria-checked="true" aria-label="Enable Alpha" />
        ),
      },
    ];
    const { container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={items} onOpen={() => {}} />
    ));

    const open = container.querySelector('.ura-action-card') as HTMLElement;
    const trailing = container.querySelector('[role="switch"]') as HTMLElement | null;
    expect(trailing).not.toBeNull();
    expect(open.contains(trailing)).toBe(false);
    expect(open.parentElement?.contains(trailing)).toBe(true);
    expect(open.closest('li')?.contains(trailing)).toBe(true);
  });

  test('no element inside the open target is a button, link, input or switch', () => {
    const items: readonly SplitItem[] = [
      {
        id: 'alpha',
        label: 'Alpha',
        description: 'First card',
        footer: () => <span>Meta A</span>,
        trailing: () => (
          <button type="button" role="switch" aria-checked="true" aria-label="Enable Alpha" />
        ),
      },
    ];
    const { container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={items} onOpen={() => {}} />
    ));

    expect(container.querySelector('[role="switch"]')).not.toBeNull();
    const open = container.querySelector('.ura-action-card') as HTMLElement;
    expect(open.querySelectorAll(INTERACTIVE_SELECTOR).length).toBe(0);
  });

  test('a footer control sits outside the open target', () => {
    const items: readonly SplitItem[] = [
      { id: 'alpha', label: 'Alpha', footer: () => <span>Meta A</span> },
    ];
    const { container } = render(() => (
      <ActionCardGrid ariaLabel="Providers" items={items} onOpen={() => {}} />
    ));

    const open = container.querySelector('.ura-action-card') as HTMLElement;
    const footer = container.querySelector('.ura-action-card-footer');
    expect(footer).not.toBeNull();
    expect(open.contains(footer)).toBe(false);
  });

  test('density="tall" applies the tall class to the list', () => {
    const { container } = render(() => (
      <ActionCardGrid
        ariaLabel="Providers"
        items={[{ id: 'alpha', label: 'Alpha' }]}
        density="tall"
        onOpen={() => {}}
      />
    ));
    const list = container.querySelector('ul') as HTMLElement;
    expect(list.classList.contains('ura-action-grid-tall')).toBe(true);
  });
});
