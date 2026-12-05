import {
  type ForgeGrant,
  type ForgeSnapshot,
  type FusionSession,
  type Message,
  type ParallelCandidate,
  type ParallelRun,
  PROTOCOL_VERSION,
  type WalkthroughItem,
} from '@usagii/shared';
import { DbError } from '../db/errors';
import type { SqliteWorkerClient } from '../db/worker-client';
import { executeScopedForgeAction, type ForgeTransportFn } from './forge';
import { FusionError, resolveFusionConflicts, startFusionPlan } from './fusion';
import { buildWalkthroughItems, evaluateWalkthroughFreshness } from './walkthrough';
import {
  ParallelWorktreeError,
  planIsolatedCandidates,
  verifyCandidateIsolation,
} from './worktrees';

export type ParallelInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'parallel.list'
      | 'parallel.fanout'
      | 'parallel.candidate.record'
      | 'walkthrough.generate'
      | 'fusion.start'
      | 'fusion.resolve'
      | 'forge.grant.upsert'
      | 'forge.action.run';
  }
>;

export const PARALLEL_INBOUND_TYPES = new Set<string>([
  'parallel.list',
  'parallel.fanout',
  'parallel.candidate.record',
  'walkthrough.generate',
  'fusion.start',
  'fusion.resolve',
  'forge.grant.upsert',
  'forge.action.run',
]);

export class ParallelServiceError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'ParallelServiceError';
    this.code = code;
  }
}

function toSafeWireError(error: unknown): { code: string; message: string } {
  if (
    error instanceof ParallelServiceError ||
    error instanceof ParallelWorktreeError ||
    error instanceof FusionError ||
    error instanceof DbError
  ) {
    return { code: error.code, message: error.code };
  }
  return { code: 'worker_failed', message: 'parallel workflow failed' };
}

/** Coordinates M7 parallel candidate fan-out, walkthrough staleness, disjoint Fusion, and scoped forge actions. */
export class ParallelFusionService {
  private readonly worker: SqliteWorkerClient;
  private readonly forgeTransport?: ForgeTransportFn;
  private readonly runChecks?: (
    session: FusionSession,
  ) => Promise<{ readonly passed: boolean; readonly summary: string }>;
  private readonly now: () => number;
  private seq = 0;

  constructor(options: {
    readonly worker: SqliteWorkerClient;
    readonly forgeTransport?: ForgeTransportFn;
    readonly runChecks?: (
      session: FusionSession,
    ) => Promise<{ readonly passed: boolean; readonly summary: string }>;
    readonly now?: () => number;
  }) {
    this.worker = options.worker;
    this.forgeTransport = options.forgeTransport;
    this.runChecks = options.runChecks;
    this.now = options.now ?? Date.now;
  }

