import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BackupRecord } from '@usagii/shared';

export interface BackupManagerOptions {
  readonly dbPath: string;
  readonly schemaVersion: number;
  readonly checkFreeBytes?: (dir: string) => number;
  readonly now?: () => number;
}

export interface BackupOutcome {
  readonly backup: BackupRecord | null;
  readonly restoredFromId: string | null;
  readonly allowed: boolean;
  readonly blocker: string | null;
}

function sha256File(filePath: string): string {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function defaultCheckFreeBytes(dir: string): number {
  let cursor = resolve(dir);
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  try {
    const stats = statfsSync(cursor);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function verifySqliteIntegrity(filePath: string): boolean {
  const db = new Database(filePath, { readonly: true });
  try {
    const row = db.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get();
    return row?.integrity_check === 'ok';
  } catch {
    return false;
  } finally {
    db.close();
  }
}

function sqliteEscapePath(filePath: string): string {
  return filePath.replace(/'/g, "''");
}

/**
 * Manages atomic SQLite snapshot backups (`VACUUM INTO`), SHA-256 manifests,
 * disk-full fail-closed guards, and downgrade-safe verified restores.
 */
export class BackupManager {
  private readonly dbPath: string;
  private readonly schemaVersion: number;
  private readonly checkFreeBytes: (dir: string) => number;
  private readonly now: () => number;
  private readonly backups = new Map<string, BackupRecord>();

  constructor(options: BackupManagerOptions) {
    this.dbPath = options.dbPath;
    this.schemaVersion = options.schemaVersion;
    this.checkFreeBytes = options.checkFreeBytes ?? defaultCheckFreeBytes;
    this.now = options.now ?? Date.now;
  }

  listBackups(): readonly BackupRecord[] {
    return [...this.backups.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  createBackup(input: {
    readonly backupId: string;
    readonly targetDir: string;
    readonly minFreeBytes?: number;
  }): BackupOutcome {
    const sourceBytes = existsSync(this.dbPath) ? statSync(this.dbPath).size : 4096;
    const required = Math.max(sourceBytes, 4096) + (input.minFreeBytes ?? 0);
    if (this.checkFreeBytes(input.targetDir) < required) {
      return {
        backup: null,
        restoredFromId: null,
        allowed: false,
        blocker: 'disk_full',
      };
    }

    mkdirSync(input.targetDir, { recursive: true });
    const destPath = join(input.targetDir, `${input.backupId}.sqlite`);
    const metaPath = join(input.targetDir, `${input.backupId}.meta.json`);
    if (existsSync(destPath)) {
      rmSync(destPath, { force: true });
    }

    const db = new Database(this.dbPath, { readonly: true });
    try {
      db.exec(`VACUUM INTO '${sqliteEscapePath(destPath)}'`);
    } catch {
      rmSync(destPath, { force: true });
      return {
        backup: null,
        restoredFromId: null,
        allowed: false,
        blocker: 'backup_write_failed',
      };
    } finally {
      db.close();
    }

    const verified = verifySqliteIntegrity(destPath);
    if (!verified) {
      rmSync(destPath, { force: true });
      return {
        backup: null,
        restoredFromId: null,
        allowed: false,
        blocker: 'backup_integrity_failed',
      };
    }

    const record: BackupRecord = {
      backupId: input.backupId,
      filePath: destPath,
      schemaVersion: this.schemaVersion,
      sha256: sha256File(destPath),
      byteLength: statSync(destPath).size,
      createdAt: this.now(),
      verified: true,
    };
    writeFileSync(metaPath, JSON.stringify(record, null, 2), 'utf8');
    this.backups.set(record.backupId, record);
    return {
      backup: record,
      restoredFromId: null,
      allowed: true,
      blocker: null,
    };
  }

  restoreBackup(input: {
    readonly backupId: string;
    readonly targetDbPath: string;
    readonly currentSchemaVersion: number;
    readonly allowCleanTarget: boolean;
  }): BackupOutcome {
    const record = this.backups.get(input.backupId) ?? null;
    if (!record || !existsSync(record.filePath)) {
      return {
        backup: record,
        restoredFromId: null,
        allowed: false,
        blocker: 'backup_not_found',
      };
    }

    const actualDigest = sha256File(record.filePath);
    if (actualDigest !== record.sha256) {
      return {
        backup: record,
        restoredFromId: null,
        allowed: false,
        blocker: 'backup_digest_mismatch',
      };
    }

    if (record.schemaVersion < input.currentSchemaVersion && !input.allowCleanTarget) {
      return {
        backup: record,
        restoredFromId: null,
        allowed: false,
        blocker: 'incompatible_downgrade_blocked',
      };
    }

    if (!verifySqliteIntegrity(record.filePath)) {
      return {
        backup: record,
        restoredFromId: null,
        allowed: false,
        blocker: 'backup_integrity_failed',
      };
    }

    mkdirSync(dirname(input.targetDbPath), { recursive: true });
    const tmpPath = `${input.targetDbPath}.restore.tmp`;
    copyFileSync(record.filePath, tmpPath);
    if (!verifySqliteIntegrity(tmpPath)) {
      rmSync(tmpPath, { force: true });
      return {
        backup: record,
        restoredFromId: null,
        allowed: false,
        blocker: 'restore_integrity_failed',
      };
    }
    renameSync(tmpPath, input.targetDbPath);
    return {
      backup: record,
      restoredFromId: record.backupId,
      allowed: true,
      blocker: null,
    };
  }
}
