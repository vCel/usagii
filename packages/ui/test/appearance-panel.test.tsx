import { beforeAll, describe, expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import {
  type AppearanceSettings,
  type AppearanceState,
  DEFAULT_APPEARANCE_SETTINGS,
  type ThemeSnapshot,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { PrimitiveI18nProvider } from '../src/components/primitives/shared';
import { CATALOGS, createI18n, translate } from '../src/i18n/catalog';
import type { CatalogKey, SupportedLocale } from '../src/i18n/types';
import {
  type AppearanceSession,
  type AppearanceSessionIpc,
  createAppearanceSession,
  type ThemeScanEntry,
} from '../src/lib/appearance-session';
import type { FilePickerFn } from '../src/lib/file-picker';
import { IndexTabsHost } from '../src/primitives/tabs';
import {
  type MediaPreferences,
  type ResolvedAppearance,
  resolveEffectiveAppearance,
} from '../src/theme/media-queries';

const PANEL_MODULE = '../src/pages/AppearancePanel';

interface PanelProps {
  readonly session: AppearanceSession;
  readonly resolved: ResolvedAppearance;
  readonly pickFile: FilePickerFn;
}

interface PanelModule {
  readonly AppearancePanel: (props: PanelProps) => JSX.Element;
}

let panelMod: PanelModule;

beforeAll(async () => {
  panelMod = (await import(PANEL_MODULE)) as PanelModule;
});

const LOCALES: readonly SupportedLocale[] = ['en', 'zh-Hans', 'zh-Hant', 'ja'];

type Method = 'attach' | 'getAppearance' | 'updateSettings' | 'scanThemes' | 'importTheme';
type EditorApp = 'vscode' | 'vscode-insiders' | 'cursor' | 'vscode-oss';
type SourceApp = EditorApp | 'file';

interface Call {
  readonly method: Method;
  readonly args: unknown;
}

class FakeWireError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`engine request failed at C:\\Users\\private\\${code}.jsonc`);
    this.code = code;
  }
}

interface ThemeFixture {
  readonly seed: string;
  readonly label: string;
  readonly sourceApp: SourceApp;
  readonly slotKind: ThemeSnapshot['slotKind'];
  readonly failing?: ThemeSnapshot['failingAaPairs'];
}

const FAILING_LIGHT: ThemeSnapshot['failingAaPairs'] = [
  {
    pairId: 'muted-on-surface',
    fgVar: '--ura-fg-muted',
    bgVar: '--ura-bg-surface',
    ratio: 3.1,
    requiredRatio: 4.5,
  },
  {
    pairId: 'border-on-elevated',
    fgVar: '--ura-border-strong',
    bgVar: '--ura-bg-elevated',
    ratio: 2.4,
    requiredRatio: 3,
  },
];

const FAILING_DARK: ThemeSnapshot['failingAaPairs'] = [
  {
    pairId: 'primary-on-canvas',
    fgVar: '--ura-fg-primary',
    bgVar: '--ura-bg-canvas',
    ratio: 2.9,
    requiredRatio: 4.5,
  },
];

const THEMES = {
  sol: { seed: 'a', label: 'Solarized Warm', sourceApp: 'vscode', slotKind: 'light' },
  ayu: { seed: 'b', label: 'Ayu Light', sourceApp: 'vscode-insiders', slotKind: 'light' },
  cur: { seed: 'c', label: 'Cursor Daylight', sourceApp: 'cursor', slotKind: 'light' },
  quiet: { seed: 'e', label: 'Quiet Light', sourceApp: 'vscode-oss', slotKind: 'light' },
  paper: { seed: 'f', label: 'Studio Paper', sourceApp: 'file', slotKind: 'light' },
  clean: { seed: '6', label: 'Clean Light', sourceApp: 'cursor', slotKind: 'light' },
  low: {
    seed: '4',
    label: 'Low AA Light',
    sourceApp: 'vscode',
    slotKind: 'light',
    failing: FAILING_LIGHT,
  },
  hcl: { seed: '1', label: 'Contrast Light', sourceApp: 'vscode', slotKind: 'hc-light' },
  plum: { seed: '2', label: 'Dark Plum', sourceApp: 'vscode', slotKind: 'dark' },
  darkBad: {
    seed: '5',
    label: 'Dark Low AA',
    sourceApp: 'vscode',
    slotKind: 'dark',
    failing: FAILING_DARK,
  },
  hcd: { seed: '3', label: 'Contrast Night', sourceApp: 'cursor', slotKind: 'hc-dark' },
} as const satisfies Record<string, ThemeFixture>;

type ThemeKey = keyof typeof THEMES;

const THEME_KEYS = Object.keys(THEMES) as ThemeKey[];

function themeId(seed: string): ThemeSnapshot['themeId'] {
  return `import-${seed.repeat(64)}` as ThemeSnapshot['themeId'];
}

