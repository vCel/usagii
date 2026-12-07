import { z } from 'zod';
import {
  appearanceSettingsSchema,
  appearanceStateSchema,
  importedThemeIdSchema,
  themeImportFilePayloadSchema,
  themeScanEntrySchema,
  themeSnapshotSchema,
} from './appearance';
import { ContextTokenBreakdownSchema, HandoffRecordSchema } from './context';
import { CONTEXT_MESSAGE_TYPES, contextMessageSchema } from './context-protocol';
import { ProtocolError } from './errors';
import { queuedFollowUpItemSchema } from './extensions';
import { UiActionResultAgentEventSchema, UiSpecPatchAgentEventSchema } from './generative-ui';
import { M4_MESSAGE_TYPES, m4MessageSchema } from './m4-protocol';
import { M6_MESSAGE_TYPES, m6MessageSchema } from './m6-protocol';
import { M7_MESSAGE_TYPES, m7MessageSchema } from './m7-protocol';
import { M8_MESSAGE_TYPES, m8MessageSchema } from './m8-protocol';
import { M9_MESSAGE_TYPES, m9MessageSchema } from './m9-protocol';
import { M10_MESSAGE_TYPES, m10MessageSchema } from './m10-protocol';
import {
  APPROVAL_MODES,
  type ApprovalMode,
  approvalModeSchema,
  SANDBOX_POLICIES,
  type SandboxPolicy,
  SEND_QUEUE_MODES,
  type SendQueueMode,
  sandboxPolicySchema,
  sendQueueModeSchema,
} from './model-controls';
import { BROWSER_TABS_MESSAGE_TYPES, browserTabsMessageSchema } from './preview-tabs';
import { OPTIONAL_TOOLS_MESSAGE_TYPES, optionalToolsMessageSchema } from './tools';
import {
  DURABLE_MESSAGE_TYPES,
  durableMessageSchema,
  type ThreadDiffStats,
  type ThreadReviewStatus,
  threadDiffStatsSchema,
  threadReviewStatusSchema,
} from './turn-protocol';

/**
 * @primitive Durable `thread.send` per-turn control enums (re-exported from `model-controls.ts`)
 * @invariants
 * - Re-export only the shared Zod schemas/types; `protocol.ts` never duplicates or redefines the enum values.
 * - `sendQueueModeSchema`, `sandboxPolicySchema` and `approvalModeSchema` back the optional `thread.send` fields declared in `turn-protocol.ts`; strict enums reject unknown values.
 * @consumers `DurableChatService`, `TurnQueue`, `<Composer />`, `SubagentOrchestrator`, `packages/shared/test/protocol.test.ts`
 */
export {
  APPROVAL_MODES,
  type ApprovalMode,
  approvalModeSchema,
  SANDBOX_POLICIES,
  type SandboxPolicy,
  SEND_QUEUE_MODES,
  type SendQueueMode,
  sandboxPolicySchema,
  sendQueueModeSchema,
  type ThreadDiffStats,
  type ThreadReviewStatus,
  threadDiffStatsSchema,
  threadReviewStatusSchema,
};

/** Current wire version. Any other integer `v` is rejected as unsupported_version. */
export const PROTOCOL_VERSION = 1;

const messageId = z.string().min(1).max(64);
const streamId = z.string().min(1).max(64);

// Strict objects everywhere: unknown keys (e.g. a smuggled apiKey) are rejected at runtime.
function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: messageId,
    type: z.literal(type),
    payload,
  });
}

