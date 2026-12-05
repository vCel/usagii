import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ENV_VAR_RE = /^[A-Z_][A-Z0-9_]{0,127}$/;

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

export const permissionPresetSchema = z.enum(['read_only', 'ask', 'allow_scoped', 'full_access']);
export type PermissionPreset = z.infer<typeof permissionPresetSchema>;

export const computerUseCapabilitySchema = z.enum(['browser', 'screenshots', 'native_input']);
export type ComputerUseCapability = z.infer<typeof computerUseCapabilitySchema>;

export const computerUseActionKindSchema = z.enum(['click', 'type', 'scroll', 'hotkey']);
export type ComputerUseActionKind = z.infer<typeof computerUseActionKindSchema>;

export const computerUseGrantSchema = z.strictObject({
  grantId: z.string().regex(ID_RE),
  principalId: z.string().regex(ID_RE),
  capability: computerUseCapabilitySchema,
  windowId: safeStr(128),
  allowedActions: z.array(computerUseActionKindSchema).min(1).max(4),
  active: z.boolean(),
  updatedAt: z.int().nonnegative(),
});
export type ComputerUseGrant = z.infer<typeof computerUseGrantSchema>;

export const computerUseLeaseStatusSchema = z.enum(['preview', 'executed', 'aborted', 'denied']);
export type ComputerUseLeaseStatus = z.infer<typeof computerUseLeaseStatusSchema>;

