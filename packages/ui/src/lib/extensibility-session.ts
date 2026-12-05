import type {
  BlockEnvelope,
  ComputerUseGrant,
  ComputerUseLease,
  McpServerRecord,
  PluginManifestRecord,
  VaultHandleRecord,
} from '@usagii/shared';
import { type Accessor, createSignal } from 'solid-js';
import type { ExtensibilitySessionIpc, PayloadOf } from './engine-ipc';

export interface ExtensibilitySession {
  readonly busy: Accessor<boolean>;
  readonly errorCode: Accessor<string | null>;
  readonly computerUseGrants: Accessor<readonly ComputerUseGrant[]>;
  readonly computerUseLeases: Accessor<readonly ComputerUseLease[]>;
  readonly vaultHandles: Accessor<readonly VaultHandleRecord[]>;
  readonly mcpServers: Accessor<readonly McpServerRecord[]>;
  readonly plugins: Accessor<readonly PluginManifestRecord[]>;
  readonly blocks: Accessor<readonly BlockEnvelope[]>;
  readonly lastMcpResult: Accessor<PayloadOf<'mcp.tool.result'> | null>;
  load(): Promise<void>;
  grantComputerUse(input: PayloadOf<'computer_use.grant.upsert'>): Promise<void>;
  previewComputerUse(input: PayloadOf<'computer_use.action.preview'>): Promise<void>;
  abortComputerUse(reason: string): Promise<void>;
  createVaultRequest(input: PayloadOf<'vault.request.create'>): Promise<void>;
  revokeVaultRequest(handleId: string): Promise<void>;
  upsertMcpServer(input: PayloadOf<'mcp.server.upsert'>): Promise<void>;
  invokeMcpTool(input: PayloadOf<'mcp.tool.invoke'>): Promise<void>;
  registerPlugin(input: PayloadOf<'plugin.register'>): Promise<void>;
  runPluginBlockAction(input: PayloadOf<'plugin.block.action'>): Promise<void>;
  dispose(): void;
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string' && raw.length > 0) return raw;
  }
  return 'worker_failed';
}

/** Reactive SolidJS store for M8 computer use, one-use vault requests, MCP servers, and plugin blocks. */
export function createExtensibilitySession(ipc: ExtensibilitySessionIpc): ExtensibilitySession {
  const [busy, setBusy] = createSignal(false);
  const [errorCode, setErrorCode] = createSignal<string | null>(null);
  const [computerUseGrants, setComputerUseGrants] = createSignal<readonly ComputerUseGrant[]>([]);
  const [computerUseLeases, setComputerUseLeases] = createSignal<readonly ComputerUseLease[]>([]);
  const [vaultHandles, setVaultHandles] = createSignal<readonly VaultHandleRecord[]>([]);
  const [mcpServers, setMcpServers] = createSignal<readonly McpServerRecord[]>([]);
  const [plugins, setPlugins] = createSignal<readonly PluginManifestRecord[]>([]);
  const [blocks, setBlocks] = createSignal<readonly BlockEnvelope[]>([]);
  const [lastMcpResult, setLastMcpResult] = createSignal<PayloadOf<'mcp.tool.result'> | null>(null);
  let disposed = false;

  async function runOp(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorCode(null);
    try {
      await fn();
    } catch (error) {
      if (!disposed) setErrorCode(errorCodeOf(error));
    } finally {
      if (!disposed) setBusy(false);
    }
  }

  return {
    busy,
    errorCode,
    computerUseGrants,
    computerUseLeases,
    vaultHandles,
    mcpServers,
    plugins,
    blocks,
    lastMcpResult,
    load() {
      return runOp(async () => {
        const res = await ipc.listExtensibility();
        if (disposed) return;
        setComputerUseGrants(res.computerUseGrants);
        setComputerUseLeases(res.computerUseLeases);
        setVaultHandles(res.vaultHandles);
        setMcpServers(res.mcpServers);
        setPlugins(res.plugins);
        setBlocks(res.blocks);
      });
    },
    grantComputerUse(input) {
      return runOp(async () => {
        const res = await ipc.upsertComputerUseGrant(input);
        if (!disposed) {
          setComputerUseGrants((prev) => [
            res.grant,
            ...prev.filter((g) => g.grantId !== res.grant.grantId),
          ]);
        }
      });
    },
    previewComputerUse(input) {
      return runOp(async () => {
        const res = await ipc.previewComputerUseAction(input);
        if (disposed) return;
        setComputerUseLeases((prev) => [res.lease, ...prev]);
        if (!res.allowed && res.lease.blocker) {
          setErrorCode(res.lease.blocker);
        }
      });
    },
    abortComputerUse(reason) {
      return runOp(async () => {
        const res = await ipc.abortComputerUse(reason);
        if (!disposed) {
          setComputerUseLeases((prev) => [res.lease, ...prev]);
        }
      });
    },
    createVaultRequest(input) {
      return runOp(async () => {
        const res = await ipc.createVaultRequest(input);
        if (!disposed) {
          setVaultHandles((prev) => [
            res.handle,
            ...prev.filter((h) => h.handleId !== res.handle.handleId),
          ]);
        }
      });
    },
    revokeVaultRequest(handleId) {
      return runOp(async () => {
        const res = await ipc.revokeVaultRequest(handleId);
        if (!disposed) {
          setVaultHandles((prev) => prev.map((h) => (h.handleId === handleId ? res.handle : h)));
        }
      });
    },
    upsertMcpServer(input) {
      return runOp(async () => {
        const res = await ipc.upsertMcpServer(input);
        if (!disposed) {
          setMcpServers((prev) => [
            res.server,
            ...prev.filter((s) => s.serverId !== res.server.serverId),
          ]);
        }
      });
    },
    invokeMcpTool(input) {
      return runOp(async () => {
        const res = await ipc.invokeMcpTool(input);
        if (disposed) return;
        setLastMcpResult(res);
        if (!res.allowed && res.blocker) {
          setErrorCode(res.blocker);
        }
      });
    },
    registerPlugin(input) {
      return runOp(async () => {
        const res = await ipc.registerPlugin(input);
        if (disposed) return;
        const regPlugin = res.plugin;
        if (regPlugin) {
          setPlugins((prev) => [
            regPlugin,
            ...prev.filter((p) => p.pluginId !== regPlugin.pluginId),
          ]);
        }
        const regBlock = res.block;
        if (regBlock) {
          setBlocks((prev) => [regBlock, ...prev.filter((b) => b.blockId !== regBlock.blockId)]);
        }
      });
    },
    runPluginBlockAction(input) {
      return runOp(async () => {
        const res = await ipc.runPluginBlockAction(input);
        if (disposed) return;
        const nextBlock = res.block;
        if (nextBlock) {
          setBlocks((prev) => prev.map((b) => (b.blockId === nextBlock.blockId ? nextBlock : b)));
        }
        if (!res.allowed && res.blocker) {
          setErrorCode(res.blocker);
        }
      });
    },
    dispose() {
      disposed = true;
    },
  };
}
