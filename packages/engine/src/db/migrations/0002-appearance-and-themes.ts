import type { Migration } from '../migrations';

// Frozen at migration authoring time so future shared-default edits do not alter v2 history.
const INITIAL_APPEARANCE_SETTINGS_JSON = JSON.stringify({
  mode: 'system',
  lightSlot: 'uraura-warm-light',
  darkSlot: 'uraura-dark',
  reduceMotion: 'system',
  highContrast: 'system',
  reduceTransparency: false,
});

/** Second schema: singleton appearance settings and validated theme snapshots. */
export const m0002AppearanceAndThemes: Migration = {
  version: 2,
  name: 'appearance-and-themes',
  up(db) {
    db.run(`CREATE TABLE appearance_settings (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  settings_json TEXT NOT NULL CHECK(json_valid(settings_json))
) STRICT`);
    db.run('INSERT INTO appearance_settings (id, settings_json) VALUES (1, ?1)', [
      INITIAL_APPEARANCE_SETTINGS_JSON,
    ]);
    db.run(`CREATE TABLE theme_snapshots (
  theme_id TEXT PRIMARY KEY,
  source_path TEXT NOT NULL,
  source_app TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest) = 64),
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json))
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE theme_snapshots');
    db.run('DROP TABLE appearance_settings');
  },
};
