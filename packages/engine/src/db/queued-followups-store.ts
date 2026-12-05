import type { Database } from 'bun:sqlite';

export interface QueuedFollowupRow {
  readonly itemId: string;
  readonly threadId: string;
  readonly prompt: string;
  readonly payloadJson: string;
  readonly createdAt: number;
}

export interface QueuedFollowupsOps {
  putQueuedFollowup(input: QueuedFollowupRow): void;
  deleteQueuedFollowup(input: { readonly itemId: string }): void;
  clearQueuedFollowups(input: { readonly threadId: string }): void;
  listQueuedFollowups(): QueuedFollowupRow[];
}

/** Hard cap on persisted payload size; `thread.send` payloads are small, this only bounds abuse. */
const MAX_PAYLOAD_JSON_BYTES = 512 * 1024;

/**
 * @primitive QueuedFollowupsOps
 * @invariants
 * - Single SQLite persistence owner for the migration v22 `queued_followups` STRICT table.
 * - Stores only `'queue'` follow-ups (the original `thread.send` payload JSON), never `'steer'` notes.
 * - `listQueuedFollowups` returns rows ordered by `(thread_id, created_at)` so FIFO order survives restart.
 * @consumers `ThreadOpsStore` (spread into `threadOp`), `DurableChatService` queue persistence
 */
export function createQueuedFollowupsOps(db: Database): QueuedFollowupsOps {
  const listStmt = db.query<
    {
      item_id: string;
      thread_id: string;
      prompt: string;
      payload_json: string;
      created_at: number;
    },
    []
  >(
    'SELECT item_id, thread_id, prompt, payload_json, created_at FROM queued_followups ORDER BY thread_id, created_at, item_id',
  );
  return {
    putQueuedFollowup(input) {
      if (Buffer.byteLength(input.payloadJson, 'utf8') > MAX_PAYLOAD_JSON_BYTES) {
        throw new Error('queued_followup_too_large');
      }
      db.run(
        `INSERT INTO queued_followups (item_id, thread_id, prompt, payload_json, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(item_id) DO UPDATE SET prompt = excluded.prompt, payload_json = excluded.payload_json`,
        [input.itemId, input.threadId, input.prompt, input.payloadJson, input.createdAt],
      );
    },
    deleteQueuedFollowup({ itemId }) {
      db.run('DELETE FROM queued_followups WHERE item_id = ?1', [itemId]);
    },
    clearQueuedFollowups({ threadId }) {
      db.run('DELETE FROM queued_followups WHERE thread_id = ?1', [threadId]);
    },
    listQueuedFollowups() {
      return listStmt.all().map((r) => ({
        itemId: r.item_id,
        threadId: r.thread_id,
        prompt: r.prompt,
        payloadJson: r.payload_json,
        createdAt: r.created_at,
      }));
    },
  };
}
