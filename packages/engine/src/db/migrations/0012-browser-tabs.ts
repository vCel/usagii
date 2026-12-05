import type { Migration } from '../migrations';

/** Migration v12: M11 per-project browser preview tab persistence. */
export const m0012BrowserTabs: Migration = {
  version: 12,
  name: 'browser_tabs',
  up(db) {
    db.run(`
      CREATE TABLE browser_tab_state (
        project_id TEXT NOT NULL PRIMARY KEY,
        state_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`CREATE INDEX browser_tab_state_updated_idx ON browser_tab_state (updated_at DESC);`);
  },
  down(db) {
    db.run(`DROP INDEX IF EXISTS browser_tab_state_updated_idx;`);
    db.run(`DROP TABLE IF EXISTS browser_tab_state;`);
  },
};
