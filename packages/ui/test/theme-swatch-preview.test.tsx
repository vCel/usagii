import { afterEach, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import {
  type SwatchPalette,
  ThemeSwatchPreview,
} from '../src/primitives/display/ThemeSwatchPreview';

afterEach(cleanup);

const PALETTE: SwatchPalette = {
  shell: '#101010',
  canvas: '#181818',
  surface: '#202020',
  border: '#303030',
  fg: '#f0f0f0',
  fgMuted: '#909090',
  accent: '#ffcc00',
  accentFg: '#000000',
};

test('a labelled swatch is a named img and paints its palette through --sw-* custom properties', () => {
  const { getByRole, container } = render(() => (
    <ThemeSwatchPreview palette={PALETTE} label="Midnight theme preview" size="hero" />
  ));
  const swatch = getByRole('img', { name: 'Midnight theme preview' });
  expect(swatch.getAttribute('aria-hidden')).toBeNull();
  expect(swatch.getAttribute('data-size')).toBe('hero');
  expect(swatch.getAttribute('data-empty')).toBeNull();
  expect(swatch.style.getPropertyValue('--sw-shell')).toBe('#101010');
  expect(swatch.style.getPropertyValue('--sw-accent-fg')).toBe('#000000');
  expect(container.querySelectorAll('.ura-swatch-canvas').length).toBe(1);
  expect(container.querySelectorAll('.ura-swatch-pill .ura-swatch-dot').length).toBe(1);
});

test('an unlabelled swatch is decorative and hidden from assistive tech, and defaults to card size', () => {
  const { container } = render(() => <ThemeSwatchPreview palette={PALETTE} />);
  const swatch = container.querySelector<HTMLElement>('.ura-swatch');
  expect(swatch).not.toBeNull();
  expect(swatch?.getAttribute('aria-hidden')).toBe('true');
  expect(swatch?.hasAttribute('role')).toBe(false);
  expect(swatch?.getAttribute('data-size')).toBe('card');
});

test('a null palette renders a neutral placeholder with no mockup and no palette colours', () => {
  const { container } = render(() => <ThemeSwatchPreview palette={null} label="Loading theme" />);
  const swatch = container.querySelector<HTMLElement>('.ura-swatch');
  expect(swatch?.getAttribute('data-empty')).toBe('true');
  expect(swatch?.getAttribute('role')).toBe('img');
  expect(swatch?.getAttribute('aria-label')).toBe('Loading theme');
  expect(swatch?.style.getPropertyValue('--sw-shell')).toBe('');
  expect(container.querySelectorAll('.ura-swatch-canvas').length).toBe(0);
  expect(container.querySelectorAll('.ura-swatch-rail').length).toBe(0);
});
