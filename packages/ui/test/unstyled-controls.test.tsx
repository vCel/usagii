import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render } from '@solidjs/testing-library';
import { cn } from '../src/lib/cn';
import { UnstyledButton } from '../src/primitives/controls/UnstyledButton';
import { UNSTYLED_BUTTON_RECIPES } from '../src/primitives/controls/UnstyledButton.recipes';
import { UnstyledInput } from '../src/primitives/controls/UnstyledInput';

describe('UnstyledButton', () => {
  test('defaults to type=button, applies a recipe and forwards aria and clicks', () => {
    let clicks = 0;
    const view = render(() => (
      <UnstyledButton
        variant="strip-tab-close"
        aria-label="Close tab"
        onClick={() => {
          clicks += 1;
        }}
      >
        x
      </UnstyledButton>
    ));
    const button = view.getByRole('button', { name: 'Close tab' });
    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toContain('ura-tab-close');
    button.click();
    expect(clicks).toBe(1);
  });

  test('classList state is applied alongside the recipe', () => {
    const view = render(() => (
      <UnstyledButton
        variant="cascade-menu-item"
        aria-label="Clear"
        classList={{ 'ura-danger-item': true, 'bg-transparent': false }}
      >
        c
      </UnstyledButton>
    ));
    const button = view.getByRole('button', { name: 'Clear' });
    expect(button.className).toContain('ura-danger-item');
    expect(button.className).toContain('ura-cascade-row');
    expect(button.className).not.toContain('bg-transparent');
  });

  test('forwards ref to the rendered button so anchored popovers can measure it', () => {
    let el: HTMLButtonElement | undefined;
    const view = render(() => (
      <UnstyledButton
        aria-label="Anchor"
        ref={(node) => {
          el = node;
        }}
      >
        a
      </UnstyledButton>
    ));
    expect(el).toBe(view.getByRole('button', { name: 'Anchor' }) as HTMLButtonElement);
  });

  test('keeps font-size and focus classes next to a colour class', () => {
    const view = render(() => (
      <UnstyledButton variant="strip-tab" aria-label="Tab">
        t
      </UnstyledButton>
    ));
    const classes = view.getByRole('button', { name: 'Tab' }).className.split(' ');
    expect(classes).toContain('text-caption');
    expect(classes).toContain('text-fg-secondary');
    expect(classes).toContain('focus-visible:outline-focus-width');
  });

  test('without a variant it adds no classes', () => {
    const view = render(() => <UnstyledButton aria-label="Plain">p</UnstyledButton>);
    expect(view.getByRole('button', { name: 'Plain' }).className).toBe('');
  });

  for (const [variant, recipe] of Object.entries(UNSTYLED_BUTTON_RECIPES)) {
    test(`cn() keeps every class of the ${variant} recipe`, () => {
      expect(cn(recipe)).toBe(recipe.trim().replace(/\s+/g, ' '));
    });
  }

  test('no feature imports the recipe module', () => {
    const featuresDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'features');
    const sources = (readdirSync(featuresDir, { recursive: true }) as string[]).filter((file) =>
      /\.tsx?$/.test(file),
    );
    expect(sources.some((file) => file.endsWith('FindBar.tsx'))).toBe(true);
    const offenders = sources.filter((file) =>
      /UnstyledButton\.recipes['"]/.test(readFileSync(join(featuresDir, file), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  test('a classList state class replaces the recipe class it conflicts with', () => {
    const view = render(() => (
      <UnstyledButton
        variant="compact-action"
        aria-label="Match case"
        classList={{ 'bg-element-fill-selected': true }}
      >
        Aa
      </UnstyledButton>
    ));
    const classes = view.getByRole('button', { name: 'Match case' }).className.split(' ');
    expect(classes).toContain('bg-element-fill-selected');
    expect(classes).not.toContain('bg-element-fill-rest');
  });
});

describe('UnstyledInput', () => {
  test('applies the device-size recipe and forwards attributes', () => {
    const view = render(() => (
      <UnstyledInput variant="bare-numeric" aria-label="Width" type="number" value="390" />
    ));
    const input = view.getByRole('spinbutton', { name: 'Width' }) as HTMLInputElement;
    expect(input.className).toContain('ura-emulation-dimension');
    expect(input.value).toBe('390');
  });
});
