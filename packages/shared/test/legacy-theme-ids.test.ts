import { describe, expect, test } from 'bun:test';
import {
  appearanceSettingsSchema,
  BUILTIN_THEMES,
  DEFAULT_APPEARANCE_SETTINGS,
  isLegacyBuiltinThemeId,
  LEGACY_BUILTIN_THEME_IDS,
  normalizeLegacyThemeId,
} from '../src/index';

const IMPORTED_ID = `import-${'d'.repeat(64)}`;

describe('normalizeLegacyThemeId', () => {
  test('maps the exact pre-rename built-in ids to the usagii ids', () => {
    expect(normalizeLegacyThemeId('uraura-warm-light')).toBe('usagii-warm-light');
    expect(normalizeLegacyThemeId('uraura-dark')).toBe('usagii-dark');
  });

  test('returns current, imported, near-miss and non-string values unchanged', () => {
    for (const value of [
      'usagii-warm-light',
      'usagii-dark',
      'high-contrast',
      IMPORTED_ID,
      'uraura-',
      'uraura-light',
      'uraura-dark ',
      'URAURA-DARK',
      'xuraura-dark',
      '',
      'toString',
      '__proto__',
      undefined,
      null,
      42,
    ]) {
      expect(normalizeLegacyThemeId(value)).toBe(value);
    }
  });

  test('every legacy id maps to an existing built-in theme', () => {
    for (const [legacy, current] of Object.entries(LEGACY_BUILTIN_THEME_IDS)) {
      expect(isLegacyBuiltinThemeId(legacy)).toBe(true);
      expect(Object.hasOwn(BUILTIN_THEMES, current)).toBe(true);
    }
    expect(isLegacyBuiltinThemeId('usagii-dark')).toBe(false);
  });
});

describe('appearanceSettingsSchema legacy slot values', () => {
  test('accepts legacy ids and outputs the usagii ids', () => {
    const parsed = appearanceSettingsSchema.parse({
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: 'uraura-warm-light',
      darkSlot: 'uraura-dark',
    });
    expect(parsed.lightSlot).toBe('usagii-warm-light');
    expect(parsed.darkSlot).toBe('usagii-dark');
  });

  test('still rejects unknown non-imported ids', () => {
    expect(
      appearanceSettingsSchema.safeParse({
        ...DEFAULT_APPEARANCE_SETTINGS,
        darkSlot: 'uraura-midnight',
      }).success,
    ).toBe(false);
  });
});
