import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type BridgeBindingRecord,
  type BridgeEventRecord,
  encodeMessage,
  type PairedClientRecord,
  PROTOCOL_VERSION,
  type RemoteWorkerLeaseRecord,
  type ScheduleOccurrenceRecord,
  type ScheduleRecord,
  type WorkflowRecord,
  type WorkflowRunRecord,
} from '@usagii/shared';
import { createNoopAutomationIpc } from '../src/AppShell';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createAutomationSession } from '../src/lib/automation-session';
import { type AutomationSessionIpc, createEngineIpc } from '../src/lib/engine-ipc';
import { AutomationPanel } from '../src/pages/AutomationPanel';

afterEach(() => {
  cleanup();
});

function createFakeAutomationIpc(): AutomationSessionIpc {
  const pairedClients: PairedClientRecord[] = [];
  const workerLeases: RemoteWorkerLeaseRecord[] = [];
  const workflows: WorkflowRecord[] = [];
  const workflowRuns: WorkflowRunRecord[] = [];
  const schedules: ScheduleRecord[] = [];
  const occurrences: ScheduleOccurrenceRecord[] = [];
  const bridgeBindings: BridgeBindingRecord[] = [];
  const bridgeEvents: BridgeEventRecord[] = [];

  return {
    async listAutomation() {
      return {
        pairedClients: [...pairedClients],
        workerLeases: [...workerLeases],
        workflows: [...workflows],
        workflowRuns: [...workflowRuns],
        schedules: [...schedules],
        occurrences: [...occurrences],
        bridgeBindings: [...bridgeBindings],
        bridgeEvents: [...bridgeEvents],
      };
    },
    async pairClient(input) {
      const client: PairedClientRecord = {
        clientId: input.clientId,
        deviceName: input.deviceName,
        platform: input.platform,
        mode: input.mode,
        relayKeyFingerprint: input.relayKeyFingerprint,
        allowedScopes: [...input.allowedScopes],
        lastCursor: '0',
        active: true,
        pairedAt: 100,
        updatedAt: 100,
      };
      pairedClients.unshift(client);
      return { client, allowed: true, blocker: null };
    },
    async revokeClient(clientId) {
      const existing = pairedClients.find((c) => c.clientId === clientId);
      if (!existing) return { client: null, allowed: false, blocker: 'client_not_found' };
      const revoked = { ...existing, active: false, updatedAt: 200 };
      return { client: revoked, allowed: true, blocker: null };
    },
    async sendPairedCommand(input) {
      return { clientId: input.clientId, allowed: true, cursor: input.cursor, blocker: null };
    },
    async createWorkerLease(input) {
      const lease: RemoteWorkerLeaseRecord = {
        leaseId: input.leaseId,
        workerId: input.workerId,
        jobId: input.jobId,
        epoch: input.epoch,
        baseOid: input.baseOid,
        patchDigest: input.patchDigest,
        artifactManifestDigest: input.artifactManifestDigest,
        localAuthForwarded: false,
        status: 'leased',
        diffPreview: null,
        blocker: null,
        expiresAt: input.ttlMs,
        updatedAt: 100,
      };
      workerLeases.unshift(lease);
      return { lease, allowed: true, blocker: null };
    },
    async reconcileWorkerLease(input) {
      const lease: RemoteWorkerLeaseRecord = {
        leaseId: input.leaseId,
        workerId: 'worker-cloud-eu',
        jobId: 'job-audit-42',
        epoch: input.epoch,
        baseOid: '0123456789abcdef',
        patchDigest: input.patchDigest,
        artifactManifestDigest: input.artifactManifestDigest,
        localAuthForwarded: false,
        status: 'reconciled',
        diffPreview: input.diffPreview,
        blocker: null,
        expiresAt: 300_000,
        updatedAt: 200,
      };
      return { lease, allowed: true, blocker: null };
    },
    async upsertWorkflow(input) {
      const workflow: WorkflowRecord = { ...input, steps: [...input.steps], updatedAt: 100 };
      workflows.unshift(workflow);
      return { workflow, run: null, allowed: true, blocker: null };
    },
    async startWorkflowRun(input) {
      const run: WorkflowRunRecord = {
        runId: input.runId,
        workflowId: input.workflowId,
        workflowVersion: 1,
        idempotencyKey: input.idempotencyKey,
        status: 'completed',
        completedStepIds: ['lint', 'test'],
        blocker: null,
        createdAt: 100,
        updatedAt: 100,
      };
      workflowRuns.unshift(run);
      return { workflow: workflows[0] ?? null, run, allowed: true, blocker: null };
    },
    async upsertSchedule(input) {
      const schedule: ScheduleRecord = { ...input, lastEvaluatedAt: null, updatedAt: 100 };
      schedules.unshift(schedule);
      return { schedule, occurrences: [], allowed: true, blocker: null };
    },
    async evaluateSchedules() {
      const occ: ScheduleOccurrenceRecord = {
        scheduleId: 'sched-nightly-audit',
        occurrenceKey: 'occ-1000',
        scheduledFor: 1000,
        status: 'missed',
        runId: null,
        recordedAt: 3_600_000,
      };
      occurrences.unshift(occ);
      return { schedule: schedules[0] ?? null, occurrences: [occ], allowed: true, blocker: null };
    },
    async upsertBridgeBinding(input) {
      const binding: BridgeBindingRecord = {
        ...input,
        allowedCommands: [...input.allowedCommands],
        updatedAt: 100,
      };
      bridgeBindings.unshift(binding);
      return { binding, event: null, allowed: true, blocker: null };
    },
    async dispatchBridgeCommand(input) {
      const event: BridgeEventRecord = {
        eventId: input.eventId,
        bindingId: input.bindingId,
        platform: 'slack',
        command: input.command,
        normalizedJobId: 'job-ev-1',
        notificationSummary: '[slack] run:audit -> job-ev-1',
        redacted: true,
        allowed: true,
        blocker: null,
        createdAt: 100,
      };
      bridgeEvents.unshift(event);
      return { binding: bridgeBindings[0] ?? null, event, allowed: true, blocker: null };
    },
  };
}

