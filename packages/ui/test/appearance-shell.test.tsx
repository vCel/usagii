import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import {
  type AppearanceSettings,
  type AppearanceState,
  appearanceSettingsSchema,
  appearanceStateSchema,
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  BUILTIN_THEMES,
  COLOR_TOKEN_VARS,
  type ColorTokenVar,
  DEFAULT_APPEARANCE_SETTINGS,
  decodeMessage,
  encodeMessage,
  evaluateThemeContrast,
  LOCKED_SAFETY_TOKENS,
  PROTOCOL_VERSION,
  type ThemeColorMap,
  type ThemeSlotKind,
  type ThemeSnapshot,
  themeSnapshotSchema,
} from '@usagii/shared';
import { flush as solidFlush } from 'solid-js';
import { translate } from '../src/i18n/catalog';
import type { AppearanceSessionIpc } from '../src/lib/appearance-session';
import type { PreviewIpcPort } from '../src/lib/preview-ipc';
import {
  type MediaQueryListLike,
  type MediaQueryPort,
  QUERY_CONTRAST_MORE,
  QUERY_DARK,
  QUERY_FORCED_COLORS,
  QUERY_REDUCED_MOTION,
  QUERY_REDUCED_TRANSPARENCY,
} from '../src/theme/media-queries';
import { createRecordingPreviewTabIpc } from './fixtures/preview-ipc-tabs';

// happy-dom only: real Windows settings and the NSIS installer are covered by S4.19 and the P4 manual matrix.

const APP_SHELL_MODULE_PATH = '../src/AppShell';
const ENTRY_URL = new URL('../src/index.tsx', import.meta.url);

type MediaQueryString =
  | typeof QUERY_DARK
  | typeof QUERY_REDUCED_MOTION
  | typeof QUERY_CONTRAST_MORE
  | typeof QUERY_REDUCED_TRANSPARENCY
  | typeof QUERY_FORCED_COLORS;

const ALL_MEDIA_QUERIES: readonly MediaQueryString[] = [
  QUERY_DARK,
  QUERY_REDUCED_MOTION,
  QUERY_CONTRAST_MORE,
  QUERY_REDUCED_TRANSPARENCY,
  QUERY_FORCED_COLORS,
];

interface ShellIpc extends AppearanceSessionIpc {
  quit(drainTimeoutMs?: number): Promise<void>;
  detach(): Promise<void>;
}

interface ShellProps {
  showDiagnostics: boolean;
  ipc: ShellIpc;
  previewIpc?: PreviewIpcPort;
  pickFile: (title: string, filterLabel: string) => Promise<string | null>;
  mediaPort: MediaQueryPort;
  themeRoot: HTMLElement;
  locale: 'en' | 'zh-Hans' | 'zh-Hant' | 'ja';
}

interface AppShellModule {
  AppShell: (props: ShellProps) => JSX.Element;
}

async function loadShell(): Promise<AppShellModule> {
  return (await import(APP_SHELL_MODULE_PATH)) as AppShellModule;
}

type MediaListener = Parameters<MediaQueryListLike['addEventListener']>[1];

interface FakeMediaPort extends MediaQueryPort {
  setMatch(query: MediaQueryString, matches: boolean): void;
  listenerCount(query: MediaQueryString): number;
  totalListeners(): number;
}

