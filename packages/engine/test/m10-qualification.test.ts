import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeMessage, PROTOCOL_VERSION } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS as ALL_MIGRATIONS } from '../src/db/migrations/index';
import { BackupManager } from '../src/m10/backup';
import {
  buildCjkFtsQuery,
  runQualificationBenchmark,
  segmentCjkForFts,
} from '../src/m10/benchmark';
import { QualificationService } from '../src/m10/service';
import {
  buildUpdateManifestPayload,
  negotiateProtocolVersion,
  UpdateStager,
} from '../src/m10/updates';
import { EnginePipeServer } from '../src/pipe-server';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function sendPipeM10(pipeName: string, type: string, payload: unknown, id: string) {
  return new Promise<ReturnType<typeof decodeMessage>>((resolve, reject) => {
    const sock = createConnection(pipeName);
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`timeout for ${type}`));
    }, 5_000);
    sock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        const line = buf.slice(0, nl).trim();
        sock.end();
        resolve(decodeMessage(line));
      }
    });
    sock.once('connect', () => {
      sock.write(`${JSON.stringify({ v: PROTOCOL_VERSION, id, type, payload })}\n`);
    });
  });
}

describe('M10 Qualification: backup/restore, signed updates, CJK/stream benchmarks', () => {
  test('enforces disk-full fail closed, SHA-256 tamper rejection, downgrade block & verified restore', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ura-m10-bk-'));
    temps.push(dir);
    const dbPath = join(dir, 'profile.db');
    const backupDir = join(dir, 'backups');

    const db = new Database(dbPath, { strict: true });
    try {
      runMigrations(db, ALL_MIGRATIONS);
      db.run("INSERT INTO profile_meta (meta_key, meta_value) VALUES ('m10_probe', 'intact')");
    } finally {
      db.close();
    }

    // Disk-full fails closed before creating any partial backup.
    const fullMgr = new BackupManager({
      dbPath,
      schemaVersion: 11,
      checkFreeBytes: () => 128,
      now: () => 1_000,
    });
    const fullRes = fullMgr.createBackup({ backupId: 'bk-full', targetDir: backupDir });
    expect(fullRes.allowed).toBe(false);
    expect(fullRes.blocker).toBe('disk_full');

    // Valid backup creates verified snapshot + manifest.
    const mgr = new BackupManager({
      dbPath,
      schemaVersion: 11,
      checkFreeBytes: () => 10_000_000,
      now: () => 2_000,
    });
    const okRes = mgr.createBackup({ backupId: 'bk-v11', targetDir: backupDir });
    expect(okRes.allowed).toBe(true);
    expect(okRes.backup?.verified).toBe(true);
    expect(mgr.listBackups()).toHaveLength(1);

    // Older schema cannot downgrade a newer schema in place.
    const downgradeRes = mgr.restoreBackup({
      backupId: 'bk-v11',
      targetDbPath: join(dir, 'newer.db'),
      currentSchemaVersion: 12,
      allowCleanTarget: false,
    });
    expect(downgradeRes.allowed).toBe(false);
    expect(downgradeRes.blocker).toBe('incompatible_downgrade_blocked');

    // Clean target restore succeeds and preserves committed data.
    const restoredPath = join(dir, 'restored', 'profile.db');
    const restoreOk = mgr.restoreBackup({
      backupId: 'bk-v11',
      targetDbPath: restoredPath,
      currentSchemaVersion: 12,
      allowCleanTarget: true,
    });
    expect(restoreOk.allowed).toBe(true);
    const restoredDb = new Database(restoredPath, { readonly: true });
    let row: { meta_value: string } | null = null;
    try {
      row = restoredDb
        .query<{ meta_value: string }, []>(
          "SELECT meta_value FROM profile_meta WHERE meta_key = 'm10_probe'",
        )
        .get();
    } finally {
      restoredDb.close();
    }
    expect(row?.meta_value).toBe('intact');

    // Tampered backup is rejected by SHA-256 check before overwriting target.
    if (okRes.backup) {
      const orig = readFileSync(okRes.backup.filePath);
      orig[orig.length - 1] = (orig[orig.length - 1] ?? 0) ^ 0xff;
      writeFileSync(okRes.backup.filePath, orig);
    }
    const tampered = mgr.restoreBackup({
      backupId: 'bk-v11',
      targetDbPath: join(dir, 'tampered.db'),
      currentSchemaVersion: 11,
      allowCleanTarget: false,
    });
    expect(tampered.allowed).toBe(false);
    expect(tampered.blocker).toBe('backup_digest_mismatch');

    const missing = mgr.restoreBackup({
      backupId: 'missing-id',
      targetDbPath: join(dir, 'missing.db'),
      currentSchemaVersion: 11,
      allowCleanTarget: true,
    });
    expect(missing.blocker).toBe('backup_not_found');
  });

  test('verifies Ed25519 signed updates, protocol pairing, older client rejection, and active-job drain', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ura-m10-upd-'));
    temps.push(dir);
    const stager = new UpdateStager({ stageDir: join(dir, 'updates'), now: () => 5_000 });
    expect(stager.getState()).toBeNull();

    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const artifact = Buffer.from('usagii-signed-desktop-package-v0.2.0', 'utf8');
    const artifactSha256 = createHash('sha256').update(artifact).digest('hex');
    const manifest = buildUpdateManifestPayload(
      'upd-200',
      '0.2.0',
      PROTOCOL_VERSION,
      artifactSha256,
    );
    const sig = sign(null, manifest, privateKey).toString('base64');

    // Digest mismatch rejects cleanly.
    expect(
      stager.stage({
        updateId: 'upd-200',
        targetVersion: '0.2.0',
        protocolVersion: PROTOCOL_VERSION,
        artifactBytesBase64: artifact.toString('base64'),
        artifactSha256: '0'.repeat(64),
        signatureBase64: sig,
        publicKeyPem,
        activeJobCount: 0,
        deferUntilDrain: false,
      }).blocker,
    ).toBe('digest_mismatch');

    // Older client / mismatched protocol rejects explicitly.
    expect(negotiateProtocolVersion(0)).toEqual({
      compatible: false,
      blocker: 'client_protocol_too_old',
      serverProtocolVersion: 1,
    });
    expect(negotiateProtocolVersion(99)).toEqual({
      compatible: false,
      blocker: 'client_protocol_unsupported',
      serverProtocolVersion: 1,
    });
    expect(negotiateProtocolVersion(PROTOCOL_VERSION).compatible).toBe(true);
    expect(
      stager.stage({
        updateId: 'upd-200',
        targetVersion: '0.2.0',
        protocolVersion: 2,
        artifactBytesBase64: artifact.toString('base64'),
        artifactSha256,
        signatureBase64: sig,
        publicKeyPem,
        activeJobCount: 0,
        deferUntilDrain: false,
      }).blocker,
    ).toBe('protocol_version_mismatch');

    // Tampered signature rejects cleanly.
    expect(
      stager.stage({
        updateId: 'upd-200',
        targetVersion: '0.2.0',
        protocolVersion: PROTOCOL_VERSION,
        artifactBytesBase64: artifact.toString('base64'),
        artifactSha256,
        signatureBase64: Buffer.from('bad-signature').toString('base64'),
        publicKeyPem,
        activeJobCount: 0,
        deferUntilDrain: false,
      }).blocker,
    ).toBe('invalid_signature');

    // Active job blocks immediate stage when deferUntilDrain=false.
    expect(
      stager.stage({
        updateId: 'upd-200',
        targetVersion: '0.2.0',
        protocolVersion: PROTOCOL_VERSION,
        artifactBytesBase64: artifact.toString('base64'),
        artifactSha256,
        signatureBase64: sig,
        publicKeyPem,
        activeJobCount: 2,
        deferUntilDrain: false,
      }).blocker,
    ).toBe('active_jobs_running');

    // Active job defers cleanly when deferUntilDrain=true.
    const deferred = stager.stage({
      updateId: 'upd-200',
      targetVersion: '0.2.0',
      protocolVersion: PROTOCOL_VERSION,
      artifactBytesBase64: artifact.toString('base64'),
      artifactSha256,
      signatureBase64: sig,
      publicKeyPem,
      activeJobCount: 2,
      deferUntilDrain: true,
    });
    expect(deferred.allowed).toBe(true);
    expect(deferred.updateState.status).toBe('deferred_until_drain');

    // Once drained (activeJobCount=0), update stages cleanly.
    const staged = stager.stage({
      updateId: 'upd-200',
      targetVersion: '0.2.0',
      protocolVersion: PROTOCOL_VERSION,
      artifactBytesBase64: artifact.toString('base64'),
      artifactSha256,
      signatureBase64: sig,
      publicKeyPem,
      activeJobCount: 0,
      deferUntilDrain: false,
    });
    expect(staged.allowed).toBe(true);
    expect(staged.updateState.status).toBe('staged');
    expect(staged.updateState.stagedPath).toContain('upd-200-0.2.0.bin');
  });

  test('runs reproducible FTS5/CJK/6-stream benchmarks and routes M10 over EnginePipeServer', async () => {
    expect(segmentCjkForFts('plain')).toBe('plain');
    expect(buildCjkFtsQuery('')).toBe('""');
    expect(buildCjkFtsQuery('alpha')).toBe('"alpha"');

    const bench = runQualificationBenchmark({
      benchmarkId: 'bench-unit-1',
      corpusDocs: 300,
      streamCount: 6,
      tokensPerStream: 100,
    });
    expect(bench.cjkChineseHits).toBeGreaterThan(0);
    expect(bench.cjkJapaneseHits).toBeGreaterThan(0);
    expect(bench.ipcBytes).toBeGreaterThan(0);
    expect(bench.queuePeak).toBeGreaterThan(0);

    const dir = mkdtempSync(join(tmpdir(), 'ura-m10-pipe-'));
    temps.push(dir);
    const dbPath = join(dir, 'profile.db');
    const db = new Database(dbPath, { strict: true });
    runMigrations(db, ALL_MIGRATIONS);
    db.close();

    const backupDir = join(dir, 'backups');
    mkdirSync(backupDir, { recursive: true });
    const qualification = new QualificationService({
      dbPath,
      schemaVersion: 11,
      stageDir: join(dir, 'updates'),
      now: () => 9_000,
    });
    const pipeName = `\\\\.\\pipe\\usagii-m10-test-${process.pid}-${Date.now()}`;
    const server = new EnginePipeServer({ pipeName, qualification });
    await server.listen();

    try {
      const bk = await sendPipeM10(
        pipeName,
        'backup.create',
        { backupId: 'bk-pipe-1', targetDir: backupDir },
        'q-bk',
      );
      expect(bk.type).toBe('backup.create.result');

      const bm = await sendPipeM10(
        pipeName,
        'benchmark.run',
        { benchmarkId: 'bench-pipe-1', corpusDocs: 200, streamCount: 6, tokensPerStream: 50 },
        'q-bm',
      );
      expect(bm.type).toBe('benchmark.result');

      const status = await sendPipeM10(pipeName, 'qualification.status', {}, 'q-st');
      expect(status.type).toBe('qualification.status.result');
      if (status.type === 'qualification.status.result') {
        expect(status.payload.backups).toHaveLength(1);
        expect(status.payload.latestBenchmark?.benchmarkId).toBe('bench-pipe-1');
        expect(status.payload.schemaVersion).toBe(11);
      }
    } finally {
      await server.close();
    }
  });
});
