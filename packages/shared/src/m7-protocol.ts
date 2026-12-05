import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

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

export const candidateStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export type CandidateStatus = z.infer<typeof candidateStatusSchema>;

export const parallelCandidateSchema = z.strictObject({
  candidateId: z.string().regex(ID_RE),
  runId: z.string().regex(ID_RE),
  label: safeStr(80),
  routeId: safeStr(192),
  branchName: safeStr(128),
  worktreePath: safeStr(1024),
  baseOid: z
    .string()
    .regex(SHA256_RE)
    .or(z.string().regex(/^[0-9a-f]{40}$/)),
  devServerPort: z.int().min(1024).max(65535),
  terminalSlotId: safeStr(64),
  browserTargetId: safeStr(64),
  status: candidateStatusSchema,
  patchHash: z.string().regex(SHA256_RE).nullable(),
  indexVersion: z.string().regex(SHA256_RE).nullable(),
  changedFiles: z.array(safeStr(512)).max(1024),
  testPassed: z.boolean().nullable(),
  testSummary: safeStr(512).nullable(),
  updatedAt: z.int().nonnegative(),
});
export type ParallelCandidate = z.infer<typeof parallelCandidateSchema>;

export const parallelRunSchema = z.strictObject({
  runId: z.string().regex(ID_RE),
  repoPath: safeStr(1024),
  baseBranch: safeStr(128),
  baseOid: safeStr(64),
  promptSummary: safeStr(1024),
  createdAt: z.int().nonnegative(),
  candidates: z.array(parallelCandidateSchema).min(1).max(6),
});
export type ParallelRun = z.infer<typeof parallelRunSchema>;

export const walkthroughItemSchema = z.strictObject({
  walkthroughId: z.string().regex(ID_RE),
  runId: z.string().regex(ID_RE),
  candidateId: z.string().regex(ID_RE),
  filePath: safeStr(512),
  hunkId: safeStr(128),
  patchHash: z.string().regex(SHA256_RE),
  expectedIndexVersion: z.string().regex(SHA256_RE),
  title: safeStr(160),
  explanation: safeStr(2048),
  stale: z.boolean(),
  createdAt: z.int().nonnegative(),
});
export type WalkthroughItem = z.infer<typeof walkthroughItemSchema>;

export const fusionConflictSchema = z.strictObject({
  filePath: safeStr(512),
  candidateIds: z.array(z.string().regex(ID_RE)).min(1).max(6),
  resolution: z.enum(['unresolved', 'prefer_first', 'prefer_second', 'manual_resolved']),
});
export type FusionConflict = z.infer<typeof fusionConflictSchema>;

