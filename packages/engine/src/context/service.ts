import {
  type ContextSettings,
  type ContextStats,
  type Message,
  PROTOCOL_VERSION,
  type SwitchPreflight,
  type SwitchReplayMode,
} from '@usagii/shared';
import type { LocalCache } from '../cache/local-cache';
import type { SqliteWorkerClient } from '../db/worker-client';
import type { CompactionOutcome } from './background-compactor';

export type ContextInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'context.settings.get'
      | 'context.settings.update'
      | 'context.stats.get'
      | 'context.cache.clear'
      | 'context.switch.preflight'
      | 'context.compact.run';
  }
>;

export const CONTEXT_INBOUND_TYPES = new Set<string>([
  'context.settings.get',
  'context.settings.update',
  'context.stats.get',
  'context.cache.clear',
  'context.switch.preflight',
  'context.compact.run',
]);

export interface ContextChatDelegate {
  preflightSwitch(input: {
    readonly threadId: string;
    readonly targetRoute: 'fake' | 'openrouter' | 'acp';
    readonly targetHarnessId: string | null;
    readonly targetModelId?: string;
    readonly targetProviderId?: string;
    readonly replayMode?: SwitchReplayMode;
  }): Promise<SwitchPreflight>;
  runManualCompaction(threadId: string): Promise<CompactionOutcome>;
}

export class ContextService {
  constructor(
    private readonly options: {
      readonly worker: SqliteWorkerClient;
      readonly localCache: LocalCache;
      readonly chatDelegate?: ContextChatDelegate;
    },
  ) {}

  async handleCommand(msg: ContextInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'context.settings.get': {
        const settings = await this.options.worker.contextOp<ContextSettings>('getContextSettings');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.settings',
          payload: { settings },
        };
      }
      case 'context.settings.update': {
        const settings = await this.options.worker.contextOp<ContextSettings>(
          'updateContextSettings',
          msg.payload.settings,
        );
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.settings',
          payload: { settings },
        };
      }
      case 'context.stats.get': {
        const stats = await this.options.localCache.getStats();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.stats',
          payload: stats,
        };
      }
      case 'context.cache.clear': {
        await this.options.localCache.clear(msg.payload.namespace);
        const stats: ContextStats = await this.options.localCache.getStats();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.stats',
          payload: stats,
        };
      }
      case 'context.switch.preflight': {
        if (!this.options.chatDelegate) {
          throw new Error('context_chat_delegate_unavailable');
        }
        const preflight = await this.options.chatDelegate.preflightSwitch(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.switch.preflight.result',
          payload: preflight,
        };
      }
      case 'context.compact.run': {
        if (!this.options.chatDelegate) {
          throw new Error('context_chat_delegate_unavailable');
        }
        const outcome = await this.options.chatDelegate.runManualCompaction(msg.payload.threadId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'context.compact.result',
          payload: {
            threadId: msg.payload.threadId,
            compacted: outcome.compacted,
            checkpointId: outcome.checkpointId,
            summaryTokens: outcome.summaryTokens,
            sourceTokens: outcome.sourceTokens,
            ...(outcome.reason ? { reason: outcome.reason } : {}),
          },
        };
      }
    }
  }
}
