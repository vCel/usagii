import { describe, expect, test } from 'bun:test';
import { CATALOGS, createI18n, resolveLocale, translate } from '../src/i18n/catalog';
import { EN_CATALOG } from '../src/i18n/locales/en';
import { SUPPORTED_LOCALES, type SupportedLocale } from '../src/i18n/types';

function placeholders(value: string): string[] {
  return [...new Set(value.match(/\{[^{}]+\}/g) ?? [])].sort();
}

describe('string catalog', () => {
  test('supports exactly the four required locales', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en', 'zh-Hans', 'zh-Hant', 'ja']);
  });

  test('each locale has the English keys with non-empty values and matching placeholders', () => {
    const englishEntries = new Map(Object.entries(EN_CATALOG));
    const englishKeys = [...englishEntries.keys()].sort();

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = CATALOGS[locale];
      expect(Object.keys(catalog).sort()).toEqual(englishKeys);

      for (const [key, value] of Object.entries(catalog)) {
        expect(value.trim().length).toBeGreaterThan(0);
        expect(placeholders(value)).toEqual(placeholders(englishEntries.get(key) ?? ''));
      }
    }
  });

  test('falls back to English for an unsupported locale or a missing localized key', () => {
    const key = 'appearance.title';
    expect(resolveLocale('fr-FR')).toBe('en');
    expect(translate('fr-FR', key)).toBe(EN_CATALOG[key]);
    expect(translate('ja', key, undefined, { ja: { 'shell.appTitle': 'アプリ' } })).toBe(
      EN_CATALOG[key],
    );
  });

  test('resolves regional aliases and defaults absent locale preferences to English', () => {
    expect(resolveLocale(undefined)).toBe('en');
    expect(resolveLocale(null)).toBe('en');
    expect(resolveLocale('')).toBe('en');
    expect(resolveLocale(' ZH_tw ')).toBe('zh-Hant');
    expect(resolveLocale('zh-CN')).toBe('zh-Hans');
    expect(resolveLocale('ja-JP')).toBe('ja');
  });

  test('uses the built-in locale when no override exists and English for an empty override', () => {
    const key = 'appearance.title';
    expect(translate('ja', key, undefined, { en: { [key]: 'Override' } })).toBe(CATALOGS.ja[key]);
    expect(translate('ja', key, undefined, { ja: { [key]: '' } })).toBe(EN_CATALOG[key]);
  });

  test('leaves placeholders intact when their parameters are not supplied', () => {
    const key = 'appearance.contrast.pairFailure';
    expect(translate('en', key, { fg: '--ura-fg' })).toBe(
      EN_CATALOG[key].replace('{fg}', '--ura-fg'),
    );
  });

  test('translates and formats numbers using the current instance locale', () => {
    const i18n = createI18n();
    expect(i18n.locale()).toBe('en');
    expect(i18n.t('appearance.title')).toBe(EN_CATALOG['appearance.title']);

    expect(i18n.setLocale('ja-JP')).toBe('ja');
    expect(i18n.locale()).toBe('ja');
    expect(i18n.t('appearance.title')).toBe(CATALOGS.ja['appearance.title']);
    const ratio = 12345.67;
    expect(i18n.t('appearance.contrast.pairFailure', { ratio })).toBe(
      CATALOGS.ja['appearance.contrast.pairFailure'].replace(
        '{ratio}',
        new Intl.NumberFormat('ja').format(ratio),
      ),
    );

    expect(i18n.setLocale('fr-FR')).toBe('en');
    expect(i18n.locale()).toBe('en');
    expect(i18n.t('appearance.title')).toBe(EN_CATALOG['appearance.title']);
  });

  test('syncs the document language at initialization and after a locale change', () => {
    const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const documentElement = { lang: '' };
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { documentElement },
    });

    try {
      const i18n = createI18n('zh-Hant');
      expect(documentElement.lang).toBe('zh-Hant');
      i18n.setLocale('zh-CN');
      expect(documentElement.lang).toBe('zh-Hans');
    } finally {
      if (previousDocument) {
        Object.defineProperty(globalThis, 'document', previousDocument);
      } else {
        Reflect.deleteProperty(globalThis, 'document');
      }
    }
  });

  test('formats numbers by locale while passing paths and code tokens through unchanged', () => {
    const fg = '--ura-fg-muted';
    const bg = 'C:\\Users\\dev\\theme.json';
    const ratio = 12345.67;
    const required = 9876.5;

    for (const locale of SUPPORTED_LOCALES) {
      const format = new Intl.NumberFormat(locale);
      const translated = translate(locale, 'appearance.contrast.pairFailure', {
        fg,
        bg,
        ratio,
        required,
      });
      expect(translated).toContain(fg);
      expect(translated).toContain(bg);
      expect(translated).toContain(format.format(ratio));
      expect(translated).toContain(format.format(required));
    }
  });

  test('defines every new appearance panel and error key directly in each locale', () => {
    const missing = SUPPORTED_LOCALES.map((locale) => {
      const entries = localeEntries(locale);
      return {
        locale,
        keys: NEW_APPEARANCE_KEYS.filter((key) => !entries.get(key)?.trim()),
      };
    });

    expect(missing).toEqual(SUPPORTED_LOCALES.map((locale) => ({ locale, keys: [] })));
  });

  test('new appearance keys share English placeholders, including the theme name', () => {
    const englishEntries = localeEntries('en');
    expect(NEW_APPEARANCE_KEYS.filter((key) => !englishEntries.get(key)?.trim())).toEqual([]);

    for (const locale of SUPPORTED_LOCALES) {
      const entries = localeEntries(locale);
      for (const key of NEW_APPEARANCE_KEYS) {
        expect(placeholders(entries.get(key) ?? '')).toEqual(
          placeholders(englishEntries.get(key) ?? ''),
        );
      }
      expect(placeholders(entries.get('appearance.unchangedTheme') ?? '')).toEqual(['{theme}']);
    }
  });

  test('maps each service and parser code, plus generic failures, to its appearance error key', async () => {
    const appearanceErrorKey = await loadAppearanceErrorKey();
    const mismatches = Object.entries(APPEARANCE_ERROR_KEY_BY_CODE)
      .map(([code, expected]) => ({ code, expected, actual: appearanceErrorKey(code) }))
      .filter(({ expected, actual }) => actual !== expected);

    expect(mismatches).toEqual([]);
  });

  test('sends unknown or raw failure text to the generic operation failure key', async () => {
    const appearanceErrorKey = await loadAppearanceErrorKey();
    for (const code of ['not_a_real_code', 'C:\\Users\\dev\\theme.json', '']) {
      expect(appearanceErrorKey(code)).toBe('appearance.error.operationFailed');
    }
  });

  test('every error lookup yields a localized key whose text carries no path or parser text', async () => {
    const appearanceErrorKey = await loadAppearanceErrorKey();
    const codes = [...Object.keys(APPEARANCE_ERROR_KEY_BY_CODE), 'not_a_real_code'];

    for (const code of codes) {
      const key = appearanceErrorKey(code);
      expect(Object.hasOwn(EN_CATALOG, key)).toBe(true);
      for (const locale of SUPPORTED_LOCALES) {
        const text = localeEntries(locale).get(key) ?? '';
        expect(text.trim().length).toBeGreaterThan(0);
        expect(text).not.toMatch(/[\\/]|\.jsonc?\b/);
      }
    }
  });
});