function snapshotOf(fixture: ThemeFixture, sourcePath = `C:\\themes\\${fixture.seed}.json`) {
  return {
    themeId: themeId(fixture.seed),
    label: fixture.label,
    sourcePath,
    sourceApp: fixture.sourceApp,
    digest: fixture.seed.repeat(64),
    slotKind: fixture.slotKind,
    tokens: {} as ThemeSnapshot['tokens'],
    tokenColors: [],
    failingAaPairs: fixture.failing ? [...fixture.failing] : [],
  } satisfies ThemeSnapshot;
}

function idOf(key: ThemeKey): ThemeSnapshot['themeId'] {
  return themeId(THEMES[key].seed);
}

const DISCOVERIES: ThemeScanEntry[] = [
  {
    id: 'discovery-daylight',
    label: 'Discovered Daylight',
    sourceApp: 'cursor',
    uiTheme: 'vs',
    themePath: 'C:\\ext\\daylight.json',
  },
  {
    id: 'discovery-hc-light',
    label: 'Discovered HC Light',
    sourceApp: 'vscode',
    uiTheme: 'hc-light',
    themePath: 'C:\\ext\\hc-light.json',
  },
  {
    id: 'discovery-midnight',
    label: 'Discovered Midnight',
    sourceApp: 'vscode-oss',
    uiTheme: 'vs-dark',
    themePath: 'C:\\ext\\midnight.json',
  },
  {
    id: 'discovery-hc-dark',
    label: 'Discovered HC Dark',
    sourceApp: 'vscode-insiders',
    uiTheme: 'hc-black',
    themePath: 'C:\\ext\\hc-dark.json',
  },
];

const DISCOVERY_KIND: Record<ThemeScanEntry['uiTheme'], ThemeSnapshot['slotKind']> = {
  vs: 'light',
  'vs-dark': 'dark',
  'hc-light': 'hc-light',
  'hc-black': 'hc-dark',
};

const DISCOVERY_SEEDS: Record<string, string> = {
  'discovery-daylight': '7',
  'discovery-hc-light': '8',
  'discovery-midnight': '9',
  'discovery-hc-dark': 'd',
};

const IMPORTED_FILE_PATH = 'C:\\themes\\imported-light.json';
const IMPORTED_FILE_SEED = '0';
const MALFORMED_FILE_PATH = 'C:\\themes\\broken.jsonc';

interface ProfilePort {
  state: AppearanceState;
}

interface FakeIpc extends AppearanceSessionIpc {
  readonly calls: Call[];
  readonly port: ProfilePort;
  scanResult: ThemeScanEntry[];
  hold(method: Method): () => void;
  failNext(method: Method, code: string): void;
  count(method: Method): number;
  last(method: Method): unknown;
}

function createFakeIpc(port: ProfilePort): FakeIpc {
  const calls: Call[] = [];
  const holds = new Map<Method, Promise<void>>();
  const failures = new Map<Method, string>();

  async function enter(method: Method, args: unknown): Promise<void> {
    calls.push({ method, args });
    const gate = holds.get(method);
    if (gate !== undefined) {
      await gate;
    }
    const code = failures.get(method);
    if (code !== undefined) {
      failures.delete(method);
      throw new FakeWireError(code);
    }
  }

  const ipc: FakeIpc = {
    calls,
    port,
    scanResult: [],
    async attach() {
      await enter('attach', undefined);
      return { pid: 1, engineVersion: '0.0.0', reattached: false, pipeName: 'fake' };
    },
    async getAppearance() {
      await enter('getAppearance', undefined);
      return structuredClone(port.state);
    },
    async updateSettings(settings: AppearanceSettings) {
      await enter('updateSettings', settings);
      port.state = { settings: { ...settings }, themes: port.state.themes };
      return structuredClone(port.state);
    },
    async scanThemes() {
      await enter('scanThemes', undefined);
      return structuredClone(ipc.scanResult);
    },
    async importTheme(request) {
      await enter('importTheme', request);
      let snapshot: ThemeSnapshot;
      if ('discoveryId' in request) {
        const entry = ipc.scanResult.find((candidate) => candidate.id === request.discoveryId);
        if (entry === undefined) {
          throw new FakeWireError('discovery_not_found');
        }
        snapshot = snapshotOf(
          {
            seed: DISCOVERY_SEEDS[entry.id] ?? 'b',
            label: entry.label,
            sourceApp: entry.sourceApp,
            slotKind: DISCOVERY_KIND[entry.uiTheme],
          },
          entry.themePath,
        );
      } else if (request.sourcePath === IMPORTED_FILE_PATH) {
        snapshot = snapshotOf(
          {
            seed: IMPORTED_FILE_SEED,
            label: 'Imported Light',
            sourceApp: 'file',
            slotKind: 'light',
          },
          request.sourcePath,
        );
      } else {
        throw new FakeWireError('malformed_jsonc');
      }
      if (!port.state.themes.some((theme) => theme.themeId === snapshot.themeId)) {
        port.state = { ...port.state, themes: [...port.state.themes, snapshot] };
      }
      return snapshot;
    },
    hold(method) {
      let release: () => void = () => undefined;
      holds.set(
        method,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => {
        holds.delete(method);
        release();
      };
    },
    failNext(method, code) {
      failures.set(method, code);
    },
    count: (method) => calls.filter((call) => call.method === method).length,
    last: (method) => [...calls].reverse().find((call) => call.method === method)?.args,
  };
  return ipc;
}

interface PickerSpy {
  readonly fn: FilePickerFn;
  readonly calls: Array<[string, string]>;
}

function createPicker(impl: () => Promise<string | null>): PickerSpy {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    fn: (title, filterLabel) => {
      calls.push([title, filterLabel]);
      return impl();
    },
  };
}

