import type { Database } from 'bun:sqlite';
import {
  type AutoVerifyConfig,
  AutoVerifyConfigSchema,
  DEFAULT_AUTO_VERIFY_CONFIG,
} from '@usagii/shared';
import type { SqliteWorkerClient } from './worker-client';

/** Stored per-project settings plus whether nothing was ever saved for the root. */
export interface ProjectSettingsState {
  readonly rootPath: string;
  readonly autoVerify: AutoVerifyConfig;
  readonly isDefault: boolean;
}

/** Synchronous SQLite store for `project_settings` (runs inside the SQLite worker). */
export interface ProjectSettingsStore {
  getSettings(input: { readonly rootPath: string }): ProjectSettingsState;
  saveSettings(input: {
    readonly rootPath: string;
    readonly autoVerify: unknown;
  }): ProjectSettingsState;
}

/** Async view of {@link ProjectSettingsStore} used by engine services through the worker. */
export interface AsyncProjectSettingsStore {
  getSettings(rootPath: string): Promise<ProjectSettingsState>;
  saveSettings(rootPath: string, autoVerify: AutoVerifyConfig): Promise<ProjectSettingsState>;
}

function defaults(rootPath: string, isDefault: boolean): ProjectSettingsState {
  return { rootPath, autoVerify: { ...DEFAULT_AUTO_VERIFY_CONFIG }, isDefault };
}

function validRoot(rootPath: unknown): string {
  if (typeof rootPath !== 'string' || rootPath.trim().length === 0 || rootPath.length > 1024) {
    throw new TypeError('invalid project root path');
  }
  return rootPath;
}

/**
 * @primitive ProjectSettingsStore
 * @invariants
 * - One row per workspace root path (verbatim thread worktree root) in `project_settings`
 *   (migration v30); `auto_verify_json` holds a strict `AutoVerifyConfig`.
 * - `saveSettings` validates with `AutoVerifyConfigSchema` before writing; invalid input throws and
 *   writes nothing.
 * - `getSettings` never throws on a corrupt row: it warns that the row was unreadable (never its
 *   content) and returns disabled defaults with `isDefault: false`. `isDefault` is true only when
 *   nothing was saved for that root.
 * - Holds preferences only; never secrets.
 * @consumers `sqlite-worker.ts` (`projectSettingsOp`), `createWorkerProjectSettingsStore`,
 *   `DurableChatService` (`project.settings.*`, Auto-Verify gate)
 */
export function createProjectSettingsStore(
  db: Database,
  now: () => number = Date.now,
): ProjectSettingsStore {
  const getStmt = db.query<{ auto_verify_json: string }, [string]>(
    'SELECT auto_verify_json FROM project_settings WHERE root_path = ?1',
  );
  const upsertStmt = db.query<never, [string, string, number]>(
    `INSERT INTO project_settings (root_path, version, auto_verify_json, updated_at)
VALUES (?1, 1, ?2, ?3)
ON CONFLICT(root_path) DO UPDATE SET version = 1, auto_verify_json = excluded.auto_verify_json,
  updated_at = excluded.updated_at`,
  );
  return {
    getSettings(input) {
      const rootPath = validRoot(input.rootPath);
      const row = getStmt.get(rootPath);
      if (!row) return defaults(rootPath, true);
      let raw: unknown = null;
      try {
        raw = JSON.parse(row.auto_verify_json);
      } catch {
        raw = null;
      }
      const parsed = AutoVerifyConfigSchema.safeParse(raw);
      if (!parsed.success) {
        console.warn('project_settings row is unreadable; using defaults');
        return defaults(rootPath, false);
      }
      return { rootPath, autoVerify: parsed.data, isDefault: false };
    },
    saveSettings(input) {
      const rootPath = validRoot(input.rootPath);
      const autoVerify = AutoVerifyConfigSchema.parse(input.autoVerify);
      upsertStmt.run(rootPath, JSON.stringify(autoVerify), now());
      return { rootPath, autoVerify, isDefault: false };
    },
  };
}

/**
 * @primitive createWorkerProjectSettingsStore
 * @invariants Routes project settings reads/writes through the engine's single serialized
 * `SqliteWorkerClient` (`projectSettingsOp`), so no second SQLite handle is opened.
 * @consumers `DurableChatService`
 */
export function createWorkerProjectSettingsStore(
  worker: Pick<SqliteWorkerClient, 'projectSettingsOp'>,
): AsyncProjectSettingsStore {
  return {
    getSettings: (rootPath) =>
      worker.projectSettingsOp<ProjectSettingsState>('getSettings', { rootPath }),
    saveSettings: (rootPath, autoVerify) =>
      worker.projectSettingsOp<ProjectSettingsState>('saveSettings', { rootPath, autoVerify }),
  };
}

/** In-memory fallback for tests / workers without `projectSettingsOp`. */
export function createMemoryProjectSettingsStore(): AsyncProjectSettingsStore {
  const rows = new Map<string, AutoVerifyConfig>();
  return {
    async getSettings(rootPath) {
      const hit = rows.get(rootPath);
      return hit
        ? { rootPath, autoVerify: { ...hit }, isDefault: false }
        : defaults(rootPath, true);
    },
    async saveSettings(rootPath, autoVerify) {
      const parsed = AutoVerifyConfigSchema.parse(autoVerify);
      rows.set(rootPath, parsed);
      return { rootPath, autoVerify: { ...parsed }, isDefault: false };
    },
  };
}
