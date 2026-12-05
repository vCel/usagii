import type { EN_CATALOG } from './locales/en';

export const SUPPORTED_LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'ja'] as const;

export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export type CatalogParams = Readonly<Record<string, string | number>>;

export type CatalogKey = keyof typeof EN_CATALOG;
