import type { Migration } from '../migrations';

/** First schema: profile-level key/value metadata. */
export const m0001Initial: Migration = {
  version: 1,
  name: 'initial',
  up(db) {
    db.run(`CREATE TABLE profile_meta (
  meta_key TEXT PRIMARY KEY,
  meta_value TEXT NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE profile_meta');
  },
};
