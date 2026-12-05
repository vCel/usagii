import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  ChoiceCardGrid,
  type ChoiceCardGridProps,
  type ChoiceCardItem,
} from '../src/primitives/controls/ChoiceCardGrid';

afterEach(cleanup);

const ITEMS: readonly ChoiceCardItem[] = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Bravo', description: 'Second option' },
  { id: 'c', label: 'Charlie', badges: [{ label: 'New', tone: 'info' }] },
];

type Extra = Partial<Pick<ChoiceCardGridProps, 'busyId' | 'disabled'>>;

function setup(value: string | null, items: readonly ChoiceCardItem[] = ITEMS, extra: Extra = {}) {
  const changes: string[] = [];
  const ui = render(() => (
    <ChoiceCardGrid
      ariaLabel="Theme"
      value={value}
      items={items}
      onChange={(id) => changes.push(id)}
      {...extra}
    />
  ));
  const radios = (): HTMLElement[] => ui.getAllByRole('radio');
  const tabStops = (): number[] => radios().map((radio) => radio.tabIndex);
  return { ui, changes, radios, tabStops };
}

describe('ChoiceCardGrid semantics', () => {
  test('renders a named radiogroup whose aria-checked follows the value', () => {
    const { ui, radios } = setup('b');
    expect(ui.getByRole('radiogroup', { name: 'Theme' })).not.toBeNull();
    expect(radios().map((radio) => radio.getAttribute('aria-checked'))).toEqual([
      'false',
      'true',
      'false',
    ]);
  });

  test('exposes the description through aria-describedby and renders badges', () => {
    const { radios } = setup('a');
    const describedBy = radios()[1]?.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy ?? '')?.textContent).toBe('Second option');
    expect(radios()[2]?.textContent).toContain('New');
  });

  test('marks busy cards with aria-busy and a spinner, and leaves other cards alone', () => {
    const { radios } = setup('a', ITEMS, { busyId: 'b' });
    expect(radios()[1]?.getAttribute('aria-busy')).toBe('true');
    expect(radios()[1]?.querySelector('.ura-choice-card-spinner')).not.toBeNull();
    expect(radios()[0]?.hasAttribute('aria-busy')).toBe(false);
    expect(radios()[0]?.querySelector('.ura-choice-card-spinner')).toBeNull();
  });

  test('disabled items carry aria-disabled, and a disabled group marks the radiogroup', () => {
    const { ui, radios } = setup('a', [
      { id: 'a', label: 'Alpha' },
      { id: 'b', label: 'Bravo', disabled: true },
    ]);
    expect(radios()[1]?.getAttribute('aria-disabled')).toBe('true');
    expect(radios()[0]?.hasAttribute('aria-disabled')).toBe(false);
    ui.unmount();

    const grouped = setup('a', ITEMS, { disabled: true });
    expect(grouped.ui.getByRole('radiogroup').getAttribute('aria-disabled')).toBe('true');
    expect(grouped.radios().every((radio) => radio.getAttribute('aria-disabled') === 'true')).toBe(
      true,
    );
  });
});

describe('ChoiceCardGrid roving tabindex', () => {
  test('the checked card is the single tab stop', () => {
    const { tabStops } = setup('b');
    expect(tabStops()).toEqual([-1, 0, -1]);
  });

  test('the first enabled card is the tab stop when nothing is checked', () => {
    const { tabStops } = setup(null);
    expect(tabStops()).toEqual([0, -1, -1]);
  });

  test('falls back to the first enabled card when the checked card is disabled', () => {
    const { tabStops } = setup('a', [
      { id: 'a', label: 'Alpha', disabled: true },
      { id: 'b', label: 'Bravo' },
      { id: 'c', label: 'Charlie' },
    ]);
    expect(tabStops()).toEqual([-1, 0, -1]);
  });
});

