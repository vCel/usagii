import { describe, expect, test } from 'bun:test';
import {
  type AppearanceSettings,
  type AppearanceState,
  DEFAULT_APPEARANCE_SETTINGS,
  type ThemeSnapshot,
} from '@usagii/shared';

const SESSION_MODULE_PATH = '../src/lib/appearance-session';

type Operation = 'load' | 'save' | 'scan' | 'import';
type EditorApp = 'vscode' | 'vscode-insiders' | 'cursor' | 'vscode-oss';
type Method =
  | 'attach'
  | 'getAppearance'
  | 'updateSettings'
  | 'scanThemes'
  | 'importTheme'
  | 'detach'
  | 'quit';

interface ThemeScanEntry {
  id: string;
  label: string;
  sourceApp: EditorApp;
  uiTheme: 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';
  themePath: string;
}

type ImportRequest =
  | { sourceApp: 'file'; sourcePath: string }
  | { sourceApp: EditorApp; discoveryId: string };

interface AppearanceSession {
  state(): AppearanceState;
  discoveries(): readonly ThemeScanEntry[];
  busy(): Operation | null;
  ready(): boolean;
  errorCode(): string | null;
  errorOperation(): Operation | null;
  load(): Promise<void>;
  setSettings(patch: Partial<AppearanceSettings>): Promise<void>;
  rescan(): Promise<void>;
  importFile(path: string): Promise<void>;
  selectDiscovery(entry: ThemeScanEntry, target: 'light' | 'dark'): Promise<void>;
  dispose(): void;
}

interface SessionModule {
  createAppearanceSession(ipc: FakeIpc): AppearanceSession;
}

async function newSession(ipc: FakeIpc): Promise<AppearanceSession> {
  const mod = (await import(SESSION_MODULE_PATH)) as SessionModule;
  return mod.createAppearanceSession(ipc);
}

class FakeWireError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`appearance request failed: ${code}`);
    this.code = code;
  }
}

interface ProfilePort {
  state: AppearanceState;
}

function createPort(): ProfilePort {
  return { state: { settings: { ...DEFAULT_APPEARANCE_SETTINGS }, themes: [] } };
}

interface ThemeFixture {
  seed: string;
  label: string;
  slotKind: ThemeSnapshot['slotKind'];
  digestSeed: string;
}

interface Gate {
  release(): void;
}

interface Call {
  method: Method;
  args: unknown;
}

interface FakeIpc {
  attach(): Promise<unknown>;
  getAppearance(): Promise<AppearanceState>;
  updateSettings(settings: AppearanceSettings): Promise<AppearanceState>;
  scanThemes(): Promise<ThemeScanEntry[]>;
  importTheme(request: ImportRequest): Promise<ThemeSnapshot>;
  detach(): Promise<void>;
  quit(): Promise<void>;
  readonly calls: Call[];
  readonly files: Map<string, ThemeFixture>;
  readonly discoveryPaths: Map<string, string>;
  scanResult: ThemeScanEntry[];
  hold(method: Method): Gate;
  failNext(method: Method, error: Error): void;
  methods(): Method[];
}

const ATTACHED = { pid: 1, engineVersion: '0.0.0', reattached: false, pipeName: 'fake' };

function snapshotOf(path: string, fixture: ThemeFixture): ThemeSnapshot {
  return {
    themeId: `import-${fixture.seed.repeat(64)}` as ThemeSnapshot['themeId'],
    label: fixture.label,
    sourcePath: path,
    sourceApp: 'file',
    digest: fixture.digestSeed.repeat(64),
    slotKind: fixture.slotKind,
    tokens: {} as ThemeSnapshot['tokens'],
    tokenColors: [],
    failingAaPairs: [],
  };
}

