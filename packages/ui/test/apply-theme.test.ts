import { afterEach, describe, expect, test } from 'bun:test';
import {
  type AppearanceSettings,
  type AppearanceState,
  appearanceStateSchema,
  BUILTIN_THEMES,
  COLOR_TOKEN_VARS,
  type ColorTokenVar,
  DEFAULT_APPEARANCE_SETTINGS,
  evaluateThemeContrast,
  LOCKED_SAFETY_TOKENS,
  parseCssColor,
  type ThemeColorMap,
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

interface MediaQueryChangeEventLike {
  readonly matches: boolean;
  readonly media: string;
}

type MediaQueryChangeListener = (event: MediaQueryChangeEventLike) => void;

interface MediaQueryListLike {
  readonly matches: boolean;
  readonly media: string;
  addEventListener(type: 'change', listener: MediaQueryChangeListener): void;
  removeEventListener(type: 'change', listener: MediaQueryChangeListener): void;
}

interface MediaQueryPort {
  matchMedia(query: string): MediaQueryListLike;
}

interface ThemeController {
  update(state: AppearanceState): void;
  dispose(): void;
}

interface ApplyThemeModule {
  startThemeController(
    root: HTMLElement,
    initialState: AppearanceState,
    port?: MediaQueryPort,
  ): ThemeController;
}

async function loadApplyThemeModule(): Promise<ApplyThemeModule> {
  return (await import(APPLY_THEME_MODULE_PATH)) as ApplyThemeModule;
}

interface FakeMediaQueryPort extends MediaQueryPort {
  setMatch(query: MediaQueryString, matches: boolean): void;
  listenerCount(query: MediaQueryString): number;
  totalListenerCount(): number;
  queryCallCount(query: MediaQueryString): number;
}

function createFakeMediaQueryPort(
  initial: Partial<Record<MediaQueryString, boolean>> = {},
): FakeMediaQueryPort {
  const states = new Map<string, boolean>();
  const listeners = new Map<string, Set<MediaQueryChangeListener>>();
  const callCounts = new Map<string, number>();

  for (const query of ALL_MEDIA_QUERIES) {
    states.set(query, initial[query] ?? false);
    listeners.set(query, new Set());
    callCounts.set(query, 0);
  }

  return {
    matchMedia(query: string): MediaQueryListLike {
      callCounts.set(query, (callCounts.get(query) ?? 0) + 1);
      if (!states.has(query)) {
        states.set(query, false);
      }
      let queryListeners = listeners.get(query);
      if (!queryListeners) {
        queryListeners = new Set();
        listeners.set(query, queryListeners);
      }
      const registeredListeners = queryListeners;

      return {
        get matches(): boolean {
          return states.get(query) ?? false;
        },
        media: query,
        addEventListener(type: 'change', listener: MediaQueryChangeListener): void {
          if (type === 'change') {
            registeredListeners.add(listener);
          }
        },
        removeEventListener(type: 'change', listener: MediaQueryChangeListener): void {
          if (type === 'change') {
            registeredListeners.delete(listener);
          }
        },
      };
    },
    setMatch(query: MediaQueryString, matches: boolean): void {
      states.set(query, matches);
      const queryListeners = listeners.get(query);
      if (!queryListeners) {
        return;
      }
      const event: MediaQueryChangeEventLike = { matches, media: query };
      for (const listener of [...queryListeners]) {
        listener(event);
      }
    },
    listenerCount(query: MediaQueryString): number {
      return listeners.get(query)?.size ?? 0;
    },
    totalListenerCount(): number {
      let total = 0;
      for (const set of listeners.values()) {
        total += set.size;
      }
      return total;
    },
    queryCallCount(query: MediaQueryString): number {
      return callCounts.get(query) ?? 0;
    },
  };
}

function makeImportedId(hexChar: string): string {
  return `import-${hexChar.repeat(64)}`;
}

function makeSnapshot(options: {
  themeId: string;
  label: string;
  slotKind: ThemeSlotKind;
  colorOverrides?: Partial<Record<ColorTokenVar, string>>;
}): ThemeSnapshot {
  const baseKey =
    options.slotKind === 'light'
      ? 'usagii-warm-light'
      : options.slotKind === 'dark'
        ? 'usagii-dark'
        : 'high-contrast';
  const tokens: ThemeColorMap = {
    ...BUILTIN_THEMES[baseKey],
    ...options.colorOverrides,
  };
  return themeSnapshotSchema.parse({
    themeId: options.themeId,
    label: options.label,
    sourcePath: `C:\\themes\\${options.label.toLowerCase().replace(/\s+/g, '-')}.json`,
    sourceApp: 'file',
    digest: options.themeId.slice('import-'.length),
    slotKind: options.slotKind,
    tokens,
    tokenColors: [],
    failingAaPairs: evaluateThemeContrast(tokens),
  });
}

function makeState(
  settingsOverrides: Partial<AppearanceSettings> = {},
  themes: readonly ThemeSnapshot[] = [],
): AppearanceState {
  return appearanceStateSchema.parse({
    settings: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      ...settingsOverrides,
    },
    themes: [...themes],
  });
}

