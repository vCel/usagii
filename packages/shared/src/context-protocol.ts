import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

const msgId = z.string().min(1).max(64);
const threadId = z.string().regex(UUID_RE);
const safeNonnegative = z.int().nonnegative();
const route = z.enum(['fake', 'openrouter', 'acp']);

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: msgId,
    type: z.literal(type),
    payload,
  });
}

export const switchReplayModeSchema = z.enum(['lean', 'full']);
export type SwitchReplayMode = z.infer<typeof switchReplayModeSchema>;

export const transitionKindSchema = z.enum(['same_model', 'same_provider', 'cross_provider']);
export type TransitionKind = z.infer<typeof transitionKindSchema>;

export const compactionModelSchema = z.union([
  z.literal('auto'),
  z.literal('off'),
  z.strictObject({
    providerId: z.string().min(1).max(64),
    modelId: z.string().min(1).max(256),
  }),
]);
export type CompactionModelSetting = z.infer<typeof compactionModelSchema>;

export const contextSettingsSchema = z.strictObject({
  switchReplayMode: switchReplayModeSchema,
  switchBudgetTokens: z.int().min(2_000).max(64_000),
  compactionThresholdTokens: z.int().min(10_000).max(250_000),
  autoCompactThreshold: z.number().gt(0).lte(1).optional(),
  compactionModel: compactionModelSchema.default('auto'),
});
export type ContextSettings = z.infer<typeof contextSettingsSchema>;

export const DEFAULT_CONTEXT_SETTINGS: ContextSettings = {
  switchReplayMode: 'lean',
  switchBudgetTokens: 12_000,
  compactionThresholdTokens: 45_000,
  compactionModel: 'off',
};

export const contextCacheNamespaceStatsSchema = z.strictObject({
  namespace: z.string().min(1).max(64),
  entries: safeNonnegative,
  tokensSaved: safeNonnegative,
});
export type ContextCacheNamespaceStats = z.infer<typeof contextCacheNamespaceStatsSchema>;

export const contextStatsSchema = z.strictObject({
  totalEntries: safeNonnegative,
  totalTokensSaved: safeNonnegative,
  compactionCheckpoints: safeNonnegative,
  byNamespace: z.array(contextCacheNamespaceStatsSchema).max(32),
});
export type ContextStats = z.infer<typeof contextStatsSchema>;

export const switchPreflightSchema = z.strictObject({
  threadId,
  transitionKind: transitionKindSchema,
  mode: switchReplayModeSchema,
  budgetTokens: z.int().min(2_000).max(64_000),
  estimatedReplayTokens: safeNonnegative,
  overflowTokens: safeNonnegative.optional(),
  rawHistoryTokens: safeNonnegative,
  tokensSavedEstimate: safeNonnegative,
  hasCompactionCheckpoint: z.boolean(),
  uncompactedTokens: safeNonnegative,
  canCompactNow: z.boolean(),
  astFileCount: safeNonnegative,
});
export type SwitchPreflight = z.infer<typeof switchPreflightSchema>;

export const CONTEXT_MESSAGE_TYPES = [
  'context.settings.get',
  'context.settings.update',
  'context.settings',
  'context.stats.get',
  'context.stats',
  'context.cache.clear',
  'context.switch.preflight',
  'context.switch.preflight.result',
  'context.compact.run',
  'context.compact.result',
] as const;

export const contextMessageSchema = z.discriminatedUnion('type', [
  envelope('context.settings.get', z.strictObject({})),
  envelope('context.settings.update', z.strictObject({ settings: contextSettingsSchema })),
  envelope('context.settings', z.strictObject({ settings: contextSettingsSchema })),
  envelope('context.stats.get', z.strictObject({})),
  envelope('context.stats', contextStatsSchema),
  envelope(
    'context.cache.clear',
    z.strictObject({ namespace: z.string().min(1).max(64).optional() }),
  ),
  envelope(
    'context.switch.preflight',
    z.strictObject({
      threadId,
      targetRoute: route,
      targetHarnessId: z.string().regex(IDENT_RE).nullable(),
      targetModelId: z.string().min(1).max(256).optional(),
      targetProviderId: z.string().regex(IDENT_RE).optional(),
      replayMode: switchReplayModeSchema.optional(),
    }),
  ),
  envelope('context.switch.preflight.result', switchPreflightSchema),
  envelope('context.compact.run', z.strictObject({ threadId })),
  envelope(
    'context.compact.result',
    z.strictObject({
      threadId,
      compacted: z.boolean(),
      checkpointId: z.string().regex(ID_RE).nullable(),
      summaryTokens: safeNonnegative,
      sourceTokens: safeNonnegative,
      reason: z.string().min(1).max(128).optional(),
    }),
  ),
]);
export type ContextMessage = z.infer<typeof contextMessageSchema>;
