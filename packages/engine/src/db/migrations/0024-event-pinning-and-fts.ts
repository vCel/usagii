import type { Migration } from '../migrations';

const FTS_TEXT_FIELDS = [
  'prompt',
  'text',
  'title',
  'summary',
  'description',
  'command',
  'query',
  'path',
  'filePath',
  'content',
  'itemId',
  'label',
  'message',
] as const;

/**
 * Extracts only human-readable text fields from `payload_json` (skipping JSON keys,
 * base64 attachments, and oversized diff blobs) and caps each indexed document at 8 KiB.
 */
function ftsBodyExpr(colExpr: string): string {
  const parts = FTS_TEXT_FIELDS.map(
    (field) =>
      `CASE WHEN typeof(json_extract(${colExpr}, '$.${field}')) = 'text' THEN json_extract(${colExpr}, '$.${field}') ELSE '' END`,
  );
  return `substr(trim(${parts.join(" || ' ' || ")}), 1, 8192)`;
}

/**
 * Migration v24: Event token accounting, compaction-immune pinning (`is_pinned`, `pin_kind`),
 * `event_log_fts` FTS5 index (synced across INSERT/UPDATE/DELETE over extracted text fields)
 * for `<1 ms` `recall_thread_history` lookups, `up_to_event_id` on `compaction_checkpoints`,
 * and expanded `context_pins` kinds (`plan`, `user`, `file`, `symbol`, `message`).
 */
export const m0024EventPinningAndFts: Migration = {
  version: 24,
  name: 'event-pinning-and-fts',
  up(db) {
    db.run(
      'ALTER TABLE event_log ADD COLUMN token_count INTEGER NOT NULL DEFAULT 0 CHECK(token_count >= 0)',
    );
    db.run(
      'ALTER TABLE event_log ADD COLUMN is_estimated INTEGER NOT NULL DEFAULT 1 CHECK(is_estimated IN (0, 1))',
    );
    db.run(
      'ALTER TABLE event_log ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0 CHECK(is_pinned IN (0, 1))',
    );
    db.run('ALTER TABLE event_log ADD COLUMN pin_kind TEXT');
    db.run(
      'CREATE INDEX idx_event_log_thread_pinned ON event_log(thread_id, is_pinned) WHERE is_pinned = 1',
    );

    db.run('ALTER TABLE compaction_checkpoints ADD COLUMN up_to_event_id INTEGER');

    db.run(`CREATE VIRTUAL TABLE event_log_fts USING fts5(
      thread_id UNINDEXED,
      turn_id UNINDEXED,
      kind UNINDEXED,
      body,
      tokenize='unicode61'
    )`);
    db.run(`CREATE TRIGGER event_log_fts_ai AFTER INSERT ON event_log BEGIN
      INSERT INTO event_log_fts(rowid, thread_id, turn_id, kind, body)
      VALUES (NEW.seq, NEW.thread_id, COALESCE(NEW.turn_id, ''), NEW.kind, ${ftsBodyExpr('NEW.payload_json')});
    END`);
    db.run(`CREATE TRIGGER event_log_fts_ad AFTER DELETE ON event_log BEGIN
      DELETE FROM event_log_fts WHERE rowid = OLD.seq;
    END`);
    db.run(`CREATE TRIGGER event_log_fts_au AFTER UPDATE ON event_log BEGIN
      DELETE FROM event_log_fts WHERE rowid = OLD.seq;
      INSERT INTO event_log_fts(rowid, thread_id, turn_id, kind, body)
      VALUES (NEW.seq, NEW.thread_id, COALESCE(NEW.turn_id, ''), NEW.kind, ${ftsBodyExpr('NEW.payload_json')});
    END`);
    db.run(`INSERT INTO event_log_fts(rowid, thread_id, turn_id, kind, body)
      SELECT seq, thread_id, COALESCE(turn_id, ''), kind, ${ftsBodyExpr('payload_json')} FROM event_log`);

    // Expand context_pins CHECK constraint to accept 'plan' and 'user' alongside 'file', 'symbol', 'message'.
    db.run(`CREATE TABLE context_pins_v24 (
      thread_id TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('plan', 'user', 'file', 'symbol', 'message')),
      pin_kind TEXT CHECK(pin_kind IS NULL OR pin_kind IN ('plan', 'user', 'file', 'symbol')),
      target TEXT NOT NULL,
      token_count INTEGER NOT NULL CHECK(token_count >= 0),
      created_at INTEGER NOT NULL,
      PRIMARY KEY(thread_id, id)
    ) STRICT, WITHOUT ROWID`);
    db.run(`INSERT INTO context_pins_v24 (thread_id, id, kind, pin_kind, target, token_count, created_at)
      SELECT thread_id, id, kind,
        CASE WHEN kind IN ('file', 'symbol') THEN kind ELSE NULL END,
        target, token_count, created_at
      FROM context_pins`);
    db.run('DROP TABLE context_pins');
    db.run('ALTER TABLE context_pins_v24 RENAME TO context_pins');
  },
  down(db) {
    db.run('DROP TRIGGER IF EXISTS event_log_fts_au');
    db.run('DROP TRIGGER IF EXISTS event_log_fts_ad');
    db.run('DROP TRIGGER IF EXISTS event_log_fts_ai');
    db.run('DROP TABLE IF EXISTS event_log_fts');
    db.run('DROP INDEX IF EXISTS idx_event_log_thread_pinned');
    db.run('ALTER TABLE event_log DROP COLUMN pin_kind');
    db.run('ALTER TABLE event_log DROP COLUMN is_pinned');
    db.run('ALTER TABLE event_log DROP COLUMN is_estimated');
    db.run('ALTER TABLE event_log DROP COLUMN token_count');
    db.run('ALTER TABLE compaction_checkpoints DROP COLUMN up_to_event_id');

    db.run(`CREATE TABLE context_pins_v21 (
      thread_id TEXT NOT NULL,
      id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('file', 'symbol', 'message')),
      target TEXT NOT NULL,
      token_count INTEGER NOT NULL CHECK(token_count >= 0),
      created_at INTEGER NOT NULL,
      PRIMARY KEY(thread_id, id)
    ) STRICT, WITHOUT ROWID`);
    db.run(`INSERT INTO context_pins_v21 (thread_id, id, kind, target, token_count, created_at)
      SELECT thread_id, id,
        CASE WHEN kind IN ('file', 'symbol', 'message') THEN kind ELSE 'message' END,
        target, token_count, created_at
      FROM context_pins`);
    db.run('DROP TABLE context_pins');
    db.run('ALTER TABLE context_pins_v21 RENAME TO context_pins');
  },
};
