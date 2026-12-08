import { z } from 'zod';
import {
  approvalDecisionSchema,
  customAcpHarnessSchema,
  harnessBlockerCodeSchema,
  providerApiStyleSchema,
} from './acp-manifest';
import { HandoffRecordSchema } from './context';
import { switchReplayModeSchema, transitionKindSchema } from './context-protocol';
import { ProtocolError } from './errors';
import { queuedFollowUpItemSchema, rewindScopeSchema } from './extensions';
import {
  UiActionResultWirePayloadSchema,
  UiInteractionSubmitSchema,
  UiRenderModeSchema,
  UiSpecPatchWirePayloadSchema,
} from './generative-ui';
import {
  approvalModeSchema,
  harnessModelSchema,
  modelIdSchema,
  permissionLevelSchema,
  reasoningEffortSchema,
  sandboxPolicySchema,
  sendQueueModeSchema,
} from './model-controls';
import { AutoVerifyConfigSchema } from './permissions';
import {
  repoAgentImportCandidateSchema,
  repoAgentScanErrorSchema,
  subagentOrchestrationSettingsSchema,
  subagentProfileSchema,
  subagentRunStateSchema,
} from './subagents';
import { usageRailSettingsSchema } from './usage';

/** Mirrors PROTOCOL_VERSION from protocol.ts; kept local to avoid an import cycle. */
const WIRE_VERSION = 1;

/**
 * Additive durable v1 wire contract (S2.10). All objects are strict; no
 * credential, principal, profile-claim or private-transport field exists.
 * Cursors are canonical decimal strings in the signed SQLite int64 range.
 */

const REFINE_MSG = { message: 'invalid durable v1 value' } as const;

const MAX_I64 = 9_223_372_036_854_775_807n;
const CURSOR_RE = /^(?:0|[1-9][0-9]{0,18})$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const IDENT_RE = /^[A-Za-z0-9._:+-]{1,64}$/;

const fixedMalformed = (): ProtocolError =>
  new ProtocolError('malformed', 'malformed durable v1 frame');

function utf8Bytes(min: number, max: number) {
  return z.string().refine((s) => {
    const n = new TextEncoder().encode(s).length;
    return n >= min && n <= max;
  }, REFINE_MSG);
}

const nonWhitespace = (s: string): boolean => s.trim().length > 0;

const cursor = z
  .string()
  .regex(CURSOR_RE)
  .refine((s) => BigInt(s) <= MAX_I64, REFINE_MSG);
const nullableCursor = cursor.nullable();
const threadId = z.string().regex(UUID_RE);
const nullableTurnId = z.string().regex(UUID_RE).nullable();
const turnId = z.string().regex(UUID_RE);
const itemId = z.string().regex(IDENT_RE);
const safeNonnegative = z.int().nonnegative();
const checked = z.boolean();
const presetId = z.enum(['builder', 'reviewer']);
const route = z.enum(['fake', 'openrouter', 'acp']);
const harnessIdOpt = z.string().regex(IDENT_RE).nullable().optional();
const providerIdOpt = z.string().regex(IDENT_RE).optional();
const digestHex = z.string().regex(/^[0-9a-f]{64}$/);
const MAX_BLOB_BYTES = 16 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function isBoundedBase64Image(raw: string): boolean {
  if (raw.length === 0 || raw.length % 4 !== 0 || raw.length > 22_369_624 || !BASE64_RE.test(raw)) {
    return false;
  }
  const padding = raw.endsWith('==') ? 2 : raw.endsWith('=') ? 1 : 0;
  const decoded = (raw.length / 4) * 3 - padding;
  return decoded > 0 && decoded <= MAX_BLOB_BYTES;
}

const contentBase64 = z.string().refine(isBoundedBase64Image, REFINE_MSG);

export const blobMediaTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
export type BlobMediaType = z.infer<typeof blobMediaTypeSchema>;

/**
 * @primitive `toolOutputRefSchema`
 * @invariants Reference (never the bytes) to a large tool output stored in the engine text-blob
 * namespace (`DiskBlobStore.putText`); `digest` is the SHA-256 hex of the UTF-8 bytes and
 * `byteLength` their length. Small outputs are persisted inline as `output` on the
 * `tool.update` payload instead; old payloads carry neither field and stay valid.
 * @consumers `DurableChatService` (persist), `chat-session.ts` (hydrate `outputRef`),
 * `thinking-steps.ts` (`ThinkingStep.outputRef`), `blob.get` (`kind: 'text'`) lazy fetch
 */
export const toolOutputRefSchema = z.strictObject({
  digest: digestHex,
  byteLength: z.int().min(1).max(MAX_BLOB_BYTES),
});
export type ToolOutputRef = z.infer<typeof toolOutputRefSchema>;

export const threadFilterSchema = z.enum(['active', 'archived', 'pinned', 'all']);
export type ThreadFilter = z.infer<typeof threadFilterSchema>;

export const messagePartDescriptorSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('text'),
    text: utf8Bytes(1, 16_384),
  }),
  z.strictObject({
    kind: z.literal('image'),
    digest: digestHex,
    mediaType: blobMediaTypeSchema,
    width: z.int().min(1).max(16_384),
    height: z.int().min(1).max(16_384),
    label: utf8Bytes(1, 256),
  }),
  z.strictObject({
    kind: z.literal('forge_ref'),
    refId: itemId,
    label: utf8Bytes(1, 256),
    resourceKind: z.enum(['issue', 'pr']),
    caret: safeNonnegative,
  }),
]);
export type MessagePartDescriptor = z.infer<typeof messagePartDescriptorSchema>;

/** Envelope shared by every durable frame. Strictness rejects smuggled fields. */
function durableEnvelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(WIRE_VERSION),
    id: z.string().min(1).max(64),
    type: z.literal(type),
    payload,
  });
}