/** Each fake owns its own in-memory profile port; sessions on one port share durable state. */
function createFakeIpc(port: ProfilePort): FakeIpc {
  const calls: Call[] = [];
  const holds = new Map<Method, Promise<void>>();
  const releases = new Map<Method, () => void>();
  const failures = new Map<Method, Error>();

  async function enter(method: Method, args: unknown): Promise<void> {
    calls.push({ method, args });
    const held = holds.get(method);
    if (held) {
      await held;
    }
    const failure = failures.get(method);
    if (failure) {
      failures.delete(method);
      throw failure;
    }
  }

  const ipc: FakeIpc = {
    calls,
    files: new Map(),
    discoveryPaths: new Map(),
    scanResult: [],

    async attach() {
      await enter('attach', undefined);
      return ATTACHED;
    },

    async getAppearance() {
      await enter('getAppearance', undefined);
      return structuredClone(port.state);
    },

    async updateSettings(settings) {
      await enter('updateSettings', structuredClone(settings));
      port.state = { ...port.state, settings: structuredClone(settings) };
      return structuredClone(port.state);
    },

    async scanThemes() {
      await enter('scanThemes', undefined);
      return structuredClone(ipc.scanResult);
    },

    async importTheme(request) {
      await enter('importTheme', structuredClone(request));
      const path =
        request.sourceApp === 'file'
          ? request.sourcePath
          : ipc.discoveryPaths.get(`${request.sourceApp}:${request.discoveryId}`);
      const fixture = path === undefined ? undefined : ipc.files.get(path);
      if (path === undefined || fixture === undefined) {
        throw new FakeWireError('theme_not_found');
      }
      const snapshot = snapshotOf(path, fixture);
      const others = port.state.themes.filter((theme) => theme.themeId !== snapshot.themeId);
      port.state = { ...port.state, themes: [...others, snapshot] };
      return structuredClone(snapshot);
    },

    async detach() {
      await enter('detach', undefined);
    },

    async quit() {
      await enter('quit', undefined);
    },

    hold(method) {
      let release: () => void = () => undefined;
      holds.set(
        method,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      releases.set(method, release);
      return {
        release() {
          holds.delete(method);
          release();
        },
      };
    },

    failNext(method, error) {
      failures.set(method, error);
    },

    methods() {
      return calls.map((call) => call.method);
    },
  };
  return ipc;
}

/** Microtask-only flush: lets pending awaits advance without timers. */
async function flush(): Promise<void> {
  for (let i = 0; i < 25; i += 1) {
    await Promise.resolve();
  }
}

async function loadedSession(ipc: FakeIpc): Promise<AppearanceSession> {
  const session = await newSession(ipc);
  await session.load();
  ipc.calls.length = 0;
  return session;
}

const LIGHT_THEME: ThemeFixture = {
  seed: 'a',
  label: 'Light Plus',
  slotKind: 'light',
  digestSeed: '1',
};
const DARK_THEME: ThemeFixture = {
  seed: 'b',
  label: 'Dark Plus',
  slotKind: 'dark',
  digestSeed: '2',
};

function themeIdOf(fixture: ThemeFixture): string {
  return `import-${fixture.seed.repeat(64)}`;
}

function entry(
  id: string,
  sourceApp: EditorApp,
  uiTheme: ThemeScanEntry['uiTheme'],
): ThemeScanEntry {
  return { id, label: id, sourceApp, uiTheme, themePath: `C:\\ext\\${id}.json` };
}

function expectNoWriteCalls(ipc: FakeIpc): void {
  expect(ipc.methods()).not.toContain('updateSettings');
  expect(ipc.methods()).not.toContain('importTheme');
}

describe('createAppearanceSession initial state', () => {
  test('starts at shared defaults with empty themes, idle, unready and error-free', async () => {
    const session = await newSession(createFakeIpc(createPort()));

    expect(session.state()).toEqual({ settings: { ...DEFAULT_APPEARANCE_SETTINGS }, themes: [] });
    expect(session.discoveries()).toEqual([]);
    expect(session.busy()).toBeNull();
    expect(session.ready()).toBe(false);
    expect(session.errorCode()).toBeNull();
    expect(session.errorOperation()).toBeNull();
  });

  test('never scans on launch, even after load', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await newSession(ipc);
    await session.load();

    expect(ipc.methods()).not.toContain('scanThemes');
  });

  test('gates settings edits until hydrated', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await newSession(ipc);

    await session.setSettings({ mode: 'dark' });

    expect(ipc.calls).toEqual([]);
    expect(session.state().settings.mode).toBe(DEFAULT_APPEARANCE_SETTINGS.mode);
  });
});