const NEW_APPEARANCE_KEYS: readonly string[] = [
  'appearance.titleAccent',
  'appearance.slotsHeading',
  'appearance.builtin.label',
  'appearance.pickerFilter',
  'appearance.forcedColorsHelp',
  'appearance.retry',
  'appearance.unchangedTheme',
  'appearance.contrast.listLabel',
  'appearance.contrast.preview',
  'appearance.error.invalidRoot',
  'appearance.error.includeOutsideRoot',
  'appearance.error.includeNotFound',
  'appearance.error.discoveryNotFound',
  'appearance.error.invalidSourcePath',
  'appearance.error.invalidSettings',
  'appearance.error.operationFailed',
];

const APPEARANCE_ERROR_KEY_BY_CODE: Readonly<Record<string, string>> = {
  file_not_found: 'appearance.error.fileNotFound',
  file_too_large: 'appearance.error.fileTooLarge',
  malformed_jsonc: 'appearance.error.malformedJsonc',
  invalid_root: 'appearance.error.invalidRoot',
  include_outside_root: 'appearance.error.includeOutsideRoot',
  include_cycle: 'appearance.error.includeCycle',
  include_depth_exceeded: 'appearance.error.includeDepth',
  include_not_found: 'appearance.error.includeNotFound',
  discovery_not_found: 'appearance.error.discoveryNotFound',
  invalid_source_path: 'appearance.error.invalidSourcePath',
  invalid_settings: 'appearance.error.invalidSettings',
  invalid_theme: 'appearance.error.invalidTheme',
  appearance_failed: 'appearance.error.operationFailed',
  appearance_unavailable: 'appearance.error.operationFailed',
};

const APPEARANCE_ERROR_MODULE: string = '../src/i18n/appearance-error';

async function loadAppearanceErrorKey(): Promise<(code: string) => string> {
  const mod = (await import(APPEARANCE_ERROR_MODULE)) as {
    appearanceErrorKey: (code: string) => string;
  };
  return mod.appearanceErrorKey;
}

function localeEntries(locale: SupportedLocale): Map<string, string> {
  return new Map(Object.entries(CATALOGS[locale]));
}
