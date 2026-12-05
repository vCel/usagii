import type { Migration } from '../migrations';

/** Append-only profile events and idempotent command results. */
export const m0003EventJournal: Migration = {
  version: 3,
  name: 'event-journal',
  up(db) {
    db.run(`CREATE TABLE event_log (
  seq INTEGER PRIMARY KEY CHECK(seq > 0),
  event_id TEXT NOT NULL UNIQUE,
  thread_id TEXT NOT NULL,
  turn_id TEXT,
  thread_rev INTEGER NOT NULL CHECK(thread_rev > 0),
  kind TEXT NOT NULL,
  payload_v INTEGER NOT NULL CHECK(payload_v = 1),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  actor_id TEXT NOT NULL,
  preset_id TEXT NOT NULL,
  preset_version INTEGER NOT NULL CHECK(preset_version > 0),
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(thread_id, thread_rev),
  UNIQUE(thread_id, idempotency_key)
) STRICT`);
    db.run(`CREATE TRIGGER event_log_contiguous_revision
BEFORE INSERT ON event_log
WHEN NEW.thread_rev != 1 + COALESCE(
  (SELECT MAX(thread_rev) FROM event_log WHERE thread_id = NEW.thread_id), 0
)
BEGIN
  SELECT RAISE(ABORT, 'event revision must be contiguous');
END`);
    db.run(`CREATE TRIGGER event_log_no_update
BEFORE UPDATE ON event_log
BEGIN
  SELECT RAISE(ABORT, 'event log is append-only');
END`);
    db.run(`CREATE TRIGGER event_log_no_delete
BEFORE DELETE ON event_log
BEGIN
  SELECT RAISE(ABORT, 'event log is append-only');
END`);
    db.run(`CREATE TABLE command_receipt (
  principal_id TEXT NOT NULL,
  cmd_id TEXT NOT NULL,
  request_digest TEXT NOT NULL CHECK(length(request_digest) = 64),
  first_seq INTEGER NOT NULL REFERENCES event_log(seq) CHECK(first_seq > 0),
  last_seq INTEGER NOT NULL REFERENCES event_log(seq) CHECK(last_seq >= first_seq),
  PRIMARY KEY(principal_id, cmd_id)
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE command_receipt');
    db.run('DROP TABLE event_log');
  },
};
