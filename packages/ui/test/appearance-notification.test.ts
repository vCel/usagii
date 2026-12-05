import { afterEach, describe, expect, test } from 'bun:test';
import {
  type AppearanceSettings,
  type AppearanceState,
  appearanceStateSchema,
  BUILTIN_THEMES,
  DEFAULT_APPEARANCE_SETTINGS,
  evaluateThemeContrast,
  type ThemeSlotKind,
  type ThemeSnapshot,
  themeSnapshotSchema,
} from '@usagii/shared';

const APPLY_THEME_MODULE_PATH = '../src/theme/apply-theme';

const QUERY_DARK = '(prefers-color-scheme: dark)';
const QUERY_REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const QUERY_CONTRAST_MORE = '(prefers-contrast: more)';
const QUERY_REDUCED_TRANSPARENCY = '(prefers-reduced-transparency: reduce)';
const QUERY_FORCED_COLORS = '(forced-colors: active)';

const ALL_MEDIA_QUERIES = [
  QUERY_DARK,
  QUERY_REDUCED_MOTION,
  QUERY_CONTRAST_MORE,
  QUERY_REDUCED_TRANSPARENCY,
  QUERY_FORCED_COLORS,
] as const;

type MediaQueryString = (typeof ALL_MEDIA_QUERIES)[number];
type MediaQueryChangeListener = (event: { matches: boolean; media: string }) => void;

interface MediaQueryListLike {
  readonly matches: boolean;
  readonly media: string;
  addEventListener(type: 'change', listener: MediaQueryChangeListener): void;
  removeEventListener(type: 'change', listener: MediaQueryChangeListener): void;
}

interface MediaQueryPort {
  matchMedia(query: string): MediaQueryListLike;
}

interface ResolvedAppearanceLike {
  readonly mode: 'light' | 'dark' | 'hc';
  readonly underlyingPolarity: 'light' | 'dark';
  readonly reducedMotion: boolean;
  readonly reducedTransparency: boolean;
  readonly forcedColors: boolean;
  readonly activeTheme: ThemeSnapshot | null;
}

interface ThemeController {
  update(state: AppearanceState): void;
  dispose(): void;
}

interface ApplyThemeModule {
  startThemeController(
    root: HTMLElement,
    initialState: AppearanceState,
    port: MediaQueryPort,
    onApplied?: (resolved: ResolvedAppearanceLike) => void,
  ): ThemeController;
}

async function loadApplyThemeModule(): Promise<ApplyThemeModule> {
  return (await import(APPLY_THEME_MODULE_PATH)) as ApplyThemeModule;
}

interface FakeMediaQueryPort extends MediaQueryPort {
  setMatch(query: MediaQueryString, matches: boolean): void;
  listenerCount(query: MediaQueryString): number;
}

function createFakeMediaQueryPort(
  initial: Partial<Record<MediaQueryString, boolean>> = {},
): FakeMediaQueryPort {
  const states = new Map<string, boolean>();
  const listeners = new Map<string, Set<MediaQueryChangeListener>>();
  for (const query of ALL_MEDIA_QUERIES) {
    states.set(query, initial[query] ?? false);
    listeners.set(query, new Set());
  }

  return {
    matchMedia(query: string): MediaQueryListLike {
      const registered = listeners.get(query) ?? new Set<MediaQueryChangeListener>();
      listeners.set(query, registered);
      return {
        get matches(): boolean {
          return states.get(query) ?? false;
        },
        media: query,
        addEventListener(_type, listener): void {
          registered.add(listener);
        },
        removeEventListener(_type, listener): void {
          registered.delete(listener);
        },
      };
    },
    setMatch(query: MediaQueryString, matches: boolean): void {
      states.set(query, matches);
      for (const listener of [...(listeners.get(query) ?? [])]) {
        listener({ matches, media: query });
      }
    },
    listenerCount(query: MediaQueryString): number {
      return listeners.get(query)?.size ?? 0;
    },
  };
}

