import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createSignal, Show } from 'solid-js';
import { ArrowUp } from '../src/primitives/icon';

test('updates ARIA state and conditional content on click', () => {
  function Toggle() {
    const [pressed, setPressed] = createSignal(false);

    return (
      <>
        <button
          type="button"
          aria-pressed={pressed() ? 'true' : 'false'}
          onClick={() => setPressed((p) => !p)}
        >
          Toggle
        </button>
        <Show when={pressed()}>
          <span>Active</span>
        </Show>
      </>
    );
  }

  const { getByRole, getByText, queryByText } = render(() => <Toggle />);
  const button = getByRole('button', { name: 'Toggle' });

  expect(button.getAttribute('aria-pressed')).toBe('false');
  expect(queryByText('Active')).toBeNull();

  fireEvent.click(button);

  expect(button.getAttribute('aria-pressed')).toBe('true');
  expect(getByText('Active')).toBeTruthy();
});

test('automatically cleans up the DOM between tests', () => {
  expect(document.body.innerHTML).toBe('');
});

test('provides matchMedia without removing Bun runtime globals', () => {
  expect(typeof window.matchMedia).toBe('function');
  expect(typeof globalThis.Worker).toBe('function');
  expect(typeof globalThis.fetch).toBe('function');
});

test('renders SVG icons cleanly under setup-dom', () => {
  const { container } = render(() => <ArrowUp aria-hidden="true" />);
  const svg = container.querySelector('svg');
  expect(svg).not.toBeNull();
});
