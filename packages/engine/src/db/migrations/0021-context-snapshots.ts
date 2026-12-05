import type { Migration } from '../migrations';

export const m0021ContextSnapshots: Migration = {
  version: 21,
  name: 'context-snapshots',
  up(db) {
    db.run(`CREATE TABLE context_pins (
      thread_id TEXT NOT NULL, id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('file', 'symbol', 'message')),
      target TEXT NOT NULL, token_count INTEGER NOT NULL CHECK(token_count >= 0),
      created_at INTEGER NOT NULL, PRIMARY KEY(thread_id, id)
    ) STRICT, WITHOUT ROWID`);
    db.run(`CREATE TABLE context_snapshots (
      thread_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
      PRIMARY KEY(thread_id, turn_id)
    ) STRICT, WITHOUT ROWID`);
  },
  down(db) {
    db.run('DROP TABLE context_snapshots');
    db.run('DROP TABLE context_pins');
  },
};
