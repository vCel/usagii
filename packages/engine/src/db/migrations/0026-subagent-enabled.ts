import type { Migration } from '../migrations';

/**
 * Migration v26: rebuild the v25 `subagent_settings` singleton so it persists the single
 * `enabled` opt-in (default `0`) and allows `max_concurrency` `1..4` (v25 had `CHECK 2..4`,
 * which SQLite cannot alter in place). The removed `allow_swarm` column is dropped; an existing
 * row keeps its `max_concurrency` and starts with `enabled = 0` (subagents stay off until the
 * user turns them on).
 *
 * `down` rebuilds the v25 shape: `allow_swarm` is derived as `max_concurrency > 1` and
 * `max_concurrency` is clamped up to `2` to satisfy the v25 CHECK; `enabled` is discarded.
 */
export const m0026SubagentEnabled: Migration = {
  version: 26,
  name: 'subagent-enabled',
  up(db) {
    db.run(`CREATE TABLE subagent_settings_v26 (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
  max_concurrency INTEGER NOT NULL CHECK(max_concurrency BETWEEN 1 AND 4),
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run(`INSERT INTO subagent_settings_v26 (id, enabled, max_concurrency, updated_at)
SELECT id, 0, max_concurrency, updated_at FROM subagent_settings`);
    db.run('DROP TABLE subagent_settings');
    db.run('ALTER TABLE subagent_settings_v26 RENAME TO subagent_settings');
  },
  down(db) {
    db.run(`CREATE TABLE subagent_settings_v25 (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  allow_swarm INTEGER NOT NULL CHECK(allow_swarm IN (0, 1)),
  max_concurrency INTEGER NOT NULL CHECK(max_concurrency BETWEEN 2 AND 4),
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run(`INSERT INTO subagent_settings_v25 (id, allow_swarm, max_concurrency, updated_at)
SELECT id, CASE WHEN max_concurrency > 1 THEN 1 ELSE 0 END, MAX(2, max_concurrency), updated_at
FROM subagent_settings`);
    db.run('DROP TABLE subagent_settings');
    db.run('ALTER TABLE subagent_settings_v25 RENAME TO subagent_settings');
  },
};
