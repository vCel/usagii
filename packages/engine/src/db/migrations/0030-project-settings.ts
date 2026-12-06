import type { Migration } from '../migrations';

/**
 * Migration v30: `project_settings` rows keyed by the workspace root path (the thread worktree
 * root, verbatim) holding per-project preferences. v1 stores the `Stop` Auto-Verify gate
 * (`AutoVerifyConfig`) as JSON; it never stores secrets. `down` drops the table.
 */
export const m0030ProjectSettings: Migration = {
  version: 30,
  name: 'project-settings',
  up(db) {
    db.run(`CREATE TABLE project_settings (
  root_path TEXT PRIMARY KEY NOT NULL CHECK(length(root_path) BETWEEN 1 AND 1024),
  version INTEGER NOT NULL CHECK(version = 1),
  auto_verify_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS project_settings');
  },
};
