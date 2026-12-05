import { describe, expect, test } from 'bun:test';
import {
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
  type SubagentRunState,
} from '@usagii/shared';
import {
  ensureDefaultChatInlineBlocks,
  registerDefaultChatInlineBlocks,
} from '../src/features/chat/ChatInlineBlocks';
import {
  createEngineIpc,
  createRecentIdSet,
  ENGINE_RECONNECTED_EVENT,
  GENUI_FRAME_EVENT,
} from '../src/lib/engine-ipc';
import { createOrderedDraft, insertTextAt, type OrderedDraftState } from '../src/lib/ordered-draft';
import { type SubagentPromptPort, sendSubagentPrompt } from '../src/lib/subagent-prompt';
import { resolveSubagentSideChatPlacement } from '../src/lib/subagent-side-chat';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

function makeRun(overrides: Partial<SubagentRunState> = {}): SubagentRunState {
  return {
    runId: 'run-1',
    profileId: 'explore',
    status: 'running',
    currentStep: 1,
    totalSteps: 2,
    steps: [
      { index: 1, label: 'Search', status: 'running' },
      { index: 2, label: 'Summarize', status: 'pending' },
    ],
    startedAt: 1000,
    ...overrides,
  };
}

function draftText(draft: OrderedDraftState): string {
  return draft.parts.map((part) => ('text' in part ? part.text : `[${part.kind}]`)).join('');
}

describe('subagent inline block registration (no env gate)', () => {
  test('registerDefaultChatInlineBlocks always registers subagent-card and disposes it', () => {
    const registry = createInlineBlockRegistry();
    const dispose = registerDefaultChatInlineBlocks(registry);
    expect(registry.has('subagent-card')).toBe(true);
    expect(registry.has('checklist')).toBe(true);
    dispose();
    expect(registry.has('subagent-card')).toBe(false);
  });

  test('ensureDefaultChatInlineBlocks always registers subagent-card', () => {
    const registry = createInlineBlockRegistry();
    ensureDefaultChatInlineBlocks(registry);
    expect(registry.has('subagent-card')).toBe(true);
  });
});

describe('engine-ipc subscribeSubagent dedupe', () => {
  test('createRecentIdSet rejects repeats and evicts the oldest id past capacity', () => {
    const ids = createRecentIdSet(2);
    expect(ids.add('a')).toBe(true);
    expect(ids.add('a')).toBe(false);
    expect(ids.add('b')).toBe(true);
    expect(ids.add('c')).toBe(true);
    // 'a' was evicted by 'c', so it is new again.
    expect(ids.add('a')).toBe(true);
    expect(ids.add('c')).toBe(false);
  });

  test('delivers each subagent.update envelope id once even when both sockets push it', async () => {
    let handler: ((payload: unknown) => void) | undefined;
    const ipc = createEngineIpc(
      async () => undefined,
      async (event, cb) => {
        if (event === GENUI_FRAME_EVENT) handler = cb;
        return () => {
          handler = undefined;
        };
      },
    );
    const received: string[] = [];
    const unsubscribe = ipc.subscribeSubagent?.((payload) => {
      received.push(`${payload.run.runId}:${payload.run.status}`);
    });
    await Promise.resolve();
    expect(handler).toBeDefined();

    const frame = (id: string, run: SubagentRunState): string =>
      encodeMessage({
        v: PROTOCOL_VERSION,
        id,
        type: 'subagent.update',
        payload: {
          threadId: '11111111-1111-4111-8111-111111111111',
          turnId: '22222222-2222-4222-8222-222222222222',
          run,
        },
      } as Message);

    const first = frame('push-1', makeRun());
    handler?.(first);
    handler?.(first);
    handler?.(frame('push-2', makeRun({ status: 'completed' })));
    handler?.(frame('push-2', makeRun({ status: 'completed' })));

    expect(received).toEqual(['run-1:running', 'run-1:completed']);
    unsubscribe?.();
  });
});

describe('engine-ipc onEngineReconnected', () => {
  test('relays the reconnect event until disposed, then unlistens', async () => {
    let handler: ((payload: unknown) => void) | undefined;
    let unlistened = 0;
    const ipc = createEngineIpc(
      async () => undefined,
      async (event, cb) => {
        if (event === ENGINE_RECONNECTED_EVENT) handler = cb;
        return () => {
          unlistened += 1;
          handler = undefined;
        };
      },
    );
    let calls = 0;
    const stop = ipc.onEngineReconnected?.(() => {
      calls += 1;
    });
    await Promise.resolve();
    handler?.(null);
    expect(calls).toBe(1);
    stop?.();
    expect(unlistened).toBe(1);
    expect(handler).toBeUndefined();
  });

  test('disposing before listen resolves still unlistens and never fires', async () => {
    let handler: ((payload: unknown) => void) | undefined;
    let unlistened = 0;
    const ipc = createEngineIpc(
      async () => undefined,
      async (_event, cb) => {
        handler = cb;
        return () => {
          unlistened += 1;
        };
      },
    );
    let calls = 0;
    const stop = ipc.onEngineReconnected?.(() => {
      calls += 1;
    });
    stop?.();
    await Promise.resolve();
    await Promise.resolve();
    expect(unlistened).toBe(1);
    handler?.(null);
    expect(calls).toBe(0);
  });
});