describe('ChoiceCardGrid keyboard navigation', () => {
  test('ArrowRight and ArrowDown move to the next card, select it and wrap from the last', () => {
    const { changes, radios } = setup('c');
    fireEvent.keyDown(radios()[2] as HTMLElement, { key: 'ArrowRight' });
    expect(changes).toEqual(['a']);
    expect(document.activeElement).toBe(radios()[0] ?? null);

    fireEvent.keyDown(radios()[0] as HTMLElement, { key: 'ArrowDown' });
    expect(changes).toEqual(['a', 'b']);
    expect(document.activeElement).toBe(radios()[1] ?? null);
  });

  test('ArrowLeft and ArrowUp move to the previous card and wrap from the first', () => {
    const { changes, radios } = setup('a');
    fireEvent.keyDown(radios()[0] as HTMLElement, { key: 'ArrowLeft' });
    expect(changes).toEqual(['c']);
    expect(document.activeElement).toBe(radios()[2] ?? null);

    fireEvent.keyDown(radios()[2] as HTMLElement, { key: 'ArrowUp' });
    expect(changes).toEqual(['c', 'b']);
  });

  test('Home and End jump to the first and last enabled cards', () => {
    const { changes, radios } = setup('b');
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'Home' });
    expect(changes).toEqual(['a']);
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'End' });
    expect(changes).toEqual(['a', 'c']);
  });

  test('arrow navigation skips disabled cards', () => {
    const items: readonly ChoiceCardItem[] = [
      { id: 'a', label: 'Alpha' },
      { id: 'b', label: 'Bravo', disabled: true },
      { id: 'c', label: 'Charlie' },
    ];
    const { changes, radios } = setup('a', items);
    fireEvent.keyDown(radios()[0] as HTMLElement, { key: 'ArrowRight' });
    expect(changes).toEqual(['c']);
    expect(document.activeElement).toBe(radios()[2] ?? null);
  });

  test('Home and End skip a leading or trailing disabled card', () => {
    const items: readonly ChoiceCardItem[] = [
      { id: 'a', label: 'Alpha', disabled: true },
      { id: 'b', label: 'Bravo' },
      { id: 'c', label: 'Charlie', disabled: true },
    ];
    const { changes, radios } = setup('b', items);
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'Home' });
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'End' });
    expect(changes).toEqual([]);
  });
});

describe('ChoiceCardGrid selection', () => {
  test('click, Space and Enter each call onChange with the card id', () => {
    const { changes, radios } = setup('a');
    fireEvent.click(radios()[1] as HTMLElement);
    fireEvent.keyDown(radios()[2] as HTMLElement, { key: ' ' });
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'Enter' });
    expect(changes).toEqual(['b', 'c', 'b']);
  });

  test('activating the already-checked card does not call onChange', () => {
    const { changes, radios } = setup('a');
    fireEvent.click(radios()[0] as HTMLElement);
    fireEvent.keyDown(radios()[0] as HTMLElement, { key: 'Enter' });
    expect(changes).toEqual([]);
  });

  test('a disabled card ignores click and keyboard activation', () => {
    const { changes, radios } = setup('a', [
      { id: 'a', label: 'Alpha' },
      { id: 'b', label: 'Bravo', disabled: true },
    ]);
    fireEvent.click(radios()[1] as HTMLElement);
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'Enter' });
    expect(changes).toEqual([]);
  });

  test('a busy card cannot be activated and does not change the selection it was given', () => {
    const { changes, radios } = setup('a', ITEMS, { busyId: 'b' });
    fireEvent.click(radios()[1] as HTMLElement);
    fireEvent.keyDown(radios()[1] as HTMLElement, { key: 'Enter' });
    expect(changes).toEqual([]);
    expect(radios()[0]?.getAttribute('aria-checked')).toBe('true');
    expect(radios()[1]?.getAttribute('aria-checked')).toBe('false');
  });

  test('a disabled group ignores every interaction', () => {
    const { changes, radios } = setup('a', ITEMS, { disabled: true });
    fireEvent.click(radios()[1] as HTMLElement);
    fireEvent.keyDown(radios()[0] as HTMLElement, { key: 'ArrowRight' });
    fireEvent.keyDown(radios()[0] as HTMLElement, { key: 'End' });
    expect(changes).toEqual([]);
  });
});
