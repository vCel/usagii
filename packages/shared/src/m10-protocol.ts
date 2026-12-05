import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

const msgId = z.string().min(1).max(64);
const safeStr = (max: number) => z.string().min(1).max(max);

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: msgId,
    type: z.literal(type),
    payload,
  });
}

export const backupRecordSchema = z.strictObject({
  backupId: z.string().regex(ID_RE),
  filePath: safeStr(512),
  schemaVersion: z.int().nonnegative(),
  sha256: z.string().regex(SHA256_RE),
  byteLength: z.int().nonnegative(),
  createdAt: z.int().nonnegative(),
  verified: z.boolean(),
});
export type BackupRecord = z.infer<typeof backupRecordSchema>;

export const updateStageStatusSchema = z.enum([
  'idle',
  'deferred_until_drain',
  'staged',
  'rejected',
]);
export type UpdateStageStatus = z.infer<typeof updateStageStatusSchema>;

export const updateStageRecordSchema = z.strictObject({
  updateId: z.string().regex(ID_RE),
  targetVersion: safeStr(32),
  protocolVersion: z.int().positive(),
  artifactSha256: z.string().regex(SHA256_RE),
  status: updateStageStatusSchema,
  blocker: safeStr(128).nullable(),
  activeJobCount: z.int().nonnegative(),
  stagedPath: safeStr(512).nullable(),
  updatedAt: z.int().nonnegative(),
});
export type UpdateStageRecord = z.infer<typeof updateStageRecordSchema>;

export const benchmarkReportSchema = z.strictObject({
  benchmarkId: z.string().regex(ID_RE),
  runtimeVersion: safeStr(64),
  platform: safeStr(32),
  arch: safeStr(32),
  corpusDocs: z.int().positive(),
  warmFtsMs: z.number().nonnegative(),
  coldFtsMs: z.number().nonnegative(),
  cjkChineseHits: z.int().nonnegative(),
  cjkJapaneseHits: z.int().nonnegative(),
  streamP50Ms: z.number().nonnegative(),
  streamP95Ms: z.number().nonnegative(),
  streamP99Ms: z.number().nonnegative(),
  ipcBytes: z.int().nonnegative(),
  queuePeak: z.int().nonnegative(),
  measuredAt: z.int().nonnegative(),
});
export type BenchmarkReport = z.infer<typeof benchmarkReportSchema>;

const backupResultPayloadSchema = z.strictObject({
  backup: backupRecordSchema.nullable(),
  restoredFromId: z.string().regex(ID_RE).nullable(),
  allowed: z.boolean(),
  blocker: safeStr(128).nullable(),
});

export const m10MessageSchema = z.discriminatedUnion('type', [
  envelope('qualification.status', z.strictObject({})),
  envelope(
    'qualification.status.result',
    z.strictObject({
      schemaVersion: z.int().nonnegative(),
      protocolVersion: z.int().positive(),
      backups: z.array(backupRecordSchema).max(100),
      updateState: updateStageRecordSchema.nullable(),
      latestBenchmark: benchmarkReportSchema.nullable(),
    }),
  ),
  envelope(
    'backup.create',
    z.strictObject({
      backupId: z.string().regex(ID_RE),
      targetDir: safeStr(512),
      minFreeBytes: z.int().nonnegative().optional(),
    }),
  ),
  envelope('backup.create.result', backupResultPayloadSchema),
  envelope(
    'backup.restore',
    z.strictObject({
      backupId: z.string().regex(ID_RE),
      targetDbPath: safeStr(512),
      currentSchemaVersion: z.int().nonnegative(),
      allowCleanTarget: z.boolean(),
    }),
  ),
  envelope('backup.restore.result', backupResultPayloadSchema),
  envelope(
    'update.stage',
    z.strictObject({
      updateId: z.string().regex(ID_RE),
      targetVersion: safeStr(32),
      protocolVersion: z.int().positive(),
      artifactBytesBase64: safeStr(65536),
      artifactSha256: z.string().regex(SHA256_RE),
      signatureBase64: safeStr(512),
      publicKeyPem: safeStr(2048),
      activeJobCount: z.int().nonnegative(),
      deferUntilDrain: z.boolean(),
    }),
  ),
  envelope(
    'update.result',
    z.strictObject({
      updateState: updateStageRecordSchema.nullable(),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
  envelope(
    'benchmark.run',
    z.strictObject({
      benchmarkId: z.string().regex(ID_RE),
      corpusDocs: z.int().min(10).max(50000),
      streamCount: z.int().min(1).max(16),
      tokensPerStream: z.int().min(10).max(2000),
    }),
  ),
  envelope(
    'benchmark.result',
    z.strictObject({
      report: benchmarkReportSchema,
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
]);

export type M10Message = z.infer<typeof m10MessageSchema>;

export const M10_MESSAGE_TYPES = [
  'qualification.status',
  'qualification.status.result',
  'backup.create',
  'backup.create.result',
  'backup.restore',
  'backup.restore.result',
  'update.stage',
  'update.result',
  'benchmark.run',
  'benchmark.result',
] as const;
