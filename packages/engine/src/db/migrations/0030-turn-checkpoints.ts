import type { Migration } from '../migrations';

/**
 * Migration v30: per-turn shadow checkpoints for `/rewind` and AST-scoped symbol rollback.
 *
 * - `turn_checkpoints`: one row per mutating `(thread_id, turn_id)` (unique index). `kind = 'git'`
 *   rows pin a shadow commit (`git stash create`, else `HEAD`) under `git_ref`
 *   (`refs/usagii-checkpoints/<threadId>/<turnId>`); `kind = 'blobs'` rows (non-Git roots) rely on
 *   `checkpoint_file_blobs` only. `untracked_complete = 1` means every untracked, non-ignored file
 *   present at capture time has a blob, so a rewind may delete untracked files created later.
 *   `rewound_at` / `rewound_by_turn_id` mark checkpoints undone by a later rewind.
 * - `checkpoint_file_blobs`: pre-edit bytes keyed by `(checkpoint_id, rel_path)` (first touch wins).
 *   `source = 'untracked'` rows are the capture-time untracked set (Git roots); `'touched'` rows are
 *   first-touch pre-edit snapshots of individual writes (`existed = 0` means the turn created it).
 *
 * `down` drops both tables.
 */
export const m0030TurnCheckpoints: Migration = {
  version: 30,
  name: 'turn-checkpoints',
  up(db) {
    db.run(`CREATE TABLE turn_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  worktree_root TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('git', 'blobs')),
  git_ref TEXT,
  tree_oid TEXT,
  head_oid TEXT,
  untracked_complete INTEGER NOT NULL DEFAULT 0 CHECK(untracked_complete IN (0, 1)),
  created_at INTEGER NOT NULL,
  rewound_at INTEGER,
  rewound_by_turn_id TEXT
) STRICT`);
    db.run(
      'CREATE UNIQUE INDEX turn_checkpoints_thread_turn ON turn_checkpoints(thread_id, turn_id)',
    );
    db.run(
      'CREATE INDEX turn_checkpoints_thread_created ON turn_checkpoints(thread_id, created_at)',
    );
    db.run(`CREATE TABLE checkpoint_file_blobs (
  checkpoint_id TEXT NOT NULL REFERENCES turn_checkpoints(checkpoint_id) ON DELETE CASCADE,
  rel_path TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('untracked', 'touched')),
  existed INTEGER NOT NULL CHECK(existed IN (0, 1)),
  sha256 TEXT,
  byte_length INTEGER,
  content BLOB,
  captured_at INTEGER NOT NULL,
  PRIMARY KEY (checkpoint_id, rel_path)
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS checkpoint_file_blobs');
    db.run('DROP TABLE IF EXISTS turn_checkpoints');
  },
};