const NO_MEDIA: MediaPreferences = {
  prefersDark: false,
  prefersReducedMotion: false,
  prefersHighContrast: false,
  prefersReducedTransparency: false,
  forcedColors: false,
};

interface MountOptions {
  readonly locale?: SupportedLocale;
  readonly settings?: Partial<AppearanceSettings>;
  readonly picker?: PickerSpy;
  readonly media?: Partial<MediaPreferences>;
  readonly loadFails?: boolean;
}

interface Mounted {
  readonly container: HTMLElement;
  readonly ipc: FakeIpc;
  readonly session: AppearanceSession;
  readonly picker: PickerSpy;
  readonly locale: SupportedLocale;
  readonly getByRole: (role: string, options?: { name?: string }) => HTMLElement;
  readonly queryByRole: (role: string, options?: { name?: string }) => HTMLElement | null;
  readonly getAllByRole: (role: string) => HTMLElement[];
  readonly queryAllByRole: (role: string) => HTMLElement[];
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(options: MountOptions = {}): Promise<Mounted> {
  const locale = options.locale ?? 'en';
  const port: ProfilePort = {
    state: {
      settings: { ...DEFAULT_APPEARANCE_SETTINGS, ...options.settings },
      themes: THEME_KEYS.map((key) => snapshotOf(THEMES[key])),
    },
  };
  const ipc = createFakeIpc(port);
  ipc.scanResult = structuredClone(DISCOVERIES);
  const session = createAppearanceSession(ipc);
  if (options.loadFails) {
    ipc.failNext('attach', 'engine_unavailable');
  }
  await session.load();
  ipc.calls.length = 0;
  const picker = options.picker ?? createPicker(() => Promise.resolve(null));
  const media: MediaPreferences = { ...NO_MEDIA, ...options.media };
  const [mediaSignal] = createSignal(media);
  const i18n = createI18n(locale);
  const view = render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      {/* The real settings host, so the Color Themes sub-page gets its "Appearance /" back link. */}
      <IndexTabsHost
        ariaLabel="Settings"
        tabs={[{ id: 'appearance', label: tr(locale, 'shell.view.appearance') }]}
        value="appearance"
        onChange={() => {}}
      >
        <panelMod.AppearancePanel
          session={session}
          resolved={resolveEffectiveAppearance(session.state(), mediaSignal())}
          pickFile={picker.fn}
        />
      </IndexTabsHost>
    </PrimitiveI18nProvider>
  ));
  return {
    container: view.container,
    ipc,
    session,
    picker,
    locale,
    getByRole: (role, roleOptions) => view.getByRole(role, roleOptions),
    queryByRole: (role, roleOptions) => view.queryByRole(role, roleOptions),
    getAllByRole: (role) => view.getAllByRole(role),
    queryAllByRole: (role) => view.queryAllByRole(role),
  };
}

function tr(locale: SupportedLocale, key: CatalogKey, params?: Record<string, string | number>) {
  return translate(locale, key, params);
}

function must<T>(value: T | null | undefined, message: string): T {
  if (value === null || value === undefined) {
    throw new Error(message);
  }
  return value;
}

/** Opens the Color Themes sub-page (mode switcher, slot pickers, rescan) from the main Theme row, once. */
function openThemes(view: Mounted): void {
  const browse = view.queryByRole('button', { name: tr(view.locale, 'appearance.browseThemes') });
  if (browse !== null) {
    fireEvent.click(browse);
  }
}

/** Leaves the Color Themes sub-page through the host's "Appearance" breadcrumb, if it is open. */
function openMain(view: Mounted): void {
  const crumb = view.container.querySelector<HTMLButtonElement>('.ura-index-crumb');
  if (crumb !== null) {
    fireEvent.click(crumb);
  }
}

function rescanButton(view: Mounted, name: string): HTMLElement {
  openThemes(view);
  return view.getByRole('button', { name });
}

