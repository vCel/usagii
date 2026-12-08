import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DbError } from '../src/db/errors';
import { openProfileDb } from '../src/db/open';

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'db-open-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function codeOf(run: () => void): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof DbError) return error.code;
    throw error;
  }
  return undefined;
}

describe('openProfileDb', () => {
  test('opens a local database with WAL and FTS5 confirmed, migrated once', () => {
    const path = join(dir, 'profile.db');
    const first = openProfileDb(path);
    try {
      expect(first.journalMode).toBe('wal');
      const mode = first.db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get();
      expect(mode?.journal_mode).toBe('wal');
      first.db.run('CREATE VIRTUAL TABLE temp.fts_check USING fts5(body)');
    } finally {
      first.db.close();
    }
    const again = openProfileDb(path);
    try {
      expect(again.applied).toEqual([]);
    } finally {
      again.db.close();
    }
    expect(first.applied).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
      27, 28, 29, 30, 31, 32, 33, 34,
    ]);
    expect([first.schemaVersion, again.schemaVersion]).toEqual([34, 34]);
  });

  test('configures journal pragmas on both the first open and reopen', () => {
    const path = join(dir, 'pragmas.db');
    const pragmas = ['journal_mode', 'foreign_keys', 'synchronous', 'cache_size', 'busy_timeout'];
    const connections = [];
    for (let i = 0; i < 2; i++) {
      const { db } = openProfileDb(path);
      try {
        connections.push(pragmas.map((name) => db.query(`PRAGMA ${name}`).get()));
      } finally {
        db.close();
      }
    }
    const expected = [
      { journal_mode: 'wal' },
      { foreign_keys: 1 },
      { synchronous: 1 },
      { cache_size: -64000 },
      { timeout: 5000 },
    ];
    expect(connections).toEqual([expected, expected]);
  });

  test('recorded events reject update, delete, and replace without changing their original contents', () => {
    const { db } = openProfileDb(join(dir, 'immutable.db'));
    try {
      db.run(`INSERT INTO event_log (
        event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
        actor_id, preset_id, preset_version, idempotency_key, created_at
      ) VALUES (
        'event-1', 'thread-1', 'turn-1', 1, 'text.range', 1, '{"start":0,"text":"original"}',
        'actor-1', 'builder', 1, 'delivery-1', 1700000000000
      )`);
      const rows = db.query<{ seq: number }, []>('SELECT * FROM event_log ORDER BY seq');
      const original = rows.get();
      if (!original) throw new Error('Expected a recorded event');

      expect(() =>
        db.run('UPDATE event_log SET payload_json = ?1 WHERE seq = ?2', [
          '{"start":0,"text":"updated"}',
          original.seq,
        ]),
      ).toThrow();
      expect(rows.all()).toEqual([original]);
      expect(() => db.run('DELETE FROM event_log WHERE seq = ?1', [original.seq])).toThrow();
      expect(rows.all()).toEqual([original]);

      const replacements = [
        [original.seq, 'event-2', 2, 'delivery-2'],
        [null, 'event-1', 2, 'delivery-2'],
        [null, 'event-2', 1, 'delivery-2'],
        [null, 'event-2', 2, 'delivery-1'],
      ];
      for (const identity of replacements) {
        expect(() =>
          db.run(
            `REPLACE INTO event_log (
               seq, event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
               actor_id, preset_id, preset_version, idempotency_key, created_at
             ) SELECT ?1, ?2, thread_id, turn_id, ?3, kind, payload_v, '{"start":0,"text":"replacement"}',
                      actor_id, preset_id, preset_version, ?4, created_at
               FROM event_log WHERE seq = ?5`,
            [...identity, original.seq],
          ),
        ).toThrow();
        expect(rows.all()).toEqual([original]);
      }
    } finally {
      db.close();
    }
  });

  test('refuses UNC, WSL and mapped-network paths before touching the file', () => {
    expect(codeOf(() => openProfileDb('\\\\server\\share\\p.db'))).toBe('unc');
    expect(codeOf(() => openProfileDb('\\\\wsl$\\Ubuntu\\home\\p.db'))).toBe('wsl');
    expect(codeOf(() => openProfileDb('\\\\wsl.localhost\\Ubuntu\\home\\p.db'))).toBe('wsl');
    const mapped = { driveType: () => 4, dosDevice: () => null };
    expect(codeOf(() => openProfileDb('Z:\\p.db', { probe: mapped }))).toBe('network');
  });

  test('closes the handle when a migration fails', () => {
    const path = join(dir, 'broken.db');
    const broken = {
      version: 1,
      name: 'broken',
      up() {
        throw new Error('boom');
      },
      down() {},
    };
    expect(() => openProfileDb(path, { migrations: [broken] })).toThrow('boom');
    // On Windows an open handle would make this throw EBUSY.
    rmSync(path);
  });
});

describe('production open expectations through v16', () => {
  test('opening a fresh profile applies migrations 1-16 and reports schema 16', () => {
    const { db, applied, schemaVersion } = openProfileDb(join(dir, 'v4-fresh.db'));
    try {
      expect(applied).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
        26, 27, 28, 29, 30, 31, 32, 33, 34,
      ]);
      expect(schemaVersion).toBe(34);
    } finally {
      db.close();
    }
  });

  test('reopening a v16 profile applies nothing and keeps schema 16', () => {
    const path = join(dir, 'v4-reopen.db');
    const first = openProfileDb(path);
    first.db.close();
    const again = openProfileDb(path);
    try {
      expect(again.applied).toEqual([]);
      expect(again.schemaVersion).toBe(34);
    } finally {
      again.db.close();
    }
  });
});
