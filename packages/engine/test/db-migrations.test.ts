import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILTIN_THEMES, DEFAULT_APPEARANCE_SETTINGS, evaluateThemeContrast } from '@usagii/shared';
import { DbError } from '../src/db/errors';
import { currentSchemaVersion, type Migration, runMigrations } from '../src/db/migrations';
import { m0001Initial } from '../src/db/migrations/0001-initial';
import { m0002AppearanceAndThemes } from '../src/db/migrations/0002-appearance-and-themes';
import { m0003EventJournal } from '../src/db/migrations/0003-event-journal';
import { m0004DurableTurns } from '../src/db/migrations/0004-durable-turns';
import { MIGRATIONS } from '../src/db/migrations/index';

const V2_MIGRATIONS = [m0001Initial, m0002AppearanceAndThemes];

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

function versions(db: Database): Array<{ version: number; name: string }> {
  return db
    .query<{ version: number; name: string }, []>(
      'SELECT version, name FROM schema_version ORDER BY version',
    )
    .all();
}

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof DbError) return error.code;
    throw error;
  }
  return undefined;
}

function seededV2(): Database {
  const db = memoryDb();
  expect(runMigrations(db, V2_MIGRATIONS)).toEqual([1, 2]);
  const themeId = `import-${'a'.repeat(64)}`;
  const sourcePath = 'C:\\themes\\journal-sentinel.json';
  const digest = 'b'.repeat(64);
  const tokens = { ...BUILTIN_THEMES['usagii-dark'], '--ura-bg-canvas': '#181614' };
  const snapshot = {
    themeId,
    label: 'Journal sentinel',
    sourcePath,
    sourceApp: 'file',
    digest,
    slotKind: 'dark',
    tokens,
    tokenColors: [],
    failingAaPairs: evaluateThemeContrast(tokens),
  };
  db.run("INSERT INTO profile_meta (meta_key, meta_value) VALUES ('sentinel', 'v2 profile')");
  db.run(
    'INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json) VALUES (?1, ?2, ?3, ?4, ?5)',
    [themeId, sourcePath, snapshot.sourceApp, digest, JSON.stringify(snapshot)],
  );
  db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = 1', [
    JSON.stringify({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      darkSlot: themeId,
      reduceTransparency: true,
    }),
  ]);
  return db;
}

function v2Data(db: Database) {
  return {
    metadata: db.query('SELECT * FROM profile_meta ORDER BY meta_key').all(),
    appearance: db.query('SELECT * FROM appearance_settings ORDER BY id').all(),
    themes: db.query('SELECT * FROM theme_snapshots ORDER BY theme_id').all(),
  };
}

function schemaObjects(db: Database) {
  return db
    .query(
      "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' ORDER BY name",
    )
    .all();
}

const event = {
  seq: null,
  event_id: 'event-1',
  thread_id: 'thread-1',
  turn_id: 'turn-1',
  thread_rev: 1,
  kind: 'text.range',
  payload_v: 1,
  payload_json: '{"start":0,"text":"journal sentinel"}',
  actor_id: 'actor-1',
  preset_id: 'builder',
  preset_version: 1,
  idempotency_key: 'delivery-1',
  created_at: 1_700_000_000_000,
};

function insertEvent(
  db: Database,
  changes: Partial<Record<keyof typeof event, string | number | null>> = {},
): void {
  db.run(
    `INSERT INTO event_log (
       seq, event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
       actor_id, preset_id, preset_version, idempotency_key, created_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)`,
    Object.values({ ...event, ...changes }),
  );
}

let secondCalls = 0;
const second: Migration = {
  version: 2,
  name: 'second',
  up(db) {
    secondCalls++;
    db.run('CREATE TABLE second_probe (id INTEGER PRIMARY KEY)');
  },
  down(db) {
    db.run('DROP TABLE second_probe');
  },
};

