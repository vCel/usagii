import type { Database } from 'bun:sqlite';
import {
  DEFAULT_USAGE_RAIL_SETTINGS,
  type UsageRailSettings,
  usageRailSettingsSchema,
} from '@usagii/shared';
import type { SqliteWorkerClient } from './worker-client';

/** Stored usage rail preferences plus whether nothing was ever saved. */
export interface UsageRailSettingsState {
  readonly settings: UsageRailSettings;
  readonly isDefault: boolean;
}

/** Synchronous SQLite store for the `usage_rail_settings` singleton (runs inside the SQLite worker). */
export interface UsageRailStore {
  getSettings(): UsageRailSettingsState;
  saveSettings(settings: unknown): UsageRailSettings;
}

/** Async view of {@link UsageRailStore} used by engine services through the worker. */
export interface AsyncUsageRailStore {
  getSettings(): Promise<UsageRailSettingsState>;
  saveSettings(settings: UsageRailSettings): Promise<UsageRailSettings>;
}

function cloneDefaults(): UsageRailSettings {
  return { ...DEFAULT_USAGE_RAIL_SETTINGS, order: [], hidden: [] };
}

/** Parses a stored JSON id list; unreadable JSON maps to `null` so schema validation rejects the row. */
function parseIdList(json: string): unknown {
  try {
    return JSON.parse(json) ?? null;
  } catch {
    return null;
  }
}

/**
 * @primitive UsageRailStore
 * @invariants
 * - One row (`id = 1`) in `usage_rail_settings` (migration v27); `order` / `hidden` are JSON id arrays.
 * - `saveSettings` validates with `usageRailSettingsSchema` (dedupe, 64-id cap, non-blank ids) before
 *   writing and returns the parsed value; invalid input throws and writes nothing.
 * - `getSettings` never throws on a corrupt row: it logs only that the row was unreadable (never its
 *   content) and returns defaults with `isDefault: false`. `isDefault` is true only when nothing was saved.
 * - Holds preferences only; never provider quota values.
 * @consumers `sqlite-worker.ts` (`usageRailOp`), `createWorkerUsageRailStore`, `DurableChatService`
 *   (`usage.settings.get` / `usage.settings.set`)
 */
export function createUsageRailStore(db: Database, now: () => number = Date.now): UsageRailStore {
  const getRowStmt = db.query<{ order_json: string; hidden_json: string }, []>(
    'SELECT order_json, hidden_json FROM usage_rail_settings WHERE id = 1',
  );
  const upsertStmt = db.query<never, [string, string, number]>(
    `INSERT INTO usage_rail_settings (id, version, order_json, hidden_json, updated_at)
VALUES (1, 1, ?1, ?2, ?3)
ON CONFLICT(id) DO UPDATE SET version = 1, order_json = excluded.order_json,
  hidden_json = excluded.hidden_json, updated_at = excluded.updated_at`,
  );

  return {
    getSettings() {
      const row = getRowStmt.get();
      if (!row) return { settings: cloneDefaults(), isDefault: true };
      const parsed = usageRailSettingsSchema.safeParse({
        version: 1,
        order: parseIdList(row.order_json),
        hidden: parseIdList(row.hidden_json),
      });
      if (!parsed.success) {
        console.warn('usage_rail_settings row is unreadable; using defaults');
        return { settings: cloneDefaults(), isDefault: false };
      }
      return { settings: parsed.data, isDefault: false };
    },
    saveSettings(raw) {
      const parsed = usageRailSettingsSchema.parse(raw);
      upsertStmt.run(JSON.stringify(parsed.order), JSON.stringify(parsed.hidden), now());
      return parsed;
    },
  };
}

/**
 * @primitive createWorkerUsageRailStore
 * @invariants Routes usage rail preference reads/writes through the engine's single serialized
 * `SqliteWorkerClient` (`usageRailOp`), so no second SQLite handle is opened.
 * @consumers `DurableChatService`
 */
export function createWorkerUsageRailStore(
  worker: Pick<SqliteWorkerClient, 'usageRailOp'>,
): AsyncUsageRailStore {
  return {
    getSettings: () => worker.usageRailOp<UsageRailSettingsState>('getSettings'),
    saveSettings: (settings) => worker.usageRailOp<UsageRailSettings>('saveSettings', settings),
  };
}
