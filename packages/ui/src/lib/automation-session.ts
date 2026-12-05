import type {
  BridgeBindingRecord,
  BridgeEventRecord,
  PairedClientRecord,
  RemoteWorkerLeaseRecord,
  ScheduleOccurrenceRecord,
  ScheduleRecord,
  WorkflowRecord,
  WorkflowRunRecord,
} from '@usagii/shared';
import { type Accessor, createSignal } from 'solid-js';
import type { AutomationSessionIpc, PayloadOf } from './engine-ipc';

export interface AutomationSession {
  readonly busy: Accessor<boolean>;
  readonly errorCode: Accessor<string | null>;
  readonly pairedClients: Accessor<readonly PairedClientRecord[]>;
  readonly workerLeases: Accessor<readonly RemoteWorkerLeaseRecord[]>;
  readonly workflows: Accessor<readonly WorkflowRecord[]>;
  readonly workflowRuns: Accessor<readonly WorkflowRunRecord[]>;
  readonly schedules: Accessor<readonly ScheduleRecord[]>;
  readonly occurrences: Accessor<readonly ScheduleOccurrenceRecord[]>;
  readonly bridgeBindings: Accessor<readonly BridgeBindingRecord[]>;
  readonly bridgeEvents: Accessor<readonly BridgeEventRecord[]>;
  load(): Promise<void>;
  pairClient(input: PayloadOf<'paired.client.pair'>): Promise<void>;
  revokeClient(clientId: string): Promise<void>;
  sendPairedCommand(input: PayloadOf<'paired.client.command'>): Promise<void>;
  createWorkerLease(input: PayloadOf<'remote.worker.lease.create'>): Promise<void>;
  reconcileWorkerLease(input: PayloadOf<'remote.worker.reconcile'>): Promise<void>;
  upsertWorkflow(input: PayloadOf<'workflow.upsert'>): Promise<void>;
  startWorkflowRun(input: PayloadOf<'workflow.run.start'>): Promise<void>;
  upsertSchedule(input: PayloadOf<'schedule.upsert'>): Promise<void>;
  evaluateSchedules(input: PayloadOf<'schedule.evaluate'>): Promise<void>;
  upsertBridgeBinding(input: PayloadOf<'bridge.binding.upsert'>): Promise<void>;
  dispatchBridgeCommand(input: PayloadOf<'bridge.command.dispatch'>): Promise<void>;
  dispose(): void;
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) return raw;
  }
  return 'worker_failed';
}