function makeSnapshot(
  hexChar: string,
  label: string,
  slotKind: ThemeSlotKind,
  canvas: string,
): ThemeSnapshot {
  const baseKey =
    slotKind === 'light'
      ? 'usagii-warm-light'
      : slotKind === 'dark'
        ? 'usagii-dark'
        : 'high-contrast';
  const tokens = { ...BUILTIN_THEMES[baseKey], '--ura-bg-canvas': canvas };
  const themeId = `import-${hexChar.repeat(64)}`;
  return themeSnapshotSchema.parse({
    themeId,
    label,
    sourcePath: `C:\\themes\\${label.toLowerCase().replace(/\s+/g, '-')}.json`,
    sourceApp: 'file',
    digest: themeId.slice('import-'.length),
    slotKind,
    tokens,
    tokenColors: [],
    failingAaPairs: evaluateThemeContrast(tokens),
  });
}

const lightImport = makeSnapshot('a', 'Normal Light', 'light', '#F0EEE8');
const darkImport = makeSnapshot('b', 'Normal Dark', 'dark', '#101418');
const hcLightImport = makeSnapshot('c', 'HC Light', 'hc-light', '#FFFFFF');
const hcDarkImport = makeSnapshot('d', 'HC Dark', 'hc-dark', '#050505');
const THEMES = [lightImport, darkImport, hcLightImport, hcDarkImport];

function makeState(overrides: Partial<AppearanceSettings> = {}): AppearanceState {
  return appearanceStateSchema.parse({
    settings: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'system',
      lightSlot: lightImport.themeId,
      darkSlot: darkImport.themeId,
      ...overrides,
    },
    themes: [...THEMES],
  });
}

interface Observation {
  readonly resolved: ResolvedAppearanceLike;
  readonly rootMode: string | null;
  readonly rootCanvas: string;
  readonly rootForcedColors: string | null;
}

const activeRoots: HTMLElement[] = [];
const activeControllers: ThemeController[] = [];

afterEach(() => {
  while (activeControllers.length > 0) {
    activeControllers.pop()?.dispose();
  }
  while (activeRoots.length > 0) {
    activeRoots.pop()?.remove();
  }
});

async function start(
  initialState: AppearanceState,
  media: Partial<Record<MediaQueryString, boolean>> = {},
): Promise<{
  controller: ThemeController;
  port: FakeMediaQueryPort;
  observations: Observation[];
}> {
  const { startThemeController } = await loadApplyThemeModule();
  const root = document.createElement('div');
  activeRoots.push(root);
  const port = createFakeMediaQueryPort(media);
  const observations: Observation[] = [];
  const controller = startThemeController(root, initialState, port, (resolved) => {
    observations.push({
      resolved,
      rootMode: root.getAttribute('data-mode'),
      rootCanvas: root.style.getPropertyValue('--ura-bg-canvas'),
      rootForcedColors: root.getAttribute('data-forced-colors'),
    });
  });
  activeControllers.push(controller);
  return { controller, port, observations };
}

function last(observations: readonly Observation[]): Observation {
  const entry = observations[observations.length - 1];
  if (entry === undefined) {
    throw new Error('expected at least one appearance notification');
  }
  return entry;
}

