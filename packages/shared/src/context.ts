import { z } from 'zod';

const id = z.string().min(1).max(128);
const tokens = z.number().int().nonnegative();

/** @primitive ContextPinSchema
 * @invariants Pins reference durable data and are independent of the active prompt window.
 * Supports both durable pin categories (`plan` | `user` | `file` | `symbol` | `message`).
 * @consumers ContextStore, HandoffCompiler, BackgroundCompactor
 */
export const ContextPinKindSchema = z.enum(['plan', 'user', 'file', 'symbol', 'message']);
export type ContextPinKind = z.infer<typeof ContextPinKindSchema>;

export const ContextPinSchema = z.strictObject({
  id,
  threadId: id,
  kind: ContextPinKindSchema,
  pinKind: z.enum(['plan', 'user', 'file', 'symbol']).optional(),
  target: z.string().min(1),
  tokenCount: tokens,
  createdAt: z.number().int().nonnegative(),
});

/** @primitive TaskProgressRunSnapshotSchema
 * @invariants Captures live incomplete `1/5 -> 5/5` task/subagent progress roadmaps verbatim in snapshots until completed.
 * @consumers SemanticSnapshotBuilder, BackgroundCompactor, SubagentOrchestrator, Context Inspector
 */
export const TaskProgressRunSnapshotSchema = z.strictObject({
  id,
  label: z.string().min(1).max(160),
  currentStep: z.int().min(1).max(20),
  totalSteps: z.int().min(1).max(20),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  nextStepLabel: z.string().max(160).optional(),
  summary: z.string().max(400).optional(),
});
export type TaskProgressRunSnapshot = z.infer<typeof TaskProgressRunSnapshotSchema>;

/** @primitive SemanticSnapshotSchema
 * @invariants The engine measures the serialized snapshot with gpt-tokenizer before persistence.
 * @consumers HandoffCompiler, BackgroundCompactor, Context Inspector
 */
export const SemanticSnapshotSchema = z.strictObject({
  threadId: id,
  turnId: id,
  branch: z.string(),
  gitDiffSummary: z.string(),
  workingSetSymbols: z.array(z.string()),
  checklistSummary: z.string(),
  taskProgressRuns: z.array(TaskProgressRunSnapshotSchema).max(16).optional(),
  lastError: z.string().optional(),
  doNotRetry: z.array(z.string().min(1).max(240)).max(3).optional(),
  pinnedItems: z.array(ContextPinSchema),
  totalTokens: tokens.max(1_999),
});

/** @primitive HandoffRecordSchema
 * @invariants Records carry route identity and counts, never prompt or tool output.
 * @consumers DurableChatService, EventStore, Context Inspector
 */
export const HandoffRecordSchema = z.strictObject({
  id,
  threadId: id,
  fromHarness: id.nullable(),
  fromModel: id.nullable(),
  toHarness: id.nullable(),
  toModel: id.nullable(),
  strategy: z.enum(['cache-prefix-reuse', 'lean-snapshot-replay', 'warm-session-delta']),
  snapshotTokens: tokens,
  savedTokensEstimate: tokens,
  createdAt: z.number().int().nonnegative(),
});

/** @primitive ContextTokenBreakdownSchema
 * @invariants Counts are nonnegative category counts, independent of provider billing.
 * @consumers AgentEvent, Context Inspector / X-Ray
 */
export const ContextTokenBreakdownSchema = z.strictObject({
  system: tokens,
  pinned: tokens,
  tools: tokens,
  history: tokens,
});

export type ContextPin = z.infer<typeof ContextPinSchema>;
export type SemanticSnapshot = z.infer<typeof SemanticSnapshotSchema>;
export type HandoffRecord = z.infer<typeof HandoffRecordSchema>;
export type ContextTokenBreakdown = z.infer<typeof ContextTokenBreakdownSchema>;
