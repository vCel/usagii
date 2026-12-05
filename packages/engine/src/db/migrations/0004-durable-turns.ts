import type { Migration } from '../migrations';

/**
 * Additive durable-turn projections (Phase 2). Strict, rebuildable tables with
 * no FTS. Migration 0003, its events and its receipt identities are untouched;
 * existing v3 journal rows and receipts remain byte-identical.
 */
export const m0004DurableTurns: Migration = {
  version: 4,
  name: 'durable-turns',
  up(db) {
    db.run(`CREATE TABLE thread (
  thread_id TEXT PRIMARY KEY CHECK(length(thread_id) BETWEEN 1 AND 64),
  owner_id TEXT NOT NULL CHECK(length(owner_id) BETWEEN 1 AND 64),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 256),
  revision INTEGER NOT NULL CHECK(revision > 0),
  updated_at INTEGER NOT NULL CHECK(updated_at > 0),
  project TEXT NOT NULL CHECK(project = 'default')
) STRICT`);
    db.run(`CREATE TABLE turn (
  turn_id TEXT PRIMARY KEY CHECK(length(turn_id) BETWEEN 1 AND 64),
  thread_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL CHECK(ordinal >= 1),
  status TEXT NOT NULL CHECK(status IN ('open', 'completed', 'stopped')),
  needs_review INTEGER NOT NULL CHECK(needs_review IN (0, 1)),
  committed_byte_end INTEGER NOT NULL CHECK(committed_byte_end >= 0),
  UNIQUE(thread_id, ordinal)
) STRICT`);
    db.run(`CREATE TABLE checklist_item (
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  item_id TEXT NOT NULL CHECK(length(item_id) BETWEEN 1 AND 64),
  checked INTEGER NOT NULL CHECK(checked IN (0, 1)),
  revision INTEGER NOT NULL CHECK(revision >= 0),
  PRIMARY KEY(thread_id, turn_id, item_id)
) STRICT`);
    db.run(`CREATE TRIGGER turn_one_open
  BEFORE INSERT ON turn
  WHEN NEW.status = 'open' AND EXISTS (
    SELECT 1 FROM turn WHERE thread_id = NEW.thread_id AND status = 'open'
  )
  BEGIN
    SELECT RAISE(ABORT, 'only one open turn per thread');
  END`);
    db.run(`CREATE TRIGGER turn_one_open_update
  BEFORE UPDATE OF status ON turn
  WHEN NEW.status = 'open' AND EXISTS (
    SELECT 1 FROM turn WHERE thread_id = NEW.thread_id AND status = 'open' AND turn_id != NEW.turn_id
  )
  BEGIN
    SELECT RAISE(ABORT, 'only one open turn per thread');
  END`);
  },
  down(db) {
    db.run('DROP TRIGGER IF EXISTS turn_one_open_update');
    db.run('DROP TRIGGER IF EXISTS turn_one_open');
    db.run('DROP TABLE checklist_item');
    db.run('DROP TABLE turn');
    db.run('DROP TABLE thread');
  },
};
