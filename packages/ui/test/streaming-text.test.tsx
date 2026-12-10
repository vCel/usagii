import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { StreamingText } from '../src/primitives/motion/StreamingText';

let origRaf: typeof globalThis.requestAnimationFrame;
let origCancelRaf: typeof globalThis.cancelAnimationFrame;
let queue: Array<{ id: number; cb: FrameRequestCallback }>;
let nextId: number;

function flushFrames(count: number, startTime = 100, stepMs = 32): void {
  let now = startTime;
  for (let i = 0; i < count; i += 1) {
    const batch = queue.splice(0, queue.length);
    if (batch.length === 0) break;
    for (const entry of batch) {
      entry.cb(now);
    }
    now += stepMs;
  }
}

beforeEach(() => {
  document.documentElement.setAttribute('data-reduced-motion', 'false');
  origRaf = globalThis.requestAnimationFrame;
  origCancelRaf = globalThis.cancelAnimationFrame;
  queue = [];
  nextId = 1;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.push({ id, cb });
    return id;
  }) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number) => {
    queue = queue.filter((item) => item.id !== id);
  }) as typeof globalThis.cancelAnimationFrame;
});

afterEach(() => {
  cleanup();
  globalThis.requestAnimationFrame = origRaf;
  globalThis.cancelAnimationFrame = origCancelRaf;
  document.documentElement.removeAttribute('data-reduced-motion');
});

test('renders full plain text immediately when not live', () => {
  const view = render(() => <StreamingText text="Hello fluid world" live={false} />);
  expect(view.container.textContent).toBe('Hello fluid world');
  expect(view.container.querySelectorAll('.ura-stream-token').length).toBe(0);
});

test('renders full plain text immediately under reduced motion', () => {
  document.documentElement.setAttribute('data-reduced-motion', 'true');
  const view = render(() => <StreamingText text="Instant reasoning" live={true} />);
  expect(view.container.textContent).toBe('Instant reasoning');
  expect(view.container.querySelectorAll('.ura-stream-token').length).toBe(0);
});

test('paces words via rAF while live, bounds active token spans, and settles on completion', () => {
  const [text, setText] = createSignal('One two three');
  const [live, setLive] = createSignal(true);
  const view = render(() => <StreamingText text={text()} live={live()} />);

  expect(view.container.textContent).toBe('');
  flushFrames(1, 100);
  expect(view.container.textContent).toBe('One ');
  expect(view.container.querySelectorAll('.ura-stream-token').length).toBe(1);

  flushFrames(4, 140);
  expect(view.container.textContent).toBe('One two three');
  expect(view.container.querySelectorAll('.ura-stream-token').length).toBe(3);

  // Append a large burst of 40 words and verify bounded sliding window (<= 24 active spans).
  const manyWords = Array.from({ length: 40 }, (_, i) => `w${i}`).join(' ');
  setText(`One two three ${manyWords}`);
  flushFrames(60, 300);
  expect(view.container.textContent).toBe(`One two three ${manyWords}`);
  expect(view.container.querySelectorAll('.ura-stream-token').length).toBeLessThanOrEqual(24);

  // Settling removes token spans immediately.
  setLive(false);
  expect(view.container.textContent).toBe(`One two three ${manyWords}`);
  expect(view.container.querySelectorAll('.ura-stream-token').length).toBe(0);
});

test('cancels pending rAF on unmount and clamps cleanly when text shrinks', () => {
  const [text, setText] = createSignal('Alpha beta gamma delta');
  const view = render(() => <StreamingText text={text()} live={true} />);
  expect(queue.length).toBe(1);

  flushFrames(2, 100);
  expect(view.container.textContent).toBe('Alpha beta ');

  setText('Reset');
  expect(view.container.textContent).toBe('Reset');

  setText('Reset and continue streaming');
  expect(queue.length).toBe(1);
  view.unmount();
  expect(queue.length).toBe(0);
});