/** The theme slot's card picker (radio group named by the slot label), switching the Light / Dark list tab to it. */
function slotGroup(view: Mounted, labelText: string): HTMLElement {
  openThemes(view);
  const shown = view.queryByRole('radiogroup', { name: labelText });
  if (shown !== null) {
    return shown;
  }
  const tabs = fieldset(view, tr(view.locale, 'appearance.themes.listTabs'));
  const which =
    labelText === slotLabel(view, 'light') ? 'appearance.mode.light' : 'appearance.mode.dark';
  fireEvent.click(segment(tabs, tr(view.locale, which)));
  return view.getByRole('radiogroup', { name: labelText });
}

/** The checked card of a theme slot picker; its text holds the theme label and badges. */
function combobox(view: Mounted, labelText: string): HTMLElement {
  return must(
    slotGroup(view, labelText).querySelector<HTMLElement>('[role="radio"][aria-checked="true"]'),
    `slot "${labelText}" has no checked card`,
  );
}

function fieldset(view: Mounted, ariaLabel: string): HTMLElement {
  if (
    ariaLabel === tr(view.locale, 'appearance.mode.label') ||
    ariaLabel === tr(view.locale, 'appearance.themes.listTabs')
  ) {
    openThemes(view);
  } else {
    openMain(view);
  }
  return must(
    Array.from(view.container.querySelectorAll('fieldset')).find(
      (candidate) => candidate.getAttribute('aria-label') === ariaLabel,
    ),
    `no segmented control "${ariaLabel}"`,
  );
}

function segment(group: HTMLElement, text: string): HTMLButtonElement {
  return must(
    Array.from(group.querySelectorAll('button')).find(
      (candidate) => candidate.textContent?.trim() === text,
    ),
    `no segment "${text}"`,
  ) as HTMLButtonElement;
}

function segmentTexts(group: HTMLElement): string[] {
  return Array.from(group.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '');
}

function slotLabel(view: Mounted, which: 'light' | 'dark'): string {
  return tr(
    view.locale,
    which === 'light' ? 'appearance.lightSlot.label' : 'appearance.darkSlot.label',
  );
}

interface OptionInfo {
  readonly element: HTMLElement;
  readonly label: string;
  readonly badge: string;
}

/** Every card in the slot picker that contains `trigger` (any card of that slot). */
function openOptions(_view: Mounted, trigger: HTMLElement): OptionInfo[] {
  const group = must(
    trigger.closest<HTMLElement>('[role="radiogroup"]'),
    'card outside a radiogroup',
  );
  return Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]')).map((element) => ({
    element,
    label: element.querySelector('.ura-choice-card-label')?.textContent?.trim() ?? '',
    // The theme's origin is the swatch's corner tag; status badges (Active, Preview after import) sit below.
    badge: element.querySelector('.ura-swatch-tag')?.textContent?.trim() ?? '',
  }));
}

function optionLabels(options: readonly OptionInfo[]): string[] {
  return options.map((option) => option.label).sort();
}

function chooseOption(options: readonly OptionInfo[], label: string): void {
  fireEvent.click(must(options.find((option) => option.label === label)?.element, label));
}

function sorted(values: readonly string[]): string[] {
  return [...values].sort();
}

function lastSettings(ipc: FakeIpc): AppearanceSettings {
  return must(ipc.last('updateSettings'), 'no updateSettings call') as AppearanceSettings;
}

function builtinLabel(locale: SupportedLocale, key: 'warmLight' | 'dark' | 'highContrast'): string {
  return tr(locale, `appearance.builtin.${key}`);
}

function labelsFor(kind: ThemeSnapshot['slotKind']): string[] {
  return THEME_KEYS.filter((key) => THEMES[key].slotKind === kind).map((key) => THEMES[key].label);
}

function alertText(view: Mounted): string {
  return view
    .queryAllByRole('alert')
    .map((node) => node.textContent ?? '')
    .join('\n');
}

const SOURCE_KEYS: Record<SourceApp, CatalogKey> = {
  vscode: 'appearance.sourceApp.vscode',
  'vscode-insiders': 'appearance.sourceApp.vscodeInsiders',
  cursor: 'appearance.sourceApp.cursor',
  'vscode-oss': 'appearance.sourceApp.vscodeOss',
  file: 'appearance.sourceApp.file',
};