export const computerUseLeaseSchema = z.strictObject({
  leaseId: z.string().regex(ID_RE),
  grantId: z.string().regex(ID_RE),
  windowId: safeStr(128),
  actionKind: computerUseActionKindSchema,
  previewDigest: z.string().regex(SHA256_RE),
  status: computerUseLeaseStatusSchema,
  blocker: safeStr(128).nullable(),
  expiresAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type ComputerUseLease = z.infer<typeof computerUseLeaseSchema>;

export const vaultConsumerKindSchema = z.enum(['mcp_server', 'plugin_tool', 'child_process']);
export type VaultConsumerKind = z.infer<typeof vaultConsumerKindSchema>;

export const vaultHandleStatusSchema = z.enum(['pending', 'consumed', 'revoked', 'expired']);
export type VaultHandleStatus = z.infer<typeof vaultHandleStatusSchema>;

/** Metadata-only one-use vault handle record; plaintext values are never representable here. */
export const vaultHandleRecordSchema = z.strictObject({
  handleId: z.string().regex(ID_RE),
  label: safeStr(128),
  purpose: safeStr(512),
  consumerId: z.string().regex(ID_RE),
  consumerKind: vaultConsumerKindSchema,
  envVarName: z.string().regex(ENV_VAR_RE),
  targetEnv: z.enum(['windows', 'wsl']),
  disableRawRecording: z.literal(true),
  status: vaultHandleStatusSchema,
  expiresAt: z.int().nonnegative(),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type VaultHandleRecord = z.infer<typeof vaultHandleRecordSchema>;

export const mcpTransportSchema = z.enum(['stdio', 'streamable_http', 'legacy_sse']);
export type McpTransport = z.infer<typeof mcpTransportSchema>;

export const mcpServerRecordSchema = z.strictObject({
  serverId: z.string().regex(ID_RE),
  displayName: safeStr(128),
  transport: mcpTransportSchema,
  targetEnv: z.enum(['windows', 'wsl']),
  commandOrUrl: safeStr(512),
  allowedEnvVars: z.array(z.string().regex(ENV_VAR_RE)).max(64),
  allowedRoots: z.array(safeStr(512)).max(64),
  vaultHandleId: z.string().regex(ID_RE).nullable(),
  enabled: z.boolean(),
  updatedAt: z.int().nonnegative(),
});
export type McpServerRecord = z.infer<typeof mcpServerRecordSchema>;

export const pluginBlockKindSchema = z.enum([
  'form',
  'table',
  'task_list',
  'diff',
  'approval',
  'vault_request',
  'constrained_preview',
]);
export type PluginBlockKind = z.infer<typeof pluginBlockKindSchema>;

export const pluginManifestRecordSchema = z.strictObject({
  pluginId: z.string().regex(ID_RE),
  displayName: safeStr(128),
  version: safeStr(32),
  declarativeOnly: z.boolean(),
  sandboxedHostAvailable: z.boolean(),
  allowedTools: z.array(safeStr(128)).max(128),
  active: z.boolean(),
  updatedAt: z.int().nonnegative(),
});
export type PluginManifestRecord = z.infer<typeof pluginManifestRecordSchema>;

export const blockEnvelopeSchema = z.strictObject({
  version: z.int().positive(),
  blockId: z.string().regex(ID_RE),
  trustedOrigin: z.enum(['builtin', 'plugin']),
  kind: safeStr(64),
  entityRef: safeStr(256),
  expectedRevision: z.int().nonnegative(),
  displayData: z.record(safeStr(64), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  allowedActions: z.array(safeStr(64)).max(16),
  fallbackReadOnly: z.boolean(),
  fallbackText: safeStr(512).nullable(),
});
export type BlockEnvelope = z.infer<typeof blockEnvelopeSchema>;

export const M8_MESSAGE_TYPES = [
  'extensibility.list',
  'extensibility.list.result',
  'computer_use.grant.upsert',
  'computer_use.grant.result',
  'computer_use.action.preview',
  'computer_use.action.result',
  'computer_use.abort',
  'vault.request.create',
  'vault.request.revoke',
  'vault.request.result',
  'mcp.server.upsert',
  'mcp.server.result',
  'mcp.tool.invoke',
  'mcp.tool.result',
  'plugin.register',
  'plugin.block.action',
  'plugin.result',
] as const;

export const m8MessageSchema = z.discriminatedUnion('type', [
  envelope('extensibility.list', z.strictObject({})),
  envelope(
    'extensibility.list.result',
    z.strictObject({
      computerUseGrants: z.array(computerUseGrantSchema).max(128),
      computerUseLeases: z.array(computerUseLeaseSchema).max(256),
      vaultHandles: z.array(vaultHandleRecordSchema).max(128),
      mcpServers: z.array(mcpServerRecordSchema).max(64),
      plugins: z.array(pluginManifestRecordSchema).max(64),
      blocks: z.array(blockEnvelopeSchema).max(256),
    }),
  ),
  envelope(
    'computer_use.grant.upsert',
    z.strictObject({
      grantId: z.string().regex(ID_RE),
      principalId: z.string().regex(ID_RE),
      capability: computerUseCapabilitySchema,
      windowId: safeStr(128),
      allowedActions: z.array(computerUseActionKindSchema).min(1).max(4),
      active: z.boolean(),
    }),
  ),
  envelope(
    'computer_use.grant.result',
    z.strictObject({
      grant: computerUseGrantSchema,
    }),
  ),
  envelope(
    'computer_use.action.preview',
    z.strictObject({
      principalId: z.string().regex(ID_RE),
      windowId: safeStr(128),
      foregroundWindowId: safeStr(128),
      desktopLocked: z.boolean(),
      isRemoteWorker: z.boolean(),
      capability: computerUseCapabilitySchema,
      actionKind: computerUseActionKindSchema,
      previewDigest: z.string().regex(SHA256_RE),
      previewCapturedAtMs: z.int().nonnegative(),
      maxPreviewAgeMs: z.int().positive().max(60_000),
      execute: z.boolean(),
    }),
  ),
  envelope(
    'computer_use.action.result',
    z.strictObject({
      allowed: z.boolean(),
      lease: computerUseLeaseSchema,
    }),
  ),
  envelope(
    'computer_use.abort',
    z.strictObject({
      reason: safeStr(128),
    }),
  ),
  envelope(
    'vault.request.create',
    z.strictObject({
      handleId: z.string().regex(ID_RE),
      label: safeStr(128),
      purpose: safeStr(512),
      consumerId: z.string().regex(ID_RE),
      consumerKind: vaultConsumerKindSchema,
      envVarName: z.string().regex(ENV_VAR_RE),
      targetEnv: z.enum(['windows', 'wsl']),
      ttlMs: z.int().positive().max(3_600_000),
    }),
  ),
  envelope(
    'vault.request.revoke',
    z.strictObject({
      handleId: z.string().regex(ID_RE),
    }),
  ),
  envelope(
    'vault.request.result',
    z.strictObject({
      handle: vaultHandleRecordSchema,
    }),
  ),
  envelope(
    'mcp.server.upsert',
    z.strictObject({
      serverId: z.string().regex(ID_RE),
      displayName: safeStr(128),
      transport: mcpTransportSchema,
      targetEnv: z.enum(['windows', 'wsl']),
      commandOrUrl: safeStr(512),
      allowedEnvVars: z.array(z.string().regex(ENV_VAR_RE)).max(64),
      allowedRoots: z.array(safeStr(512)).max(64),
      vaultHandleId: z.string().regex(ID_RE).nullable(),
      enabled: z.boolean(),
    }),
  ),
  envelope(
    'mcp.server.result',
    z.strictObject({
      server: mcpServerRecordSchema,
    }),
  ),
  envelope(
    'mcp.tool.invoke',
    z.strictObject({
      serverId: z.string().regex(ID_RE),
      toolName: safeStr(128),
      targetPath: safeStr(512).optional(),
    }),
  ),
  envelope(
    'mcp.tool.result',
    z.strictObject({
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
      outputSummary: safeStr(512).nullable(),
      envKeysPassed: z.array(z.string().regex(ENV_VAR_RE)).max(64),
    }),
  ),
  envelope(
    'plugin.register',
    z.strictObject({
      pluginId: z.string().regex(ID_RE),
      displayName: safeStr(128),
      version: safeStr(32),
      declarativeOnly: z.boolean(),
      sandboxedHostAvailable: z.boolean(),
      allowedTools: z.array(safeStr(128)).max(128),
      active: z.boolean(),
      blocks: z.array(blockEnvelopeSchema).max(32).optional(),
    }),
  ),
  envelope(
    'plugin.block.action',
    z.strictObject({
      pluginId: z.string().regex(ID_RE),
      blockId: z.string().regex(ID_RE),
      actionId: safeStr(64),
      expectedRevision: z.int().nonnegative(),
    }),
  ),
  envelope(
    'plugin.result',
    z.strictObject({
      plugin: pluginManifestRecordSchema.nullable(),
      block: blockEnvelopeSchema.nullable(),
      allowed: z.boolean(),
      blocker: safeStr(128).nullable(),
    }),
  ),
]);

export type M8Message = z.infer<typeof m8MessageSchema>;