const activeRoots: HTMLElement[] = [];
const activeControllers: ThemeController[] = [];

function createTestRoot(mounted = false): HTMLElement {
  const root = document.createElement('div');
  if (mounted) {
    document.body.appendChild(root);
  }
  activeRoots.push(root);
  return root;
}

afterEach(() => {
  while (activeControllers.length > 0) {
    activeControllers.pop()?.dispose();
  }
  while (activeRoots.length > 0) {
    activeRoots.pop()?.remove();
  }
});

describe('live theme controller and root apply contract', () => {
  test('reads five independent media queries synchronously and updates on live change events', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort({
      [QUERY_DARK]: true,
      [QUERY_REDUCED_MOTION]: true,
      [QUERY_CONTRAST_MORE]: false,
      [QUERY_REDUCED_TRANSPARENCY]: true,
      [QUERY_FORCED_COLORS]: false,
    });

    const controller = startThemeController(root, makeState(), port);
    activeControllers.push(controller);

    expect(root.getAttribute('data-mode')).toBe('dark');
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    expect(root.getAttribute('data-reduced-transparency')).toBe('true');
    expect(root.getAttribute('data-forced-colors')).toBe('false');

    for (const query of ALL_MEDIA_QUERIES) {
      expect(port.queryCallCount(query)).toBe(1);
      expect(port.listenerCount(query)).toBe(1);
    }

    port.setMatch(QUERY_DARK, false);
    expect(root.getAttribute('data-mode')).toBe('light');

    port.setMatch(QUERY_REDUCED_MOTION, false);
    expect(root.getAttribute('data-reduced-motion')).toBe('false');

    port.setMatch(QUERY_REDUCED_TRANSPARENCY, false);
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');

    port.setMatch(QUERY_CONTRAST_MORE, true);
    expect(root.getAttribute('data-mode')).toBe('hc');

    port.setMatch(QUERY_CONTRAST_MORE, false);
    expect(root.getAttribute('data-mode')).toBe('light');
  });

  test('resolves system vs explicit light/dark, HC slot polarity, and missing slot IDs', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort({ [QUERY_DARK]: false });

    const lightImport = makeSnapshot({
      themeId: makeImportedId('a'),
      label: 'Custom Light',
      slotKind: 'light',
      colorOverrides: { '--ura-bg-canvas': '#F0EEE8', '--ura-accent-solid': '#2255AA' },
    });
    const darkImport = makeSnapshot({
      themeId: makeImportedId('b'),
      label: 'Custom Dark',
      slotKind: 'dark',
      colorOverrides: { '--ura-bg-canvas': '#101418', '--ura-accent-solid': '#55AAFF' },
    });
    const hcLightImport = makeSnapshot({
      themeId: makeImportedId('c'),
      label: 'Custom HC Light',
      slotKind: 'hc-light',
      colorOverrides: { '--ura-bg-canvas': '#FFFFFF', '--ura-accent-solid': '#0033CC' },
    });
    const hcDarkImport = makeSnapshot({
      themeId: makeImportedId('d'),
      label: 'Custom HC Dark',
      slotKind: 'hc-dark',
      colorOverrides: { '--ura-bg-canvas': '#050505', '--ura-accent-solid': '#66CCFF' },
    });

    const themes = [lightImport, darkImport, hcLightImport, hcDarkImport];

    const controller = startThemeController(
      root,
      makeState(
        {
          mode: 'system',
          lightSlot: lightImport.themeId,
          darkSlot: darkImport.themeId,
        },
        themes,
      ),
      port,
    );
    activeControllers.push(controller);

    expect(root.getAttribute('data-mode')).toBe('light');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#F0EEE8');

    port.setMatch(QUERY_DARK, true);
    expect(root.getAttribute('data-mode')).toBe('dark');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#101418');

    controller.update(
      makeState(
        {
          mode: 'light',
          lightSlot: lightImport.themeId,
          darkSlot: darkImport.themeId,
        },
        themes,
      ),
    );
    expect(root.getAttribute('data-mode')).toBe('light');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#F0EEE8');

    port.setMatch(QUERY_DARK, false);
    port.setMatch(QUERY_DARK, true);
    expect(root.getAttribute('data-mode')).toBe('light');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#F0EEE8');

    controller.update(
      makeState(
        {
          mode: 'dark',
          lightSlot: hcLightImport.themeId,
          darkSlot: hcDarkImport.themeId,
          highContrast: 'on',
        },
        themes,
      ),
    );
    expect(root.getAttribute('data-mode')).toBe('hc');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#050505');

    controller.update(
      makeState(
        {
          mode: 'light',
          lightSlot: hcDarkImport.themeId,
          darkSlot: hcDarkImport.themeId,
          highContrast: 'on',
        },
        themes,
      ),
    );
    expect(root.getAttribute('data-mode')).toBe('hc');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('');

    controller.update(
      makeState(
        {
          mode: 'light',
          lightSlot: hcLightImport.themeId,
          darkSlot: darkImport.themeId,
          highContrast: 'system',
        },
        themes,
      ),
    );
    expect(root.getAttribute('data-mode')).toBe('light');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('');

    controller.update(
      makeState(
        {
          mode: 'light',
          lightSlot: makeImportedId('f'),
          darkSlot: darkImport.themeId,
        },
        themes,
      ),
    );
    expect(root.getAttribute('data-mode')).toBe('light');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('');
  });

  test('forced colors unconditionally overrides even a selected HC import and restores on exit', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort({
      [QUERY_DARK]: true,
      [QUERY_FORCED_COLORS]: false,
    });

    const hcDarkImport = makeSnapshot({
      themeId: makeImportedId('1'),
      label: 'HC Dark Import',
      slotKind: 'hc-dark',
      colorOverrides: {
        '--ura-bg-canvas': '#080810',
        '--ura-fg-primary': '#FFFFFF',
      },
    });

    const controller = startThemeController(
      root,
      makeState(
        {
          mode: 'dark',
          darkSlot: hcDarkImport.themeId,
          highContrast: 'on',
        },
        [hcDarkImport],
      ),
      port,
    );
    activeControllers.push(controller);

    expect(root.getAttribute('data-mode')).toBe('hc');
    expect(root.getAttribute('data-forced-colors')).toBe('false');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#080810');

    port.setMatch(QUERY_FORCED_COLORS, true);
    expect(root.getAttribute('data-forced-colors')).toBe('true');
    expect(root.getAttribute('data-mode')).toBe('hc');
    for (const tokenVar of COLOR_TOKEN_VARS) {
      expect(root.style.getPropertyValue(tokenVar)).toBe('');
    }

    port.setMatch(QUERY_FORCED_COLORS, false);
    expect(root.getAttribute('data-forced-colors')).toBe('false');
    expect(root.getAttribute('data-mode')).toBe('hc');
    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#080810');
  });

  test('independently toggles accessibility overrides and OS flags and stops all updates on dispose', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort();

    const controller = startThemeController(root, makeState(), port);
    activeControllers.push(controller);

    expect(root.getAttribute('data-reduced-motion')).toBe('false');
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');
    expect(root.getAttribute('data-mode')).toBe('light');

    controller.update(makeState({ reduceMotion: 'on' }));
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');

    controller.update(makeState({ reduceMotion: 'system' }));
    expect(root.getAttribute('data-reduced-motion')).toBe('false');

    port.setMatch(QUERY_REDUCED_MOTION, true);
    expect(root.getAttribute('data-reduced-motion')).toBe('true');
    controller.update(makeState({ reduceMotion: 'system' }));
    expect(root.getAttribute('data-reduced-motion')).toBe('true');

    port.setMatch(QUERY_REDUCED_MOTION, false);
    expect(root.getAttribute('data-reduced-motion')).toBe('false');

    controller.update(makeState({ reduceTransparency: true }));
    expect(root.getAttribute('data-reduced-transparency')).toBe('true');
    controller.update(makeState({ reduceTransparency: false }));
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');

    port.setMatch(QUERY_REDUCED_TRANSPARENCY, true);
    expect(root.getAttribute('data-reduced-transparency')).toBe('true');
    port.setMatch(QUERY_REDUCED_TRANSPARENCY, false);
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');

    controller.update(makeState({ highContrast: 'on' }));
    expect(root.getAttribute('data-mode')).toBe('hc');
    controller.update(makeState({ highContrast: 'system' }));
    expect(root.getAttribute('data-mode')).toBe('light');

    controller.dispose();
    expect(port.totalListenerCount()).toBe(0);

    port.setMatch(QUERY_DARK, true);
    port.setMatch(QUERY_REDUCED_MOTION, true);
    port.setMatch(QUERY_CONTRAST_MORE, true);
    port.setMatch(QUERY_REDUCED_TRANSPARENCY, true);
    port.setMatch(QUERY_FORCED_COLORS, true);

    expect(root.getAttribute('data-mode')).toBe('light');
    expect(root.getAttribute('data-reduced-motion')).toBe('false');
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');
    expect(root.getAttribute('data-forced-colors')).toBe('false');
  });

  test('enforces safety token lock, clears stale inline overrides, and preserves unrelated styles', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort();

    root.style.setProperty('--app-unrelated-var', '42px');
    root.style.fontSize = '15px';

    const tamperedOverrides: Partial<Record<ColorTokenVar, string>> = {
      '--ura-bg-canvas': '#777777',
      '--ura-fg-primary': '#888888',
      '--ura-accent-solid': '#334455',
    };
    for (const safetyVar of LOCKED_SAFETY_TOKENS) {
      tamperedOverrides[safetyVar] = '#00FF00';
    }

    const lowAaSnapshot = makeSnapshot({
      themeId: makeImportedId('2'),
      label: 'Tampered Low AA',
      slotKind: 'light',
      colorOverrides: tamperedOverrides,
    });
    expect(lowAaSnapshot.failingAaPairs.length).toBeGreaterThan(0);

    const pollutedTokens: ThemeColorMap = {
      ...lowAaSnapshot.tokens,
      ...({
        '--ura-radius-control': '999px',
        '--ura-unlisted-custom': '#FF00FF',
      } as Record<string, string>),
    };
    const tamperedState: AppearanceState = {
      settings: {
        ...DEFAULT_APPEARANCE_SETTINGS,
        mode: 'light',
        lightSlot: lowAaSnapshot.themeId,
      },
      themes: [{ ...lowAaSnapshot, tokens: pollutedTokens }],
    };

    const controller = startThemeController(root, tamperedState, port);
    activeControllers.push(controller);

    expect(root.style.getPropertyValue('--ura-bg-canvas')).toBe('#777777');
    expect(root.style.getPropertyValue('--ura-fg-primary')).toBe('#888888');
    expect(root.style.getPropertyValue('--ura-accent-solid')).toBe('#334455');

    for (const safetyVar of LOCKED_SAFETY_TOKENS) {
      expect(root.style.getPropertyValue(safetyVar)).toBe('#00FF00');
    }
    expect(root.style.getPropertyValue('--ura-radius-control')).toBe('');
    expect(root.style.getPropertyValue('--ura-unlisted-custom')).toBe('');
    expect(root.style.getPropertyValue('--app-unrelated-var')).toBe('42px');
    expect(root.style.fontSize).toBe('15px');

    controller.update(makeState({ mode: 'light', lightSlot: 'usagii-warm-light' }));

    for (const tokenVar of COLOR_TOKEN_VARS) {
      expect(root.style.getPropertyValue(tokenVar)).toBe('');
    }
    expect(root.style.getPropertyValue('--app-unrelated-var')).toBe('42px');
    expect(root.style.fontSize).toBe('15px');
  });

  test('makes frosted fallback opaque under reduced transparency even with imported alpha elevated colors', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort({ [QUERY_DARK]: true });

    const alphaImport = makeSnapshot({
      themeId: makeImportedId('3'),
      label: 'Alpha Frosted Dark',
      slotKind: 'dark',
      colorOverrides: {
        '--ura-bg-elevated': '#243040CC',
        '--ura-surface-frosted-bg': '#18203099',
      },
    });

    const controller = startThemeController(
      root,
      makeState(
        {
          mode: 'dark',
          darkSlot: alphaImport.themeId,
          reduceTransparency: false,
        },
        [alphaImport],
      ),
      port,
    );
    activeControllers.push(controller);

    expect(root.getAttribute('data-reduced-transparency')).toBe('false');
    expect(root.style.getPropertyValue('--ura-surface-frosted-bg')).toBe('#18203099');

    controller.update(
      makeState(
        {
          mode: 'dark',
          darkSlot: alphaImport.themeId,
          reduceTransparency: true,
        },
        [alphaImport],
      ),
    );

    expect(root.getAttribute('data-reduced-transparency')).toBe('true');
    const opaqueFrosted = root.style.getPropertyValue('--ura-surface-frosted-bg');
    expect(opaqueFrosted).not.toBe('');
    expect(opaqueFrosted).not.toContain('var(');
    const parsedOpaque = parseCssColor(opaqueFrosted);
    expect(parsedOpaque).not.toBeNull();
    expect(parsedOpaque?.a).toBe(1);
    expect(parsedOpaque?.r).toBe(0x24);
    expect(parsedOpaque?.g).toBe(0x30);
    expect(parsedOpaque?.b).toBe(0x40);

    controller.update(
      makeState(
        {
          mode: 'dark',
          darkSlot: alphaImport.themeId,
          reduceTransparency: false,
        },
        [alphaImport],
      ),
    );
    expect(root.getAttribute('data-reduced-transparency')).toBe('false');
    expect(root.style.getPropertyValue('--ura-surface-frosted-bg')).toBe('#18203099');

    port.setMatch(QUERY_REDUCED_TRANSPARENCY, true);
    const osOpaqueFrosted = root.style.getPropertyValue('--ura-surface-frosted-bg');
    const parsedOsOpaque = parseCssColor(osOpaqueFrosted);
    expect(parsedOsOpaque?.a).toBe(1);
    expect(parsedOsOpaque?.r).toBe(0x24);
    expect(parsedOsOpaque?.g).toBe(0x30);
    expect(parsedOsOpaque?.b).toBe(0x40);
  });

  test('preserves focus, draft value/selection, scrollTop, node identity, and performs zero forced layout reads', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot(true);
    const port = createFakeMediaQueryPort();

    const scrollBox = document.createElement('div');
    scrollBox.style.height = '80px';
    scrollBox.style.overflow = 'auto';
    const tallContent = document.createElement('div');
    tallContent.style.height = '400px';
    scrollBox.appendChild(tallContent);

    const draftInput = document.createElement('textarea');
    draftInput.value = 'unsaved composer draft';
    root.appendChild(scrollBox);
    root.appendChild(draftInput);

    draftInput.focus();
    draftInput.setSelectionRange(2, 9);
    scrollBox.scrollTop = 45;

    const initialInput = draftInput;
    const initialScrollBox = scrollBox;
    const initialTallContent = tallContent;

    let layoutReadCount = 0;
    const restorers: Array<() => void> = [];

    const origGlobalGetComputedStyle = globalThis.getComputedStyle;
    const origWindowGetComputedStyle = window.getComputedStyle;
    const wrappedGetComputedStyle: typeof window.getComputedStyle = (...args) => {
      layoutReadCount += 1;
      return origWindowGetComputedStyle.apply(window, args);
    };
    globalThis.getComputedStyle = wrappedGetComputedStyle;
    window.getComputedStyle = wrappedGetComputedStyle;
    restorers.push(() => {
      globalThis.getComputedStyle = origGlobalGetComputedStyle;
      window.getComputedStyle = origWindowGetComputedStyle;
    });

    const origGetBoundingClientRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function getBoundingClientRectSpy() {
      layoutReadCount += 1;
      return origGetBoundingClientRect.call(this);
    };
    restorers.push(() => {
      Element.prototype.getBoundingClientRect = origGetBoundingClientRect;
    });

    const layoutGetters = [
      'offsetWidth',
      'offsetHeight',
      'offsetTop',
      'offsetLeft',
      'clientWidth',
      'clientHeight',
      'scrollWidth',
      'scrollHeight',
    ] as const;
    for (const prop of layoutGetters) {
      const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop);
      if (desc?.get) {
        const origGet = desc.get;
        Object.defineProperty(HTMLElement.prototype, prop, {
          ...desc,
          get() {
            layoutReadCount += 1;
            return origGet.call(this);
          },
        });
        restorers.push(() => {
          Object.defineProperty(HTMLElement.prototype, prop, desc);
        });
      }
    }

    const darkImport = makeSnapshot({
      themeId: makeImportedId('4'),
      label: 'Midnight Swap',
      slotKind: 'dark',
      colorOverrides: { '--ura-bg-canvas': '#11151C', '--ura-fg-primary': '#EEF2F7' },
    });

    try {
      const controller = startThemeController(
        root,
        makeState({ mode: 'system', darkSlot: darkImport.themeId }, [darkImport]),
        port,
      );
      activeControllers.push(controller);

      port.setMatch(QUERY_DARK, true);
      controller.update(
        makeState({ mode: 'light', lightSlot: 'usagii-warm-light', reduceTransparency: true }, [
          darkImport,
        ]),
      );
      port.setMatch(QUERY_FORCED_COLORS, true);
      port.setMatch(QUERY_FORCED_COLORS, false);

      expect(layoutReadCount).toBe(0);
      expect(document.activeElement).toBe(initialInput);
      expect(initialInput.value).toBe('unsaved composer draft');
      expect(initialInput.selectionStart).toBe(2);
      expect(initialInput.selectionEnd).toBe(9);
      expect(initialScrollBox.scrollTop).toBe(45);
      expect(root.contains(initialInput)).toBe(true);
      expect(root.contains(initialScrollBox)).toBe(true);
      expect(initialScrollBox.contains(initialTallContent)).toBe(true);
    } finally {
      for (const restore of restorers.reverse()) {
        restore();
      }
    }
  });

  test('applies typography, density, and chat width tokens and clears back to CSS defaults', async () => {
    const { startThemeController } = await loadApplyThemeModule();
    const root = createTestRoot();
    const port = createFakeMediaQueryPort();

    const controller = startThemeController(root, makeState(), port);
    activeControllers.push(controller);

    expect(root.getAttribute('data-font-weight')).toBe('regular');
    expect(root.style.getPropertyValue('--ura-terminal-font-size')).toBe('');

    controller.update(
      makeState({
        interfaceFont: 'segoe',
        codeFont: 'cascadia-code',
        interfaceFontSize: 110,
        chatFontSize: 120,
        interfaceFontWeight: 'strong',
        terminalFontSize: 16,
        editorFontSize: 14,
        spacingDensity: 90,
        chatWidth: 'wider',
      }),
    );

    expect(root.getAttribute('data-font-weight')).toBe('strong');
    expect(root.getAttribute('data-density')).toBe('90');
    expect(root.style.getPropertyValue('--ura-font-ui')).toContain('Segoe UI Variable');
    expect(root.style.getPropertyValue('--ura-font-code')).toContain('Cascadia Code');
    expect(root.style.getPropertyValue('--ura-terminal-font-size')).toBe('16px');
    expect(root.style.getPropertyValue('--ura-editor-font-size')).toBe('14px');
    expect(root.style.getPropertyValue('--ura-chat-column-width')).toBe('960px');
    expect(root.style.getPropertyValue('--ura-label-weight')).toBe('600');

    controller.update(makeState());
    expect(root.getAttribute('data-font-weight')).toBe('regular');
    expect(root.hasAttribute('data-density')).toBe(false);
    expect(root.style.getPropertyValue('--ura-terminal-font-size')).toBe('');
    expect(root.style.getPropertyValue('--ura-chat-column-width')).toBe('');
  });
});
