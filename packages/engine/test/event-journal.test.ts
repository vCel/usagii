import type { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openProfileDb } from '../src/db/open';

type JournalEntry = { eventId: string; turnId: string; idempotencyKey: string } & (
  | { kind: 'text.range'; payload: { startByte: number; text: string } }
  | {
      kind: 'checklist.changed';
      payload: {
        itemId: string;
        expectedRevision: number;
        resultingRevision: number;
        checked: boolean;
      };
    }
  | {
      kind: 'attachment.added';
      payload: {
        ref: { id: string; kind: 'issue' | 'pr' };
        caretOffset: number;
        ordinal: number;
      };
    }
);

interface JournalBatchInput {
  commandId: string;
  threadId: string;
  preset: { id: 'builder' | 'reviewer'; version: 1 };
  entries: readonly JournalEntry[];
}

type JournalRow = JournalEntry & {
  seq: string;
  threadId: string;
  threadRev: number;
  payloadVersion: 1;
  actorId: string;
  presetId: JournalBatchInput['preset']['id'];
  presetVersion: 1;
  createdAt: number;
};

interface AppendResult {
  firstSeq: string;
  lastSeq: string;
}

interface JournalPort {
  appendBatch(input: JournalBatchInput, boundPrincipalId: string): Promise<AppendResult>;
  readPage(threadId: string, afterSeq: string | null, limit: number): readonly JournalRow[];
}

interface JournalModule {
  SqliteEventJournal: new (db: Database, now: () => number) => JournalPort;
}

const modulePath = '../src/db/event-journal';
const { SqliteEventJournal }: JournalModule = await import(modulePath);

const initialTime = 1_700_000_000_000;
const principal = 'local-principal';
const privateText = 'synthetic text not for errors 🌊';
const changedText = 'synthetic change not for errors 🌙';
const text = {
  kind: 'text.range',
  eventId: 'text-event',
  turnId: 'turn-1',
  idempotencyKey: 'text-delivery',
  payload: { startByte: 0, text: privateText },
} as const satisfies JournalEntry;
const checklist = {
  kind: 'checklist.changed',
  eventId: 'checklist-event',
  turnId: 'turn-1',
  idempotencyKey: 'checklist-delivery',
  payload: { itemId: 'item-1', expectedRevision: 2, resultingRevision: 3, checked: true },
} as const satisfies JournalEntry;
const attachment = {
  kind: 'attachment.added',
  eventId: 'attachment-event',
  turnId: 'turn-1',
  idempotencyKey: 'attachment-delivery',
  payload: { ref: { id: 'local-ref-1', kind: 'issue' }, caretOffset: 3, ordinal: 1 },
} as const satisfies JournalEntry;
const batch = {
  commandId: 'command-1',
  threadId: 'thread-1',
  preset: { id: 'builder', version: 1 },
  entries: [text, checklist, attachment],
} as const satisfies JournalBatchInput;
const newEntry = {
  ...text,
  eventId: 'fresh-event',
  idempotencyKey: 'fresh-delivery',
  payload: { startByte: 0, text: changedText },
} as const satisfies JournalEntry;

