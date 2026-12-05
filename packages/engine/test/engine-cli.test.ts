import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type EngineCliArgs, parseEngineArgs } from '../src/cli-args';
import {
  legacyProfilePathFor,
  MIGRATION_PENDING_SUFFIX,
  prepareProfilePath as prepareProfilePathDirect,
  vacuumSnapshot,
} from '../src/theme/profile-path';

const PROFILE_PATH_MODULE = '../src/theme/profile-path';
const LOCAL_ROOT = 'C:\\isolated test profile\\Local';
const PROFILE_DB = join(LOCAL_ROOT, 'custom', 'profile.db');

type ProfileArgs = EngineCliArgs & { profileDb?: string };

interface ProfilePathModule {
  resolveProfilePath: (
    override: string | undefined,
    readEnv: (name: string) => string | undefined,
  ) => string;
  prepareProfilePath: (
    path: string,
    ports: {
      validate: (path: string) => void;
      mkdir?: (path: string, options: { recursive: true }) => void;
      exists?: (path: string) => boolean;
      snapshot?: (src: string, dest: string) => void;
      rename?: (src: string, dest: string) => void;
      remove?: (path: string) => void;
      log?: (message: string) => void;
      legacyEngineRunning?: () => boolean;
    },
  ) => void | Promise<void>;
}

async function loadProfilePath(): Promise<ProfilePathModule> {
  return (await import(PROFILE_PATH_MODULE)) as ProfilePathModule;
}

describe('parseEngineArgs', () => {
  test('parses --pipe and --lock flags', () => {
    expect(parseEngineArgs(['--pipe', '\\\\.\\pipe\\usagii-1', '--lock', 'Local\\lock-1'])).toEqual(
      {
        pipeName: '\\\\.\\pipe\\usagii-1',
        lockName: 'Local\\lock-1',
        version: false,
      },
    );
  });

  test('recognizes --version', () => {
    expect(parseEngineArgs(['--version'])).toEqual({
      pipeName: undefined,
      lockName: undefined,
      version: true,
    });
  });

  test('throws on missing value after --pipe', () => {
    expect(() => parseEngineArgs(['--pipe'])).toThrow();
  });

  test('parses an absolute --profile-db path with spaces alongside existing flags', () => {
    const parsed: ProfileArgs = parseEngineArgs([
      '--pipe',
      '\\\\.\\pipe\\usagii-1',
      '--profile-db',
      PROFILE_DB,
      '--lock',
      'Local\\lock-1',
      '--version',
    ]);
    expect(parsed.profileDb).toBe(PROFILE_DB);
    expect(parsed).toEqual({
      pipeName: '\\\\.\\pipe\\usagii-1',
      lockName: 'Local\\lock-1',
      profileDb: PROFILE_DB,
      version: true,
    });
  });

  test('leaves the profile override undefined if absent', () => {
    const parsed: ProfileArgs = parseEngineArgs([]);
    expect(parsed.profileDb).toBeUndefined();
  });

  test.each([[['--profile-db']], [['--profile-db', '--version']]])(
    'rejects a missing profile path in %j',
    (args: readonly string[]) => {
      expect(() => parseEngineArgs(args)).toThrow(/--profile-db/);
    },
  );
});

