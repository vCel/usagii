import type { RemoteWorkerLeaseRecord } from '@usagii/shared';

export interface ReconcileInput {
  readonly leaseId: string;
  readonly epoch: number;
  readonly patchDigest: string;
  readonly artifactManifestDigest: string;
  readonly diffPreview: string;
  readonly attemptedCanonicalMutation?: boolean;
}

export function evaluateLeaseReconcile(
  existing: RemoteWorkerLeaseRecord | null,
  input: ReconcileInput,
  nowMs: number,
):
  | { allowed: true; next: Omit<RemoteWorkerLeaseRecord, 'updatedAt'> }
  | { allowed: false; blocker: string; next: Omit<RemoteWorkerLeaseRecord, 'updatedAt'> | null } {
  if (!existing) {
    return { allowed: false, blocker: 'lease_not_found', next: null };
  }
  const reject = (
    status: RemoteWorkerLeaseRecord['status'],
    blocker: string,
  ): { allowed: false; blocker: string; next: Omit<RemoteWorkerLeaseRecord, 'updatedAt'> } => ({
    allowed: false,
    blocker,
    next: {
      leaseId: existing.leaseId,
      workerId: existing.workerId,
      jobId: existing.jobId,
      epoch: existing.epoch,
      baseOid: existing.baseOid,
      patchDigest: existing.patchDigest,
      artifactManifestDigest: existing.artifactManifestDigest,
      localAuthForwarded: false,
      status,
      diffPreview: existing.diffPreview,
      blocker,
      expiresAt: existing.expiresAt,
    },
  });

  if (nowMs > existing.expiresAt) {
    return reject('expired', 'lease_expired');
  }
  if (input.attemptedCanonicalMutation) {
    return reject('rejected', 'offline_canonical_history_forbidden');
  }
  if (input.epoch < existing.epoch) {
    return reject('rejected', 'stale_worker_epoch');
  }
  if (
    input.patchDigest !== existing.patchDigest ||
    input.artifactManifestDigest !== existing.artifactManifestDigest
  ) {
    return reject('rejected', 'manifest_digest_mismatch');
  }
  if (existing.status === 'reconciled' && existing.epoch === input.epoch) {
    return {
      allowed: true,
      next: {
        leaseId: existing.leaseId,
        workerId: existing.workerId,
        jobId: existing.jobId,
        epoch: existing.epoch,
        baseOid: existing.baseOid,
        patchDigest: existing.patchDigest,
        artifactManifestDigest: existing.artifactManifestDigest,
        localAuthForwarded: false,
        status: 'reconciled',
        diffPreview: existing.diffPreview ?? input.diffPreview,
        blocker: null,
        expiresAt: existing.expiresAt,
      },
    };
  }
  return {
    allowed: true,
    next: {
      leaseId: existing.leaseId,
      workerId: existing.workerId,
      jobId: existing.jobId,
      epoch: input.epoch,
      baseOid: existing.baseOid,
      patchDigest: existing.patchDigest,
      artifactManifestDigest: existing.artifactManifestDigest,
      localAuthForwarded: false,
      status: 'reconciled',
      diffPreview: input.diffPreview,
      blocker: null,
      expiresAt: existing.expiresAt,
    },
  };
}