const threadCreate = durableEnvelope(
  'thread.create',
  z.strictObject({ title: utf8Bytes(1, 256).refine(nonWhitespace, REFINE_MSG) }),
);
const threadOpen = durableEnvelope(
  'thread.open',
  z.strictObject({ threadId, afterSeq: nullableCursor, limit: z.int().min(1).max(16) }),
);
const threadSend = durableEnvelope(
  'thread.send',
  z.strictObject({
    threadId,
    prompt: utf8Bytes(1, 16_384).refine(nonWhitespace, REFINE_MSG),
    presetId,
    route,
    harnessId: harnessIdOpt,
    parts: z.array(messagePartDescriptorSchema).max(128).optional(),
    modelId: modelIdSchema.optional(),
    /** Custom endpoint (or the built-in OpenRouter provider) this turn's model belongs to. */
    providerId: providerIdOpt,
    effort: reasoningEffortSchema.optional(),
    /**
     * @primitive `thread.send.permission` (additive durable v1 wire field)
     * @invariants Optional strict `'full' | 'ask' | 'read_only'`; omitted means the thread/harness default (`full` = allow, `ask` = ask on writes, `read_only` = deny writes). Never carries credentials.
     * @consumers `DurableChatService` (`approvalModeForPermission`), `<Composer />`, `chat-session.ts`, `engine-ipc.ts`, `packages/shared/test/protocol.test.ts`
     */
    permission: permissionLevelSchema.optional(),
    /**
     * @primitive `thread.send.sandboxPolicy` (additive durable v1 wire field)
     * @invariants Optional strict `'read-only' | 'workspace' | 'full-access'`, shared with subagent profiles; additive for legacy clients. The `thread.send` handler validates but does not consume it yet.
     * @consumers `SubagentOrchestrator` (subagent profiles), `packages/shared/test/protocol.test.ts`
     */
    sandboxPolicy: sandboxPolicySchema.optional(),
    /**
     * @primitive `thread.send.approvalMode` (additive durable v1 wire field)
     * @invariants Optional strict `'on-request' | 'auto'`, shared with subagent profiles; additive for legacy clients. The `thread.send` handler validates but does not consume it yet.
     * @consumers `SubagentOrchestrator` (subagent profiles), `packages/shared/test/protocol.test.ts`
     */
    approvalMode: approvalModeSchema.optional(),
    /**
     * @primitive `thread.send.queueMode` (additive durable v1 wire field)
     * @invariants Optional strict `'steer' | 'queue'`; only consulted while a turn is active, when the prompt is buffered in `TurnQueue` instead of starting a new turn.
     * @consumers `DurableChatService` (`thread.send` handler + ACP drain path), `OpenRouterAdapter` (steer drain), `<Composer />`, `<QueuedFollowUpStrip />`
     */
    queueMode: sendQueueModeSchema.optional(),
    renderMode: UiRenderModeSchema.optional(),
    activeSkillPaths: z.array(z.string().min(1).max(512)).max(8).optional(),
  }),
);
const turnStop = durableEnvelope('turn.stop', z.strictObject({ threadId, turnId }));
const turnRetry = durableEnvelope('turn.retry', z.strictObject({ threadId, turnId }));
const checklistToggle = durableEnvelope(
  'checklist.toggle',
  z.strictObject({ threadId, turnId, itemId, expectedRevision: safeNonnegative, checked }),
);
const turnDisplayGet = durableEnvelope(
  'turn.display.get',
  z.strictObject({
    threadId,
    turnId,
    afterByte: safeNonnegative,
    afterThoughtByte: safeNonnegative.optional(),
  }),
);

export const committedRowSchema = z.strictObject({
  seq: cursor,
  eventId: z.string().regex(IDENT_RE).optional(),
  turnId: nullableTurnId.optional(),
  kind: z.string().min(1).max(64).optional(),
  presetId: presetId.optional(),
  presetVersion: z.int().positive().optional(),
  createdAt: safeNonnegative.optional(),
  payloadJson: z.string().max(524_288).optional(),
  tokenCount: safeNonnegative.optional(),
  isPinned: z.boolean().optional(),
  pinKind: z.string().min(1).max(64).nullable().optional(),
});
export type CommittedRow = z.infer<typeof committedRowSchema>;

const threadAccepted = durableEnvelope(
  'thread.accepted',
  z
    .strictObject({ threadId, turnId: nullableTurnId, firstSeq: cursor, lastSeq: cursor })
    .refine((p) => BigInt(p.firstSeq) <= BigInt(p.lastSeq), REFINE_MSG),
);
const threadSnapshot = durableEnvelope(
  'thread.snapshot',
  z.strictObject({
    threadId,
    title: utf8Bytes(1, 256),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
    rows: z.array(committedRowSchema).max(16),
    nextAfterSeq: nullableCursor,
  }),
);
const checklistStale = durableEnvelope(
  'checklist.stale',
  z.strictObject({ threadId, turnId, itemId, currentRevision: safeNonnegative, checked }),
);
const deltaDelivery = z.strictObject({
  kind: z.literal('delta'),
  startByte: safeNonnegative,
  text: utf8Bytes(1, 16_384),
});
const bareDelivery = (kind: 'unchanged' | 'reset') => z.strictObject({ kind: z.literal(kind) });
const displayDeliverySchema = z.discriminatedUnion('kind', [
  deltaDelivery,
  bareDelivery('unchanged'),
  bareDelivery('reset'),
]);
const turnDisplay = durableEnvelope(
  'turn.display',
  z.strictObject({
    threadId,
    turnId,
    batch: safeNonnegative,
    committedSeq: nullableCursor,
    delivery: displayDeliverySchema,
    thoughtDelivery: displayDeliverySchema.optional(),
  }),
);

// ---- Thread-ops additive frames (S2.26/S2.33). Strict; no claim fields. ----
const threadArchive = durableEnvelope(
  'thread.archive',
  z.strictObject({ threadId, archived: z.boolean() }),
);
const threadPin = durableEnvelope('thread.pin', z.strictObject({ threadId, pinned: z.boolean() }));
const threadList = durableEnvelope(
  'thread.list',
  z.strictObject({ cursor: nullableCursor, limit: z.int().min(1).max(128) }),
);
const threadFilterSet = durableEnvelope(
  'thread.filter.set',
  z.strictObject({ filter: z.enum(['active', 'archived', 'pinned', 'all']) }),
);
const threadFilterGet = durableEnvelope('thread.filter.get', z.strictObject({}));
const searchQuery = durableEnvelope(
  'search.query',
  z.strictObject({
    text: utf8Bytes(1, 1024),
    cursor: nullableCursor,
    limit: z.int().min(1).max(128),
  }),
);
const messagePartsGet = durableEnvelope(
  'message.parts.get',
  z.strictObject({ threadId, turnId, afterOrdinal: safeNonnegative }),
);
const attachmentRead = durableEnvelope(
  'attachment.read',
  z.strictObject({ threadId, refId: itemId }),
);
const grantIssue = durableEnvelope(
  'grant.issue',
  z.strictObject({ refId: itemId, scope: z.enum(['read', 'review']) }),
);
const grantRevoke = durableEnvelope('grant.revoke', z.strictObject({ refId: itemId }));
const checklistGet = durableEnvelope('checklist.get', z.strictObject({ threadId, turnId }));
const turnSplit = durableEnvelope(
  'turn.split',
  z.strictObject({ threadId, turnId, caretByte: safeNonnegative }),
);

