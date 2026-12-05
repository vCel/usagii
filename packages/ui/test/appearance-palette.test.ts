import { describe, expect, test } from 'bun:test';
import { BUILTIN_THEMES, type BuiltinThemeId } from '@usagii/shared';
import { themePalette } from '../src/pages/appearance-palette';

describe('themePalette', () => {
  for (const id of Object.keys(BUILTIN_THEMES) as BuiltinThemeId[]) {
    test(`maps every swatch colour for built-in ${id} from its real tokens`, () => {
      const tokens = BUILTIN_THEMES[id];
      const palette = themePalette(tokens);
      for (const value of Object.values(palette)) {
        expect(value).toMatch(/^#[0-9a-fA-F]{3,8}$|^rgba?\(/);
      }
      expect(palette.canvas).toBe(tokens['--ura-bg-canvas']);
      expect(palette.accent).toBe(tokens['--ura-accent-solid']);
      expect(palette.accentFg).toBe(tokens['--ura-accent-on-solid']);
      expect(palette.fg).toBe(tokens['--ura-fg-primary']);
    });
  }
});
