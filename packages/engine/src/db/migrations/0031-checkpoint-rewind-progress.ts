import type { Migration } from '../migrations';

/**
 * Migration v31: durable progress for partial `/rewind` attempts.
 *
 * - `checkpoint_rewind_attempts`: one row per target checkpoint whose rewind has started but not
 *   completed. Written before the first filesystem write of an attempt. `downstream_json` is the
 *   JSON array of the checkpoint ids (target and later same-worktree, not-yet-rewound) the first
 *   attempt covered; a retry that sees any other downstream checkpoint refuses
 *   (`downstream_changed`). `tree_restored = 1` once the Git tree restore finished.
 * - `checkpoint_rewind_progress`: paths (`/`-separated, relative to the checkpoint root) whose
 *   blob restore/removal finished, so a retry after a restart never replays a completed write.
 *
 * Both are cleared when the rewind completes (`markRewound`) or the checkpoint is deleted.
 * The DDL is idempotent (`IF NOT EXISTS`) because `createCheckpointStore` also applies it to
 * in-memory databases built from the v30 DDL alone. `down` drops both tables.
 */
export const m0031CheckpointRewindProgress: Migration = {
  version: 31,
  name: 'checkpoint-rewind-progress',
  up(db) {
    db.run(`CREATE TABLE IF NOT EXISTS checkpoint_rewind_attempts (
  checkpoint_id TEXT PRIMARY KEY REFERENCES turn_checkpoints(checkpoint_id) ON DELETE CASCADE,
  downstream_json TEXT NOT NULL,
  tree_restored INTEGER NOT NULL DEFAULT 0 CHECK(tree_restored IN (0, 1)),
  started_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run(`CREATE TABLE IF NOT EXISTS checkpoint_rewind_progress (
  checkpoint_id TEXT NOT NULL
    REFERENCES checkpoint_rewind_attempts(checkpoint_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (checkpoint_id, rel_path)
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS checkpoint_rewind_progress');
    db.run('DROP TABLE IF EXISTS checkpoint_rewind_attempts');
  },
};