describe('AppearancePanel settings controls', () => {
  test('mode and each override write exactly their own settings field', async () => {
    const view = await mount();
    const t = (key: CatalogKey) => tr(view.locale, key);
    let expected: AppearanceSettings = { ...DEFAULT_APPEARANCE_SETTINGS };

    fireEvent.click(segment(fieldset(view, t('appearance.mode.label')), t('appearance.mode.dark')));
    await settle();
    expected = { ...expected, mode: 'dark' };
    expect(lastSettings(view.ipc)).toEqual(expected);

    fireEvent.click(
      segment(fieldset(view, t('appearance.reduceMotion.label')), t('appearance.reduceMotion.on')),
    );
    await settle();
    expected = { ...expected, reduceMotion: 'on' };
    expect(lastSettings(view.ipc)).toEqual(expected);

    fireEvent.click(
      segment(fieldset(view, t('appearance.highContrast.label')), t('appearance.highContrast.on')),
    );
    await settle();
    expected = { ...expected, highContrast: 'on' };
    expect(lastSettings(view.ipc)).toEqual(expected);

    const toggle = view.getByRole('switch', { name: t('appearance.reduceTransparency.label') });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    await settle();
    expected = { ...expected, reduceTransparency: true };
    expect(lastSettings(view.ipc)).toEqual(expected);
    expect(
      view
        .getByRole('switch', { name: t('appearance.reduceTransparency.label') })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(view.ipc.count('updateSettings')).toBe(4);
  });

  test('choosing a saved theme in each slot select writes only that slot', async () => {
    const view = await mount();
    chooseOption(openOptions(view, combobox(view, slotLabel(view, 'light'))), THEMES.sol.label);
    await settle();
    expect(lastSettings(view.ipc)).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: idOf('sol'),
    });

    chooseOption(openOptions(view, combobox(view, slotLabel(view, 'dark'))), THEMES.plum.label);
    await settle();
    expect(lastSettings(view.ipc)).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: idOf('sol'),
      darkSlot: idOf('plum'),
    });
    expect(view.ipc.count('importTheme')).toBe(0);
  });

  test('arrow keys move to the next theme card, select it and keep focus on it', async () => {
    const view = await mount();
    const checked = combobox(view, slotLabel(view, 'light'));
    expect(checked.tabIndex).toBe(0);
    checked.focus();
    fireEvent.keyDown(checked, { key: 'ArrowRight' });
    await settle();
    const cards = openOptions(view, checked);
    const index = cards.findIndex((card) => card.element === checked);
    const next = must(cards[(index + 1) % cards.length], 'no next card');
    const target = must(
      THEME_KEYS.find((key) => THEMES[key].label === next.label),
      'next card is not a saved theme',
    );
    expect(lastSettings(view.ipc).lightSlot).toBe(idOf(target));
    expect(document.activeElement).toBe(next.element);
  });

  test('segment arrow keys change the mode and move focus to the new segment', async () => {
    const view = await mount();
    const group = fieldset(view, tr(view.locale, 'appearance.mode.label'));
    const system = segment(group, tr(view.locale, 'appearance.mode.system'));
    system.focus();
    fireEvent.keyDown(system, { key: 'ArrowRight' });
    await settle();
    const sent = lastSettings(view.ipc);
    expect(sent.mode).not.toBe('system');
    expect(document.activeElement?.textContent?.trim()).toBe(
      tr(view.locale, `appearance.mode.${sent.mode}`),
    );
    expect(group.contains(document.activeElement)).toBe(true);
  });
});

describe('AppearancePanel option lists', () => {
  test('normal mode offers polarity-matching built-in, saved and discovered themes only', async () => {
    const view = await mount();
    fireEvent.click(rescanButton(view, tr('en', 'appearance.rescan')));
    await settle();

    const light = openOptions(view, combobox(view, slotLabel(view, 'light')));
    expect(optionLabels(light)).toEqual(
      sorted([builtinLabel('en', 'warmLight'), ...labelsFor('light'), 'Discovered Daylight']),
    );
    fireEvent.keyDown(combobox(view, slotLabel(view, 'light')), { key: 'Escape' });

    const dark = openOptions(view, combobox(view, slotLabel(view, 'dark')));
    expect(optionLabels(dark)).toEqual(
      sorted([builtinLabel('en', 'dark'), ...labelsFor('dark'), 'Discovered Midnight']),
    );
  });

  test('effective high contrast offers built-in and matching HC entries and shows the fallback without saving', async () => {
    const view = await mount({
      settings: { highContrast: 'on', lightSlot: idOf('sol'), darkSlot: idOf('plum') },
    });
    fireEvent.click(rescanButton(view, tr('en', 'appearance.rescan')));
    await settle();

    const lightTrigger = combobox(view, slotLabel(view, 'light'));
    expect(lightTrigger.textContent).toContain(builtinLabel('en', 'highContrast'));
    const light = openOptions(view, lightTrigger);
    expect(optionLabels(light)).toEqual(
      sorted([builtinLabel('en', 'highContrast'), ...labelsFor('hc-light'), 'Discovered HC Light']),
    );
    fireEvent.keyDown(lightTrigger, { key: 'Escape' });

    const darkTrigger = combobox(view, slotLabel(view, 'dark'));
    expect(darkTrigger.textContent).toContain(builtinLabel('en', 'highContrast'));
    const dark = openOptions(view, darkTrigger);
    expect(optionLabels(dark)).toEqual(
      sorted([builtinLabel('en', 'highContrast'), ...labelsFor('hc-dark'), 'Discovered HC Dark']),
    );
    expect(view.ipc.count('updateSettings')).toBe(0);
  });

  for (const locale of LOCALES) {
    test(`source badges are localized for every origin in ${locale}`, async () => {
      const view = await mount({ locale });
      const options = openOptions(view, combobox(view, slotLabel(view, 'light')));
      const builtin = must(
        options.find((option) => option.label === builtinLabel(locale, 'warmLight')),
        'built-in option missing',
      );
      expect(builtin.badge).toBe(tr(locale, 'appearance.builtin.label'));
      const origins = new Set<SourceApp>();
      for (const key of THEME_KEYS) {
        const fixture: ThemeFixture = THEMES[key];
        if (fixture.slotKind !== 'light') {
          continue;
        }
        origins.add(fixture.sourceApp);
        const option = must(
          options.find((candidate) => candidate.label === fixture.label),
          fixture.label,
        );
        expect(option.badge).toBe(tr(locale, SOURCE_KEYS[fixture.sourceApp]));
        // The origin is a plain tag, not a status badge: an unselected saved theme carries no status.
        expect(option.element.querySelector('[data-tone]')).toBeNull();
      }
      expect(origins).toEqual(
        new Set<SourceApp>(['vscode', 'vscode-insiders', 'cursor', 'vscode-oss', 'file']),
      );
    });
  }
});

