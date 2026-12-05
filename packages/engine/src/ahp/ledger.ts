import type { Database } from 'bun:sqlite';
import {
  type AhpAck,
  type AhpEnvelope,
  AhpEnvelopeSchema,
  type AhpPublicPayload,
} from '@usagii/shared';

const MAX_I64 = 9_223_372_036_854_775_807n;
const CURSOR_RE = /^(?:0|[1-9][0-9]{0,18})$/;
const DRAFT_KEYS = new Set(['threadId', 'payload', 'ack']);
const MAX_SESSION_ID_LENGTH = 128;
export const DEFAULT_AHP_LEDGER_CAPACITY = 4096;

/** Host-authored event before sequencing. The ledger assigns `serverSeq` and `timestamp`. */
export interface AhpEventDraft {
  threadId: string;
  payload: AhpPublicPayload;
  ack?: AhpAck;
}

export type AhpLedgerErrorCode =
  | 'INVALID_ARGUMENT'
  | 'INVALID_EVENT'
  | 'INVALID_CURSOR'
  | 'SEQUENCE_EXHAUSTED'
  | 'NESTED_TRANSACTION'
  | 'CORRUPT_LOG';

/** Code-only ledger failure. Messages are fixed and never echo caller-supplied values. */
export class AhpLedgerError extends Error {
  readonly code: AhpLedgerErrorCode;
  constructor(code: AhpLedgerErrorCode, message: string) {
    super(message);
    this.name = 'AhpLedgerError';
    this.code = code;
  }
}

export interface AhpReplayResult {
  needsFullReload: boolean;
  currentServerSeq: string;
  oldestRetainedSeq: string;
  /** Ascending envelopes strictly after the cursor; a frozen snapshot, never the live buffer. */
  events: readonly AhpEnvelope[];
}

interface LogRow {
  seq: string;
  thread_id: string;
  payload_json: string;
  created_at: number;
}

function freezeEnvelope(envelope: AhpEnvelope): AhpEnvelope {
  Object.freeze(envelope.payload);
  if (envelope.ack) Object.freeze(envelope.ack);
  return Object.freeze(envelope);
}

function buildEnvelope(
  serverSeq: string,
  threadId: string,
  timestamp: number,
  payload: unknown,
  ack: unknown,
): AhpEnvelope | null {
  const candidate: Record<string, unknown> = { serverSeq, threadId, timestamp, payload };
  if (ack !== undefined) candidate.ack = ack;
  const parsed = AhpEnvelopeSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const { payload: p, ack: a } = parsed.data;
  const envelope: AhpEnvelope = {
    serverSeq: parsed.data.serverSeq,
    threadId: parsed.data.threadId,
    timestamp: parsed.data.timestamp,
    payload: p,
  };
  if (a !== undefined) envelope.ack = a;
  return envelope;
}

/**
 * @primitive SequenceLedger — durable, session-scoped AHP sequence allocator and replay buffer
 * (`packages/engine/src/ahp/ledger.ts`, engine service layer).
 * @invariants
 * - One ledger instance is bound to one host-selected `sessionId`; sequences start at 1 per
 *   session, are contiguous, strictly positive and never exceed the signed int64 maximum
 *   (exhaustion throws `SEQUENCE_EXHAUSTED`, never wraps).
 * - Every batch is validated against `AhpEnvelopeSchema` before persistence, then allocated and
 *   inserted inside one `BEGIN IMMEDIATE` transaction (write lock taken before reading the last
 *   sequence). Frames become visible (returned, buffered) only after commit; any failure leaves
 *   the database, cursor and buffer unchanged and consumes no sequence.
 * - Sequences cross the JS boundary only as canonical decimal strings (`CAST(server_seq AS
 *   TEXT)` on read, `bigint` on bind); never as a JS number.
 * - `payload_json` stores the private encoding `{ payload, ack? }`; reopen reconstructs the exact
 *   envelope, including ACK, and revalidates it.
 * - The replay buffer is an O(1) circular buffer of the newest `capacity` (default 4096)
 *   envelopes. Before every read or write the ledger pulls rows committed by other handles for
 *   the same session, so multiple writers never hide intermediate events.
 * - Replay returns envelopes strictly after the cursor. `oldestRetainedSeq - 1` is replayable;
 *   older or future cursors return `needsFullReload: true`. Cursor `0` replays everything only
 *   while sequence 1 is retained. Empty state reports `0`/`0`.
 * - Returned envelopes are deeply frozen; replay arrays are frozen snapshots.
 * @consumers AHP host connection manager and reconnect handshake (Phase 3);
 *   packages/engine/test/ahp/ledger.test.ts.
 */
export class SequenceLedger {
  private readonly db: Database;
  private readonly sessionId: string;
  private readonly capacity: number;
  private readonly clock: () => number;
  private readonly ring: (AhpEnvelope | undefined)[];
  private readonly ringSeqs: bigint[];
  private head = 0; // index of the oldest entry
  private count = 0;
  private current = 0n;