/** Runtime schema for every v1 message, discriminated by `type`. */
export const messageSchema = z.discriminatedUnion('type', [
  envelope('hello', z.strictObject({ client: z.literal('shell') })),
  envelope(
    'hello.ack',
    z.strictObject({
      engineVersion: z.string().min(1).max(32),
      pid: z.int().positive(),
      buildStamp: z.string().optional(),
    }),
  ),
  envelope('engine.status.get', z.strictObject({})),
  envelope(
    'engine.status',
    z.strictObject({
      state: z.enum(['running', 'draining']),
      activeStreams: z.int().nonnegative(),
    }),
  ),
  envelope('engine.quit', z.strictObject({ drainTimeoutMs: z.int().min(0).max(30_000) })),
  envelope(
    'stream.start',
    z.strictObject({
      streamId,
      seed: z.int().min(0).max(0xffff_ffff),
      tokensPerSecond: z.number().positive().max(10_000),
      maxTokens: z.int().min(1).max(1_000_000),
    }),
  ),
  envelope('stream.stop', z.strictObject({ streamId })),
  envelope('abort.all', z.strictObject({})),
  envelope(
    'stream.token',
    z.strictObject({ streamId, seq: z.int().nonnegative(), text: z.string().max(256) }),
  ),
  envelope(
    'stream.settled',
    z.strictObject({
      streamId,
      reason: z.enum(['completed', 'stopped', 'aborted']),
      usage: z.strictObject({ outputTokens: z.int().nonnegative() }),
    }),
  ),
  envelope(
    'error',
    z.strictObject({ code: z.string().min(1).max(64), message: z.string().max(1024) }),
  ),
  envelope('appearance.state.get', z.strictObject({})),
  envelope('appearance.state', appearanceStateSchema),
  envelope('appearance.settings.update', z.strictObject({ settings: appearanceSettingsSchema })),
  envelope('theme.scan', z.strictObject({})),
  envelope(
    'theme.scan.result',
    z.strictObject({ entries: z.array(themeScanEntrySchema).max(2048) }),
  ),
  envelope('theme.import.file', themeImportFilePayloadSchema),
  envelope('theme.import.result', z.strictObject({ theme: themeSnapshotSchema })),
  envelope('theme.delete', z.strictObject({ themeId: importedThemeIdSchema })),
  ...durableMessageSchema.options,
  ...m4MessageSchema.options,
  ...m6MessageSchema.options,
  ...m7MessageSchema.options,
  ...m8MessageSchema.options,
  ...m9MessageSchema.options,
  ...m10MessageSchema.options,
  ...browserTabsMessageSchema.options,
  ...contextMessageSchema.options,
  ...optionalToolsMessageSchema.options,
]);

/** A validated v1 message. */
export type Message = z.infer<typeof messageSchema>;

/** The `type` discriminator of a message. */
export type MessageType = Message['type'];

/** Every v1 message type; must equal the compat fixture and src-tauri/src/protocol.rs. */
export const MESSAGE_TYPES: readonly MessageType[] = [
  'hello',
  'hello.ack',
  'engine.status.get',
  'engine.status',
  'engine.quit',
  'stream.start',
  'stream.stop',
  'abort.all',
  'stream.token',
  'stream.settled',
  'error',
  'appearance.state.get',
  'appearance.state',
  'appearance.settings.update',
  'theme.scan',
  'theme.scan.result',
  'theme.import.file',
  'theme.import.result',
  'theme.delete',
  ...DURABLE_MESSAGE_TYPES,
  ...M4_MESSAGE_TYPES,
  ...M6_MESSAGE_TYPES,
  ...M7_MESSAGE_TYPES,
  ...M8_MESSAGE_TYPES,
  ...M9_MESSAGE_TYPES,
  ...M10_MESSAGE_TYPES,
  ...BROWSER_TABS_MESSAGE_TYPES,
  ...CONTEXT_MESSAGE_TYPES,
  ...OPTIONAL_TOOLS_MESSAGE_TYPES,
];

/** Parses (if a string) and validates one wire message. Throws ProtocolError on rejection. */
export function decodeMessage(raw: unknown): Message {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new ProtocolError('malformed', 'message is not valid JSON');
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProtocolError('malformed', 'message must be a JSON object');
  }
  const version = 'v' in value ? value.v : undefined;
  if (typeof version === 'number' && Number.isInteger(version) && version !== PROTOCOL_VERSION) {
    throw new ProtocolError('unsupported_version', 'unsupported protocol version');
  }
  const result = messageSchema.safeParse(value);
  if (!result.success) {
    // Fixed diagnostics only: never echo keys, values or provider metadata.
    throw new ProtocolError('malformed', 'malformed message');
  }
  return result.data;
}

/** Validates a message and serializes it for the wire. Throws ProtocolError if invalid. */
export function encodeMessage(message: Message): string {
  return JSON.stringify(decodeMessage(message));
}

/**
 * @primitive AgentEvent & agentEventSchema
 * @invariants
 * - Versioned discriminated union (`kind`) normalizing downstream execution events.
 * - Strict objects everywhere: never carries raw secret values or unvalidated keys.
 * - Unknown versions or malformed event payloads are rejected explicitly by Zod parsing.
 * - `turn_steered` reports steer notes injected at a tool boundary of the active turn (never a new
 *   turn, never the static system prefix); `turn_queued_updated` mirrors every buffered
 *   steer/queue mutation with its `reason` and the strict `QueuedFollowUpItem[]` snapshot.
 * @consumers Tauri Rust shell, Bun Engine 16ms IPC batcher, SolidJS UI stores, `TurnQueueController`
 */
export const AGENT_EVENT_VERSION = 1 as const;

