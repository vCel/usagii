import type { Migration } from '../migrations';

// Frozen at migration authoring time so future shared-default edits do not alter v14 history.
const INITIAL_CONTEXT_SETTINGS_JSON = JSON.stringify({
  switchReplayMode: 'lean',
  switchBudgetTokens: 12_000,
  compactionThresholdTokens: 45_000,
  compactionModel: 'off',
});

/**
 * Migration v14: Zero-Spike Context & Caching Subsystem.
 * Keeps `event_log` strictly append-only by tracking mutable reconciled turn
 * token counts in `turn_token_usage`, plus `compaction_checkpoints`,
 * `local_cache` (STRICT, WITHOUT ROWID with LRU index), and singleton `context_settings`.
 */
export const m0014ContextAndCache: Migration = {
  version: 14,
  name: 'context-and-cache',
  up(db) {
    db.run(`CREATE TABLE turn_token_usage (
  turn_id TEXT PRIMARY KEY CHECK(length(turn_id) BETWEEN 1 AND 64),
  thread_id TEXT NOT NULL CHECK(length(thread_id) BETWEEN 1 AND 64),
  input_tokens INTEGER NOT NULL DEFAULT 0 CHECK(input_tokens >= 0),
  output_tokens INTEGER NOT NULL DEFAULT 0 CHECK(output_tokens >= 0),
  cache_read_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_read_tokens >= 0),
  cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK(cache_write_tokens >= 0),
  is_estimated INTEGER NOT NULL DEFAULT 1 CHECK(is_estimated IN (0, 1)),
  provider_family TEXT,
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run(
      'CREATE INDEX idx_turn_token_usage_thread ON turn_token_usage(thread_id, updated_at DESC)',
    );

    db.run(`CREATE TABLE compaction_checkpoints (
  id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 64),
  thread_id TEXT NOT NULL CHECK(length(thread_id) BETWEEN 1 AND 64),
  up_to_turn_id TEXT NOT NULL CHECK(length(up_to_turn_id) BETWEEN 1 AND 64),
  summary_md TEXT NOT NULL,
  token_count INTEGER NOT NULL CHECK(token_count >= 0),
  source_tokens INTEGER NOT NULL DEFAULT 0 CHECK(source_tokens >= 0),
  model_used TEXT,
  created_at INTEGER NOT NULL
) STRICT`);
    db.run(
      'CREATE INDEX idx_compaction_checkpoints_thread ON compaction_checkpoints(thread_id, created_at DESC)',
    );

    db.run(`CREATE TABLE local_cache (
  cache_key TEXT PRIMARY KEY,
  namespace TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK(json_valid(value_json)),
  tokens_saved INTEGER NOT NULL DEFAULT 0 CHECK(tokens_saved >= 0),
  expires_at INTEGER,
  last_accessed_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID`);
    db.run('CREATE INDEX idx_local_cache_lru ON local_cache(last_accessed_at ASC)');
    db.run('CREATE INDEX idx_local_cache_ns ON local_cache(namespace)');

    db.run(`CREATE TABLE context_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  settings_json TEXT NOT NULL CHECK(json_valid(settings_json)),
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run('INSERT INTO context_settings (id, settings_json, updated_at) VALUES (1, ?1, 0)', [
      INITIAL_CONTEXT_SETTINGS_JSON,
    ]);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS context_settings');
    db.run('DROP INDEX IF EXISTS idx_local_cache_ns');
    db.run('DROP INDEX IF EXISTS idx_local_cache_lru');
    db.run('DROP TABLE IF EXISTS local_cache');
    db.run('DROP INDEX IF EXISTS idx_compaction_checkpoints_thread');
    db.run('DROP TABLE IF EXISTS compaction_checkpoints');
    db.run('DROP INDEX IF EXISTS idx_turn_token_usage_thread');
    db.run('DROP TABLE IF EXISTS turn_token_usage');
  },
};
