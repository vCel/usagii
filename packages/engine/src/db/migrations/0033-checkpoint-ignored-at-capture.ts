import type { Database } from 'bun:sqlite';
import type { Migration } from '../migrations';

function hasColumn(db: Database, table: string, column: string): boolean {
  return db
    .query<{ name: string }, []>(`SELECT name FROM pragma_table_info('${table}')`)
    .all()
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
 *
 * Idempotent (the column is added only when missing) because `createCheckpointStore` also applies
 * it to in-memory databases. `down` drops the column.
 */
export const m0033CheckpointIgnoredAtCapture: Migration = {
  version: 33,
  name: 'checkpoint-ignored-at-capture',
  up(db) {
    if (!hasColumn(db, 'turn_checkpoints', 'ignored_paths_json')) {
      db.run('ALTER TABLE turn_checkpoints ADD COLUMN ignored_paths_json TEXT');
    }
  },
  down(db) {
    if (hasColumn(db, 'turn_checkpoints', 'ignored_paths_json')) {
      db.run('ALTER TABLE turn_checkpoints DROP COLUMN ignored_paths_json');
    }
  },
};