function createFakeMediaPort(): FakeMediaPort {
  const states = new Map<string, boolean>();
  const listeners = new Map<string, Set<MediaListener>>();
  for (const query of ALL_MEDIA_QUERIES) {
    states.set(query, false);
    listeners.set(query, new Set());
  }
  const registry = (query: string): Set<MediaListener> => {
    const existing = listeners.get(query) ?? new Set<MediaListener>();
    listeners.set(query, existing);
    return existing;
  };

  return {
    matchMedia(query: string): MediaQueryListLike {
      const registered = registry(query);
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
    setMatch(query, matches): void {
      states.set(query, matches);
      for (const listener of [...registry(query)]) {
        listener({ matches, media: query });
      }
    },
    listenerCount: (query) => registry(query).size,
    totalListeners: () => ALL_MEDIA_QUERIES.reduce((sum, query) => sum + registry(query).size, 0),
  };
}

function makeSnapshot(
  hexChar: string,
  label: string,
  slotKind: ThemeSlotKind,
  overrides: Record<string, string> = {},
): ThemeSnapshot {
  const base =
    slotKind === 'light'
      ? 'usagii-warm-light'
      : slotKind === 'dark'
        ? 'usagii-dark'
        : 'high-contrast';
  const tokens = { ...BUILTIN_THEMES[base], ...overrides } as ThemeColorMap;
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

const LOW_AA_CANVAS = '#F0EEE8';
const LOW_AA_FG = '#E8E6E0';
const lowAaLight = makeSnapshot('a', 'Low AA Light', 'light', {
  '--ura-fg-primary': LOW_AA_FG,
  '--ura-fg-secondary': '#E0DED8',
  '--ura-bg-canvas': LOW_AA_CANVAS,
});
const altLight = makeSnapshot('e', 'Alt Light', 'light');
const passingDark = makeSnapshot('b', 'Passing Dark', 'dark');
const altDark = makeSnapshot('f', 'Alt Dark', 'dark');
const hcLight = makeSnapshot('c', 'HC Light', 'hc-light');
const hcDark = makeSnapshot('d', 'HC Dark', 'hc-dark');
const THEMES = [lowAaLight, altLight, passingDark, altDark, hcLight, hcDark];
const DARK_CANVAS = BUILTIN_THEMES['usagii-dark']['--ura-bg-canvas'];

function makeState(overrides: Partial<AppearanceSettings> = {}): AppearanceState {
  return appearanceStateSchema.parse({
    settings: {
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: lowAaLight.themeId,
      darkSlot: passingDark.themeId,
      ...overrides,
    },
    themes: [...THEMES],
  });
}

interface FakeServer {
  state: AppearanceState;
  ipc: ShellIpc;
  counts: { attach: number; updateSettings: number; quit: number; detach: number };
}

function createServer(initial: AppearanceState): FakeServer {
  const server: FakeServer = {
    state: initial,
    counts: { attach: 0, updateSettings: 0, quit: 0, detach: 0 },
    ipc: {
      async attach() {
        server.counts.attach += 1;
        return { pid: 1, engineVersion: '0.0.0', reattached: true, pipeName: 'pipe-stub' };
      },
      async getAppearance() {
        return server.state;
      },
      async updateSettings(settings) {
        server.counts.updateSettings += 1;
        server.state = appearanceStateSchema.parse({
          settings: appearanceSettingsSchema.parse(settings),
          themes: server.state.themes,
        });
        return server.state;
      },
      async scanThemes() {
        return [];
      },
      async importTheme() {
        throw new Error('import is not part of the shell scenarios');
      },
      async quit() {
        server.counts.quit += 1;
      },
      async detach() {
        server.counts.detach += 1;
      },
    },
  };
  return server;
}

const roots: HTMLElement[] = [];

beforeEach(() => {
  window.localStorage.removeItem('usagii.layout.v1');
});

afterEach(() => {
  cleanup();
  for (const root of roots.splice(0)) {
    root.remove();
  }
});

async function flush(): Promise<void> {
  for (let i = 0; i < 3; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
}

type View = ReturnType<typeof render>;

interface Mounted {
  view: View;
  server: FakeServer;
  port: FakeMediaPort;
  themeRoot: HTMLElement;
}

function createFakePreviewIpc(): PreviewIpcPort {
  const status = {
    targetId: 'preview-1',
    kind: 'isolated_webview2' as const,
    url: 'http://127.0.0.1:4173/',
    isolationVerdict: 'proven' as const,
    certificationKind: 'isolated_webview2_brokered' as const,
    isWebView2Certification: true,
    isRealDeviceCertification: false,
    attachedBy: 'preview-ui',
    navigationGeneration: 1,
  };
  return {
    getStatus: async () => status,
    openPreview: async () => status,
    navigate: async () => status,
    setVisibility: async () => {},
    focusPreview: async () => {},
  };
}

async function mountShell(
  options: {
    server?: FakeServer;
    showDiagnostics?: boolean;
    previewIpc?: PreviewIpcPort;
    locale?: ShellProps['locale'];
  } = {},
): Promise<Mounted> {
  const { AppShell } = await loadShell();
  const server = options.server ?? createServer(makeState());
  const port = createFakeMediaPort();
  const themeRoot = document.createElement('div');
  document.body.appendChild(themeRoot);
  roots.push(themeRoot);
  const view = render(() => (
    <AppShell
      showDiagnostics={options.showDiagnostics ?? false}
      ipc={server.ipc}
      previewIpc={options.previewIpc}
      pickFile={async () => null}
      mediaPort={port}
      themeRoot={themeRoot}
      locale={options.locale ?? 'en'}
    />
  ));
  await flush();
  return { view, server, port, themeRoot };
}

async function mountAppearance(
  options: { server?: FakeServer; showDiagnostics?: boolean } = {},
): Promise<Mounted> {
  const mounted = await mountShell(options);
  fireEvent.click(mounted.view.getByRole('button', { name: 'Settings' }));
  await flush();
  return mounted;
}

function setVars(root: HTMLElement): ColorTokenVar[] {
  return COLOR_TOKEN_VARS.filter((tokenVar) => root.style.getPropertyValue(tokenVar) !== '');
}

function canvasOf(root: HTMLElement): string {
  return root.style.getPropertyValue('--ura-bg-canvas').toLowerCase();
}

/** Opens Appearance's Color Themes sub-page (mode switcher, slot pickers) if the main page is showing. */
function openThemes(view: View): void {
  const browse = view.queryByRole('button', { name: translate('en', 'appearance.browseThemes') });
  if (browse !== null) {
    fireEvent.click(browse);
  }
}

/** Returns from a Settings sub-page through the header's section breadcrumb, if one is open. */
function openMain(): void {
  const crumb = document.querySelector<HTMLButtonElement>('.ura-index-crumb');
  if (crumb !== null) {
    fireEvent.click(crumb);
  }
}

function segment(view: View, group: string, option: string): HTMLElement {
  if (group === 'Color mode') {
    openThemes(view);
  } else {
    openMain();
  }
  return within(view.getByLabelText(group)).getByRole('button', { name: option });
}

function isPressed(element: HTMLElement): boolean {
  return element.getAttribute('aria-pressed') === 'true';
}

/** A slot's theme grid on the Color Themes sub-page, switching the Light / Dark list tab to it. */
function slotGrid(view: View, label: string): HTMLElement {
  openThemes(view);
  const shown = view.queryByRole('radiogroup', { name: label });
  if (shown !== null) {
    return shown;
  }
  const tabs = view.getByLabelText(translate('en', 'appearance.themes.listTabs'));
  fireEvent.click(
    within(tabs).getByRole('button', { name: label === 'Light theme' ? 'Light' : 'Dark' }),
  );
  return view.getByRole('radiogroup', { name: label });
}

/** The checked theme card in a slot picker on the Color Themes sub-page. */
function checkedSlot(view: View, label: string): HTMLElement {
  const card = slotGrid(view, label).querySelector<HTMLElement>(
    '[role="radio"][aria-checked="true"]',
  );
  if (card === null) {
    throw new Error(`no checked card in ${label}`);
  }
  return card;
}

async function chooseSlot(view: View, label: string, optionLabel: string): Promise<void> {
  const group = slotGrid(view, label);
  fireEvent.click(within(group).getByRole('radio', { name: new RegExp(optionLabel) }));
}

const FORCED_COLORS_LABEL = translate('en', 'appearance.forcedColorsActive');

describe('AppShell fixtures', () => {
  test('low-AA fixture really has several failing pairs and a distinct canvas', () => {
    expect(lowAaLight.failingAaPairs.length).toBeGreaterThan(1);
    expect(passingDark.failingAaPairs).toHaveLength(0);
    expect(DARK_CANVAS.toLowerCase()).not.toBe(LOW_AA_CANVAS.toLowerCase());
  });
});

describe('AppShell views', () => {
  test('saves a valid browser homepage and opens it from the globe with a live tab title', async () => {
    const settingsKey = 'usagii.browser.settings.v1';
    window.localStorage.removeItem(settingsKey);
    try {
      const preview = createRecordingPreviewTabIpc(({ cmd, args }) => {
        if (cmd === 'tab_list') return { tabs: [], activeTabId: null };
        if (cmd === 'tab_open') {
          return {
            tabId: 'preview-1',
            label: 'preview-1',
            url: args?.url,
            title: '',
            faviconUrl: null,
            generation: 0,
            loading: false,
            canGoBack: false,
            canGoForward: false,
          };
        }
        return undefined;
      });
      const { view } = await mountShell({
        previewIpc: { ...preview.port, getStatus: createFakePreviewIpc().getStatus },
      });
      const settingsButton = view.getByRole('button', { name: 'Settings' });
      fireEvent.click(settingsButton);
      fireEvent.click(view.getByRole('tab', { name: 'Browser' }));
      const homepage = view.getByLabelText<HTMLInputElement>('Browser homepage');
      expect(homepage.value).toBe('https://duckduckgo.com/');
      const form = homepage.closest('form') as HTMLFormElement;

      fireEvent.input(homepage, { target: { value: 'file:///tmp/page.html' } });
      fireEvent.submit(form);
      expect(homepage.getAttribute('aria-invalid')).toBe('true');
      expect(window.localStorage.getItem(settingsKey)).toBeNull();

      fireEvent.input(homepage, { target: { value: 'https://example.test/start' } });
      fireEvent.submit(form);
      expect(homepage.getAttribute('aria-invalid')).toBeNull();
      expect(JSON.parse(window.localStorage.getItem(settingsKey) ?? '{}')).toEqual({
        homepage: 'https://example.test/start',
        playwrightEnabled: false,
      });
      fireEvent.click(settingsButton);

      fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
      fireEvent.click(view.getByRole('button', { name: /^Browser tab\b/ }));
      const host = view.container.querySelector('[data-right-split-host="true"]') as HTMLElement;
      expect(await within(host).findByRole('tab', { name: 'example.test' })).toBeTruthy();
      expect(preview.calls.filter(({ cmd }) => cmd === 'tab_open')).toEqual([
        { cmd: 'tab_open', args: { url: 'https://example.test/start' } },
      ]);
      preview.emit({
        kind: 'title_changed',
        tabId: 'preview-1',
        navigationGeneration: 0,
        title: 'My homepage',
      });
      expect(within(host).getByRole('tab', { name: 'My homepage' })).toBeTruthy();
    } finally {
      window.localStorage.removeItem(settingsKey);
    }
  }, 15_000);
  // Slow under full-suite load (mounts the whole shell); explicit headroom over the 5s default.

  test('frameless title bar keeps its drag region and window controls', async () => {
    const { view } = await mountShell();
    const chatPane = view.container.querySelector('[data-chat-pane="true"]');
    const topBar = view.container.querySelector('header[data-shell-topbar="true"]');
    const chatTitleBar = view.container.querySelector('[data-chat-title-bar="true"]');
    expect(topBar?.hasAttribute('data-tauri-drag-region')).toBe(true);
    expect(chatTitleBar?.textContent).toContain('Chat');
    // Plain selectors: role queries over the whole shell are slow under full-suite load.
    for (const name of ['Minimize', 'Maximize', 'Close window']) {
      expect(topBar?.querySelector(`button[aria-label="${name}"]`)).not.toBeNull();
    }

    const panesBtn = view.container.querySelector('button[aria-label="Toggle side panes"]');
    expect(panesBtn).not.toBeNull();
    if (panesBtn) fireEvent.click(panesBtn);
    await flush();
    const splitHeader = view.container.querySelector('header[data-split-header="true"]');
    expect(splitHeader).not.toBeNull();
    expect(splitHeader?.hasAttribute('data-tauri-drag-region')).toBe(false);
    for (const name of ['Minimize', 'Maximize', 'Close window']) {
      expect(topBar?.querySelector(`button[aria-label="${name}"]`)).not.toBeNull();
      expect(splitHeader?.querySelector(`button[aria-label="${name}"]`)).toBeNull();
    }
    expect(chatTitleBar?.textContent).toContain('Chat');

    const expandBtn = splitHeader?.querySelector('button[aria-label="Expand panel"]');
    expect(expandBtn).not.toBeNull();
    if (expandBtn) fireEvent.click(expandBtn);
    await flush();
    // Expanded focuses the split: Main Chat stays visible but compact, the left drawer slot is hidden.
    const drawerSlot = view.container.querySelector('[data-shell-drawer-slot]');
    expect(chatPane?.classList.contains('hidden')).toBe(false);
    expect(chatPane?.getAttribute('data-main-compact')).toBe('true');
    expect(drawerSlot?.classList.contains('hidden')).toBe(true);
    expect(view.container.querySelector('hr[aria-label="Resize split pane"]')).toBeNull();
    const restoreBtn = splitHeader?.querySelector('button[aria-label="Restore panel"]');
    expect(restoreBtn?.getAttribute('aria-pressed')).toBe('true');
    if (restoreBtn) fireEvent.click(restoreBtn);
    await flush();
    expect(chatPane?.hasAttribute('data-main-compact')).toBe(false);
    expect(drawerSlot?.classList.contains('hidden')).toBe(false);

    fireEvent.keyDown(document, { key: 'F', ctrlKey: true, shiftKey: true });
    await flush();
    expect(chatPane?.getAttribute('data-main-compact')).toBe('true');
    expect(chatPane?.classList.contains('hidden')).toBe(false);
    fireEvent.keyDown(document, { key: 'F', ctrlKey: true, shiftKey: true });
    await flush();
    expect(chatPane?.hasAttribute('data-main-compact')).toBe(false);
  });

  test('packaged default opens on Chat with Git, Preview and Settings while Diagnostics stays dev-only', async () => {
    const { view, server } = await mountShell({ showDiagnostics: false });
    expect(view.queryByText('Usagii')).toBeNull();
    expect(isPressed(view.getByRole('button', { name: 'Chat' }))).toBe(true);
    expect(view.getByLabelText('Message composer')).toBeTruthy();
    expect(isPressed(view.getByRole('button', { name: 'Toggle sidebar' }))).toBe(true);
    expect(view.getByPlaceholderText('Search sessions and turns')).toBeTruthy();
    expect(isPressed(view.getByRole('button', { name: 'Toggle side panes' }))).toBe(false);
    fireEvent.click(view.getByRole('button', { name: 'Toggle sidebar' }));
    expect(view.queryByPlaceholderText('Search sessions and turns')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Toggle sidebar' }));
    expect(view.getByPlaceholderText('Search sessions and turns')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
    expect(isPressed(view.getByRole('button', { name: 'Toggle side panes' }))).toBe(true);
    expect(view.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
    expect(isPressed(view.getByRole('button', { name: 'Toggle side panes' }))).toBe(false);
    expect(view.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();
    expect(isPressed(view.getByRole('button', { name: 'Git' }))).toBe(false);
    expect(view.queryByRole('button', { name: 'Parallel' })).toBeNull();
    expect(view.queryByRole('button', { name: 'Preview' })).toBeNull();
    expect(isPressed(view.getByRole('button', { name: 'Toggle terminal' }))).toBe(false);
    expect(isPressed(view.getByRole('button', { name: 'Settings' }))).toBe(false);
    expect(view.queryByRole('button', { name: 'Diagnostics' })).toBeNull();
    expect(server.counts.attach).toBe(1);

    expect(isPressed(view.getByRole('button', { name: 'Chat' }))).toBe(true);
    fireEvent.click(view.getByRole('button', { name: 'Add project' }));
    expect(view.getByRole('button', { name: 'New worktree session' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Add project' }));
    expect(view.getByLabelText('Message composer')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: /^Browser tab\b/ }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Toggle side panes' }))).toBe(true);
    expect(view.getByLabelText('Isolated Browser Preview')).toBeTruthy();
    expect(view.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    expect(view.getByLabelText('Message composer')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Toggle side panes' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Toggle side panes' }))).toBe(false);
    expect(view.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Git' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: 'Open in split view' }));
    await flush();
    const splitPane = view.getByRole('complementary', { name: 'Split workspace' });
    expect(splitPane).toBeTruthy();
    expect(view.getByRole('heading', { name: 'Workspace & Git' })).toBeTruthy();
    expect(view.queryByRole('complementary', { name: 'Inspector' })).toBeNull();
    fireEvent.click(splitPane.querySelector('button[aria-label="Close"]') as HTMLElement);
    await flush();
    expect(view.getByRole('complementary', { name: 'Inspector' })).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Extensions' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Extensions' }))).toBe(true);
    expect(view.getByLabelText('Scoped Computer Use, Vault, MCP & Plugins')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Automation' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Automation' }))).toBe(true);
    expect(view.getByLabelText('Paired Clients, Remote Workers, Workflows & Bridges')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Settings' }))).toBe(true);
    expect(
      view.getByRole('button', { name: translate('en', 'appearance.browseThemes') }),
    ).toBeTruthy();
    fireEvent.click(view.getByRole('tab', { name: 'Providers' }));
    await flush();
    expect(view.getByLabelText('Model providers')).toBeTruthy();
    expect(view.queryByRole('list', { name: 'Official CLI harnesses' })).toBeNull();
    fireEvent.click(view.getByRole('tab', { name: 'Harnesses' }));
    await flush();
    expect(view.getByRole('button', { name: 'Scan PATH / WSL2' })).toBeTruthy();
    expect(view.queryByRole('list', { name: 'Providers' })).toBeNull();

    expect(view.queryByRole('tab', { name: 'Diagnostics' })).toBeNull();
  });

  test('nav switches keep single session active across Chat, Preview, Settings and Diagnostics', async () => {
    const { view } = await mountShell({
      showDiagnostics: true,
      previewIpc: createFakePreviewIpc(),
    });
    expect(isPressed(view.getByRole('button', { name: 'Chat' }))).toBe(true);
    const panesBtn = view.container.querySelector('button[aria-label="Toggle side panes"]');
    expect(panesBtn).not.toBeNull();
    if (panesBtn) fireEvent.click(panesBtn);
    await flush();
    fireEvent.click(view.getByRole('button', { name: /^Browser tab\b/ }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Toggle side panes' }))).toBe(true);
    expect(view.getByLabelText('Isolated Browser Preview')).toBeTruthy();
    expect(view.queryByRole('complementary', { name: 'Inspector' })).toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'Extensions' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Extensions' }))).toBe(true);
    expect(view.getByLabelText('Scoped Computer Use, Vault, MCP & Plugins')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Automation' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Automation' }))).toBe(true);
    expect(view.getByLabelText('Paired Clients, Remote Workers, Workflows & Bridges')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    expect(isPressed(view.getByRole('button', { name: 'Settings' }))).toBe(true);
    expect(
      view.getByRole('button', { name: translate('en', 'appearance.browseThemes') }),
    ).toBeTruthy();
    fireEvent.click(view.getByRole('tab', { name: 'Providers' }));
    await flush();
    expect(view.getByLabelText('Model providers')).toBeTruthy();
    expect(view.queryByText(/Usagii M1 Diagnostics/)).toBeNull();
  });
});

describe('AppShell live theme', () => {
  test('hydrated low-AA selected import writes only non-safety vars', async () => {
    const { themeRoot } = await mountAppearance();
    const written = setVars(themeRoot);
    expect(written.length).toBeGreaterThan(0);
    expect(written.filter((tokenVar) => LOCKED_SAFETY_TOKENS.has(tokenVar))).toEqual([]);
    for (const locked of LOCKED_SAFETY_TOKENS) {
      expect(themeRoot.style.getPropertyValue(locked)).toBe('');
    }
    expect(themeRoot.style.getPropertyValue('--ura-fg-primary').toLowerCase()).toBe(
      LOW_AA_FG.toLowerCase(),
    );
    expect(canvasOf(themeRoot)).toBe(LOW_AA_CANVAS.toLowerCase());
  });

  test('System OS flips swap slots synchronously', async () => {
    const { port, themeRoot, server } = await mountAppearance();
    expect(themeRoot.getAttribute('data-mode')).toBe('light');

    port.setMatch(QUERY_DARK, true);
    expect(themeRoot.getAttribute('data-mode')).toBe('dark');
    expect(canvasOf(themeRoot)).toBe(DARK_CANVAS.toLowerCase());

    port.setMatch(QUERY_DARK, false);
    expect(themeRoot.getAttribute('data-mode')).toBe('light');
    expect(canvasOf(themeRoot)).toBe(LOW_AA_CANVAS.toLowerCase());
    expect(server.counts.updateSettings).toBe(0);
  });

  test('forced-colors clears every imported var, and its removal restores them', async () => {
    const { port, themeRoot } = await mountAppearance();
    const before = setVars(themeRoot);
    expect(before.length).toBeGreaterThan(0);

    port.setMatch(QUERY_FORCED_COLORS, true);
    solidFlush();
    expect(themeRoot.getAttribute('data-forced-colors')).toBe('true');
    expect(setVars(themeRoot)).toEqual([]);
    expect(document.body.textContent).toContain(FORCED_COLORS_LABEL);

    port.setMatch(QUERY_FORCED_COLORS, false);
    solidFlush();
    expect(themeRoot.getAttribute('data-forced-colors')).toBe('false');
    expect(setVars(themeRoot)).toEqual(before);
  });

  test('focused node and neighboring draft survive live changes', async () => {
    const { view, port, themeRoot, server } = await mountAppearance();
    // A control on Appearance's main page (Color mode now lives on the Color Themes sub-page).
    const group = view.getByLabelText('Reduce motion');
    const anchor = within(group).getByRole('button', { name: 'System' });
    const draft = document.createElement('input');
    draft.setAttribute('aria-label', 'Neighbor draft');
    group.parentElement?.appendChild(draft);
    fireEvent.input(draft, { target: { value: 'draft in progress' } });

    anchor.focus();
    expect(document.activeElement).toBe(anchor);

    const steadyReport: ReadonlyArray<readonly [MediaQueryString, boolean]> = [
      [QUERY_REDUCED_MOTION, true],
      [QUERY_REDUCED_TRANSPARENCY, true],
    ];
    for (const [query, matches] of steadyReport) {
      port.setMatch(query, matches);
      expect(view.getByLabelText('Reduce motion')).toBe(group);
    }

    const themeSwaps: ReadonlyArray<readonly [MediaQueryString, boolean]> = [
      [QUERY_DARK, true],
      [QUERY_FORCED_COLORS, true],
      [QUERY_FORCED_COLORS, false],
      [QUERY_DARK, false],
    ];
    for (const [query, matches] of [...steadyReport, ...themeSwaps]) {
      port.setMatch(query, matches);
      expect(anchor.isConnected).toBe(true);
      expect(document.activeElement).toBe(anchor);
      expect(draft.isConnected).toBe(true);
      expect(draft.value).toBe('draft in progress');
    }
    expect(themeRoot.getAttribute('data-reduced-motion')).toBe('true');
    expect(server.counts.updateSettings).toBe(0);
  });

  test('exactly five media listeners are attached once and removed on unmount, with no quit', async () => {
    const { view, port, server } = await mountAppearance();
    expect(port.totalListeners()).toBe(5);
    for (const query of ALL_MEDIA_QUERIES) {
      expect(port.listenerCount(query)).toBe(1);
    }

    fireEvent.click(segment(view, 'Color mode', 'Dark'));
    await waitFor(() => expect(server.state.settings.mode).toBe('dark'));
    await flush();
    expect(port.totalListeners()).toBe(5);

    view.unmount();
    expect(port.totalListeners()).toBe(0);
    for (const query of ALL_MEDIA_QUERIES) {
      expect(port.listenerCount(query)).toBe(0);
    }
    expect(server.counts.quit).toBe(0);
    expect(server.counts.detach).toBe(0);
  });
});

describe('AppShell persistence', () => {
  test('preserves a stored Sunday week start when saving Reduce motion and remounting', async () => {
    const server = createServer(makeState({ weekStartsOn: 'sunday' }));
    const first = await mountAppearance({ server });
    expect(isPressed(segment(first.view, 'Reduce motion', 'System'))).toBe(true);
    expect(server.counts.updateSettings).toBe(0);

    fireEvent.click(segment(first.view, 'Reduce motion', 'Always on'));
    await waitFor(() => expect(server.state.settings.reduceMotion).toBe('on'));
    await flush();
    expect(server.state.settings.weekStartsOn).toBe('sunday');
    expect(server.counts.updateSettings).toBe(1);
    first.view.unmount();

    const second = await mountAppearance({ server });
    expect(isPressed(segment(second.view, 'Reduce motion', 'Always on'))).toBe(true);
    expect(server.state.settings.weekStartsOn).toBe('sunday');
    expect(server.counts.updateSettings).toBe(1);
  });

  test('editing all six fields persists across remounts', async () => {
    const server = createServer(
      makeState({ lightSlot: 'usagii-warm-light', darkSlot: 'usagii-dark' }),
    );
    const first = await mountAppearance({ server });

    fireEvent.click(segment(first.view, 'Color mode', 'Dark'));
    await waitFor(() => expect(server.state.settings.mode).toBe('dark'));
    await flush();
    await chooseSlot(first.view, 'Light theme', 'Alt Light');
    await waitFor(() => expect(server.state.settings.lightSlot).toBe(altLight.themeId));
    await flush();
    await chooseSlot(first.view, 'Dark theme', 'Alt Dark');
    await waitFor(() => expect(server.state.settings.darkSlot).toBe(altDark.themeId));
    await flush();
    fireEvent.click(segment(first.view, 'Reduce motion', 'Always on'));
    await waitFor(() => expect(server.state.settings.reduceMotion).toBe('on'));
    await flush();
    fireEvent.click(first.view.getByLabelText('Reduce transparency'));
    await waitFor(() => expect(server.state.settings.reduceTransparency).toBe(true));
    await flush();
    first.view.unmount();

    const second = await mountAppearance({ server });
    expect(isPressed(segment(second.view, 'Color mode', 'Dark'))).toBe(true);
    expect(isPressed(segment(second.view, 'Reduce motion', 'Always on'))).toBe(true);
    expect(second.view.getByLabelText('Reduce transparency').getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(checkedSlot(second.view, 'Light theme').textContent).toContain('Alt Light');
    expect(checkedSlot(second.view, 'Dark theme').textContent).toContain('Alt Dark');

    fireEvent.click(segment(second.view, 'High contrast', 'Always on'));
    await waitFor(() => expect(server.state.settings.highContrast).toBe('on'));
    await flush();
    second.view.unmount();

    const third = await mountAppearance({ server });
    expect(isPressed(segment(third.view, 'High contrast', 'Always on'))).toBe(true);
    expect(server.state.settings).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      lightSlot: altLight.themeId,
      darkSlot: altDark.themeId,
      reduceMotion: 'on',
      highContrast: 'on',
      reduceTransparency: true,
    });
    expect(server.counts.updateSettings).toBe(6);
    expect(server.counts.quit).toBe(0);
  });
});

describe('AppShell Diagnostics route', () => {
  test('mounts the unchanged Diagnostics on the official Tauri test transport', async () => {
    const internals = window as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } };
    expect(internals.__TAURI_INTERNALS__?.invoke).toBeUndefined();

    const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
    mockIPC((cmd, args) => {
      calls.push({ cmd, args: (args ?? {}) as Record<string, unknown> });
      switch (cmd) {
        case 'engine_attach':
          return { pid: 4242, engineVersion: '9.9.9', reattached: true, pipeName: 'pipe-stub' };
        case 'engine_send':
          return encodeMessage({
            v: PROTOCOL_VERSION,
            id: 'ui-status',
            type: 'engine.status',
            payload: { state: 'running', activeStreams: 0 },
          });
        case 'engine_stream':
          return [
            encodeMessage({
              v: PROTOCOL_VERSION,
              id: 't1',
              type: 'stream.token',
              payload: { streamId: 's1', seq: 0, text: 'alpha ' },
            }),
            encodeMessage({
              v: PROTOCOL_VERSION,
              id: 't2',
              type: 'stream.settled',
              payload: { streamId: 's1', reason: 'completed', usage: { outputTokens: 1 } },
            }),
          ];
        case 'engine_quit':
          return undefined;
        default:
          throw new Error(`unexpected command ${cmd}`);
      }
    });

    try {
      const { view, server } = await mountShell({ showDiagnostics: true });
      fireEvent.click(view.getByRole('button', { name: 'Diagnostics' }));
      await view.findByText(/Usagii M1 Diagnostics/);
      await view.findByText('Status: reattached (pid=4242, v=9.9.9)');
      await view.findByText('Engine link: Idle');

      fireEvent.click(view.getByRole('button', { name: 'Refresh Status' }));
      await view.findByText('Status: state=running, activeStreams=0');

      fireEvent.input(view.getByLabelText('Seed'), { target: { value: '7' } });
      fireEvent.click(view.getByRole('button', { name: 'Run Fake Stream' }));
      await view.findByText(/alpha/);
      const streamCall = calls.find((call) => call.cmd === 'engine_stream');
      const start = decodeMessage(String(streamCall?.args.rawJson));
      expect(start.type).toBe('stream.start');
      expect(start.type === 'stream.start' ? start.payload.seed : null).toBe(7);

      const quitCalls = () => calls.filter((call) => call.cmd === 'engine_quit');
      expect(quitCalls()).toHaveLength(0);
      fireEvent.click(view.getByRole('button', { name: 'Quit Engine' }));
      await view.findByText('Status: engine stopped');
      expect(quitCalls()).toHaveLength(1);
      expect(quitCalls()[0]?.args.drainTimeoutMs).toBe(2000);

      fireEvent.click(view.getByRole('tab', { name: 'Appearance' }));
      expect(
        view.getByRole('button', { name: translate('en', 'appearance.browseThemes') }),
      ).toBeTruthy();
      view.unmount();
      expect(quitCalls()).toHaveLength(1);
      expect(server.counts.quit).toBe(0);
    } finally {
      clearMocks();
    }
    expect(internals.__TAURI_INTERNALS__?.invoke).toBeUndefined();
  });
});