/** Supervision status for threads in the sidebar. */
export const threadReviewStatusSchema = z.enum(['idle', 'running', 'needs_input', 'needs_review']);
export type ThreadReviewStatus = z.infer<typeof threadReviewStatusSchema>;

/** Compact diff addition/deletion summary attached to a thread row. */
export const threadDiffStatsSchema = z.strictObject({
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
});
export type ThreadDiffStats = z.infer<typeof threadDiffStatsSchema>;

// ---- Additive Phase 4 reply, blob, and direct-route status frames ----
export const threadListItemSchema = z.strictObject({
  threadId,
  title: utf8Bytes(1, 256),
  archived: z.boolean(),
  pinned: z.boolean(),
  updatedAt: safeNonnegative,
  activeTurnId: nullableTurnId,
  reviewStatus: threadReviewStatusSchema.optional(),
  diffStats: threadDiffStatsSchema.optional(),
});
export type ThreadListItem = z.infer<typeof threadListItemSchema>;

const threadListResult = durableEnvelope(
  'thread.list.result',
  z.strictObject({
    items: z.array(threadListItemSchema).max(128),
    nextCursor: nullableCursor,
  }),
);

const threadFilterResult = durableEnvelope(
  'thread.filter.result',
  z.strictObject({ filter: threadFilterSchema }),
);

export const searchHitItemSchema = z.strictObject({
  sourceId: itemId,
  threadId,
  seq: cursor,
  caret: safeNonnegative,
  title: utf8Bytes(1, 256),
  excerpt: z.string().max(1024),
});
export type SearchHitItem = z.infer<typeof searchHitItemSchema>;

const searchResult = durableEnvelope(
  'search.result',
  z.strictObject({
    hits: z.array(searchHitItemSchema).max(128),
  }),
);

export const hydratedMessagePartSchema = z.strictObject({
  ordinal: safeNonnegative,
  kind: z.enum(['text', 'image', 'forge_ref']),
  text: z.string().max(65_536).optional(),
  digest: digestHex.optional(),
  mediaType: blobMediaTypeSchema.optional(),
  width: z.int().min(1).max(16_384).optional(),
  height: z.int().min(1).max(16_384).optional(),
  label: utf8Bytes(1, 256).optional(),
  refId: itemId.optional(),
  resourceKind: z.enum(['issue', 'pr']).optional(),
  denied: z.boolean().optional(),
});
export type HydratedMessagePart = z.infer<typeof hydratedMessagePartSchema>;

const messagePartsResult = durableEnvelope(
  'message.parts.result',
  z.strictObject({
    threadId,
    turnId,
    parts: z.array(hydratedMessagePartSchema).max(256),
  }),
);

const attachmentResult = durableEnvelope(
  'attachment.result',
  z.strictObject({
    threadId,
    refId: itemId,
    granted: z.boolean(),
    resourceKind: z.enum(['issue', 'pr']).optional(),
    title: utf8Bytes(1, 256).optional(),
    summary: z.string().max(4096).optional(),
  }),
);

export const checklistItemSchema = z.strictObject({
  itemId,
  label: utf8Bytes(1, 256),
  checked: z.boolean(),
  revision: safeNonnegative,
});
export type ChecklistItem = z.infer<typeof checklistItemSchema>;

const checklistResult = durableEnvelope(
  'checklist.result',
  z.strictObject({
    threadId,
    turnId,
    items: z.array(checklistItemSchema).max(128),
  }),
);

const turnSplitResult = durableEnvelope(
  'turn.split.result',
  z.strictObject({
    threadId,
    sourceThreadId: threadId,
    sourceTurnId: turnId,
    caretByte: safeNonnegative,
    firstSeq: cursor,
    lastSeq: cursor,
  }),
);

const blobPut = durableEnvelope(
  'blob.put',
  z.strictObject({
    mediaType: blobMediaTypeSchema,
    width: z.int().min(1).max(16_384),
    height: z.int().min(1).max(16_384),
    contentBase64,
  }),
);

const blobPutResult = durableEnvelope(
  'blob.put.result',
  z.strictObject({
    digest: digestHex,
    mediaType: blobMediaTypeSchema,
    width: z.int().min(1).max(16_384),
    height: z.int().min(1).max(16_384),
    byteLength: z.int().min(1).max(MAX_BLOB_BYTES),
  }),
);

/**
 * `blob.get` fetches an image blob by default (legacy payload, unchanged). The additive
 * optional `kind: 'text'` fetches a text blob (e.g. a large tool output referenced by
 * `toolOutputRefSchema`) from the separate text namespace; the reply is the matching
 * `blob.get.result` union variant. No new message type is introduced, so `MESSAGE_TYPES`
 * and the compat fixture are unchanged.
 */
const blobGet = durableEnvelope(
  'blob.get',
  z.strictObject({
    digest: digestHex,
    kind: z.enum(['image', 'text']).optional(),
  }),
);

const blobGetResult = durableEnvelope(
  'blob.get.result',
  z.discriminatedUnion('mediaType', [
    z.strictObject({
      digest: digestHex,
      mediaType: blobMediaTypeSchema,
      width: z.int().min(1).max(16_384),
      height: z.int().min(1).max(16_384),
      contentBase64,
    }),
    z.strictObject({
      digest: digestHex,
      mediaType: z.literal('text/plain'),
      byteLength: z.int().min(1).max(MAX_BLOB_BYTES),
      contentText: utf8Bytes(1, MAX_BLOB_BYTES),
    }),
  ]),
);

