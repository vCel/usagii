import type { Migration } from '../migrations';

/** Migration v7: M4 imported project catalog (Windows + WSL roots). */
export const m0007Projects: Migration = {
  version: 7,
  name: 'projects',
  up(db) {
    db.run(`
      CREATE TABLE project (
        project_id     TEXT NOT NULL PRIMARY KEY,
        name           TEXT NOT NULL,
        root_path      TEXT NOT NULL UNIQUE,
        env_kind       TEXT NOT NULL CHECK (env_kind IN ('windows', 'wsl')),
        distro         TEXT,
        default_branch TEXT NOT NULL,
        created_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`CREATE INDEX project_updated_idx ON project (updated_at DESC);`);
  },
  down(db) {
    db.run(`DROP TABLE IF EXISTS project;`);
  },
};