/** Real-shaped roster whose display names appear in no Settings label, so a hit can only come from the name. */
function realShapedRoster() {
  return {
    providers: BUILTIN_PROVIDERS.map((provider, index) =>
      index === 0 ? { ...provider, displayName: 'Nimbus Relay' } : provider,
    ),
    models: [...BUILTIN_PROVIDER_MODELS],
    harnesses: BUILTIN_HARNESS_MANIFESTS.map((manifest, index) => ({
      manifest: index === 0 ? { ...manifest, displayName: 'Quill Runner' } : manifest,
      adapterMode: 'structured_cli' as const,
      osSupport: ['win32' as const],
      binaryPath: null,
      subscriptionLabel: 'Vendor-managed subscription',
    })),
  };
}

function settingsHub(): HTMLElement {
  const host = document.querySelector<HTMLElement>('[data-index-tabs-host="true"]');
  if (!host) throw new Error('settings hub is not mounted');
  return host;
}

function settingsDialog(): HTMLElement {
  const dialog = document.querySelector<HTMLElement>('[data-modal-shell="true"]');
  if (!dialog) throw new Error('settings dialog is not mounted');
  return dialog;
}

function textOf(host: HTMLElement, selector: string): string {
  return host.querySelector(selector)?.textContent ?? '';
}