const directRouteStatusGet = durableEnvelope('direct.route.status.get', z.strictObject({}));

const directRouteStatus = durableEnvelope(
  'direct.route.status',
  z.strictObject({
    ready: z.boolean(),
    model: z.string().min(1).max(128),
  }),
);

export const harnessSummarySchema = z.strictObject({
  harnessId: itemId,
  displayName: utf8Bytes(1, 64),
  availability: z.enum(['available', 'unavailable']),
  blocker: harnessBlockerCodeSchema.nullable(),
  verifiedVersion: z.string().min(1).max(64).nullable(),
  enforceableReadOnly: z.boolean(),
  isCustom: z.boolean(),
  /** True when the harness manifest declares a model CLI flag (Q2). */
  supportsModel: z.boolean(),
  /** True when the harness manifest declares an effort CLI flag (Q2). */
  supportsEffort: z.boolean(),
  /** API styles this harness can be pointed at via a custom endpoint (D2); empty = none. */
  customEndpointStyles: z.array(providerApiStyleSchema).max(2).default([]),
  models: z.array(harnessModelSchema).max(64).optional(),
});
export type HarnessSummary = z.infer<typeof harnessSummarySchema>;

export const pendingApprovalItemSchema = z.strictObject({
  requestId: itemId,
  turnId,
  toolCallId: z.string().min(1).max(128),
  toolKey: z.string().min(1).max(128),
  title: utf8Bytes(1, 256),
  toolKind: z.string().min(1).max(64),
});
export type PendingApprovalItem = z.infer<typeof pendingApprovalItemSchema>;

const harnessList = durableEnvelope('harness.list', z.strictObject({}));

const harnessListResult = durableEnvelope(
  'harness.list.result',
  z.strictObject({
    harnesses: z.array(harnessSummarySchema).max(64),
  }),
);

const harnessCustomUpsert = durableEnvelope('harness.custom.upsert', customAcpHarnessSchema);

const harnessSwitch = durableEnvelope(
  'harness.switch',
  z.strictObject({
    threadId,
    targetRoute: route,
    targetHarnessId: harnessIdOpt,
    budgetBytes: z.int().min(1024).max(64_000).optional(),
    replayMode: switchReplayModeSchema.optional(),
    budgetTokens: z.int().min(2_000).max(64_000).optional(),
    targetModelId: z.string().min(1).max(256).optional(),
    targetProviderId: providerIdOpt,
  }),
);

const harnessSwitched = durableEnvelope(
  'harness.switched',
  z.strictObject({
    threadId,
    packetId: itemId,
    digest: digestHex,
    prefixHash: digestHex,
    selectedCount: safeNonnegative,
    omittedCount: safeNonnegative,
    targetRoute: route,
    targetHarnessId: z.string().regex(IDENT_RE).nullable(),
    replayMode: switchReplayModeSchema.optional(),
    transitionKind: transitionKindSchema.optional(),
    strategy: HandoffRecordSchema.shape.strategy.optional(),
    estimatedTokens: safeNonnegative.optional(),
    tokensSaved: safeNonnegative.optional(),
    overflowTokens: safeNonnegative.optional(),
  }),
);

const threadWorktreeSet = durableEnvelope(
  'thread.worktree.set',
  z.strictObject({
    threadId,
    rootPath: utf8Bytes(1, 1024).refine(nonWhitespace, REFINE_MSG),
  }),
);

const threadWorktreeResult = durableEnvelope(
  'thread.worktree.result',
  z.strictObject({
    threadId,
    rootPath: utf8Bytes(1, 1024),
    envKind: z.enum(['windows', 'wsl']),
    distro: z.string().min(1).max(64).nullable(),
  }),
);

const approvalList = durableEnvelope('approval.list', z.strictObject({ threadId }));

const approvalListResult = durableEnvelope(
  'approval.list.result',
  z.strictObject({
    threadId,
    pending: z.array(pendingApprovalItemSchema).max(64),
  }),
);

const approvalRespond = durableEnvelope(
  'approval.respond',
  z.strictObject({
    threadId,
    requestId: itemId,
    decision: approvalDecisionSchema,
  }),
);

const approvalResolved = durableEnvelope(
  'approval.resolved',
  z.strictObject({
    threadId,
    requestId: itemId,
    decision: approvalDecisionSchema,
    applied: z.boolean(),
  }),
);

/**
 * @primitive REWIND_FILE_LIST_CAP (shared durable v1 bound)
 * @invariants Max entries per file list in `turn.rewind.result`; the schema and the engine's reply
 * builder both use this constant, so a producer that caps to it always encodes.
 * @consumers `turnRewindResult` schema, `DurableChatService` (`turn.rewind` handler)
 */
export const REWIND_FILE_LIST_CAP = 512;

/**
 * @primitive isRelativeWorktreePath (shared durable v1 predicate)
 * @invariants Exactly the `relativeWorktreePath` wire rules (1–1024 UTF-8 bytes, non-blank, no
 * leading `/` or `\`, no drive prefix, no `..` segment); lets producers drop invalid paths before
 * encoding instead of failing a reply after a side effect already happened.
 * @consumers `DurableChatService` (`turn.rewind` handler), `packages/shared/test/protocol.test.ts`
 */
export function isRelativeWorktreePath(p: string): boolean {
  return relativeWorktreePath.safeParse(p).success;
}

/** Worktree-relative path only; rejects leading `/` / `\`, drive prefixes (`C:`), and `..` segments. */
const relativeWorktreePath = utf8Bytes(1, 1024).refine(
  (p) =>
    nonWhitespace(p) &&
    !p.startsWith('/') &&
    !p.startsWith('\\') &&
    !/^[A-Za-z]:/.test(p) &&
    !p.split(/[\\/]/).includes('..'),
  REFINE_MSG,
);

/**
 * @primitive Rewind & mid-stream queue durable frames (`turn.rewind`, `turn.rewind.result`,
 * `queue.list`, `queue.cancel`, `queue.promote`, `queue.items`, push `queue.updated`)
 * @invariants Strict objects; ids are UUIDs except queue `itemId` (1–128 bytes, non-blank); file
 * lists are worktree-relative only and capped at `REWIND_FILE_LIST_CAP` with true totals in the
 * `*Count` fields; `scope` in the result reports what was restored (`'code'` today);
 * `queue.items.changed` is set on cancel/promote replies (false when nothing changed). Mirrored by
 * `validate_durable_request` in `src-tauri/src/protocol.rs` for the request kinds.
 * @consumers `DurableChatService`, `src-tauri/src/protocol.rs`, `src-tauri/src/supervisor.rs`,
 * `engine-ipc.ts`, `chat-session.ts`, `packages/shared/test/protocol.test.ts`
 */
