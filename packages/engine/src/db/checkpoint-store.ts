import type { Database } from 'bun:sqlite';
import type { CheckpointKind } from '@usagii/shared';
import { DbError } from './errors';
import { m0031CheckpointRewindProgress } from './migrations/0031-checkpoint-rewind-progress';
import { m0032CheckpointRewindSteps } from './migrations/0032-checkpoint-rewind-steps';
import { m0033CheckpointIgnoredAtCapture } from './migrations/0033-checkpoint-ignored-at-capture';
import type { SqliteWorkerClient } from './worker-client';

/** One `turn_checkpoints` row (engine-local: carries the absolute `worktreeRoot`). */
export interface CheckpointRecord {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly kind: CheckpointKind;
  readonly gitRef: string | null;
  readonly treeOid: string | null;
  readonly headOid: string | null;
  readonly untrackedComplete: boolean;
  readonly createdAt: number;
  readonly rewoundAt: number | null;
  readonly rewoundByTurnId: string | null;
  readonly blobCount: number;
}

export type CheckpointBlobSource = 'untracked' | 'touched';

/** Pre-edit bytes for one file; `existed: false` (no content) means the turn created the file. */
export interface CheckpointBlobInput {
  readonly relPath: string;
  readonly source: CheckpointBlobSource;
  readonly existed: boolean;
  readonly sha256: string | null;
  readonly content: Uint8Array | null;
}

export interface CheckpointBlobRecord extends CheckpointBlobInput {
  readonly byteLength: number | null;
  readonly capturedAt: number;
}

export interface InsertCheckpointInput {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly kind: CheckpointKind;
  readonly gitRef: string | null;
  readonly treeOid: string | null;
  readonly headOid: string | null;
  readonly untrackedComplete: boolean;
  readonly blobs: readonly CheckpointBlobInput[];
  /**
   * Paths that existed but were ignored at capture (`dir/` for an ignored directory), v33; omit or
   * `null` when no listing was recorded. Read back with `getCheckpointIgnoredPaths`.
   */
  readonly ignoredPaths?: readonly string[] | null;
}

/** Durable state of a started, not-yet-completed rewind of one target checkpoint (v31, v32). */
export interface RewindProgressRecord {
  readonly checkpointId: string;
  /** Checkpoint ids (target + later same-worktree, not-yet-rewound) the first attempt covered. */
  readonly downstreamCheckpointIds: readonly string[];
  /** The turn the attempt rewinds to (v32); `null` for attempts opened before v32. */
  readonly targetTurnId: string | null;
  readonly treeRestored: boolean;
  /** The Git tree restore started and its outcome was never recorded (v32). */
  readonly treePending: boolean;
  /** Paths whose blob restore/removal finished, sorted. */
  readonly completedPaths: readonly string[];
  /** Paths whose blob restore started and whose outcome was never recorded, sorted (v32). */
  readonly pendingPaths: readonly string[];
  /**
   * Legacy-store paths a mixed rewind already restored, sorted, in the shadow checkpoint root's
   * coordinates (so a thread rebound to another folder never matches them).
   */
  readonly legacyCompletedPaths: readonly string[];
  /** Legacy paths (shadow coordinates) whose restore started and was never recorded (v33). */
  readonly legacyPendingPaths: readonly string[];
  readonly startedAt: number;
}

