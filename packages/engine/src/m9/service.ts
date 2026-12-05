import {
  type M9Message,
  type Message,
  PROTOCOL_VERSION,
  type ScheduleOccurrenceRecord,
  type ScheduleRecord,
  type WorkflowRecord,
  type WorkflowRunRecord,
} from '@usagii/shared';
import type { AutomationListSnapshot } from '../db/automation-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import { redactBridgeSummary } from './bridges';
import { PairingCoordinator } from './pairing';
import { isValidIanaTimezone, parseScheduleIntervalMs } from './scheduler';
import { evaluateLeaseReconcile } from './worker-lease';
import { missingWorkflowGrant, validateWorkflowDag } from './workflows';

export type AutomationInboundMessage = Extract<
  M9Message,
  {
    type:
      | 'automation.list'
      | 'paired.client.pair'
      | 'paired.client.revoke'
      | 'paired.client.command'
      | 'remote.worker.lease.create'
      | 'remote.worker.reconcile'
      | 'workflow.upsert'
      | 'workflow.run.start'
      | 'schedule.upsert'
      | 'schedule.evaluate'
      | 'bridge.binding.upsert'
      | 'bridge.command.dispatch';
  }
>;

export const AUTOMATION_INBOUND_TYPES: ReadonlySet<string> = new Set([
  'automation.list',
  'paired.client.pair',
  'paired.client.revoke',
  'paired.client.command',
  'remote.worker.lease.create',
  'remote.worker.reconcile',
  'workflow.upsert',
  'workflow.run.start',
  'schedule.upsert',
  'schedule.evaluate',
  'bridge.binding.upsert',
  'bridge.command.dispatch',
]);

export interface AutomationServiceOptions {
  readonly worker: SqliteWorkerClient;
  readonly now?: () => number;
}

/** Coordinates M9 paired clients, remote worker leases, DAG workflows, schedules, and bot bridges. */
export class AutomationService {
  private readonly worker: SqliteWorkerClient;
  private readonly now: () => number;
  private readonly pairing = new PairingCoordinator();

  constructor(options: AutomationServiceOptions) {
    this.worker = options.worker;
    this.now = options.now ?? Date.now;
  }

  async handleCommand(msg: AutomationInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'automation.list': {
        const snap = await this.worker.automationOp<AutomationListSnapshot>('listAll');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'automation.list.result',
          payload: snap,
        };
      }