describe('AppShell settings hub integration', () => {
  test('Appearance retains Time format without exposing a Week starts on row or control', async () => {
    await mountAppearance();
    const host = settingsHub();
    const appearance = within(host);
    expect(appearance.getByLabelText('Time format')).toBeTruthy();
    expect({
      weekStartRow: host.querySelector('[data-setting-id="appearance.weekStartsOn"]') !== null,
      weekStartControl: appearance.queryByLabelText('Week starts on') !== null,
    }).toEqual({ weekStartRow: false, weekStartControl: false });
  });

  test('Settings search has no Week starts on hit but still finds Time format', async () => {
    await mountAppearance();
    const dialog = within(settingsDialog());
    const search = dialog.getByRole('searchbox', { name: 'Search settings' });
    fireEvent.input(search, { target: { value: 'Week starts on' } });
    const weekStartResult = {
      empty: dialog.queryByText('No matching settings')?.textContent ?? null,
      hit: dialog.queryByRole('button', { name: /Week starts on/ })?.textContent ?? null,
    };

    fireEvent.input(search, { target: { value: 'Time format' } });
    const matches = dialog.getByRole('list', { name: 'Matching settings' });
    expect(within(matches).getByRole('button', { name: /Time format/ })).toBeTruthy();
    expect(weekStartResult).toEqual({ empty: 'No matching settings', hit: null });
  });

  test('settings search omits Diagnostics in production builds', async () => {
    const { view } = await mountShell({ showDiagnostics: false });
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    const search = view.getByRole('searchbox', { name: translate('en', 'settings.search.label') });
    fireEvent.input(search, { target: { value: 'Diagnostics' } });
    await flush();
    const host = within(settingsHub());
    expect(host.queryByRole('button', { name: /Diagnostics/ })).toBeNull();
    expect(host.getByRole('status').textContent).toBe(translate('en', 'settings.search.empty'));
  });

  test('settings search excludes the deferred editor font size', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    const search = view.getByRole('searchbox', { name: translate('en', 'settings.search.label') });
    fireEvent.input(search, {
      target: { value: translate('en', 'appearance.editorFontSize.label') },
    });
    expect(within(settingsHub()).queryByRole('status')?.textContent).toBe(
      translate('en', 'settings.search.empty'),
    );
  });
  test('Escape on a sub-page steps back to the section without closing Settings', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: translate('en', 'appearance.browseThemes') }));
    await flush();
    const host = settingsHub();
    expect(host.querySelector('.ura-index-sheet')?.getAttribute('data-subpage')).toBe('true');
    expect(textOf(host, '.ura-index-crumb')).toBe('Appearance');
    expect(textOf(host, '.ura-index-crumb-current')).toBe(
      translate('en', 'appearance.themes.title'),
    );

    fireEvent.keyDown(view.getByLabelText('Color mode'), { key: 'Escape' });
    await flush();
    expect(view.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect(host.querySelector('.ura-index-sheet')?.getAttribute('data-subpage')).toBeNull();
    expect(textOf(host, '.ura-index-sheet-title')).toBe('Appearance');
    expect(
      view.getByRole('button', { name: translate('en', 'appearance.browseThemes') }),
    ).toBeTruthy();
  }, 20_000);

  test('a search hit in the open section leaves its sub-page and reveals the row', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    fireEvent.click(view.getByRole('button', { name: translate('en', 'appearance.browseThemes') }));
    await flush();
    const search = view.getByRole('searchbox', { name: translate('en', 'settings.search.label') });
    fireEvent.input(search, { target: { value: 'Reduce motion' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await flush();
    await waitFor(() =>
      expect(
        document.activeElement?.closest('[data-setting-id]')?.getAttribute('data-setting-id'),
      ).toBe('appearance.reduceMotion'),
    );
    expect(
      settingsHub().querySelector('.ura-index-sheet')?.getAttribute('data-subpage'),
    ).toBeNull();
  }, 20_000);

  test('an unsaved homepage asks before Settings closes: Keep editing stays, Discard closes', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    fireEvent.click(view.getByRole('tab', { name: 'Browser' }));
    await flush();
    const draft = 'https://example.com/unsaved-draft';
    fireEvent.input(view.getByLabelText('Browser homepage'), { target: { value: draft } });

    fireEvent.click(within(settingsDialog()).getByRole('button', { name: 'Close' }));
    await flush();
    const confirm = view.getByRole('dialog', { name: 'Discard unsaved changes?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Keep editing' }));
    await flush();
    expect(view.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull();
    expect(view.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect((view.getByLabelText('Browser homepage') as HTMLInputElement).value).toBe(draft);

    // Switching section is guarded the same way.
    fireEvent.click(view.getByRole('tab', { name: 'Appearance' }));
    await flush();
    expect(view.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Discard' }));
    await flush();
    expect(view.queryByRole('dialog', { name: 'Discard unsaved changes?' })).toBeNull();
    expect(textOf(settingsHub(), '.ura-index-sheet-title')).toBe('Appearance');

    // Nothing dirty now: Close closes straight away.
    fireEvent.click(within(settingsDialog()).getByRole('button', { name: 'Close' }));
    await flush();
    expect(view.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  }, 20_000);
  test('normal Settings names the dialog once, with no sidebar title, localized nav toggle and active page subtitle', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();

    expect(view.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    const host = settingsHub();
    // Split layout: "Settings" heads the sidebar; the dialog title stays only for assistive tech.
    expect(textOf(host, '.ura-index-brand')).toBe('Settings');
    expect(
      settingsDialog().querySelector('[data-modal-header="true"]')?.classList.contains('sr-only'),
    ).toBe(true);
    expect(within(settingsDialog()).getAllByRole('button', { name: 'Close' })).toHaveLength(1);
    expect(textOf(host, '.ura-index-nav-toggle-name')).toBe('Settings sections');
    expect(textOf(host, '.ura-index-nav-toggle-value')).toBe('Appearance');
    expect(textOf(host, '.ura-index-sheet-title')).toBe('Appearance');
    expect(textOf(host, '.ura-index-sheet-description')).toBe(
      translate('en', 'settings.description.appearance'),
    );
  });

  test('direct Diagnostics opens the hub on the Diagnostics page with its subtitle', async () => {
    const { view } = await mountShell({ showDiagnostics: true });
    fireEvent.click(view.getByRole('button', { name: 'Diagnostics' }));
    await flush();

    const host = settingsHub();
    expect(textOf(host, '.ura-index-brand')).toBe('Settings');
    expect(textOf(host, '.ura-index-nav-toggle-value')).toBe('Diagnostics');
    expect(textOf(host, '.ura-index-sheet-title')).toBe('Diagnostics');
    expect(textOf(host, '.ura-index-sheet-description')).toBe(
      translate('en', 'settings.description.diagnostics'),
    );
    expect(within(host).getByText(/Usagii M1 Diagnostics/)).toBeTruthy();
    expect(isPressed(view.getByRole('button', { name: 'Diagnostics' }))).toBe(true);
  });

  test('composer Add Provider opens the hub on the Providers page', async () => {
    const { view } = await mountShell();
    const trigger = view.container.querySelector<HTMLButtonElement>(
      'button[data-half="model"][aria-haspopup="dialog"]',
    );
    expect(trigger).not.toBeNull();
    if (trigger) fireEvent.click(trigger);
    await flush();
    fireEvent.click(
      await view.findByRole('button', {
        name: `${translate('en', 'chat.composer.model.addProvider')} ${translate('en', 'chat.composer.model.providerHint')}`,
      }),
    );
    await flush();

    const host = settingsHub();
    expect(textOf(host, '.ura-index-sheet-title')).toBe('Providers');
    expect(textOf(host, '.ura-index-sheet-description')).toBe(
      translate('en', 'settings.description.providers'),
    );
    expect(isPressed(view.getByRole('button', { name: 'Settings' }))).toBe(true);
  });

  test('settings search reaches the harness picker and Re-probe on Harnesses, and Providers by name', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();

    const search = () =>
      within(settingsDialog()).getByRole('searchbox', { name: 'Search settings' });
    fireEvent.input(search(), { target: { value: 'picker' } });
    const hit = within(settingsDialog()).getByRole('list', { name: 'Matching settings' });
    fireEvent.click(hit.querySelector('button') as HTMLElement);
    await flush();
    expect(textOf(settingsHub(), '.ura-index-nav-toggle-value')).toBe('Harnesses');
    expect(within(settingsDialog()).getByRole('button', { name: 'Scan PATH / WSL2' })).toBeTruthy();

    fireEvent.input(search(), { target: { value: 'Re-probe' } });
    expect(
      within(within(settingsDialog()).getByRole('list', { name: 'Matching settings' })).getByRole(
        'button',
        { name: /Re-probe binaries/ },
      ),
    ).toBeTruthy();

    fireEvent.input(search(), { target: { value: 'providers' } });
    fireEvent.click(
      within(settingsDialog())
        .getByRole('list', { name: 'Matching settings' })
        .querySelector('button') as HTMLElement,
    );
    await flush();
    expect(textOf(settingsHub(), '.ura-index-nav-toggle-value')).toBe('Providers');
    expect(within(settingsDialog()).getByLabelText('Model providers')).toBeTruthy();
  });

  test('search finds real provider and harness names and focuses their anchors, read-only', async () => {
    const server = createServer(makeState());
    let probes = 0;
    Object.assign(server.ipc, {
      async getProviderRoster() {
        return realShapedRoster();
      },
      async probeHarnesses() {
        probes += 1;
        return { harnesses: [] };
      },
    });
    const { view } = await mountShell({ server });
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();

    const choose = async (query: string, hitLabel: string): Promise<void> => {
      const input = within(settingsDialog()).getByRole('searchbox', { name: 'Search settings' });
      fireEvent.input(input, { target: { value: query } });
      const results = within(settingsDialog()).getByRole('list', { name: 'Matching settings' });
      fireEvent.click(within(results).getByText(hitLabel).closest('button') as HTMLElement);
      await new Promise((resolve) => setTimeout(resolve, 40));
    };
    const anchor = (settingId: string): HTMLElement => {
      const node = settingsHub().querySelector<HTMLElement>(`[data-setting-id="${settingId}"]`);
      if (!node) throw new Error(`no anchor ${settingId}`);
      return node;
    };
    const section = (): string => textOf(settingsHub(), '.ura-index-nav-toggle-value');

    await choose('quill', 'Harness: Quill Runner');
    expect(section()).toBe('Harnesses');
    expect(anchor('harnesses.roster').contains(document.activeElement)).toBe(true);
    expect(anchor('harnesses.roster').getAttribute('data-setting-flash')).toBe('true');
    expect(anchor('harnesses.picker').hasAttribute('data-setting-flash')).toBe(false);

    await choose('nimbus', 'Provider: Nimbus Relay');
    expect(section()).toBe('Providers');
    expect(anchor('providers.roster').contains(document.activeElement)).toBe(true);

    await choose('re-probe', 'Re-probe binaries');
    expect(section()).toBe('Harnesses');
    expect(document.activeElement?.closest('[data-setting-id="harnesses.reprobe"]')).not.toBeNull();

    await choose('model picker', 'Model picker');
    expect(section()).toBe('Harnesses');
    expect(anchor('harnesses.picker').contains(document.activeElement)).toBe(true);

    expect(probes).toBe(0);
    expect(server.counts.updateSettings).toBe(0);
  });

  test('the close control dismisses the hub and releases the Settings toggle', async () => {
    const { view } = await mountShell();
    fireEvent.click(view.getByRole('button', { name: 'Settings' }));
    await flush();
    fireEvent.click(within(settingsDialog()).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(document.querySelector('[data-modal-shell="true"]')).toBeNull());
    expect(document.querySelector('[data-index-tabs-host="true"]')).toBeNull();
    expect(isPressed(view.getByRole('button', { name: 'Settings' }))).toBe(false);
  });

  for (const locale of ['zh-Hans', 'zh-Hant', 'ja'] as const) {
    test(`localized ${locale} nav toggle and dialog title render without replacement characters`, async () => {
      const { view } = await mountShell({ locale });
      fireEvent.click(view.getByRole('button', { name: translate(locale, 'shell.view.settings') }));
      await flush();

      const host = settingsHub();
      const navName = textOf(host, '.ura-index-nav-toggle-name');
      expect(navName).toBe(translate(locale, 'settings.navToggle'));
      expect(navName).not.toMatch(/[?�]/);
      expect(textOf(settingsDialog(), '[data-modal-header="true"]')).toContain(
        translate(locale, 'shell.view.settings'),
      );
      expect(textOf(host, '.ura-index-sheet-title')).toBe(
        translate(locale, 'shell.view.appearance'),
      );
    });
  }
});

describe('AppShell engine attach failure', () => {
  const ENGINE_ATTACH_TEXT = translate('en', 'shell.error.engineAttach');

  function countingPreviewIpc(): { port: PreviewIpcPort; statusCalls: () => number } {
    const base = createFakePreviewIpc();
    let calls = 0;
    return {
      port: {
        ...base,
        getStatus: async () => {
          calls += 1;
          return base.getStatus();
        },
      },
      statusCalls: () => calls,
    };
  }

  function toastStackText(): string {
    return document.querySelector('[data-toast-stack="true"]')?.textContent ?? '';
  }

  test('a successful engine attach shows no engine error toast', async () => {
    const preview = countingPreviewIpc();
    const { server } = await mountShell({ previewIpc: preview.port });
    expect(server.counts.attach).toBe(1);
    expect(preview.statusCalls()).toBeGreaterThan(0);
    expect(toastStackText()).not.toContain(ENGINE_ATTACH_TEXT);
  });

  test('a rejected engine attach shows the error toast and still loads browser status', async () => {
    const preview = countingPreviewIpc();
    const server = createServer(makeState());
    const failing: FakeServer = {
      ...server,
      ipc: {
        ...server.ipc,
        async attach() {
          server.counts.attach += 1;
          throw Object.assign(new Error('bun not found'), { code: 'engine_unavailable' });
        },
      },
    };
    await mountShell({ server: failing, previewIpc: preview.port });

    await waitFor(() => expect(toastStackText()).toContain(ENGINE_ATTACH_TEXT));
    expect(failing.counts.attach).toBe(1);
    expect(preview.statusCalls()).toBeGreaterThan(0);
    expect(toastStackText()).not.toContain('bun not found');
  });
});

describe('entrypoint', () => {
  test('mounts AppShell with production seams and retains CSS and HMR cleanup', () => {
    const source = readFileSync(ENTRY_URL, 'utf8');
    expect(source).toMatch(/import\s*\{[^}]*\bAppShell\b[^}]*\}\s*from\s*'\.\/AppShell'/);
    expect(source).toMatch(/<AppShell\b/);
    expect(source).toContain('showDiagnostics');
    expect(source).toContain('createEngineIpc(');
    expect(source).toContain('createTauriPreviewIpc(');
    expect(source).toContain('createFilePicker(');
    expect(source).toContain('resolveLocale(navigator.language)');
    expect(source).not.toContain('startThemeController(');
    expect(source).not.toContain('diagnostics disabled in default build');

    expect(source).toContain("import './styles/index.css'");
    expect(source).toContain('shouldShowDiagnostics(');
    expect(source).toContain('missing #root element');
    expect(source).toMatch(/import\.meta\.hot\.dispose\(/);
  });
});