/** Synchronous SQLite store for `turn_checkpoints` / `checkpoint_file_blobs` (runs in the worker). */
export interface CheckpointStore {
  getCheckpoint(input: {
    readonly threadId: string;
    readonly turnId: string;
  }): CheckpointRecord | null;
  /** Inserts the checkpoint and its blobs atomically; an existing `(threadId, turnId)` wins. */
  insertCheckpoint(input: InsertCheckpointInput): {
    readonly record: CheckpointRecord;
    readonly created: boolean;
  };
  /** Adds blobs (first touch per `relPath` wins); returns how many were new. */
  putBlobs(input: {
    readonly checkpointId: string;
    readonly blobs: readonly CheckpointBlobInput[];
  }): number;
  hasBlob(input: { readonly checkpointId: string; readonly relPath: string }): boolean;
  /**
   * The capture-time ignored-and-present listing of `checkpointId` (v33), sorted; `null` when none
   * was recorded or the checkpoint does not exist.
   */
  getCheckpointIgnoredPaths(input: { readonly checkpointId: string }): string[] | null;
  listBlobs(input: { readonly checkpointId: string }): CheckpointBlobRecord[];
  /** Oldest first. */
  listCheckpoints(input: { readonly threadId: string }): CheckpointRecord[];
  markRewound(input: {
    readonly checkpointIds: readonly string[];
    readonly rewoundByTurnId: string;
  }): number;
  /** The persisted partial-rewind state of `checkpointId`, or `null` when no attempt is open. */
  getRewindProgress(input: { readonly checkpointId: string }): RewindProgressRecord | null;
  /**
   * Opens a rewind attempt (before its first write). An existing attempt wins and is returned
   * unchanged, so the recorded downstream set and target turn are always the first attempt's.
   */
  beginRewindAttempt(input: {
    readonly checkpointId: string;
    readonly downstreamCheckpointIds: readonly string[];
    readonly targetTurnId?: string;
  }): RewindProgressRecord;
  /**
   * Marks the open attempt's Git tree restore as started (`pending: true`, before checkout) or as
   * not performed after all (`pending: false`, nothing was written).
   */
  markRewindTreePending(input: {
    readonly checkpointId: string;
    readonly pending: boolean;
  }): number;
  /** Records that the Git tree restore of the open attempt finished (clears `treePending`). */
  markRewindTreeRestored(input: { readonly checkpointId: string }): number;
  /**
   * `pending: true` records blob paths of the open attempt as started (before the filesystem is
   * touched; a finished path stays finished); `pending: false` drops pending marks of paths whose
   * restore was skipped without writing. Returns how many rows changed.
   */
  markRewindPathsPending(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
    readonly pending: boolean;
  }): number;
  /** Records finished blob paths of the open attempt; returns how many were new or were pending. */
  markRewindPathsCompleted(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Write-ahead: legacy paths of the open attempt about to be restored (never downgrades done). */
  markRewindLegacyPathsPending(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Drops pending legacy steps whose restore was skipped without touching the file. */
  clearRewindLegacyPathsPending(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Records legacy-store paths of the open attempt a mixed rewind restored; returns new rows. */
  markRewindLegacyPathsCompleted(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Drops the attempt and its path progress; returns 1 when an attempt existed. */
  clearRewindProgress(input: { readonly checkpointId: string }): number;
  /** Deletes the checkpoint row, its blobs and any rewind progress; `true` when a row existed. */
  deleteCheckpoint(input: { readonly checkpointId: string }): boolean;
  /** Write-ahead record of a checkpoint ref about to be pinned or deleted (replaces by ref). */
  recordRefIntent(input: CheckpointRefIntent): void;
  /** All recorded ref intents, oldest first. */
  listRefIntents(): CheckpointRefIntent[];
  /** Drops the intent for `gitRef`; returns the number of rows removed. */
  deleteRefIntent(input: { readonly gitRef: string }): number;
  /** Unfinished rewind attempts joined with their owning checkpoint's thread and worktree root. */
  listOpenRewindAttempts(): OpenRewindAttempt[];
}

/** An unfinished rewind attempt persisted in `checkpoint_rewind_attempts`. */
export interface OpenRewindAttempt {
  readonly checkpointId: string;
  readonly threadId: string;
  readonly worktreeRoot: string;
  readonly targetTurnId: string | null;
  readonly startedAt: number;
}

/** A `refs/usagii-checkpoints/…` ref the engine is pinning or deleting (v33 `checkpoint_ref_intents`). */
export interface CheckpointRefIntent {
  readonly gitRef: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly worktreeRoot: string;
  readonly treeOid: string;
}

/** Promise view of {@link CheckpointStore}, used by `CheckpointManager`. */
export type AsyncCheckpointStore = {
  [K in keyof CheckpointStore]: (
    ...args: Parameters<CheckpointStore[K]>
  ) => Promise<ReturnType<CheckpointStore[K]>>;
};

interface CheckpointRow {
  checkpoint_id: string;
  thread_id: string;
  turn_id: string;
  worktree_root: string;
  kind: string;
  git_ref: string | null;
  tree_oid: string | null;
  head_oid: string | null;
  untracked_complete: number;
  created_at: number;
  rewound_at: number | null;
  rewound_by_turn_id: string | null;
  blob_count: number;
}

interface BlobRow {
  rel_path: string;
  source: string;
  existed: number;
  sha256: string | null;
  byte_length: number | null;
  content: Uint8Array | null;
  captured_at: number;
}

const SELECT_CHECKPOINT = `SELECT c.checkpoint_id, c.thread_id, c.turn_id, c.worktree_root, c.kind, c.git_ref,
  c.tree_oid, c.head_oid, c.untracked_complete, c.created_at, c.rewound_at, c.rewound_by_turn_id,
  (SELECT count(*) FROM checkpoint_file_blobs b WHERE b.checkpoint_id = c.checkpoint_id) AS blob_count
FROM turn_checkpoints c`;

function toRecord(row: CheckpointRow): CheckpointRecord {
  if (row.kind !== 'git' && row.kind !== 'blobs') {
    throw new DbError('malformed', 'invalid checkpoint kind');
  }
  return {
    checkpointId: row.checkpoint_id,
    threadId: row.thread_id,
    turnId: row.turn_id,
    worktreeRoot: row.worktree_root,
    kind: row.kind,
    gitRef: row.git_ref,
    treeOid: row.tree_oid,
    headOid: row.head_oid,
    untrackedComplete: row.untracked_complete === 1,
    createdAt: row.created_at,
    rewoundAt: row.rewound_at,
    rewoundByTurnId: row.rewound_by_turn_id,
    blobCount: row.blob_count,
  };
}

function validateBlob(blob: CheckpointBlobInput): void {
  if (!blob.relPath || blob.relPath.length > 4096) {
    throw new DbError('malformed', 'invalid checkpoint blob path');
  }
  if (blob.existed !== (blob.content !== null)) {
    throw new DbError('malformed', 'checkpoint blob content must match existed');
  }
}

/**
 * @primitive CheckpointStore (`createCheckpointStore`, `createWorkerCheckpointStore`)
 * @invariants
 * - `turn_checkpoints` has at most one row per `(thread_id, turn_id)`: `insertCheckpoint` is
 *   `INSERT OR IGNORE` + read-back, so concurrent first-mutation races keep the first snapshot.
 * - `checkpoint_file_blobs` keeps the first pre-edit bytes per `(checkpoint_id, rel_path)`; later
 *   writes in the same turn never overwrite them.
 * - A checkpoint and its initial blobs are written in one transaction; blob content is present
 *   exactly when `existed` is true.
 * - Ordering is `created_at, rowid` (insertion order breaks ties). No method returns file content
 *   except `listBlobs`, which only the engine-local `CheckpointManager` calls.
 * - Partial-rewind progress (v31 `checkpoint_rewind_attempts` / `checkpoint_rewind_progress`, v32
 *   step state + `checkpoint_rewind_legacy_progress`) is durable: `beginRewindAttempt` keeps the
 *   first attempt's downstream set and target turn (`INSERT OR IGNORE`); the tree step and each
 *   path are recorded `pending` before the filesystem is touched and `done` after
 *   (`markRewindTree*`, `markRewindPaths*`; a done path never reverts to pending); path / legacy
 *   path progress is only recorded while an attempt is open; and `markRewound` /
 *   `clearRewindProgress` / `deleteCheckpoint` drop all of it in the same transaction.
 * - The capture-time ignored-and-present listing (v33 `ignored_paths_json`) is written with the
 *   row and never changed; `getCheckpointIgnoredPaths` returns it, or `null` when none was recorded.
 * - Legacy progress (v33 `state`) is write-ahead like path progress: `pending` before the file is
 *   touched, `done` after (never downgraded); paths are in the shadow root's coordinates.
 * - `checkpoint_ref_intents` (v33) names every checkpoint ref being pinned or deleted until a row
 *   owns it or it is gone; `CheckpointManager.reconcileRefIntents` replays leftovers.
 * - `deleteCheckpoint` removes the row, its blobs and its progress atomically (used only to discard
 *   a checkpoint no mutation was released against).
 * @consumers `sqlite-worker.ts` (`checkpointOp`), `createWorkerCheckpointStore`,
 *   `CheckpointManager`, `packages/engine/test/checkpoints-worktrees.test.ts`
 */
export function createCheckpointStore(db: Database, now: () => number = Date.now): CheckpointStore {
  // Worker databases are fully migrated before the store is built. In-memory doubles created from
  // the v30 DDL alone (e.g. `DurableChatService`'s fallback) get the idempotent v31 tables here.
  const hasProgressTables = db
    .query<{ one: number }, []>(
      "SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'checkpoint_rewind_progress'",
    )
    .get();
  if (!hasProgressTables) m0031CheckpointRewindProgress.up(db);
  // Same for the v32 step columns / legacy progress table (idempotent).
  const hasLegacyProgress = db
    .query<{ one: number }, []>(
      "SELECT 1 AS one FROM sqlite_master WHERE type = 'table' AND name = 'checkpoint_rewind_legacy_progress'",
    )
    .get();
  if (!hasLegacyProgress) m0032CheckpointRewindSteps.up(db);
  // And the v33 capture-time ignored listing column (idempotent).
  m0033CheckpointIgnoredAtCapture.up(db);
  const byTurn = db.query<CheckpointRow, [string, string]>(
    `${SELECT_CHECKPOINT} WHERE c.thread_id = ?1 AND c.turn_id = ?2`,
  );
  const byThread = db.query<CheckpointRow, [string]>(
    `${SELECT_CHECKPOINT} WHERE c.thread_id = ?1 ORDER BY c.created_at, c.rowid`,
  );
  const insertRow = db.query<
    never,
    [
      string,
      string,
      string,
      string,
      string,
      string | null,
      string | null,
      string | null,
      number,
      number,
      string | null,
    ]
  >(
    `INSERT OR IGNORE INTO turn_checkpoints (checkpoint_id, thread_id, turn_id, worktree_root, kind,
  git_ref, tree_oid, head_oid, untracked_complete, created_at, ignored_paths_json)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
  );
  const ignoredPathsStmt = db.query<{ ignored_paths_json: string | null }, [string]>(
    'SELECT ignored_paths_json FROM turn_checkpoints WHERE checkpoint_id = ?1',
  );
  const insertBlob = db.query<
    never,
    [string, string, string, number, string | null, number | null, Uint8Array | null, number]
  >(
    `INSERT OR IGNORE INTO checkpoint_file_blobs (checkpoint_id, rel_path, source, existed, sha256,
  byte_length, content, captured_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
  );
  const hasBlobStmt = db.query<{ one: number }, [string, string]>(
    'SELECT 1 AS one FROM checkpoint_file_blobs WHERE checkpoint_id = ?1 AND rel_path = ?2',
  );
  const listBlobStmt = db.query<BlobRow, [string]>(
    `SELECT rel_path, source, existed, sha256, byte_length, content, captured_at
FROM checkpoint_file_blobs WHERE checkpoint_id = ?1 ORDER BY rel_path`,
  );
  const markStmt = db.query<never, [number, string, string]>(
    `UPDATE turn_checkpoints SET rewound_at = ?1, rewound_by_turn_id = ?2
WHERE checkpoint_id = ?3 AND rewound_at IS NULL`,
  );
  const attemptStmt = db.query<
    {
      downstream_json: string;
      target_turn_id: string | null;
      tree_restored: number;
      tree_pending: number;
      started_at: number;
    },
    [string]
  >(
    `SELECT downstream_json, target_turn_id, tree_restored, tree_pending, started_at
FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1`,
  );
  const progressPathsStmt = db.query<{ rel_path: string; state: string }, [string]>(
    `SELECT rel_path, state FROM checkpoint_rewind_progress WHERE checkpoint_id = ?1
ORDER BY rel_path`,
  );
  const legacyPathsStmt = db.query<{ rel_path: string; state: string }, [string]>(
    `SELECT rel_path, state FROM checkpoint_rewind_legacy_progress WHERE checkpoint_id = ?1
ORDER BY rel_path`,
  );
  const insertAttemptStmt = db.query<never, [string, string, number, string | null]>(
    `INSERT OR IGNORE INTO checkpoint_rewind_attempts (checkpoint_id, downstream_json, tree_restored,
  started_at, updated_at, target_turn_id) VALUES (?1, ?2, 0, ?3, ?3, ?4)`,
  );
  const treeRestoredStmt = db.query<never, [number, string]>(
    `UPDATE checkpoint_rewind_attempts SET tree_restored = 1, tree_pending = 0, updated_at = ?1
WHERE checkpoint_id = ?2`,
  );
  const treePendingStmt = db.query<never, [number, number, string]>(
    `UPDATE checkpoint_rewind_attempts SET tree_pending = ?1, updated_at = ?2
WHERE checkpoint_id = ?3 AND tree_restored = 0`,
  );
  const insertProgressStmt = db.query<never, [string, string, number]>(
    `INSERT INTO checkpoint_rewind_progress (checkpoint_id, rel_path, completed_at, state)
SELECT ?1, ?2, ?3, 'done' WHERE EXISTS (SELECT 1 FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1)
ON CONFLICT (checkpoint_id, rel_path) DO UPDATE SET state = 'done', completed_at = excluded.completed_at
WHERE checkpoint_rewind_progress.state = 'pending'`,
  );
  const insertPendingStmt = db.query<never, [string, string, number]>(
    `INSERT OR IGNORE INTO checkpoint_rewind_progress (checkpoint_id, rel_path, completed_at, state)
SELECT ?1, ?2, ?3, 'pending' WHERE EXISTS (SELECT 1 FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1)`,
  );
  const deletePendingStmt = db.query<never, [string, string]>(
    `DELETE FROM checkpoint_rewind_progress WHERE checkpoint_id = ?1 AND rel_path = ?2
AND state = 'pending'`,
  );
  const insertLegacyStmt = db.query<never, [string, string, number]>(
    `INSERT INTO checkpoint_rewind_legacy_progress (checkpoint_id, rel_path, completed_at, state)
SELECT ?1, ?2, ?3, 'done' WHERE EXISTS (SELECT 1 FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1)
ON CONFLICT (checkpoint_id, rel_path) DO UPDATE SET state = 'done', completed_at = excluded.completed_at
WHERE checkpoint_rewind_legacy_progress.state = 'pending'`,
  );
  const deleteLegacyPendingStmt = db.query<never, [string, string]>(
    `DELETE FROM checkpoint_rewind_legacy_progress WHERE checkpoint_id = ?1 AND rel_path = ?2
AND state = 'pending'`,
  );
  const insertLegacyPendingStmt = db.query<never, [string, string, number]>(
    `INSERT OR IGNORE INTO checkpoint_rewind_legacy_progress (checkpoint_id, rel_path, completed_at, state)
SELECT ?1, ?2, ?3, 'pending' WHERE EXISTS (SELECT 1 FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1)`,
  );
  const deleteProgressStmt = db.query<never, [string]>(
    'DELETE FROM checkpoint_rewind_progress WHERE checkpoint_id = ?1',
  );
  const deleteLegacyStmt = db.query<never, [string]>(
    'DELETE FROM checkpoint_rewind_legacy_progress WHERE checkpoint_id = ?1',
  );
  const deleteAttemptStmt = db.query<never, [string]>(
    'DELETE FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1',
  );
  const deleteBlobsStmt = db.query<never, [string]>(
    'DELETE FROM checkpoint_file_blobs WHERE checkpoint_id = ?1',
  );
  const deleteCheckpointStmt = db.query<never, [string]>(
    'DELETE FROM turn_checkpoints WHERE checkpoint_id = ?1',
  );
  const upsertIntentStmt = db.query<never, [string, string, string, string, string, number]>(
    `INSERT OR REPLACE INTO checkpoint_ref_intents
       (git_ref, thread_id, turn_id, worktree_root, tree_oid, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
  );
  const listIntentsStmt = db.query<
    {
      git_ref: string;
      thread_id: string;
      turn_id: string;
      worktree_root: string;
      tree_oid: string;
    },
    []
  >(
    `SELECT git_ref, thread_id, turn_id, worktree_root, tree_oid FROM checkpoint_ref_intents
     ORDER BY created_at, rowid`,
  );
  const deleteIntentStmt = db.query<never, [string]>(
    'DELETE FROM checkpoint_ref_intents WHERE git_ref = ?1',
  );
  const listOpenAttemptsStmt = db.query<
    {
      checkpoint_id: string;
      thread_id: string;
      worktree_root: string;
      target_turn_id: string | null;
      started_at: number;
    },
    []
  >(
    `SELECT a.checkpoint_id, c.thread_id, c.worktree_root, a.target_turn_id, a.started_at
     FROM checkpoint_rewind_attempts a
     JOIN turn_checkpoints c ON c.checkpoint_id = a.checkpoint_id
     ORDER BY a.started_at, a.rowid`,
  );

  const readProgress = (checkpointId: string): RewindProgressRecord | null => {
    const row = attemptStmt.get(checkpointId);
    if (!row) return null;
    let downstream: unknown;
    try {
      downstream = JSON.parse(row.downstream_json);
    } catch {
      throw new DbError('malformed', 'invalid rewind attempt downstream set');
    }
    if (!Array.isArray(downstream) || !downstream.every((d) => typeof d === 'string')) {
      throw new DbError('malformed', 'invalid rewind attempt downstream set');
    }
    const paths = progressPathsStmt.all(checkpointId);
    const legacyPaths = legacyPathsStmt.all(checkpointId);
    return {
      checkpointId,
      downstreamCheckpointIds: downstream as string[],
      targetTurnId: row.target_turn_id,
      treeRestored: row.tree_restored === 1,
      treePending: row.tree_pending === 1 && row.tree_restored === 0,
      completedPaths: paths.filter((r) => r.state === 'done').map((r) => r.rel_path),
      pendingPaths: paths.filter((r) => r.state === 'pending').map((r) => r.rel_path),
      legacyCompletedPaths: legacyPaths.filter((r) => r.state === 'done').map((r) => r.rel_path),
      legacyPendingPaths: legacyPaths.filter((r) => r.state === 'pending').map((r) => r.rel_path),
      startedAt: row.started_at,
    };
  };
  const clearProgress = (checkpointId: string): number => {
    deleteProgressStmt.run(checkpointId);
    deleteLegacyStmt.run(checkpointId);
    return deleteAttemptStmt.run(checkpointId).changes;
  };
  const validProgressPath = (rel: string): void => {
    if (!rel || rel.length > 4096) {
      throw new DbError('malformed', 'invalid rewind progress path');
    }
  };

  const writeBlobs = (checkpointId: string, blobs: readonly CheckpointBlobInput[]): number => {
    const at = now();
    let added = 0;
    for (const blob of blobs) {
      validateBlob(blob);
      const res = insertBlob.run(
        checkpointId,
        blob.relPath,
        blob.source,
        blob.existed ? 1 : 0,
        blob.sha256,
        blob.content ? blob.content.byteLength : null,
        blob.content,
        at,
      );
      added += res.changes;
    }
    return added;
  };

  return {
    getCheckpoint({ threadId, turnId }) {
      const row = byTurn.get(threadId, turnId);
      return row ? toRecord(row) : null;
    },
    insertCheckpoint(input) {
      return db.transaction(() => {
        const res = insertRow.run(
          input.checkpointId,
          input.threadId,
          input.turnId,
          input.worktreeRoot,
          input.kind,
          input.gitRef,
          input.treeOid,
          input.headOid,
          input.untrackedComplete ? 1 : 0,
          now(),
          input.ignoredPaths ? JSON.stringify([...input.ignoredPaths].sort()) : null,
        );
        const created = res.changes === 1;
        if (created) writeBlobs(input.checkpointId, input.blobs);
        const row = byTurn.get(input.threadId, input.turnId);
        if (!row) throw new DbError('malformed', 'checkpoint insert failed');
        return { record: toRecord(row), created };
      })();
    },
    putBlobs({ checkpointId, blobs }) {
      return db.transaction(() => writeBlobs(checkpointId, blobs))();
    },
    hasBlob({ checkpointId, relPath }) {
      return hasBlobStmt.get(checkpointId, relPath) !== null;
    },
    getCheckpointIgnoredPaths({ checkpointId }) {
      const raw = ignoredPathsStmt.get(checkpointId)?.ignored_paths_json ?? null;
      if (raw === null) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new DbError('malformed', 'invalid checkpoint ignored listing');
      }
      if (!Array.isArray(parsed) || !parsed.every((p) => typeof p === 'string')) {
        throw new DbError('malformed', 'invalid checkpoint ignored listing');
      }
      return parsed as string[];
    },
    listBlobs({ checkpointId }) {
      return listBlobStmt.all(checkpointId).map((row) => ({
        relPath: row.rel_path,
        source: row.source === 'untracked' ? 'untracked' : 'touched',
        existed: row.existed === 1,
        sha256: row.sha256,
        byteLength: row.byte_length,
        content: row.content ? new Uint8Array(row.content) : null,
        capturedAt: row.captured_at,
      }));
    },
    listCheckpoints({ threadId }) {
      return byThread.all(threadId).map(toRecord);
    },
    markRewound({ checkpointIds, rewoundByTurnId }) {
      const at = now();
      return db.transaction(() => {
        let changed = 0;
        for (const id of checkpointIds) {
          changed += markStmt.run(at, rewoundByTurnId, id).changes;
          clearProgress(id);
        }
        return changed;
      })();
    },
    getRewindProgress({ checkpointId }) {
      return readProgress(checkpointId);
    },
    beginRewindAttempt({ checkpointId, downstreamCheckpointIds, targetTurnId }) {
      return db.transaction(() => {
        insertAttemptStmt.run(
          checkpointId,
          JSON.stringify([...downstreamCheckpointIds]),
          now(),
          targetTurnId ?? null,
        );
        const progress = readProgress(checkpointId);
        if (!progress) throw new DbError('malformed', 'rewind attempt insert failed');
        return progress;
      })();
    },
    markRewindTreePending({ checkpointId, pending }) {
      return treePendingStmt.run(pending ? 1 : 0, now(), checkpointId).changes;
    },
    markRewindTreeRestored({ checkpointId }) {
      return treeRestoredStmt.run(now(), checkpointId).changes;
    },
    markRewindPathsPending({ checkpointId, relPaths, pending }) {
      const at = now();
      return db.transaction(() => {
        let changed = 0;
        for (const rel of relPaths) {
          validProgressPath(rel);
          changed += pending
            ? insertPendingStmt.run(checkpointId, rel, at).changes
            : deletePendingStmt.run(checkpointId, rel).changes;
        }
        return changed;
      })();
    },
    markRewindPathsCompleted({ checkpointId, relPaths }) {
      const at = now();
      return db.transaction(() => {
        let added = 0;
        for (const rel of relPaths) {
          validProgressPath(rel);
          added += insertProgressStmt.run(checkpointId, rel, at).changes;
        }
        return added;
      })();
    },
    markRewindLegacyPathsPending({ checkpointId, relPaths }) {
      const at = now();
      return db.transaction(() => {
        let added = 0;
        for (const rel of relPaths) {
          validProgressPath(rel);
          added += insertLegacyPendingStmt.run(checkpointId, rel, at).changes;
        }
        return added;
      })();
    },
    clearRewindLegacyPathsPending({ checkpointId, relPaths }) {
      return db.transaction(() => {
        let removed = 0;
        for (const rel of relPaths)
          removed += deleteLegacyPendingStmt.run(checkpointId, rel).changes;
        return removed;
      })();
    },
    markRewindLegacyPathsCompleted({ checkpointId, relPaths }) {
      const at = now();
      return db.transaction(() => {
        let added = 0;
        for (const rel of relPaths) {
          validProgressPath(rel);
          added += insertLegacyStmt.run(checkpointId, rel, at).changes;
        }
        return added;
      })();
    },
    clearRewindProgress({ checkpointId }) {
      return db.transaction(() => clearProgress(checkpointId))();
    },
    deleteCheckpoint({ checkpointId }) {
      return db.transaction(() => {
        clearProgress(checkpointId);
        deleteBlobsStmt.run(checkpointId);
        return deleteCheckpointStmt.run(checkpointId).changes === 1;
      })();
    },
    recordRefIntent({ gitRef, threadId, turnId, worktreeRoot, treeOid }) {
      if (!gitRef.startsWith('refs/usagii-checkpoints/') || !treeOid) {
        throw new DbError('malformed', 'invalid checkpoint ref intent');
      }
      upsertIntentStmt.run(gitRef, threadId, turnId, worktreeRoot, treeOid, now());
    },
    listRefIntents() {
      return listIntentsStmt.all().map((r) => ({
        gitRef: r.git_ref,
        threadId: r.thread_id,
        turnId: r.turn_id,
        worktreeRoot: r.worktree_root,
        treeOid: r.tree_oid,
      }));
    },
    deleteRefIntent({ gitRef }) {
      return deleteIntentStmt.run(gitRef).changes;
    },
    listOpenRewindAttempts() {
      return listOpenAttemptsStmt.all().map((r) => ({
        checkpointId: r.checkpoint_id,
        threadId: r.thread_id,
        worktreeRoot: r.worktree_root,
        targetTurnId: r.target_turn_id,
        startedAt: r.started_at,
      }));
    },
  };
}

const CHECKPOINT_METHODS: readonly (keyof CheckpointStore)[] = [
  'getCheckpoint',
  'insertCheckpoint',
  'putBlobs',
  'hasBlob',
  'getCheckpointIgnoredPaths',
  'listBlobs',
  'listCheckpoints',
  'markRewound',
  'getRewindProgress',
  'beginRewindAttempt',
  'markRewindTreePending',
  'markRewindTreeRestored',
  'markRewindPathsPending',
  'markRewindPathsCompleted',
  'markRewindLegacyPathsPending',
  'clearRewindLegacyPathsPending',
  'markRewindLegacyPathsCompleted',
  'clearRewindProgress',
  'deleteCheckpoint',
  'recordRefIntent',
  'listRefIntents',
  'deleteRefIntent',
  'listOpenRewindAttempts',
];

/** True when `method` is a {@link CheckpointStore} method the worker may dispatch. */
export function isCheckpointStoreMethod(method: string): method is keyof CheckpointStore {
  return (CHECKPOINT_METHODS as readonly string[]).includes(method);
}

/** Wraps a synchronous store as an {@link AsyncCheckpointStore} (tests, in-process callers). */
export function asAsyncCheckpointStore(store: CheckpointStore): AsyncCheckpointStore {
  const out: Record<string, (input: never) => Promise<unknown>> = {};
  for (const method of CHECKPOINT_METHODS) {
    const fn = store[method] as (input: never) => unknown;
    out[method] = async (input) => fn(input);
  }
  return out as unknown as AsyncCheckpointStore;
}

/** {@link AsyncCheckpointStore} over the serialized SQLite worker (`checkpointOp`). */
export function createWorkerCheckpointStore(client: SqliteWorkerClient): AsyncCheckpointStore {
  const out: Record<string, (input: unknown) => Promise<unknown>> = {};
  for (const method of CHECKPOINT_METHODS) {
    out[method] = (input) => client.checkpointOp(method, input);
  }
  return out as unknown as AsyncCheckpointStore;
}
