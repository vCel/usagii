import type { Database } from 'bun:sqlite';
import type {
  BlockEnvelope,
  ComputerUseActionKind,
  ComputerUseCapability,
  ComputerUseGrant,
  ComputerUseLease,
  McpServerRecord,
  PluginManifestRecord,
  VaultHandleRecord,
} from '@usagii/shared';

export interface ExtensibilityListSnapshot {
  readonly computerUseGrants: ComputerUseGrant[];
  readonly computerUseLeases: ComputerUseLease[];
  readonly vaultHandles: VaultHandleRecord[];
  readonly mcpServers: McpServerRecord[];
  readonly plugins: PluginManifestRecord[];
  readonly blocks: BlockEnvelope[];
}

export interface ExtensibilityStore {
  listAll(): ExtensibilityListSnapshot;
  upsertComputerUseGrant(
    input: Omit<ComputerUseGrant, 'updatedAt'> & { updatedAt?: number },
  ): ComputerUseGrant;
  findComputerUseGrant(
    principalId: string,
    capability: ComputerUseCapability,
    windowId: string,
  ): ComputerUseGrant | null;
  recordComputerUseLease(lease: ComputerUseLease): ComputerUseLease;
  upsertVaultHandle(handle: VaultHandleRecord): VaultHandleRecord;
  getVaultHandle(handleId: string): VaultHandleRecord | null;
  upsertMcpServer(
    input: Omit<McpServerRecord, 'updatedAt'> & { updatedAt?: number },
  ): McpServerRecord;
  getMcpServer(serverId: string): McpServerRecord | null;
  upsertPlugin(
    input: Omit<PluginManifestRecord, 'updatedAt'> & { updatedAt?: number },
  ): PluginManifestRecord;
  getPlugin(pluginId: string): PluginManifestRecord | null;
  upsertBlock(block: BlockEnvelope): BlockEnvelope;
  getBlock(blockId: string): BlockEnvelope | null;
}

interface GrantRow {
  grant_id: string;
  principal_id: string;
  capability: string;
  window_id: string;
  allowed_actions_json: string;
  active: number;
  updated_at: number;
}

interface LeaseRow {
  lease_id: string;
  grant_id: string;
  window_id: string;
  action_kind: string;
  preview_digest: string;
  status: string;
  blocker: string | null;
  expires_at: number;
  updated_at: number;
}

interface VaultRow {
  handle_id: string;
  label: string;
  purpose: string;
  consumer_id: string;
  consumer_kind: string;
  env_var_name: string;
  target_env: string;
  disable_raw_recording: number;
  status: string;
  expires_at: number;
  created_at: number;
  updated_at: number;
}

interface McpRow {
  server_id: string;
  display_name: string;
  transport: string;
  target_env: string;
  command_or_url: string;
  allowed_env_vars_json: string;
  allowed_roots_json: string;
  vault_handle_id: string | null;
  enabled: number;
  updated_at: number;
}

interface PluginRow {
  plugin_id: string;
  display_name: string;
  version: string;
  declarative_only: number;
  sandboxed_host_available: number;
  allowed_tools_json: string;
  active: number;
  updated_at: number;
}

interface BlockRow {
  block_id: string;
  version: number;
  trusted_origin: string;
  kind: string;
  entity_ref: string;
  expected_revision: number;
  display_data_json: string;
  allowed_actions_json: string;
  fallback_read_only: number;
  fallback_text: string | null;
}