describe('M9 AutomationPanel UI, engine IPC & noop fallbacks', () => {
  test('drives paired device, remote worker lease/reconcile, workflow/schedule, and redacted bridge actions', async () => {
    const ipc = createFakeAutomationIpc();
    const session = createAutomationSession(ipc);
    await session.load();
    const i18n = createI18n('en');

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <AutomationPanel session={session} locale="en" />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'Pair device' }));
    await waitFor(() => expect(view.getByText(/Pixel 9 Pro/)).toBeTruthy());
    fireEvent.click(view.getByRole('button', { name: 'Revoke client' }));
    await waitFor(() => expect(view.getByText(/Revoked/)).toBeTruthy());

    fireEvent.click(view.getByRole('button', { name: 'Issue bounded lease' }));
    await waitFor(() => expect(view.getByText(/worker-cloud-eu · leased/)).toBeTruthy());
    fireEvent.click(view.getByRole('button', { name: 'Reconcile manifest' }));
    await waitFor(() => expect(view.getByText(/worker-cloud-eu · reconciled/)).toBeTruthy());

    fireEvent.click(view.getByRole('button', { name: 'Register workflow' }));
    fireEvent.click(view.getByRole('button', { name: 'Start run' }));
    fireEvent.click(view.getByRole('button', { name: 'Save schedule' }));
    fireEvent.click(view.getByRole('button', { name: 'Evaluate wake/due' }));
    await waitFor(() =>
      expect(view.getByText(/sched-nightly-audit · occ-1000 · missed/)).toBeTruthy(),
    );

    fireEvent.click(view.getByRole('button', { name: 'Save binding' }));
    fireEvent.click(view.getByRole('button', { name: 'Dispatch command' }));
    await waitFor(() => expect(view.getByText(/\[slack\] run:audit -> job-ev-1/)).toBeTruthy());

    await session.sendPairedCommand({
      clientId: 'client-pixel-9',
      scope: 'workflow.run',
      cursor: '2',
      commandSummary: 'ping',
    });
    session.dispose();
  });

  test('exercises createEngineIpc M9 wire methods and createNoopAutomationIpc defaults', async () => {
    const noop = createNoopAutomationIpc();
    expect((await noop.listAutomation()).pairedClients).toEqual([]);
    expect(
      (
        await noop.pairClient({
          clientId: 'c1',
          deviceName: 'Phone',
          platform: 'mobile',
          mode: 'read_only_mirror',
          pairingCode: 'PAIR-1',
          confirmLocal: false,
          relayKeyFingerprint: 'a'.repeat(64),
          allowedScopes: [],
        })
      ).allowed,
    ).toBe(false);
    expect((await noop.revokeClient('c1')).allowed).toBe(false);
    expect(
      (
        await noop.sendPairedCommand({
          clientId: 'c1',
          scope: 'thread.read',
          cursor: '1',
          commandSummary: 'hi',
        })
      ).allowed,
    ).toBe(false);
    expect(
      (
        await noop.createWorkerLease({
          leaseId: 'l1',
          workerId: 'w1',
          jobId: 'j1',
          epoch: 1,
          baseOid: '0123456',
          patchDigest: 'b'.repeat(64),
          artifactManifestDigest: 'c'.repeat(64),
          localAuthForwarded: false,
          ttlMs: 10_000,
        })
      ).allowed,
    ).toBe(true);
    expect(
      (
        await noop.reconcileWorkerLease({
          leaseId: 'l1',
          epoch: 1,
          patchDigest: 'b'.repeat(64),
          artifactManifestDigest: 'c'.repeat(64),
          diffPreview: 'diff',
        })
      ).allowed,
    ).toBe(false);
    expect(
      (
        await noop.upsertWorkflow({
          workflowId: 'wf1',
          version: 1,
          displayName: 'WF',
          concurrencyLimit: 1,
          steps: [
            { stepId: 's1', dependsOn: [], action: 'run', requiredGrant: null, retryBudget: 0 },
          ],
          active: true,
        })
      ).allowed,
    ).toBe(true);
    expect(
      (
        await noop.startWorkflowRun({
          runId: 'r1',
          workflowId: 'wf1',
          idempotencyKey: 'k1',
          grantedScopes: [],
        })
      ).allowed,
    ).toBe(false);
    expect(
      (
        await noop.upsertSchedule({
          scheduleId: 's1',
          workflowId: 'wf1',
          kind: 'interval',
          expression: 'every 5m',
          timezone: 'UTC',
          dstPolicy: 'skip',
          nextDueAt: 1000,
          active: true,
        })
      ).allowed,
    ).toBe(true);
    expect((await noop.evaluateSchedules({ nowMs: 2000 })).allowed).toBe(true);
    expect(
      (
        await noop.upsertBridgeBinding({
          bindingId: 'b1',
          platform: 'discord',
          externalUserId: 'u1',
          channelId: 'ch1',
          principalId: 'p1',
          projectId: 'proj1',
          allowedCommands: ['run'],
          verified: true,
          active: true,
        })
      ).allowed,
    ).toBe(true);
    expect(
      (
        await noop.dispatchBridgeCommand({
          eventId: 'e1',
          bindingId: 'b1',
          command: 'run',
          rawPayloadText: 'go',
        })
      ).allowed,
    ).toBe(false);

    const engineIpc = createEngineIpc(async (_cmd, args) => {
      const frame = JSON.parse(String(args?.rawJson));
      const reply = (type: string, payload: unknown) =>
        encodeMessage({ v: PROTOCOL_VERSION, id: frame.id, type, payload } as never);
      switch (frame.type) {
        case 'automation.list':
          return reply('automation.list.result', await noop.listAutomation());
        case 'paired.client.pair':
        case 'paired.client.revoke':
          return reply('paired.client.result', { client: null, allowed: false, blocker: 'denied' });
        case 'paired.client.command':
          return reply('paired.client.command.result', {
            clientId: 'c1',
            allowed: false,
            cursor: '0',
            blocker: 'denied',
          });
        case 'remote.worker.lease.create':
        case 'remote.worker.reconcile':
          return reply('remote.worker.result', { lease: null, allowed: false, blocker: 'denied' });
        case 'workflow.upsert':
        case 'workflow.run.start':
          return reply('workflow.result', {
            workflow: null,
            run: null,
            allowed: false,
            blocker: 'denied',
          });
        case 'schedule.upsert':
        case 'schedule.evaluate':
          return reply('schedule.result', {
            schedule: null,
            occurrences: [],
            allowed: false,
            blocker: 'denied',
          });
        case 'bridge.binding.upsert':
        case 'bridge.command.dispatch':
          return reply('bridge.result', {
            binding: null,
            event: null,
            allowed: false,
            blocker: 'denied',
          });
        default:
          throw new Error(`unexpected ${frame.type}`);
      }
    });

    expect((await engineIpc.listAutomation()).workflows).toEqual([]);
    expect((await engineIpc.revokeClient('c1')).allowed).toBe(false);
    expect((await engineIpc.evaluateSchedules({ nowMs: 1 })).allowed).toBe(false);
  });
});