      case 'paired.client.pair': {
        const verdict = this.pairing.validatePair(msg.payload);
        if (!verdict.ok) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'paired.client.result',
            payload: { client: null, allowed: false, blocker: verdict.blocker },
          };
        }
        const client = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['upsertPairedClient']>
        >('upsertPairedClient', {
          clientId: msg.payload.clientId,
          deviceName: msg.payload.deviceName,
          platform: msg.payload.platform,
          mode: msg.payload.mode,
          relayKeyFingerprint: msg.payload.relayKeyFingerprint,
          allowedScopes: [...msg.payload.allowedScopes],
          lastCursor: '0',
          active: true,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'paired.client.result',
          payload: { client, allowed: true, blocker: null },
        };
      }

      case 'paired.client.revoke': {
        const client = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['revokePairedClient']>
        >('revokePairedClient', msg.payload.clientId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'paired.client.result',
          payload: {
            client,
            allowed: client !== null,
            blocker: client ? null : 'client_not_found',
          },
        };
      }

      case 'paired.client.command': {
        const existing = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['getPairedClient']>
        >('getPairedClient', msg.payload.clientId);
        const auth = this.pairing.authorizeCommand(existing, msg.payload.scope);
        if (!auth.allowed || !existing) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'paired.client.command.result',
            payload: {
              clientId: msg.payload.clientId,
              allowed: false,
              cursor: existing?.lastCursor ?? msg.payload.cursor,
              blocker: auth.allowed ? 'client_not_found' : auth.blocker,
            },
          };
        }
        const updated = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['upsertPairedClient']>
        >('upsertPairedClient', {
          ...existing,
          lastCursor: msg.payload.cursor,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'paired.client.command.result',
          payload: {
            clientId: updated.clientId,
            allowed: true,
            cursor: updated.lastCursor,
            blocker: null,
          },
        };
      }

      case 'remote.worker.lease.create': {
        const lease = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['upsertWorkerLease']>
        >('upsertWorkerLease', {
          leaseId: msg.payload.leaseId,
          workerId: msg.payload.workerId,
          jobId: msg.payload.jobId,
          epoch: msg.payload.epoch,
          baseOid: msg.payload.baseOid,
          patchDigest: msg.payload.patchDigest,
          artifactManifestDigest: msg.payload.artifactManifestDigest,
          localAuthForwarded: false,
          status: 'leased',
          diffPreview: null,
          blocker: null,
          expiresAt: this.now() + msg.payload.ttlMs,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'remote.worker.result',
          payload: { lease, allowed: true, blocker: null },
        };
      }

      case 'remote.worker.reconcile': {
        const existing = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['getWorkerLease']>
        >('getWorkerLease', msg.payload.leaseId);
        const verdict = evaluateLeaseReconcile(existing, msg.payload, this.now());
        if (!verdict.allowed && !verdict.next) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'remote.worker.result',
            payload: { lease: null, allowed: false, blocker: verdict.blocker },
          };
        }
        if (!verdict.next) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'remote.worker.result',
            payload: { lease: null, allowed: false, blocker: 'missing_next_lease' },
          };
        }
        const lease = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['upsertWorkerLease']>
        >('upsertWorkerLease', verdict.next);
        if (verdict.allowed) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'remote.worker.result',
            payload: { lease, allowed: true, blocker: null },
          };
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'remote.worker.result',
          payload: { lease, allowed: false, blocker: verdict.blocker },
        };
      }

      case 'workflow.upsert': {
        const dag = validateWorkflowDag(msg.payload.steps);
        if (!dag.ok) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'workflow.result',
            payload: { workflow: null, run: null, allowed: false, blocker: dag.blocker },
          };
        }
        const workflow = await this.worker.automationOp<WorkflowRecord>('upsertWorkflow', {
          workflowId: msg.payload.workflowId,
          version: msg.payload.version,
          displayName: msg.payload.displayName,
          concurrencyLimit: msg.payload.concurrencyLimit,
          steps: [...msg.payload.steps],
          active: msg.payload.active,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'workflow.result',
          payload: { workflow, run: null, allowed: true, blocker: null },
        };
      }

      case 'workflow.run.start': {
        const workflow = await this.worker.automationOp<WorkflowRecord | null>(
          'getWorkflow',
          msg.payload.workflowId,
        );
        if (!workflow?.active) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'workflow.result',
            payload: {
              workflow,
              run: null,
              allowed: false,
              blocker: 'workflow_not_found_or_inactive',
            },
          };
        }
        const existingRun = await this.worker.automationOp<WorkflowRunRecord | null>(
          'findWorkflowRunByIdempotency',
          msg.payload.workflowId,
        );
        // Query tuple passed via wrapper helper below if needed; check snapshot fallback if worker only accepts 1 arg.
        void existingRun;
        const snap = await this.worker.automationOp<AutomationListSnapshot>('listAll');
        const deduped = snap.workflowRuns.find(
          (r) =>
            r.workflowId === msg.payload.workflowId &&
            r.idempotencyKey === msg.payload.idempotencyKey,
        );
        if (deduped) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'workflow.result',
            payload: {
              workflow,
              run: { ...deduped, status: 'deduped' },
              allowed: true,
              blocker: null,
            },
          };
        }
        const missing = missingWorkflowGrant(workflow, msg.payload.grantedScopes);
        if (missing) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'workflow.result',
            payload: { workflow, run: null, allowed: false, blocker: `missing_grant:${missing}` },
          };
        }
        const runningCount = snap.workflowRuns.filter(
          (r) => r.workflowId === workflow.workflowId && r.status === 'running',
        ).length;
        if (runningCount >= workflow.concurrencyLimit) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'workflow.result',
            payload: { workflow, run: null, allowed: false, blocker: 'concurrency_limit_reached' },
          };
        }
        const dag = validateWorkflowDag(workflow.steps);
        const run = await this.worker.automationOp<WorkflowRunRecord>('upsertWorkflowRun', {
          runId: msg.payload.runId,
          workflowId: workflow.workflowId,
          workflowVersion: workflow.version,
          idempotencyKey: msg.payload.idempotencyKey,
          status: dag.ok ? 'completed' : 'failed',
          completedStepIds: dag.order,
          blocker: dag.blocker,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'workflow.result',
          payload: { workflow, run, allowed: dag.ok, blocker: dag.blocker },
        };
      }

      case 'schedule.upsert': {
        if (!isValidIanaTimezone(msg.payload.timezone)) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'schedule.result',
            payload: {
              schedule: null,
              occurrences: [],
              allowed: false,
              blocker: 'invalid_iana_timezone',
            },
          };
        }
        if (parseScheduleIntervalMs(msg.payload.kind, msg.payload.expression) === null) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'schedule.result',
            payload: {
              schedule: null,
              occurrences: [],
              allowed: false,
              blocker: 'invalid_schedule_expression',
            },
          };
        }
        const schedule = await this.worker.automationOp<ScheduleRecord>('upsertSchedule', {
          scheduleId: msg.payload.scheduleId,
          workflowId: msg.payload.workflowId,
          kind: msg.payload.kind,
          expression: msg.payload.expression,
          timezone: msg.payload.timezone,
          dstPolicy: msg.payload.dstPolicy,
          nextDueAt: msg.payload.nextDueAt,
          lastEvaluatedAt: null,
          active: msg.payload.active,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'schedule.result',
          payload: { schedule, occurrences: [], allowed: true, blocker: null },
        };
      }

      case 'schedule.evaluate': {
        const activeSchedules =
          await this.worker.automationOp<ScheduleRecord[]>('listActiveSchedules');
        const recorded: ScheduleOccurrenceRecord[] = [];
        let lastSchedule: ScheduleRecord | null = null;
        for (const sched of activeSchedules) {
          lastSchedule = sched;
          const intervalMs = parseScheduleIntervalMs(sched.kind, sched.expression) ?? 60_000;
          const graceMs = msg.payload.graceWindowMs ?? intervalMs;
          if (msg.payload.nowMs < sched.nextDueAt) {
            await this.worker.automationOp<ScheduleRecord>('upsertSchedule', {
              ...sched,
              lastEvaluatedAt: msg.payload.nowMs,
            });
            continue;
          }
          const dueAt = sched.nextDueAt;
          const isMissed = msg.payload.nowMs - dueAt > graceMs;
          const occKey = `occ-${dueAt}`;
          const res = await this.worker.automationOp<{
            inserted: boolean;
            record: ScheduleOccurrenceRecord;
          }>('recordScheduleOccurrence', {
            scheduleId: sched.scheduleId,
            occurrenceKey: occKey,
            scheduledFor: dueAt,
            status: isMissed ? 'missed' : 'triggered',
            runId: isMissed ? null : `run-${sched.scheduleId}-${dueAt}`,
          });
          recorded.push(res.inserted ? res.record : { ...res.record, status: 'deduped' });
          const stepsAhead = Math.floor((msg.payload.nowMs - dueAt) / intervalMs) + 1;
          lastSchedule = await this.worker.automationOp<ScheduleRecord>('upsertSchedule', {
            ...sched,
            nextDueAt: dueAt + stepsAhead * intervalMs,
            lastEvaluatedAt: msg.payload.nowMs,
          });
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'schedule.result',
          payload: { schedule: lastSchedule, occurrences: recorded, allowed: true, blocker: null },
        };
      }

      case 'bridge.binding.upsert': {
        const binding = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['upsertBridgeBinding']>
        >('upsertBridgeBinding', {
          bindingId: msg.payload.bindingId,
          platform: msg.payload.platform,
          externalUserId: msg.payload.externalUserId,
          channelId: msg.payload.channelId,
          principalId: msg.payload.principalId,
          projectId: msg.payload.projectId,
          allowedCommands: [...msg.payload.allowedCommands],
          verified: msg.payload.verified,
          active: msg.payload.active,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'bridge.result',
          payload: { binding, event: null, allowed: true, blocker: null },
        };
      }

      case 'bridge.command.dispatch': {
        const binding = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['getBridgeBinding']>
        >('getBridgeBinding', msg.payload.bindingId);
        if (!binding?.active || !binding.verified) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'bridge.result',
            payload: {
              binding,
              event: null,
              allowed: false,
              blocker: 'unverified_or_inactive_binding',
            },
          };
        }
        const commandAllowed =
          binding.allowedCommands.includes(msg.payload.command) ||
          binding.allowedCommands.includes('*');
        const normalizedJobId = commandAllowed ? `job-${msg.payload.eventId}` : null;
        const summary = redactBridgeSummary(
          `[${binding.platform}] ${msg.payload.command}: ${msg.payload.rawPayloadText} -> ${normalizedJobId ?? 'denied'}`,
        );
        const event = await this.worker.automationOp<
          ReturnType<import('../db/automation-store').AutomationStore['recordBridgeEvent']>
        >('recordBridgeEvent', {
          eventId: msg.payload.eventId,
          bindingId: binding.bindingId,
          platform: binding.platform,
          command: msg.payload.command,
          normalizedJobId,
          notificationSummary: summary,
          redacted: true,
          allowed: commandAllowed,
          blocker: commandAllowed ? null : 'command_not_allowed',
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'bridge.result',
          payload: {
            binding,
            event,
            allowed: commandAllowed,
            blocker: commandAllowed ? null : 'command_not_allowed',
          },
        };
      }
    }
  }
}