describe('AppearancePanel import and rescan flows', () => {
  test('cancelling the native picker makes no engine calls and shows no alert', async () => {
    const picker = createPicker(() => Promise.resolve(null));
    const view = await mount({ picker });
    fireEvent.click(view.getByRole('button', { name: tr('en', 'appearance.importVscodeTheme') }));
    await settle();
    expect(picker.calls).toEqual([
      [tr('en', 'appearance.importFile'), tr('en', 'appearance.pickerFilter')],
    ]);
    expect(view.ipc.calls).toEqual([]);
    expect(view.queryByRole('alert')).toBeNull();
  });

  test('repeated clicks while the native picker is open open it once', async () => {
    let finish: (value: string | null) => void = () => undefined;
    const picker = createPicker(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    const view = await mount({ picker });
    const button = view.getByRole('button', { name: tr('en', 'appearance.importVscodeTheme') });
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    expect(picker.calls.length).toBe(1);
    finish(null);
    await settle();
    expect(view.ipc.calls).toEqual([]);
  });

  for (const locale of LOCALES) {
    test(`picker rejection shows only the plain localized failure in ${locale}`, async () => {
      const picker = createPicker(() =>
        Promise.reject(new Error('dialog crashed C:\\Users\\private')),
      );
      const view = await mount({ locale, picker, settings: { lightSlot: idOf('sol') } });
      fireEvent.click(
        view.getByRole('button', { name: tr(locale, 'appearance.importVscodeTheme') }),
      );
      await settle();
      const text = alertText(view);
      expect(text).toContain(tr(locale, 'appearance.error.operationFailed'));
      expect(text).not.toContain('dialog crashed');
      expect(text).not.toContain('private');
      expect(view.ipc.calls).toEqual([]);
      expect(combobox(view, slotLabel(view, 'light')).textContent).toContain(THEMES.sol.label);
    });

    test(`malformed import keeps the current theme and names it in ${locale}`, async () => {
      const picker = createPicker(() => Promise.resolve(MALFORMED_FILE_PATH));
      const view = await mount({ locale, picker, settings: { lightSlot: idOf('sol') } });
      fireEvent.click(
        view.getByRole('button', { name: tr(locale, 'appearance.importVscodeTheme') }),
      );
      await settle();
      expect(view.ipc.last('importTheme')).toEqual({
        sourceApp: 'file',
        sourcePath: MALFORMED_FILE_PATH,
      });
      const text = alertText(view);
      expect(text).toContain(tr(locale, 'appearance.error.malformedJsonc'));
      expect(text).toContain(tr(locale, 'appearance.unchangedTheme', { theme: THEMES.sol.label }));
      expect(text).not.toContain('engine request failed');
      expect(text).not.toContain('private');
      expect(text).not.toContain('broken.jsonc');
      expect(view.ipc.count('updateSettings')).toBe(0);
      expect(combobox(view, slotLabel(view, 'light')).textContent).toContain(THEMES.sol.label);
    });
  }

  test('an imported file joins its slot menu without being activated', async () => {
    const picker = createPicker(() => Promise.resolve(IMPORTED_FILE_PATH));
    const view = await mount({ picker });
    fireEvent.click(view.getByRole('button', { name: tr('en', 'appearance.importVscodeTheme') }));
    await settle();
    expect(view.ipc.last('importTheme')).toEqual({
      sourceApp: 'file',
      sourcePath: IMPORTED_FILE_PATH,
    });
    expect(view.ipc.count('updateSettings')).toBe(0);
    const trigger = combobox(view, slotLabel(view, 'light'));
    expect(trigger.textContent).toContain(builtinLabel('en', 'warmLight'));
    const options = openOptions(view, trigger);
    const imported = must(
      options.find((option) => option.label === 'Imported Light'),
      'imported theme missing from menu',
    );
    expect(imported.badge).toBe(tr('en', 'appearance.sourceApp.file'));
    expect(view.queryByRole('alert')).toBeNull();
  });

  test('a running scan exposes status and busy state until it finishes', async () => {
    const view = await mount();
    const release = view.ipc.hold('scanThemes');
    const rescan = rescanButton(view, tr('en', 'appearance.rescan'));
    fireEvent.click(rescan);
    expect(rescan.getAttribute('aria-busy')).toBe('true');
    const scanning = tr('en', 'appearance.scanning');
    expect(view.getAllByRole('status').some((node) => node.textContent?.includes(scanning))).toBe(
      true,
    );
    fireEvent.click(rescan);
    expect(view.ipc.count('scanThemes')).toBe(1);
    release();
    await settle();
    expect(rescan.getAttribute('aria-busy')).toBeNull();
    expect(view.queryAllByRole('status').some((node) => node.textContent?.includes(scanning))).toBe(
      false,
    );
  });

  test('selecting a discovered theme imports it by id and then assigns the slot', async () => {
    const view = await mount();
    fireEvent.click(rescanButton(view, tr('en', 'appearance.rescan')));
    await settle();
    chooseOption(
      openOptions(view, combobox(view, slotLabel(view, 'light'))),
      'Discovered Daylight',
    );
    await settle();
    expect(view.ipc.calls.map((call) => call.method)).toEqual([
      'scanThemes',
      'importTheme',
      'getAppearance',
      'updateSettings',
    ]);
    expect(view.ipc.last('importTheme')).toEqual({
      sourceApp: 'cursor',
      discoveryId: 'discovery-daylight',
    });
    expect(lastSettings(view.ipc)).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: themeId('7'),
    });
    expect(combobox(view, slotLabel(view, 'light')).textContent).toContain('Discovered Daylight');
  });

  test('a failed load shows retry and recovers the panel', async () => {
    const view = await mount({ loadFails: true });
    const retry = view.getByRole('button', { name: tr('en', 'appearance.retry') });
    expect(alertText(view)).toContain(tr('en', 'appearance.error.operationFailed'));
    fireEvent.click(retry);
    await settle();
    expect(view.queryByRole('button', { name: tr('en', 'appearance.retry') })).toBeNull();
    expect(view.queryByRole('alert')).toBeNull();
    expect(combobox(view, slotLabel(view, 'light')).getAttribute('aria-disabled')).toBeNull();
  });
});

