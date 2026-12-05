import type { Database } from 'bun:sqlite';
import { DbError } from './errors';

/** One schema step. `down` is the rollback path (sql.md); the runner only applies `up`. */
export interface Migration {
  readonly version: number;
  readonly name: string;
  up(db: Database): void;
  down(db: Database): void;
}

const CREATE_SCHEMA_VERSION = `CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
)`;

/** Highest applied version, or 0 for a fresh database. */
export function currentSchemaVersion(db: Database): number {
  db.run(CREATE_SCHEMA_VERSION);
  const row = db
    .query<{ version: number | null }, []>('SELECT max(version) AS version FROM schema_version')
    .get();
  return row?.version ?? 0;
}

/**
 * Applies every migration above the current version, each in its own transaction, and records it
 * in `schema_version`. Returns the versions applied by this call.
 */
export function runMigrations(db: Database, migrations: readonly Migration[]): number[] {
  migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new DbError('bad_migrations', 'migrations must be numbered 1..N in order');
    }
  });
  const current = currentSchemaVersion(db);
  if (current > migrations.length) {
    throw new DbError('schema_too_new', `database schema ${current} is newer than this build`);
  }
  const record = db.query('INSERT INTO schema_version (version, name) VALUES (?1, ?2)');
  const applied: number[] = [];
  for (const migration of migrations.slice(current)) {
    db.transaction(() => {
      migration.up(db);
      record.run(migration.version, migration.name);
    })();
    applied.push(migration.version);
  }
  return applied;
}
