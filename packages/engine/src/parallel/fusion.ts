import { dirname, join } from 'node:path';
import type { FusionConflict, FusionSession, ParallelRun } from '@usagii/shared';

export class FusionError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'FusionError';
    this.code = code;
  }
}

/**
 * Starts a Fusion session in a brand-new disjoint worktree/branch, never mutating any
 * winning candidate worktree in place, and records exact contributing patch hashes & overlaps.
 */
export function startFusionPlan(input: {
  readonly fusionId: string;
  readonly run: ParallelRun;
  readonly candidateIds: readonly string[];
  readonly now: () => number;
}): FusionSession {
  const selected = input.candidateIds.map((id) => {
    const found = input.run.candidates.find((c) => c.candidateId === id);
    if (!found) throw new FusionError('unknown_candidate');
    return found;
  });

  const fusionBranch = `usagii-fusion-${input.fusionId}`;
  const fusionWorktreePath = join(
    dirname(input.run.repoPath),
    '.usagii-worktrees',
    `fusion-${input.fusionId}`,
  );
  for (const c of selected) {
    if (c.worktreePath === fusionWorktreePath || c.branchName === fusionBranch) {
      throw new FusionError('fusion_must_be_disjoint');
    }
  }

  const fileOwners = new Map<string, string[]>();
  const contributingPatchHashes: Record<string, string> = {};
  for (const c of selected) {
    if (c.patchHash) {
      contributingPatchHashes[c.candidateId] = c.patchHash;
    }
    for (const filePath of c.changedFiles) {
      const owners = fileOwners.get(filePath) ?? [];
      owners.push(c.candidateId);
      fileOwners.set(filePath, owners);
    }
  }

  const conflicts: FusionConflict[] = [];
  for (const [filePath, owners] of fileOwners) {
    if (owners.length > 1) {
      conflicts.push({
        filePath,
        candidateIds: owners,
        resolution: 'unresolved',
      });
    }
  }

  const ts = input.now();
  return {
    fusionId: input.fusionId,
    runId: input.run.runId,
    fusionBranch,
    fusionWorktreePath,
    baseOid: input.run.baseOid,
    contributingCandidateIds: selected.map((c) => c.candidateId),
    contributingPatchHashes,
    conflicts,
    checksPassed: null,
    checksSummary: null,
    status: conflicts.length > 0 ? 'conflicts_pending' : 'draft',
    createdAt: ts,
    updatedAt: ts,
  };
}

/** Applies explicit conflict resolutions and optional check verification to a Fusion session. */
export async function resolveFusionConflicts(input: {
  readonly session: FusionSession;
  readonly resolutions: Readonly<
    Record<string, 'prefer_first' | 'prefer_second' | 'manual_resolved'>
  >;
  readonly runChecks?: () => Promise<{ readonly passed: boolean; readonly summary: string }>;
  readonly now: () => number;
}): Promise<FusionSession> {
  const nextConflicts: FusionConflict[] = input.session.conflicts.map((c) => ({
    ...c,
    resolution: input.resolutions[c.filePath] ?? c.resolution,
  }));
  const allResolved = nextConflicts.every((c) => c.resolution !== 'unresolved');
  let checksPassed = input.session.checksPassed;
  let checksSummary = input.session.checksSummary;
  let status: FusionSession['status'] = allResolved ? 'draft' : 'conflicts_pending';

  if (allResolved && input.runChecks) {
    const checked = await input.runChecks();
    checksPassed = checked.passed;
    checksSummary = checked.summary;
    status = checked.passed ? 'verified' : 'failed';
  }

  return {
    ...input.session,
    conflicts: nextConflicts,
    checksPassed,
    checksSummary,
    status,
    updatedAt: input.now(),
  };
}
