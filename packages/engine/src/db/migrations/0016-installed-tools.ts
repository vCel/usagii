import type { Migration } from '../migrations';

/**
 * Migration v16: Optional lazy-installed tool metadata (`installed_tools`).
 * Tracks tools such as `playwright-core` installed under `%LOCALAPPDATA%\uraura\tools\`
 * without bundling them into the compiled sidecar or probing on app startup.
 */
export const m0016InstalledTools: Migration = {
  version: 16,
  name: 'installed-tools',
  up(db) {
    db.run(`CREATE TABLE installed_tools (
  tool_id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  install_dir TEXT NOT NULL,
  entry_path TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('not_installed', 'installing', 'ready', 'error')),
  size_estimate_mb REAL NOT NULL DEFAULT 0,
  installed_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  error_message TEXT
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS installed_tools');
  },
};
