import type { Database } from 'bun:sqlite';
import type {
  BridgeBindingRecord,
  BridgeEventRecord,
  DstPolicy,
  PairedClientMode,
  PairedClientPlatform,
  PairedClientRecord,
  RemoteWorkerLeaseRecord,
  RemoteWorkerLeaseStatus,
  ScheduleKind,
  ScheduleOccurrenceRecord,
  ScheduleOccurrenceStatus,
  ScheduleRecord,
  WorkflowRecord,
  WorkflowRunRecord,
  WorkflowRunStatus,
  WorkflowStepSpec,
} from '@usagii/shared';

export interface AutomationListSnapshot {
  readonly pairedClients: PairedClientRecord[];
  readonly workerLeases: RemoteWorkerLeaseRecord[];
  readonly workflows: WorkflowRecord[];
  readonly workflowRuns: WorkflowRunRecord[];
  readonly schedules: ScheduleRecord[];
  readonly occurrences: ScheduleOccurrenceRecord[];
  readonly bridgeBindings: BridgeBindingRecord[];
  readonly bridgeEvents: BridgeEventRecord[];
}

export interface AutomationStore {
  listAll(): AutomationListSnapshot;
  upsertPairedClient(
    input: Omit<PairedClientRecord, 'pairedAt' | 'updatedAt'> & { pairedAt?: number },
  ): PairedClientRecord;
  getPairedClient(clientId: string): PairedClientRecord | null;
  revokePairedClient(clientId: string): PairedClientRecord | null;
  upsertWorkerLease(input: Omit<RemoteWorkerLeaseRecord, 'updatedAt'>): RemoteWorkerLeaseRecord;
  getWorkerLease(leaseId: string): RemoteWorkerLeaseRecord | null;
  upsertWorkflow(input: Omit<WorkflowRecord, 'updatedAt'>): WorkflowRecord;
  getWorkflow(workflowId: string): WorkflowRecord | null;
  upsertWorkflowRun(input: Omit<WorkflowRunRecord, 'createdAt' | 'updatedAt'>): WorkflowRunRecord;
  findWorkflowRunByIdempotency(
    workflowId: string,
    idempotencyKey: string,
  ): WorkflowRunRecord | null;
  countRunningWorkflowRuns(workflowId: string): number;
  upsertSchedule(input: Omit<ScheduleRecord, 'updatedAt'>): ScheduleRecord;
  listActiveSchedules(): ScheduleRecord[];
  recordScheduleOccurrence(input: Omit<ScheduleOccurrenceRecord, 'recordedAt'>): {
    inserted: boolean;
    record: ScheduleOccurrenceRecord;
  };
  upsertBridgeBinding(input: Omit<BridgeBindingRecord, 'updatedAt'>): BridgeBindingRecord;
  getBridgeBinding(bindingId: string): BridgeBindingRecord | null;
  recordBridgeEvent(input: Omit<BridgeEventRecord, 'createdAt'>): BridgeEventRecord;
}

interface PairedClientRow {
  client_id: string;
  device_name: string;
  platform: string;
  mode: string;
  relay_key_fingerprint: string;
  allowed_scopes_json: string;
  last_cursor: string;
  active: number;
  paired_at: number;
  updated_at: number;
}

interface WorkerLeaseRow {
  lease_id: string;
  worker_id: string;
  job_id: string;
  epoch: number;
  base_oid: string;
  patch_digest: string;
  artifact_manifest_digest: string;
  local_auth_forwarded: number;
  status: string;
  diff_preview: string | null;
  blocker: string | null;
  expires_at: number;
  updated_at: number;
}

interface WorkflowRow {
  workflow_id: string;
  version: number;
  display_name: string;
  concurrency_limit: number;
  steps_json: string;
  active: number;
  updated_at: number;
}

interface WorkflowRunRow {
  run_id: string;
  workflow_id: string;
  workflow_version: number;
  idempotency_key: string;
  status: string;
  completed_steps_json: string;
  blocker: string | null;
  created_at: number;
  updated_at: number;
}

