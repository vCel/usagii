import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Migration } from '../../src/db/migrations';
import { currentSchemaVersion, runMigrations } from '../../src/db/migrations';
import { MIGRATIONS } from '../../src/db/migrations/index';

const V15_PATH = '../../src/db/migrations/0015-ahp-sequences';

interface V15Module {
  m0015AhpSequences: Migration;
}

async function loadV15(): Promise<V15Module> {
  return (await import(V15_PATH)) as V15Module;
}

const THROUGH_V14 = MIGRATIONS.slice(0, 14);
const ABOVE_SAFE_INTEGER = 9_007_199_254_740_993n;
const MAX_I64 = 9_223_372_036_854_775_807n;
const AHP_INDEX = 'idx_ahp_event_log_session_thread';

function memoryDb(): Database {
  return new Database(':memory:', { strict: true });
}

function tableExists(db: Database, name: string): boolean {
  const row = db
    .query<{ n: number }, [string]>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?1",
    )
    .get(name);
  return row?.n === 1;
}

function indexExists(db: Database, name: string): boolean {
  const row = db
    .query<{ n: number }, [string]>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'index' AND name = ?1",
    )
    .get(name);
  return row?.n === 1;
}

function seedLegacyData(db: Database): void {
  db.run(
    `INSERT INTO event_log (
       event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
       actor_id, preset_id, preset_version, idempotency_key, created_at
     ) VALUES (
       'event-ahp-legacy', 'thread-legacy', 'turn-legacy', 1, 'text.range', 1, '{"text":"legacy"}',
       'actor-legacy', 'builder', 1, 'delivery-ahp-legacy', 1_700_000_000_000
     )`,
  );
  db.run(
    `INSERT INTO turn_token_usage (turn_id, thread_id, input_tokens, output_tokens, updated_at)
     VALUES ('turn-legacy', 'thread-legacy', 11, 22, 1_700_000_000_000)`,
  );
}

function legacyData(db: Database) {
  return {
    journal: db.query('SELECT * FROM event_log ORDER BY seq').all(),
    tokenUsage: db.query('SELECT * FROM turn_token_usage ORDER BY turn_id').all(),
    settings: db.query('SELECT * FROM context_settings ORDER BY id').all(),
  };
}