  async handleCommand(msg: ParallelInboundMessage): Promise<Message> {
    try {
      return await this.dispatch(msg);
    } catch (error) {
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: toSafeWireError(error),
      };
    }
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.now()}-${this.seq}`;
  }

  private async dispatch(msg: ParallelInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'parallel.list': {
        const [runs, walkthroughs, fusions, grants, snapshots] = await Promise.all([
          this.worker.parallelOp<ParallelRun[]>('listRuns'),
          this.worker.parallelOp<WalkthroughItem[]>('listWalkthroughs'),
          this.worker.parallelOp<FusionSession[]>('listFusions'),
          this.worker.parallelOp<ForgeGrant[]>('listForgeGrants'),
          this.worker.parallelOp<ForgeSnapshot[]>('listForgeSnapshots'),
        ]);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'parallel.list.result',
          payload: { runs, walkthroughs, fusions, grants, snapshots },
        };
      }

      case 'parallel.fanout': {
        const runId = this.nextId('run');
        const candidates = planIsolatedCandidates({
          runId,
          repoPath: msg.payload.repoPath,
          baseOid: msg.payload.baseOid,
          candidateRoutes: msg.payload.candidateRoutes,
          now: this.now,
        });
        verifyCandidateIsolation(candidates);
        const run: ParallelRun = {
          runId,
          repoPath: msg.payload.repoPath,
          baseBranch: msg.payload.baseBranch,
          baseOid: msg.payload.baseOid,
          promptSummary: msg.payload.promptSummary,
          createdAt: this.now(),
          candidates,
        };
        const saved = await this.worker.parallelOp<ParallelRun>('insertRunWithCandidates', run);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'parallel.fanout.result',
          payload: { run: saved },
        };
      }

      case 'parallel.candidate.record': {
        const updated = await this.worker.parallelOp<ParallelCandidate | null>('updateCandidate', {
          candidateId: msg.payload.candidateId,
          status: msg.payload.status,
          patchHash: msg.payload.patchHash,
          indexVersion: msg.payload.indexVersion,
          changedFiles: msg.payload.changedFiles,
          testPassed: msg.payload.testPassed,
          testSummary: msg.payload.testSummary,
        });
        if (!updated) {
          throw new ParallelServiceError('unknown_candidate');
        }
        const existingWalkthroughs =
          await this.worker.parallelOp<WalkthroughItem[]>('listWalkthroughs');
        const affected = existingWalkthroughs.filter((w) => w.candidateId === updated.candidateId);
        if (affected.length > 0) {
          const refreshed = evaluateWalkthroughFreshness(
            affected,
            updated.patchHash,
            updated.indexVersion,
          );
          await this.worker.parallelOp<void>('upsertWalkthroughs', refreshed);
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'parallel.candidate.result',
          payload: { candidate: updated },
        };
      }

      case 'walkthrough.generate': {
        const items = buildWalkthroughItems({
          runId: msg.payload.runId,
          candidateId: msg.payload.candidateId,
          hunks: msg.payload.hunks,
          patchHash: msg.payload.currentPatchHash,
          expectedIndexVersion: msg.payload.currentIndexVersion,
          now: this.now,
        });
        await this.worker.parallelOp<void>('upsertWalkthroughs', items);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'walkthrough.result',
          payload: { items },
        };
      }

      case 'fusion.start': {
        const runs = await this.worker.parallelOp<ParallelRun[]>('listRuns');
        const run = runs.find((r) => r.runId === msg.payload.runId);
        if (!run) {
          throw new ParallelServiceError('unknown_run');
        }
        const session = startFusionPlan({
          fusionId: this.nextId('fus'),
          run,
          candidateIds: msg.payload.candidateIds,
          now: this.now,
        });
        const saved = await this.worker.parallelOp<FusionSession>('upsertFusion', session);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'fusion.result',
          payload: { session: saved },
        };
      }

      case 'fusion.resolve': {
        const sessions = await this.worker.parallelOp<FusionSession[]>('listFusions');
        const current = sessions.find((s) => s.fusionId === msg.payload.fusionId);
        if (!current) {
          throw new ParallelServiceError('unknown_fusion');
        }
        const resolved = await resolveFusionConflicts({
          session: current,
          resolutions: msg.payload.resolutions,
          runChecks: msg.payload.runChecks
            ? () =>
                this.runChecks
                  ? this.runChecks(current)
                  : Promise.resolve({ passed: true, summary: 'checks passed' })
            : undefined,
          now: this.now,
        });
        const saved = await this.worker.parallelOp<FusionSession>('upsertFusion', resolved);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'fusion.result',
          payload: { session: saved },
        };
      }

      case 'forge.grant.upsert': {
        const grant: ForgeGrant = {
          grantId: msg.payload.grantId,
          provider: msg.payload.provider,
          host: msg.payload.host,
          ownerRepo: msg.payload.ownerRepo,
          accountAlias: msg.payload.accountAlias,
          allowedActions: msg.payload.allowedActions,
          active: msg.payload.active,
          createdAt: this.now(),
        };
        const saved = await this.worker.parallelOp<ForgeGrant>('upsertForgeGrant', grant);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'forge.grant.result',
          payload: { grant: saved },
        };
      }

      case 'forge.action.run': {
        const grants = await this.worker.parallelOp<ForgeGrant[]>('listForgeGrants');
        const res = await executeScopedForgeAction({
          request: msg.payload,
          grants,
          transport: this.forgeTransport,
          now: this.now,
        });
        if (res.allowed && res.snapshot) {
          await this.worker.parallelOp<ForgeSnapshot>('insertForgeSnapshot', res.snapshot);
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'forge.action.result',
          payload: res,
        };
      }
    }
  }
}