describe('profile path selection', () => {
  test('uses the override without looking up LOCALAPPDATA', async () => {
    const { resolveProfilePath } = await loadProfilePath();
    expect(
      resolveProfilePath(PROFILE_DB, () => {
        throw new Error('explicit profile must not read environment');
      }),
    ).toBe(PROFILE_DB);
  });

  test('defaults to the Usagii profile under LOCALAPPDATA', async () => {
    const { resolveProfilePath } = await loadProfilePath();
    const names: string[] = [];
    expect(
      resolveProfilePath(undefined, (name) => {
        names.push(name);
        return LOCAL_ROOT;
      }),
    ).toBe(join(LOCAL_ROOT, 'Usagii', 'profiles', 'default', 'profile.db'));
    expect(names).toEqual(['LOCALAPPDATA']);
  });

  test.each([undefined, ''])(
    'rejects a missing or empty LOCALAPPDATA (%j)',
    async (value: string | undefined) => {
      const { resolveProfilePath } = await loadProfilePath();
      expect(() => resolveProfilePath(undefined, () => value)).toThrow(/LOCALAPPDATA/);
    },
  );

  test('validates the original DB path before creating its parent recursively', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    const calls: unknown[] = [];
    await prepareProfilePath(PROFILE_DB, {
      validate: (path) => {
        calls.push(['validate', path]);
      },
      mkdir: (path, options) => {
        calls.push(['mkdir', path, options]);
      },
    });
    expect(calls).toEqual([
      ['validate', PROFILE_DB],
      ['mkdir', join(LOCAL_ROOT, 'custom'), { recursive: true }],
    ]);
  });

  test('never writes a parent directory when validation fails', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    const refused = new Error('not a fixed local drive');
    const writes: string[] = [];
    try {
      await prepareProfilePath(PROFILE_DB, {
        validate: () => {
          throw refused;
        },
        mkdir: (path) => {
          writes.push(path);
        },
      });
    } catch (error) {
      expect(error).toBe(refused);
      expect(writes).toEqual([]);
      return;
    }
    throw new Error('expected profile validation to fail');
  });
});

