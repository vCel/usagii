import type { Migration } from '../migrations';

/** Additive thread-op projections (S2.34). Strict, rebuildable, no FTS. */
export const m0005ThreadOps: Migration = {
  version: 5,
  name: 'thread-ops',
  up(db) {
    db.run(`CREATE TABLE thread_filter (
  thread_id TEXT PRIMARY KEY,
  archived_at INTEGER,
  pinned_rank INTEGER,
  filter TEXT NOT NULL CHECK(filter IN ('active','archived','pinned','all')),
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run(`CREATE TABLE message_part (
  message_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 0),
  kind TEXT NOT NULL CHECK(kind IN ('text','blob')),
  text TEXT,
  digest TEXT,
  blob_ref TEXT,
  PRIMARY KEY(message_id, ordinal)
) STRICT`);
    db.run(`CREATE TABLE blob_desc (
  digest TEXT PRIMARY KEY CHECK(length(digest) = 64),
  media_type TEXT NOT NULL,
  width INTEGER NOT NULL CHECK(width >= 0),
  height INTEGER NOT NULL CHECK(height >= 0),
  bytes INTEGER NOT NULL CHECK(bytes >= 0),
  profile TEXT NOT NULL,
  local_ref TEXT NOT NULL
) STRICT`);
    db.run(`CREATE TABLE grant (
  profile TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  principal TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('granted','revoked')),
  revision INTEGER NOT NULL CHECK(revision >= 0),
  PRIMARY KEY(profile, ref_id, principal)
) STRICT`);
    db.run(`CREATE TABLE search_doc (
  source_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('turn','checklist','attachment')),
  thread_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE search_doc');
    db.run('DROP TABLE grant');
    db.run('DROP TABLE blob_desc');
    db.run('DROP TABLE message_part');
    db.run('DROP TABLE thread_filter');
  },
};
