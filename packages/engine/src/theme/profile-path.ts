import { Database } from 'bun:sqlite';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { readEnv } from '../adapters/env-access';
import { assertLocalDbPath, type DriveProbe } from '../db/paths';
import { win32DriveProbe } from '../db/win32-drive';

interface ProfilePathPorts {
  readonly validate?: (path: string, probe: DriveProbe) => void;
  readonly probe?: DriveProbe;
  readonly mkdir?: (path: string, options: { recursive: true }) => void;
  readonly exists?: (path: string) => boolean;
  /** Writes a consistent single-file snapshot of `src` to `dest` (default: `VACUUM INTO`). */
  readonly snapshot?: (src: string, dest: string) => void;
  readonly rename?: (src: string, dest: string) => void;
  /** Removes a file or directory tree; missing paths are not an error. */
  readonly remove?: (path: string) => void;
  /** Recursively copies directory `src` to the not-yet-existing `dest` (default: `cpSync`). */
  readonly copyDir?: (src: string, dest: string) => void;
  /** Writes a small text file (the deferred-migration marker). */
  readonly writeFile?: (path: string, content: string) => void;
  /** Clock for the `pre-migration-<timestamp>` suffix. */
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
  /**
   * True while a pre-rename uraura engine is still alive and may hold the legacy DB open
   * (default: `USAGII_LEGACY_ENGINE_RUNNING=1`, set by the Rust supervisor).
   */
  readonly legacyEngineRunning?: () => boolean;
}

/** Env var the Rust supervisor sets to `1` while an old uraura engine is still running. */
export const LEGACY_ENGINE_RUNNING_ENV = 'USAGII_LEGACY_ENGINE_RUNNING';

/** Suffix of the marker written next to `profile.db` when a legacy migration was deferred. */
export const MIGRATION_PENDING_SUFFIX = '.migration-pending';

function legacyEngineRunningFromEnv(): boolean {
  return readEnv(LEGACY_ENGINE_RUNNING_ENV) === '1';
}

/** Selects the explicit database or the default under the user's local app data. */
export function resolveProfilePath(
  override: string | undefined,
  read: typeof readEnv = readEnv,
): string {
  if (override !== undefined) return override;
  const localAppData = read('LOCALAPPDATA');
  if (!localAppData) throw new Error('LOCALAPPDATA is required without --profile-db');
  return join(localAppData, 'Usagii', 'profiles', 'default', 'profile.db');
}

/**
 * @primitive legacyProfilePathFor
 * @invariants Pure path mapping, no I/O. If `path` is `<root>/Usagii/profiles/<name>/<file>`
 * (directory names compared case-insensitively, as on Windows), returns the legacy
 * `<root>/Uraura/profiles/<name>/<file>` path for one-time migration; any other layout
 * (e.g. an explicit `--profile-db`) returns `null`, so custom profiles are never migrated.
 * @consumers `prepareProfilePath`, `packages/engine/test/engine-cli.test.ts`
 */
export function legacyProfilePathFor(path: string): string | null {
  const profileDir = dirname(path);
  const profilesDir = dirname(profileDir);
  const appDir = dirname(profilesDir);
  if (
    basename(profilesDir).toLowerCase() !== 'profiles' ||
    basename(appDir).toLowerCase() !== 'usagii'
  ) {
    return null;
  }
  return join(dirname(appDir), 'Uraura', 'profiles', basename(profileDir), basename(path));
}

