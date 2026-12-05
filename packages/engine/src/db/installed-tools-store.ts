import type { Database } from 'bun:sqlite';
import type { OptionalToolSpec } from '@usagii/shared';

export interface InstalledToolRow {
  tool_id: string;
  version: string;
  install_dir: string;
  entry_path: string;
  status: string;
  size_estimate_mb: number;
  installed_at: number;
  updated_at: number;
  error_message: string | null;
}

export interface InstalledToolsStore {
  getTool(input: { readonly toolId: string }): InstalledToolRow | null;
  upsertTool(input: { readonly spec: OptionalToolSpec; readonly installDir: string }): void;
}

/**
 * @primitive InstalledToolsStore
 * @invariants
 * - Single SQLite persistence owner for the migration v16 `installed_tools` STRICT table (`getTool`, `upsertTool`).
 * - Keeps `installed_at` at `0` until `status === 'ready'`, then preserves the initial install timestamp across later updates.
 * @consumers `sqlite-worker.ts` (`installedToolsOp`), `ToolManager`
 */
export function createInstalledToolsStore(db: Database, now: () => number): InstalledToolsStore {
  const selectStmt = db.query<InstalledToolRow, [string]>(
    `SELECT tool_id, version, install_dir, entry_path, status, size_estimate_mb, installed_at, updated_at, error_message
     FROM installed_tools WHERE tool_id = ?1`,
  );

  return {
    getTool({ toolId }) {
      return selectStmt.get(toolId) ?? null;
    },

    upsertTool({ spec, installDir }) {
      const ts = now();
      const existing = selectStmt.get(spec.id) ?? null;
      const installedAt =
        spec.status === 'ready'
          ? existing && existing.installed_at > 0
            ? existing.installed_at
            : ts
          : (existing?.installed_at ?? 0);

      db.run(
        `INSERT INTO installed_tools (
           tool_id, version, install_dir, entry_path, status, size_estimate_mb, installed_at, updated_at, error_message
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT(tool_id) DO UPDATE SET
           version = excluded.version,
           install_dir = excluded.install_dir,
           entry_path = excluded.entry_path,
           status = excluded.status,
           size_estimate_mb = excluded.size_estimate_mb,
           installed_at = excluded.installed_at,
           updated_at = excluded.updated_at,
           error_message = excluded.error_message`,
        [
          spec.id,
          spec.version ?? '0.0.0',
          spec.installDir ?? installDir,
          spec.entryPath ?? '',
          spec.status,
          spec.sizeEstimateMb ?? 0,
          installedAt,
          ts,
          spec.errorMessage ?? null,
        ],
      );
    },
  };
}