describe('effective appearance notification from the live theme controller', () => {
  test('initial callback observes the already-written root and active snapshot', async () => {
    const { observations } = await start(makeState());

    expect(observations).toHaveLength(1);
    const [initial] = observations;
    expect(initial?.rootMode).toBe('light');
    expect(initial?.rootCanvas).toBe('#F0EEE8');
    expect(initial?.resolved.mode).toBe('light');
    expect(initial?.resolved.activeTheme?.themeId).toBe(lightImport.themeId);
  });

  test('settings updates notify synchronously with the actual normal and HC snapshots', async () => {
    const { controller, observations } = await start(makeState());

    controller.update(makeState({ mode: 'dark' }));
    expect(observations).toHaveLength(2);
    expect(last(observations).rootMode).toBe('dark');
    expect(last(observations).rootCanvas).toBe('#101418');
    expect(last(observations).resolved.activeTheme?.themeId).toBe(darkImport.themeId);

    controller.update(
      makeState({ mode: 'dark', highContrast: 'on', darkSlot: hcDarkImport.themeId }),
    );
    expect(observations).toHaveLength(3);
    expect(last(observations).rootMode).toBe('hc');
    expect(last(observations).rootCanvas).toBe('#050505');
    expect(last(observations).resolved.mode).toBe('hc');
    expect(last(observations).resolved.underlyingPolarity).toBe('dark');
    expect(last(observations).resolved.activeTheme?.themeId).toBe(hcDarkImport.themeId);
  });

  test('dark preference changes notify synchronously with the matching snapshot', async () => {
    const { port, observations } = await start(makeState());

    port.setMatch(QUERY_DARK, true);
    expect(observations).toHaveLength(2);
    expect(last(observations).rootMode).toBe('dark');
    expect(last(observations).rootCanvas).toBe('#101418');
    expect(last(observations).resolved.activeTheme?.themeId).toBe(darkImport.themeId);

    port.setMatch(QUERY_DARK, false);
    expect(observations).toHaveLength(3);
    expect(last(observations).resolved.activeTheme?.themeId).toBe(lightImport.themeId);
  });

  test('contrast changes notify synchronously, with null when the slot is not an HC theme', async () => {
    const { port, observations } = await start(makeState());

    port.setMatch(QUERY_CONTRAST_MORE, true);
    expect(observations).toHaveLength(2);
    expect(last(observations).rootMode).toBe('hc');
    expect(last(observations).resolved.mode).toBe('hc');
    expect(last(observations).resolved.activeTheme).toBeNull();

    port.setMatch(QUERY_CONTRAST_MORE, false);
    expect(observations).toHaveLength(3);
    expect(last(observations).resolved.mode).toBe('light');
    expect(last(observations).resolved.activeTheme?.themeId).toBe(lightImport.themeId);
  });

  test('contrast changes notify with the HC snapshot when the slot holds an HC theme', async () => {
    const { port, observations } = await start(makeState({ lightSlot: hcLightImport.themeId }));

    expect(last(observations).resolved.activeTheme).toBeNull();
    port.setMatch(QUERY_CONTRAST_MORE, true);
    expect(observations).toHaveLength(2);
    expect(last(observations).rootCanvas).toBe('#FFFFFF');
    expect(last(observations).resolved.activeTheme?.themeId).toBe(hcLightImport.themeId);
  });

  test('forced-colors changes notify synchronously with a null snapshot', async () => {
    const { port, observations } = await start(makeState());

    port.setMatch(QUERY_FORCED_COLORS, true);
    expect(observations).toHaveLength(2);
    expect(last(observations).rootMode).toBe('hc');
    expect(last(observations).rootForcedColors).toBe('true');
    expect(last(observations).resolved.forcedColors).toBe(true);
    expect(last(observations).resolved.activeTheme).toBeNull();

    port.setMatch(QUERY_FORCED_COLORS, false);
    expect(observations).toHaveLength(3);
    expect(last(observations).rootForcedColors).toBe('false');
    expect(last(observations).resolved.activeTheme?.themeId).toBe(lightImport.themeId);
  });

  test('dispose unregisters all five media listeners and silences updates', async () => {
    const { controller, port, observations } = await start(makeState());
    expect(observations).toHaveLength(1);
    for (const query of ALL_MEDIA_QUERIES) {
      expect(port.listenerCount(query)).toBe(1);
    }

    controller.dispose();
    for (const query of ALL_MEDIA_QUERIES) {
      expect(port.listenerCount(query)).toBe(0);
    }

    controller.update(makeState({ mode: 'dark' }));
    port.setMatch(QUERY_DARK, true);
    port.setMatch(QUERY_REDUCED_MOTION, true);
    port.setMatch(QUERY_CONTRAST_MORE, true);
    port.setMatch(QUERY_REDUCED_TRANSPARENCY, true);
    port.setMatch(QUERY_FORCED_COLORS, true);
    expect(observations).toHaveLength(1);
  });
});