  constructor(
    db: Database,
    sessionId: string,
    capacity: number = DEFAULT_AHP_LEDGER_CAPACITY,
    clock: () => number = Date.now,
  ) {
    if (
      typeof sessionId !== 'string' ||
      sessionId.trim().length === 0 ||
      sessionId.length > MAX_SESSION_ID_LENGTH
    ) {
      throw new AhpLedgerError('INVALID_ARGUMENT', 'invalid AHP ledger session id');
    }
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new AhpLedgerError('INVALID_ARGUMENT', 'invalid AHP ledger capacity');
    }
    this.db = db;
    this.sessionId = sessionId;
    this.capacity = capacity;
    this.clock = clock;
    this.ring = new Array(capacity);
    this.ringSeqs = new Array(capacity).fill(0n);
    this.sync();
  }

  /** Records one event; same atomic path as `recordBatch`. */
  record(draft: AhpEventDraft): AhpEnvelope {
    const [frame] = this.recordBatch([draft]);
    return frame as AhpEnvelope;
  }

  /** Atomically records events with consecutive sequences; returns frozen committed envelopes. */
  recordBatch(drafts: readonly AhpEventDraft[]): AhpEnvelope[] {
    if (!Array.isArray(drafts)) {
      throw new AhpLedgerError('INVALID_EVENT', 'AHP event batch must be an array');
    }
    if (drafts.length === 0) return [];
    if (this.db.inTransaction) {
      throw new AhpLedgerError(
        'NESTED_TRANSACTION',
        'AHP ledger cannot record inside an outer transaction',
      );
    }
    const timestamp = this.clock();
    const validated = drafts.map((draft, index) => {
      const invalid = () =>
        new AhpLedgerError('INVALID_EVENT', `invalid AHP event draft at index ${index}`);
      if (typeof draft !== 'object' || draft === null || Array.isArray(draft)) throw invalid();
      for (const key of Object.keys(draft)) if (!DRAFT_KEYS.has(key)) throw invalid();
      const envelope = buildEnvelope('1', draft.threadId, timestamp, draft.payload, draft.ack);
      if (!envelope) throw invalid();
      return envelope;
    });

    const insert = this.db.query(
      `INSERT INTO ahp_event_log (session_id, server_seq, thread_id, event_type, payload_json, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    );
    const committed = this.db
      .transaction(() => {
        this.sync();
        const base = this.current;
        if (base + BigInt(validated.length) > MAX_I64) {
          throw new AhpLedgerError('SEQUENCE_EXHAUSTED', 'AHP session sequence space exhausted');
        }
        return validated.map((envelope, index) => {
          const seq = base + BigInt(index + 1);
          const stored: Record<string, unknown> = { payload: envelope.payload };
          if (envelope.ack) stored.ack = envelope.ack;
          insert.run(
            this.sessionId,
            seq,
            envelope.threadId,
            envelope.payload.kind,
            JSON.stringify(stored),
            timestamp,
          );
          return { seq, envelope: { ...envelope, serverSeq: seq.toString() } };
        });
      })
      .immediate();

    return committed.map(({ seq, envelope }) => {
      const frozen = freezeEnvelope(envelope);
      this.push(seq, frozen);
      return frozen;
    });
  }

  /** Replay slice for a reconnecting client's last seen cursor. */
  getMissedEvents(lastServerSeq: string): AhpReplayResult {
    if (
      typeof lastServerSeq !== 'string' ||
      lastServerSeq.length > 19 ||
      !CURSOR_RE.test(lastServerSeq)
    ) {
      throw new AhpLedgerError('INVALID_CURSOR', 'invalid AHP replay cursor');
    }
    const cursor = BigInt(lastServerSeq);
    if (cursor > MAX_I64) {
      throw new AhpLedgerError('INVALID_CURSOR', 'invalid AHP replay cursor');
    }
    this.sync();
    const result = (needsFullReload: boolean, events: AhpEnvelope[]): AhpReplayResult => ({
      needsFullReload,
      currentServerSeq: this.current.toString(),
      oldestRetainedSeq: this.oldestSeq().toString(),
      events: Object.freeze(events),
    });
    if (cursor > this.current) return result(true, []);
    if (this.count === 0) return result(false, []);
    if (cursor < this.oldestSeq() - 1n) return result(true, []);
    const events: AhpEnvelope[] = [];
    for (let i = 0; i < this.count; i++) {
      const slot = (this.head + i) % this.capacity;
      if ((this.ringSeqs[slot] as bigint) > cursor) events.push(this.ring[slot] as AhpEnvelope);
    }
    return result(false, events);
  }

  getCurrentSequence(): string {
    this.sync();
    return this.current.toString();
  }

  getOldestSequence(): string {
    this.sync();
    return this.oldestSeq().toString();
  }

  private oldestSeq(): bigint {
    return this.count === 0 ? 0n : (this.ringSeqs[this.head] as bigint);
  }

  private push(seq: bigint, envelope: AhpEnvelope): void {
    if (seq <= this.current && this.count > 0) return; // already pulled in by sync
    const slot = (this.head + this.count) % this.capacity;
    this.ring[slot] = envelope;
    this.ringSeqs[slot] = seq;
    if (this.count < this.capacity) this.count++;
    else this.head = (this.head + 1) % this.capacity;
    this.current = seq;
  }

  /** Pulls rows committed after the cached cursor (by this or another handle) into the buffer. */
  private sync(): void {
    const rows = this.db
      .query<LogRow, [string, bigint, number]>(
        `SELECT CAST(server_seq AS TEXT) AS seq, thread_id, payload_json, created_at
           FROM ahp_event_log
          WHERE session_id = ?1 AND server_seq > ?2
          ORDER BY server_seq DESC
          LIMIT ?3`,
      )
      .all(this.sessionId, this.current, this.capacity);
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i] as LogRow;
      let stored: unknown;
      try {
        stored = JSON.parse(row.payload_json);
      } catch {
        stored = null;
      }
      const record = stored as { payload?: unknown; ack?: unknown } | null;
      const envelope =
        record && typeof record === 'object'
          ? buildEnvelope(row.seq, row.thread_id, row.created_at, record.payload, record.ack)
          : null;
      if (!envelope) throw new AhpLedgerError('CORRUPT_LOG', 'corrupt AHP event log row');
      this.push(BigInt(row.seq), freezeEnvelope(envelope));
    }
  }
}
