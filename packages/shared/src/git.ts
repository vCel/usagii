import { z } from 'zod';

/**
 * @primitive Git checkpoint, worktree & diff-comment contracts (`packages/shared/src/git.ts`)
 * @invariants
 * - Single source of truth for per-turn shadow checkpoints (`TurnCheckpoint`), isolated worktree
 *   descriptors (`WorktreeInfo`), draft diff review annotations (`DiffLineComment`) and the
 *   `checkpoint_created` / `checkpoint_rewound` `AgentEvent` payload fields.
 * - Wire-facing records never carry absolute worktree paths except `WorktreeInfo.worktreePath`
 *   (the user's own checkout, already shown in the workspace picker); file paths are
 *   worktree-relative (`..`, leading `/` / `\` and drive prefixes rejected).
 * - Git object ids are lowercase hex (SHA-1 40 or SHA-256 64); refs live only under
 *   `CHECKPOINT_REF_PREFIX` so checkpoints never appear in `git log`, branches or `git stash list`.
 * @consumers `CheckpointManager`, `WorktreeManager`, `createCheckpointStore` (engine),
 *   `agentEventSchema` (`checkpoint_created`, `checkpoint_rewound`), Diff Walkthrough (issue #4)
 */

/** Namespace for shadow checkpoint refs: `refs/usagii-checkpoints/<threadId>/<turnId>`. */
export const CHECKPOINT_REF_PREFIX = 'refs/usagii-checkpoints' as const;
/** Max turn ids carried by one `checkpoint_rewound` event. */
export const CHECKPOINT_REWOUND_TURNS_CAP = 512;
/** Max draft comments sent in one review batch. */
export const DIFF_COMMENT_BATCH_CAP = 100;

const REFINE_MSG = { message: 'invalid git contract value' } as const;

function utf8Bytes(min: number, max: number) {
  return z.string().refine((s) => {
    const n = new TextEncoder().encode(s).length;
    return n >= min && n <= max;
  }, REFINE_MSG);
}

const id = z.string().min(1).max(128);
const gitOid = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

/** Worktree-relative path; rejects leading `/` / `\`, drive prefixes and `..` segments. */
export const gitRelativePathSchema = utf8Bytes(1, 1024).refine(
  (p) =>
    p.trim().length > 0 &&
    !p.startsWith('/') &&
    !p.startsWith('\\') &&
    !/^[A-Za-z]:/.test(p) &&
    !p.split(/[\\/]/).includes('..'),
  REFINE_MSG,
);

/**
 * `git`: a shadow tree (`git stash create`, else `HEAD`) pinned under `CHECKPOINT_REF_PREFIX`,
 * plus blobs for untracked files. `blobs`: a non-Git root, pre-edit file blobs only.
 */
export const checkpointKindSchema = z.enum(['git', 'blobs']);
export type CheckpointKind = z.infer<typeof checkpointKindSchema>;

/** Full-turn restore or AST-scoped single-symbol splice. */
export const rewindModeSchema = z.enum(['turn', 'symbol']);
export type RewindMode = z.infer<typeof rewindModeSchema>;

export const turnCheckpointSchema = z.strictObject({
  checkpointId: id,
  threadId: id,
  turnId: id,
  kind: checkpointKindSchema,
  /** `refs/usagii-checkpoints/<threadId>/<turnId>`; `null` for `blobs`. */
  gitRef: z
    .string()
    .max(512)
    .refine((r) => r.startsWith(`${CHECKPOINT_REF_PREFIX}/`), REFINE_MSG)
    .nullable(),
  /** Commit-ish holding the pre-turn tracked state (stash commit or `HEAD`); `null` for `blobs`. */
  treeOid: gitOid.nullable(),
  /** `HEAD` at capture time; `null` for `blobs` or an unborn branch. */
  headOid: gitOid.nullable(),
  /** Pre-edit blobs stored in `checkpoint_file_blobs` (untracked or non-Git files). */
  blobCount: z.int().nonnegative(),
  createdAt: z.int().nonnegative(),
  /** Set once a rewind from this turn or an earlier one restored past it. */
  rewoundAt: z.int().nonnegative().nullable(),
  /** Turn whose rewind marked this checkpoint rewound. */
  rewoundByTurnId: id.nullable(),
});
export type TurnCheckpoint = z.infer<typeof turnCheckpointSchema>;

export const worktreeInfoSchema = z.strictObject({
  worktreePath: utf8Bytes(1, 1024),
  /** `null` for a detached-HEAD worktree. */
  branch: z.string().min(1).max(256).nullable(),
  headOid: gitOid.nullable(),
  detached: z.boolean(),
  envKind: z.enum(['windows', 'wsl']),
  distro: z.string().min(1).max(64).nullable(),
});
export type WorktreeInfo = z.infer<typeof worktreeInfoSchema>;

/** Which side of a diff a line annotation is anchored to (matches `@pierre/diffs` sides). */
export const diffSideSchema = z.enum(['additions', 'deletions']);
export type DiffSide = z.infer<typeof diffSideSchema>;

export const diffLineCommentSchema = z.strictObject({
  filePath: gitRelativePathSchema,
  lineNumber: z.int().min(1).max(10_000_000),
  side: diffSideSchema,
  body: z
    .string()
    .min(1)
    .max(4000)
    .refine((b) => b.trim().length > 0, REFINE_MSG),
});
export type DiffLineComment = z.infer<typeof diffLineCommentSchema>;

export const diffLineCommentBatchSchema = z
  .array(diffLineCommentSchema)
  .min(1)
  .max(DIFF_COMMENT_BATCH_CAP);
export type DiffLineCommentBatch = z.infer<typeof diffLineCommentBatchSchema>;

/** Fields carried by the `checkpoint_created` `AgentEvent` (beyond `v`, `kind`, `turnId`). */
export const checkpointCreatedFieldsSchema = z.strictObject({
  threadId: id,
  checkpointKind: checkpointKindSchema,
  blobCount: z.int().nonnegative(),
});

/** Fields carried by the `checkpoint_rewound` `AgentEvent` (beyond `v`, `kind`, `turnId`). */
export const checkpointRewoundFieldsSchema = z.strictObject({
  threadId: id,
  mode: rewindModeSchema,
  /** Turns whose edits were undone (target turn and every later checkpointed turn). */
  rewoundTurnIds: z.array(id).max(CHECKPOINT_REWOUND_TURNS_CAP),
  restoredCount: z.int().nonnegative(),
  removedCount: z.int().nonnegative(),
  /** Symbol mode only. */
  filePath: gitRelativePathSchema.optional(),
  symbolName: z.string().min(1).max(256).optional(),
});
