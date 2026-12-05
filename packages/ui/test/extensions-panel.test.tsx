import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type BlockEnvelope,
  type ComputerUseGrant,
  type ComputerUseLease,
  encodeMessage,
  type McpServerRecord,
  type PluginManifestRecord,
  PROTOCOL_VERSION,
  type VaultHandleRecord,
} from '@usagii/shared';
import { createNoopExtensibilityIpc, createNoopParallelIpc } from '../src/AppShell';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createEngineIpc, type ExtensibilitySessionIpc } from '../src/lib/engine-ipc';
import { createExtensibilitySession } from '../src/lib/extensibility-session';
import { ExtensionsPanel } from '../src/pages/ExtensionsPanel';

afterEach(() => {
  cleanup();
});

function createFakeExtensibilityIpc(): ExtensibilitySessionIpc {
  const grants: ComputerUseGrant[] = [];
  const leases: ComputerUseLease[] = [];
  const vaultHandles: VaultHandleRecord[] = [];
  const mcpServers: McpServerRecord[] = [];
  const plugins: PluginManifestRecord[] = [];
  const blocks: BlockEnvelope[] = [
    {
      version: 99,
      blockId: 'blk-unknown-v99',
      trustedOrigin: 'plugin',
      kind: 'future_widget',
      entityRef: 'workspace-main',
      expectedRevision: 0,
      displayData: { note: 'fallback preview' },
      allowedActions: [],
      fallbackReadOnly: true,
      fallbackText: '[read-only fallback: future_widget@v99] note=fallback preview',
    },
  ];

  return {
    async listExtensibility() {
      return {
        computerUseGrants: [...grants],
        computerUseLeases: [...leases],
        vaultHandles: [...vaultHandles],
        mcpServers: [...mcpServers],
        plugins: [...plugins],
        blocks: [...blocks],
      };
    },
    async upsertComputerUseGrant(input) {
      const grant: ComputerUseGrant = { ...input, updatedAt: 100 };
      grants.unshift(grant);
      return { grant };
    },
    async previewComputerUseAction(input) {
      const hasGrant = grants.some(
        (g) => g.active && g.capability === input.capability && g.windowId === input.windowId,
      );
      const lease: ComputerUseLease = {
        leaseId: `lease-${leases.length + 1}`,
        grantId: hasGrant ? `grant-${input.capability}` : 'missing',
        windowId: input.windowId,
        actionKind: input.actionKind,
        previewDigest: input.previewDigest,
        status: hasGrant ? 'preview' : 'denied',
        blocker: hasGrant ? null : 'grant_denied',
        expiresAt: 5000,
        updatedAt: 101,
      };
      leases.unshift(lease);
      return { allowed: hasGrant, lease };
    },
    async abortComputerUse(reason) {
      const lease: ComputerUseLease = {
        leaseId: `lease-${leases.length + 1}`,
        grantId: 'grant-native_input',
        windowId: 'win-main',
        actionKind: 'click',
        previewDigest: 'a'.repeat(64),
        status: 'aborted',
        blocker: reason,
        expiresAt: 102,
        updatedAt: 102,
      };
      leases.unshift(lease);
      return { allowed: false, lease };
    },
    async createVaultRequest(input) {
      const handle: VaultHandleRecord = {
        handleId: input.handleId,
        label: input.label,
        purpose: input.purpose,
        consumerId: input.consumerId,
        consumerKind: input.consumerKind,
        envVarName: input.envVarName,
        targetEnv: input.targetEnv,
        disableRawRecording: true,
        status: 'pending',
        expiresAt: 30_000,
        createdAt: 100,
        updatedAt: 100,
      };
      vaultHandles.unshift(handle);
      return { handle };
    },
    async revokeVaultRequest(handleId) {
      const existing = vaultHandles.find((h) => h.handleId === handleId);
      const revoked: VaultHandleRecord = existing
        ? { ...existing, status: 'revoked', updatedAt: 200 }
        : {
            handleId,
            label: 'Revoked',
            purpose: 'Revoked',
            consumerId: 'mcp-1',
            consumerKind: 'mcp_server',
            envVarName: 'VAR',
            targetEnv: 'windows',
            disableRawRecording: true,
            status: 'revoked',
            expiresAt: 0,
            createdAt: 0,
            updatedAt: 200,
          };
      return { handle: revoked };
    },
    async upsertMcpServer(input) {
      const server: McpServerRecord = { ...input, updatedAt: 300 };
      mcpServers.unshift(server);
      return { server };
    },
    async invokeMcpTool(input) {
      return {
        allowed: true,
        blocker: null,
        outputSummary: `stdio:${input.toolName}:ok`,
        envKeysPassed: ['PATH'],
      };
    },
    async registerPlugin(input) {
      const plugin: PluginManifestRecord = {
        pluginId: input.pluginId,
        displayName: input.displayName,
        version: input.version,
        declarativeOnly: input.declarativeOnly,
        sandboxedHostAvailable: input.sandboxedHostAvailable,
        allowedTools: [...input.allowedTools],
        active: input.active,
        updatedAt: 400,
      };
      plugins.unshift(plugin);
      const block = input.blocks?.[0] ?? null;
      if (block) blocks.unshift(block);
      return { plugin, block, allowed: true, blocker: null };
    },
    async runPluginBlockAction(input) {
      const existing = blocks.find((b) => b.blockId === input.blockId) ?? null;
      if (!existing) {
        return {
          plugin: plugins[0] ?? null,
          block: null,
          allowed: false,
          blocker: 'block_not_found',
        };
      }
      const nextBlock: BlockEnvelope = {
        ...existing,
        expectedRevision: existing.expectedRevision + 1,
      };
      return { plugin: plugins[0] ?? null, block: nextBlock, allowed: true, blocker: null };
    },
  };
}

