import { type Accessor, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';
import { EN_CATALOG } from './locales/en';
import { JA_CATALOG } from './locales/ja';
import { ZH_HANS_CATALOG } from './locales/zh-Hans';
import { ZH_HANT_CATALOG } from './locales/zh-Hant';
import type { CatalogKey, CatalogParams, SupportedLocale } from './types';

export const CATALOGS: Readonly<Record<SupportedLocale, Readonly<Record<CatalogKey, string>>>> = {
  en: EN_CATALOG,
  'zh-Hans': ZH_HANS_CATALOG,
  'zh-Hant': ZH_HANT_CATALOG,
  ja: JA_CATALOG,
};

export interface I18nInstance {
  locale: Accessor<SupportedLocale>;
  setLocale: (next: SupportedLocale | string) => SupportedLocale;
  t: (key: CatalogKey, params?: CatalogParams) => string;
}

/**
 * Resolves a BCP 47 locale tag to one of the four supported locales, falling back to English.
 */
export function resolveLocale(raw: string | undefined | null): SupportedLocale {
  if (!raw) {
    return 'en';
  }
  const normalized = raw.trim().replace(/_/g, '-');
  if (
    normalized === 'en' ||
    normalized === 'zh-Hans' ||
    normalized === 'zh-Hant' ||
    normalized === 'ja'
  ) {
    return normalized;
  }

  const lower = normalized.toLowerCase();
  if (
    lower.startsWith('zh-hant') ||
    lower.startsWith('zh-tw') ||
    lower.startsWith('zh-hk') ||
    lower.startsWith('zh-mo')
  ) {
    return 'zh-Hant';
  }
  if (lower.startsWith('zh')) {
    return 'zh-Hans';
  }
  if (lower.startsWith('ja')) {
    return 'ja';
  }
  return 'en';
}

/**
 * Looks up a localized catalog entry with English fallback and Intl number interpolation.
 */
export function translate(
  locale: SupportedLocale | string,
  key: CatalogKey,
  params?: CatalogParams,
  catalogsOverride?: Partial<Record<string, Partial<Record<string, string>>>>,
): string {
  const resolvedLocale = resolveLocale(locale);
  const overrideCatalog = catalogsOverride?.[resolvedLocale];
  const candidate = overrideCatalog ? overrideCatalog[key] : CATALOGS[resolvedLocale][key];
  const template = candidate && candidate.length > 0 ? candidate : EN_CATALOG[key];

  if (!params) {
    return template;
  }

  return template.replace(/\{([^{}]+)\}/g, (match, name: string) => {
    if (!Object.hasOwn(params, name)) {
      return match;
    }
    const value = params[name];
    if (value === undefined) {
      return match;
    }
    if (typeof value === 'number') {
      return new Intl.NumberFormat(resolvedLocale).format(value);
    }
    return value;
  });
}

function syncDocumentLang(locale: SupportedLocale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

/**
 * Creates a reactive SolidJS locale signal synced to `document.documentElement.lang`.
 */
export function createI18n(initialLocale: SupportedLocale = 'en'): I18nInstance {
  const initial = resolveLocale(initialLocale);
  const [locale, setLocaleSignal] = createSignal<SupportedLocale>(initial, EXTERNAL_STORE_SIGNAL);
  syncDocumentLang(initial);

  const setLocale = (next: SupportedLocale | string): SupportedLocale => {
    const resolved = resolveLocale(next);
    syncFlush(() => setLocaleSignal(resolved));
    syncDocumentLang(resolved);
    return resolved;
  };

  const t = (key: CatalogKey, params?: CatalogParams): string => translate(locale(), key, params);

  return { locale, setLocale, t };
}