/** Reactive SolidJS store for M9 paired clients, remote workers, workflows, schedules & bot bridges. */
export function createAutomationSession(ipc: AutomationSessionIpc): AutomationSession {
  const [busy, setBusy] = createSignal(false);
  const [errorCode, setErrorCode] = createSignal<string | null>(null);
  const [pairedClients, setPairedClients] = createSignal<readonly PairedClientRecord[]>([]);
  const [workerLeases, setWorkerLeases] = createSignal<readonly RemoteWorkerLeaseRecord[]>([]);
  const [workflows, setWorkflows] = createSignal<readonly WorkflowRecord[]>([]);
  const [workflowRuns, setWorkflowRuns] = createSignal<readonly WorkflowRunRecord[]>([]);
  const [schedules, setSchedules] = createSignal<readonly ScheduleRecord[]>([]);
  const [occurrences, setOccurrences] = createSignal<readonly ScheduleOccurrenceRecord[]>([]);
  const [bridgeBindings, setBridgeBindings] = createSignal<readonly BridgeBindingRecord[]>([]);
  const [bridgeEvents, setBridgeEvents] = createSignal<readonly BridgeEventRecord[]>([]);
  let disposed = false;

  async function runOp(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorCode(null);
    try {
      await fn();
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  return {
    busy,
    errorCode,
    pairedClients,
    workerLeases,
    workflows,
    workflowRuns,
    schedules,
    occurrences,
    bridgeBindings,
    bridgeEvents,
    load() {
      return runOp(async () => {
        const res = await ipc.listAutomation();
        if (disposed) return;
        setPairedClients(res.pairedClients);
        setWorkerLeases(res.workerLeases);
        setWorkflows(res.workflows);
        setWorkflowRuns(res.workflowRuns);
        setSchedules(res.schedules);
        setOccurrences(res.occurrences);
        setBridgeBindings(res.bridgeBindings);
        setBridgeEvents(res.bridgeEvents);
      });
    },
    pairClient(input) {
      return runOp(async () => {
        const res = await ipc.pairClient(input);
        if (disposed) return;
        if (res.client) {
          const client = res.client;
          setPairedClients((prev) => [
            client,
            ...prev.filter((c) => c.clientId !== client.clientId),
          ]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    revokeClient(clientId) {
      return runOp(async () => {
        const res = await ipc.revokeClient(clientId);
        if (disposed) return;
        if (res.client) {
          const client = res.client;
          setPairedClients((prev) => [
            client,
            ...prev.filter((c) => c.clientId !== client.clientId),
          ]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    sendPairedCommand(input) {
      return runOp(async () => {
        const res = await ipc.sendPairedCommand(input);
        if (!disposed && !res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    createWorkerLease(input) {
      return runOp(async () => {
        const res = await ipc.createWorkerLease(input);
        if (disposed) return;
        if (res.lease) {
          const lease = res.lease;
          setWorkerLeases((prev) => [lease, ...prev.filter((l) => l.leaseId !== lease.leaseId)]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    reconcileWorkerLease(input) {
      return runOp(async () => {
        const res = await ipc.reconcileWorkerLease(input);
        if (disposed) return;
        if (res.lease) {
          const lease = res.lease;
          setWorkerLeases((prev) => [lease, ...prev.filter((l) => l.leaseId !== lease.leaseId)]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    upsertWorkflow(input) {
      return runOp(async () => {
        const res = await ipc.upsertWorkflow(input);
        if (disposed) return;
        if (res.workflow) {
          const wf = res.workflow;
          setWorkflows((prev) => [wf, ...prev.filter((w) => w.workflowId !== wf.workflowId)]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    startWorkflowRun(input) {
      return runOp(async () => {
        const res = await ipc.startWorkflowRun(input);
        if (disposed) return;
        if (res.run) {
          const run = res.run;
          setWorkflowRuns((prev) => [run, ...prev.filter((r) => r.runId !== run.runId)]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    upsertSchedule(input) {
      return runOp(async () => {
        const res = await ipc.upsertSchedule(input);
        if (disposed) return;
        if (res.schedule) {
          const sched = res.schedule;
          setSchedules((prev) => [sched, ...prev.filter((s) => s.scheduleId !== sched.scheduleId)]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    evaluateSchedules(input) {
      return runOp(async () => {
        const res = await ipc.evaluateSchedules(input);
        if (disposed) return;
        if (res.schedule) {
          const sched = res.schedule;
          setSchedules((prev) => [sched, ...prev.filter((s) => s.scheduleId !== sched.scheduleId)]);
        }
        if (res.occurrences.length > 0) {
          setOccurrences((prev) => [...res.occurrences, ...prev]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    upsertBridgeBinding(input) {
      return runOp(async () => {
        const res = await ipc.upsertBridgeBinding(input);
        if (disposed) return;
        if (res.binding) {
          const binding = res.binding;
          setBridgeBindings((prev) => [
            binding,
            ...prev.filter((b) => b.bindingId !== binding.bindingId),
          ]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    dispatchBridgeCommand(input) {
      return runOp(async () => {
        const res = await ipc.dispatchBridgeCommand(input);
        if (disposed) return;
        if (res.event) {
          const ev = res.event;
          setBridgeEvents((prev) => [ev, ...prev]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    dispose() {
      disposed = true;
    },
  };
}