describe('ExtensionsPanel (M8)', () => {
  test('renders read-only fallback block, grants/previews/aborts computer use, and manages vault, MCP & plugins', async () => {
    const session = createExtensibilitySession(createFakeExtensibilityIpc());
    await session.load();

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ExtensionsPanel session={session} locale="en" />
      </PrimitiveI18nProvider>
    ));

    // Read-only fallback badge rendered for unknown block.
    await view.findByText('[read-only fallback: future_widget@v99] note=fallback preview');

    // Preview before grant -> error badge, then grant -> preview -> abort.
    fireEvent.click(view.getByRole('button', { name: 'Preview native action' }));
    await view.findByText(/Extension error \(grant_denied\)/);

    fireEvent.click(view.getByRole('button', { name: 'Grant window scope' }));
    await view.findByText('native_input · win-main');
    fireEvent.click(view.getByRole('button', { name: 'Abort active lease' }));
    await view.findByText('click · Window win-main · Status: aborted');

    // One-use vault create and revoke.
    fireEvent.click(view.getByRole('button', { name: 'Request one-use handle' }));
    await view.findByText('Staging Token (URA_MCP_SECRET) -> mcp-local-fs · pending');
    fireEvent.click(view.getByRole('button', { name: 'Revoke handle' }));
    await view.findByText('Staging Token (URA_MCP_SECRET) -> mcp-local-fs · revoked');

    // MCP server upsert & scoped tool invoke.
    fireEvent.click(view.getByRole('button', { name: 'Register MCP server' }));
    await view.findByText('Scoped Repo FS (stdio)');
    fireEvent.click(view.getByRole('button', { name: 'Invoke scoped tool' }));
    await view.findByText('MCP stdio:inspect_workspace:ok · Env passed: PATH');

    // Register declarative plugin block & run revision-checked action.
    fireEvent.click(view.getByRole('button', { name: 'Register plugin block' }));
    await view.findByText('blk-metrics-1 (table)');
    const actionButtons = view.getAllByRole('button', { name: 'Run block action' });
    const enabledBtn = actionButtons.find((el) => !(el as HTMLButtonElement).disabled);
    expect(enabledBtn).toBeDefined();
    if (enabledBtn) fireEvent.click(enabledBtn);
    await waitFor(() => expect(view.getByText('Rev 2')).toBeTruthy());

    session.dispose();
  });

  test('createEngineIpc encodes/decodes M8 extensibility commands', async () => {
    const calls: string[] = [];
    const ipc = createEngineIpc(async (_cmd, args) => {
      const raw = JSON.parse(String(args?.rawJson)) as { id: string; type: string };
      calls.push(raw.type);
      if (raw.type === 'extensibility.list') {
        return encodeMessage({
          v: PROTOCOL_VERSION,
          id: raw.id,
          type: 'extensibility.list.result',
          payload: {
            computerUseGrants: [],
            computerUseLeases: [],
            vaultHandles: [],
            mcpServers: [],
            plugins: [],
            blocks: [],
          },
        });
      }
      if (raw.type === 'mcp.tool.invoke') {
        return encodeMessage({
          v: PROTOCOL_VERSION,
          id: raw.id,
          type: 'mcp.tool.result',
          payload: {
            allowed: false,
            blocker: 'server_disabled',
            outputSummary: null,
            envKeysPassed: [],
          },
        });
      }
      throw new Error(`unexpected type ${raw.type}`);
    });

    expect(await ipc.listExtensibility()).toEqual({
      computerUseGrants: [],
      computerUseLeases: [],
      vaultHandles: [],
      mcpServers: [],
      plugins: [],
      blocks: [],
    });
    expect(await ipc.invokeMcpTool({ serverId: 'mcp-1', toolName: 'read' })).toEqual({
      allowed: false,
      blocker: 'server_disabled',
      outputSummary: null,
      envKeysPassed: [],
    });
    expect(calls).toEqual(['extensibility.list', 'mcp.tool.invoke']);
  });

  test('AppShell noop M7 and M8 IPC fallbacks return safe default responses', async () => {
    const p = createNoopParallelIpc();
    expect(await p.listParallel()).toEqual({
      runs: [],
      walkthroughs: [],
      fusions: [],
      grants: [],
      snapshots: [],
    });
    expect(
      (
        await p.fanoutParallel({
          repoPath: 'C:\\r',
          baseBranch: 'main',
          baseOid: '0'.repeat(40),
          promptSummary: 's',
          candidateRoutes: ['r1'],
        })
      ).run.runId,
    ).toBe('parallel-noop');
    expect(
      (
        await p.recordParallelCandidate({
          candidateId: 'c1',
          status: 'completed',
          patchHash: null,
          indexVersion: null,
          changedFiles: [],
          testPassed: true,
          testSummary: 'ok',
        })
      ).candidate.candidateId,
    ).toBe('c1');
    expect(
      await p.generateWalkthrough({
        runId: 'r1',
        candidateId: 'c1',
        hunks: [{ filePath: 'a.ts', hunkId: 'h1', title: 't', explanation: 'e' }],
        currentPatchHash: 'a'.repeat(64),
        currentIndexVersion: 'b'.repeat(64),
      }),
    ).toEqual({ items: [] });
    expect((await p.startFusion({ runId: 'r1', candidateIds: ['c1'] })).session.status).toBe(
      'draft',
    );
    expect((await p.resolveFusion({ fusionId: 'f1', resolutions: {} })).session.status).toBe(
      'verified',
    );
    expect(
      (
        await p.upsertForgeGrant({
          grantId: 'g1',
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'a/b',
          accountAlias: 'work',
          allowedActions: ['attach_read'],
          active: true,
        })
      ).grant.grantId,
    ).toBe('g1');
    expect(
      (
        await p.runForgeAction({
          provider: 'github',
          host: 'github.com',
          ownerRepo: 'a/b',
          accountAlias: 'work',
          action: 'attach_read',
          kind: 'pr',
          resourceNumber: 1,
        })
      ).blocker,
    ).toBe('scope_denied');

    const e = createNoopExtensibilityIpc();
    expect(await e.listExtensibility()).toEqual({
      computerUseGrants: [],
      computerUseLeases: [],
      vaultHandles: [],
      mcpServers: [],
      plugins: [],
      blocks: [],
    });
    expect(
      (
        await e.upsertComputerUseGrant({
          grantId: 'g1',
          principalId: 'p1',
          capability: 'browser',
          windowId: 'w1',
          allowedActions: ['click'],
          active: true,
        })
      ).grant.grantId,
    ).toBe('g1');
    expect(
      (
        await e.previewComputerUseAction({
          principalId: 'p1',
          windowId: 'w1',
          foregroundWindowId: 'w1',
          desktopLocked: false,
          isRemoteWorker: false,
          capability: 'browser',
          actionKind: 'click',
          previewDigest: 'a'.repeat(64),
          previewCapturedAtMs: 0,
          maxPreviewAgeMs: 1000,
          execute: false,
        })
      ).allowed,
    ).toBe(false);
    expect((await e.abortComputerUse('test')).lease.status).toBe('aborted');
    expect(
      (
        await e.createVaultRequest({
          handleId: 'v1',
          label: 'L',
          purpose: 'P',
          consumerId: 'c1',
          consumerKind: 'mcp_server',
          envVarName: 'V',
          targetEnv: 'windows',
          ttlMs: 1000,
        })
      ).handle.status,
    ).toBe('pending');
    expect((await e.revokeVaultRequest('v1')).handle.status).toBe('revoked');
    expect(
      (
        await e.upsertMcpServer({
          serverId: 's1',
          displayName: 'S',
          transport: 'stdio',
          targetEnv: 'windows',
          commandOrUrl: 'cmd',
          allowedEnvVars: [],
          allowedRoots: [],
          vaultHandleId: null,
          enabled: true,
        })
      ).server.serverId,
    ).toBe('s1');
    expect((await e.invokeMcpTool({ serverId: 's1', toolName: 't' })).blocker).toBe(
      'server_not_found',
    );
    expect(
      (
        await e.registerPlugin({
          pluginId: 'pl1',
          displayName: 'P',
          version: '1.0.0',
          declarativeOnly: true,
          sandboxedHostAvailable: false,
          allowedTools: [],
          active: true,
        })
      ).allowed,
    ).toBe(true);
    expect(
      (
        await e.runPluginBlockAction({
          pluginId: 'pl1',
          blockId: 'b1',
          actionId: 'a1',
          expectedRevision: 0,
        })
      ).blocker,
    ).toBe('plugin_revoked');
  });
});
