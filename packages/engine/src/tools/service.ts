import {
  type Message,
  type OptionalToolSpec,
  type OptionalToolsMessage,
  optionalToolSpecSchema,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import type { InstalledToolRow } from '../db/installed-tools-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import { getGatedBrowserToolSchemas } from './schema-gating';
import { ToolManager, type ToolManagerOptions } from './tool-manager';

export type OptionalToolsInboundMessage = Extract<
  OptionalToolsMessage,
  {
    readonly type: 'tools.optional.probe' | 'tools.optional.install' | 'tools.optional.schemas.get';
  }
>;

export const OPTIONAL_TOOLS_INBOUND_TYPES = new Set<string>([
  'tools.optional.probe',
  'tools.optional.install',
  'tools.optional.schemas.get',
]);

export interface OptionalToolsServiceOptions {
  readonly worker?: SqliteWorkerClient;
  readonly toolManager?: ToolManager;
  readonly toolManagerOptions?: Omit<ToolManagerOptions, 'db' | 'store'>;
}

/**
 * @primitive OptionalToolsService
 * @invariants
 * - Never probes the filesystem or spawns package managers on construction or engine boot (`wasProbed()` remains `false` until an explicit `tools.optional.*` command arrives).
 * - Delegates SQLite `installed_tools` reads/writes through `SqliteWorkerClient` (`installedToolsOp`) so database I/O stays off the streaming loop.
 * - Gates LLM browser tool schemas on `playwrightEnabled` AND live `ToolManager` readiness (`status === 'ready'`).
 * @consumers `EnginePipeServer`, `main.ts`, `BrowserSettingsPanel`, `<JitInstallCard />`
 */
export class OptionalToolsService {
  readonly toolManager: ToolManager;

  constructor(options: OptionalToolsServiceOptions = {}) {
    if (options.toolManager) {
      this.toolManager = options.toolManager;
      return;
    }

    const { worker } = options;
    this.toolManager = new ToolManager({
      ...options.toolManagerOptions,
      ...(worker
        ? {
            store: {
              getTool: (toolId) =>
                worker.installedToolsOp<InstalledToolRow | null>('getTool', { toolId }),
              upsertTool: (spec, installDir) =>
                worker.installedToolsOp<void>('upsertTool', { spec, installDir }),
            },
          }
        : {}),
    });
  }

  async handleCommand(msg: OptionalToolsInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'tools.optional.probe': {
        const tool = await this.toolManager.probe(msg.payload.toolId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'tools.optional.state',
          payload: { tool: optionalToolSpecSchema.parse(tool) },
        };
      }

      case 'tools.optional.install': {
        let tool: OptionalToolSpec;
        try {
          tool = await this.toolManager.install(msg.payload.toolId);
        } catch (err) {
          const cached = this.toolManager.getCachedSpec(msg.payload.toolId);
          if (cached?.status !== 'error') {
            throw err;
          }
          tool = cached;
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'tools.optional.state',
          payload: { tool: optionalToolSpecSchema.parse(tool) },
        };
      }

      case 'tools.optional.schemas.get': {
        const schemas = await getGatedBrowserToolSchemas({
          toolManager: this.toolManager,
          playwrightEnabledInProfile: msg.payload.playwrightEnabled,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'tools.optional.schemas',
          payload: { schemas: [...schemas] },
        };
      }
    }
  }
}