describe('AppearancePanel forced colors', () => {
  test('forced colors shows the info badge', async () => {
    const view = await mount({
      settings: { mode: 'light', lightSlot: idOf('low') },
      media: { forcedColors: true },
    });
    const info = must(
      Array.from(view.container.querySelectorAll('[data-tone="info"]')).find((node) =>
        node.textContent?.includes(tr('en', 'appearance.forcedColorsActive')),
      ),
      'forced colors info badge missing',
    );
    expect(info.querySelector('svg')).not.toBeNull();
    expect(view.container.querySelector('[data-tone="warning"]')).toBeNull();
    expect(view.container.textContent).not.toContain('fg-muted');
    expect(view.ipc.count('updateSettings')).toBe(0);
  });
});

describe('AppearancePanel localized text and ARIA', () => {
  for (const locale of LOCALES) {
    test(`renders headings, controls and labels in ${locale}`, async () => {
      const view = await mount({ locale });
      const t = (key: CatalogKey) => tr(locale, key);

      const headings = view.getAllByRole('heading').map((node) => node.textContent ?? '');
      const headingText = headings.join('\n');
      // The Settings hub sheet carries the section title; the panel renders only its group headings.
      for (const key of [
        'appearance.themeHeading',
        'appearance.density.heading',
        'appearance.localization.heading',
        'appearance.reading.heading',
        'appearance.a11y.heading',
      ] as const) {
        expect(headingText).toContain(t(key));
      }

      expect(view.getByRole('button', { name: t('appearance.importVscodeTheme') })).toBeTruthy();
      expect(rescanButton(view, t('appearance.rescan'))).toBeTruthy();
      expect(view.getByRole('button', { name: t('appearance.importFile') })).toBeTruthy();

      const mode = fieldset(view, t('appearance.mode.label'));
      expect(segmentTexts(mode).sort()).toEqual(
        sorted([
          t('appearance.mode.light'),
          t('appearance.mode.dark'),
          t('appearance.mode.system'),
        ]),
      );
      expect(segment(mode, t('appearance.mode.system')).getAttribute('aria-pressed')).toBe('true');
      expect(segment(mode, t('appearance.mode.dark')).getAttribute('aria-pressed')).toBe('false');

      const motion = fieldset(view, t('appearance.reduceMotion.label'));
      expect(segmentTexts(motion).sort()).toEqual(
        sorted([t('appearance.reduceMotion.system'), t('appearance.reduceMotion.on')]),
      );
      const contrast = fieldset(view, t('appearance.highContrast.label'));
      expect(segmentTexts(contrast).sort()).toEqual(
        sorted([t('appearance.highContrast.system'), t('appearance.highContrast.on')]),
      );
      expect(
        segment(contrast, t('appearance.highContrast.system')).getAttribute('aria-pressed'),
      ).toBe('true');

      const toggle = view.getByRole('switch', { name: t('appearance.reduceTransparency.label') });
      expect(toggle.getAttribute('aria-checked')).toBe('false');

      expect(combobox(view, t('appearance.lightSlot.label')).textContent).toContain(
        builtinLabel(locale, 'warmLight'),
      );
      expect(combobox(view, t('appearance.darkSlot.label')).textContent).toContain(
        builtinLabel(locale, 'dark'),
      );
      openMain(view);
      expect(view.container.textContent).not.toContain(t('appearance.contrast.heading'));
      expect(view.queryByRole('alert')).toBeNull();
      expect(CATALOGS[locale]['appearance.title']).toBeTruthy();
    });
  }
});