function mapGrant(row: GrantRow): ComputerUseGrant {
  return {
    grantId: row.grant_id,
    principalId: row.principal_id,
    capability: row.capability as ComputerUseCapability,
    windowId: row.window_id,
    allowedActions: JSON.parse(row.allowed_actions_json) as ComputerUseActionKind[],
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

function mapLease(row: LeaseRow): ComputerUseLease {
  return {
    leaseId: row.lease_id,
    grantId: row.grant_id,
    windowId: row.window_id,
    actionKind: row.action_kind as ComputerUseActionKind,
    previewDigest: row.preview_digest,
    status: row.status as ComputerUseLease['status'],
    blocker: row.blocker,
    expiresAt: row.expires_at,
    updatedAt: row.updated_at,
  };
}

function mapVault(row: VaultRow): VaultHandleRecord {
  return {
    handleId: row.handle_id,
    label: row.label,
    purpose: row.purpose,
    consumerId: row.consumer_id,
    consumerKind: row.consumer_kind as VaultHandleRecord['consumerKind'],
    envVarName: row.env_var_name,
    targetEnv: row.target_env as VaultHandleRecord['targetEnv'],
    disableRawRecording: true,
    status: row.status as VaultHandleRecord['status'],
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapMcp(row: McpRow): McpServerRecord {
  return {
    serverId: row.server_id,
    displayName: row.display_name,
    transport: row.transport as McpServerRecord['transport'],
    targetEnv: row.target_env as McpServerRecord['targetEnv'],
    commandOrUrl: row.command_or_url,
    allowedEnvVars: JSON.parse(row.allowed_env_vars_json) as string[],
    allowedRoots: JSON.parse(row.allowed_roots_json) as string[],
    vaultHandleId: row.vault_handle_id,
    enabled: row.enabled === 1,
    updatedAt: row.updated_at,
  };
}

function mapPlugin(row: PluginRow): PluginManifestRecord {
  return {
    pluginId: row.plugin_id,
    displayName: row.display_name,
    version: row.version,
    declarativeOnly: row.declarative_only === 1,
    sandboxedHostAvailable: row.sandboxed_host_available === 1,
    allowedTools: JSON.parse(row.allowed_tools_json) as string[],
    active: row.active === 1,
    updatedAt: row.updated_at,
  };
}

function mapBlock(row: BlockRow): BlockEnvelope {
  return {
    version: row.version,
    blockId: row.block_id,
    trustedOrigin: row.trusted_origin as BlockEnvelope['trustedOrigin'],
    kind: row.kind,
    entityRef: row.entity_ref,
    expectedRevision: row.expected_revision,
    displayData: JSON.parse(row.display_data_json) as BlockEnvelope['displayData'],
    allowedActions: JSON.parse(row.allowed_actions_json) as string[],
    fallbackReadOnly: row.fallback_read_only === 1,
    fallbackText: row.fallback_text,
  };
}

/** SQLite store for M8 computer use grants/leases, metadata-only vault handles, MCP configs, and plugin blocks. */
export function createExtensibilityStore(
  db: Database,
  now: () => number = Date.now,
): ExtensibilityStore {
  return {
    listAll() {
      const computerUseGrants = db
        .query<GrantRow, []>('SELECT * FROM computer_use_grant ORDER BY updated_at DESC, grant_id')
        .all()
        .map(mapGrant);
      const computerUseLeases = db
        .query<LeaseRow, []>(
          'SELECT * FROM computer_use_lease ORDER BY updated_at DESC, lease_id LIMIT 256',
        )
        .all()
        .map(mapLease);
      const vaultHandles = db
        .query<VaultRow, []>('SELECT * FROM vault_handle ORDER BY updated_at DESC, handle_id')
        .all()
        .map(mapVault);
      const mcpServers = db
        .query<McpRow, []>('SELECT * FROM mcp_server ORDER BY updated_at DESC, server_id')
        .all()
        .map(mapMcp);
      const plugins = db
        .query<PluginRow, []>('SELECT * FROM plugin_manifest ORDER BY updated_at DESC, plugin_id')
        .all()
        .map(mapPlugin);
      const blocks = db
        .query<BlockRow, []>('SELECT * FROM block_envelope ORDER BY block_id')
        .all()
        .map(mapBlock);
      return { computerUseGrants, computerUseLeases, vaultHandles, mcpServers, plugins, blocks };
    },

    upsertComputerUseGrant(input) {
      const updatedAt = input.updatedAt ?? now();
      db.run(
        `INSERT INTO computer_use_grant (
          grant_id, principal_id, capability, window_id, allowed_actions_json, active, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT(grant_id) DO UPDATE SET
          principal_id = excluded.principal_id,
          capability = excluded.capability,
          window_id = excluded.window_id,
          allowed_actions_json = excluded.allowed_actions_json,
          active = excluded.active,
          updated_at = excluded.updated_at`,
        [
          input.grantId,
          input.principalId,
          input.capability,
          input.windowId,
          JSON.stringify(input.allowedActions),
          input.active ? 1 : 0,
          updatedAt,
        ],
      );
      return { ...input, allowedActions: [...input.allowedActions], updatedAt };
    },

    findComputerUseGrant(principalId, capability, windowId) {
      const row = db
        .query<GrantRow, [string, string, string]>(
          `SELECT * FROM computer_use_grant
           WHERE principal_id = ?1 AND capability = ?2 AND window_id = ?3
           ORDER BY updated_at DESC LIMIT 1`,
        )
        .get(principalId, capability, windowId);
      return row ? mapGrant(row) : null;
    },

    recordComputerUseLease(lease) {
      db.run(
        `INSERT INTO computer_use_lease (
          lease_id, grant_id, window_id, action_kind, preview_digest, status, blocker, expires_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
        ON CONFLICT(lease_id) DO UPDATE SET
          status = excluded.status,
          blocker = excluded.blocker,
          updated_at = excluded.updated_at`,
        [
          lease.leaseId,
          lease.grantId,
          lease.windowId,
          lease.actionKind,
          lease.previewDigest,
          lease.status,
          lease.blocker,
          lease.expiresAt,
          lease.updatedAt,
        ],
      );
      return lease;
    },

    upsertVaultHandle(handle) {
      db.run(
        `INSERT INTO vault_handle (
          handle_id, label, purpose, consumer_id, consumer_kind, env_var_name,
          target_env, disable_raw_recording, status, expires_at, created_at, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 1, ?8, ?9, ?10, ?11)
        ON CONFLICT(handle_id) DO UPDATE SET
          status = excluded.status,
          expires_at = excluded.expires_at,
          updated_at = excluded.updated_at`,
        [
          handle.handleId,
          handle.label,
          handle.purpose,
          handle.consumerId,
          handle.consumerKind,
          handle.envVarName,
          handle.targetEnv,
          handle.status,
          handle.expiresAt,
          handle.createdAt,
          handle.updatedAt,
        ],
      );
      return handle;
    },

    getVaultHandle(handleId) {
      const row = db
        .query<VaultRow, [string]>('SELECT * FROM vault_handle WHERE handle_id = ?1')
        .get(handleId);
      return row ? mapVault(row) : null;
    },

    upsertMcpServer(input) {
      const updatedAt = input.updatedAt ?? now();
      db.run(
        `INSERT INTO mcp_server (
          server_id, display_name, transport, target_env, command_or_url,
          allowed_env_vars_json, allowed_roots_json, vault_handle_id, enabled, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        ON CONFLICT(server_id) DO UPDATE SET
          display_name = excluded.display_name,
          transport = excluded.transport,
          target_env = excluded.target_env,
          command_or_url = excluded.command_or_url,
          allowed_env_vars_json = excluded.allowed_env_vars_json,
          allowed_roots_json = excluded.allowed_roots_json,
          vault_handle_id = excluded.vault_handle_id,
          enabled = excluded.enabled,
          updated_at = excluded.updated_at`,
        [
          input.serverId,
          input.displayName,
          input.transport,
          input.targetEnv,
          input.commandOrUrl,
          JSON.stringify(input.allowedEnvVars),
          JSON.stringify(input.allowedRoots),
          input.vaultHandleId,
          input.enabled ? 1 : 0,
          updatedAt,
        ],
      );
      return {
        ...input,
        allowedEnvVars: [...input.allowedEnvVars],
        allowedRoots: [...input.allowedRoots],
        updatedAt,
      };
    },

    getMcpServer(serverId) {
      const row = db
        .query<McpRow, [string]>('SELECT * FROM mcp_server WHERE server_id = ?1')
        .get(serverId);
      return row ? mapMcp(row) : null;
    },

    upsertPlugin(input) {
      const updatedAt = input.updatedAt ?? now();
      db.run(
        `INSERT INTO plugin_manifest (
          plugin_id, display_name, version, declarative_only, sandboxed_host_available,
          allowed_tools_json, active, updated_at
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
        ON CONFLICT(plugin_id) DO UPDATE SET
          display_name = excluded.display_name,
          version = excluded.version,
          declarative_only = excluded.declarative_only,
          sandboxed_host_available = excluded.sandboxed_host_available,
          allowed_tools_json = excluded.allowed_tools_json,
          active = excluded.active,
          updated_at = excluded.updated_at`,
        [
          input.pluginId,
          input.displayName,
          input.version,
          input.declarativeOnly ? 1 : 0,
          input.sandboxedHostAvailable ? 1 : 0,
          JSON.stringify(input.allowedTools),
          input.active ? 1 : 0,
          updatedAt,
        ],
      );
      return { ...input, allowedTools: [...input.allowedTools], updatedAt };
    },

    getPlugin(pluginId) {
      const row = db
        .query<PluginRow, [string]>('SELECT * FROM plugin_manifest WHERE plugin_id = ?1')
        .get(pluginId);
      return row ? mapPlugin(row) : null;
    },

    upsertBlock(block) {
      db.run(
        `INSERT INTO block_envelope (
          block_id, version, trusted_origin, kind, entity_ref, expected_revision,
          display_data_json, allowed_actions_json, fallback_read_only, fallback_text
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
        ON CONFLICT(block_id) DO UPDATE SET
          version = excluded.version,
          trusted_origin = excluded.trusted_origin,
          kind = excluded.kind,
          entity_ref = excluded.entity_ref,
          expected_revision = excluded.expected_revision,
          display_data_json = excluded.display_data_json,
          allowed_actions_json = excluded.allowed_actions_json,
          fallback_read_only = excluded.fallback_read_only,
          fallback_text = excluded.fallback_text`,
        [
          block.blockId,
          block.version,
          block.trustedOrigin,
          block.kind,
          block.entityRef,
          block.expectedRevision,
          JSON.stringify(block.displayData),
          JSON.stringify(block.allowedActions),
          block.fallbackReadOnly ? 1 : 0,
          block.fallbackText,
        ],
      );
      return block;
    },

    getBlock(blockId) {
      const row = db
        .query<BlockRow, [string]>('SELECT * FROM block_envelope WHERE block_id = ?1')
        .get(blockId);
      return row ? mapBlock(row) : null;
    },
  };
}