describe('legacy profile DB migration', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'usagii-profile-migration-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const newPath = () => join(root, 'Usagii', 'profiles', 'default', 'profile.db');
  const legacyPath = () => join(root, 'Uraura', 'profiles', 'default', 'profile.db');
  const noValidate = () => {};

  test('snapshots a live WAL legacy DB (uncheckpointed writes) into a single readable file', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    mkdirSync(dirname(legacyPath()), { recursive: true });
    const live = new Database(legacyPath());
    try {
      live.exec('PRAGMA journal_mode = WAL');
      live.exec('PRAGMA wal_autocheckpoint = 0');
      live.exec('CREATE TABLE t (v TEXT)');
      live.query('INSERT INTO t (v) VALUES (?)').run("it's legacy");
      expect(existsSync(`${legacyPath()}-wal`)).toBe(true);

      const logs: string[] = [];
      await prepareProfilePath(newPath(), { validate: noValidate, log: (m) => logs.push(m) });
      expect(logs).toEqual([]);
    } finally {
      live.close();
    }

    expect(existsSync(newPath())).toBe(true);
    expect(existsSync(`${newPath()}.migrating`)).toBe(false);
    expect(existsSync(`${newPath()}-wal`)).toBe(false);
    expect(existsSync(`${newPath()}-shm`)).toBe(false);
    const migrated = new Database(newPath(), { readonly: true });
    try {
      expect(migrated.query<{ v: string }, []>('SELECT v FROM t').all()).toEqual([
        { v: "it's legacy" },
      ]);
    } finally {
      migrated.close();
    }
  });

  test('a failed snapshot leaves no profile.db or .migrating file and does not throw', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    mkdirSync(dirname(newPath()), { recursive: true });
    writeFileSync(`${newPath()}.migrating`, 'stale leftover');
    const logs: string[] = [];
    await prepareProfilePath(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => {
        expect(existsSync(dest)).toBe(false); // stale temp was cleaned first
        writeFileSync(dest, 'partial');
        throw new Error('disk full');
      },
      log: (m) => logs.push(m),
    });
    expect(existsSync(newPath())).toBe(false);
    expect(existsSync(`${newPath()}.migrating`)).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('disk full');
  });

  test('a corrupt legacy DB is logged and skipped without throwing', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'definitely not sqlite, padded '.repeat(200));
    const logs: string[] = [];
    await prepareProfilePath(newPath(), { validate: noValidate, log: (m) => logs.push(m) });
    expect(existsSync(newPath())).toBe(false);
    expect(existsSync(`${newPath()}.migrating`)).toBe(false);
    expect(logs).toHaveLength(1);
  });

  test('never overwrites an existing Usagii DB', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    mkdirSync(dirname(newPath()), { recursive: true });
    writeFileSync(newPath(), 'current');
    let snapshots = 0;
    await prepareProfilePath(newPath(), {
      validate: noValidate,
      snapshot: () => {
        snapshots += 1;
      },
    });
    expect(snapshots).toBe(0);
    expect(readFileSync(newPath(), 'utf8')).toBe('current');
  });

  test('defers migration (one log line, no snapshot) while a legacy engine is still running', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    let snapshots = 0;
    const logs: string[] = [];
    await prepareProfilePath(newPath(), {
      validate: noValidate,
      snapshot: () => {
        snapshots += 1;
      },
      log: (m) => logs.push(m),
      legacyEngineRunning: () => true,
    });
    expect(snapshots).toBe(0);
    expect(existsSync(dirname(newPath()))).toBe(true);
    expect(existsSync(newPath())).toBe(false);
    expect(existsSync(`${newPath()}.migrating`)).toBe(false);
    expect(logs).toEqual([
      'usagii-engine: legacy engine still running; deferring profile migration to next launch',
    ]);
    expect(readFileSync(legacyPath(), 'utf8')).toBe('legacy');
  });

  test('migrates once the legacy engine is gone', async () => {
    const { prepareProfilePath } = await loadProfilePath();
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    let snapshots = 0;
    await prepareProfilePath(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => {
        snapshots += 1;
        writeFileSync(dest, 'copied');
      },
      legacyEngineRunning: () => false,
    });
    expect(snapshots).toBe(1);
    expect(readFileSync(newPath(), 'utf8')).toBe('copied');
  });

  /** Writes rows in WAL mode with autocheckpoint off, then copies db+wal while the writer is open. */
  function writeCrashLeftoverLegacyDb(): void {
    const scratch = join(root, 'scratch');
    mkdirSync(scratch, { recursive: true });
    const livePath = join(scratch, 'profile.db');
    const writer = new Database(livePath);
    try {
      writer.exec('PRAGMA journal_mode = WAL');
      writer.exec('PRAGMA wal_autocheckpoint = 0');
      writer.exec('CREATE TABLE t (v TEXT)');
      writer.query('INSERT INTO t (v) VALUES (?)').run('crash-leftover');
      expect(statSync(`${livePath}-wal`).size).toBeGreaterThan(0);
      mkdirSync(dirname(legacyPath()), { recursive: true });
      copyFileSync(livePath, legacyPath());
      copyFileSync(`${livePath}-wal`, `${legacyPath()}-wal`);
    } finally {
      writer.close();
    }
  }

  function readRows(path: string): Array<{ v: string }> {
    const db = new Database(path, { readonly: true });
    try {
      return db.query<{ v: string }, []>('SELECT v FROM t').all();
    } finally {
      db.close();
    }
  }

  test('migrates a crash-leftover legacy DB with an uncheckpointed non-empty -wal', () => {
    writeCrashLeftoverLegacyDb();
    const logs: string[] = [];
    prepareProfilePathDirect(newPath(), { validate: noValidate, log: (m) => logs.push(m) });
    expect(logs).toEqual([]);
    expect(readRows(newPath())).toEqual([{ v: 'crash-leftover' }]);
    expect(existsSync(`${newPath()}-wal`)).toBe(false);
  });

  test('vacuumSnapshot retries read-write once when the read-only snapshot fails', () => {
    writeCrashLeftoverLegacyDb();
    const dest = join(root, 'snapshot.db');
    const modes: string[] = [];
    vacuumSnapshot(legacyPath(), dest, (src, mode) => {
      modes.push(mode);
      if (mode === 'readonly') {
        writeFileSync(dest, 'partial');
        throw new Error('SQLITE_READONLY_RECOVERY');
      }
      return new Database(src, { readwrite: true, create: false });
    });
    expect(modes).toEqual(['readonly', 'readwrite']);
    expect(readRows(dest)).toEqual([{ v: 'crash-leftover' }]);
  });

  test('vacuumSnapshot reports both errors when the read-write retry also fails', () => {
    expect(() =>
      vacuumSnapshot(legacyPath(), join(root, 'snapshot.db'), (_src, mode) => {
        throw new Error(`${mode} refused`);
      }),
    ).toThrow(/readonly refused.*readwrite refused/);
  });

  test('copies legacy blobs before publishing profile.db', () => {
    mkdirSync(join(dirname(legacyPath()), 'blobs', 'ab'), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    writeFileSync(join(dirname(legacyPath()), 'blobs', 'ab', 'abcd'), 'blob-bytes');
    const order: string[] = [];
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => writeFileSync(dest, 'copied'),
      rename: (src, dest) => {
        order.push(basename(dest));
        renameSync(src, dest);
      },
      legacyEngineRunning: () => false,
    });
    expect(order).toEqual(['blobs', 'profile.db']);
    expect(readFileSync(join(dirname(newPath()), 'blobs', 'ab', 'abcd'), 'utf8')).toBe(
      'blob-bytes',
    );
    expect(existsSync(join(dirname(newPath()), 'blobs.migrating'))).toBe(false);
    // The legacy blobs are copied, not moved.
    expect(existsSync(join(dirname(legacyPath()), 'blobs', 'ab', 'abcd'))).toBe(true);
  });

  test('a failed blob copy is logged and cleaned up, and the DB migration still completes', () => {
    mkdirSync(join(dirname(legacyPath()), 'blobs'), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    const logs: string[] = [];
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => writeFileSync(dest, 'copied'),
      copyDir: (_src, dest) => {
        mkdirSync(dest, { recursive: true });
        writeFileSync(join(dest, 'partial'), 'x');
        throw new Error('disk full');
      },
      log: (m) => logs.push(m),
      legacyEngineRunning: () => false,
    });
    expect(readFileSync(newPath(), 'utf8')).toBe('copied');
    expect(existsSync(join(dirname(newPath()), 'blobs'))).toBe(false);
    expect(existsSync(join(dirname(newPath()), 'blobs.migrating'))).toBe(false);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('disk full');
  });

  test('never overwrites an existing new blobs dir', () => {
    mkdirSync(join(dirname(legacyPath()), 'blobs'), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    writeFileSync(join(dirname(legacyPath()), 'blobs', 'old'), 'legacy-blob');
    mkdirSync(join(dirname(newPath()), 'blobs'), { recursive: true });
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => writeFileSync(dest, 'copied'),
      legacyEngineRunning: () => false,
    });
    expect(existsSync(join(dirname(newPath()), 'blobs', 'old'))).toBe(false);
  });

  test('a deferred migration writes a marker and runs on a later launch, moving the fresh DB aside', () => {
    writeCrashLeftoverLegacyDb();
    const marker = `${newPath()}${MIGRATION_PENDING_SUFFIX}`;
    const logs: string[] = [];

    // Launch 1: legacy engine still running -> marker, no snapshot.
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      log: (m) => logs.push(m),
      legacyEngineRunning: () => true,
    });
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(newPath())).toBe(false);

    // The deferred session creates a fresh DB and a blob.
    const fresh = new Database(newPath());
    fresh.exec('CREATE TABLE fresh (v TEXT)');
    fresh.close();
    mkdirSync(join(dirname(newPath()), 'blobs'), { recursive: true });
    writeFileSync(join(dirname(newPath()), 'blobs', 'fresh-blob'), 'fresh');

    // Launch 2: still running -> stays deferred, fresh DB untouched.
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      log: (m) => logs.push(m),
      legacyEngineRunning: () => true,
    });
    expect(existsSync(marker)).toBe(true);

    // Launch 3: legacy engine gone -> fresh DB moved aside, legacy migrated, marker removed.
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      log: (m) => logs.push(m),
      legacyEngineRunning: () => false,
      now: () => new Date('2026-12-05T10:20:30.456Z'),
    });
    const aside = `${newPath()}.pre-migration-2026-12-05T10-20-30-456Z`;
    expect(existsSync(marker)).toBe(false);
    expect(readRows(newPath())).toEqual([{ v: 'crash-leftover' }]);
    expect(existsSync(aside)).toBe(true);
    expect(
      readFileSync(
        join(dirname(newPath()), 'blobs.pre-migration-2026-12-05T10-20-30-456Z', 'fresh-blob'),
        'utf8',
      ),
    ).toBe('fresh');
    expect(logs.filter((m) => m.includes('deferring'))).toHaveLength(2);
    expect(logs.some((m) => m.includes('moved aside'))).toBe(true);
    expect(logs.some((m) => m.includes('completed'))).toBe(true);
  });

  test('a failed move-aside is rolled back and the marker kept for the next launch', () => {
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    mkdirSync(dirname(newPath()), { recursive: true });
    writeFileSync(newPath(), 'fresh');
    writeFileSync(`${newPath()}-wal`, 'fresh-wal');
    const marker = `${newPath()}${MIGRATION_PENDING_SUFFIX}`;
    writeFileSync(marker, '{}');
    let snapshots = 0;
    const logs: string[] = [];
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: () => {
        snapshots += 1;
      },
      rename: (src, dest) => {
        if (src.endsWith('-wal')) throw new Error('locked');
        renameSync(src, dest);
      },
      log: (m) => logs.push(m),
      legacyEngineRunning: () => false,
    });
    expect(snapshots).toBe(0);
    expect(readFileSync(newPath(), 'utf8')).toBe('fresh');
    expect(readFileSync(`${newPath()}-wal`, 'utf8')).toBe('fresh-wal');
    expect(existsSync(marker)).toBe(true);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain('locked');
  });

  test('a failed resumed migration restores the fresh DB and clears the marker', () => {
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    mkdirSync(dirname(newPath()), { recursive: true });
    writeFileSync(newPath(), 'fresh');
    const marker = `${newPath()}${MIGRATION_PENDING_SUFFIX}`;
    writeFileSync(marker, '{}');
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: () => {
        throw new Error('corrupt');
      },
      log: () => {},
      legacyEngineRunning: () => false,
    });
    expect(readFileSync(newPath(), 'utf8')).toBe('fresh');
    expect(existsSync(marker)).toBe(false);
  });

  test('keeps the marker when profile.db reappears during a resumed snapshot', () => {
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    mkdirSync(dirname(newPath()), { recursive: true });
    writeFileSync(newPath(), 'fresh');
    const marker = `${newPath()}${MIGRATION_PENDING_SUFFIX}`;
    writeFileSync(marker, '{}');
    const logs: string[] = [];
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => {
        writeFileSync(dest, 'copied');
        writeFileSync(newPath(), 'racer'); // another writer recreated profile.db
      },
      log: (m) => logs.push(m),
      legacyEngineRunning: () => false,
      now: () => new Date('2026-12-05T10:20:30.456Z'),
    });
    expect(existsSync(marker)).toBe(true);
    expect(readFileSync(newPath(), 'utf8')).toBe('racer');
    // The fresh DB stays aside (never overwritten) and nothing was migrated.
    expect(readFileSync(`${newPath()}.pre-migration-2026-12-05T10-20-30-456Z`, 'utf8')).toBe(
      'fresh',
    );
    expect(existsSync(`${newPath()}.migrating`)).toBe(false);
    expect(logs.some((m) => m.includes('keeping the migration pending'))).toBe(true);
  });

  test('a failed final rename removes copied blobs and restores the fresh DB and its blobs', () => {
    mkdirSync(join(dirname(legacyPath()), 'blobs'), { recursive: true });
    writeFileSync(legacyPath(), 'legacy');
    writeFileSync(join(dirname(legacyPath()), 'blobs', 'legacy-blob'), 'legacy');
    const blobs = join(dirname(newPath()), 'blobs');
    mkdirSync(blobs, { recursive: true });
    writeFileSync(newPath(), 'fresh');
    writeFileSync(join(blobs, 'fresh-blob'), 'fresh');
    const marker = `${newPath()}${MIGRATION_PENDING_SUFFIX}`;
    writeFileSync(marker, '{}');
    let blobsCopied = false;
    const logs: string[] = [];
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      snapshot: (_src, dest) => writeFileSync(dest, 'copied'),
      rename: (src, dest) => {
        if (src === `${newPath()}.migrating` && dest === newPath()) {
          blobsCopied = existsSync(join(blobs, 'legacy-blob'));
          throw new Error('rename locked');
        }
        renameSync(src, dest);
      },
      log: (m) => logs.push(m),
      legacyEngineRunning: () => false,
    });
    expect(blobsCopied).toBe(true);
    expect(readFileSync(newPath(), 'utf8')).toBe('fresh');
    expect(readFileSync(join(blobs, 'fresh-blob'), 'utf8')).toBe('fresh');
    expect(existsSync(join(blobs, 'legacy-blob'))).toBe(false);
    expect(existsSync(`${newPath()}.migrating`)).toBe(false);
    // A non-corruption failure keeps the migration pending for a retry.
    expect(existsSync(marker)).toBe(true);
    expect(logs.some((m) => m.includes('rename locked'))).toBe(true);
  });

  test('prepareProfilePath routes the default snapshot cleanup through its remove port', () => {
    mkdirSync(dirname(legacyPath()), { recursive: true });
    writeFileSync(legacyPath(), 'definitely not sqlite, padded '.repeat(200));
    const removed: string[] = [];
    prepareProfilePathDirect(newPath(), {
      validate: noValidate,
      remove: (path) => {
        removed.push(path);
        rmSync(path, { recursive: true, force: true });
      },
      log: () => {},
      legacyEngineRunning: () => false,
    });
    // cleanup, vacuumSnapshot's retry cleanup, then the failure cleanup.
    expect(removed.filter((p) => p === `${newPath()}.migrating`).length).toBeGreaterThanOrEqual(3);
  });

  test('vacuumSnapshot removes the partial dest through the injected remove', () => {
    writeCrashLeftoverLegacyDb();
    const dest = join(root, 'snapshot.db');
    const removed: string[] = [];
    vacuumSnapshot(
      legacyPath(),
      dest,
      (src, mode) => {
        if (mode === 'readonly') throw new Error('SQLITE_READONLY_RECOVERY');
        return new Database(src, { readwrite: true, create: false });
      },
      (path) => {
        removed.push(path);
        rmSync(path, { force: true });
      },
    );
    expect(removed).toEqual([dest]);
    expect(readRows(dest)).toEqual([{ v: 'crash-leftover' }]);
  });

  test('a pending marker without a legacy DB is dropped', () => {
    mkdirSync(dirname(newPath()), { recursive: true });
    writeFileSync(newPath(), 'fresh');
    const marker = `${newPath()}${MIGRATION_PENDING_SUFFIX}`;
    writeFileSync(marker, '{}');
    prepareProfilePathDirect(newPath(), { validate: noValidate, log: () => {} });
    expect(existsSync(marker)).toBe(false);
    expect(readFileSync(newPath(), 'utf8')).toBe('fresh');
  });
});

describe('legacyProfilePathFor', () => {
  test.each(['Usagii', 'usagii', 'USAGII'])(
    'matches the app dir case-insensitively (%s)',
    (app) => {
      expect(
        legacyProfilePathFor(join('C:\\Local', app, 'Profiles', 'default', 'profile.db')),
      ).toBe(join('C:\\Local', 'Uraura', 'profiles', 'default', 'profile.db'));
    },
  );

  test('returns null outside the Usagii profiles layout', () => {
    expect(legacyProfilePathFor(join('C:\\Local', 'custom', 'profile.db'))).toBeNull();
  });
});