describe('runMigrations', () => {
  test('MIGRATIONS registers initial, appearance-and-themes, and event-journal in order', () => {
    expect(MIGRATIONS[0]).toBe(m0001Initial);
    expect(m0001Initial.version).toBe(1);
    expect(m0001Initial.name).toBe('initial');
    expect(MIGRATIONS.map((m) => ({ version: m.version, name: m.name }))).toEqual([
      { version: 1, name: 'initial' },
      { version: 2, name: 'appearance-and-themes' },
      { version: 3, name: 'event-journal' },
      { version: 4, name: 'durable-turns' },
      { version: 5, name: 'thread-ops' },
      { version: 6, name: 'acp-runtime' },
      { version: 7, name: 'projects' },
      { version: 8, name: 'provider_registry' },
      { version: 9, name: 'parallel_fusion' },
      { version: 10, name: 'extensibility' },
      { version: 11, name: 'automation' },
      { version: 12, name: 'browser_tabs' },
      { version: 13, name: 'custom_endpoints' },
      { version: 14, name: 'context-and-cache' },
      { version: 15, name: 'ahp-sequences' },
      { version: 16, name: 'installed-tools' },
      { version: 17, name: 'provider_multi_bindings' },
      { version: 18, name: 'subscription_providers' },
      { version: 19, name: 'provider_removed_models' },
      { version: 20, name: 'fix_groq_api_url' },
      { version: 21, name: 'context-snapshots' },
      { version: 22, name: 'queued-followups' },
      { version: 23, name: 'subagents' },
      { version: 24, name: 'event-pinning-and-fts' },
      { version: 25, name: 'subagent-settings' },
      { version: 26, name: 'subagent-enabled' },
      { version: 27, name: 'usage-rail-settings' },
      { version: 28, name: 'legacy-theme-ids' },
      { version: 29, name: 'drop-direct-bindings' },
      { version: 30, name: 'turn-checkpoints' },
      { version: 31, name: 'checkpoint-rewind-progress' },
      { version: 32, name: 'checkpoint-rewind-steps' },
      { version: 33, name: 'checkpoint-ignored-at-capture' },
      { version: 34, name: 'project-settings' },
    ]);
  });

  test('a fresh database migrates through every version and records each migration', () => {
    const db = memoryDb();
    const applied = runMigrations(db, MIGRATIONS);
    expect(tableExists(db, 'profile_meta')).toBe(true);
    expect(tableExists(db, 'appearance_settings')).toBe(true);
    expect(tableExists(db, 'theme_snapshots')).toBe(true);
    expect(runMigrations(db, MIGRATIONS)).toEqual([]);
    expect(applied).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    expect(currentSchemaVersion(db)).toBe(34);
    expect(versions(db)).toEqual([
      { version: 1, name: 'initial' },
      { version: 2, name: 'appearance-and-themes' },
      { version: 3, name: 'event-journal' },
      { version: 4, name: 'durable-turns' },
      { version: 5, name: 'thread-ops' },
      { version: 6, name: 'acp-runtime' },
      { version: 7, name: 'projects' },
      { version: 8, name: 'provider_registry' },
      { version: 9, name: 'parallel_fusion' },
      { version: 10, name: 'extensibility' },
      { version: 11, name: 'automation' },
      { version: 12, name: 'browser_tabs' },
      { version: 13, name: 'custom_endpoints' },
      { version: 14, name: 'context-and-cache' },
      { version: 15, name: 'ahp-sequences' },
      { version: 16, name: 'installed-tools' },
      { version: 17, name: 'provider_multi_bindings' },
      { version: 18, name: 'subscription_providers' },
      { version: 19, name: 'provider_removed_models' },
      { version: 20, name: 'fix_groq_api_url' },
      { version: 21, name: 'context-snapshots' },
      { version: 22, name: 'queued-followups' },
      { version: 23, name: 'subagents' },
      { version: 24, name: 'event-pinning-and-fts' },
      { version: 25, name: 'subagent-settings' },
      { version: 26, name: 'subagent-enabled' },
      { version: 27, name: 'usage-rail-settings' },
      { version: 28, name: 'legacy-theme-ids' },
      { version: 29, name: 'drop-direct-bindings' },
      { version: 30, name: 'turn-checkpoints' },
      { version: 31, name: 'checkpoint-rewind-progress' },
      { version: 32, name: 'checkpoint-rewind-steps' },
      { version: 33, name: 'checkpoint-ignored-at-capture' },
      { version: 34, name: 'project-settings' },
    ]);
    expect(versions(db)).toHaveLength(34);
  });

  test('an existing v1 database upgrades to v2 without disturbing profile_meta', () => {
    const db = memoryDb();
    expect(runMigrations(db, [m0001Initial])).toEqual([1]);
    db.run("INSERT INTO profile_meta (meta_key, meta_value) VALUES ('sentinel', 'preserved')");

    expect(runMigrations(db, V2_MIGRATIONS)).toEqual([2]);
    expect(runMigrations(db, V2_MIGRATIONS)).toEqual([]);
    expect(currentSchemaVersion(db)).toBe(2);
    expect(versions(db)).toEqual([
      { version: 1, name: 'initial' },
      { version: 2, name: 'appearance-and-themes' },
    ]);

    const sentinel = db
      .query<{ meta_value: string }, []>(
        "SELECT meta_value FROM profile_meta WHERE meta_key = 'sentinel'",
      )
      .get();
    expect(sentinel?.meta_value).toBe('preserved');
  });

  test('migration 0002 creates STRICT tables, seeds singleton defaults, and enforces constraints', () => {
    const db = memoryDb();
    expect(runMigrations(db, V2_MIGRATIONS)).toEqual([1, 2]);

    const strictTables = db
      .query<{ name: string; strict: number }, []>(
        "SELECT name, strict FROM pragma_table_list WHERE name IN ('appearance_settings', 'theme_snapshots') ORDER BY name",
      )
      .all();
    expect(strictTables).toEqual([
      { name: 'appearance_settings', strict: 1 },
      { name: 'theme_snapshots', strict: 1 },
    ]);

    const rows = db
      .query<{ id: number; settings_json: string }, []>(
        'SELECT id, settings_json FROM appearance_settings',
      )
      .all();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(1);
    // 0002 is frozen: it still seeds the pre-rename ids, which 0028 rewrites.
    expect(JSON.parse(rows[0]?.settings_json ?? 'null')).toEqual({
      mode: 'system',
      lightSlot: 'uraura-warm-light',
      darkSlot: 'uraura-dark',
      reduceMotion: 'system',
      highContrast: 'system',
      reduceTransparency: false,
    });

    expect(() =>
      db.run("INSERT INTO appearance_settings (id, settings_json) VALUES (2, '{}')"),
    ).toThrow();
    expect(() =>
      db.run("UPDATE appearance_settings SET settings_json = '{not-json' WHERE id = 1"),
    ).toThrow();
    expect(() =>
      db.run(
        "INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json) VALUES ('t1', 'C:\\\\theme.json', 'file', ?1, '{not-json')",
        ['a'.repeat(64)],
      ),
    ).toThrow();
  });

  test('a seeded v2 database applies only v3 and preserves metadata, appearance, and imported themes', () => {
    const db = seededV2();
    const before = v2Data(db);
    const v3Only = [...V2_MIGRATIONS, m0003EventJournal];
    const applied = runMigrations(db, v3Only);
    expect(v2Data(db)).toEqual(before);
    expect(applied).toEqual([3]);
    expect(runMigrations(db, v3Only)).toEqual([]);
    expect(currentSchemaVersion(db)).toBe(3);
  });

  test('migration 0003 creates STRICT journal tables with event and receipt primary keys', () => {
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    const strictTables = db
      .query(
        "SELECT name, strict FROM pragma_table_list WHERE name IN ('event_log', 'command_receipt') ORDER BY name",
      )
      .all();
    expect(strictTables).toEqual([
      { name: 'command_receipt', strict: 1 },
      { name: 'event_log', strict: 1 },
    ]);
    expect(
      db.query("SELECT name, type FROM pragma_table_info('event_log') WHERE pk > 0").all(),
    ).toEqual([{ name: 'seq', type: 'INTEGER' }]);
    expect(
      db
        .query("SELECT name FROM pragma_table_info('command_receipt') WHERE pk > 0 ORDER BY pk")
        .all(),
    ).toEqual([{ name: 'principal_id' }, { name: 'cmd_id' }]);
    const receiptData = db
      .query<{ type: string }, []>(
        `SELECT type FROM pragma_table_info('command_receipt') WHERE pk = 0 AND "notnull" = 1`,
      )
      .all();
    expect(receiptData.filter(({ type }) => type === 'INTEGER').length).toBeGreaterThanOrEqual(2);
    expect(receiptData.some(({ type }) => type === 'TEXT' || type === 'BLOB')).toBe(true);
  });

  test('event_log assigns positive ordered sequences and enforces journal constraints', () => {
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    insertEvent(db);
    insertEvent(db, {
      event_id: 'event-2',
      thread_id: 'thread-2',
      turn_id: null,
      kind: 'thread.created',
    });
    insertEvent(db, { event_id: 'event-3', thread_rev: 2, idempotency_key: 'delivery-2' });
    const rows = db
      .query<{ seq: number; event_id: string; turn_id: string | null }, []>(
        'SELECT seq, event_id, turn_id FROM event_log ORDER BY seq',
      )
      .all();
    expect(rows.map(({ event_id, turn_id }) => ({ event_id, turn_id }))).toEqual([
      { event_id: 'event-1', turn_id: 'turn-1' },
      { event_id: 'event-2', turn_id: null },
      { event_id: 'event-3', turn_id: 'turn-1' },
    ]);
    let previous = 0;
    for (const { seq } of rows) {
      expect(Number.isInteger(seq)).toBe(true);
      expect(seq).toBeGreaterThan(previous);
      previous = seq;
    }

    expect(() => insertEvent(db, { thread_id: 'thread-3' })).toThrow();
    expect(() => insertEvent(db, { event_id: 'event-4', idempotency_key: 'delivery-4' })).toThrow();
    expect(() => insertEvent(db, { event_id: 'event-4', thread_rev: 3 })).toThrow();

    const unused = { event_id: 'event-4', thread_rev: 3, idempotency_key: 'delivery-4' };
    const invalid = [
      { seq: 0 },
      { seq: -1 },
      { event_id: null },
      { thread_id: null },
      { thread_rev: null },
      { thread_rev: 0 },
      { thread_rev: -1 },
      { kind: null },
      { payload_v: null },
      { payload_v: 2 },
      { payload_json: null },
      { payload_json: '{not-json' },
      { actor_id: null },
      { preset_id: null },
      { preset_version: null },
      { preset_version: 0 },
      { preset_version: -1 },
      { idempotency_key: null },
      { created_at: null },
      { created_at: 1.5 },
    ];
    for (const change of invalid) {
      expect(() => insertEvent(db, { ...unused, ...change })).toThrow();
    }
    expect(db.query('SELECT seq, event_id, turn_id FROM event_log ORDER BY seq').all()).toEqual(
      rows,
    );
  });

  test('0003 rollback removes only its schema objects from an upgraded test copy', async () => {
    const original = seededV2();
    const tempDir = await mkdtemp(join(tmpdir(), 'usagii-migration-'));
    const tempPath = join(tempDir, 'copy.sqlite');
    let copy: Database | undefined;
    try {
      await Bun.write(tempPath, original.serialize());
      copy = new Database(tempPath, { strict: true });
      const before = schemaObjects(original);
      const data = v2Data(original);
      const v3Only = [...V2_MIGRATIONS, m0003EventJournal];
      runMigrations(copy, v3Only);
      const migration = v3Only.find((m) => m.version === 3);
      expect(migration).toBeDefined();
      const history = copy.query('SELECT * FROM schema_version ORDER BY version').all();
      migration?.down(copy);

      expect(schemaObjects(copy)).toEqual(before);
      expect(v2Data(copy)).toEqual(data);
      expect(copy.query('SELECT * FROM schema_version ORDER BY version').all()).toEqual(history);
      expect(currentSchemaVersion(original)).toBe(2);
    } finally {
      copy?.close();
      original.close();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  test('N to N+1 runs once and is recorded with a timestamp', () => {
    const db = memoryDb();
    runMigrations(db, [m0001Initial]);
    secondCalls = 0;
    expect(runMigrations(db, [m0001Initial, second])).toEqual([2]);
    expect(runMigrations(db, [m0001Initial, second])).toEqual([]);
    expect(secondCalls).toBe(1);
    expect(versions(db)).toEqual([
      { version: 1, name: 'initial' },
      { version: 2, name: 'second' },
    ]);
    const row = db
      .query<{ applied_at: string }, []>('SELECT applied_at FROM schema_version WHERE version = 2')
      .get();
    expect(row?.applied_at ?? '').toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('a failing migration rolls back and leaves the version unchanged', () => {
    const db = memoryDb();
    runMigrations(db, [m0001Initial]);
    const broken: Migration = {
      version: 2,
      name: 'broken',
      up(d) {
        d.run('CREATE TABLE second_probe (id INTEGER PRIMARY KEY)');
        throw new Error('boom');
      },
      down() {},
    };
    expect(() => runMigrations(db, [m0001Initial, broken])).toThrow('boom');
    expect(currentSchemaVersion(db)).toBe(1);
    expect(tableExists(db, 'second_probe')).toBe(false);
  });

  test('a database newer than the known migrations is rejected explicitly', () => {
    const db = memoryDb();
    runMigrations(db, [m0001Initial, second]);
    expect(codeOf(() => runMigrations(db, [m0001Initial]))).toBe('schema_too_new');
  });

  test('a migration list that is not 1..N in order is rejected', () => {
    expect(codeOf(() => runMigrations(memoryDb(), [second]))).toBe('bad_migrations');
  });

  test('0001 has an isolated rollback path', () => {
    const db = memoryDb();
    runMigrations(db, [m0001Initial]);
    m0001Initial.down(db);
    expect(tableExists(db, 'profile_meta')).toBe(false);
  });

  test('0002 rollback drops only appearance tables and keeps profile_meta', () => {
    const db = memoryDb();
    expect(runMigrations(db, V2_MIGRATIONS)).toEqual([1, 2]);
    db.run("INSERT INTO profile_meta (meta_key, meta_value) VALUES ('sentinel', 'kept')");

    const m2 = V2_MIGRATIONS.find((m) => m.version === 2);
    expect(m2).toBeDefined();
    m2?.down(db);

    expect(tableExists(db, 'appearance_settings')).toBe(false);
    expect(tableExists(db, 'theme_snapshots')).toBe(false);
    expect(tableExists(db, 'profile_meta')).toBe(true);
    const sentinel = db
      .query<{ meta_value: string }, []>(
        "SELECT meta_value FROM profile_meta WHERE meta_key = 'sentinel'",
      )
      .get();
    expect(sentinel?.meta_value).toBe('kept');
  });
});

describe('S2.11 v4 durable migration (RED until S2.15)', () => {
  const v4Path = '../src/db/migrations/0004-durable-turns';

  interface V4Module {
    m0004DurableTurns: Migration;
  }

  async function loadV4(): Promise<V4Module> {
    return (await import(v4Path)) as V4Module;
  }

  function v3Data(db: Database) {
    return {
      journal: db
        .query(
          'SELECT seq, event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json, actor_id, preset_id, preset_version, idempotency_key, created_at FROM event_log ORDER BY seq',
        )
        .all(),
      receipts: db.query('SELECT * FROM command_receipt ORDER BY principal_id, cmd_id').all(),
      metadata: db.query('SELECT * FROM profile_meta ORDER BY meta_key').all(),
      appearance: db.query('SELECT * FROM appearance_settings ORDER BY id').all(),
      themes: db.query('SELECT * FROM theme_snapshots ORDER BY theme_id').all(),
    };
  }

  test('production registry includes migrations 1 through 16', async () => {
    await loadV4();
    expect(MIGRATIONS.map((m) => m.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    expect(
      currentSchemaVersion(
        (() => {
          const db = memoryDb();
          runMigrations(db, MIGRATIONS);
          return db;
        })(),
      ),
    ).toBe(34);
  });

  test('a fresh database applies migrations 1-16 and creates the durable projections', async () => {
    await loadV4();
    const db = memoryDb();
    expect(runMigrations(db, MIGRATIONS)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    for (const table of ['thread', 'turn', 'checklist_item']) {
      expect(tableExists(db, table)).toBe(true);
    }
    expect(currentSchemaVersion(db)).toBe(34);
  });

  test('a seeded v3 database applies 4-16 with byte-identical journal rows, receipts and appearance sentinels', async () => {
    await loadV4();
    const db = seededV2();
    runMigrations(db, [...V2_MIGRATIONS, m0003EventJournal]);
    insertEvent(db, { event_id: 'event-v3', idempotency_key: 'delivery-v3' });
    db.run(
      `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
       VALUES ('p1', 'cmd-v3', ?1, 1, 1)`,
      ['c'.repeat(64)],
    );
    const before = v3Data(db);
    expect(runMigrations(db, MIGRATIONS)).toEqual([
      4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28,
      29, 30, 31, 32, 33, 34,
    ]);
    expect(v3Data(db)).toEqual(before);
    expect(versions(db)).toEqual([
      { version: 1, name: 'initial' },
      { version: 2, name: 'appearance-and-themes' },
      { version: 3, name: 'event-journal' },
      { version: 4, name: 'durable-turns' },
      { version: 5, name: 'thread-ops' },
      { version: 6, name: 'acp-runtime' },
      { version: 7, name: 'projects' },
      { version: 8, name: 'provider_registry' },
      { version: 9, name: 'parallel_fusion' },
      { version: 10, name: 'extensibility' },
      { version: 11, name: 'automation' },
      { version: 12, name: 'browser_tabs' },
      { version: 13, name: 'custom_endpoints' },
      { version: 14, name: 'context-and-cache' },
      { version: 15, name: 'ahp-sequences' },
      { version: 16, name: 'installed-tools' },
      { version: 17, name: 'provider_multi_bindings' },
      { version: 18, name: 'subscription_providers' },
      { version: 19, name: 'provider_removed_models' },
      { version: 20, name: 'fix_groq_api_url' },
      { version: 21, name: 'context-snapshots' },
      { version: 22, name: 'queued-followups' },
      { version: 23, name: 'subagents' },
      { version: 24, name: 'event-pinning-and-fts' },
      { version: 25, name: 'subagent-settings' },
      { version: 26, name: 'subagent-enabled' },
      { version: 27, name: 'usage-rail-settings' },
      { version: 28, name: 'legacy-theme-ids' },
      { version: 29, name: 'drop-direct-bindings' },
      { version: 30, name: 'turn-checkpoints' },
      { version: 31, name: 'checkpoint-rewind-progress' },
      { version: 32, name: 'checkpoint-rewind-steps' },
      { version: 33, name: 'checkpoint-ignored-at-capture' },
      { version: 34, name: 'project-settings' },
    ]);
  });

  test('historical v3 upgrade and rollback checks stay pinned to v3', async () => {
    await loadV4();
    // The historical 0003 rollback test above remains pinned to v3; the production
    // registry is separately expected to grow to 4 without rewriting 0003.
    expect(m0003EventJournal.version).toBe(3);
    expect(m0003EventJournal.name).toBe('event-journal');
    expect(MIGRATIONS[2]).toBe(m0003EventJournal);
  });

  test('0004 rollback removes only v4 objects and preserves v3 rows on a scratch copy', async () => {
    const { m0004DurableTurns } = await loadV4();
    const original = memoryDb();
    runMigrations(original, MIGRATIONS);
    insertEvent(original, { event_id: 'event-v4-rb', idempotency_key: 'delivery-v4-rb' });
    original.run(
      `INSERT INTO command_receipt (principal_id, cmd_id, request_digest, first_seq, last_seq)
       VALUES ('p4', 'cmd-v4-rb', ?1, 1, 1)`,
      ['d'.repeat(64)],
    );
    const v3Before = v3Data(original);
    const dir = await mkdtemp(join(tmpdir(), 'usagii-m0004-rb-'));
    const path = join(dir, 'copy.sqlite');
    let copy: Database | undefined;
    try {
      await Bun.write(path, original.serialize());
      copy = new Database(path, { strict: true });
      const withV4 = schemaObjects(copy);
      expect(withV4.some((o) => (o as { name: string }).name === 'thread')).toBe(true);
      expect(withV4.some((o) => (o as { name: string }).name === 'checklist_item')).toBe(true);

      m0004DurableTurns.down(copy);
      expect(currentSchemaVersion(copy)).toBe(34);
      for (const table of ['thread', 'turn', 'checklist_item']) {
        expect(tableExists(copy, table)).toBe(false);
      }
      expect(tableExists(copy, 'event_log')).toBe(true);
      expect(tableExists(copy, 'command_receipt')).toBe(true);
      expect(v3Data(copy)).toEqual(v3Before);
      const afterDown = schemaObjects(copy);
      expect(afterDown.some((o) => (o as { name: string }).name === 'thread')).toBe(false);
      expect(afterDown.some((o) => (o as { name: string }).name === 'event_log')).toBe(true);

      // Restore v4 on the scratch copy after rollback.
      m0004DurableTurns.up(copy);
      expect(tableExists(copy, 'thread')).toBe(true);
      expect(v3Data(copy)).toEqual(v3Before);
    } finally {
      copy?.close();
      original.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('S2.27 v5 thread-op projections (RED until S2.34)', () => {
  const v5Path = '../src/db/migrations/0005-thread-ops';
  interface V5Module {
    m0005ThreadOps: Migration;
  }
  async function loadV5(): Promise<V5Module> {
    return (await import(v5Path)) as V5Module;
  }

  function v5Objects(db: Database) {
    return ['thread_filter', 'message_part', 'blob_desc', 'grant', 'search_doc'].map((name) => ({
      name,
      exists: tableExists(db, name),
    }));
  }

  function v3Data(db: Database) {
    return {
      journal: db
        .query(
          'SELECT seq, event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json, actor_id, preset_id, preset_version, idempotency_key, created_at FROM event_log ORDER BY seq',
        )
        .all(),
      receipts: db.query('SELECT * FROM command_receipt ORDER BY principal_id, cmd_id').all(),
      metadata: db.query('SELECT * FROM profile_meta ORDER BY meta_key').all(),
      appearance: db.query('SELECT * FROM appearance_settings ORDER BY id').all(),
      themes: db.query('SELECT * FROM theme_snapshots ORDER BY theme_id').all(),
    };
  }

  test('production registry includes v5 through v16', async () => {
    await loadV5();
    expect(MIGRATIONS.map((m) => m.version)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
  });

  test('fresh profile applies 1-16 and creates strict v5 projection tables', async () => {
    await loadV5();
    const db = memoryDb();
    expect(runMigrations(db, MIGRATIONS)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    expect(currentSchemaVersion(db)).toBe(34);
    for (const object of v5Objects(db)) {
      expect(object.exists, `missing table ${object.name}`).toBe(true);
    }
    const strict = db
      .query<{ name: string; strict: number }, []>(
        "SELECT name, strict FROM pragma_table_list WHERE name IN ('thread_filter','message_part','blob_desc','grant','search_doc') ORDER BY name",
      )
      .all();
    expect(strict).toHaveLength(5);
    expect(strict.every((row) => row.strict === 1)).toBe(true);
  });

  test('seeded v4 applies only 5 with byte-identical event and receipt rows', async () => {
    const { m0005ThreadOps } = await loadV5();
    const db = memoryDb();
    const v4Only = [...V2_MIGRATIONS, m0003EventJournal, m0004DurableTurns];
    runMigrations(db, v4Only);
    insertEvent(db, { event_id: 'event-v5', idempotency_key: 'delivery-v5' });
    const before = v3Data(db);
    expect(runMigrations(db, [...v4Only, m0005ThreadOps])).toEqual([5]);
    expect(v3Data(db)).toEqual(before);
  });

  test('v4 to v5 forward and v5 to v4 rollback on a scratch copy preserve v3/v4 bytes', async () => {
    const { m0005ThreadOps } = await loadV5();
    const original = memoryDb();
    const v4Only = [...V2_MIGRATIONS, m0003EventJournal, m0004DurableTurns];
    runMigrations(original, v4Only);
    const v4Before = v3Data(original);
    const dir = await mkdtemp(join(tmpdir(), 'usagii-m0005-rb-'));
    let copy: Database | undefined;
    try {
      await Bun.write(join(dir, 'copy.sqlite'), original.serialize());
      copy = new Database(join(dir, 'copy.sqlite'), { strict: true });
      expect(v5Objects(copy).every((o) => !o.exists)).toBe(true);
      expect(runMigrations(copy, [...v4Only, m0005ThreadOps])).toEqual([5]);
      expect(v5Objects(copy).every((o) => o.exists)).toBe(true);
      expect(v3Data(copy)).toEqual(v4Before);
      m0005ThreadOps.down(copy);
      expect(v5Objects(copy).every((o) => !o.exists)).toBe(true);
      expect(v3Data(copy)).toEqual(v4Before);
    } finally {
      copy?.close();
      original.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('M3 v6 acp-runtime projections', () => {
  const v6Path = '../src/db/migrations/0006-acp-runtime';
  interface V6Module {
    m0006AcpRuntime: Migration;
  }
  async function loadV6(): Promise<V6Module> {
    return (await import(v6Path)) as V6Module;
  }

  function v6Tables(db: Database) {
    return ['thread_worktree', 'approval_grant', 'handoff_packet', 'custom_harness'].map(
      (name) => ({
        name,
        exists: tableExists(db, name),
      }),
    );
  }

  test('fresh profile creates strict v6 ACP tables and v6 rollback preserves journal rows', async () => {
    const { m0006AcpRuntime } = await loadV6();
    const db = memoryDb();
    expect(runMigrations(db, MIGRATIONS)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    expect(currentSchemaVersion(db)).toBe(34);
    expect(v6Tables(db).every((t) => t.exists)).toBe(true);
    const strict = db
      .query<{ name: string; strict: number }, []>(
        "SELECT name, strict FROM pragma_table_list WHERE name IN ('thread_worktree','approval_grant','handoff_packet','custom_harness') ORDER BY name",
      )
      .all();
    expect(strict).toHaveLength(4);
    expect(strict.every((row) => row.strict === 1)).toBe(true);

    insertEvent(db, { event_id: 'event-v6', idempotency_key: 'delivery-v6' });
    const countBefore = db.query<{ n: number }, []>('SELECT count(*) AS n FROM event_log').get()?.n;
    m0006AcpRuntime.down(db);
    expect(v6Tables(db).every((t) => !t.exists)).toBe(true);
    expect(db.query<{ n: number }, []>('SELECT count(*) AS n FROM event_log').get()?.n).toBe(
      countBefore,
    );
    m0006AcpRuntime.up(db);
    expect(v6Tables(db).every((t) => t.exists)).toBe(true);
  });
});
