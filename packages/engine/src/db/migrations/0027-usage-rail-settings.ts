import type { Migration } from '../migrations';

/**
 * Migration v27: singleton `usage_rail_settings` row holding the user's activity-rail usage meter
 * preferences (`UsageRailSettings`: meter `order` and `hidden` id lists as JSON arrays). It stores
 * preferences only, never provider quota values. `down` drops the table.
 */
export const m0027UsageRailSettings: Migration = {
  version: 27,
  name: 'usage-rail-settings',
  up(db) {
    db.run(`CREATE TABLE usage_rail_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  version INTEGER NOT NULL CHECK(version = 1),
  order_json TEXT NOT NULL,
  hidden_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS usage_rail_settings');
  },
};
