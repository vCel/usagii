import type { Database } from 'bun:sqlite';
import {
  digestJournalBatch,
  type JournalBatchInput,
  type JournalEntry,
  type ParsedJournalBatch,
  parseJournalBatch,
} from '@usagii/shared';
import { DbError } from './errors';
import { detectAutoPin, estimateEventTokens, hasEventMetadataColumns } from './event-metadata';
import { projectTextRangeByteEnd } from './turn-byte-end';

export interface JournalAppendResult {
  firstSeq: string;
  lastSeq: string;
}

export type JournalRow = JournalEntry & {
  seq: string;
  threadId: string;
  threadRev: number;
  payloadVersion: 1;
  actorId: string;
  presetId: JournalBatchInput['preset']['id'];
  presetVersion: 1;
  createdAt: number;
  tokenCount?: number;
  isEstimated?: boolean;
  isPinned?: boolean;
  pinKind?: string | null;
};

type StoredRow = Omit<JournalRow, 'payload' | 'isEstimated' | 'isPinned'> & {
  payloadJson: string;
  isEstimated?: number;
  isPinned?: number;
};
type StoredReceipt = JournalAppendResult & { requestDigest: string };
type StoredIdentity = Pick<JournalRow, 'seq' | 'threadId' | 'eventId' | 'idempotencyKey'>;

const maxSequence = 9223372036854775807n;

/** Canonical decimal cursor in the signed SQLite int64 range (no sign, exponent or leading zeros). */
export function isCanonicalCursor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= maxSequence
  );
}

function invalidEvent(): DbError {
  return new DbError('invalid_event', 'Invalid journal input');
}

function journalConflict(): DbError {
  return new DbError('journal_conflict', 'Journal conflict');
}

function journalFailure(): DbError {
  return new DbError('worker_failed', 'Journal operation failed');
}

export interface AppendEventInput {
  readonly eventId: string;
  readonly threadId: string;
  readonly turnId: string | null;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
  readonly actorId: string;
  readonly presetId?: string;
  readonly presetVersion?: number;
  readonly idempotencyKey: string;
  readonly approvalMode?: string;
  readonly mode?: string;
  readonly providerFamily?: string | null;
  readonly isPinned?: boolean;
  readonly pinKind?: 'plan' | 'user' | null;
}

export interface AppendEventResult {
  readonly seq: string;
  readonly tokenCount: number;
  readonly isEstimated: boolean;
  readonly isPinned: boolean;
  readonly pinKind: string | null;
}

/**
 * @primitive SqliteEventJournal
 * @invariants
 * - Strictly append-only event log on `bun:sqlite` (WAL, FTS5 `event_log_fts` with INSERT/UPDATE/DELETE sync).
 * - Computes `token_count` via `gpt-tokenizer` (`is_estimated = 0` at `<=8,192` chars) or O(1) `~4 chars/token`
 *   heuristic (`is_estimated = 1` above `8,192` chars) with `1.15x` Claude multiplier, and auto-tags
 *   `is_pinned = 1, pin_kind = 'plan'` on high-signal `Plan`-mode turns, `PLAN.md`/`SPEC.md`/`docs/*.md` writes,
 *   and checklist/roadmap milestones so downstream compaction strictly filters `WHERE is_pinned = 0`.
 * - Every `text.range` it appends (`appendEvent`, `appendBatch`) raises `turn.committed_byte_end`
 *   in the same transaction (`projectTextRangeByteEnd`), keeping `appendText`'s byte end exact.
 * @consumers `DurableChatService`, `HandoffCompiler`, `BackgroundCompactor`, `recall_thread_history`
 */
export class SqliteEventJournal {
  constructor(
    private readonly db: Database,
    private readonly now: () => number,
  ) {}

