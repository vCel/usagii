import {
  type AppearanceSettings,
  type AppearanceState,
  appearanceSettingsSchema,
  DEFAULT_APPEARANCE_SETTINGS,
  type Message,
  type ThemeSnapshot,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import { createSyncedSignal } from './sync-signal';

type ScanEntries = Extract<Message, { type: 'theme.scan.result' }>['payload']['entries'];
export type ThemeScanEntry = ScanEntries[number];
type ImportRequest = Extract<Message, { type: 'theme.import.file' }>['payload'];

export type AppearanceOperation = 'load' | 'save' | 'scan' | 'import';
export type SlotTarget = 'light' | 'dark';

/** Structural subset of `createEngineIpc` so tests can inject a fake. */
export interface AppearanceSessionIpc {
  attach(): Promise<unknown>;
  getAppearance(): Promise<AppearanceState>;
  updateSettings(settings: AppearanceSettings): Promise<AppearanceState>;
  scanThemes(): Promise<ThemeScanEntry[]>;
  importTheme(request: ImportRequest): Promise<ThemeSnapshot>;
}

export interface AppearanceSession {
  state: Accessor<AppearanceState>;
  discoveries: Accessor<readonly ThemeScanEntry[]>;
  busy: Accessor<AppearanceOperation | null>;
  ready: Accessor<boolean>;
  errorCode: Accessor<string | null>;
  errorOperation: Accessor<AppearanceOperation | null>;
  load(): Promise<void>;
  setSettings(patch: Partial<AppearanceSettings>): Promise<void>;
  rescan(): Promise<void>;
  importFile(path: string): Promise<void>;
  selectDiscovery(entry: ThemeScanEntry, target: SlotTarget): Promise<void>;
  dispose(): void;
}

const GENERIC_CODE = 'appearance_failed';
const INVALID_SETTINGS_CODE = 'invalid_settings';
const SLOT_KINDS: Record<SlotTarget, readonly ThemeSnapshot['slotKind'][]> = {
  light: ['light', 'hc-light'],
  dark: ['dark', 'hc-dark'],
};

class SessionError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && code.length > 0 ? code : GENERIC_CODE;
}

/** Throws unless the server state is well-formed; the wire layer already validated the themes. */
function validated(state: AppearanceState): AppearanceState {
  const settings = appearanceSettingsSchema.safeParse(state?.settings);
  if (!settings.success || !Array.isArray(state.themes)) {
    throw new SessionError(GENERIC_CODE);
  }
  return { settings: settings.data, themes: state.themes };
}

export function createAppearanceSession(ipc: AppearanceSessionIpc): AppearanceSession {
  const [state, setState] = createSyncedSignal<AppearanceState>({
    settings: { ...DEFAULT_APPEARANCE_SETTINGS },
    themes: [],
  });
  const [discoveries, setDiscoveries] = createSyncedSignal<readonly ThemeScanEntry[]>([]);
  const [busy, setBusy] = createSyncedSignal<AppearanceOperation | null>(null);
  const [ready, setReady] = createSyncedSignal(false);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  const [errorOperation, setErrorOperation] = createSyncedSignal<AppearanceOperation | null>(null);
  let disposed = false;

  async function run(
    operation: AppearanceOperation,
    body: (phase: (next: AppearanceOperation) => void) => Promise<void>,
  ): Promise<void> {
    if (disposed || busy() !== null) {
      return;
    }
    let current = operation;
    setBusy(operation);
    setErrorCode(null);
    setErrorOperation(null);
    try {
      await body((next) => {
        current = next;
        if (!disposed) {
          setBusy(next);
        }
      });
    } catch (error) {
      if (!disposed) {
        setErrorCode(codeOf(error));
        setErrorOperation(current);
      }
    } finally {
      if (!disposed) {
        setBusy(null);
      }
    }
  }

  async function save(patch: Partial<AppearanceSettings>): Promise<void> {
    const next = validated(
      await ipc.updateSettings({ ...state().settings, ...patch } as AppearanceSettings),
    );
    if (!disposed) {
      setState(next);
    }
  }

  async function importAndRefresh(request: ImportRequest): Promise<ThemeSnapshot | null> {
    const theme = await ipc.importTheme(request);
    if (disposed) {
      return null;
    }
    const refreshed = validated(await ipc.getAppearance());
    if (disposed) {
      return null;
    }
    setState(refreshed);
    return theme;
  }

  return {
    state,
    discoveries,
    busy,
    ready,
    errorCode,
    errorOperation,

    load: () =>
      run('load', async () => {
        await ipc.attach();
        if (disposed) {
          return;
        }
        const hydrated = validated(await ipc.getAppearance());
        if (disposed) {
          return;
        }
        setState(hydrated);
        setReady(true);
      }),

    setSettings: (patch) => {
      if (!ready()) {
        return Promise.resolve();
      }
      return run('save', () => save(patch));
    },

    rescan: () =>
      run('scan', async () => {
        const entries = await ipc.scanThemes();
        if (!disposed) {
          setDiscoveries(entries);
        }
      }),

    importFile: (path) => {
      if (!ready()) {
        return Promise.resolve();
      }
      return run('import', async () => {
        await importAndRefresh({ sourceApp: 'file', sourcePath: path });
      });
    },

    selectDiscovery: (entry, target) => {
      if (!ready()) {
        return Promise.resolve();
      }
      return run('import', async (phase) => {
        const theme = await importAndRefresh({ sourceApp: entry.sourceApp, discoveryId: entry.id });
        if (theme === null) {
          return;
        }
        if (!SLOT_KINDS[target].includes(theme.slotKind)) {
          throw new SessionError(INVALID_SETTINGS_CODE);
        }
        phase('save');
        await save({ [target === 'light' ? 'lightSlot' : 'darkSlot']: theme.themeId });
      });
    },

    dispose: () => {
      disposed = true;
      setBusy(null);
    },
  };
}
