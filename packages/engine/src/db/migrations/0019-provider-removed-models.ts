import type { Migration } from '../migrations';

/**
 * Migration v19: dedicated tombstone table for user-deleted provider models so explicit removals
 * remain distinct from discovery retirement and can be checked atomically inside worker transactions.
 */
export const m0019ProviderRemovedModels: Migration = {
  version: 19,
  name: 'provider_removed_models',
  up(db) {
    db.run(`
      CREATE TABLE provider_removed_model (
        provider_id TEXT NOT NULL,
        model_id    TEXT NOT NULL,
        removed_at  INTEGER NOT NULL,
        PRIMARY KEY (provider_id, model_id)
      ) STRICT;
    `);
    // Non-destructively migrate v18 explicit deletions into provider_removed_model while preserving
    // discovery-retired user overrides (which remain present in provider_config.models_json).
    // No rows are deleted from provider_model so rollback and metadata stay lossless.
    const configuredByProvider = new Map<string, Set<string>>();
    const providerRows = db
      .query<{ provider_id: string; models_json: string }, []>(
        'SELECT provider_id, models_json FROM provider_config',
      )
      .all();
    for (const row of providerRows) {
      const ids = new Set<string>();
      try {
        const parsed: unknown = JSON.parse(row.models_json);
        if (Array.isArray(parsed)) {
          for (const entry of parsed) {
            if (
              entry &&
              typeof entry === 'object' &&
              'modelId' in entry &&
              typeof (entry as { modelId?: unknown }).modelId === 'string'
            ) {
              ids.add((entry as { modelId: string }).modelId);
            }
          }
        }
      } catch {
        // Ignore malformed legacy models_json; treat as empty.
      }
      configuredByProvider.set(row.provider_id, ids);
    }

    const candidates = db
      .query<{ provider_id: string; model_id: string; removed_at: number }, []>(
        `SELECT provider_id, model_id, MAX(updated_at) AS removed_at
         FROM provider_model
         WHERE retired = 1 AND provenance = 'user_override'
         GROUP BY provider_id, model_id`,
      )
      .all();
    const insertTombstone = db.query(
      `INSERT OR IGNORE INTO provider_removed_model (provider_id, model_id, removed_at)
       VALUES (?1, ?2, ?3)`,
    );
    for (const row of candidates) {
      const configured = configuredByProvider.get(row.provider_id);
      if (configured?.has(row.model_id)) {
        continue;
      }
      insertTombstone.run(row.provider_id, row.model_id, row.removed_at);
    }
  },
  down(db) {
    db.run(`DROP TABLE IF EXISTS provider_removed_model;`);
  },
};