  /** Appends one event directly with token accounting and deterministic Plan/Checklist auto-pinning. */
  appendEvent(input: AppendEventInput): AppendEventResult {
    const createdAt = this.now();
    if (!Number.isSafeInteger(createdAt)) throw journalFailure();
    const payloadJson = JSON.stringify(input.payload);
    const tokenInfo = estimateEventTokens(input.payload, input.providerFamily);
    const autoPin = detectAutoPin({
      kind: input.kind,
      presetId: input.presetId ?? 'builder',
      payload: input.payload,
      approvalMode: input.approvalMode,
      mode: input.mode,
    });
    const isPinned: 0 | 1 = input.isPinned ? 1 : autoPin.isPinned;
    const pinKind = input.pinKind ?? autoPin.pinKind ?? (input.isPinned ? 'user' : null);

    return this.db
      .transaction((): AppendEventResult => {
        const hasMeta = hasEventMetadataColumns(this.db);
        const inserted = hasMeta
          ? this.db
              .query<
                { seq: string },
                [
                  string,
                  string,
                  string | null,
                  string,
                  string,
                  string,
                  string,
                  number,
                  string,
                  number,
                  number,
                  number,
                  number,
                  string | null,
                ]
              >(
                `INSERT INTO event_log (
                   event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                   actor_id, preset_id, preset_version, idempotency_key, created_at,
                   token_count, is_estimated, is_pinned, pin_kind
                 )
                 SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                   ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
                 WHERE NOT EXISTS (SELECT 1 FROM event_log WHERE seq = ${maxSequence})
                 RETURNING CAST(seq AS TEXT) AS seq`,
              )
              .get(
                input.eventId,
                input.threadId,
                input.turnId,
                input.kind,
                payloadJson,
                input.actorId,
                input.presetId ?? 'builder',
                input.presetVersion ?? 1,
                input.idempotencyKey,
                createdAt,
                tokenInfo.tokenCount,
                tokenInfo.isEstimated ? 1 : 0,
                isPinned,
                pinKind,
              )
          : this.db
              .query<
                { seq: string },
                [
                  string,
                  string,
                  string | null,
                  string,
                  string,
                  string,
                  string,
                  number,
                  string,
                  number,
                ]
              >(
                `INSERT INTO event_log (
                   event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                   actor_id, preset_id, preset_version, idempotency_key, created_at
                 )
                 SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                   ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10
                 WHERE NOT EXISTS (SELECT 1 FROM event_log WHERE seq = ${maxSequence})
                 RETURNING CAST(seq AS TEXT) AS seq`,
              )
              .get(
                input.eventId,
                input.threadId,
                input.turnId,
                input.kind,
                payloadJson,
                input.actorId,
                input.presetId ?? 'builder',
                input.presetVersion ?? 1,
                input.idempotencyKey,
                createdAt,
              );
        if (!inserted) throw journalFailure();
        projectTextRangeByteEnd(this.db, input.kind, input.threadId, input.turnId, input.payload);
        return {
          seq: inserted.seq,
          tokenCount: tokenInfo.tokenCount,
          isEstimated: tokenInfo.isEstimated,
          isPinned: isPinned === 1,
          pinKind,
        };
      })
      .immediate();
  }

  async appendBatch(input: unknown, boundPrincipalId: string): Promise<JournalAppendResult> {
    let batch: ParsedJournalBatch;
    try {
      batch = parseJournalBatch(input, boundPrincipalId);
    } catch {
      throw invalidEvent();
    }

    try {
      const digest = await digestJournalBatch(batch);
      return this.db.transaction(() => this.appendParsedBatch(batch, digest)).immediate();
    } catch (error) {
      if (error instanceof DbError && error.code === 'journal_conflict') throw journalConflict();
      throw journalFailure();
    }
  }

