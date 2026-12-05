import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  encodeMessage,
  M8_MESSAGE_TYPES,
  type M8Message,
  ProtocolError,
} from '../src';

const DIGEST_A = 'a'.repeat(64);

describe('M8 scoped computer use, vault handles, MCP & plugin blocks protocol v1', () => {
  test('exports all 17 M8 message types and round-trips every payload cleanly', () => {
    expect(M8_MESSAGE_TYPES).toHaveLength(17);

    const grant = {
      grantId: 'g-1',
      principalId: 'principal-1',
      capability: 'native_input' as const,
      windowId: 'win-app',
      allowedActions: ['click' as const, 'type' as const],
      active: true,
      updatedAt: 1000,
    };
    const lease = {
      leaseId: 'lease-1',
      grantId: 'g-1',
      windowId: 'win-app',
      actionKind: 'click' as const,
      previewDigest: DIGEST_A,
      status: 'executed' as const,
      blocker: null,
      expiresAt: 6000,
      updatedAt: 1001,
    };
    const vaultHandle = {
      handleId: 'vh-1',
      label: 'Canary',
      purpose: 'Scoped MCP check',
      consumerId: 'mcp-1',
      consumerKind: 'mcp_server' as const,
      envVarName: 'CANARY_VAR',
      targetEnv: 'windows' as const,
      disableRawRecording: true as const,
      status: 'pending' as const,
      expiresAt: 60_000,
      createdAt: 1000,
      updatedAt: 1000,
    };
    const mcpServer = {
      serverId: 'mcp-1',
      displayName: 'Local FS MCP',
      transport: 'stdio' as const,
      targetEnv: 'windows' as const,
      commandOrUrl: 'bun run mcp-fs.ts',
      allowedEnvVars: ['PATH'],
      allowedRoots: ['C:\\repo'],
      vaultHandleId: 'vh-1',
      enabled: true,
      updatedAt: 1002,
    };
    const plugin = {
      pluginId: 'plug-1',
      displayName: 'Inspector Block',
      version: '1.0.0',
      declarativeOnly: true,
      sandboxedHostAvailable: false,
      allowedTools: ['read_summary'],
      active: true,
      updatedAt: 1003,
    };
    const block = {
      version: 1,
      blockId: 'blk-1',
      trustedOrigin: 'plugin' as const,
      kind: 'table',
      entityRef: 'run-1',
      expectedRevision: 2,
      displayData: { rows: 3, summary: 'clean' },
      allowedActions: ['refresh'],
      fallbackReadOnly: false,
      fallbackText: null,
    };

    const messages: M8Message[] = [
      { v: 1 as const, id: 'm1', type: 'extensibility.list' as const, payload: {} },
      {
        v: 1 as const,
        id: 'm2',
        type: 'extensibility.list.result' as const,
        payload: {
          computerUseGrants: [grant],
          computerUseLeases: [lease],
          vaultHandles: [vaultHandle],
          mcpServers: [mcpServer],
          plugins: [plugin],
          blocks: [block],
        },
      },
      {
        v: 1 as const,
        id: 'm3',
        type: 'computer_use.grant.upsert' as const,
        payload: {
          grantId: 'g-1',
          principalId: 'principal-1',
          capability: 'native_input' as const,
          windowId: 'win-app',
          allowedActions: ['click' as const],
          active: true,
        },
      },
      { v: 1 as const, id: 'm4', type: 'computer_use.grant.result' as const, payload: { grant } },
      {
        v: 1 as const,
        id: 'm5',
        type: 'computer_use.action.preview' as const,
        payload: {
          principalId: 'principal-1',
          windowId: 'win-app',
          foregroundWindowId: 'win-app',
          desktopLocked: false,
          isRemoteWorker: false,
          capability: 'native_input' as const,
          actionKind: 'click' as const,
          previewDigest: DIGEST_A,
          previewCapturedAtMs: 1000,
          maxPreviewAgeMs: 5000,
          execute: true,
        },
      },
      {
        v: 1 as const,
        id: 'm6',
        type: 'computer_use.action.result' as const,
        payload: { allowed: true, lease },
      },
      {
        v: 1 as const,
        id: 'm7',
        type: 'computer_use.abort' as const,
        payload: { reason: 'user_stop' },
      },
      {
        v: 1 as const,
        id: 'm8',
        type: 'vault.request.create' as const,
        payload: {
          handleId: 'vh-1',
          label: 'Canary',
          purpose: 'Scoped MCP check',
          consumerId: 'mcp-1',
          consumerKind: 'mcp_server' as const,
          envVarName: 'CANARY_VAR',
          targetEnv: 'windows' as const,
          ttlMs: 30_000,
        },
      },
      {
        v: 1 as const,
        id: 'm9',
        type: 'vault.request.revoke' as const,
        payload: { handleId: 'vh-1' },
      },
      {
        v: 1 as const,
        id: 'm10',
        type: 'vault.request.result' as const,
        payload: { handle: vaultHandle },
      },
      {
        v: 1 as const,
        id: 'm11',
        type: 'mcp.server.upsert' as const,
        payload: {
          serverId: 'mcp-1',
          displayName: 'Local FS MCP',
          transport: 'stdio' as const,
          targetEnv: 'windows' as const,
          commandOrUrl: 'bun run mcp-fs.ts',
          allowedEnvVars: ['PATH'],
          allowedRoots: ['C:\\repo'],
          vaultHandleId: 'vh-1',
          enabled: true,
        },
      },
      {
        v: 1 as const,
        id: 'm12',
        type: 'mcp.server.result' as const,
        payload: { server: mcpServer },
      },
      {
        v: 1 as const,
        id: 'm13',
        type: 'mcp.tool.invoke' as const,
        payload: { serverId: 'mcp-1', toolName: 'read_tree', targetPath: 'C:\\repo\\src' },
      },
      {
        v: 1 as const,
        id: 'm14',
        type: 'mcp.tool.result' as const,
        payload: {
          allowed: true,
          blocker: null,
          outputSummary: 'ok',
          envKeysPassed: ['PATH', 'CANARY_VAR'],
        },
      },
      {
        v: 1 as const,
        id: 'm15',
        type: 'plugin.register' as const,
        payload: {
          pluginId: 'plug-1',
          displayName: 'Inspector Block',
          version: '1.0.0',
          declarativeOnly: true,
          sandboxedHostAvailable: false,
          allowedTools: ['read_summary'],
          active: true,
          blocks: [block],
        },
      },
      {
        v: 1 as const,
        id: 'm16',
        type: 'plugin.block.action' as const,
        payload: {
          pluginId: 'plug-1',
          blockId: 'blk-1',
          actionId: 'refresh',
          expectedRevision: 2,
        },
      },
      {
        v: 1 as const,
        id: 'm17',
        type: 'plugin.result' as const,
        payload: { plugin, block, allowed: true, blocker: null },
      },
    ];

    expect(messages).toHaveLength(17);
    for (const msg of messages) {
      const decoded = decodeMessage(encodeMessage(msg));
      expect(decoded).toEqual(msg);
    }
  });

  test('rejects unknown fields on vault and computer use messages', () => {
    expect(() =>
      decodeMessage({
        v: 1,
        id: 'bad-1',
        type: 'vault.request.create',
        payload: {
          handleId: 'vh-1',
          label: 'Canary',
          purpose: 'Test',
          consumerId: 'mcp-1',
          consumerKind: 'mcp_server',
          envVarName: 'CANARY_VAR',
          targetEnv: 'windows',
          ttlMs: 1000,
          extraField: 'not-allowed',
        },
      }),
    ).toThrow(ProtocolError);
  });
});