const nonEmptyId = z.string().min(1).max(128);

/**
 * @primitive InlineQuestionBlock & InlineUiBlock
 * @invariants
 * - Strict Zod discriminated union (`kind: 'inline_question'`) for structured clarification prompts rendered via `<InlineBlockHost />`.
 * - Bounded option count (`<= 12`) and prompt length (`<= 2048`), with optional free-text fallback.
 * @consumers InlineBlockRegistry, `<InlineQuestionCard />`, `agentEventSchema`, `DurableChatService`
 */
export const inlineQuestionOptionSchema = z.strictObject({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(160),
  description: z.string().max(400).optional(),
});
export type InlineQuestionOption = z.infer<typeof inlineQuestionOptionSchema>;

export const inlineQuestionBlockSchema = z.strictObject({
  kind: z.literal('inline_question'),
  questionId: z.string().min(1).max(128),
  prompt: z.string().min(1).max(2048),
  options: z.array(inlineQuestionOptionSchema).max(12),
  allowFreeText: z.boolean().default(true),
});
export type InlineQuestionBlock = z.infer<typeof inlineQuestionBlockSchema>;

export const inlineUiBlockSchema = z.discriminatedUnion('kind', [inlineQuestionBlockSchema]);
export type InlineUiBlock = z.infer<typeof inlineUiBlockSchema>;

/** Normalized downstream execution event union. */
export const agentEventSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('token_delta'),
    turnId: nonEmptyId,
    seq: z.int().nonnegative(),
    channel: z.enum(['text', 'reasoning']).default('text'),
    text: z.string().max(4096),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('tool_call'),
    turnId: nonEmptyId,
    callId: nonEmptyId,
    toolName: z.string().min(1).max(128),
    inputSummary: z.string().max(4096),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('tool_result'),
    turnId: nonEmptyId,
    callId: nonEmptyId,
    toolName: z.string().min(1).max(128),
    ok: z.boolean(),
    outputSummary: z.string().max(8192),
    resourceUri: z.string().max(512).optional(),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('file_diff'),
    turnId: nonEmptyId,
    filePath: z.string().min(1).max(1024),
    additions: z.int().nonnegative(),
    deletions: z.int().nonnegative(),
    patch: z.string().max(65536),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('subagent_update'),
    turnId: nonEmptyId,
    runId: nonEmptyId,
    profileId: nonEmptyId,
    currentStep: z.int().min(1).max(5),
    totalSteps: z.int().min(1).max(5),
    status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
    summary: z.string().max(1200).optional(),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('status_change'),
    turnId: nonEmptyId,
    status: z.enum(['queued', 'running', 'waiting_approval', 'completed', 'stopped', 'failed']),
    detail: z.string().max(512).optional(),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('error'),
    turnId: nonEmptyId.optional(),
    code: z.string().min(1).max(64),
    message: z.string().max(1024),
    recoverable: z.boolean().default(false),
  }),
  UiSpecPatchAgentEventSchema,
  UiActionResultAgentEventSchema,
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('context_handoff'),
    turnId: nonEmptyId,
    handoff: HandoffRecordSchema,
    tokens: ContextTokenBreakdownSchema,
    overflowTokens: z.int().nonnegative().optional(),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('context_compacted'),
    turnId: nonEmptyId,
    threadId: nonEmptyId,
    tokens: ContextTokenBreakdownSchema,
    sourceTokens: z.int().nonnegative(),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('turn_steered'),
    turnId: nonEmptyId,
    threadId: nonEmptyId,
    /** Buffered steer item ids injected at this boundary, FIFO order. */
    itemIds: z.array(nonEmptyId).min(1).max(32),
    /** Tool call whose boundary carried the injection (absent for adapters that do not report one). */
    toolCallId: nonEmptyId.optional(),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('turn_queued_updated'),
    threadId: nonEmptyId,
    turnId: nonEmptyId.optional(),
    reason: z.enum([
      'enqueued',
      'promoted',
      'cancelled',
      'steered',
      'dispatched',
      'requeued',
      'cleared',
      'restored',
    ]),
    items: z.array(queuedFollowUpItemSchema).max(32),
  }),
  z.strictObject({
    v: z.literal(AGENT_EVENT_VERSION),
    kind: z.literal('inline_question'),
    turnId: nonEmptyId,
    questionId: nonEmptyId,
    prompt: z.string().min(1).max(2048),
    options: z.array(inlineQuestionOptionSchema).max(12),
    allowFreeText: z.boolean().default(true),
  }),
]);

/** Normalized downstream execution event union. */
export type AgentEvent = z.infer<typeof agentEventSchema>;