describe('createAppearanceSession load', () => {
  test('attaches, then gets state, then becomes ready with the engine state', async () => {
    const port = createPort();
    port.state = {
      settings: { ...DEFAULT_APPEARANCE_SETTINGS, mode: 'dark', reduceTransparency: true },
      themes: [snapshotOf('C:\\themes\\a.json', LIGHT_THEME)],
    };
    const ipc = createFakeIpc(port);
    const session = await newSession(ipc);
    const gate = ipc.hold('getAppearance');

    const pending = session.load();
    await flush();
    expect(session.busy()).toBe('load');
    expect(session.ready()).toBe(false);
    gate.release();
    await pending;

    expect(ipc.methods()).toEqual(['attach', 'getAppearance']);
    expect(session.state()).toEqual(port.state);
    expect(session.ready()).toBe(true);
    expect(session.busy()).toBeNull();
    expect(session.errorCode()).toBeNull();
  });

  test('attach failure maps a plain error to appearance_failed, skips get, and permits retry', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await newSession(ipc);
    ipc.failNext('attach', new Error('C:\\Users\\someone\\secret path'));

    await session.load();

    expect(ipc.methods()).toEqual(['attach']);
    expect(session.ready()).toBe(false);
    expect(session.busy()).toBeNull();
    expect(session.errorCode()).toBe('appearance_failed');
    expect(session.errorOperation()).toBe('load');

    await session.load();

    expect(ipc.methods()).toEqual(['attach', 'attach', 'getAppearance']);
    expect(session.ready()).toBe(true);
    expect(session.errorCode()).toBeNull();
    expect(session.errorOperation()).toBeNull();
  });

  test('state fetch failure exposes the wire code and a retry hydrates', async () => {
    const port = createPort();
    port.state = { ...port.state, settings: { ...port.state.settings, mode: 'light' } };
    const ipc = createFakeIpc(port);
    const session = await newSession(ipc);
    ipc.failNext('getAppearance', new FakeWireError('appearance_store_corrupt'));

    await session.load();

    expect(session.errorCode()).toBe('appearance_store_corrupt');
    expect(session.errorOperation()).toBe('load');
    expect(session.ready()).toBe(false);
    expect(session.state().settings.mode).toBe(DEFAULT_APPEARANCE_SETTINGS.mode);

    await session.load();

    expect(session.ready()).toBe(true);
    expect(session.state().settings.mode).toBe('light');
    expect(session.errorCode()).toBeNull();
  });
});

describe('createAppearanceSession settings writes', () => {
  test('sends the whole settings object merged from the partial patch over latest accepted state', async () => {
    const port = createPort();
    port.state = { ...port.state, settings: { ...port.state.settings, mode: 'dark' } };
    const ipc = createFakeIpc(port);
    const session = await loadedSession(ipc);

    await session.setSettings({ reduceMotion: 'on' });

    expect(ipc.calls).toEqual([
      {
        method: 'updateSettings',
        args: { ...DEFAULT_APPEARANCE_SETTINGS, mode: 'dark', reduceMotion: 'on' },
      },
    ]);
    expect(session.state().settings).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      reduceMotion: 'on',
    });
    expect(session.busy()).toBeNull();
  });

  test('a second write builds on the first accepted write, not on the initial state', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);

    await session.setSettings({ mode: 'light' });
    await session.setSettings({ highContrast: 'on' });

    expect(ipc.calls[1]?.args).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'light',
      highContrast: 'on',
    });
  });

  test('busy is save while a write is in flight', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);
    const gate = ipc.hold('updateSettings');

    const pending = session.setSettings({ mode: 'dark' });
    await flush();
    expect(session.busy()).toBe('save');
    gate.release();
    await pending;

    expect(session.busy()).toBeNull();
  });

  test('a rejected write keeps the last accepted state, reports save, and clears on the next operation', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);
    await session.setSettings({ mode: 'dark' });
    const accepted = session.state();
    ipc.failNext('updateSettings', new FakeWireError('invalid_settings'));

    await session.setSettings({ mode: 'light' });

    expect(session.state()).toEqual(accepted);
    expect(session.errorCode()).toBe('invalid_settings');
    expect(session.errorOperation()).toBe('save');

    await session.setSettings({ mode: 'light' });

    expect(session.errorCode()).toBeNull();
    expect(session.errorOperation()).toBeNull();
    expect(session.state().settings.mode).toBe('light');
  });
});

