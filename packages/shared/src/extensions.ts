import { z } from 'zod';

/**
 * @primitive PluginManifestSchema & ModManifestSchema
 * @invariants
 * - Enforces `MOD_API_VERSION = 1` across plugin and mod manifests.
 * - Plugins declare an explicit `scope` and `permissions` allowlist; mods require explicit `disclaimerAcknowledged`.
 * @consumers ExtensionHost, WorkerSandbox, ErrorBoundaryCard
 */

export const MOD_API_VERSION = 1 as const;

export const pluginScopeSchema = z.enum(['global', 'workspace']);
export type PluginScope = z.infer<typeof pluginScopeSchema>;

export const pluginPermissionSchema = z.enum([
  'ui.right_pane',
  'ui.bottom_pane',
  'ui.drawer',
  'ui.modal',
  'ui.inline_block',
  'ui.mention',
  'mcp.tools',
  'workspace.read',
  'workspace.write',
]);
export type PluginPermission = z.infer<typeof pluginPermissionSchema>;

export const pluginManifestSchema = z.strictObject({
  apiVersion: z.literal(MOD_API_VERSION),
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(32),
  scope: pluginScopeSchema,
  permissions: z.array(pluginPermissionSchema).max(32),
  entry: z.string().min(1).max(256),
});

export type PluginManifest = z.infer<typeof pluginManifestSchema>;

export const modManifestSchema = z.strictObject({
  apiVersion: z.literal(MOD_API_VERSION),
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  version: z.string().min(1).max(32),
  overrides: z.array(z.string().min(1).max(128)).min(1).max(64),
  entry: z.string().min(1).max(256),
  disclaimerAcknowledged: z.boolean(),
});

export type ModManifest = z.infer<typeof modManifestSchema>;

export const extensionInterceptPointSchema = z.enum(['input.receive', 'tool.call']);
export type ExtensionInterceptPoint = z.infer<typeof extensionInterceptPointSchema>;

export const extensionContextBlockSchema = z.strictObject({
  label: z.string().min(1).max(120),
  text: z.string().min(1).max(16_384),
  sourcePluginId: z.string().min(1).max(128).optional(),
});
export type ExtensionContextBlock = z.infer<typeof extensionContextBlockSchema>;

/** Upper bound for a prompt rewritten by an `input.receive` hook. */
export const MAX_INTERCEPT_PROMPT_CHARS = 131_072;
/** Upper bound for the JSON-serialized `arguments` of a `tool.call` intercept payload. */
export const MAX_INTERCEPT_TOOL_ARGS_BYTES = 262_144;

export const promptInterceptPayloadSchema = z.strictObject({
  text: z.string().min(1).max(MAX_INTERCEPT_PROMPT_CHARS),
  context: z.array(extensionContextBlockSchema).max(16).optional(),
});
export type PromptInterceptPayload = z.infer<typeof promptInterceptPayloadSchema>;

function serializedSizeWithin(value: unknown, maxBytes: number): boolean {
  try {
    const json = JSON.stringify(value);
    return json !== undefined && new TextEncoder().encode(json).byteLength <= maxBytes;
  } catch {
    // Cycles / BigInt are not valid tool arguments.
    return false;
  }
}

export const toolCallInterceptPayloadSchema = z.strictObject({
  callId: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  arguments: z
    .record(z.string(), z.unknown())
    .refine((args) => serializedSizeWithin(args, MAX_INTERCEPT_TOOL_ARGS_BYTES), {
      message: `tool arguments must be JSON-serializable and <= ${String(MAX_INTERCEPT_TOOL_ARGS_BYTES)} bytes`,
    }),
});
export type ToolCallInterceptPayload = z.infer<typeof toolCallInterceptPayloadSchema>;

export const extensionHookDecisionSchema = z.discriminatedUnion('decision', [
  z.strictObject({ decision: z.literal('continue') }),
  z.strictObject({
    decision: z.literal('replace'),
    payload: z.record(z.string(), z.unknown()),
  }),
  z.strictObject({
    decision: z.literal('block'),
    reason: z.string().min(1).max(1024),
    answer: z.string().max(16_384).optional(),
  }),
]);
export type ExtensionHookDecision = z.infer<typeof extensionHookDecisionSchema>;

export const queuedFollowUpStatusSchema = z.enum([
  'queued',
  'steer_queued',
  'steer_accepted',
  'consumed',
  'cancelled',
]);
export type QueuedFollowUpStatus = z.infer<typeof queuedFollowUpStatusSchema>;

export const queuedFollowUpItemSchema = z.strictObject({
  id: z.string().min(1),
  threadId: z.string().min(1),
  prompt: z.string().min(1),
  mode: z.enum(['steer', 'queue']),
  status: queuedFollowUpStatusSchema,
  createdAt: z.number(),
});
export type QueuedFollowUpItem = z.infer<typeof queuedFollowUpItemSchema>;

export const rewindScopeSchema = z.enum(['code', 'conversation', 'both']);
export type RewindScope = z.infer<typeof rewindScopeSchema>;
