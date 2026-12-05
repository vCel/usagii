import type { BackupRecord, BenchmarkReport, UpdateStageRecord } from '@usagii/shared';
import { type Accessor, createSignal } from 'solid-js';
import type { PayloadOf, QualificationSessionIpc } from './engine-ipc';

export interface QualificationSession {
  readonly busy: Accessor<boolean>;
  readonly errorCode: Accessor<string | null>;
  readonly schemaVersion: Accessor<number>;
  readonly protocolVersion: Accessor<number>;
  readonly backups: Accessor<readonly BackupRecord[]>;
  readonly updateState: Accessor<UpdateStageRecord | null>;
  readonly latestBenchmark: Accessor<BenchmarkReport | null>;
  load(): Promise<void>;
  createBackup(input: PayloadOf<'backup.create'>): Promise<void>;
  restoreBackup(input: PayloadOf<'backup.restore'>): Promise<void>;
  stageUpdate(input: PayloadOf<'update.stage'>): Promise<void>;
  runBenchmark(input: PayloadOf<'benchmark.run'>): Promise<void>;
  dispose(): void;
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) return raw;
  }
  return 'worker_failed';
}

/** Reactive SolidJS store for M10 backups, signed updates, protocol pairing & benchmarks. */
export function createQualificationSession(ipc: QualificationSessionIpc): QualificationSession {
  const [busy, setBusy] = createSignal(false);
  const [errorCode, setErrorCode] = createSignal<string | null>(null);
  const [schemaVersion, setSchemaVersion] = createSignal(11);
  const [protocolVersion, setProtocolVersion] = createSignal(1);
  const [backups, setBackups] = createSignal<readonly BackupRecord[]>([]);
  const [updateState, setUpdateState] = createSignal<UpdateStageRecord | null>(null);
  const [latestBenchmark, setLatestBenchmark] = createSignal<BenchmarkReport | null>(null);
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
    schemaVersion,
    protocolVersion,
    backups,
    updateState,
    latestBenchmark,
    load() {
      return runOp(async () => {
        const res = await ipc.getQualificationStatus();
        if (disposed) return;
        setSchemaVersion(res.schemaVersion);
        setProtocolVersion(res.protocolVersion);
        setBackups(res.backups);
        setUpdateState(res.updateState);
        setLatestBenchmark(res.latestBenchmark);
      });
    },
    createBackup(input) {
      return runOp(async () => {
        const res = await ipc.createBackup(input);
        if (disposed) return;
        if (res.backup) {
          const backup = res.backup;
          setBackups((prev) => [backup, ...prev.filter((b) => b.backupId !== backup.backupId)]);
        }
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    restoreBackup(input) {
      return runOp(async () => {
        const res = await ipc.restoreBackup(input);
        if (!disposed && !res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    stageUpdate(input) {
      return runOp(async () => {
        const res = await ipc.stageUpdate(input);
        if (disposed) return;
        if (res.updateState) setUpdateState(res.updateState);
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    runBenchmark(input) {
      return runOp(async () => {
        const res = await ipc.runBenchmark(input);
        if (disposed) return;
        setLatestBenchmark(res.report);
        if (!res.allowed && res.blocker) setErrorCode(res.blocker);
      });
    },
    dispose() {
      disposed = true;
    },
  };
}