const turnRewind = durableEnvelope(
  'turn.rewind',
  z.strictObject({
    threadId,
    turnId,
    scope: rewindScopeSchema.optional(),
  }),
);

const turnRewindResult = durableEnvelope(
  'turn.rewind.result',
  z.strictObject({
    threadId,
    turnId,
    rewound: z.boolean(),
    /**
     * Optional outcome: `completed` (everything restored), `partial` (some paths restored, others
     * skipped; retry resumes), `refused` (refused before any write, see `refusalReason`), `reset`
     * (an interrupted attempt was cleared without writing; files may be partly restored, so run a
     * fresh rewind) or `reset_failed` (clearing that attempt failed; nothing changed).
     */
    outcome: z.enum(['completed', 'partial', 'refused', 'reset', 'reset_failed']).optional(),
    /** Engine reason code when the rewind was refused before any write (`outcome: 'refused'`). */
    refusalReason: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,63}$/)
      .optional(),
    restoredFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    removedFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    skippedFiles: z.array(relativeWorktreePath).max(REWIND_FILE_LIST_CAP),
    /**
     * True totals. The lists above are capped at `REWIND_FILE_LIST_CAP` entries each so a large
     * rewind (files already rewritten on disk) still encodes; `truncated` flags a capped list.
     */
    restoredCount: safeNonnegative,
    removedCount: safeNonnegative,
    skippedCount: safeNonnegative,
    truncated: z.boolean(),
    scope: rewindScopeSchema,
    turnsIncluded: safeNonnegative,
  }),
);

const symbolRewindFailureSchema = z.enum([
  'no_checkpoint',
  'invalid_path',
  'file_missing',
  'file_changed',
  'unsupported_span',
  'symbol_not_in_checkpoint',
  'symbol_not_found',
  'symbol_ambiguous',
  'worktree_mismatch',
]);

const turnRewindSymbol = durableEnvelope(
  'turn.rewind.symbol',
  z.strictObject({
    threadId,
    turnId,
    filePath: relativeWorktreePath,
    symbolName: utf8Bytes(1, 256).refine(nonWhitespace, REFINE_MSG),
    kind: utf8Bytes(1, 64).refine(nonWhitespace, REFINE_MSG).optional(),
    /**
     * Absolute worktree the caller's diff was read from (1–4096 chars). It must identify the
     * checkpoint's root or a directory inside it, else the engine replies
     * `reason: 'worktree_mismatch'` before any write. Validation uses the root stored with the
     * checkpoint, not the thread's current binding, so the current root of a thread rebound since
     * the checkpoint was taken may get `worktree_mismatch`.
     */
    worktreePath: z.string().min(1).max(4096).refine(nonWhitespace, REFINE_MSG).optional(),
  }),
);

const turnRewindSymbolResult = durableEnvelope(
  'turn.rewind.symbol.result',
  z.strictObject({
    threadId,
    turnId,
    filePath: relativeWorktreePath,
    symbolName: utf8Bytes(1, 256).refine(nonWhitespace, REFINE_MSG),
    reverted: z.boolean(),
    startLine: safeNonnegative.optional(),
    endLine: safeNonnegative.optional(),
    unchanged: z.boolean().optional(),
    reason: symbolRewindFailureSchema.optional(),
  }),
);

const queueList = durableEnvelope('queue.list', z.strictObject({ threadId }));

const queueCancel = durableEnvelope(
  'queue.cancel',
  z.strictObject({
    threadId,
    itemId: utf8Bytes(1, 128).refine(nonWhitespace, REFINE_MSG),
  }),
);

const queuePromote = durableEnvelope(
  'queue.promote',
  z.strictObject({
    threadId,
    itemId: utf8Bytes(1, 128).refine(nonWhitespace, REFINE_MSG),
  }),
);

const queueItems = durableEnvelope(
  'queue.items',
  z.strictObject({
    threadId,
    items: z.array(queuedFollowUpItemSchema).max(64),
    /** Set on `queue.cancel` / `queue.promote` replies: false when the item was already gone. */
    changed: z.boolean().optional(),
  }),
);

const queueUpdated = durableEnvelope(
  'queue.updated',
  z.strictObject({
    threadId,
    items: z.array(queuedFollowUpItemSchema).max(64),
  }),
);

/** Max turn ids in `checkpoint.list.result` (newest kept when a thread has more). */
export const CHECKPOINT_TURN_LIST_CAP = 512;

/**
 * @primitive `checkpoint.list` -> `checkpoint.list.result` (durable v1 frames)
 * @invariants Lists the turn ids of `threadId` that have at least one captured pre-edit file
 * (so a rewind would restore something); UUIDs only, capped at `CHECKPOINT_TURN_LIST_CAP`, no
 * paths or file contents. Empty when the thread has no bound worktree.
 * @consumers `DurableChatService`, `src-tauri/src/protocol.rs`, `engine-ipc.ts`, `chat-session.ts`
 * (`checkpointTurnIds` → `<Timeline />` Rewind gate), `packages/shared/test/protocol.test.ts`
 */
const checkpointList = durableEnvelope('checkpoint.list', z.strictObject({ threadId }));

const checkpointListResult = durableEnvelope(
  'checkpoint.list.result',
  z.strictObject({
    threadId,
    turnIds: z.array(turnId).max(CHECKPOINT_TURN_LIST_CAP),
  }),
);

