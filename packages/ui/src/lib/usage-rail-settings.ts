import {
  applyUsageMeterOrder,
  DEFAULT_USAGE_RAIL_SETTINGS,
  setUsageMeterHidden,
  type UsageRailSettings,
  usageRailSettingsSchema,
} from '@usagii/shared';
import { createSignal, flush } from 'solid-js';

/** Optional engine IPC port for SQLite-backed `usage.settings.get` / `set` persistence. */
export interface UsageRailSettingsIpcPort {
  readonly getUsageRailSettings: () => Promise<{
    readonly settings: UsageRailSettings;
    readonly isDefault?: boolean;
  }>;
  readonly setUsageRailSettings: (settings: UsageRailSettings) => Promise<{
    readonly settings: UsageRailSettings;
    readonly isDefault?: boolean;
  }>;
}

/**
 * Result of a preference mutation.
 * - `saved`: applied (with IPC: optimistically, and queued to SQLite).
 * - `invalid`: rejected by `usageRailSettingsSchema`.
 * - `not_ready`: IPC mode before the first successful load; nothing was written and a re-sync started.
 */
export type UsageRailSaveResult = 'saved' | 'invalid' | 'not_ready';

/** Last IPC failure: the load (`usage.settings.get`) or a background `usage.settings.set`. */
export type UsageRailSettingsError = 'sync_failed' | 'write_failed';

export interface UsageRailSettingsOptions {
  /** Delays (ms) before each load retry; attempts = 1 + length. Default `[500, 2000]`. */
  readonly retryDelaysMs?: readonly number[];
  /** Timer for retry backoff (injectable for tests). Defaults to `setTimeout`. */
  readonly schedule?: (fn: () => void, ms: number) => void;
}

export interface UsageRailSettingsStore {
  readonly settings: () => UsageRailSettings;
  /** True once preferences were loaded from SQLite (always true without an IPC port). */
  readonly hydrated: () => boolean;
  readonly lastError: () => UsageRailSettingsError | null;
  /** Puts `activeOrderIds` first, keeping stale ids after them. */
  readonly setOrder: (activeOrderIds: readonly string[]) => UsageRailSaveResult;
  readonly setHidden: (meterId: string, hidden: boolean) => UsageRailSaveResult;
  readonly syncFromEngine: () => Promise<UsageRailSettings>;
}

const DEFAULT_RETRY_DELAYS_MS: readonly number[] = [500, 2000];

function cloneDefaults(): UsageRailSettings {
  return { ...DEFAULT_USAGE_RAIL_SETTINGS, order: [], hidden: [] };
}

/**
 * @primitive createUsageRailSettings
 * @invariants
 * - App-wide activity-rail usage meter preferences (`{ version: 1, order, hidden }`); never quota values.
 * - With an IPC port, engine SQLite (`usage.settings.*`, migration v27) is the source of truth. Without
 *   one (unit tests / browser-only preview) preferences live in memory only.
 * - Hydration gate: with IPC, mutations return `not_ready` and write nothing until a load succeeded, so
 *   defaults never overwrite saved preferences. Loading retries with bounded backoff (`retryDelaysMs`).
 * - A failed background write sets `lastError = 'write_failed'` and reloads the engine's copy.
 * - Order/visibility edits keep stale ids (sources not registered right now).
 * @consumers `AppShell.tsx` (rail `<UsageLimitRings />` and Settings › Usage `<UsageSettingsPanel />`),
 *   `packages/ui/test/usage-rail-settings.test.ts`
 */
export function createUsageRailSettings(
  ipc?: UsageRailSettingsIpcPort,
  options: UsageRailSettingsOptions = {},
): UsageRailSettingsStore {
  const [settings, setSettings] = createSignal<UsageRailSettings>(cloneDefaults());
  const [hydrated, setHydrated] = createSignal(!ipc);
  const [lastError, setLastError] = createSignal<UsageRailSettingsError | null>(null);
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const schedule =
    options.schedule ??
    ((fn: () => void, ms: number) => {
      setTimeout(fn, ms);
    });
  let writeSeq = 0;
  let inFlightWrites = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let syncInFlight: Promise<UsageRailSettings> | null = null;
  let hydrationRoundActive = false;

  const syncFromEngine = (fromWriteError = false): Promise<UsageRailSettings> => {
    if (!ipc) return Promise.resolve(settings());
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async (): Promise<UsageRailSettings> => {
      try {
        if (!fromWriteError && inFlightWrites > 0) await writeChain;
        const seqAtStart = writeSeq;
        const remote = await ipc.getUsageRailSettings();
        // A newer local write was queued meanwhile; it wins.
        if (writeSeq !== seqAtStart || (!fromWriteError && inFlightWrites > 0)) return settings();
        flush(() => {
          setSettings(remote.settings);
          setHydrated(true);
          if (lastError() === 'sync_failed') setLastError(null);
        });
        return remote.settings;
      } catch {
        flush(() => setLastError('sync_failed'));
        return settings();
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  };

  const startHydrationRound = (): void => {
    if (!ipc || hydrated() || hydrationRoundActive) return;
    hydrationRoundActive = true;
    const attempt = (index: number): void => {
      void syncFromEngine().then(() => {
        const delay = retryDelaysMs[index];
        if (hydrated() || delay === undefined) {
          hydrationRoundActive = false;
          return;
        }
        schedule(() => attempt(index + 1), delay);
      });
    };
    attempt(0);
  };

  startHydrationRound();

  const persist = (next: UsageRailSettings): UsageRailSaveResult => {
    if (ipc && !hydrated()) {
      startHydrationRound();
      return 'not_ready';
    }
    const parsed = usageRailSettingsSchema.safeParse(next);
    if (!parsed.success) return 'invalid';
    flush(() => setSettings(parsed.data));
    if (!ipc) return 'saved';
    writeSeq += 1;
    const mySeq = writeSeq;
    inFlightWrites += 1;
    writeChain = writeChain.then(async () => {
      try {
        const res = await ipc.setUsageRailSettings(parsed.data);
        flush(() => {
          setLastError(null);
          if (writeSeq === mySeq) setSettings(res.settings);
        });
      } catch {
        flush(() => setLastError('write_failed'));
        if (writeSeq === mySeq) await syncFromEngine(true);
      } finally {
        inFlightWrites -= 1;
      }
    });
    return 'saved';
  };

  return {
    settings,
    hydrated,
    lastError,
    syncFromEngine: () => syncFromEngine(),
    setOrder(activeOrderIds) {
      try {
        return persist(applyUsageMeterOrder(settings(), activeOrderIds));
      } catch {
        return 'invalid';
      }
    },
    setHidden(meterId, hidden) {
      try {
        return persist(setUsageMeterHidden(settings(), meterId, hidden));
      } catch {
        return 'invalid';
      }
    },
  };
}
