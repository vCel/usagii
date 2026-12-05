import type { Migration } from '../migrations';

/**
 * Migration v15: AHP upstream per-session event log. Sequences are allocated per session and
 * travel on the wire as unsigned decimal strings; zero is only a replay cursor sentinel, so
 * storage rejects non-positive values.
 */
export const m0015AhpSequences: Migration = {
  version: 15,
  name: 'ahp-sequences',
  up(db) {
    db.run(`CREATE TABLE ahp_event_log (
  session_id TEXT NOT NULL,
  server_seq INTEGER NOT NULL CHECK(server_seq > 0),
  thread_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(session_id, server_seq)
) STRICT`);
    db.run(
      'CREATE INDEX idx_ahp_event_log_session_thread ON ahp_event_log(session_id, thread_id, server_seq)',
    );
  },
  down(db) {
    db.run('DROP INDEX IF EXISTS idx_ahp_event_log_session_thread');
    db.run('DROP TABLE IF EXISTS ahp_event_log');
  },
};
