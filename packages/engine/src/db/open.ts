import { Database } from 'bun:sqlite';
import { DbError } from './errors';
import { currentSchemaVersion, type Migration, runMigrations } from './migrations';
import { MIGRATIONS } from './migrations/index';
import { assertLocalDbPath, type DriveProbe } from './paths';
import { win32DriveProbe } from './win32-drive';

/** Overrides for tests. */
export interface OpenOptions {
  probe?: DriveProbe;
  migrations?: readonly Migration[];
}

/** An open, verified, migrated profile database. */
export interface ProfileDb {
  db: Database;
  journalMode: 'wal';
  schemaVersion: number;
  applied: number[];
}

/**
 * Opens a per-profile database on local disk: refuses UNC/WSL/network paths, confirms WAL and
 * FTS5, then runs migrations. The handle is closed on any failure.
 */
export function openProfileDb(path: string, options: OpenOptions = {}): ProfileDb {
  assertLocalDbPath(path, options.probe ?? win32DriveProbe);
  const db = new Database(path, { create: true, strict: true });
  try {
    db.run('PRAGMA busy_timeout = 5000');
    const mode = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode = WAL').get();
    if (mode?.journal_mode !== 'wal') {
      throw new DbError('wal_unavailable', 'WAL journal mode could not be enabled');
    }
    db.run('PRAGMA foreign_keys = ON');
    db.run('PRAGMA synchronous = NORMAL');
    db.run('PRAGMA cache_size = -64000');
    // SQLite only runs delete triggers for rows removed by REPLACE when this is enabled.
    db.run('PRAGMA recursive_triggers = ON');
    try {
      db.run('CREATE VIRTUAL TABLE temp.fts5_probe USING fts5(body)');
      db.run('DROP TABLE temp.fts5_probe');
    } catch {
      throw new DbError('fts5_unavailable', 'SQLite FTS5 is not available');
    }
    const applied = runMigrations(db, options.migrations ?? MIGRATIONS);
    return { db, journalMode: 'wal', schemaVersion: currentSchemaVersion(db), applied };
  } catch (error) {
    db.close();
    throw error;
  }
}