function insertAhpEvent(
  db: Database,
  changes: Partial<
    Record<
      'session_id' | 'server_seq' | 'thread_id' | 'event_type' | 'payload_json' | 'created_at',
      string | number | bigint | null
    >
  > = {},
): void {
  const row = {
    session_id: 'session-1',
    server_seq: 1 as number | bigint,
    thread_id: 'thread-1',
    event_type: 'turn.appended',
    payload_json: '{"kind":"text","text":"hi"}',
    created_at: 1_700_000_000_000,
    ...changes,
  };
  db.run(
    `INSERT INTO ahp_event_log (session_id, server_seq, thread_id, event_type, payload_json, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    [
      row.session_id,
      row.server_seq,
      row.thread_id,
      row.event_type,
      row.payload_json,
      row.created_at,
    ],
  );
}

function serverSeqs(db: Database, sessionId: string): bigint[] {
  // bun:sqlite widens i64 values past Number.MAX_SAFE_INTEGER into lossy numbers; read as text.
  return db
    .query<{ seq_text: string }, [string]>(
      'SELECT CAST(server_seq AS TEXT) AS seq_text FROM ahp_event_log WHERE session_id = ?1 ORDER BY server_seq',
    )
    .all(sessionId)
    .map((row) => BigInt(row.seq_text));
}

describe('Migration 15: AHP session event sequences', () => {
  test('production registry appends ahp-sequences at version 15 before later migrations', async () => {
    const { m0015AhpSequences } = await loadV15();
    expect(m0015AhpSequences.version).toBe(15);
    expect(m0015AhpSequences.name).toBe('ahp-sequences');
    expect(MIGRATIONS[14]).toBe(m0015AhpSequences);
    expect(MIGRATIONS.slice(0, 15).map((m) => m.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
    ]);
  });

  test('a fresh database applies migration 15 and creates the STRICT ahp_event_log table', async () => {
    await loadV15();
    const db = memoryDb();
    const throughV15 = MIGRATIONS.slice(0, 15);
    const applied = runMigrations(db, throughV15);
    expect(applied).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(currentSchemaVersion(db)).toBe(15);
    expect(runMigrations(db, throughV15)).toEqual([]);
    expect(tableExists(db, 'ahp_event_log')).toBe(true);

    const strict = db
      .query<{ name: string; strict: number }, []>(
        "SELECT name, strict FROM pragma_table_list WHERE name = 'ahp_event_log'",
      )
      .all();
    expect(strict).toEqual([{ name: 'ahp_event_log', strict: 1 }]);

    expect(
      db
        .query<{ name: string; type: string; notnull: number }, []>(
          'SELECT name, type, "notnull" FROM pragma_table_info(\'ahp_event_log\') ORDER BY cid',
        )
        .all(),
    ).toEqual([
      { name: 'session_id', type: 'TEXT', notnull: 1 },
      { name: 'server_seq', type: 'INTEGER', notnull: 1 },
      { name: 'thread_id', type: 'TEXT', notnull: 1 },
      { name: 'event_type', type: 'TEXT', notnull: 1 },
      { name: 'payload_json', type: 'TEXT', notnull: 1 },
      { name: 'created_at', type: 'INTEGER', notnull: 1 },
    ]);
    expect(
      db
        .query("SELECT name FROM pragma_table_info('ahp_event_log') WHERE pk > 0 ORDER BY pk")
        .all(),
    ).toEqual([{ name: 'session_id' }, { name: 'server_seq' }]);
  });

  test('the scoped replay index covers session_id, thread_id, server_seq', async () => {
    await loadV15();
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    expect(
      db
        .query<{ name: string; tbl_name: string }, [string]>(
          "SELECT name, tbl_name FROM sqlite_master WHERE type = 'index' AND name = ?1",
        )
        .get(AHP_INDEX),
    ).toEqual({ name: AHP_INDEX, tbl_name: 'ahp_event_log' });
    expect(
      db
        .query<{ name: string }, [string]>('SELECT name FROM pragma_index_info(?1) ORDER BY seqno')
        .all(AHP_INDEX),
    ).toEqual([{ name: 'session_id' }, { name: 'thread_id' }, { name: 'server_seq' }]);
  });

  test('upgrade from v14 preserves legacy rows and rollback removes only the new schema', async () => {
    const { m0015AhpSequences } = await loadV15();
    const db = memoryDb();
    expect(runMigrations(db, THROUGH_V14)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    seedLegacyData(db);
    const before = legacyData(db);

    expect(runMigrations(db, MIGRATIONS.slice(0, 15))).toEqual([15]);
    expect(currentSchemaVersion(db)).toBe(15);
    expect(legacyData(db)).toEqual(before);
    expect(tableExists(db, 'ahp_event_log')).toBe(true);

    m0015AhpSequences.down(db);
    expect(tableExists(db, 'ahp_event_log')).toBe(false);
    expect(indexExists(db, AHP_INDEX)).toBe(false);
    expect(legacyData(db)).toEqual(before);
    expect(currentSchemaVersion(db)).toBe(15);

    m0015AhpSequences.up(db);
    expect(tableExists(db, 'ahp_event_log')).toBe(true);
    expect(indexExists(db, AHP_INDEX)).toBe(true);
    expect(legacyData(db)).toEqual(before);
  });

  test('two sessions may reuse a sequence but duplicate session pairs are rejected', async () => {
    await loadV15();
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    insertAhpEvent(db, { session_id: 'session-a', server_seq: 7 });
    insertAhpEvent(db, { session_id: 'session-b', server_seq: 7 });
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM ahp_event_log').get()?.n).toBe(2);

    expect(() => insertAhpEvent(db, { session_id: 'session-a', server_seq: 7 })).toThrow();
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM ahp_event_log').get()?.n).toBe(2);
    expect(serverSeqs(db, 'session-a')).toEqual([7n]);
    expect(serverSeqs(db, 'session-b')).toEqual([7n]);
  });

  test('rejects non-positive and non-integer sequences, and invalid payloads', async () => {
    await loadV15();
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    insertAhpEvent(db);
    const invalid = [
      { server_seq: 0 },
      { server_seq: -1 },
      { server_seq: 1.5 },
      { server_seq: null },
      { payload_json: '{not-json' },
      { payload_json: null },
      { session_id: null },
      { thread_id: null },
      { event_type: null },
      { created_at: null },
      { created_at: 1.5 },
    ];
    for (const change of invalid) {
      expect(() => insertAhpEvent(db, change)).toThrow();
    }
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM ahp_event_log').get()?.n).toBe(1);
  });

  test('stores sequences beyond the JS safe integer range exactly', async () => {
    await loadV15();
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    insertAhpEvent(db, { session_id: 'session-big', server_seq: ABOVE_SAFE_INTEGER });
    insertAhpEvent(db, { session_id: 'session-big', server_seq: MAX_I64 });

    const stored = db
      .query<{ seq_text: string }, [string]>(
        'SELECT CAST(server_seq AS TEXT) AS seq_text FROM ahp_event_log WHERE session_id = ?1 ORDER BY server_seq',
      )
      .all('session-big');
    expect(stored.map((row) => row.seq_text)).toEqual(['9007199254740993', '9223372036854775807']);
    expect(serverSeqs(db, 'session-big')).toEqual([ABOVE_SAFE_INTEGER, MAX_I64]);
  });

  test('rows persist across close and reopen of a real database file', async () => {
    await loadV15();
    const dir = await mkdtemp(join(tmpdir(), 'usagii-ahp-mig-'));
    const path = join(dir, 'ahp.sqlite');
    let db = new Database(path, { create: true, strict: true });
    try {
      expect(runMigrations(db, MIGRATIONS.slice(0, 15))).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
      ]);
      insertAhpEvent(db, { session_id: 'session-persist', server_seq: 1 });
      insertAhpEvent(db, { session_id: 'session-persist', server_seq: 2 });
      insertAhpEvent(db, {
        session_id: 'session-persist',
        server_seq: ABOVE_SAFE_INTEGER,
        thread_id: 'thread-big',
      });
    } finally {
      db.close();
    }

    db = new Database(path, { strict: true });
    try {
      expect(currentSchemaVersion(db)).toBe(15);
      expect(tableExists(db, 'ahp_event_log')).toBe(true);
      expect(indexExists(db, AHP_INDEX)).toBe(true);
      expect(serverSeqs(db, 'session-persist')).toEqual([1n, 2n, ABOVE_SAFE_INTEGER]);
      expect(
        db
          .query<{ thread_id: string }, [string | bigint]>(
            'SELECT thread_id FROM ahp_event_log WHERE server_seq = ?1',
          )
          .get(ABOVE_SAFE_INTEGER),
      ).toEqual({ thread_id: 'thread-big' });
    } finally {
      db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
