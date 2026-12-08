import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  subagentOrchestrationSettingsSchema,
} from '@usagii/shared';
import { createSignal } from 'solid-js';

const STORAGE_KEY = 'usagii.subagents.settings.v1';
const MIGRATED_KEY = 'usagii.subagents.settings.v1.migrated';

const BUILT_IN_PROFILE_IDS = new Set(
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((profile) => profile.id),
);

/** True for the four built-in roles (`explore`, `implement`, `review`, `verify`), which cannot be deleted. */
export function isBuiltInSubagentProfileId(profileId: string): boolean {
  return BUILT_IN_PROFILE_IDS.has(profileId);
}

type SubagentSettingsStorage = Pick<Storage, 'getItem' | 'setItem'> & {
  readonly removeItem?: (key: string) => void;
};

/** Optional engine IPC port for SQLite-backed `subagents.settings.get` / `set` persistence (R11). */
export interface SubagentSettingsIpcPort {
  readonly getSubagentSettings: () => Promise<{
    readonly settings: SubagentOrchestrationSettings;
    readonly isDefault?: boolean;
  }>;
  readonly setSubagentSettings: (settings: SubagentOrchestrationSettings) => Promise<{
    readonly settings: SubagentOrchestrationSettings;
    readonly isDefault?: boolean;
  }>;
}

function defaultSettings(): SubagentOrchestrationSettings {
  return {
    enableSubagents: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
    maxConcurrency: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency,
    profiles: DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.map((profile) => ({
      ...profile,
      allowedTools: [...profile.allowedTools],
    })),
  };
}

/** Clamps (and rounds) a worker cap into `SUBAGENT_MIN_SWARM_CONCURRENCY..SUBAGENT_MAX_SWARM_CONCURRENCY`. */
function clampConcurrency(raw: number): number {
  if (!Number.isFinite(raw)) return SUBAGENT_MAX_SWARM_CONCURRENCY;
  return Math.max(
    SUBAGENT_MIN_SWARM_CONCURRENCY,
    Math.min(SUBAGENT_MAX_SWARM_CONCURRENCY, Math.round(raw)),
  );
}

/**
 * Maps a stored payload (current or legacy) onto the current schema shape before validation.
 * Legacy payloads carried `allowSwarm` and `maxConcurrency` 2..4 and had no `enabled`: `allowSwarm`
 * is dropped (it never meant "subagents on"), `enableSubagents` takes the shared default (`true`), and the cap is
 * clamped. The pre-rename `enabled` key is still read as `enableSubagents` (explicit key wins).
 */
function normalizeStoredSettings(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  return {
    enableSubagents:
      typeof record.enableSubagents === 'boolean'
        ? record.enableSubagents
        : typeof record.enabled === 'boolean'
          ? record.enabled
          : DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents,
    maxConcurrency:
      typeof record.maxConcurrency === 'number'
        ? clampConcurrency(record.maxConcurrency)
        : SUBAGENT_MAX_SWARM_CONCURRENCY,
    profiles: record.profiles,
  };
}

