import { type M8Message, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import type { ExtensibilityListSnapshot } from '../db/extensibility-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import { ComputerUseBroker } from './computer-use';
import { buildMinimalStdioEnv, isPathWithinAllowedRoots } from './mcp';
import { evaluateBlockAction, PluginBlockError, validateAndNormalizeBlock } from './plugins';
import { VaultBroker, VaultError } from './vault';

export type ExtensibilityInboundMessage = Extract<
  M8Message,
  {
    type:
      | 'extensibility.list'
      | 'computer_use.grant.upsert'
      | 'computer_use.action.preview'
      | 'computer_use.abort'
      | 'vault.request.create'
      | 'vault.request.revoke'
      | 'mcp.server.upsert'
      | 'mcp.tool.invoke'
      | 'plugin.register'
      | 'plugin.block.action';
  }
>;

export const EXTENSIBILITY_INBOUND_TYPES: ReadonlySet<string> = new Set([
  'extensibility.list',
  'computer_use.grant.upsert',
  'computer_use.action.preview',
  'computer_use.abort',
  'vault.request.create',
  'vault.request.revoke',
  'mcp.server.upsert',
  'mcp.tool.invoke',
  'plugin.register',
  'plugin.block.action',
]);

export interface ExtensibilityServiceOptions {
  readonly worker: SqliteWorkerClient;
  readonly hostEnv?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => number;
}

/** Coordinates M8 computer-use leases, memory-only zeroed vault handles, minimal-env MCP, and plugin blocks. */
export class ExtensibilityService {
  private readonly worker: SqliteWorkerClient;
  private readonly hostEnv: Readonly<Record<string, string | undefined>>;
  private readonly now: () => number;
  readonly computerUse = new ComputerUseBroker();
  readonly vault = new VaultBroker();

  constructor(options: ExtensibilityServiceOptions) {
    this.worker = options.worker;
    this.hostEnv = options.hostEnv ?? process.env;
    this.now = options.now ?? Date.now;
  }

  async submitLocalVaultBytes(handleId: string, bytes: Uint8Array): Promise<void> {
    const handle = await this.worker.extensibilityOp<
      ReturnType<import('../db/extensibility-store').ExtensibilityStore['getVaultHandle']>
    >('getVaultHandle', handleId);
    this.vault.submitLocalBytes(handleId, bytes, handle);
  }

  async abortAll(reason = 'global_abort'): Promise<void> {
    const aborted = this.computerUse.abortActiveLease(reason, this.now());
    if (aborted) {
      await this.worker.extensibilityOp('recordComputerUseLease', aborted);
    }
  }

  dispose(): void {
    this.vault.clearAll();
  }

  async handleCommand(msg: ExtensibilityInboundMessage): Promise<Message> {
    try {
      switch (msg.type) {
        case 'extensibility.list': {
          const snapshot = await this.worker.extensibilityOp<ExtensibilityListSnapshot>('listAll');
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'extensibility.list.result',
            payload: snapshot,
          };
        }

        case 'computer_use.grant.upsert': {
          const grant = await this.worker.extensibilityOp<
            ReturnType<
              import('../db/extensibility-store').ExtensibilityStore['upsertComputerUseGrant']
            >
          >('upsertComputerUseGrant', {
            ...msg.payload,
            updatedAt: this.now(),
          });
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'computer_use.grant.result',
            payload: { grant },
          };
        }

        case 'computer_use.action.preview': {
          const all = await this.worker.extensibilityOp<ExtensibilityListSnapshot>('listAll');
          const grant =
            all.computerUseGrants.find(
              (g) =>
                g.principalId === msg.payload.principalId &&
                g.capability === msg.payload.capability &&
                g.windowId === msg.payload.windowId,
            ) ?? null;
          const res = this.computerUse.evaluateAndRun(msg.payload, grant, this.now());
          await this.worker.extensibilityOp('recordComputerUseLease', res.lease);
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'computer_use.action.result',
            payload: res,
          };
        }

        case 'computer_use.abort': {
          const aborted = this.computerUse.abortActiveLease(msg.payload.reason, this.now());
          const lease = aborted ?? {
            leaseId: 'lease-none',
            grantId: 'grant-none',
            windowId: 'none',
            actionKind: 'click' as const,
            previewDigest: '0'.repeat(64),
            status: 'aborted' as const,
            blocker: msg.payload.reason,
            expiresAt: this.now(),
            updatedAt: this.now(),
          };
          if (aborted) {
            await this.worker.extensibilityOp('recordComputerUseLease', aborted);
          }
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'computer_use.action.result',
            payload: { allowed: false, lease },
          };
        }

        case 'vault.request.create': {
          const record = this.vault.validateCreateRequest({
            ...msg.payload,
            now: this.now(),
          });
          const handle = await this.worker.extensibilityOp<typeof record>(
            'upsertVaultHandle',
            record,
          );
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'vault.request.result',
            payload: { handle },
          };
        }

        case 'vault.request.revoke': {
          const existing = await this.worker.extensibilityOp<
            ReturnType<import('../db/extensibility-store').ExtensibilityStore['getVaultHandle']>
          >('getVaultHandle', msg.payload.handleId);
          const updated = this.vault.revokeHandle(existing, this.now());
          if (!updated) {
            throw new VaultError('handle_not_found');
          }
          const handle = await this.worker.extensibilityOp<typeof updated>(
            'upsertVaultHandle',
            updated,
          );
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'vault.request.result',
            payload: { handle },
          };
        }

        case 'mcp.server.upsert': {
          const server = await this.worker.extensibilityOp<
            ReturnType<import('../db/extensibility-store').ExtensibilityStore['upsertMcpServer']>
          >('upsertMcpServer', {
            ...msg.payload,
            updatedAt: this.now(),
          });
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'mcp.server.result',
            payload: { server },
          };
        }

        case 'mcp.tool.invoke': {
          const server = await this.worker.extensibilityOp<
            ReturnType<import('../db/extensibility-store').ExtensibilityStore['getMcpServer']>
          >('getMcpServer', msg.payload.serverId);
          if (!server) {
            return {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'mcp.tool.result',
              payload: {
                allowed: false,
                blocker: 'server_not_found',
                outputSummary: null,
                envKeysPassed: [],
              },
            };
          }
          if (!server.enabled) {
            return {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'mcp.tool.result',
              payload: {
                allowed: false,
                blocker: 'server_disabled',
                outputSummary: null,
                envKeysPassed: [],
              },
            };
          }
          if (
            msg.payload.targetPath !== undefined &&
            !isPathWithinAllowedRoots(msg.payload.targetPath, server.allowedRoots)
          ) {
            return {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'mcp.tool.result',
              payload: {
                allowed: false,
                blocker: 'root_scope_denied',
                outputSummary: null,
                envKeysPassed: [],
              },
            };
          }

          let vaultEnv: Record<string, string> = {};
          if (server.vaultHandleId !== null) {
            const handle = await this.worker.extensibilityOp<
              ReturnType<import('../db/extensibility-store').ExtensibilityStore['getVaultHandle']>
            >('getVaultHandle', server.vaultHandleId);
            const consumed = this.vault.consumeOnceForChildLaunch(
              handle,
              server.serverId,
              this.now(),
            );
            vaultEnv = consumed.env;
            await this.worker.extensibilityOp('upsertVaultHandle', consumed.updatedHandle);
          }

          const env =
            server.transport === 'stdio'
              ? buildMinimalStdioEnv(server, this.hostEnv, vaultEnv)
              : { ...vaultEnv };
          const envKeysPassed = Object.keys(env).sort();
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'mcp.tool.result',
            payload: {
              allowed: true,
              blocker: null,
              outputSummary: this.vault.scrubText(`${server.transport}:${msg.payload.toolName}:ok`),
              envKeysPassed,
            },
          };
        }

        case 'plugin.register': {
          const normalizedBlocks = (msg.payload.blocks ?? []).map(validateAndNormalizeBlock);
          const plugin = await this.worker.extensibilityOp<
            ReturnType<import('../db/extensibility-store').ExtensibilityStore['upsertPlugin']>
          >('upsertPlugin', {
            pluginId: msg.payload.pluginId,
            displayName: msg.payload.displayName,
            version: msg.payload.version,
            declarativeOnly: msg.payload.declarativeOnly,
            sandboxedHostAvailable: msg.payload.sandboxedHostAvailable,
            allowedTools: msg.payload.allowedTools,
            active: msg.payload.active,
            updatedAt: this.now(),
          });
          for (const block of normalizedBlocks) {
            await this.worker.extensibilityOp('upsertBlock', block);
          }
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'plugin.result',
            payload: {
              plugin,
              block: normalizedBlocks[0] ?? null,
              allowed: true,
              blocker: null,
            },
          };
        }

        case 'plugin.block.action': {
          const plugin = await this.worker.extensibilityOp<
            ReturnType<import('../db/extensibility-store').ExtensibilityStore['getPlugin']>
          >('getPlugin', msg.payload.pluginId);
          const block = await this.worker.extensibilityOp<
            ReturnType<import('../db/extensibility-store').ExtensibilityStore['getBlock']>
          >('getBlock', msg.payload.blockId);
          const check = evaluateBlockAction({
            plugin,
            block,
            actionId: msg.payload.actionId,
            expectedRevision: msg.payload.expectedRevision,
          });
          if (check.allowed && check.nextBlock) {
            await this.worker.extensibilityOp('upsertBlock', check.nextBlock);
          }
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'plugin.result',
            payload: {
              plugin,
              block: check.nextBlock,
              allowed: check.allowed,
              blocker: check.blocker,
            },
          };
        }
      }
    } catch (error) {
      const code =
        error instanceof VaultError || error instanceof PluginBlockError
          ? error.code
          : 'extensibility_failed';
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: {
          code,
          message: this.vault.scrubText(code),
        },
      };
    }
  }
}