describe('createAppearanceSession scan', () => {
  test('replaces transient discoveries without writing or touching durable state', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);
    const durable = session.state();
    const first = [entry('one', 'vscode', 'vs')];
    const second = [entry('two', 'cursor', 'vs-dark'), entry('three', 'vscode-oss', 'hc-black')];

    ipc.scanResult = first;
    await session.rescan();
    expect(session.discoveries()).toEqual(first);

    ipc.scanResult = second;
    await session.rescan();

    expect(session.discoveries()).toEqual(second);
    expect(ipc.methods()).toEqual(['scanThemes', 'scanThemes']);
    expectNoWriteCalls(ipc);
    expect(session.state()).toEqual(durable);
  });

  test('busy is scan while in flight; a failed scan reports scan and keeps previous discoveries', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);
    ipc.scanResult = [entry('one', 'vscode', 'vs')];
    await session.rescan();
    const gate = ipc.hold('scanThemes');

    const pending = session.rescan();
    await flush();
    expect(session.busy()).toBe('scan');
    ipc.failNext('scanThemes', new FakeWireError('scan_failed'));
    gate.release();
    await pending;

    expect(session.errorCode()).toBe('scan_failed');
    expect(session.errorOperation()).toBe('scan');
    expect(session.discoveries()).toEqual([entry('one', 'vscode', 'vs')]);
  });
});

describe('createAppearanceSession file import', () => {
  test('imports then gets state, publishing durable snapshots without changing mode or slots', async () => {
    const port = createPort();
    port.state = {
      ...port.state,
      settings: { ...port.state.settings, mode: 'dark', lightSlot: 'high-contrast' },
    };
    const ipc = createFakeIpc(port);
    ipc.files.set('C:\\picked\\light.json', LIGHT_THEME);
    const session = await loadedSession(ipc);
    const settingsBefore = session.state().settings;
    const gate = ipc.hold('importTheme');

    const pending = session.importFile('C:\\picked\\light.json');
    await flush();
    expect(session.busy()).toBe('import');
    gate.release();
    await pending;

    expect(ipc.calls.map((call) => call.method)).toEqual(['importTheme', 'getAppearance']);
    expect(ipc.calls[0]?.args).toEqual({ sourceApp: 'file', sourcePath: 'C:\\picked\\light.json' });
    expect(session.state().themes.map((theme) => theme.themeId)).toEqual([themeIdOf(LIGHT_THEME)]);
    expect(session.state().settings).toEqual(settingsBefore);
    expect(session.busy()).toBeNull();
    expect(session.errorCode()).toBeNull();
  });

  test('same-id reimport refreshes the digest without duplicating the theme', async () => {
    const ipc = createFakeIpc(createPort());
    ipc.files.set('C:\\picked\\light.json', LIGHT_THEME);
    const session = await loadedSession(ipc);

    await session.importFile('C:\\picked\\light.json');
    const firstDigest = session.state().themes[0]?.digest;
    ipc.files.set('C:\\picked\\light.json', { ...LIGHT_THEME, digestSeed: '9' });
    await session.importFile('C:\\picked\\light.json');

    expect(session.state().themes).toHaveLength(1);
    expect(session.state().themes[0]?.themeId).toBe(themeIdOf(LIGHT_THEME));
    expect(session.state().themes[0]?.digest).toBe('9'.repeat(64));
    expect(firstDigest).toBe('1'.repeat(64));
  });

  test('a failed import publishes nothing, skips refresh and write, and reports import', async () => {
    const ipc = createFakeIpc(createPort());
    ipc.files.set('C:\\picked\\light.json', LIGHT_THEME);
    const session = await loadedSession(ipc);
    const before = session.state();
    ipc.failNext('importTheme', new FakeWireError('invalid_theme_file'));

    await session.importFile('C:\\picked\\light.json');

    expect(ipc.methods()).toEqual(['importTheme']);
    expect(session.state()).toBe(before);
    expect(session.errorCode()).toBe('invalid_theme_file');
    expect(session.errorOperation()).toBe('import');
    expect(session.busy()).toBeNull();
  });
});