function readLegacyLocalStorage(
  storage: SubagentSettingsStorage,
): SubagentOrchestrationSettings | null {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = subagentOrchestrationSettingsSchema.safeParse(
      normalizeStoredSettings(JSON.parse(raw)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function loadSubagentSettings(storage: SubagentSettingsStorage): SubagentOrchestrationSettings {
  return readLegacyLocalStorage(storage) ?? defaultSettings();
}

/**
 * Result of a settings mutation.
 * - `saved`: applied (with IPC: applied optimistically and queued to SQLite).
 * - `invalid`: rejected by `subagentOrchestrationSettingsSchema`.
 * - `save_failed`: localStorage write failed (no-IPC mode only).
 * - `not_ready`: IPC mode, but settings have not been hydrated from SQLite yet, so nothing was
 *   written (writing would overwrite the real SQLite profiles with defaults); a re-sync is started.
 */
export type SubagentSettingsSaveResult = 'saved' | 'invalid' | 'save_failed' | 'not_ready';

/** Last IPC failure: hydration (`subagents.settings.get`) or a background `subagents.settings.set`. */
export type SubagentSettingsError = 'sync_failed' | 'write_failed';

export interface SubagentSettingsOptions {
  /** Delays (ms) before each sync retry; attempts = 1 + length. Default `[500, 2000]` (3 attempts). */
  readonly retryDelaysMs?: readonly number[];
  /** Timer used for retry backoff (injectable for tests). Defaults to `setTimeout`. */
  readonly schedule?: (fn: () => void, ms: number) => void;
}

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 2000];

export interface SubagentSettingsStore {
  readonly settings: () => SubagentOrchestrationSettings;
  /** True once settings were loaded from SQLite (always true without an IPC port). */
  readonly hydrated: () => boolean;
  /** Last IPC failure, cleared by a successful write (and, for `sync_failed`, by a successful sync). */
  readonly lastError: () => SubagentSettingsError | null;
  /** Persisted subagent opt-in: when `false` the engine adds no subagent tool and starts no workers. */
  readonly setEnabled: (enabled: boolean) => 'saved' | 'save_failed' | 'not_ready';
  /** Upper bound on parallel workers; clamped to `1..4`. */
  readonly setMaxConcurrency: (maxConcurrency: number) => 'saved' | 'save_failed' | 'not_ready';
  readonly updateProfile: (
    profileId: string,
    patch: Partial<
      Pick<
        SubagentProfile,
        | 'name'
        | 'role'
        | 'harnessId'
        | 'providerId'
        | 'modelId'
        | 'reasoningEffort'
        | 'fallbackModels'
        | 'maxTurns'
        | 'workspaceMode'
        | 'instructions'
        | 'allowedTools'
        | 'toolPolicies'
        | 'hooks'
        | 'enabled'
        | 'icon'
        | 'color'
      >
    >,
  ) => SubagentSettingsSaveResult;
  readonly addProfile: (profile: SubagentProfile) => SubagentSettingsSaveResult;
  readonly removeProfile: (profileId: string) => SubagentSettingsSaveResult;
  /** Restores a single built-in profile back to its default configuration. */
  readonly resetProfile?: (profileId: string) => SubagentSettingsSaveResult;
  readonly resetDefaults: () => 'saved' | 'save_failed' | 'not_ready';
  /** Hydrates settings from SQLite over IPC, migrating legacy localStorage once if SQLite holds defaults. */
  readonly syncFromEngine: () => Promise<SubagentOrchestrationSettings>;
}

/**
 * @primitive createSubagentSettings
 * @invariants
 * - App-wide Orchestration & Subagents settings store (R11): `{ enableSubagents (default true),
 *   maxConcurrency (1..4, default 4), profiles }`. `setMaxConcurrency` clamps into `1..4`.
 *   With an IPC port, SQLite is the source of truth (one-time import of legacy
 *   `usagii.subagents.settings.v1` localStorage values when SQLite still has defaults). Without one
 *   (unit tests / browser-only preview), persists synchronously to `storage`.
 * - Legacy payloads (`allowSwarm`, cap 2..4, no `enabled`) are mapped, not rejected: `allowSwarm`
 *   is dropped, `enableSubagents` takes the shared default (`true`), and `maxConcurrency` is clamped to `1..4`. The pre-rename
 *   `enabled` key is still read as `enableSubagents`. A legacy profile
 *   `harnessId: 'direct-api'` is read as `'inherit'` (`subagentProfileSchema` normalises it via
 *   `normalizeSubagentHarnessId`), so the import never writes `'direct-api'` to SQLite.
 * - Hydration gate: with IPC, mutations return `not_ready` and never write to the engine until a
 *   sync has succeeded, so defaults can never overwrite real SQLite profiles. Hydration retries with
 *   bounded backoff (`retryDelaysMs`, default 3 attempts); a `not_ready` mutation starts a new
 *   bounded round only when none is running.
 * - Individual profiles switch off through `updateProfile(id, { enabled: false })`; switching one
 *   back on patches `enabled: undefined` so the stored profile returns to the default (absent = on).
 * - A failed background `setSubagentSettings` sets `lastError = 'write_failed'` and re-syncs from
 *   the engine instead of keeping optimistic state that diverges from SQLite.
 * @consumers `AppShell` (Settings -> Subagents via `SubagentsSettingsPanel`),
 *   `packages/ui/test/subagent-settings-ipc.test.ts`
 */
export function createSubagentSettings(
  storage: SubagentSettingsStorage,
  ipc?: SubagentSettingsIpcPort,
  options: SubagentSettingsOptions = {},
): SubagentSettingsStore {
  const [settings, setSettings] = createSignal<SubagentOrchestrationSettings>(
    ipc ? defaultSettings() : loadSubagentSettings(storage),
  );
  const [hydrated, setHydrated] = createSignal(!ipc);
  const [lastError, setLastError] = createSignal<SubagentSettingsError | null>(null);
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const schedule =
    options.schedule ??
    ((fn: () => void, ms: number) => {
      setTimeout(fn, ms);
    });
  let writeSeq = 0;
  let inFlightWrites = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let syncInFlight: Promise<SubagentOrchestrationSettings> | null = null;
  let hydrationRoundActive = false;

  const markSynced = (next: SubagentOrchestrationSettings): void => {
    setSettings(next);
    setHydrated(true);
    if (lastError() === 'sync_failed') setLastError(null);
  };

  const syncFromEngine = (fromWriteError = false): Promise<SubagentOrchestrationSettings> => {
    if (!ipc) return Promise.resolve(settings());
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async (): Promise<SubagentOrchestrationSettings> => {
      try {
        if (!fromWriteError && inFlightWrites > 0) {
          await writeChain;
        }
        const seqAtStart = writeSeq;
        const remote = await ipc.getSubagentSettings();
        // A newer local write was queued meanwhile (only possible once hydrated); it wins.
        if (writeSeq !== seqAtStart || (!fromWriteError && inFlightWrites > 0)) return settings();
        let alreadyMigrated = false;
        try {
          alreadyMigrated = storage.getItem(MIGRATED_KEY) === '1';
        } catch {
          alreadyMigrated = false;
        }
        if (remote.isDefault && !alreadyMigrated) {
          const legacy = readLegacyLocalStorage(storage);
          if (legacy) {
            const imported = await ipc.setSubagentSettings(legacy);
            try {
              storage.setItem(MIGRATED_KEY, '1');
              storage.removeItem?.(STORAGE_KEY);
            } catch {
              // Best-effort cleanup after SQLite import succeeded.
            }
            if (writeSeq === seqAtStart && inFlightWrites === 0) {
              markSynced(imported.settings);
            }
            return imported.settings;
          }
        }
        markSynced(remote.settings);
        return remote.settings;
      } catch {
        setLastError('sync_failed');
        return settings();
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  };

  /** One bounded hydration round: up to `1 + retryDelaysMs.length` attempts with backoff. */
  const startHydrationRound = (): void => {
    if (!ipc || hydrated() || hydrationRoundActive) return;
    hydrationRoundActive = true;
    const attempt = (index: number): void => {
      void syncFromEngine().then(() => {
        if (hydrated()) {
          hydrationRoundActive = false;
          return;
        }
        const delay = retryDelaysMs[index];
        if (delay === undefined) {
          hydrationRoundActive = false;
          return;
        }
        schedule(() => attempt(index + 1), delay);
      });
    };
    attempt(0);
  };

  startHydrationRound();

  const persist = (next: SubagentOrchestrationSettings): SubagentSettingsSaveResult => {
    if (ipc && !hydrated()) {
      // Never write defaults(+edit) over the real SQLite profiles before we have seen them.
      startHydrationRound();
      return 'not_ready';
    }
    const parsed = subagentOrchestrationSettingsSchema.safeParse(next);
    if (!parsed.success) return 'invalid';
    if (ipc) {
      writeSeq += 1;
      const mySeq = writeSeq;
      inFlightWrites += 1;
      setSettings(parsed.data);
      writeChain = writeChain.then(async () => {
        try {
          const res = await ipc.setSubagentSettings(parsed.data);
          setLastError(null);
          if (writeSeq === mySeq) {
            setSettings(res.settings);
          }
        } catch {
          setLastError('write_failed');
          // Don't keep optimistic state that diverges from SQLite: reload the engine's truth
          // unless a newer write is already queued (it will reconcile on its own).
          if (writeSeq === mySeq) {
            await syncFromEngine(true);
          }
        } finally {
          inFlightWrites -= 1;
        }
      });
      return 'saved';
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify(parsed.data));
    } catch {
      return 'save_failed';
    }
    setSettings(parsed.data);
    return 'saved';
  };

  const narrow = (result: SubagentSettingsSaveResult): 'saved' | 'save_failed' | 'not_ready' =>
    result === 'saved' || result === 'not_ready' ? result : 'save_failed';

  return {
    settings,
    hydrated,
    lastError,
    syncFromEngine,
    setEnabled(enabled) {
      return narrow(persist({ ...settings(), enableSubagents: enabled }));
    },
    setMaxConcurrency(raw) {
      return narrow(persist({ ...settings(), maxConcurrency: clampConcurrency(raw) }));
    },
    updateProfile(profileId, patch) {
      const current = settings();
      const nextProfiles = current.profiles.map((profile) => {
        if (profile.id !== profileId) return profile;
        const merged = { ...profile, ...patch } as Record<string, unknown>;
        for (const key of Object.keys(patch)) {
          if (merged[key] === undefined) delete merged[key];
        }
        return merged as unknown as SubagentProfile;
      });
      return persist({ ...current, profiles: nextProfiles });
    },
    addProfile(profile) {
      const current = settings();
      if (current.profiles.some((existing) => existing.id === profile.id)) return 'invalid';
      return persist({ ...current, profiles: [...current.profiles, profile] });
    },
    removeProfile(profileId) {
      if (isBuiltInSubagentProfileId(profileId)) return 'invalid';
      const current = settings();
      const nextProfiles = current.profiles.filter((profile) => profile.id !== profileId);
      if (nextProfiles.length === current.profiles.length) return 'invalid';
      return persist({ ...current, profiles: nextProfiles });
    },
    resetProfile(profileId) {
      const builtin = DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.find(
        (profile) => profile.id === profileId,
      );
      if (!builtin) return 'invalid';
      const current = settings();
      const nextProfiles = current.profiles.map((profile) =>
        profile.id === profileId
          ? {
              // Deep-copy the mutable fields so later edits never touch the shared defaults.
              ...structuredClone(builtin),
              // "Restore defaults" resets configuration, not the role's on/off switch.
              ...(profile.enabled === false ? { enabled: false } : {}),
            }
          : profile,
      );
      return persist({ ...current, profiles: nextProfiles });
    },
    resetDefaults() {
      return narrow(persist(defaultSettings()));
    },
  };
}