interface ScheduleRow {
  schedule_id: string;
  workflow_id: string;
  kind: string;
  expression: string;
  timezone: string;
  dst_policy: string;
  next_due_at: number;
  last_evaluated_at: number | null;
  active: number;
  updated_at: number;
}

interface OccurrenceRow {
  schedule_id: string;
  occurrence_key: string;
  scheduled_for: number;
  status: string;
  run_id: string | null;
  recorded_at: number;
}

interface BridgeBindingRow {
  binding_id: string;
  platform: string;
  external_user_id: string;
  channel_id: string;
  principal_id: string;
  project_id: string;
  allowed_commands_json: string;
  verified: number;
  active: number;
  updated_at: number;
}

interface BridgeEventRow {
  event_id: string;
  binding_id: string;
  platform: string;
  command: string;
  normalized_job_id: string | null;
  notification_summary: string;
  redacted: number;
  allowed: number;
  blocker: string | null;
  created_at: number;
}

function mapClient(r: PairedClientRow): PairedClientRecord {
  return {
    clientId: r.client_id,
    deviceName: r.device_name,
    platform: r.platform as PairedClientPlatform,
    mode: r.mode as PairedClientMode,
    relayKeyFingerprint: r.relay_key_fingerprint,
    allowedScopes: JSON.parse(r.allowed_scopes_json) as string[],
    lastCursor: r.last_cursor,
    active: r.active === 1,
    pairedAt: r.paired_at,
    updatedAt: r.updated_at,
  };
}

function mapLease(r: WorkerLeaseRow): RemoteWorkerLeaseRecord {
  return {
    leaseId: r.lease_id,
    workerId: r.worker_id,
    jobId: r.job_id,
    epoch: r.epoch,
    baseOid: r.base_oid,
    patchDigest: r.patch_digest,
    artifactManifestDigest: r.artifact_manifest_digest,
    localAuthForwarded: false,
    status: r.status as RemoteWorkerLeaseStatus,
    diffPreview: r.diff_preview,
    blocker: r.blocker,
    expiresAt: r.expires_at,
    updatedAt: r.updated_at,
  };
}

function mapWorkflow(r: WorkflowRow): WorkflowRecord {
  return {
    workflowId: r.workflow_id,
    version: r.version,
    displayName: r.display_name,
    concurrencyLimit: r.concurrency_limit,
    steps: JSON.parse(r.steps_json) as WorkflowStepSpec[],
    active: r.active === 1,
    updatedAt: r.updated_at,
  };
}

