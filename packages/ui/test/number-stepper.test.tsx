import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { NumberStepper } from '../src/primitives/controls/NumberStepper';

afterEach(() => {
  cleanup();
});

describe('NumberStepper primitive', () => {
  test('increments, decrements, clamps to bounds, and resets to defaultValue', () => {
    const [val, setVal] = createSignal(100);
    const changes: number[] = [];
    const view = render(() => (
      <NumberStepper
        ariaLabel="Interface font size"
        value={val()}
        min={90}
        max={110}
        step={5}
        unit="%"
        defaultValue={100}
        resetLabel="Reset size"
        onChange={(next) => {
          changes.push(next);
          setVal(next);
        }}
      />
    ));

    const dec = view.getByRole('button', { name: 'Decrease Interface font size' });
    const inc = view.getByRole('button', { name: 'Increase Interface font size' });
    const reset = view.getByRole('button', { name: 'Reset size' });

    expect(view.container.textContent).toContain('100');
    expect(view.container.textContent).toContain('%');
    expect((reset as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(inc);
    expect(val()).toBe(105);
    expect((reset as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(inc);
    expect(val()).toBe(110);
    expect((inc as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(reset);
    expect(val()).toBe(100);

    fireEvent.click(dec);
    fireEvent.click(dec);
    expect(val()).toBe(90);
    expect((dec as HTMLButtonElement).disabled).toBe(true);
    expect(changes).toEqual([105, 110, 100, 95, 90]);
  });

  test('renders error note and blocks interactions when disabled', () => {
    let called = false;
    const view = render(() => (
      <NumberStepper
        ariaLabel="Spacing density"
        value={100}
        min={80}
        max={120}
        step={5}
        disabled
        error="Invalid density"
        onChange={() => {
          called = true;
        }}
      />
    ));

    const group = view.getByRole('group', { name: 'Spacing density' });
    expect(group.getAttribute('aria-invalid')).toBe('true');
    expect(view.container.textContent).toContain('Invalid density');

    fireEvent.click(view.getByRole('button', { name: 'Increase Spacing density' }));
    expect(called).toBe(false);
  });
});
