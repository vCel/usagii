import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AhpEnvelope } from '@usagii/shared';
import { type AhpEventDraft, AhpLedgerError, SequenceLedger } from '../../src/ahp/ledger';
import { runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

const MAX_I64 = 9_223_372_036_854_775_807n;
const ABOVE_SAFE_INTEGER = 9_007_199_254_740_993n;
const T1 = '11111111-1111-4111-8111-111111111111';
const T2 = '22222222-2222-4222-9222-222222222222';
const A1 = '33333333-3333-4333-a333-333333333333';
const A2 = '44444444-4444-4444-b444-444444444444';
const NOW = 1_700_000_000_000;
const clock = () => NOW;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function memoryDb(): Database {
  const db = new Database(':memory:', { strict: true });
  runMigrations(db, MIGRATIONS);
  cleanups.push(() => db.close());
  return db;
}

async function tempPath(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'usagii-ahp-ledger-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return join(dir, 'ledger.sqlite');
}

function openFile(path: string): Database {
  const db = new Database(path, { create: true, strict: true });
  runMigrations(db, MIGRATIONS);
  return db;
}

function turn(status: 'started' | 'aborted' | 'completed', threadId = T1): AhpEventDraft {
  return { threadId, payload: { kind: 'turn.status', status } };
}

function seqs(frames: readonly AhpEnvelope[]): string[] {
  return frames.map((f) => f.serverSeq);
}

function rowCount(db: Database, sessionId: string): number {
  return (
    db
      .query<{ n: number }, [string]>(
        'SELECT count(*) AS n FROM ahp_event_log WHERE session_id = ?1',
      )
      .get(sessionId)?.n ?? -1
  );
}

function storedSeqs(db: Database, sessionId: string): string[] {
  return db
    .query<{ s: string }, [string]>(
      'SELECT CAST(server_seq AS TEXT) AS s FROM ahp_event_log WHERE session_id = ?1 ORDER BY server_seq',
    )
    .all(sessionId)
    .map((r) => r.s);
}

function seedRaw(db: Database, sessionId: string, seq: bigint): void {
  db.query(
    `INSERT INTO ahp_event_log (session_id, server_seq, thread_id, event_type, payload_json, created_at)
     VALUES (?1, ?2, ?3, 'turn.status', '{"payload":{"kind":"turn.status","status":"started"}}', ?4)`,
  ).run(sessionId, seq, T1, NOW);
}

describe('SequenceLedger', () => {
  test('starts empty with a documented zero state', () => {
    const ledger = new SequenceLedger(memoryDb(), 'host-a', 4, clock);
    expect(ledger.getCurrentSequence()).toBe('0');
    expect(ledger.getOldestSequence()).toBe('0');
    expect(ledger.getMissedEvents('0')).toEqual({
      needsFullReload: false,
      currentServerSeq: '0',
      oldestRetainedSeq: '0',
      events: [],
    });
    expect(ledger.getMissedEvents('1').needsFullReload).toBe(true);
  });

  test('records consecutive canonical sequences with host timestamps and payload-derived event types', () => {
    const db = memoryDb();
    let now = NOW;
    const ledger = new SequenceLedger(db, 'host-a', 8, () => now);
    const first = ledger.record(turn('started'));
    now += 5;
    const batch = ledger.recordBatch([
      { threadId: T2, payload: { kind: 'gate.status', gateId: 'g-1', status: 'pending' } },
      {
        threadId: T2,
        payload: { kind: 'action.result' },
        ack: { status: 'ok', clientActionId: A1 },
      },
    ]);
    expect(first).toEqual({
      serverSeq: '1',
      threadId: T1,
      timestamp: NOW,
      payload: { kind: 'turn.status', status: 'started' },
    });
    expect(seqs(batch)).toEqual(['2', '3']);
    expect(batch.map((f) => f.timestamp)).toEqual([NOW + 5, NOW + 5]);
    expect(ledger.getCurrentSequence()).toBe('3');
    expect(
      db
        .query<{ event_type: string }, []>(
          'SELECT event_type FROM ahp_event_log ORDER BY server_seq',
        )
        .all()
        .map((r) => r.event_type),
    ).toEqual(['turn.status', 'gate.status', 'action.result']);
    expect(ledger.recordBatch([])).toEqual([]);
    expect(ledger.getCurrentSequence()).toBe('3');
  });

  test('file-backed reopen replays identical envelopes and ACKs', async () => {
    const path = await tempPath();
    let db = openFile(path);
    const drafts: AhpEventDraft[] = [
      {
        threadId: T1,
        payload: { kind: 'action.result' },
        ack: { status: 'ok', clientActionId: A1 },
      },
      {
        threadId: T1,
        payload: { kind: 'action.result' },
        ack: {
          status: 'rejected',
          clientActionId: A2,
          errorCode: 'MUTEX_LOCKED',
          errorReason: 'mutex contention',
        },
      },
      {
        threadId: T2,
        payload: { kind: 'action.result' },
        ack: { status: 'rejected', clientActionId: A1, errorCode: 'THREAD_NOT_FOUND' },
      },
      {
        threadId: T2,
        payload: { kind: 'checklist.status', checklistItemId: 'c-1', completed: true },
      },
    ];
    let written: AhpEnvelope[];
    try {
      written = new SequenceLedger(db, 'host-a', 16, clock).recordBatch(drafts);
    } finally {
      db.close();
    }
    db = openFile(path);
    try {
      const reopened = new SequenceLedger(db, 'host-a', 16, clock);
      const replay = reopened.getMissedEvents('0');
      expect(replay.needsFullReload).toBe(false);
      expect(replay.events).toEqual(written);
      expect(replay.events[2]?.ack).toEqual({
        status: 'rejected',
        clientActionId: A1,
        errorCode: 'THREAD_NOT_FOUND',
      });
      expect(replay.events[2]?.ack && 'errorReason' in replay.events[2].ack).toBe(false);
      expect('ack' in (replay.events[3] as object)).toBe(false);
      expect(reopened.getCurrentSequence()).toBe('4');
      expect(reopened.record(turn('completed')).serverSeq).toBe('5');
    } finally {
      db.close();
    }
  });

  test('a failure on the second row rolls back the whole batch without consuming a sequence', () => {
    const db = memoryDb();
    const ledger = new SequenceLedger(db, 'host-a', 8, clock);
    ledger.record(turn('started'));
    db.run(`CREATE TRIGGER fail_second BEFORE INSERT ON ahp_event_log
      WHEN NEW.server_seq = 3 BEGIN SELECT RAISE(ABORT, 'boom'); END`);
    expect(() => ledger.recordBatch([turn('aborted'), turn('completed')])).toThrow('boom');
    expect(storedSeqs(db, 'host-a')).toEqual(['1']);
    expect(ledger.getCurrentSequence()).toBe('1');
    expect(seqs(ledger.getMissedEvents('0').events)).toEqual(['1']);
    expect(db.inTransaction).toBe(false);
    db.run('DROP TRIGGER fail_second');
    expect(seqs(ledger.recordBatch([turn('aborted'), turn('completed')]))).toEqual(['2', '3']);
    expect(storedSeqs(db, 'host-a')).toEqual(['1', '2', '3']);
  });

  test('rejects malformed, secret-bearing and client-sequenced drafts before persistence', () => {
    const db = memoryDb();
    const ledger = new SequenceLedger(db, 'host-a', 8, clock);
    const bad: unknown[] = [
      { threadId: 'not-a-uuid', payload: { kind: 'action.result' } },
      { threadId: T1, payload: { kind: 'turn.status', status: 'started', secret: 'sk-live-123' } },
      { threadId: T1, payload: { kind: 'raw.passthrough', text: 'sk-live-123' } },
      {
        threadId: T1,
        payload: { kind: 'action.result' },
        ack: {
          status: 'rejected',
          clientActionId: A1,
          errorCode: 'INTERNAL_ERROR',
          errorReason: 'sk-live-123',
        },
      },
      { threadId: T1, payload: { kind: 'action.result' }, serverSeq: '99' },
      { threadId: T1, payload: { kind: 'action.result' }, timestamp: 1 },
      null,
    ];
    for (const draft of bad) {
      let caught: unknown;
      try {
        ledger.recordBatch([turn('started'), draft as AhpEventDraft]);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(AhpLedgerError);
      expect((caught as AhpLedgerError).code).toBe('INVALID_EVENT');
      expect((caught as Error).message).not.toContain('sk-live');
    }
    expect(rowCount(db, 'host-a')).toBe(0);
    expect(ledger.getCurrentSequence()).toBe('0');
    expect(
      db
        .query<{ n: number }, []>(
          "SELECT count(*) AS n FROM ahp_event_log WHERE payload_json LIKE '%sk-%'",
        )
        .get()?.n,
    ).toBe(0);
    expect(() => new SequenceLedger(db, 'host-a', 8, () => 1.5).record(turn('started'))).toThrow(
      AhpLedgerError,
    );
    expect(ledger.record(turn('started')).serverSeq).toBe('1');
  });

  test('sessions are host-scoped: interleaved sessions each start at 1 and stay isolated', () => {
    const db = memoryDb();
    const a = new SequenceLedger(db, 'host-a', 8, clock);
    const b = new SequenceLedger(db, 'host-b', 8, clock);
    const out: string[] = [];
    for (let i = 0; i < 3; i++) {
      out.push(`a${a.record(turn('started', i % 2 ? T1 : T2)).serverSeq}`);
      out.push(`b${b.record(turn('completed', i % 2 ? T2 : T1)).serverSeq}`);
    }
    expect(out).toEqual(['a1', 'b1', 'a2', 'b2', 'a3', 'b3']);
    expect(
      a
        .getMissedEvents('0')
        .events.every((e) => e.payload.kind === 'turn.status' && e.payload.status === 'started'),
    ).toBe(true);
    expect(
      b
        .getMissedEvents('0')
        .events.every((e) => e.payload.kind === 'turn.status' && e.payload.status === 'completed'),
    ).toBe(true);
    expect(seqs(new SequenceLedger(db, 'host-a', 8, clock).getMissedEvents('0').events)).toEqual([
      '1',
      '2',
      '3',
    ]);
    expect(new SequenceLedger(db, 'host-c', 8, clock).getCurrentSequence()).toBe('0');
  });

  test('allocates up to the signed int64 maximum and rejects overflow without consuming', () => {
    const db = memoryDb();
    seedRaw(db, 'host-max', ABOVE_SAFE_INTEGER);
    seedRaw(db, 'host-max', MAX_I64 - 2n);
    const ledger = new SequenceLedger(db, 'host-max', 4, clock);
    expect(ledger.getCurrentSequence()).toBe((MAX_I64 - 2n).toString());
    expect(ledger.getOldestSequence()).toBe(ABOVE_SAFE_INTEGER.toString());

    const overflowBatch = () =>
      ledger.recordBatch([turn('started'), turn('started'), turn('started')]);
    expect(overflowBatch).toThrow(AhpLedgerError);
    expect(ledger.getCurrentSequence()).toBe((MAX_I64 - 2n).toString());

    expect(seqs(ledger.recordBatch([turn('aborted'), turn('completed')]))).toEqual([
      (MAX_I64 - 1n).toString(),
      MAX_I64.toString(),
    ]);
    let caught: unknown;
    try {
      ledger.record(turn('started'));
    } catch (error) {
      caught = error;
    }
    expect((caught as AhpLedgerError).code).toBe('SEQUENCE_EXHAUSTED');
    expect(storedSeqs(db, 'host-max')).toEqual([
      ABOVE_SAFE_INTEGER.toString(),
      (MAX_I64 - 2n).toString(),
      (MAX_I64 - 1n).toString(),
      MAX_I64.toString(),
    ]);
    expect(seqs(ledger.getMissedEvents((MAX_I64 - 1n).toString()).events)).toEqual([
      MAX_I64.toString(),
    ]);
    expect(ledger.getMissedEvents(MAX_I64.toString())).toMatchObject({
      needsFullReload: false,
      events: [],
    });
    expect(
      seqs(
        new SequenceLedger(db, 'host-max', 4, clock).getMissedEvents(ABOVE_SAFE_INTEGER.toString())
          .events,
      ),
    ).toEqual([(MAX_I64 - 2n).toString(), (MAX_I64 - 1n).toString(), MAX_I64.toString()]);
  });

  test('rejects non-canonical, out-of-range and overlong cursors', () => {
    const ledger = new SequenceLedger(memoryDb(), 'host-a', 4, clock);
    const invalid = [
      '',
      '-1',
      '01',
      '1.0',
      ' 1',
      '1e3',
      '9223372036854775808',
      '99999999999999999999',
      '1'.repeat(100_000),
    ];
    for (const cursor of invalid) {
      let caught: unknown;
      try {
        ledger.getMissedEvents(cursor);
      } catch (error) {
        caught = error;
      }
      expect((caught as AhpLedgerError).code).toBe('INVALID_CURSOR');
    }
    expect(() => ledger.getMissedEvents(1 as unknown as string)).toThrow(AhpLedgerError);
  });

  test('ring wraps in O(1) and enforces oldest-1, zero, too-old and future cursor boundaries', async () => {
    const path = await tempPath();
    let db = openFile(path);
    try {
      const ledger = new SequenceLedger(db, 'host-a', 3, clock);
      ledger.recordBatch([turn('started'), turn('aborted')]);
      expect(seqs(ledger.getMissedEvents('0').events)).toEqual(['1', '2']);
      for (let i = 0; i < 8; i++) ledger.record(turn('completed'));
      expect(ledger.getCurrentSequence()).toBe('10');
      expect(ledger.getOldestSequence()).toBe('8');
      expect(ledger.getMissedEvents('7')).toMatchObject({
        needsFullReload: false,
        currentServerSeq: '10',
        oldestRetainedSeq: '8',
      });
      expect(seqs(ledger.getMissedEvents('7').events)).toEqual(['8', '9', '10']);
      expect(seqs(ledger.getMissedEvents('9').events)).toEqual(['10']);
      expect(ledger.getMissedEvents('10')).toMatchObject({ needsFullReload: false, events: [] });
      for (const cursor of ['6', '1', '0', '11', MAX_I64.toString()]) {
        expect(ledger.getMissedEvents(cursor)).toMatchObject({ needsFullReload: true, events: [] });
      }
    } finally {
      db.close();
    }
    db = openFile(path);
    try {
      const reopened = new SequenceLedger(db, 'host-a', 3, clock);
      expect(reopened.getOldestSequence()).toBe('8');
      expect(seqs(reopened.getMissedEvents('7').events)).toEqual(['8', '9', '10']);
      expect(reopened.getMissedEvents('0').needsFullReload).toBe(true);
      const big = new SequenceLedger(db, 'host-a', 64, clock);
      expect(seqs(big.getMissedEvents('0').events)).toEqual([
        '1',
        '2',
        '3',
        '4',
        '5',
        '6',
        '7',
        '8',
        '9',
        '10',
      ]);
    } finally {
      db.close();
    }
  });

  test('callers cannot mutate the ring through drafts, returned frames or replay arrays', () => {
    const ledger = new SequenceLedger(memoryDb(), 'host-a', 4, clock);
    const draft = {
      threadId: T1,
      payload: { kind: 'turn.status' as const, status: 'started' as 'started' | 'aborted' },
      ack: { status: 'ok' as const, clientActionId: A1 },
    };
    const [frame] = ledger.recordBatch([draft]);
    draft.payload.status = 'aborted';
    draft.ack.clientActionId = A2;
    expect(() => {
      (frame as { serverSeq: string }).serverSeq = '9';
    }).toThrow(TypeError);
    if (!frame) throw new Error('Expected frame');
    expect(() => {
      (frame.payload as unknown as { status: string }).status = 'aborted';
    }).toThrow(TypeError);
    expect(() => {
      (frame.ack as unknown as { clientActionId: string }).clientActionId = A2;
    }).toThrow(TypeError);
    const replay = ledger.getMissedEvents('0');
    expect(() => {
      (replay.events as AhpEnvelope[]).length = 0;
    }).toThrow(TypeError);
    expect(() => {
      (replay.events as AhpEnvelope[]).push({ ...(frame as AhpEnvelope), serverSeq: '7' });
    }).toThrow(TypeError);
    const again = ledger.getMissedEvents('0').events;
    expect(again).toEqual([
      {
        serverSeq: '1',
        threadId: T1,
        timestamp: NOW,
        payload: { kind: 'turn.status', status: 'started' },
        ack: { status: 'ok', clientActionId: A1 },
      },
    ]);
  });

  test('refuses to run inside an outer transaction it cannot commit', () => {
    const db = memoryDb();
    const ledger = new SequenceLedger(db, 'host-a', 4, clock);
    db.run('BEGIN');
    let caught: unknown;
    try {
      ledger.record(turn('started'));
    } catch (error) {
      caught = error;
    }
    db.run('ROLLBACK');
    expect((caught as AhpLedgerError).code).toBe('NESTED_TRANSACTION');
    expect(ledger.getCurrentSequence()).toBe('0');
    expect(ledger.record(turn('started')).serverSeq).toBe('1');
  });

  test('two DB handles writing one session never lose intermediate events', async () => {
    const path = await tempPath();
    const dbX = openFile(path);
    const dbY = new Database(path, { strict: true });
    cleanups.push(() => {
      dbX.close();
      dbY.close();
    });
    const x = new SequenceLedger(dbX, 'host-a', 3, clock);
    const y = new SequenceLedger(dbY, 'host-a', 3, clock);
    expect(x.record(turn('started')).serverSeq).toBe('1');
    expect(y.record(turn('aborted')).serverSeq).toBe('2');
    expect(x.record(turn('completed')).serverSeq).toBe('3');
    expect(seqs(x.getMissedEvents('0').events)).toEqual(['1', '2', '3']);
    expect(seqs(y.getMissedEvents('0').events)).toEqual(['1', '2', '3']);
    expect(y.getCurrentSequence()).toBe('3');

    for (let i = 0; i < 5; i++) y.record(turn('started', T2));
    expect(x.getCurrentSequence()).toBe('8');
    expect(x.getOldestSequence()).toBe('6');
    x.record(turn('completed'));
    expect(seqs(x.getMissedEvents('6').events)).toEqual(['7', '8', '9']);
    expect(x.getMissedEvents('6').events.map((e) => e.threadId)).toEqual([T2, T2, T1]);
  });

  test('concurrent calls across ledgers allocate contiguous, duplicate-free sequences', async () => {
    const path = await tempPath();
    const dbX = openFile(path);
    const dbY = new Database(path, { strict: true });
    cleanups.push(() => {
      dbX.close();
      dbY.close();
    });
    const x = new SequenceLedger(dbX, 'host-a', 128, clock);
    const y = new SequenceLedger(dbY, 'host-a', 128, clock);
    const results = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        Promise.resolve().then(() =>
          i % 3 === 0
            ? (i % 2 ? x : y).recordBatch([turn('started'), turn('completed')])
            : [(i % 2 ? x : y).record(turn('aborted'))],
        ),
      ),
    );
    const allocated = results.flat().map((f) => BigInt(f.serverSeq));
    const expected = Array.from({ length: 80 }, (_, i) => BigInt(i + 1));
    expect(new Set(allocated).size).toBe(80);
    expect([...allocated].sort((p, q) => (p < q ? -1 : p > q ? 1 : 0))).toEqual(expected);
    expect(storedSeqs(dbX, 'host-a')).toEqual(expected.map(String));
    expect(seqs(x.getMissedEvents('0').events)).toEqual(expected.map(String));
    expect(seqs(y.getMissedEvents('0').events)).toEqual(expected.map(String));
  });

  test('validates constructor arguments', () => {
    const db = memoryDb();
    expect(() => new SequenceLedger(db, '', 4)).toThrow(AhpLedgerError);
    expect(() => new SequenceLedger(db, 'host-a', 0)).toThrow(AhpLedgerError);
    expect(() => new SequenceLedger(db, 'host-a', 1.5)).toThrow(AhpLedgerError);
    expect(new SequenceLedger(db, 'host-a').getCurrentSequence()).toBe('0');
  });
});