describe('createAppearanceSession selectDiscovery', () => {
  test('sends sourceApp + discoveryId only, refreshes repaired state, then saves the returned ID in the light slot', async () => {
    const port = createPort();
    const ipc = createFakeIpc(port);
    ipc.files.set('C:\\ext\\light-plus.json', LIGHT_THEME);
    ipc.discoveryPaths.set('vscode:light-plus', 'C:\\ext\\light-plus.json');
    const session = await loadedSession(ipc);
    // Engine-side repair that the session has not seen yet: the write must merge against it.
    port.state = { ...port.state, settings: { ...port.state.settings, mode: 'dark' } };

    await session.selectDiscovery(entry('light-plus', 'vscode', 'vs'), 'light');

    expect(ipc.methods()).toEqual(['importTheme', 'getAppearance', 'updateSettings']);
    expect(ipc.calls[0]?.args).toEqual({ sourceApp: 'vscode', discoveryId: 'light-plus' });
    expect(JSON.stringify(ipc.calls[0]?.args)).not.toContain('themePath');
    expect(JSON.stringify(ipc.calls[0]?.args)).not.toContain('C:\\\\ext');
    expect(ipc.calls[2]?.args).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      lightSlot: themeIdOf(LIGHT_THEME),
    });
    expect(session.state().settings).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      lightSlot: themeIdOf(LIGHT_THEME),
    });
    expect(session.state().themes.map((theme) => theme.themeId)).toEqual([themeIdOf(LIGHT_THEME)]);
    expect(session.errorCode()).toBeNull();
  });

  test('a dark target saves the returned ID in the dark slot and leaves the light slot alone', async () => {
    const ipc = createFakeIpc(createPort());
    ipc.files.set('C:\\ext\\dark-plus.json', DARK_THEME);
    ipc.discoveryPaths.set('cursor:dark-plus', 'C:\\ext\\dark-plus.json');
    const session = await loadedSession(ipc);

    await session.selectDiscovery(entry('dark-plus', 'cursor', 'vs-dark'), 'dark');

    expect(ipc.calls[0]?.args).toEqual({ sourceApp: 'cursor', discoveryId: 'dark-plus' });
    expect(session.state().settings).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      darkSlot: themeIdOf(DARK_THEME),
    });
  });

  test('a failed import never reaches refresh or save and publishes nothing', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);
    const before = session.state();
    ipc.failNext('importTheme', new FakeWireError('discovery_not_found'));

    await session.selectDiscovery(entry('gone', 'vscode', 'vs'), 'light');

    expect(ipc.methods()).toEqual(['importTheme']);
    expect(session.state()).toBe(before);
    expect(session.errorCode()).toBe('discovery_not_found');
    expect(session.errorOperation()).toBe('import');
  });
});