/**
 * @primitive Subagent orchestration durable frames (`subagent.update`, `subagent.list`,
 * `subagent.list.result`, `subagent.abort`, `subagent.abort.result`, `subagent.spawn`,
 * `subagent.spawn.result`)
 * @invariants
 * - `subagent.update` is an unsolicited push carrying the validated `SubagentRunState` for a
 *   parent `(threadId, turnId)`, relayed through `EnginePipeServer` and Rust `Supervisor`.
 * - `subagent.spawn` is authenticated strictly with a per-turn bridge `token` (16–128 bytes)
 *   minted by `DurableChatService` for the `--mcp-spawn-bridge` stdio server; `claimFilePaths`
 *   reuses `relativeWorktreePath` so absolute or escaping paths fail wire decoding.
 * - `subagent.list` and `subagent.abort` validate UUIDs and strict keys; mirrored by
 *   `validate_durable_request` in `src-tauri/src/protocol.rs`. The `subagent.spawn` payload is
 *   mirrored by `validate_subagent_spawn_payload`; the shell never forwards `subagent.spawn` from
 *   the webview (`WEBVIEW_FORBIDDEN_REQUEST_TYPES`, enforced in `Supervisor::request_frame`).
 * @consumers `DurableChatService`, `SubagentOrchestrator`, `mcp-spawn-bridge.ts`,
 * `EnginePipeServer`, `src-tauri/src/protocol.rs`, `src-tauri/src/supervisor.rs`
 */
const subagentRunId = utf8Bytes(1, 128).refine(nonWhitespace, REFINE_MSG);
const subagentBridgeToken = utf8Bytes(16, 128).refine(nonWhitespace, REFINE_MSG);

const subagentUpdate = durableEnvelope(
  'subagent.update',
  z.strictObject({
    threadId,
    turnId,
    run: subagentRunStateSchema,
  }),
);

const subagentList = durableEnvelope(
  'subagent.list',
  z.strictObject({
    threadId,
    turnId: turnId.optional(),
  }),
);

const subagentListResult = durableEnvelope(
  'subagent.list.result',
  z.strictObject({
    threadId,
    runs: z.array(subagentRunStateSchema).max(64),
  }),
);

const subagentAbort = durableEnvelope(
  'subagent.abort',
  z.strictObject({
    threadId,
    runId: subagentRunId,
  }),
);

const subagentAbortResult = durableEnvelope(
  'subagent.abort.result',
  z.strictObject({
    threadId,
    runId: subagentRunId,
    aborted: z.boolean(),
  }),
);

const subagentSpawn = durableEnvelope(
  'subagent.spawn',
  z.strictObject({
    token: subagentBridgeToken,
    profileId: utf8Bytes(1, 64).refine(nonWhitespace, REFINE_MSG),
    task: utf8Bytes(1, 16_384).refine(nonWhitespace, REFINE_MSG),
    stepLabels: z
      .array(utf8Bytes(1, 160).refine(nonWhitespace, REFINE_MSG))
      .min(1)
      .max(5)
      .optional(),
    claimFilePaths: z.array(relativeWorktreePath).max(64).optional(),
  }),
);

const subagentSpawnResult = durableEnvelope(
  'subagent.spawn.result',
  z.strictObject({
    ok: z.boolean(),
    runId: subagentRunId.optional(),
    status: z.enum(['completed', 'failed', 'cancelled', 'refused']),
    summary: z.string().max(1200),
    errorCode: utf8Bytes(1, 64).optional(),
    returnTokens: z.int().nonnegative().optional(),
  }),
);

/**
 * @primitive GenUI MCP bridge frames (`genui.bridge.call`, `genui.bridge.result`)
 * @invariants
 * - `genui.bridge.call` is issued only by the engine's `--mcp-spawn-bridge` stdio subprocess for
 *   the `ask_user_choice` / `request_user_form` / `render_diagram` MCP tools, authenticated with the
 *   same per-turn bridge `token` as `subagent.spawn` (16–128 bytes). `arguments` is the raw tool
 *   argument object (<= 256 KiB serialized); the engine normalizes it into a `UiMacro`.
 * - One call per pipe connection: closing the connection before the reply cancels the pending
 *   interaction (MCP `notifications/cancelled`, client timeout or bridge exit). Never fabricated.
 * - `genui.bridge.result` carries `answered` (validated user answer), `rendered` (Diagram),
 *   `cancelled` (turn abort / connection drop), `refused` (bad token, tool disabled, turn not
 *   ready) or `invalid` (unrepairable arguments).
 * - Webview-forbidden in `src-tauri/src/protocol.rs` (`WEBVIEW_FORBIDDEN_REQUEST_TYPES`).
 * @consumers `mcp-spawn-bridge.ts`, `DurableChatService`, `EnginePipeServer`,
 * `src-tauri/src/protocol.rs`
 */
export const GENUI_BRIDGE_TOOL_NAMES = [
  'ask_user_choice',
  'request_user_form',
  'render_diagram',
] as const;
const GENUI_BRIDGE_MAX_ARGUMENT_BYTES = 256 * 1024;

const genUiBridgeCall = durableEnvelope(
  'genui.bridge.call',
  z.strictObject({
    token: subagentBridgeToken,
    tool: z.enum(GENUI_BRIDGE_TOOL_NAMES),
    arguments: z.record(z.string(), z.unknown()).refine((value) => {
      try {
        const serialized = JSON.stringify(value);
        return (
          typeof serialized === 'string' &&
          new TextEncoder().encode(serialized).length <= GENUI_BRIDGE_MAX_ARGUMENT_BYTES
        );
      } catch {
        return false;
      }
    }, REFINE_MSG),
  }),
);

const genUiBridgeResult = durableEnvelope(
  'genui.bridge.result',
  z.strictObject({
    ok: z.boolean(),
    status: z.enum(['answered', 'rendered', 'cancelled', 'refused', 'invalid']),
    answer: z.record(z.string(), z.unknown()).optional(),
    errorCode: utf8Bytes(1, 64).optional(),
    summary: z.string().max(1200).optional(),
  }),
);

/**
 * @primitive Subagent orchestration settings durable frames (`subagents.settings.get`,
 * `subagents.settings.set`, `subagents.settings.result`)
 * @invariants Strict persistence envelopes for `SubagentOrchestrationSettings` backed by SQLite
 * migrations v25/v26 (`subagent_settings` + `subagent_profiles`). `isDefault: true` tells the shell
 * whether SQLite still holds uncustomized defaults so legacy localStorage values can migrate once.
 * @consumers `DurableChatService`, `SubagentOrchestrator`, `subagent-settings.ts`, `engine-ipc.ts`,
 * `src-tauri/src/protocol.rs`
 */
