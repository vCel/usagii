import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { EffortPopover } from '../src/components/chat/composer/EffortPopover';
import { EffortSlider } from '../src/components/chat/composer/EffortSlider';
import {
  computeMagneticDrag,
  MAGNET_MAX_TUG,
  MAGNET_MAX_WIDTH_RATIO,
} from '../src/components/chat/composer/effort-levels';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';

test('the thumb tugs before breakaway and snaps after 56% of a step', () => {
  const before = computeMagneticDrag(2, 0.511);
  expect(before.index).toBe(2);
  expect(before.tug).toBeGreaterThan(0);
  expect(before.tug).toBeLessThanOrEqual(MAGNET_MAX_TUG);
  expect(before.widthRatio).toBeGreaterThan(computeMagneticDrag(2, 0.45).widthRatio);
  expect(before.widthRatio).toBeLessThanOrEqual(MAGNET_MAX_WIDTH_RATIO);
  const pullingLeft = computeMagneticDrag(3, 0.489);
  expect(pullingLeft.tug).toBeLessThan(0);
  expect(pullingLeft.widthRatio).toBeCloseTo(before.widthRatio);
  expect(computeMagneticDrag(2, 0.513)).toMatchObject({ index: 3, snapped: true, widthRatio: 1 });
  expect(computeMagneticDrag(3, 0.487)).toMatchObject({ index: 2, snapped: true, widthRatio: 1 });
  expect(computeMagneticDrag(0, 1)).toMatchObject({ index: 5, tug: 0 });
});

test('Arrow, End and Home keys change the announced effort', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  fireEvent.keyDown(slider, { key: 'ArrowRight' });
  expect(slider.getAttribute('aria-valuetext')).toBe('Low');
  fireEvent.keyDown(slider, { key: 'End' });
  expect(slider.getAttribute('aria-valuenow')).toBe('5');
  fireEvent.keyDown(slider, { key: 'Home' });
  expect(slider.getAttribute('aria-valuenow')).toBe('0');
});

test('effort value changes settle the inline position immediately without WAAPI', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  Object.defineProperty(slider, 'animate', { value: undefined });

  setValue(2);
  expect(slider.getAttribute('aria-valuenow')).toBe('2');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.4');
  fireEvent.keyDown(slider, { key: 'End' });
  expect(slider.getAttribute('aria-valuenow')).toBe('5');
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('1');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
});

test('dragging applies magnetic tug immediately and releases to the committed value', () => {
  const [value, setValue] = createSignal(2);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  const thumb = slider.querySelector('.ura-effort-thumb');
  if (!thumb) throw new Error('Effort thumb not found');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);

  fireEvent.pointerDown(thumb, { button: 0, pointerId: 1 });
  fireEvent.pointerMove(thumb, { clientX: 100, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('2');
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeGreaterThan(0.4);
  expect(Number(slider.style.getPropertyValue('--ura-effort-width-ratio'))).toBeGreaterThan(1);
  fireEvent.pointerMove(thumb, { clientX: 103, pointerId: 1 });
  expect(slider.getAttribute('aria-valuenow')).toBe('3');
  expect(Number(slider.style.getPropertyValue('--ura-effort-pct'))).toBeLessThan(0.6);

  fireEvent.pointerUp(thumb, { pointerId: 1 });
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.6');
  expect(slider.style.getPropertyValue('--ura-effort-width-ratio')).toBe('1');
});

test('effort slider latches smooth glide across subsequent drag frames after detent breakaway', () => {
  const [value, setValue] = createSignal(2);
  const ui = render(() => <EffortSlider value={value()} onChange={setValue} />);
  const slider = ui.getByRole('slider', { name: 'Effort' });
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  const thumb = slider.querySelector<HTMLElement>('.ura-effort-thumb')!;

  fireEvent.pointerDown(thumb, { button: 0, clientX: 80, pointerId: 2 });
  // Cross breakaway from Medium (2) -> High (3): latches data-snapping="true".
  fireEvent.pointerMove(thumb, { clientX: 103, pointerId: 2 });
  expect(slider.getAttribute('aria-valuenow')).toBe('3');
  expect(slider.getAttribute('data-snapping')).toBe('true');

  // Immediate follow-up pointermove (8ms later) must keep data-snapping="true" latched so the glide completes.
  fireEvent.pointerMove(thumb, { clientX: 106, pointerId: 2 });
  expect(slider.getAttribute('data-snapping')).toBe('true');

  fireEvent.pointerUp(thumb, { pointerId: 2 });
  expect(slider.getAttribute('data-snapping')).toBeNull();
  expect(slider.style.getPropertyValue('--ura-effort-pct')).toBe('0.6');
});

test('clicking the track picks the nearest detent and clicking a tick selects its level', () => {
  const [value, setValue] = createSignal(0);
  const ui = render(() => (
    <EffortPopover open value={value()} onChange={setValue} onClose={() => {}} />
  ));
  const slider = ui.getByRole('slider');
  slider.getBoundingClientRect = () => new window.DOMRect(0, 0, 200, 30);
  expect(slider.getBoundingClientRect().width).toBe(200);
  fireEvent.click(slider, { clientX: 151 });
  expect(slider.getAttribute('aria-valuetext')).toBe('XHigh');
  fireEvent.click(ui.getByRole('button', { name: 'Medium' }));
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium');
});