describe('AppearancePanel theme preview', () => {
  test('the hero previews the theme in effect and follows color mode', async () => {
    const view = await mount({ settings: { mode: 'dark' } });
    // The built-in "Dark" theme in Dark mode: the caption drops the duplicate mode name.
    const caption = builtinLabel('en', 'dark');
    openThemes(view);
    const hero = view.getByRole('img', { name: caption });
    expect(hero.getAttribute('data-size')).toBe('hero');
    expect(hero.getAttribute('data-empty')).toBeNull();

    fireEvent.click(
      segment(fieldset(view, tr('en', 'appearance.mode.label')), tr('en', 'appearance.mode.light')),
    );
    await settle();
    const lightCaption = tr('en', 'appearance.preview.caption', {
      theme: builtinLabel('en', 'warmLight'),
      mode: tr('en', 'appearance.mode.light'),
    });
    expect(view.getByRole('img', { name: lightCaption })).toBeTruthy();
  });

  test('every saved theme card paints a swatch; a scanned theme shows a placeholder until imported', async () => {
    const view = await mount();
    for (const card of openOptions(view, combobox(view, slotLabel(view, 'light')))) {
      expect(card.element.querySelector('.ura-swatch')?.getAttribute('data-empty')).toBeNull();
    }
    fireEvent.click(rescanButton(view, tr('en', 'appearance.rescan')));
    await settle();
    const scanned = must(
      openOptions(view, combobox(view, slotLabel(view, 'light'))).find(
        (card) => card.label === 'Discovered Daylight',
      ),
      'scanned light theme card missing',
    );
    expect(scanned.element.querySelector('.ura-swatch')?.getAttribute('data-empty')).toBe('true');
    expect(scanned.element.textContent).toContain(tr('en', 'appearance.previewAfterImport'));
  });
});

describe('AppearancePanel density, localization, and reading controls', () => {
  test('hides the deferred editor font size while preserving the saved value', async () => {
    const view = await mount({ settings: { editorFontSize: 19 } });
    expect(
      view.container.querySelectorAll('[data-setting-id="appearance.editorFontSize"]'),
    ).toHaveLength(0);

    fireEvent.click(
      view.getByRole('button', {
        name: `Increase ${tr(view.locale, 'appearance.terminalFontSize.label')}`,
      }),
    );
    await settle();
    expect(lastSettings(view.ipc)).toMatchObject({ editorFontSize: 19, terminalFontSize: 15 });
    expect(view.ipc.port.state.settings.editorFontSize).toBe(19);
  });

  test('updates steppers, font weight, chat width, and reading switches', async () => {
    const view = await mount();
    const t = (key: CatalogKey) => tr(view.locale, key);

    fireEvent.click(
      view.getByRole('button', { name: `Increase ${t('appearance.terminalFontSize.label')}` }),
    );
    await settle();
    expect(lastSettings(view.ipc).terminalFontSize).toBe(15);

    fireEvent.click(
      view.getByRole('button', {
        name: `${t('appearance.resetDefault')}: ${t('appearance.terminalFontSize.label')}`,
      }),
    );
    await settle();
    expect(lastSettings(view.ipc).terminalFontSize).toBe(14);

    fireEvent.click(
      segment(
        fieldset(view, t('appearance.interfaceFontWeight.label')),
        t('appearance.interfaceFontWeight.strong'),
      ),
    );
    await settle();
    expect(lastSettings(view.ipc).interfaceFontWeight).toBe('strong');

    fireEvent.click(
      segment(fieldset(view, t('appearance.chatWidth.label')), t('appearance.chatWidth.wider')),
    );
    await settle();
    expect(lastSettings(view.ipc).chatWidth).toBe('wider');

    const sticky = view.getByRole('switch', { name: t('appearance.stickyUserHeader.label') });
    expect(sticky.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sticky);
    await settle();
    expect(lastSettings(view.ipc).stickyUserHeader).toBe(true);
  });
});