const subagentsSettingsGet = durableEnvelope('subagents.settings.get', z.strictObject({}));

const subagentsSettingsSet = durableEnvelope(
  'subagents.settings.set',
  z.strictObject({
    settings: subagentOrchestrationSettingsSchema,
  }),
);

const subagentsSettingsResult = durableEnvelope(
  'subagents.settings.result',
  z.strictObject({
    settings: subagentOrchestrationSettingsSchema,
    isDefault: z.boolean().optional(),
  }),
);

/**
 * @primitive User-initiated subagent dispatch frames (`subagent.dispatch`, `subagent.dispatch.result`)
 * @invariants
 * - Sent by the composer for `/spawn:<role> <prompt>` (parsed by `parseSpawnSlashCommand`). Unlike
 *   `subagent.spawn` (bridge-token only, webview-forbidden) it carries no token: the user is the
 *   caller. The engine refuses it with `subagents_disabled` unless `enableSubagents` (or the dev
 *   override) is on, refuses unknown profiles and profiles switched off (`profile_disabled`), and runs write roles only after the user approves
 *   in the thread. It returns as soon as the run started (`status: 'started'`); progress arrives
 *   as `subagent.update` pushes. Depth is 1: the child never receives the spawn bridge.
 * - Mirrored by `validate_durable_request` in `src-tauri/src/protocol.rs`.
 * @consumers Composer `/spawn:` dispatch (`engine-ipc.ts` `dispatchSubagent`), `DurableChatService`
 */
const subagentDispatch = durableEnvelope(
  'subagent.dispatch',
  z.strictObject({
    threadId,
    profileId: utf8Bytes(1, 64).refine(nonWhitespace, REFINE_MSG),
    task: utf8Bytes(1, 16_384).refine(nonWhitespace, REFINE_MSG),
  }),
);

const subagentDispatchResult = durableEnvelope(
  'subagent.dispatch.result',
  z.strictObject({
    threadId,
    ok: z.boolean(),
    status: z.enum(['started', 'refused']),
    runId: subagentRunId.optional(),
    errorCode: utf8Bytes(1, 64).optional(),
    summary: z.string().max(1200).optional(),
  }),
);

/**
 * @primitive Repo agent sync frames (`subagents.repoAgents.scan`, `subagents.repoAgents.scan.result`,
 * `subagents.repoAgents.import`)
 * @invariants
 * - `scan` runs only when the user clicks **Sync Repo Agents**; the engine resolves the workspace
 *   from `threadId`'s worktree binding (else its default root), never from a webview-supplied path.
 *   The result is a read-only preview (`RepoAgentImportCandidate[]` + per-file errors); nothing is
 *   saved until `import`.
 * - `import` carries the profiles the user kept, merged by `importRepoAgents` (same id replaces,
 *   new ids append, <= 16 total, spawning tools stripped) and persisted to SQLite; it replies with
 *   `subagents.settings.result`.
 * @consumers Settings › Orchestration & Subagents import preview, `DurableChatService`,
 *   `src-tauri/src/protocol.rs`
 */
const subagentsRepoAgentsScan = durableEnvelope(
  'subagents.repoAgents.scan',
  z.strictObject({
    threadId: threadId.optional(),
    includeForeign: z.boolean().optional(),
  }),
);

const subagentsRepoAgentsScanResult = durableEnvelope(
  'subagents.repoAgents.scan.result',
  z.strictObject({
    candidates: z.array(repoAgentImportCandidateSchema).max(320),
    errors: z.array(repoAgentScanErrorSchema).max(320),
    scannedDirs: z.array(utf8Bytes(1, 64)).max(8),
  }),
);

const subagentsRepoAgentsImport = durableEnvelope(
  'subagents.repoAgents.import',
  z.strictObject({
    profiles: z.array(subagentProfileSchema).min(1).max(16),
  }),
);

/**
 * @primitive Usage rail settings durable frames (`usage.settings.get`, `usage.settings.set`,
 * `usage.settings.result`)
 * @invariants Strict envelopes for `UsageRailSettings` (activity-rail usage meter order and
 * visibility) backed by SQLite migration v27 (`usage_rail_settings`). They carry preferences only,
 * never provider quota values. `isDefault: true` means nothing was ever saved.
 * @consumers `DurableChatService`, `UsageRailStore`, `usage-rail-settings.ts`, `engine-ipc.ts`,
 * `src-tauri/src/protocol.rs`
 */
const usageSettingsGet = durableEnvelope('usage.settings.get', z.strictObject({}));

const usageSettingsSet = durableEnvelope(
  'usage.settings.set',
  z.strictObject({
    settings: usageRailSettingsSchema,
  }),
);

const usageSettingsResult = durableEnvelope(
  'usage.settings.result',
  z.strictObject({
    settings: usageRailSettingsSchema,
    isDefault: z.boolean().optional(),
  }),
);

/**
 * @primitive Project settings durable frames (`project.settings.get`, `project.settings.set`,
 * `project.settings.result`)
 * @invariants Strict envelopes keyed by the workspace `rootPath` (the thread worktree root, verbatim)
 * carrying the per-project `AutoVerifyConfig`, backed by SQLite migration v30 (`project_settings`).
 * `isDefault: true` means nothing was ever saved for that root. Never carries secrets.
 * @consumers `DurableChatService`, `ProjectSettingsStore`, `packages/ui/src/lib/project-settings.ts`,
 * `src-tauri/src/protocol.rs`
 */
const projectRootPath = utf8Bytes(1, 1024).refine(nonWhitespace, REFINE_MSG);
const projectSettingsGet = durableEnvelope(
  'project.settings.get',
  z.strictObject({ rootPath: projectRootPath }),
);
const projectSettingsSet = durableEnvelope(
  'project.settings.set',
  z.strictObject({ rootPath: projectRootPath, autoVerify: AutoVerifyConfigSchema }),
);
const projectSettingsResult = durableEnvelope(
  'project.settings.result',
  z.strictObject({
    rootPath: projectRootPath,
    autoVerify: AutoVerifyConfigSchema,
    isDefault: z.boolean().optional(),
  }),
);

