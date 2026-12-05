import type { AppearanceState, ThemeSlotKind, ThemeSnapshot } from '@usagii/shared';

/** Event shape delivered to media-query `change` listeners. */
export interface MediaQueryChangeEventLike {
  readonly matches: boolean;
  readonly media: string;
}

/** Listener callback for media-query `change` events. */
export type MediaQueryChangeListener = (event: MediaQueryChangeEventLike) => void;

/** Minimal `MediaQueryList` surface required for live OS preference tracking. */
export interface MediaQueryListLike {
  readonly matches: boolean;
  readonly media: string;
  addEventListener(type: 'change', listener: MediaQueryChangeListener): void;
  removeEventListener(type: 'change', listener: MediaQueryChangeListener): void;
}

/** Injectable port abstracting `window.matchMedia` for browser and test environments. */
export interface MediaQueryPort {
  matchMedia(query: string): MediaQueryListLike;
}

/** Snapshot of the five OS appearance and accessibility media queries. */
export interface MediaPreferences {
  readonly prefersDark: boolean;
  readonly prefersReducedMotion: boolean;
  readonly prefersHighContrast: boolean;
  readonly prefersReducedTransparency: boolean;
  readonly forcedColors: boolean;
}

/** Resolved effective mode, accessibility flags, and optional imported theme snapshot. */
export interface ResolvedAppearance {
  readonly mode: 'light' | 'dark' | 'hc';
  readonly underlyingPolarity: 'light' | 'dark';
  readonly reducedMotion: boolean;
  readonly reducedTransparency: boolean;
  readonly forcedColors: boolean;
  readonly activeTheme: ThemeSnapshot | null;
}

/** Live media-query subscription handle exposing current preferences and teardown. */
export interface MediaQuerySubscription {
  getPreferences(): MediaPreferences;
  dispose(): void;
}

/** OS dark color-scheme preference media query. */
export const QUERY_DARK = '(prefers-color-scheme: dark)';

/** OS reduced-motion preference media query. */
export const QUERY_REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** OS increased-contrast preference media query. */
export const QUERY_CONTRAST_MORE = '(prefers-contrast: more)';

/** OS reduced-transparency preference media query. */
export const QUERY_REDUCED_TRANSPARENCY = '(prefers-reduced-transparency: reduce)';

/** OS Windows High Contrast / forced-colors media query. */
export const QUERY_FORCED_COLORS = '(forced-colors: active)';

/**
 * Subscribes once to all five OS media queries on `port` (defaulting to `window`),
 * invoking `onChange` synchronously whenever any query changes, and removes the exact
 * listener references on `dispose()`.
 */
export function subscribeMediaPreferences(
  onChange: (preferences: MediaPreferences) => void,
  port: MediaQueryPort = window,
): MediaQuerySubscription {
  const darkList = port.matchMedia(QUERY_DARK);
  const motionList = port.matchMedia(QUERY_REDUCED_MOTION);
  const contrastList = port.matchMedia(QUERY_CONTRAST_MORE);
  const transparencyList = port.matchMedia(QUERY_REDUCED_TRANSPARENCY);
  const forcedList = port.matchMedia(QUERY_FORCED_COLORS);

  const readPreferences = (): MediaPreferences => ({
    prefersDark: darkList.matches,
    prefersReducedMotion: motionList.matches,
    prefersHighContrast: contrastList.matches,
    prefersReducedTransparency: transparencyList.matches,
    forcedColors: forcedList.matches,
  });

  let disposed = false;
  const handleChange: MediaQueryChangeListener = () => {
    if (disposed) {
      return;
    }
    onChange(readPreferences());
  };

  const lists: readonly MediaQueryListLike[] = [
    darkList,
    motionList,
    contrastList,
    transparencyList,
    forcedList,
  ];

  for (const list of lists) {
    list.addEventListener('change', handleChange);
  }

  return {
    getPreferences: readPreferences,
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const list of lists) {
        list.removeEventListener('change', handleChange);
      }
    },
  };
}

/**
 * Resolves the effective root mode, accessibility flags, and active imported theme snapshot
 * from persisted appearance settings and live OS media preferences.
 */
export function resolveEffectiveAppearance(
  state: AppearanceState,
  media: MediaPreferences,
): ResolvedAppearance {
  const { settings, themes } = state;
  const forcedColors = media.forcedColors;
  const reducedMotion = settings.reduceMotion === 'on' || media.prefersReducedMotion;
  const highContrast = forcedColors || settings.highContrast === 'on' || media.prefersHighContrast;
  const reducedTransparency = settings.reduceTransparency || media.prefersReducedTransparency;

  const underlyingPolarity: 'light' | 'dark' =
    settings.mode === 'system' ? (media.prefersDark ? 'dark' : 'light') : settings.mode;
  const mode: 'light' | 'dark' | 'hc' = highContrast ? 'hc' : underlyingPolarity;

  let activeTheme: ThemeSnapshot | null = null;
  if (!forcedColors) {
    const slotId = underlyingPolarity === 'dark' ? settings.darkSlot : settings.lightSlot;
    const candidate = themes.find((theme) => theme.themeId === slotId) ?? null;
    if (candidate !== null) {
      const expectedSlotKind: ThemeSlotKind = highContrast
        ? underlyingPolarity === 'dark'
          ? 'hc-dark'
          : 'hc-light'
        : underlyingPolarity;
      if (candidate.slotKind === expectedSlotKind) {
        activeTheme = candidate;
      }
    }
  }

  return {
    mode,
    underlyingPolarity,
    reducedMotion,
    reducedTransparency,
    forcedColors,
    activeTheme,
  };
}
