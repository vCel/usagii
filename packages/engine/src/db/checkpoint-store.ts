import type { Database } from 'bun:sqlite';
import type { CheckpointKind } from '@usagii/shared';
import { DbError } from './errors';
import { m0031CheckpointRewindProgress } from './migrations/0031-checkpoint-rewind-progress';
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
}

/** Durable state of a started, not-yet-completed rewind of one target checkpoint (v31). */
export interface RewindProgressRecord {
  readonly checkpointId: string;
  /** Checkpoint ids (target + later same-worktree, not-yet-rewound) the first attempt covered. */
  readonly downstreamCheckpointIds: readonly string[];
  readonly treeRestored: boolean;
  /** Paths whose blob restore/removal finished, sorted. */
  readonly completedPaths: readonly string[];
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
   * unchanged, so the recorded downstream set is always the first attempt's.
   */
  beginRewindAttempt(input: {
    readonly checkpointId: string;
    readonly downstreamCheckpointIds: readonly string[];
  }): RewindProgressRecord;
  /** Records that the Git tree restore of the open attempt finished. */
  markRewindTreeRestored(input: { readonly checkpointId: string }): number;
  /** Records finished blob paths of the open attempt; returns how many were new. */
  markRewindPathsCompleted(input: {
    readonly checkpointId: string;
    readonly relPaths: readonly string[];
  }): number;
  /** Drops the attempt and its path progress; returns 1 when an attempt existed. */
  clearRewindProgress(input: { readonly checkpointId: string }): number;
  /** Deletes the checkpoint row, its blobs and any rewind progress; `true` when a row existed. */
  deleteCheckpoint(input: { readonly checkpointId: string }): boolean;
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
 * - Partial-rewind progress (v31 `checkpoint_rewind_attempts` / `checkpoint_rewind_progress`) is
 *   durable: `beginRewindAttempt` keeps the first attempt's downstream set (`INSERT OR IGNORE`),
 *   `markRewindPathsCompleted` only records paths while an attempt is open, and `markRewound` /
 *   `clearRewindProgress` / `deleteCheckpoint` drop it in the same transaction.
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
    ]
  >(
    `INSERT OR IGNORE INTO turn_checkpoints (checkpoint_id, thread_id, turn_id, worktree_root, kind,
  git_ref, tree_oid, head_oid, untracked_complete, created_at)
VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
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
    { downstream_json: string; tree_restored: number; started_at: number },
    [string]
  >(
    `SELECT downstream_json, tree_restored, started_at FROM checkpoint_rewind_attempts
WHERE checkpoint_id = ?1`,
  );
  const progressPathsStmt = db.query<{ rel_path: string }, [string]>(
    'SELECT rel_path FROM checkpoint_rewind_progress WHERE checkpoint_id = ?1 ORDER BY rel_path',
  );
  const insertAttemptStmt = db.query<never, [string, string, number]>(
    `INSERT OR IGNORE INTO checkpoint_rewind_attempts (checkpoint_id, downstream_json, tree_restored,
  started_at, updated_at) VALUES (?1, ?2, 0, ?3, ?3)`,
  );
  const treeRestoredStmt = db.query<never, [number, string]>(
    `UPDATE checkpoint_rewind_attempts SET tree_restored = 1, updated_at = ?1
WHERE checkpoint_id = ?2`,
  );
  const insertProgressStmt = db.query<never, [string, string, number]>(
    `INSERT OR IGNORE INTO checkpoint_rewind_progress (checkpoint_id, rel_path, completed_at)
SELECT ?1, ?2, ?3 WHERE EXISTS (SELECT 1 FROM checkpoint_rewind_attempts WHERE checkpoint_id = ?1)`,
  );
  const deleteProgressStmt = db.query<never, [string]>(
    'DELETE FROM checkpoint_rewind_progress WHERE checkpoint_id = ?1',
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
    return {
      checkpointId,
      downstreamCheckpointIds: downstream as string[],
      treeRestored: row.tree_restored === 1,
      completedPaths: progressPathsStmt.all(checkpointId).map((r) => r.rel_path),
      startedAt: row.started_at,
    };
  };
  const clearProgress = (checkpointId: string): number => {
    deleteProgressStmt.run(checkpointId);
    return deleteAttemptStmt.run(checkpointId).changes;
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
    beginRewindAttempt({ checkpointId, downstreamCheckpointIds }) {
      return db.transaction(() => {
        insertAttemptStmt.run(checkpointId, JSON.stringify([...downstreamCheckpointIds]), now());
        const progress = readProgress(checkpointId);
        if (!progress) throw new DbError('malformed', 'rewind attempt insert failed');
        return progress;
      })();
    },
    markRewindTreeRestored({ checkpointId }) {
      return treeRestoredStmt.run(now(), checkpointId).changes;
    },
    markRewindPathsCompleted({ checkpointId, relPaths }) {
      const at = now();
      return db.transaction(() => {
        let added = 0;
        for (const rel of relPaths) {
          if (!rel || rel.length > 4096) {
            throw new DbError('malformed', 'invalid rewind progress path');
          }
          added += insertProgressStmt.run(checkpointId, rel, at).changes;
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
  };
}

const CHECKPOINT_METHODS: readonly (keyof CheckpointStore)[] = [
  'getCheckpoint',
  'insertCheckpoint',
  'putBlobs',
  'hasBlob',
  'listBlobs',
  'listCheckpoints',
  'markRewound',
  'getRewindProgress',
  'beginRewindAttempt',
  'markRewindTreeRestored',
  'markRewindPathsCompleted',
  'clearRewindProgress',
  'deleteCheckpoint',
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
