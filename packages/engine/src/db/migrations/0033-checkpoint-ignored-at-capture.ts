import type { Database } from 'bun:sqlite';
import type { Migration } from '../migrations';

function hasColumn(db: Database, table: string, column: string): boolean {
  return db
    .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?1)')
    .all(table)
    .some((c) => c.name === column);
}

/**
 * Migration v33: capture-time evidence of ignored files for Git checkpoints.
 *
 * - `turn_checkpoints.ignored_paths_json`: JSON array of the paths that existed on disk but were
 *   ignored when the checkpoint was taken (`git ls-files --others --ignored --exclude-standard
 *   --directory`; an ignored directory is one `dir/` entry). `NULL` means no listing was recorded
 *   (rows written before v33, `blobs` checkpoints, or a failed/oversized listing). Together with the
 *   shadow tree and the untracked blobs it lets a rewind tell a path that was absent at capture
 *   from one that was present but ignored, independent of ignore rules the rewound turns changed.
 * - `checkpoint_rewind_legacy_progress.state`: `'pending'` is written before a mixed rewind's
 *   legacy restore touches the file, `'done'` after (existing rows are `'done'`), so a retry after a
 *   stop verifies an interrupted step instead of replaying or skipping it blindly.
 * - `checkpoint_ref_intents`: write-ahead record of a `refs/usagii-checkpoints/…` ref this engine
 *   is about to pin (capture) or delete (discard). Written before the ref changes and removed once
 *   a `turn_checkpoints` row owns the ref or the ref is gone, so a ref left behind by a stop or a
 *   failed insert / delete is found and deleted on the next start instead of pinning a snapshot of
 *   uncommitted contents that no row owns.
 *
 * Idempotent (column added only when missing, table `IF NOT EXISTS`) because
 * `createCheckpointStore` also applies it to in-memory databases. `down` drops them, and is
 * refused (before any DDL) while a pending legacy step or a ref intent remains: v32 can represent
 * neither, so dropping them would mark the step done or orphan an unowned checkpoint ref.
 */
export const m0033CheckpointIgnoredAtCapture: Migration = {
  version: 33,
  name: 'checkpoint-ignored-at-capture',
  up(db) {
    if (!hasColumn(db, 'turn_checkpoints', 'ignored_paths_json')) {
      db.run('ALTER TABLE turn_checkpoints ADD COLUMN ignored_paths_json TEXT');
    }
    if (!hasColumn(db, 'checkpoint_rewind_legacy_progress', 'state')) {
      db.run(`ALTER TABLE checkpoint_rewind_legacy_progress ADD COLUMN state TEXT NOT NULL
  DEFAULT 'done' CHECK(state IN ('pending', 'done'))`);
    }
    db.run(`CREATE TABLE IF NOT EXISTS checkpoint_ref_intents (
  git_ref TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  worktree_root TEXT NOT NULL,
  tree_oid TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    // v32 cannot represent a pending legacy step: dropping `state` would turn it into a completed
    // path a retry skips. Refuse before any DDL while one is open.
    if (hasColumn(db, 'checkpoint_rewind_legacy_progress', 'state')) {
      const pending =
        db
          .query<{ n: number }, []>(
            `SELECT COUNT(*) AS n FROM checkpoint_rewind_legacy_progress WHERE state = 'pending'`,
          )
          .get()?.n ?? 0;
      if (pending > 0) {
        throw new Error(
          'migration 33 rollback refused: an unfinished rewind attempt holds a pending legacy step; finish or reset it first',
        );
      }
    }
    // A remaining ref intent is the only record of a pinned `refs/usagii-checkpoints/…` snapshot
    // that no row owns (an interrupted capture, or a discard whose ref delete failed); v32 has no
    // table to keep it in and never reconciles, so dropping it would orphan the ref for good.
    // Rollback is refused while any remain; starting the engine (first capture) reconciles them.
    const intentsTable = db
      .query<{ one: number }, []>(
        "SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'checkpoint_ref_intents'",
      )
      .get();
    const intents = intentsTable
      ? (db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM checkpoint_ref_intents').get()?.n ??
        0)
      : 0;
    if (intents > 0) {
      throw new Error(
        'migration 33 rollback refused: checkpoint ref intents remain (unowned refs to clean up); start the engine once to reconcile them first',
      );
    }
    if (hasColumn(db, 'checkpoint_rewind_legacy_progress', 'state')) {
      db.run('ALTER TABLE checkpoint_rewind_legacy_progress DROP COLUMN state');
    }
    db.run('DROP TABLE IF EXISTS checkpoint_ref_intents');
    if (hasColumn(db, 'turn_checkpoints', 'ignored_paths_json')) {
      db.run('ALTER TABLE turn_checkpoints DROP COLUMN ignored_paths_json');
    }
  },
};
