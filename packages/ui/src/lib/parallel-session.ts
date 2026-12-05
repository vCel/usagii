import type {
  ForgeGrant,
  ForgeSnapshot,
  FusionSession,
  ParallelRun,
  WalkthroughItem,
} from '@usagii/shared';
import { type Accessor, createSignal } from 'solid-js';
import type { ParallelSessionIpc, PayloadOf } from './engine-ipc';

export interface ParallelSession {
  readonly busy: Accessor<boolean>;
  readonly errorCode: Accessor<string | null>;
  readonly runs: Accessor<readonly ParallelRun[]>;
  readonly walkthroughs: Accessor<readonly WalkthroughItem[]>;
  readonly fusions: Accessor<readonly FusionSession[]>;
  readonly grants: Accessor<readonly ForgeGrant[]>;
  readonly snapshots: Accessor<readonly ForgeSnapshot[]>;
  readonly activeRun: Accessor<ParallelRun | null>;
  load(): Promise<void>;
  fanout(input: PayloadOf<'parallel.fanout'>): Promise<void>;
  startFusion(runId: string, candidateIds: readonly string[]): Promise<void>;
  resolveFusion(
    fusionId: string,
    resolutions: Readonly<Record<string, 'prefer_first' | 'prefer_second' | 'manual_resolved'>>,
  ): Promise<void>;
  grantForge(input: PayloadOf<'forge.grant.upsert'>): Promise<void>;
  runForgeAction(input: PayloadOf<'forge.action.run'>): Promise<void>;
  dispose(): void;
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) return raw;
  }
  return 'worker_failed';
}

/** Reactive SolidJS store for M7 6-candidate parallel runs, walkthroughs, Fusion, and scoped forge state. */
export function createParallelSession(ipc: ParallelSessionIpc): ParallelSession {
  const [busy, setBusy] = createSignal(false);
  const [errorCode, setErrorCode] = createSignal<string | null>(null);
  const [runs, setRuns] = createSignal<readonly ParallelRun[]>([]);
  const [walkthroughs, setWalkthroughs] = createSignal<readonly WalkthroughItem[]>([]);
  const [fusions, setFusions] = createSignal<readonly FusionSession[]>([]);
  const [grants, setGrants] = createSignal<readonly ForgeGrant[]>([]);
  const [snapshots, setSnapshots] = createSignal<readonly ForgeSnapshot[]>([]);
  let disposed = false;

  const activeRun = (): ParallelRun | null => runs()[0] ?? null;

  async function load(): Promise<void> {
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await ipc.listParallel();
      if (disposed) return;
      setRuns(res.runs);
      setWalkthroughs(res.walkthroughs);
      setFusions(res.fusions);
      setGrants(res.grants);
      setSnapshots(res.snapshots);
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  return {
    busy,
    errorCode,
    runs,
    walkthroughs,
    fusions,
    grants,
    snapshots,
    activeRun,
    load,
    async fanout(input) {
      setBusy(true);
      setErrorCode(null);
      try {
        const res = await ipc.fanoutParallel(input);
        if (!disposed) setRuns((prev) => [res.run, ...prev]);
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    async startFusion(runId, candidateIds) {
      setBusy(true);
      setErrorCode(null);
      try {
        const res = await ipc.startFusion({ runId, candidateIds: [...candidateIds] });
        if (!disposed) setFusions((prev) => [res.session, ...prev]);
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    async resolveFusion(fusionId, resolutions) {
      setBusy(true);
      setErrorCode(null);
      try {
        const res = await ipc.resolveFusion({
          fusionId,
          resolutions: { ...resolutions },
          runChecks: true,
        });
        if (!disposed) {
          setFusions((prev) => prev.map((f) => (f.fusionId === fusionId ? res.session : f)));
        }
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    async grantForge(input) {
      setBusy(true);
      setErrorCode(null);
      try {
        const res = await ipc.upsertForgeGrant(input);
        if (!disposed) {
          setGrants((prev) => [res.grant, ...prev.filter((g) => g.grantId !== res.grant.grantId)]);
        }
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    async runForgeAction(input) {
      setBusy(true);
      setErrorCode(null);
      try {
        const res = await ipc.runForgeAction(input);
        if (disposed) return;
        if (!res.allowed) {
          setErrorCode(res.blocker ?? 'scope_denied');
          return;
        }
        const snap = res.snapshot;
        if (snap) {
          setSnapshots((prev) => [snap, ...prev]);
        }
      } catch (error) {
        if (!disposed) setErrorCode(errorCodeOf(error));
      } finally {
        if (!disposed) setBusy(false);
      }
    },
    dispose() {
      disposed = true;
    },
  };
}