async function withJournal(
  run: (db: Database, journal: JournalPort, setTime: (next: number) => void) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-event-journal-'));
  try {
    const { db } = openProfileDb(join(dir, 'profile.db'));
    try {
      let time = initialTime;
      await run(db, new SqliteEventJournal(db, () => time), (next) => {
        time = next;
      });
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

type StoredRow = Omit<JournalRow, 'payload'> & { payloadJson: string };

function orderedSnapshot(db: Database): StoredRow[] {
  return db
    .query<StoredRow, []>(
      `SELECT CAST(seq AS TEXT) AS seq, event_id AS eventId, thread_id AS threadId,
        turn_id AS turnId, thread_rev AS threadRev, kind, payload_v AS payloadVersion,
        payload_json AS payloadJson, actor_id AS actorId, preset_id AS presetId,
        preset_version AS presetVersion, idempotency_key AS idempotencyKey, created_at AS createdAt
      FROM event_log ORDER BY event_log.seq`,
    )
    .all();
}

function unpackRows(rows: readonly StoredRow[]) {
  return rows.map(({ payloadJson, ...row }) => ({ ...row, payload: JSON.parse(payloadJson) }));
}

function snapshotDigest(rows: readonly StoredRow[]): string {
  return new Bun.CryptoHasher('sha256').update(JSON.stringify(rows)).digest('hex');
}

function receipts(db: Database) {
  return db
    .query(
      `SELECT principal_id AS principalId, cmd_id AS commandId, request_digest AS requestDigest,
        CAST(first_seq AS TEXT) AS firstSeq, CAST(last_seq AS TEXT) AS lastSeq
      FROM command_receipt ORDER BY principal_id, cmd_id`,
    )
    .all();
}

function expectedRow(
  input: JournalBatchInput,
  entry: JournalEntry,
  seq: string,
  threadRev: number,
  actorId = principal,
): JournalRow {
  return {
    ...entry,
    seq,
    threadId: input.threadId,
    threadRev,
    payloadVersion: 1,
    actorId,
    presetId: input.preset.id,
    presetVersion: input.preset.version,
    createdAt: initialTime,
  };
}

async function captureSafeFailure(run: () => Promise<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    expect(error.cause).toBeUndefined();
    for (const value of [
      privateText,
      changedText,
      checklist.payload.itemId,
      attachment.payload.ref.id,
    ]) {
      expect(error.message).not.toContain(value);
      expect(error.stack ?? '').not.toContain(value);
      expect(JSON.stringify(error)).not.toContain(value);
    }
    return error;
  }
  throw new Error('Expected journal append to fail');
}

describe('SqliteEventJournal', () => {
  test('writes ordered, attributed events once and returns the original cursors on replay', async () => {
    await withJournal(async (db, journal, setTime) => {
      const result = await journal.appendBatch(batch, principal);
      const original = orderedSnapshot(db);
      const [first, second, third] = original;
      if (!first || !second || !third) throw new Error('Expected all three journal events');
      for (const row of original) expect(row.seq).toMatch(/^[1-9]\d*$/);
      expect(BigInt(first.seq) < BigInt(second.seq)).toBe(true);
      expect(BigInt(second.seq) < BigInt(third.seq)).toBe(true);
      const expected = [
        expectedRow(batch, text, first.seq, 1),
        expectedRow(batch, checklist, second.seq, 2),
        expectedRow(batch, attachment, third.seq, 3),
      ];
      expect(unpackRows(original)).toEqual(expected);
      expect(result).toMatchObject({ firstSeq: first.seq, lastSeq: third.seq });
      const originalReceipts = receipts(db);
      expect(originalReceipts).toEqual([
        {
          principalId: principal,
          commandId: batch.commandId,
          requestDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
          firstSeq: first.seq,
          lastSeq: third.seq,
        },
      ]);
      const digest = snapshotDigest(original);

      setTime(initialTime + 1);
      expect(await journal.appendBatch(batch, principal)).toEqual(result);
      const replaySnapshot = orderedSnapshot(db);
      expect(replaySnapshot).toHaveLength(original.length);
      expect(snapshotDigest(replaySnapshot)).toBe(digest);
      expect(unpackRows(replaySnapshot)).toEqual(expected);
      expect(receipts(db)).toEqual(originalReceipts);

      const newCommand = await journal.appendBatch({ ...batch, commandId: 'replay' }, principal);
      expect(newCommand).toMatchObject({ firstSeq: first.seq, lastSeq: third.seq });
      expect(orderedSnapshot(db)).toEqual(original);
    });
  });

  const conflicts: [string, JournalBatchInput][] = [
    [
      'changed content under the same command',
      {
        ...batch,
        entries: [
          { ...text, payload: { ...text.payload, text: changedText } },
          checklist,
          attachment,
        ],
      },
    ],
    ['partial overlap', { ...batch, commandId: 'partial', entries: [newEntry, checklist] }],
    [
      'alternate event ID with the same idempotency key',
      {
        ...batch,
        commandId: 'collision',
        entries: [newEntry, { ...text, eventId: 'alternate-event' }],
      },
    ],
  ];

  test.each(conflicts)('rejects %s without writing events or receipts', async (_name, input) => {
    await withJournal(async (db, journal) => {
      await journal.appendBatch(batch, principal);
      const original = orderedSnapshot(db);
      const originalReceipts = receipts(db);
      const error = await captureSafeFailure(() => journal.appendBatch(input, principal));
      expect(error).toMatchObject({ code: 'journal_conflict' });
      expect(orderedSnapshot(db)).toEqual(original);
      expect(receipts(db)).toEqual(originalReceipts);
    });
  });

  test('rolls back event inserts if the receipt insert fails', async () => {
    await withJournal(async (db, journal) => {
      db.run(`CREATE TEMP TRIGGER fail_journal_receipt BEFORE INSERT ON main.command_receipt
        WHEN (SELECT COUNT(*) FROM event_log) = 3
        BEGIN
          SELECT RAISE(ABORT, 'injected receipt failure');
        END`);
      const changes = db.query<{ count: number }, []>('SELECT total_changes() AS count');
      const before = changes.get()?.count;
      if (before === undefined) throw new Error('Expected SQLite change count');

      await captureSafeFailure(() => journal.appendBatch(batch, principal));

      // SQLite counts completed inserts (including v24 FTS5 trigger writes) even when the
      // enclosing transaction rolls back.
      expect(changes.get()?.count).toBeGreaterThanOrEqual(before + batch.entries.length);
      expect(orderedSnapshot(db)).toEqual([]);
      expect(receipts(db)).toEqual([]);
    });
  });

  test('keyset pages preserve exact large cursors and per-thread attribution across interleaved appends', async () => {
    await withJournal(async (db, journal) => {
      db.run(`INSERT INTO event_log (
        seq, event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
        actor_id, preset_id, preset_version, idempotency_key, created_at
      ) VALUES (
        9007199254740992, 'seed-event', 'seed-thread', 'seed-turn', 1, 'text.range', 1,
        '{"startByte":0,"text":"seed"}', 'seed-actor', 'builder', 1, 'seed-delivery', ${initialTime}
      )`);
      const first = {
        ...batch,
        preset: { id: 'reviewer', version: 1 },
        entries: [text],
      } as const satisfies JournalBatchInput;
      const interleaved = {
        ...batch,
        commandId: 'other-command',
        threadId: 'thread-2',
        entries: [newEntry],
      } as const satisfies JournalBatchInput;
      const turn2Checklist = { ...checklist, turnId: 'turn-2' };
      const turn2Attachment = { ...attachment, turnId: 'turn-2' };
      const rest = {
        ...batch,
        commandId: 'command-2',
        entries: [turn2Checklist, turn2Attachment],
      } as const satisfies JournalBatchInput;
      const otherPrincipal = 'other-principal';
      const firstSeq = '9007199254740993';
      const interleavedSeq = '9007199254740994';
      const secondSeq = '9007199254740995';
      const thirdSeq = '9007199254740996';

      expect(await journal.appendBatch(first, principal)).toMatchObject({
        firstSeq,
        lastSeq: firstSeq,
      });
      expect(await journal.appendBatch(interleaved, otherPrincipal)).toMatchObject({
        firstSeq: interleavedSeq,
        lastSeq: interleavedSeq,
      });
      expect(await journal.appendBatch(rest, principal)).toMatchObject({
        firstSeq: secondSeq,
        lastSeq: thirdSeq,
      });
      const firstRow = expectedRow(first, text, firstSeq, 1);
      const secondRow = expectedRow(rest, turn2Checklist, secondSeq, 2);
      const thirdRow = expectedRow(rest, turn2Attachment, thirdSeq, 3);
      const otherRow = expectedRow(interleaved, newEntry, interleavedSeq, 1, otherPrincipal);
      expect(unpackRows(orderedSnapshot(db).slice(1))).toEqual([
        firstRow,
        otherRow,
        secondRow,
        thirdRow,
      ]);

      const page1 = journal.readPage(batch.threadId, null, 2);
      expect(page1).toHaveLength(2);
      expect(page1).toMatchObject([firstRow, secondRow]);
      const cursor = page1[1]?.seq;
      if (cursor === undefined) throw new Error('Expected a full first journal page');
      const page2 = journal.readPage(batch.threadId, cursor, 2);
      expect(page2).toHaveLength(1);
      expect(page2).toMatchObject([thirdRow]);
      expect([...page1, ...page2]).toMatchObject([firstRow, secondRow, thirdRow]);
      expect(journal.readPage(batch.threadId, thirdSeq, 2)).toEqual([]);
      const otherPage = journal.readPage(interleaved.threadId, null, 2);
      expect(otherPage).toHaveLength(1);
      expect(otherPage).toMatchObject([otherRow]);
    });
  });
});