/** Every durable v1 request/reply frame, in fixture order. */
export const DURABLE_MESSAGE_TYPES = [
  'thread.create',
  'thread.open',
  'thread.send',
  'turn.stop',
  'turn.retry',
  'checklist.toggle',
  'turn.display.get',
  'thread.accepted',
  'thread.snapshot',
  'checklist.stale',
  'turn.display',
  'thread.archive',
  'thread.pin',
  'thread.list',
  'thread.filter.set',
  'thread.filter.get',
  'search.query',
  'message.parts.get',
  'attachment.read',
  'grant.issue',
  'grant.revoke',
  'checklist.get',
  'turn.split',
  'thread.list.result',
  'thread.filter.result',
  'search.result',
  'message.parts.result',
  'attachment.result',
  'checklist.result',
  'turn.split.result',
  'blob.put',
  'blob.put.result',
  'blob.get',
  'blob.get.result',
  'direct.route.status.get',
  'direct.route.status',
  'harness.list',
  'harness.list.result',
  'harness.custom.upsert',
  'harness.switch',
  'harness.switched',
  'thread.worktree.set',
  'thread.worktree.result',
  'approval.list',
  'approval.list.result',
  'approval.respond',
  'approval.resolved',
  'ui_spec_patch',
  'ui_interaction_submit',
  'ui_action_result',
  'turn.rewind',
  'turn.rewind.result',
  'turn.rewind.symbol',
  'turn.rewind.symbol.result',
  'queue.list',
  'queue.cancel',
  'queue.promote',
  'queue.items',
  'queue.updated',
  'checkpoint.list',
  'checkpoint.list.result',
  'subagent.update',
  'subagent.list',
  'subagent.list.result',
  'subagent.abort',
  'subagent.abort.result',
  'subagent.spawn',
  'subagent.spawn.result',
  'genui.bridge.call',
  'genui.bridge.result',
  'subagents.settings.get',
  'subagents.settings.set',
  'subagents.settings.result',
  'subagent.dispatch',
  'subagent.dispatch.result',
  'subagents.repoAgents.scan',
  'subagents.repoAgents.scan.result',
  'subagents.repoAgents.import',
  'usage.settings.get',
  'usage.settings.set',
  'usage.settings.result',
  'project.settings.get',
  'project.settings.set',
  'project.settings.result',
] as const;

/** Fixed, code-only error vocabulary; never carries paths, values or metadata. */
export const ERROR_CODES = [
  'malformed',
  'unsupported_version',
  'unsupported_inbound',
  'not_found',
  'thread_busy',
  'turn_not_running',
  'turn_not_retryable',
  'key_required',
  'journal_conflict',
  'worker_failed',
  'draining',
  'harness_unavailable',
  'read_only_unenforceable',
  'invalid_worktree',
  /** An extension `input.receive` hook blocked the prompt; no turn was started. */
  'prompt_blocked',
] as const;

const uiSpecPatch = durableEnvelope('ui_spec_patch', UiSpecPatchWirePayloadSchema);
const uiInteractionSubmit = durableEnvelope('ui_interaction_submit', UiInteractionSubmitSchema);
const uiActionResult = durableEnvelope('ui_action_result', UiActionResultWirePayloadSchema);

/** Zod schema discriminated by `type` for every durable frame. */
export const durableMessageSchema = z.discriminatedUnion('type', [
  threadCreate,
  threadOpen,
  threadSend,
  turnStop,
  turnRetry,
  checklistToggle,
  turnDisplayGet,
  threadAccepted,
  threadSnapshot,
  checklistStale,
  turnDisplay,
  threadArchive,
  threadPin,
  threadList,
  threadFilterSet,
  threadFilterGet,
  searchQuery,
  messagePartsGet,
  attachmentRead,
  grantIssue,
  grantRevoke,
  checklistGet,
  turnSplit,
  threadListResult,
  threadFilterResult,
  searchResult,
  messagePartsResult,
  attachmentResult,
  checklistResult,
  turnSplitResult,
  blobPut,
  blobPutResult,
  blobGet,
  blobGetResult,
  directRouteStatusGet,
  directRouteStatus,
  harnessList,
  harnessListResult,
  harnessCustomUpsert,
  harnessSwitch,
  harnessSwitched,
  threadWorktreeSet,
  threadWorktreeResult,
  approvalList,
  approvalListResult,
  approvalRespond,
  approvalResolved,
  uiSpecPatch,
  uiInteractionSubmit,
  uiActionResult,
  turnRewind,
  turnRewindResult,
  turnRewindSymbol,
  turnRewindSymbolResult,
  queueList,
  queueCancel,
  queuePromote,
  queueItems,
  queueUpdated,
  checkpointList,
  checkpointListResult,
  subagentUpdate,
  subagentList,
  subagentListResult,
  subagentAbort,
  subagentAbortResult,
  subagentSpawn,
  subagentSpawnResult,
  genUiBridgeCall,
  genUiBridgeResult,
  subagentsSettingsGet,
  subagentsSettingsSet,
  subagentsSettingsResult,
  subagentDispatch,
  subagentDispatchResult,
  subagentsRepoAgentsScan,
  subagentsRepoAgentsScanResult,
  subagentsRepoAgentsImport,
  usageSettingsGet,
  usageSettingsSet,
  usageSettingsResult,
  projectSettingsGet,
  projectSettingsSet,
  projectSettingsResult,
]);

export type DurableMessage = z.infer<typeof durableMessageSchema>;

/** Parse and fully validate one durable v1 frame. Fixed diagnostics only. */
export function decodeDurableMessage(raw: unknown): DurableMessage {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw fixedMalformed();
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw fixedMalformed();
  }
  const version = 'v' in value ? value.v : undefined;
  if (typeof version === 'number' && Number.isInteger(version) && version !== WIRE_VERSION) {
    returnUnsupported();
  }
  const result = durableMessageSchema.safeParse(value);
  if (!result.success) {
    throw fixedMalformed();
  }
  return result.data;
}

function returnUnsupported(): never {
  throw new ProtocolError('unsupported_version', 'unsupported protocol version');
}

/** Serialize a validated durable frame. */
export function encodeDurableMessage(message: DurableMessage): string {
  return JSON.stringify(decodeDurableMessage(message));
}

// Test-facing aliases used by the committed S2.10 contract test.
export const decodeMessage = decodeDurableMessage;
export const encodeMessage = encodeDurableMessage;