function mapWorkflowRun(r: WorkflowRunRow): WorkflowRunRecord {
  return {
    runId: r.run_id,
    workflowId: r.workflow_id,
    workflowVersion: r.workflow_version,
    idempotencyKey: r.idempotency_key,
    status: r.status as WorkflowRunStatus,
    completedStepIds: JSON.parse(r.completed_steps_json) as string[],
    blocker: r.blocker,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapSchedule(r: ScheduleRow): ScheduleRecord {
  return {
    scheduleId: r.schedule_id,
    workflowId: r.workflow_id,
    kind: r.kind as ScheduleKind,
    expression: r.expression,
    timezone: r.timezone,
    dstPolicy: r.dst_policy as DstPolicy,
    nextDueAt: r.next_due_at,
    lastEvaluatedAt: r.last_evaluated_at,
    active: r.active === 1,
    updatedAt: r.updated_at,
  };
}

function mapOccurrence(r: OccurrenceRow): ScheduleOccurrenceRecord {
  return {
    scheduleId: r.schedule_id,
    occurrenceKey: r.occurrence_key,
    scheduledFor: r.scheduled_for,
    status: r.status as ScheduleOccurrenceStatus,
    runId: r.run_id,
    recordedAt: r.recorded_at,
  };
}

function mapBinding(r: BridgeBindingRow): BridgeBindingRecord {
  return {
    bindingId: r.binding_id,
    platform: r.platform as BridgeBindingRecord['platform'],
    externalUserId: r.external_user_id,
    channelId: r.channel_id,
    principalId: r.principal_id,
    projectId: r.project_id,
    allowedCommands: JSON.parse(r.allowed_commands_json) as string[],
    verified: r.verified === 1,
    active: r.active === 1,
    updatedAt: r.updated_at,
  };
}

function mapBridgeEvent(r: BridgeEventRow): BridgeEventRecord {
  return {
    eventId: r.event_id,
    bindingId: r.binding_id,
    platform: r.platform as BridgeEventRecord['platform'],
    command: r.command,
    normalizedJobId: r.normalized_job_id,
    notificationSummary: r.notification_summary,
    redacted: true,
    allowed: r.allowed === 1,
    blocker: r.blocker,
    createdAt: r.created_at,
  };
}

export function createAutomationStore(db: Database, now: () => number = Date.now): AutomationStore {
  return {
    listAll() {
      const pairedClients = db
        .query<PairedClientRow, []>('SELECT * FROM paired_client ORDER BY updated_at DESC')
        .all()
        .map(mapClient);
      const workerLeases = db
        .query<WorkerLeaseRow, []>('SELECT * FROM remote_worker_lease ORDER BY updated_at DESC')
        .all()
        .map(mapLease);
      const workflows = db
        .query<WorkflowRow, []>('SELECT * FROM workflow_definition ORDER BY updated_at DESC')
        .all()
        .map(mapWorkflow);
      const workflowRuns = db
        .query<WorkflowRunRow, []>('SELECT * FROM workflow_run ORDER BY updated_at DESC LIMIT 128')
        .all()
        .map(mapWorkflowRun);
      const schedules = db
        .query<ScheduleRow, []>('SELECT * FROM schedule_definition ORDER BY updated_at DESC')
        .all()
        .map(mapSchedule);
      const occurrences = db
        .query<OccurrenceRow, []>(
          'SELECT * FROM schedule_occurrence ORDER BY recorded_at DESC LIMIT 128',
        )
        .all()
        .map(mapOccurrence);
      const bridgeBindings = db
        .query<BridgeBindingRow, []>('SELECT * FROM bridge_binding ORDER BY updated_at DESC')
        .all()
        .map(mapBinding);
      const bridgeEvents = db
        .query<BridgeEventRow, []>('SELECT * FROM bridge_event ORDER BY created_at DESC LIMIT 128')
        .all()
        .map(mapBridgeEvent);

      return {
        pairedClients,
        workerLeases,
        workflows,
        workflowRuns,
        schedules,
        occurrences,
        bridgeBindings,
        bridgeEvents,
      };
    },

    upsertPairedClient(input) {
      const ts = now();
      const pairedAt = input.pairedAt ?? ts;
      db.query(
        `INSERT INTO paired_client (
           client_id, device_name, platform, mode, relay_key_fingerprint,
           allowed_scopes_json, last_cursor, active, paired_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (client_id) DO UPDATE SET
           device_name = excluded.device_name,
           platform = excluded.platform,
           mode = excluded.mode,
           relay_key_fingerprint = excluded.relay_key_fingerprint,
           allowed_scopes_json = excluded.allowed_scopes_json,
           last_cursor = excluded.last_cursor,
           active = excluded.active,
           updated_at = excluded.updated_at`,
      ).run(
        input.clientId,
        input.deviceName,
        input.platform,
        input.mode,
        input.relayKeyFingerprint,
        JSON.stringify(input.allowedScopes),
        input.lastCursor,
        input.active ? 1 : 0,
        pairedAt,
        ts,
      );
      const created = this.getPairedClient(input.clientId);
      if (!created) throw new Error('missing paired_client row');
      return created;
    },

    getPairedClient(clientId) {
      const row = db
        .query<PairedClientRow, [string]>('SELECT * FROM paired_client WHERE client_id = ?')
        .get(clientId);
      return row ? mapClient(row) : null;
    },

    revokePairedClient(clientId) {
      const ts = now();
      db.query('UPDATE paired_client SET active = 0, updated_at = ? WHERE client_id = ?').run(
        ts,
        clientId,
      );
      return this.getPairedClient(clientId);
    },

    upsertWorkerLease(input) {
      const ts = now();
      db.query(
        `INSERT INTO remote_worker_lease (
           lease_id, worker_id, job_id, epoch, base_oid, patch_digest,
           artifact_manifest_digest, local_auth_forwarded, status, diff_preview,
           blocker, expires_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
         ON CONFLICT (lease_id) DO UPDATE SET
           epoch = excluded.epoch,
           patch_digest = excluded.patch_digest,
           artifact_manifest_digest = excluded.artifact_manifest_digest,
           status = excluded.status,
           diff_preview = excluded.diff_preview,
           blocker = excluded.blocker,
           expires_at = excluded.expires_at,
           updated_at = excluded.updated_at`,
      ).run(
        input.leaseId,
        input.workerId,
        input.jobId,
        input.epoch,
        input.baseOid,
        input.patchDigest,
        input.artifactManifestDigest,
        input.status,
        input.diffPreview,
        input.blocker,
        input.expiresAt,
        ts,
      );
      const created = this.getWorkerLease(input.leaseId);
      if (!created) throw new Error('missing remote_worker_lease row');
      return created;
    },

    getWorkerLease(leaseId) {
      const row = db
        .query<WorkerLeaseRow, [string]>('SELECT * FROM remote_worker_lease WHERE lease_id = ?')
        .get(leaseId);
      return row ? mapLease(row) : null;
    },

    upsertWorkflow(input) {
      const ts = now();
      db.query(
        `INSERT INTO workflow_definition (
           workflow_id, version, display_name, concurrency_limit, steps_json, active, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workflow_id) DO UPDATE SET
           version = excluded.version,
           display_name = excluded.display_name,
           concurrency_limit = excluded.concurrency_limit,
           steps_json = excluded.steps_json,
           active = excluded.active,
           updated_at = excluded.updated_at`,
      ).run(
        input.workflowId,
        input.version,
        input.displayName,
        input.concurrencyLimit,
        JSON.stringify(input.steps),
        input.active ? 1 : 0,
        ts,
      );
      const created = this.getWorkflow(input.workflowId);
      if (!created) throw new Error('missing workflow_definition row');
      return created;
    },

    getWorkflow(workflowId) {
      const row = db
        .query<WorkflowRow, [string]>('SELECT * FROM workflow_definition WHERE workflow_id = ?')
        .get(workflowId);
      return row ? mapWorkflow(row) : null;
    },

    upsertWorkflowRun(input) {
      const ts = now();
      db.query(
        `INSERT INTO workflow_run (
           run_id, workflow_id, workflow_version, idempotency_key, status,
           completed_steps_json, blocker, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (run_id) DO UPDATE SET
           status = excluded.status,
           completed_steps_json = excluded.completed_steps_json,
           blocker = excluded.blocker,
           updated_at = excluded.updated_at`,
      ).run(
        input.runId,
        input.workflowId,
        input.workflowVersion,
        input.idempotencyKey,
        input.status,
        JSON.stringify(input.completedStepIds),
        input.blocker,
        ts,
        ts,
      );
      const row = db
        .query<WorkflowRunRow, [string]>('SELECT * FROM workflow_run WHERE run_id = ?')
        .get(input.runId);
      if (!row) throw new Error('missing workflow_run row');
      return mapWorkflowRun(row);
    },

    findWorkflowRunByIdempotency(workflowId, idempotencyKey) {
      const row = db
        .query<WorkflowRunRow, [string, string]>(
          'SELECT * FROM workflow_run WHERE workflow_id = ? AND idempotency_key = ?',
        )
        .get(workflowId, idempotencyKey);
      return row ? mapWorkflowRun(row) : null;
    },

    countRunningWorkflowRuns(workflowId) {
      const row = db
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM workflow_run WHERE workflow_id = ? AND status = 'running'",
        )
        .get(workflowId);
      return row?.cnt ?? 0;
    },

    upsertSchedule(input) {
      const ts = now();
      db.query(
        `INSERT INTO schedule_definition (
           schedule_id, workflow_id, kind, expression, timezone, dst_policy,
           next_due_at, last_evaluated_at, active, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (schedule_id) DO UPDATE SET
           workflow_id = excluded.workflow_id,
           kind = excluded.kind,
           expression = excluded.expression,
           timezone = excluded.timezone,
           dst_policy = excluded.dst_policy,
           next_due_at = excluded.next_due_at,
           last_evaluated_at = excluded.last_evaluated_at,
           active = excluded.active,
           updated_at = excluded.updated_at`,
      ).run(
        input.scheduleId,
        input.workflowId,
        input.kind,
        input.expression,
        input.timezone,
        input.dstPolicy,
        input.nextDueAt,
        input.lastEvaluatedAt,
        input.active ? 1 : 0,
        ts,
      );
      const row = db
        .query<ScheduleRow, [string]>('SELECT * FROM schedule_definition WHERE schedule_id = ?')
        .get(input.scheduleId);
      if (!row) throw new Error('missing schedule_definition row');
      return mapSchedule(row);
    },

    listActiveSchedules() {
      return db
        .query<ScheduleRow, []>('SELECT * FROM schedule_definition WHERE active = 1')
        .all()
        .map(mapSchedule);
    },

    recordScheduleOccurrence(input) {
      const ts = now();
      const existing = db
        .query<OccurrenceRow, [string, string]>(
          'SELECT * FROM schedule_occurrence WHERE schedule_id = ? AND occurrence_key = ?',
        )
        .get(input.scheduleId, input.occurrenceKey);
      if (existing) {
        return { inserted: false, record: mapOccurrence(existing) };
      }
      db.query(
        `INSERT INTO schedule_occurrence (
           schedule_id, occurrence_key, scheduled_for, status, run_id, recorded_at
         ) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        input.scheduleId,
        input.occurrenceKey,
        input.scheduledFor,
        input.status,
        input.runId,
        ts,
      );
      const row = db
        .query<OccurrenceRow, [string, string]>(
          'SELECT * FROM schedule_occurrence WHERE schedule_id = ? AND occurrence_key = ?',
        )
        .get(input.scheduleId, input.occurrenceKey);
      if (!row) throw new Error('missing schedule_occurrence row');
      return { inserted: true, record: mapOccurrence(row) };
    },

    upsertBridgeBinding(input) {
      const ts = now();
      db.query(
        `INSERT INTO bridge_binding (
           binding_id, platform, external_user_id, channel_id, principal_id,
           project_id, allowed_commands_json, verified, active, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (binding_id) DO UPDATE SET
           platform = excluded.platform,
           external_user_id = excluded.external_user_id,
           channel_id = excluded.channel_id,
           principal_id = excluded.principal_id,
           project_id = excluded.project_id,
           allowed_commands_json = excluded.allowed_commands_json,
           verified = excluded.verified,
           active = excluded.active,
           updated_at = excluded.updated_at`,
      ).run(
        input.bindingId,
        input.platform,
        input.externalUserId,
        input.channelId,
        input.principalId,
        input.projectId,
        JSON.stringify(input.allowedCommands),
        input.verified ? 1 : 0,
        input.active ? 1 : 0,
        ts,
      );
      const created = this.getBridgeBinding(input.bindingId);
      if (!created) throw new Error('missing bridge_binding row');
      return created;
    },

    getBridgeBinding(bindingId) {
      const row = db
        .query<BridgeBindingRow, [string]>('SELECT * FROM bridge_binding WHERE binding_id = ?')
        .get(bindingId);
      return row ? mapBinding(row) : null;
    },

    recordBridgeEvent(input) {
      const ts = now();
      db.query(
        `INSERT INTO bridge_event (
           event_id, binding_id, platform, command, normalized_job_id,
           notification_summary, redacted, allowed, blocker, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      ).run(
        input.eventId,
        input.bindingId,
        input.platform,
        input.command,
        input.normalizedJobId,
        input.notificationSummary,
        input.allowed ? 1 : 0,
        input.blocker,
        ts,
      );
      const row = db
        .query<BridgeEventRow, [string]>('SELECT * FROM bridge_event WHERE event_id = ?')
        .get(input.eventId);
      if (!row) throw new Error('missing bridge_event row');
      return mapBridgeEvent(row);
    },
  };
}