describe('sendSubagentPrompt', () => {
  function makePort(overrides: Partial<SubagentPromptPort> = {}) {
    let draft = insertTextAt(createOrderedDraft(), 'half-typed user text');
    const sent: string[] = [];
    const steered: string[] = [];
    const port: SubagentPromptPort = {
      activeThreadId: () => 't-1',
      isTurnRunning: () => false,
      currentDraft: () => draft,
      updateCurrentDraft: (updater) => {
        draft = updater(draft);
      },
      sendCurrentDraft: async () => {
        sent.push(draftText(draft));
        draft = createOrderedDraft();
      },
      sendMidStream: async (_mode, prompt) => {
        steered.push(prompt);
        return true;
      },
      ...overrides,
    };
    return { port, sent, steered, draft: () => draft };
  }

  test('sends only the explicit prompt and restores the user draft afterwards', async () => {
    const harness = makePort();
    const before = harness.draft();
    await sendSubagentPrompt(harness.port, 'Retry the Explore subagent task.');
    expect(harness.sent).toEqual(['Retry the Explore subagent task.']);
    expect(harness.draft()).toBe(before);
    expect(draftText(harness.draft())).toBe('half-typed user text');
  });

  test('restores the user draft even when sending fails', async () => {
    const harness = makePort({
      sendCurrentDraft: async () => {
        throw new Error('boom');
      },
    });
    const before = harness.draft();
    await expect(sendSubagentPrompt(harness.port, 'follow up')).rejects.toThrow('boom');
    expect(harness.draft()).toBe(before);
  });

  test('steers a running turn with the explicit text and never touches the draft', async () => {
    const harness = makePort({ isTurnRunning: () => true });
    const before = harness.draft();
    await sendSubagentPrompt(harness.port, '[Explore] look again');
    expect(harness.steered).toEqual(['[Explore] look again']);
    expect(harness.sent).toEqual([]);
    expect(harness.draft()).toBe(before);
  });

  test('serializes concurrent sendSubagentPrompt calls without clobbering the user draft', async () => {
    let resolveFirst: (() => void) | undefined;
    let calls = 0;
    const harness = makePort({
      sendCurrentDraft: async () => {
        calls += 1;
        harness.sent.push(
          harness
            .draft()
            .parts.map((p) => (p.kind === 'text' ? p.text : ''))
            .join(''),
        );
        if (calls === 1) {
          await new Promise<void>((r) => {
            resolveFirst = r;
          });
        }
        harness.port.updateCurrentDraft(() => ({
          parts: [],
          undoStack: [],
          redoStack: [],
          nextSeq: 1,
        }));
      },
    });
    const before = harness.draft();
    const p1 = sendSubagentPrompt(harness.port, 'first prompt');
    const p2 = sendSubagentPrompt(harness.port, 'second prompt');
    await new Promise((r) => setTimeout(r, 10));
    resolveFirst?.();
    await Promise.all([p1, p2]);
    expect(harness.sent).toEqual(['first prompt', 'second prompt']);
    expect(harness.draft()).toBe(before);
  });
});

describe('resolveSubagentSideChatPlacement', () => {
  test('opens a split only when no right pane exists', () => {
    expect(resolveSubagentSideChatPlacement([])).toEqual({ action: 'open-split' });
  });

  test('adds a tab to the first open pane instead of replacing its root tab', () => {
    const panes = [
      { id: 'primary', tabs: [{ id: 'primary-root', kind: 'browser' }] },
      { id: 'secondary', tabs: [{ id: 'split-tab-1', kind: 'terminal' }] },
    ];
    expect(resolveSubagentSideChatPlacement(panes)).toEqual({
      action: 'spawn-tab',
      paneId: 'primary',
    });
  });

  test('focuses an existing subagent-chat tab in any pane', () => {
    const panes = [
      { id: 'primary', tabs: [{ id: 'primary-root', kind: 'browser' }] },
      {
        id: 'secondary',
        tabs: [
          { id: 'split-tab-1', kind: 'terminal' },
          { id: 'split-tab-2', kind: 'subagent-chat' },
        ],
      },
    ];
    expect(resolveSubagentSideChatPlacement(panes)).toEqual({
      action: 'select',
      paneId: 'secondary',
      tabId: 'split-tab-2',
    });
  });
});