  readPage(threadId: string, afterSeq: string | null, limit: number): JournalRow[] {
    const cursor = afterSeq === null ? '0' : afterSeq;
    if (
      typeof threadId !== 'string' ||
      threadId.length === 0 ||
      threadId.length > 64 ||
      typeof cursor !== 'string' ||
      !/^(?:0|[1-9][0-9]{0,18})$/.test(cursor) ||
      BigInt(cursor) > maxSequence ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 128
    ) {
      throw invalidEvent();
    }

    try {
      const hasMeta = hasEventMetadataColumns(this.db);
      const sql = hasMeta
        ? `SELECT CAST(seq AS TEXT) AS seq, event_id AS eventId, thread_id AS threadId,
             turn_id AS turnId, thread_rev AS threadRev, kind, payload_v AS payloadVersion,
             payload_json AS payloadJson, actor_id AS actorId, preset_id AS presetId,
             preset_version AS presetVersion, idempotency_key AS idempotencyKey,
             created_at AS createdAt, token_count AS tokenCount, is_estimated AS isEstimated,
             is_pinned AS isPinned, pin_kind AS pinKind
           FROM event_log
           WHERE thread_id = ?1 AND seq > CAST(?2 AS INTEGER)
           ORDER BY event_log.seq
           LIMIT ?3`
        : `SELECT CAST(seq AS TEXT) AS seq, event_id AS eventId, thread_id AS threadId,
             turn_id AS turnId, thread_rev AS threadRev, kind, payload_v AS payloadVersion,
             payload_json AS payloadJson, actor_id AS actorId, preset_id AS presetId,
             preset_version AS presetVersion, idempotency_key AS idempotencyKey,
             created_at AS createdAt
           FROM event_log
           WHERE thread_id = ?1 AND seq > CAST(?2 AS INTEGER)
           ORDER BY event_log.seq
           LIMIT ?3`;
      return this.db
        .query<StoredRow, [string, string, number]>(sql)
        .all(threadId, cursor, limit)
        .map(({ payloadJson, isEstimated, isPinned, ...row }) => ({
          ...row,
          ...(isEstimated !== undefined ? { isEstimated: isEstimated === 1 } : {}),
          ...(isPinned !== undefined ? { isPinned: isPinned === 1 } : {}),
          payload: JSON.parse(payloadJson),
        })) as JournalRow[];
    } catch {
      throw journalFailure();
    }
  }

  private appendParsedBatch(batch: ParsedJournalBatch, digest: string): JournalAppendResult {
    const { actorId, commandId } = batch;
    const receipt = this.db
      .query<StoredReceipt, [string, string]>(
        `SELECT request_digest AS requestDigest,
           CAST(first_seq AS TEXT) AS firstSeq, CAST(last_seq AS TEXT) AS lastSeq
         FROM command_receipt WHERE principal_id = ?1 AND cmd_id = ?2`,
      )
      .get(actorId, commandId);
    if (receipt) {
      if (receipt.requestDigest !== digest) throw journalConflict();
      return { firstSeq: receipt.firstSeq, lastSeq: receipt.lastSeq };
    }

    const result = this.findReplay(batch, digest) ?? this.insertEvents(batch);
    this.db.run(
      `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
       VALUES (?1, ?2, ?3, CAST(?4 AS INTEGER), CAST(?5 AS INTEGER))`,
      [actorId, commandId, digest, result.firstSeq, result.lastSeq],
    );
    return result;
  }

  private findReplay(batch: ParsedJournalBatch, digest: string): JournalAppendResult | null {
    const { actorId, threadId, entries } = batch;
    const findIdentity = this.db.query<StoredIdentity, [string, string, string]>(
      `SELECT CAST(seq AS TEXT) AS seq, event_id AS eventId, thread_id AS threadId,
         idempotency_key AS idempotencyKey
       FROM event_log WHERE event_id = ?1 OR (thread_id = ?2 AND idempotency_key = ?3)`,
    );
    const keys = new Set<string>();
    const matched: string[] = [];
    for (const { eventId, idempotencyKey } of entries) {
      if (keys.has(idempotencyKey)) throw journalConflict();
      keys.add(idempotencyKey);
      const row = findIdentity.get(eventId, threadId, idempotencyKey);
      if (!row) continue;
      if (
        row.eventId !== eventId ||
        row.threadId !== threadId ||
        row.idempotencyKey !== idempotencyKey
      ) {
        throw journalConflict();
      }
      matched.push(row.seq);
    }

    if (matched.length === 0) return null;
    const firstSeq = matched[0];
    const lastSeq = matched[matched.length - 1];
    if (matched.length !== entries.length || firstSeq === undefined || lastSeq === undefined) {
      throw journalConflict();
    }

    // The original digest covers the entire ordered batch, so matching rows alone cannot authorize a subset replay.
    const original = this.db
      .query<{ found: number }, [string, string, string, string]>(
        `SELECT 1 AS found FROM command_receipt
         WHERE principal_id = ?1 AND request_digest = ?2
           AND first_seq = CAST(?3 AS INTEGER) AND last_seq = CAST(?4 AS INTEGER)
         LIMIT 1`,
      )
      .get(actorId, digest, firstSeq, lastSeq);
    if (!original) throw journalConflict();
    return { firstSeq, lastSeq };
  }

