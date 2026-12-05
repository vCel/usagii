import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { ChromeIconButton } from '../src/primitives/controls/ChromeIconButton';

afterEach(() => {
  cleanup();
});

describe('ChromeIconButton', () => {
  test('renders the rail recipe with quiet hover and rail metadata', () => {
    const view = render(() => (
      <ChromeIconButton
        variant="rail"
        ariaLabel="Git"
        icon={() => <span>G</span>}
        pressed={true}
        railItemId="git"
        shortcut="Ctrl+G"
      />
    ));
    const button = view.getByRole('button', { name: 'Git' });
    expect(button.getAttribute('data-rail-item')).toBe('git');
    expect(button.getAttribute('data-shortcut')).toBe('Ctrl+G');
    expect(button.getAttribute('data-size')).toBe('md');
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.className).toContain('w-control-height');
    expect(button.className).toContain('ura-icon-pressable');
    expect(button.className).not.toContain('hover:text-fg-primary');
  });

  test('renders the nav recipe without icon motion', () => {
    const view = render(() => (
      <ChromeIconButton variant="nav" ariaLabel="Settings" icon={() => <span>S</span>} />
    ));
    const button = view.getByRole('button', { name: 'Settings' });
    expect(button.getAttribute('data-size')).toBe('md');
    expect(button.className).toContain('w-control-height');
    expect(button.className).not.toContain('ura-icon-pressable');
    expect(button.className).not.toContain('hover:text-fg-primary');
  });

  test('renders the toolbar recipe with 28px metrics and hover tone', () => {
    const view = render(() => (
      <ChromeIconButton variant="toolbar" ariaLabel="Terminal" icon={() => <span>T</span>} />
    ));
    const button = view.getByRole('button', { name: 'Terminal' });
    expect(button.getAttribute('data-size')).toBe('sm');
    expect(button.className).toContain('w-7');
    expect(button.className).toContain('ura-icon-pressable');
    expect(button.className).toContain('hover:text-fg-primary');
  });

  test('supports explicit sm, md, and lg button sizes', () => {
    const view = render(() => (
      <div>
        <ChromeIconButton
          variant="toolbar"
          size="sm"
          ariaLabel="Small chrome"
          icon={() => <span>S</span>}
        />
        <ChromeIconButton
          variant="toolbar"
          size="md"
          ariaLabel="Medium chrome"
          icon={() => <span>M</span>}
        />
        <ChromeIconButton
          variant="toolbar"
          size="lg"
          ariaLabel="Large chrome"
          icon={() => <span>L</span>}
        />
      </div>
    ));

    const sm = view.getByRole('button', { name: 'Small chrome' });
    const md = view.getByRole('button', { name: 'Medium chrome' });
    const lg = view.getByRole('button', { name: 'Large chrome' });

    expect(sm.getAttribute('data-size')).toBe('sm');
    expect(sm.className).toContain('w-7');
    expect(md.getAttribute('data-size')).toBe('md');
    expect(md.className).toContain('w-control-height');
    expect(lg.getAttribute('data-size')).toBe('lg');
    expect(lg.className).toContain('ura-chrome-btn-lg');
  });
});
