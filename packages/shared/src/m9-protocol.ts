import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const OID_RE = /^[0-9a-f]{7,64}$/;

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

export const pairedClientPlatformSchema = z.enum(['desktop', 'mobile']);
export type PairedClientPlatform = z.infer<typeof pairedClientPlatformSchema>;

export const pairedClientModeSchema = z.enum(['read_only_mirror', 'authorized_control']);
export type PairedClientMode = z.infer<typeof pairedClientModeSchema>;

export const pairedClientRecordSchema = z.strictObject({
  clientId: z.string().regex(ID_RE),
  deviceName: safeStr(128),
  platform: pairedClientPlatformSchema,
  mode: pairedClientModeSchema,
  relayKeyFingerprint: z.string().regex(SHA256_RE),
  allowedScopes: z.array(safeStr(128)).max(64),
  lastCursor: z.string().max(64),
  active: z.boolean(),
  pairedAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type PairedClientRecord = z.infer<typeof pairedClientRecordSchema>;

export const remoteWorkerLeaseStatusSchema = z.enum([
  'leased',
  'reconciled',
  'rejected',
  'expired',
]);
export type RemoteWorkerLeaseStatus = z.infer<typeof remoteWorkerLeaseStatusSchema>;

export const remoteWorkerLeaseRecordSchema = z.strictObject({
  leaseId: z.string().regex(ID_RE),
  workerId: z.string().regex(ID_RE),
  jobId: z.string().regex(ID_RE),
  epoch: z.int().positive(),
  baseOid: z.string().regex(OID_RE),
  patchDigest: z.string().regex(SHA256_RE),
  artifactManifestDigest: z.string().regex(SHA256_RE),
  localAuthForwarded: z.literal(false),
  status: remoteWorkerLeaseStatusSchema,
  diffPreview: safeStr(4096).nullable(),
  blocker: safeStr(128).nullable(),
  expiresAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type RemoteWorkerLeaseRecord = z.infer<typeof remoteWorkerLeaseRecordSchema>;

export const workflowStepSpecSchema = z.strictObject({
  stepId: z.string().regex(ID_RE),
  dependsOn: z.array(z.string().regex(ID_RE)).max(32),
  action: safeStr(256),
  requiredGrant: safeStr(128).nullable(),
  retryBudget: z.int().min(0).max(5),
});
export type WorkflowStepSpec = z.infer<typeof workflowStepSpecSchema>;

export const workflowRecordSchema = z.strictObject({
  workflowId: z.string().regex(ID_RE),
  version: z.int().positive(),
  displayName: safeStr(128),
  concurrencyLimit: z.int().min(1).max(16),
  steps: z.array(workflowStepSpecSchema).min(1).max(32),
  active: z.boolean(),
  updatedAt: z.int().nonnegative(),
});
export type WorkflowRecord = z.infer<typeof workflowRecordSchema>;

export const workflowRunStatusSchema = z.enum(['running', 'completed', 'failed', 'deduped']);
export type WorkflowRunStatus = z.infer<typeof workflowRunStatusSchema>;

export const workflowRunRecordSchema = z.strictObject({
  runId: z.string().regex(ID_RE),
  workflowId: z.string().regex(ID_RE),
  workflowVersion: z.int().positive(),
  idempotencyKey: z.string().regex(ID_RE),
  status: workflowRunStatusSchema,
  completedStepIds: z.array(z.string().regex(ID_RE)).max(32),
  blocker: safeStr(128).nullable(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type WorkflowRunRecord = z.infer<typeof workflowRunRecordSchema>;

export const scheduleKindSchema = z.enum(['cron', 'interval']);
export type ScheduleKind = z.infer<typeof scheduleKindSchema>;

export const dstPolicySchema = z.enum(['skip', 'run_once_earlier', 'run_once_later']);
export type DstPolicy = z.infer<typeof dstPolicySchema>;

export const scheduleRecordSchema = z.strictObject({
  scheduleId: z.string().regex(ID_RE),
  workflowId: z.string().regex(ID_RE),
  kind: scheduleKindSchema,
  expression: safeStr(128),
  timezone: safeStr(128),
  dstPolicy: dstPolicySchema,
  nextDueAt: z.int().nonnegative(),
  lastEvaluatedAt: z.int().nonnegative().nullable(),
  active: z.boolean(),
  updatedAt: z.int().nonnegative(),
});
export type ScheduleRecord = z.infer<typeof scheduleRecordSchema>;

export const scheduleOccurrenceStatusSchema = z.enum(['triggered', 'missed', 'deduped']);
export type ScheduleOccurrenceStatus = z.infer<typeof scheduleOccurrenceStatusSchema>;

export const scheduleOccurrenceRecordSchema = z.strictObject({
  scheduleId: z.string().regex(ID_RE),
  occurrenceKey: z.string().regex(ID_RE),
  scheduledFor: z.int().nonnegative(),
  status: scheduleOccurrenceStatusSchema,
  runId: z.string().regex(ID_RE).nullable(),
  recordedAt: z.int().nonnegative(),
});
export type ScheduleOccurrenceRecord = z.infer<typeof scheduleOccurrenceRecordSchema>;

export const bridgePlatformSchema = z.enum(['slack', 'discord', 'telegram']);
export type BridgePlatform = z.infer<typeof bridgePlatformSchema>;

export const bridgeBindingRecordSchema = z.strictObject({
  bindingId: z.string().regex(ID_RE),
  platform: bridgePlatformSchema,
  externalUserId: safeStr(128),
  channelId: safeStr(128),
  principalId: z.string().regex(ID_RE),
  projectId: z.string().regex(ID_RE),
  allowedCommands: z.array(safeStr(128)).max(32),
  verified: z.boolean(),
  active: z.boolean(),
  updatedAt: z.int().nonnegative(),
});
export type BridgeBindingRecord = z.infer<typeof bridgeBindingRecordSchema>;

export const bridgeEventRecordSchema = z.strictObject({
  eventId: z.string().regex(ID_RE),
  bindingId: z.string().regex(ID_RE),
  platform: bridgePlatformSchema,
  command: safeStr(128),
  normalizedJobId: z.string().regex(ID_RE).nullable(),
  notificationSummary: safeStr(512),
  redacted: z.literal(true),
  allowed: z.boolean(),
  blocker: safeStr(128).nullable(),
  createdAt: z.int().nonnegative(),
});
export type BridgeEventRecord = z.infer<typeof bridgeEventRecordSchema>;

export const m9MessageSchema = z.discriminatedUnion('type', [
  envelope('automation.list', z.strictObject({})),
  envelope(
    'automation.list.result',
    z.strictObject({
      pairedClients: z.array(pairedClientRecordSchema).max(128),
      workerLeases: z.array(remoteWorkerLeaseRecordSchema).max(256),
      workflows: z.array(workflowRecordSchema).max(128),
      workflowRuns: z.array(workflowRunRecordSchema).max(512),
      schedules: z.array(scheduleRecordSchema).max(128),
      occurrences: z.array(scheduleOccurrenceRecordSchema).max(512),
      bridgeBindings: z.array(bridgeBindingRecordSchema).max(128),
      bridgeEvents: z.array(bridgeEventRecordSchema).max(512),
    }),
  ),
  envelope(
    'paired.client.pair',
    z.strictObject({
      clientId: z.string().regex(ID_RE),
      deviceName: safeStr(128),
      platform: pairedClientPlatformSchema,
      mode: pairedClientModeSchema,
      pairingCode: safeStr(64),
      confirmLocal: z.boolean(),
      relayKeyFingerprint: z.string().regex(SHA256_RE),
      allowedScopes: z.array(safeStr(128)).max(64),
    }),
  ),
  envelope(
    'paired.client.revoke',
    z.strictObject({
      clientId: z.string().regex(ID_RE),
    }),
  ),
  envelope(
    'paired.client.result',
    z.strictObject({
      client: pairedClientRecordSchema.nullable(),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
  envelope(
    'paired.client.command',
    z.strictObject({
      clientId: z.string().regex(ID_RE),
      scope: safeStr(128),
      cursor: z.string().max(64),
      commandSummary: safeStr(512),
    }),
  ),
  envelope(
    'paired.client.command.result',
    z.strictObject({
      clientId: z.string().regex(ID_RE),
      allowed: z.boolean(),
      cursor: z.string().max(64),
      blocker: safeStr(128).nullable(),
    }),
  ),
  envelope(
    'remote.worker.lease.create',
    z.strictObject({
      leaseId: z.string().regex(ID_RE),
      workerId: z.string().regex(ID_RE),
      jobId: z.string().regex(ID_RE),
      epoch: z.int().positive(),
      baseOid: z.string().regex(OID_RE),
      patchDigest: z.string().regex(SHA256_RE),
      artifactManifestDigest: z.string().regex(SHA256_RE),
      localAuthForwarded: z.literal(false),
      ttlMs: z.int().min(1_000).max(86_400_000),
    }),
  ),
  envelope(
    'remote.worker.reconcile',
    z.strictObject({
      leaseId: z.string().regex(ID_RE),
      epoch: z.int().positive(),
      patchDigest: z.string().regex(SHA256_RE),
      artifactManifestDigest: z.string().regex(SHA256_RE),
      diffPreview: safeStr(4096),
      attemptedCanonicalMutation: z.boolean().optional(),
    }),
  ),
  envelope(
    'remote.worker.result',
    z.strictObject({
      lease: remoteWorkerLeaseRecordSchema.nullable(),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
  envelope(
    'workflow.upsert',
    z.strictObject({
      workflowId: z.string().regex(ID_RE),
      version: z.int().positive(),
      displayName: safeStr(128),
      concurrencyLimit: z.int().min(1).max(16),
      steps: z.array(workflowStepSpecSchema).min(1).max(32),
      active: z.boolean(),
    }),
  ),
  envelope(
    'workflow.run.start',
    z.strictObject({
      runId: z.string().regex(ID_RE),
      workflowId: z.string().regex(ID_RE),
      idempotencyKey: z.string().regex(ID_RE),
      grantedScopes: z.array(safeStr(128)).max(64),
    }),
  ),
  envelope(
    'workflow.result',
    z.strictObject({
      workflow: workflowRecordSchema.nullable(),
      run: workflowRunRecordSchema.nullable(),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
  envelope(
    'schedule.upsert',
    z.strictObject({
      scheduleId: z.string().regex(ID_RE),
      workflowId: z.string().regex(ID_RE),
      kind: scheduleKindSchema,
      expression: safeStr(128),
      timezone: safeStr(128),
      dstPolicy: dstPolicySchema,
      nextDueAt: z.int().nonnegative(),
      active: z.boolean(),
    }),
  ),
  envelope(
    'schedule.evaluate',
    z.strictObject({
      nowMs: z.int().nonnegative(),
      graceWindowMs: z.int().min(1_000).max(3_600_000).optional(),
    }),
  ),
  envelope(
    'schedule.result',
    z.strictObject({
      schedule: scheduleRecordSchema.nullable(),
      occurrences: z.array(scheduleOccurrenceRecordSchema).max(512),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
  envelope(
    'bridge.binding.upsert',
    z.strictObject({
      bindingId: z.string().regex(ID_RE),
      platform: bridgePlatformSchema,
      externalUserId: safeStr(128),
      channelId: safeStr(128),
      principalId: z.string().regex(ID_RE),
      projectId: z.string().regex(ID_RE),
      allowedCommands: z.array(safeStr(128)).max(32),
      verified: z.boolean(),
      active: z.boolean(),
    }),
  ),
  envelope(
    'bridge.command.dispatch',
    z.strictObject({
      eventId: z.string().regex(ID_RE),
      bindingId: z.string().regex(ID_RE),
      command: safeStr(128),
      rawPayloadText: safeStr(1024),
    }),
  ),
  envelope(
    'bridge.result',
    z.strictObject({
      binding: bridgeBindingRecordSchema.nullable(),
      event: bridgeEventRecordSchema.nullable(),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
]);

export type M9Message = z.infer<typeof m9MessageSchema>;

export const M9_MESSAGE_TYPES: readonly M9Message['type'][] = [
  'automation.list',
  'automation.list.result',
  'paired.client.pair',
  'paired.client.revoke',
  'paired.client.result',
  'paired.client.command',
  'paired.client.command.result',
  'remote.worker.lease.create',
  'remote.worker.reconcile',
  'remote.worker.result',
  'workflow.upsert',
  'workflow.run.start',
  'workflow.result',
  'schedule.upsert',
  'schedule.evaluate',
  'schedule.result',
  'bridge.binding.upsert',
  'bridge.command.dispatch',
  'bridge.result',
];
