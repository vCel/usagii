import type { Migration } from '../migrations';

/**
 * Migration v25: singleton `subagent_settings` row persisting `allow_swarm` and
 * `max_concurrency` alongside the v23 `subagent_profiles` table (R11, A1).
 */
export const m0025SubagentSettings: Migration = {
  version: 25,
  name: 'subagent-settings',
  up(db) {
    db.run(`CREATE TABLE subagent_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  allow_swarm INTEGER NOT NULL CHECK(allow_swarm IN (0, 1)),
  max_concurrency INTEGER NOT NULL CHECK(max_concurrency BETWEEN 2 AND 4),
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS subagent_settings');
  },
};
