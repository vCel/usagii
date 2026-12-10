import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { Switch } from '../src/components/primitives/Switch';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { computeDetentMagneticDrag, DetentSlider } from '../src/primitives/controls/DetentSlider';

test('DetentSlider immediately updates its aria value and inline position without WAAPI', () => {
  const [value, setValue] = createSignal(0);
  const { getByRole } = render(() => (
    <DetentSlider
      ariaLabel="Effort"
      options={[
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
      ]}
      value={value()}
      onChange={setValue}
    />
  ));
  const slider = getByRole('slider');
  expect(typeof slider.animate).toBe('undefined');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0');

  fireEvent.keyDown(slider, { key: 'ArrowRight' });
  expect(slider.getAttribute('aria-valuenow')).toBe('1');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.5');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');

  setValue(2);
  expect(slider.getAttribute('aria-valuenow')).toBe('2');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('1');
});

test('DetentSlider tracks magnetic tug during drag and settles on release without WAAPI', () => {
  const [value, setValue] = createSignal(0);
  const { getByRole } = render(() => (
    <DetentSlider
      ariaLabel="Effort"
      options={[
        { id: 'low', label: 'Low' },
        { id: 'medium', label: 'Medium' },
        { id: 'high', label: 'High' },
      ]}
      value={value()}
      onChange={setValue}
    />
  ));
  const slider = getByRole('slider');
  const thumb = slider.querySelector<HTMLElement>('.ura-effort-thumb');
  if (!thumb) throw new Error('Expected slider thumb');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 100, 20);

  fireEvent.pointerDown(thumb, { button: 0, pointerId: 1 });
  expect(slider.getAttribute('data-dragging')).toBe('true');
  fireEvent.pointerMove(thumb, { clientX: 15, pointerId: 1 });
  const tug = computeDetentMagneticDrag(0, 0.15, 3);
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeCloseTo(tug.tug);
  expect(Number(slider.style.getPropertyValue('--ura-effort-width-ratio'))).toBeCloseTo(
    tug.widthRatio,
  );
  expect(slider.getAttribute('aria-valuenow')).toBe('0');

  fireEvent.pointerMove(thumb, { clientX: 35, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('1');
  fireEvent.pointerUp(thumb, { button: 0, pointerId: 1 });
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.5');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
});

test('Switch updates aria-checked without leaving an inline transform when WAAPI is absent', () => {
  const [checked, setChecked] = createSignal(false);
  const { getByRole } = render(() => (
    <Switch ariaLabel="Setting" checked={checked()} onChange={setChecked} />
  ));
  const toggle = getByRole('switch');
  const thumb = toggle.querySelector<HTMLElement>('.ura-switch-thumb');
  expect(typeof thumb?.animate).toBe('undefined');
  expect(toggle.getAttribute('aria-checked')).toBe('false');

  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(thumb?.style.transform).toBe('');

  setChecked(false);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(thumb?.style.transform).toBe('');
});

test('Switch reverses from the thumb’s current visual position', () => {
  const [checked, setChecked] = createSignal(false);
  const { getByRole } = render(() => (
    <Switch ariaLabel="Setting" checked={checked()} onChange={setChecked} />
  ));
  const toggle = getByRole('switch');
  const thumb = toggle.querySelector<HTMLElement>('.ura-switch-thumb');
  if (!thumb) throw new Error('Expected switch thumb');
  Object.defineProperty(thumb, 'offsetLeft', {
    get: () => (toggle.getAttribute('aria-checked') === 'true' ? 24 : 4),
  });
  const tracks: string[][] = [];
  thumb.animate = (keyframes) => {
    const transform = (keyframes as PropertyIndexedKeyframes).transform;
    if (Array.isArray(transform)) tracks.push(transform.map((frame) => String(frame)));
    return { cancel() {}, playState: 'running' } as Animation;
  };

  // Motion recognizes DOM elements by EventTarget; use the DOM realm in this test.
  const eventTarget = globalThis.EventTarget;
  try {
    globalThis.EventTarget = Object.getPrototypeOf(Node.prototype).constructor;
    fireEvent.click(toggle);
    // Happy DOM has no interpolated styles. Halfway to on, the thumb is still 10 px left.
    thumb.style.transform = 'matrix(1, 0, 0, 1, -10, 0)';
    fireEvent.click(toggle);
  } finally {
    globalThis.EventTarget = eventTarget;
  }

  expect(tracks).toEqual([
    ['translateX(-20px)', 'translateX(0px)'],
    ['translateX(10px)', 'translateX(0px)'],
  ]);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});