function sqliteEscapePath(filePath: string): string {
  return filePath.replace(/'/g, "''");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Opens a SQLite source for {@link vacuumSnapshot}; never creates a missing file. */
export type SnapshotOpener = (src: string, mode: 'readonly' | 'readwrite') => Database;

const defaultSnapshotOpener: SnapshotOpener = (src, mode) =>
  mode === 'readonly'
    ? new Database(src, { readonly: true })
    : new Database(src, { readwrite: true, create: false });

function vacuumInto(
  open: SnapshotOpener,
  src: string,
  dest: string,
  mode: 'readonly' | 'readwrite',
) {
  const db = open(src, mode);
  try {
    db.exec(`VACUUM INTO '${sqliteEscapePath(dest)}'`);
  } finally {
    db.close();
  }
}

/**
 * @primitive vacuumSnapshot
 * @invariants Writes a transactionally consistent single-file copy of `src` to `dest` with
 * `VACUUM INTO`; uncheckpointed WAL content is included and no -wal/-shm files are produced.
 * Opens `src` read-only first; if that fails (e.g. `SQLITE_READONLY_RECOVERY` on a crash-leftover
 * non-empty -wal), removes any partial `dest` and retries once read-write, which lets SQLite run
 * WAL recovery. The retry never changes the source's logical content, though SQLite may
 * checkpoint its WAL into the main file on close. Callers must guarantee no other process is
 * writing `src` (see `prepareProfilePath`'s legacy-engine gate). Throws when both attempts fail.
 * The partial `dest` is removed through the injectable `remove` seam (default: forced `rmSync`).
 * @consumers `prepareProfilePath` (default `snapshot` port, sharing its `remove` port),
 * `packages/engine/test/engine-cli.test.ts`
 */
export function vacuumSnapshot(
  src: string,
  dest: string,
  open: SnapshotOpener = defaultSnapshotOpener,
  remove: (path: string) => void = removePath,
): void {
  try {
    vacuumInto(open, src, dest, 'readonly');
  } catch (readonlyError) {
    remove(dest);
    try {
      vacuumInto(open, src, dest, 'readwrite');
    } catch (readwriteError) {
      throw new Error(
        `read-only snapshot failed (${errorMessage(readonlyError)}); read-write retry failed (${errorMessage(readwriteError)})`,
      );
    }
  }
}

function removePath(path: string): void {
  rmSync(path, { recursive: true, force: true });
}

function copyDirectory(src: string, dest: string): void {
  cpSync(src, dest, { recursive: true, errorOnExist: true, force: false });
}

function writeTextFile(path: string, content: string): void {
  writeFileSync(path, content, 'utf8');
}

function timestampSuffix(date: Date): string {
  // ISO without characters that are invalid in Windows file names.
  return date.toISOString().replace(/[:.]/g, '-');
}

/**
 * @primitive prepareProfilePath
 * @invariants Validates the path is fixed-local and creates its parent, then runs the one-time,
 * non-destructive migration of the legacy `Uraura` profile into `Usagii` when appropriate:
 * - Runs only when `profile.db` is absent, or when `profile.db.migration-pending` exists (a
 *   migration deferred by an earlier launch). Never overwrites an existing DB in place.
 * - While a legacy engine is running (`legacyEngineRunning`), never snapshots the live legacy DB:
 *   writes the pending marker (if `profile.db` is still absent) and logs one deferral line.
 * - Resuming a deferred migration moves the fresh DB created meanwhile (`profile.db` plus
 *   -wal/-shm) aside to `profile.db.pre-migration-<timestamp>[-wal|-shm]` and its `blobs` dir to
 *   `blobs.pre-migration-<timestamp>`; nothing is deleted. If moving aside fails it is rolled back
 *   and the marker is kept for the next launch. If the migration then fails, the moved files are
 *   restored (blobs copied by the failed attempt are removed first). The marker is removed only
 *   after a completed migration, or when it is definitively abandoned: the legacy DB has
 *   disappeared or cannot be snapshotted (corrupt). Any other failure, or `profile.db`
 *   reappearing during the snapshot, keeps the marker so the next launch retries.
 * - The DB is snapshotted into `profile.db.migrating`; then `<legacy dir>/blobs` is copied into
 *   `blobs.migrating` and renamed to `blobs` (only when the new `blobs` is absent); then
 *   `profile.db.migrating` is renamed to `profile.db`, so `profile.db` exists only after the
 *   migration ran. A blob copy failure is logged, its partial copy removed, and the DB migration
 *   still completes (attachments are degraded rather than losing all history).
 * - Every migration failure is logged and never thrown; the engine then starts with a fresh DB.
 * The caller must hold the per-user engine lock so no other engine opens the new DB concurrently.
 * @consumers `main.ts` (before `SqliteWorkerClient.open`), `packages/engine/test/engine-cli.test.ts`
 */
export function prepareProfilePath(
  path: string,
  {
    validate = assertLocalDbPath,
    probe = win32DriveProbe,
    mkdir = mkdirSync,
    exists = existsSync,
    rename = renameSync,
    remove = removePath,
    // Declared after `remove` so the default snapshot routes its partial-file cleanup through it.
    snapshot = (src: string, dest: string) =>
      vacuumSnapshot(src, dest, defaultSnapshotOpener, remove),
    copyDir = copyDirectory,
    writeFile = writeTextFile,
    now = () => new Date(),
    log = (message: string) => console.error(message),
    legacyEngineRunning = legacyEngineRunningFromEnv,
  }: ProfilePathPorts = {},
): void {
  validate(path, probe);
  mkdir(dirname(path), { recursive: true });
  const marker = `${path}${MIGRATION_PENDING_SUFFIX}`;
  const pending = exists(marker);
  const removeMarker = (): void => {
    try {
      remove(marker);
    } catch (error) {
      log(`usagii-engine: could not remove ${marker}: ${errorMessage(error)}`);
    }
  };
  if (exists(path) && !pending) return;
  const legacy = legacyProfilePathFor(path);
  if (!legacy || !exists(legacy)) {
    if (pending) {
      log('usagii-engine: deferred profile migration dropped; legacy profile DB no longer exists');
      removeMarker();
    }
    return;
  }
  if (legacyEngineRunning()) {
    if (!pending && !exists(path)) {
      try {
        writeFile(marker, `${JSON.stringify({ legacy, deferredAt: now().toISOString() })}\n`);
      } catch (error) {
        log(`usagii-engine: could not write ${marker}: ${errorMessage(error)}`);
      }
    }
    log('usagii-engine: legacy engine still running; deferring profile migration to next launch');
    return;
  }

  const profileDir = dirname(path);
  const blobsDir = join(profileDir, 'blobs');
  // Moves performed to set aside the fresh DB of a deferred session: [from, to].
  const movedAside: Array<readonly [string, string]> = [];
  const restoreAside = (): void => {
    for (const [from, to] of movedAside.reverse()) {
      try {
        if (!exists(from)) rename(to, from);
      } catch (error) {
        log(`usagii-engine: could not restore ${to} to ${from}: ${errorMessage(error)}`);
      }
    }
    movedAside.length = 0;
  };

  if (pending && exists(path)) {
    const suffix = `.pre-migration-${timestampSuffix(now())}`;
    const aside = `${path}${suffix}`;
    const moves: Array<readonly [string, string]> = [
      [path, aside],
      [`${path}-wal`, `${aside}-wal`],
      [`${path}-shm`, `${aside}-shm`],
      [blobsDir, `${blobsDir}${suffix}`],
    ];
    try {
      for (const [from, to] of moves) {
        if (!exists(from)) continue;
        rename(from, to);
        movedAside.push([from, to]);
      }
    } catch (error) {
      restoreAside();
      log(
        `usagii-engine: could not move the fresh profile aside for the deferred migration; retrying next launch: ${errorMessage(error)}`,
      );
      return;
    }
    log(
      `usagii-engine: resuming deferred profile migration; fresh profile moved aside to ${aside}`,
    );
  }

  const temp = `${path}.migrating`;
  const cleanup = (): void => {
    try {
      remove(temp);
    } catch {
      // best effort
    }
  };
  // The legacy DB could not be snapshotted (unreadable/corrupt): retrying cannot help.
  let snapshotFailed = false;
  let createdBlobsDir = false;
  try {
    cleanup();
    try {
      snapshot(legacy, temp);
    } catch (error) {
      snapshotFailed = true;
      throw error;
    }
    // Re-check: never overwrite a DB that appeared while we were snapshotting. The legacy
    // history was not migrated, so a pending marker is kept and the next launch retries.
    if (exists(path)) {
      cleanup();
      restoreAside();
      log(
        `usagii-engine: ${path} appeared during the legacy profile migration; ${
          pending ? 'keeping the migration pending for the next launch' : 'skipping migration'
        }`,
      );
      return;
    }
    createdBlobsDir = copyLegacyBlobs(join(dirname(legacy), 'blobs'), blobsDir, {
      exists,
      remove,
      rename,
      copyDir,
      log,
    });
    rename(temp, path);
    if (pending) {
      removeMarker();
      log(`usagii-engine: deferred profile migration from ${legacy} completed`);
    }
  } catch (error) {
    cleanup();
    if (createdBlobsDir) {
      // Drop the blobs copied for this failed attempt so the set-aside fresh blobs can return.
      try {
        remove(blobsDir);
      } catch (removeError) {
        log(`usagii-engine: could not remove ${blobsDir}: ${errorMessage(removeError)}`);
      }
    }
    restoreAside();
    if (pending && snapshotFailed) removeMarker();
    log(
      `usagii-engine: legacy profile migration from ${legacy} failed; ${
        pending && !snapshotFailed
          ? 'keeping the migration pending for the next launch'
          : 'starting with a fresh profile'
      }: ${errorMessage(error)}`,
    );
  }
}

/** Copies the legacy blobs into a new `blobsDir`; returns true only when it created `blobsDir`. */
function copyLegacyBlobs(
  legacyBlobs: string,
  blobsDir: string,
  ports: {
    readonly exists: (path: string) => boolean;
    readonly remove: (path: string) => void;
    readonly rename: (src: string, dest: string) => void;
    readonly copyDir: (src: string, dest: string) => void;
    readonly log: (message: string) => void;
  },
): boolean {
  const { exists, remove, rename, copyDir, log } = ports;
  if (!exists(legacyBlobs) || exists(blobsDir)) return false;
  const temp = `${blobsDir}.migrating`;
  const cleanup = (): void => {
    try {
      remove(temp);
    } catch {
      // best effort
    }
  };
  try {
    cleanup();
    copyDir(legacyBlobs, temp);
    rename(temp, blobsDir);
    return true;
  } catch (error) {
    cleanup();
    log(
      `usagii-engine: copying legacy blobs from ${legacyBlobs} failed; attachments may be missing: ${errorMessage(error)}`,
    );
    return false;
  }
}
