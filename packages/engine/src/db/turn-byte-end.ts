import type { Database } from 'bun:sqlite';

const turnTableCache = new WeakMap<Database, boolean>();

function hasTurnTable(db: Database): boolean {
  if (turnTableCache.get(db) === true) return true;
  try {
    const row = db
      .query<{ n: number }, []>(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'turn'",
      )
      .get();
    const has = (row?.n ?? 0) > 0;
    if (has) turnTableCache.set(db, true);
    return has;
  } catch {
    return false;
  }
}

/** UTF-8 byte length of `s` (the unit of `text.range` `startByte`). */
export function utf8ByteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

/**
 * End byte of a `text.range` payload (`startByte` + UTF-8 length of `text`), or `null` when the
 * payload is malformed: not an object, `text` not a string, or `startByte` / the end not a
 * non-negative safe integer (a fractional offset would not fit the `STRICT INTEGER` column).
 */
export function textRangeByteEnd(payload: unknown): number | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const { startByte, text } = payload as { startByte?: unknown; text?: unknown };
  if (typeof text !== 'string' || typeof startByte !== 'number') return null;
  if (!Number.isSafeInteger(startByte) || startByte < 0) return null;
  const end = startByte + utf8ByteLength(text);
  return Number.isSafeInteger(end) ? end : null;
}

/**
 * @primitive projectTextRangeByteEnd
 * @invariants Raises `turn.committed_byte_end` (never lowers it: `MAX`) to the end byte of a
 * journaled `text.range` entry (`startByte` + UTF-8 length of `text`). Every writer that appends
 * `text.range` to `event_log` calls it inside the same transaction as the insert
 * (`createTurnStore` projection, `SqliteEventJournal.appendEvent` / `appendBatch`, the latter
 * behind `WorkerClient.appendBatch`), so `appendText` may treat the projection as authoritative.
 * (Thread split sets the copied turn's byte end itself; the ACP store never writes `text.range`.)
 * A non-`text.range` kind, a missing turn id, a malformed payload ({@link textRangeByteEnd}
 * `null`, e.g. a fractional or negative `startByte`) or a database without the v4
 * `turn` table is a no-op; a missing turn row is left to the journal-scan fallback.
 * @consumers `packages/engine/src/db/turn-store.ts`, `packages/engine/src/db/event-journal.ts`
 */
export function projectTextRangeByteEnd(
  db: Database,
  kind: string,
  threadId: string,
  turnId: string | null,
  payload: unknown,
): void {
  if (kind !== 'text.range' || turnId === null) return;
  const end = textRangeByteEnd(payload);
  if (end === null) return;
  if (!hasTurnTable(db)) return;
  db.run(
    `UPDATE turn SET committed_byte_end = MAX(committed_byte_end, ?3)
      WHERE turn_id = ?1 AND thread_id = ?2`,
    [turnId, threadId, end],
  );
}