export const fusionSessionSchema = z.strictObject({
  fusionId: z.string().regex(ID_RE),
  runId: z.string().regex(ID_RE),
  fusionBranch: safeStr(128),
  fusionWorktreePath: safeStr(1024),
  baseOid: safeStr(64),
  contributingCandidateIds: z.array(z.string().regex(ID_RE)).min(1).max(6),
  contributingPatchHashes: z.record(z.string().regex(ID_RE), z.string().regex(SHA256_RE)),
  conflicts: z.array(fusionConflictSchema).max(256),
  checksPassed: z.boolean().nullable(),
  checksSummary: safeStr(512).nullable(),
  status: z.enum(['draft', 'conflicts_pending', 'verified', 'failed']),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type FusionSession = z.infer<typeof fusionSessionSchema>;

export const forgeProviderSchema = z.enum(['github', 'gitlab']);
export type ForgeProvider = z.infer<typeof forgeProviderSchema>;

export const forgeResourceKindSchema = z.enum(['issue', 'pr', 'mr']);
export type ForgeResourceKind = z.infer<typeof forgeResourceKindSchema>;

export const forgeActionKindSchema = z.enum(['attach_read', 'comment', 'create_pr']);
export type ForgeActionKind = z.infer<typeof forgeActionKindSchema>;

export const forgeGrantSchema = z.strictObject({
  grantId: z.string().regex(ID_RE),
  provider: forgeProviderSchema,
  host: safeStr(128),
  ownerRepo: safeStr(128),
  accountAlias: safeStr(80),
  allowedActions: z.array(forgeActionKindSchema).min(1).max(3),
  active: z.boolean(),
  createdAt: z.int().nonnegative(),
});
export type ForgeGrant = z.infer<typeof forgeGrantSchema>;

export const forgeSnapshotSchema = z.strictObject({
  snapshotId: z.string().regex(ID_RE),
  provider: forgeProviderSchema,
  host: safeStr(128),
  ownerRepo: safeStr(128),
  kind: forgeResourceKindSchema,
  resourceNumber: z.int().positive(),
  title: safeStr(256),
  state: safeStr(64),
  url: z.string().url().max(512),
  accountAlias: safeStr(80),
  digest: z.string().regex(SHA256_RE),
  fetchedAt: z.int().nonnegative(),
});
export type ForgeSnapshot = z.infer<typeof forgeSnapshotSchema>;

export const M7_MESSAGE_TYPES = [
  'parallel.list',
  'parallel.list.result',
  'parallel.fanout',
  'parallel.fanout.result',
  'parallel.candidate.record',
  'parallel.candidate.result',
  'walkthrough.generate',
  'walkthrough.result',
  'fusion.start',
  'fusion.resolve',
  'fusion.result',
  'forge.grant.upsert',
  'forge.grant.result',
  'forge.action.run',
  'forge.action.result',
] as const;

export const m7MessageSchema = z.discriminatedUnion('type', [
  envelope('parallel.list', z.strictObject({})),
  envelope(
    'parallel.list.result',
    z.strictObject({
      runs: z.array(parallelRunSchema).max(64),
      walkthroughs: z.array(walkthroughItemSchema).max(512),
      fusions: z.array(fusionSessionSchema).max(64),
      grants: z.array(forgeGrantSchema).max(64),
      snapshots: z.array(forgeSnapshotSchema).max(256),
    }),
  ),
  envelope(
    'parallel.fanout',
    z.strictObject({
      repoPath: safeStr(1024),
      baseBranch: safeStr(128),
      baseOid: safeStr(64),
      promptSummary: safeStr(1024),
      candidateRoutes: z.array(safeStr(192)).min(1).max(6),
    }),
  ),
  envelope('parallel.fanout.result', z.strictObject({ run: parallelRunSchema })),
  envelope(
    'parallel.candidate.record',
    z.strictObject({
      candidateId: z.string().regex(ID_RE),
      status: candidateStatusSchema,
      patchHash: z.string().regex(SHA256_RE).nullable(),
      indexVersion: z.string().regex(SHA256_RE).nullable(),
      changedFiles: z.array(safeStr(512)).max(1024),
      testPassed: z.boolean().nullable(),
      testSummary: safeStr(512).nullable(),
    }),
  ),
  envelope('parallel.candidate.result', z.strictObject({ candidate: parallelCandidateSchema })),
  envelope(
    'walkthrough.generate',
    z.strictObject({
      runId: z.string().regex(ID_RE),
      candidateId: z.string().regex(ID_RE),
      hunks: z
        .array(
          z.strictObject({
            filePath: safeStr(512),
            hunkId: safeStr(128),
            title: safeStr(160),
            explanation: safeStr(2048),
          }),
        )
        .min(1)
        .max(64),
      currentPatchHash: z.string().regex(SHA256_RE),
      currentIndexVersion: z.string().regex(SHA256_RE),
    }),
  ),
  envelope(
    'walkthrough.result',
    z.strictObject({ items: z.array(walkthroughItemSchema).max(512) }),
  ),
  envelope(
    'fusion.start',
    z.strictObject({
      runId: z.string().regex(ID_RE),
      candidateIds: z.array(z.string().regex(ID_RE)).min(1).max(6),
    }),
  ),
  envelope(
    'fusion.resolve',
    z.strictObject({
      fusionId: z.string().regex(ID_RE),
      resolutions: z.record(
        safeStr(512),
        z.enum(['prefer_first', 'prefer_second', 'manual_resolved']),
      ),
      runChecks: z.boolean().optional(),
    }),
  ),
  envelope('fusion.result', z.strictObject({ session: fusionSessionSchema })),
  envelope(
    'forge.grant.upsert',
    z.strictObject({
      grantId: z.string().regex(ID_RE),
      provider: forgeProviderSchema,
      host: safeStr(128),
      ownerRepo: safeStr(128),
      accountAlias: safeStr(80),
      allowedActions: z.array(forgeActionKindSchema).min(1).max(3),
      active: z.boolean(),
    }),
  ),
  envelope('forge.grant.result', z.strictObject({ grant: forgeGrantSchema })),
  envelope(
    'forge.action.run',
    z.strictObject({
      provider: forgeProviderSchema,
      host: safeStr(128),
      ownerRepo: safeStr(128),
      accountAlias: safeStr(80),
      action: forgeActionKindSchema,
      kind: forgeResourceKindSchema,
      resourceNumber: z.int().positive(),
      note: safeStr(2048).optional(),
    }),
  ),
  envelope(
    'forge.action.result',
    z.strictObject({
      allowed: z.boolean(),
      blocker: safeStr(64).nullable(),
      snapshot: forgeSnapshotSchema.nullable(),
    }),
  ),
]);

export type M7Message = z.infer<typeof m7MessageSchema>;
