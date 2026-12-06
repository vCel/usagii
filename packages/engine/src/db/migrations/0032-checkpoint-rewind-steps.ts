import type { Database } from 'bun:sqlite';
import type { Migration } from '../migrations';

function hasColumn(db: Database, table: string, column: string): boolean {
  return db
    .query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
    .some((c) => c.name === column);
}

/**
 * Migration v32: write-ahead steps and target binding for partial `/rewind` attempts.
 *
 * - `checkpoint_rewind_attempts.target_turn_id`: the turn the user asked to rewind to (it may be a
 *   legacy-only turn before the shadow checkpoint the attempt belongs to). `NULL` for attempts
 *   opened before v32. A different target meeting an unfinished attempt is refused.
 * - `checkpoint_rewind_attempts.tree_pending = 1`: the Git tree restore was started and its
 *   outcome is not yet recorded (set before checkout, cleared with `tree_restored = 1`).
 * - `checkpoint_rewind_progress.state`: `'pending'` is written before a path's restore touches
 *   the filesystem, `'done'` once it finished (existing rows are `'done'`). A retry never replays a
 *   pending step whose outcome it cannot verify.
 * - `checkpoint_rewind_legacy_progress`: legacy (`TurnCheckpointStore`) paths, in the bound root's
 *   coordinates, a mixed shadow + legacy rewind already restored, so a retry after a restart skips
 *   them. Cleared with the attempt.
 *
 * Idempotent (columns are added only when missing, tables `IF NOT EXISTS`) because
 * `createCheckpointStore` also applies it to in-memory databases. `down` drops the legacy table
 * and the added columns.
 */
export const m0032CheckpointRewindSteps: Migration = {
  version: 32,
  name: 'checkpoint-rewind-steps',
  up(db) {
    if (!hasColumn(db, 'checkpoint_rewind_attempts', 'target_turn_id')) {
      db.run('ALTER TABLE checkpoint_rewind_attempts ADD COLUMN target_turn_id TEXT');
    }
    if (!hasColumn(db, 'checkpoint_rewind_attempts', 'tree_pending')) {
      db.run(`ALTER TABLE checkpoint_rewind_attempts ADD COLUMN tree_pending INTEGER NOT NULL
  DEFAULT 0 CHECK(tree_pending IN (0, 1))`);
    }
    if (!hasColumn(db, 'checkpoint_rewind_progress', 'state')) {
      db.run(`ALTER TABLE checkpoint_rewind_progress ADD COLUMN state TEXT NOT NULL
  DEFAULT 'done' CHECK(state IN ('pending', 'done'))`);
    }
    db.run(`CREATE TABLE IF NOT EXISTS checkpoint_rewind_legacy_progress (
  checkpoint_id TEXT NOT NULL
    REFERENCES checkpoint_rewind_attempts(checkpoint_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  PRIMARY KEY (checkpoint_id, rel_path)
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS checkpoint_rewind_legacy_progress');
    if (hasColumn(db, 'checkpoint_rewind_progress', 'state')) {
      db.run('ALTER TABLE checkpoint_rewind_progress DROP COLUMN state');
    }
    if (hasColumn(db, 'checkpoint_rewind_attempts', 'tree_pending')) {
      db.run('ALTER TABLE checkpoint_rewind_attempts DROP COLUMN tree_pending');
    }
    if (hasColumn(db, 'checkpoint_rewind_attempts', 'target_turn_id')) {
      db.run('ALTER TABLE checkpoint_rewind_attempts DROP COLUMN target_turn_id');
    }
  },
};
