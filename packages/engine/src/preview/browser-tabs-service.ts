import { type BrowserTabsRestorePlan, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import type { SqliteWorkerClient } from '../db/worker-client';

export type BrowserTabsInboundMessage = Extract<
  Message,
  { readonly type: 'browser.tabs.load' | 'browser.tabs.save' }
>;

export const BROWSER_TABS_INBOUND_TYPES = new Set<string>([
  'browser.tabs.load',
  'browser.tabs.save',
]);

/**
 * Engine pipe handler for per-project browser tab persistence and lazy restore.
 */
export class BrowserTabsService {
  private readonly worker: SqliteWorkerClient;

  constructor(options: { readonly worker: SqliteWorkerClient }) {
    this.worker = options.worker;
  }

  async handleCommand(msg: BrowserTabsInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'browser.tabs.load': {
        const plan = await this.worker.browserTabsOp<BrowserTabsRestorePlan>('loadProjectTabs', {
          projectId: msg.payload.projectId,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'browser.tabs.state',
          payload: {
            projectId: msg.payload.projectId,
            tabs: plan.tabs,
            activeIndex: plan.activeIndex,
            fallbackUsed: plan.fallbackUsed,
          },
        };
      }

      case 'browser.tabs.save': {
        await this.worker.browserTabsOp('saveProjectTabs', {
          projectId: msg.payload.projectId,
          state: msg.payload.state,
        });
        const plan = await this.worker.browserTabsOp<BrowserTabsRestorePlan>('loadProjectTabs', {
          projectId: msg.payload.projectId,
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'browser.tabs.state',
          payload: {
            projectId: msg.payload.projectId,
            tabs: plan.tabs,
            activeIndex: plan.activeIndex,
            fallbackUsed: plan.fallbackUsed,
          },
        };
      }
    }
  }
}