describe('createAppearanceSession single-flight and disposal', () => {
  test('ignores mutations requested while another operation is in flight', async () => {
    const ipc = createFakeIpc(createPort());
    ipc.files.set('C:\\picked\\light.json', LIGHT_THEME);
    const session = await loadedSession(ipc);
    const gate = ipc.hold('updateSettings');

    const first = session.setSettings({ mode: 'dark' });
    await flush();
    const repeats = [
      session.setSettings({ mode: 'light' }),
      session.importFile('C:\\picked\\light.json'),
      session.selectDiscovery(entry('x', 'vscode', 'vs'), 'light'),
      session.rescan(),
      session.load(),
    ];
    await flush();
    gate.release();
    await Promise.all([first, ...repeats]);

    expect(ipc.methods()).toEqual(['updateSettings']);
    expect(ipc.calls[0]?.args).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS, mode: 'dark' });
    expect(session.state().settings.mode).toBe('dark');
    expect(session.busy()).toBeNull();
  });

  test('dispose before hydration completes publishes nothing late', async () => {
    const port = createPort();
    port.state = { ...port.state, settings: { ...port.state.settings, mode: 'dark' } };
    const ipc = createFakeIpc(port);
    const session = await newSession(ipc);
    const gate = ipc.hold('getAppearance');

    const pending = session.load();
    await flush();
    session.dispose();
    gate.release();
    await pending;

    expect(session.state()).toEqual({ settings: { ...DEFAULT_APPEARANCE_SETTINGS }, themes: [] });
    expect(session.ready()).toBe(false);
    expect(session.errorCode()).toBeNull();
  });

  test('dispose during a write drops the late result and never stops the engine', async () => {
    const ipc = createFakeIpc(createPort());
    const session = await loadedSession(ipc);
    const before = session.state();
    const gate = ipc.hold('updateSettings');

    const pending = session.setSettings({ mode: 'dark' });
    await flush();
    session.dispose();
    gate.release();
    await pending;

    expect(session.state()).toEqual(before);
    expect(session.errorCode()).toBeNull();
    expect(ipc.methods()).not.toContain('detach');
    expect(ipc.methods()).not.toContain('quit');
  });

  test('dispose mid select-import stops the chain before refresh or save', async () => {
    const ipc = createFakeIpc(createPort());
    ipc.files.set('C:\\ext\\light-plus.json', LIGHT_THEME);
    ipc.discoveryPaths.set('vscode:light-plus', 'C:\\ext\\light-plus.json');
    const session = await loadedSession(ipc);
    const before = session.state();
    const gate = ipc.hold('importTheme');

    const pending = session.selectDiscovery(entry('light-plus', 'vscode', 'vs'), 'light');
    await flush();
    session.dispose();
    gate.release();
    await pending;

    expect(ipc.methods()).toEqual(['importTheme']);
    expect(session.state()).toEqual(before);
  });
});

describe('createAppearanceSession profile persistence', () => {
  test('a new session on the same port hydrates persisted state while a separate port stays default', async () => {
    const port = createPort();
    const ipc = createFakeIpc(port);
    ipc.files.set('C:\\picked\\light.json', LIGHT_THEME);
    const first = await loadedSession(ipc);
    await first.importFile('C:\\picked\\light.json');
    await first.setSettings({ mode: 'light', lightSlot: themeIdOf(LIGHT_THEME) as never });
    first.dispose();

    const second = await newSession(createFakeIpc(port));
    expect(second.state().settings).toEqual({ ...DEFAULT_APPEARANCE_SETTINGS });
    await second.load();

    const other = await newSession(createFakeIpc(createPort()));
    await other.load();

    expect(second.state()).toEqual(port.state);
    expect(second.state().settings.mode).toBe('light');
    expect(second.state().settings.lightSlot).toBe(themeIdOf(LIGHT_THEME));
    expect(second.state().themes).toHaveLength(1);
    expect(other.state()).toEqual({ settings: { ...DEFAULT_APPEARANCE_SETTINGS }, themes: [] });
  });
});
