import type { Migration } from '../migrations';

/**
 * Migration v22: durable mid-stream follow-ups (`queued_followups`).
 * Mirrors `TurnQueue` `'queue'` items so queued prompts survive an engine restart. `'steer'` notes
 * are bound to the running turn and are intentionally not persisted.
 */
export const m0022QueuedFollowups: Migration = {
  version: 22,
  name: 'queued-followups',
  up(db) {
    db.run(`CREATE TABLE queued_followups (
  item_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT`);
    db.run('CREATE INDEX queued_followups_thread ON queued_followups (thread_id, created_at)');
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS queued_followups');
  },
};