  private insertEvents(batch: ParsedJournalBatch): JournalAppendResult {
    const { threadId, actorId, preset, entries } = batch;
    const createdAt = this.now();
    if (!Number.isSafeInteger(createdAt)) throw journalFailure();
    const hasMeta = hasEventMetadataColumns(this.db);

    // At the maximum rowid SQLite would otherwise try to assign a lower, random rowid.
    const insertEventWithMeta = hasMeta
      ? this.db.query<
          { seq: string },
          [
            string,
            string,
            string,
            string,
            string,
            string,
            string,
            1,
            string,
            number,
            number,
            number,
            number,
            string | null,
          ]
        >(
          `INSERT INTO event_log (
             event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
             actor_id, preset_id, preset_version, idempotency_key, created_at,
             token_count, is_estimated, is_pinned, pin_kind
           )
           SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
             ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14
           WHERE NOT EXISTS (SELECT 1 FROM event_log WHERE seq = ${maxSequence})
           RETURNING CAST(seq AS TEXT) AS seq`,
        )
      : null;

    const insertEventLegacy = !hasMeta
      ? this.db.query<
          { seq: string },
          [string, string, string, string, string, string, string, 1, string, number]
        >(
          `INSERT INTO event_log (
             event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
             actor_id, preset_id, preset_version, idempotency_key, created_at
           )
           SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
             ?4, 1, ?5, ?6, ?7, ?8, ?9, ?10
           WHERE NOT EXISTS (SELECT 1 FROM event_log WHERE seq = ${maxSequence})
           RETURNING CAST(seq AS TEXT) AS seq`,
        )
      : null;

    let firstSeq: string | undefined;
    let lastSeq: string | undefined;
    for (const entry of entries) {
      const payloadObj =
        typeof entry.payload === 'object' && entry.payload !== null
          ? (entry.payload as Record<string, unknown>)
          : {};
      const payloadJson = JSON.stringify(entry.payload);
      let inserted: { seq: string } | null;
      if (insertEventWithMeta) {
        const tokenInfo = estimateEventTokens(payloadObj);
        const pinTag = detectAutoPin({
          kind: entry.kind,
          presetId: preset.id,
          payload: payloadObj,
        });
        inserted = insertEventWithMeta.get(
          entry.eventId,
          threadId,
          entry.turnId,
          entry.kind,
          payloadJson,
          actorId,
          preset.id,
          preset.version,
          entry.idempotencyKey,
          createdAt,
          tokenInfo.tokenCount,
          tokenInfo.isEstimated ? 1 : 0,
          pinTag.isPinned,
          pinTag.pinKind,
        );
      } else {
        inserted =
          insertEventLegacy?.get(
            entry.eventId,
            threadId,
            entry.turnId,
            entry.kind,
            payloadJson,
            actorId,
            preset.id,
            preset.version,
            entry.idempotencyKey,
            createdAt,
          ) ?? null;
      }
      if (!inserted) throw journalFailure();
      projectTextRangeByteEnd(this.db, entry.kind, threadId, entry.turnId, entry.payload);
      firstSeq ??= inserted.seq;
      lastSeq = inserted.seq;
    }
    if (firstSeq === undefined || lastSeq === undefined) throw journalFailure();
    return { firstSeq, lastSeq };
  }
}
