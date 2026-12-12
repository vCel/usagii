import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import type { PendingApprovalItem } from '@usagii/shared';
import { Timeline } from '../src/components/chat/Timeline';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import {
  type ChecklistBlockPayload,
  registerDefaultChatInlineBlocks,
} from '../src/features/chat/ChatInlineBlocks';
import { FileExplorerPane } from '../src/features/explorer/FileExplorerPane';
import { InspectorContent, type InspectorSubagentItem } from '../src/features/inspector';
import { registerJitInstallBlock } from '../src/features/tools/JitInstallCard';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import {
  BottomDrawerHost,
  type BottomDrawerTabState,
  InlineBlockHost,
  isModalOverlayActive,
  MAX_RIGHT_PANES,
  ModalHost,
  type RightPaneColumnState,
  RightSplitHost,
  resetModalOverlayState,
} from '../src/primitives';
import { createBottomPaneRegistry } from '../src/registries/bottomPaneRegistry';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';
import { createModalRegistry } from '../src/registries/modalRegistry';
import { createRightPaneRegistry } from '../src/registries/rightPaneRegistry';

function makeTurn(index: number, overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return {
    turnId: `turn-${index}`,
    presetId: 'builder',
    presetVersion: 1,
    route: 'acp',
    harnessId: 'opencode',
    model: 'sonnet',
    effort: 'default',
    permission: 'ask',
    prompt: `User prompt ${index}`,
    parts: [{ ordinal: 0, kind: 'text', text: `User prompt ${index}` }],
    assistantText: `Assistant response number ${index}`,
    thoughtText: '',
    tools: [],
    activity: [],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status: 'completed',
    reason: 'done',
    needsReview: false,
    lastSeq: '1',
    byteEnd: 0,
    startedAt: 1_700_000_000_000 + index * 1000,
    endedAt: 1_700_000_000_500 + index * 1000,
    ...overrides,
  };
}

function makeFakeChatSession(options: {
  turns: readonly HydratedTurn[];
  pendingApprovals?: readonly PendingApprovalItem[];
  onRespondApproval?: (requestId: string, decision: string) => void;
}): ChatSession {
  return {
    harnesses: () => [
      {
        harnessId: 'opencode',
        displayName: 'OpenCode',
        availability: 'available',
        blocker: null,
        verifiedVersion: '2.1.0',
        enforceableReadOnly: true,
        isCustom: false,
        supportsModel: false,
        supportsEffort: false,
        customEndpointStyles: [],
      },
    ],
    modelsByHarness: () => ({}),
    threads: () => [],
    threadFilter: () => 'active',
    activeThreadId: () => 'thread-1',
    activeThread: () => ({
      threadId: 'thread-1',
      title: 'Test Thread',
      archived: false,
      pinned: false,
      turns: options.turns,
    }),
    streamingTextByTurn: () => ({}),
    pendingApprovals: () => options.pendingApprovals ?? [],
    checklistItems: () => [],
    checklistStale: () => false,
    highlightedAnchor: () => null,
    savedNotes: () => [],
    sideChat: () => [],
    thumbsUp: () => ({}),
    setThreadFilter: async () => {},
    createThread: async () => 'thread-1',
    openThread: async () => {},
    setThreadArchived: async () => {},
    setThreadPinned: async () => {},
    sendTurn: async () => null,
    stopTurn: async () => {},
    retryTurn: async () => {},
    respondToApproval: async (requestId: string, decision: string) => {
      options.onRespondApproval?.(requestId, decision);
    },
    toggleChecklistItem: async () => {},
    refreshChecklist: async () => {},
    commentOnPassage: () => {},
    openSideChat: () => {},
    addPassageToNotes: () => {},
    togglePassageThumbsUp: () => {},
    highlightAnchor: () => {},
    splitFromTurn: async () => {},
    promoteSideChat: async () => {},
    discardSideChat: () => {},
    clearError: () => {},
    error: () => null,
    directRouteConfigured: () => false,
    setOpenRouterKey: async () => false,
    removeOpenRouterKey: async () => {},
    setPreset: () => {},
    selectedPreset: () => 'builder',
  } as unknown as ChatSession;
}

describe('UI Primitive & Registry Alignment', () => {
  afterEach(() => {
    resetModalOverlayState();
    cleanup();
  });

  test('Timeline collapses long user prompts with or without hydrated parts', () => {
    const longText = 'Long user prompt. '.repeat(20).trim();
    const mixedText = 'One\nTwo\nThree\nFour\nFive';
    const image = {
      kind: 'image',
      digest: 'a'.repeat(64),
      mediaType: 'image/png',
      width: 1,
      height: 1,
      label: 'diagram.png',
    } as const;
    const session = makeFakeChatSession({
      turns: [
        makeTurn(1, {
          prompt: longText,
          parts: [{ ordinal: 0, kind: 'text', text: longText }],
        }),
        makeTurn(2, {
          prompt: `${mixedText}[image: diagram.png]After`,
          parts: [
            { ordinal: 0, kind: 'text', text: mixedText },
            { ordinal: 1, ...image },
            { ordinal: 2, kind: 'text', text: 'After' },
          ],
        }),
        makeTurn(3, { prompt: longText, parts: [] }),
        makeTurn(4),
        makeTurn(5, {
          prompt: `[image: ${longText}]`,
          parts: [{ ordinal: 0, ...image, label: longText }],
        }),
      ],
    });
    const [collapse, setCollapse] = createSignal(true);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} collapseLongUserMessages={collapse()} />
      </PrimitiveI18nProvider>
    ));
    const bubble = (turn: number): HTMLElement => {
      const el = view.container.querySelector(
        `[data-turn-id="turn-${turn}"] .ura-chat-user-bubble`,
      );
      if (!(el instanceof HTMLElement)) throw new Error(`Missing bubble for turn ${turn}`);
      return el;
    };
    const collapsed = (turn: number) => bubble(turn).querySelector('.ura-chat-user-collapsed');

    expect(bubble(1).textContent).toContain(longText);
    const disclosureState = (turn: number) => ({
      collapsed: collapsed(turn) !== null,
      showMore: within(bubble(turn)).queryByRole('button', { name: 'Show more' }) !== null,
    });
    expect({
      textPart: disclosureState(1),
      mixedParts: disclosureState(2),
      legacyPrompt: disclosureState(3),
    }).toEqual({
      textPart: { collapsed: true, showMore: true },
      mixedParts: { collapsed: true, showMore: true },
      legacyPrompt: { collapsed: true, showMore: true },
    });
    expect(within(bubble(4)).queryByRole('button', { name: 'Show more' })).toBeNull();
    expect(within(bubble(5)).queryByRole('button', { name: 'Show more' })).toBeNull();

    const mixed = within(bubble(2));
    fireEvent.click(mixed.getByRole('button', { name: 'Show more' }));
    expect(collapsed(2)).toBeNull();
    expect(bubble(2).textContent).toContain(`${mixedText}[image: diagram.png]After`);
    expect(collapsed(1)).not.toBeNull();
    fireEvent.click(mixed.getByRole('button', { name: 'Show less' }));
    expect(collapsed(2)).not.toBeNull();

    setCollapse(false);
    expect(view.queryAllByRole('button', { name: 'Show more' })).toHaveLength(0);
    expect(view.container.querySelector('.ura-chat-user-collapsed')).toBeNull();
  });

  test('Timeline virtualizes long 60-turn streams with @tanstack/solid-virtual and dispatches inline blocks via InlineBlockHost', async () => {
    const approvalDecisions: Array<{ id: string; decision: string }> = [];
    const customRegistry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(customRegistry);
    registerJitInstallBlock(customRegistry, {
      onInstallAndContinue: async () => {},
    });

    const turns = Array.from({ length: 60 }, (_, i) =>
      makeTurn(i, {
        ...(i === 1
          ? {
              thoughtText: 'Evaluating file diffs',
              activity: [{ kind: 'thought', id: 'thought-1', text: 'Evaluating file diffs' }],
              tools: [
                {
                  toolCallId: 'tc-diff-1',
                  title: 'Patch Result',
                  toolKind: 'edit',
                  status: 'completed',
                  summary: '+12 -3 packages/ui/Timeline.tsx',
                  exitCode: 0,
                },
              ],
              approvals: [
                {
                  requestId: 'req-recorded-1',
                  toolCallId: 'tc-rec-1',
                  toolKey: 'shell.exec',
                  title: 'Run tests',
                  toolKind: 'exec',
                  decision: 'allow_once',
                },
              ],
            }
          : {}),
      }),
    );

    const session = makeFakeChatSession({
      turns,
      pendingApprovals: [
        {
          requestId: 'req-pending-1',
          turnId: 'turn-0',
          toolCallId: 'tc-pending-1',
          toolKey: 'fs.write',
          title: 'Write configuration',
          toolKind: 'edit',
        },
      ],
      onRespondApproval: (id, decision) => {
        approvalDecisions.push({ id, decision });
      },
    });

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Timeline session={session} inlineBlocks={customRegistry} />
      </PrimitiveI18nProvider>
    ));

    const track = view.container.querySelector('[data-virtualized-timeline="true"]');
    expect(track).toBeTruthy();

    // Windowed DOM: 60 logical turns renders strictly fewer than 60 article nodes in DOM.
    const renderedArticles = view.container.querySelectorAll('article[data-turn-id]');
    expect(renderedArticles.length).toBeGreaterThan(0);
    expect(renderedArticles.length).toBeLessThan(60);

    // Pending approval mounted inside <InlineBlockHost kind="approval-gate" /> + <EmbeddedSection />.
    const pendingHost = view.container.querySelector(
      '[data-inline-block-host="pending-approvals"][data-inline-block-kind="approval-gate"]',
    );
    expect(pendingHost).toBeTruthy();
    expect(pendingHost?.querySelector('[data-embedded-section="true"]')).toBeTruthy();
    fireEvent.click(within(pendingHost as HTMLElement).getByRole('button', { name: 'Allow once' }));
    expect(approvalDecisions).toEqual([{ id: 'req-pending-1', decision: 'allow_once' }]);

    // Reasoning pill, inline diff, and recorded approval all route through <InlineBlockHost />.
    const reasoningHost = view.container.querySelector(
      '[data-inline-block-host="reasoning-turn-1"][data-inline-block-kind="reasoning-pill"]',
    );
    const diffHost = view.container.querySelector(
      '[data-inline-block-host="tool-turn-1-tc-diff-1"][data-inline-block-kind="inline-diff"]',
    );
    const recordedHost = view.container.querySelector(
      '[data-inline-block-host="approval-turn-1-req-recorded-1"][data-inline-block-kind="approval-gate"]',
    );
    expect(reasoningHost).toBeTruthy();
    expect(diffHost).toBeTruthy();
    expect(diffHost?.textContent).toContain('+12 -3 packages/ui/Timeline.tsx');
    expect(recordedHost).toBeTruthy();
  });

  test('Timeline keeps a tool turn approval in the mounted gate until its row is virtualized in', () => {
    const approvalDecisions: Array<{ id: string; decision: string }> = [];
    const toolActivity = (index: number) => [
      {
        kind: 'tool' as const,
        id: `activity-${index}`,
        toolCallId: `tc-activity-${index}`,
        title: 'Run command',
        toolKind: 'exec',
        status: 'completed',
      },
    ];
    const turns = Array.from({ length: 60 }, (_, index) =>
      makeTurn(index, index === 1 || index === 49 ? { activity: toolActivity(index) } : {}),
    );
    const session = makeFakeChatSession({
      turns,
      pendingApprovals: [
        {
          requestId: 'req-mounted',
          turnId: 'turn-1',
          toolCallId: 'tc-mounted',
          toolKey: 'shell.exec',
          title: 'Approval on mounted turn',
          toolKind: 'exec',
        },
        {
          requestId: 'req-offscreen',
          turnId: 'turn-49',
          toolCallId: 'tc-offscreen',
          toolKey: 'fs.write',
          title: 'Approval on offscreen turn',
          toolKind: 'edit',
        },
      ],
      onRespondApproval: (id, decision) => {
        approvalDecisions.push({ id, decision });
      },
    });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));

    const gate = (): HTMLElement | null =>
      view.container.querySelector<HTMLElement>(
        '[data-inline-block-host="pending-approvals"][data-inline-block-kind="approval-gate"]',
      );
    const reasoning = (turnId: string): HTMLElement | null =>
      view.container.querySelector<HTMLElement>(
        `[data-inline-block-host="reasoning-${turnId}"][data-inline-block-kind="reasoning-pill"]`,
      );
    const hasPending = (host: HTMLElement | null, requestId: string): boolean =>
      Boolean(host?.querySelector(`[data-pending-approval="${requestId}"]`));

    // turn-1 is inside the initial virtual window; turn-49 has no mounted row at all.
    expect(view.container.querySelector('article[data-turn-id="turn-1"]')).not.toBeNull();
    expect(view.container.querySelector('article[data-turn-id="turn-49"]')).toBeNull();
    expect(hasPending(reasoning('turn-1'), 'req-mounted')).toBe(true);
    expect(hasPending(gate(), 'req-mounted')).toBe(false);
    expect(hasPending(gate(), 'req-offscreen')).toBe(true);

    // The always-mounted gate still responds for the offscreen tool turn.
    const approvalGate = gate();
    if (!approvalGate) throw new Error('Missing pending approvals gate');
    fireEvent.click(within(approvalGate).getByRole('button', { name: 'Allow once' }));
    expect(approvalDecisions).toEqual([{ id: 'req-offscreen', decision: 'allow_once' }]);

    // Scroll turn-49 into the virtual window: its approval moves inline, the other moves out.
    const feed = view.container.querySelector<HTMLElement>('.ura-chat-feed');
    if (!feed) throw new Error('Missing chat feed viewport');
    Object.defineProperties(feed, {
      scrollHeight: { value: 60 * 244, configurable: true },
      clientHeight: { value: 900, configurable: true },
    });
    feed.scrollTop = 49 * 244;
    fireEvent.scroll(feed);

    expect(view.container.querySelector('article[data-turn-id="turn-49"]')).not.toBeNull();
    expect(view.container.querySelector('article[data-turn-id="turn-1"]')).toBeNull();
    expect(hasPending(reasoning('turn-49'), 'req-offscreen')).toBe(true);
    expect(hasPending(gate(), 'req-offscreen')).toBe(false);
    expect(hasPending(gate(), 'req-mounted')).toBe(true);
  });

  test('Timeline keeps all 60 prompt dots in a dedicated shared scroll viewport', () => {
    const turns = Array.from({ length: 60 }, (_, index) => makeTurn(index));
    const session = makeFakeChatSession({ turns });
    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));

    const navigator = view.getByRole('navigation', { name: 'Prompt navigator' });
    const dots = within(navigator).getAllByRole('button');
    expect(dots.map((dot) => dot.getAttribute('aria-label'))).toEqual(
      turns.map((_, index) => `Jump to prompt ${index + 1}`),
    );
    expect(dots[0]?.getAttribute('data-tooltip')).toBe('User prompt 0');
    expect(dots[59]?.getAttribute('data-tooltip')).toBe('User prompt 59');

    const chatFeed = view.container.querySelector('.ura-scrollbar-viewport.ura-chat-feed');
    expect(chatFeed).not.toBeNull();
    const frames = navigator.querySelectorAll<HTMLDivElement>('.ura-scrollbar-frame.smart-scroll');
    expect(frames).toHaveLength(1);
    const viewports = navigator.querySelectorAll<HTMLElement>('.ura-scrollbar-viewport');
    expect(viewports).toHaveLength(1);
    const [viewport] = viewports;
    expect(viewport!.parentElement).toBe(frames.item(0));
    expect(viewport).not.toBe(chatFeed);
    expect(within(viewport!).getAllByRole('button')).toEqual(dots);
  });

  test('Timeline hides the prompt navigator for one turn or when explicitly disabled', () => {
    const i18n = createI18n('en');
    for (const [turnCount, enabled] of [
      [1, true],
      [2, false],
    ] as const) {
      const turns = Array.from({ length: turnCount }, (_, index) => makeTurn(index));
      const session = makeFakeChatSession({ turns });
      const view = render(() => (
        <PrimitiveI18nProvider i18n={i18n}>
          <Timeline session={session} promptNavigator={enabled} />
        </PrimitiveI18nProvider>
      ));

      expect(view.queryByRole('navigation', { name: 'Prompt navigator' })).toBeNull();
      view.unmount();
    }
  });

  test('Timeline exposes New output away from the tail and activation follows the stream again', () => {
    for (const promptNavigator of [true, false]) {
      const [streamingTextByTurn, setStreamingText] = createSignal<Record<string, string>>({});
      const session = {
        ...makeFakeChatSession({ turns: [makeTurn(0), makeTurn(1, { status: 'open' })] }),
        streamingTextByTurn,
      };
      const view = render(() => (
        <PrimitiveI18nProvider i18n={createI18n('en')}>
          <Timeline session={session} promptNavigator={promptNavigator} />
        </PrimitiveI18nProvider>
      ));
      const feed = view.container.querySelector<HTMLElement>('.ura-chat-feed')!;
      Object.defineProperties(feed, {
        scrollHeight: { value: 800 },
        clientHeight: { value: 100 },
      });
      feed.scrollTop = 200;
      fireEvent.scroll(feed);
      setStreamingText({ 'turn-1': 'New response' });

      fireEvent.click(view.getByRole('button', { name: 'Jump to new output' }));
      expect(feed.scrollTop).toBeGreaterThanOrEqual(700);
      setStreamingText({ 'turn-1': 'New response continues' });
      expect(view.queryByRole('button', { name: 'Jump to new output' })).toBeNull();
      view.unmount();
    }
  });

  test('prompt navigator styles bound the pill and keep the scrollable dots from shrinking', async () => {
    // The Bun DOM cannot measure the pill or dot list.
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const navigator = css.match(/\.ura-prompt-nav \{([^}]+)\}/)?.[1];
    const dots = css.match(/\.ura-prompt-nav-dots \{([^}]+)\}/)?.[1];
    const button = css.match(/\.ura-prompt-nav-btn \{([^}]+)\}/)?.[1];

    expect(navigator).toContain(
      'max-block-size: calc(100% - var(--ura-prompt-nav-top-inset) - var(--ura-space-3));',
    );
    expect(navigator).toContain('box-sizing: border-box;');
    expect(navigator).toContain('inset-inline-start: var(--ura-space-2);');
    expect(navigator).toContain('border: 0;');
    expect(navigator).toContain('background: transparent;');
    expect(dots).toContain('display: flex;');
    expect(dots).toContain('flex-direction: column;');
    expect(dots).toContain('align-items: center;');
    expect(dots).toContain('gap: 2px;');
    expect(dots).toContain('padding: 2px;');
    expect(button).toContain('flex-shrink: 0;');
  });

  test('prompt navigator reserves left-side feed space only when present and clears the floating header', async () => {
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const gutter = css.match(
      /:has\(> \.ura-prompt-nav\) > \.ura-scrollbar-frame > \.ura-chat-feed \{([^}]+)\}/,
    )?.[1];
    const navigator = css.match(/\.ura-prompt-nav \{([^}]+)\}/)?.[1];
    const headerless = css.match(
      /\[data-no-floating-header="true"\] \.ura-prompt-nav \{([^}]+)\}/,
    )?.[1];

    expect(gutter).toContain('padding-inline-start:');
    expect(gutter).toContain('var(--ura-prompt-nav-width)');
    expect(navigator).toContain('inline-size: var(--ura-prompt-nav-width);');
    expect(navigator).toContain(
      '--ura-prompt-nav-top-inset: calc(var(--ura-control-height) + var(--ura-space-3));',
    );
    expect(navigator).toContain(
      'inset-block-start: calc(50% + (var(--ura-prompt-nav-top-inset) - var(--ura-space-3)) / 2);',
    );
    expect(headerless).toContain('--ura-prompt-nav-top-inset: var(--ura-space-3);');
  });

  test('short timelines let a full prompt target extend into the reserved composer gutter', async () => {
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const timeline = css.match(/:has\(> \.ura-prompt-nav\) \{([^}]+)\}/)?.[1];
    const feedFrame = css.match(
      /:has\(> \.ura-prompt-nav\) > \.ura-scrollbar-frame \{([^}]+)\}/,
    )?.[1];
    const navigator = css.match(/\.ura-prompt-nav \{([^}]+)\}/)?.[1];

    expect(timeline).toContain('container-type: size;');
    expect(timeline).toContain('overflow: visible;');
    expect(feedFrame).toContain('overflow: clip;');
    expect(navigator).toContain('min-block-size: 16px;');
    expect(navigator).toContain(
      'calc((var(--ura-prompt-nav-top-inset) + var(--ura-space-3)) / 2 - 50cqh)',
    );
  });

  test('prompt navigator shares its clearance gutter with the composer', async () => {
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const sharedGutter = css.match(
      /:has\(> \.ura-prompt-nav\) \+ \.ura-chat-composer,\s*:has\(> \.ura-prompt-nav\) > \.ura-scrollbar-frame > \.ura-chat-feed \{([^}]+)\}/,
    )?.[1];

    expect(sharedGutter).toContain('padding-inline-start: max(');
    expect(sharedGutter).toContain('var(--ura-prompt-nav-width)');
  });

  test('prompt navigator paints idle dots with contrast and preserves the forced system color', async () => {
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const dot = css.match(/\.ura-prompt-nav-btn::before \{([^}]+)\}/)?.[1];
    const forced = css.match(
      /@media \(forced-colors: active\) \{\s*\.ura-prompt-nav-btn::before,[^{]+\{([^}]+)\}/,
    )?.[1];

    expect(dot).toContain('background: var(--ura-border-strong);');
    expect(forced).toContain('forced-color-adjust: none;');
    expect(forced).toContain('background: CanvasText;');
  });

  test('prompt navigator keeps compact 5px dots inside 16px square pointer targets', async () => {
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    const target = css.match(/\.ura-prompt-nav-btn \{([^}]+)\}/)?.[1];
    const dot = css.match(/\.ura-prompt-nav-btn::before \{([^}]+)\}/)?.[1];

    expect(target).toContain('width: 16px;');
    expect(target).toContain('height: 16px;');
    expect(target).toContain('place-items: center;');
    expect(dot).toContain('width: 5px;');
    expect(dot).toContain('height: 5px;');
  });

  test('Timeline renders inline error callout when a turn fails with an expired API key', () => {
    const session = makeFakeChatSession({
      turns: [
        makeTurn(0, {
          status: 'stopped',
          needsReview: true,
          reason: 'interrupted',
          assistantText: '',
          errorCode: 'auth_expired',
          errorMessage:
            'API key expired or invalid. Update your credentials in Settings → Providers.',
        }),
      ],
    });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} />
      </PrimitiveI18nProvider>
    ));

    const alert = view.getByRole('alert');
    expect(alert.textContent).toContain('API key expired or invalid');
    view.unmount();
  });

  test('shared motion.css zeroes duration and delay (never clears animation name) for instant and reduced motion', async () => {
    const css = await Bun.file(new URL('../src/styles/motion.css', import.meta.url)).text();
    const instantBlock = css.match(/data-instant-motion="true"\][^{]*::after \{([^}]+)\}/)?.[1];
    expect(instantBlock).toContain('animation-duration: 0ms !important;');
    expect(instantBlock).toContain('transition-duration: 0ms !important;');
    expect(instantBlock).not.toContain('animation: none');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('[data-reduced-motion="true"]');
    const index = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
    expect(index).not.toContain('uraModalEnter');
    expect(index).not.toContain('uraModalBackdropIn');
  });

  test('RightSplitHost enforces MAX_RIGHT_PANES = 2, auto-collapses empty panes, hosts Context Inspector with collapsible Subagents, and shares PaneTabBar with BottomDrawerHost', async () => {
    const toggledShortcuts: number[] = [];
    const subagents: InspectorSubagentItem[] = [
      {
        id: 'sub-1',
        name: 'Sonnet Reviewer',
        role: 'PR Reviewer',
        model: 'claude-sonnet',
        status: 'running',
      },
    ];
    const session = makeFakeChatSession({ turns: [makeTurn(0)] });

    const rightRegistry = createRightPaneRegistry([
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div data-testid="right-browser">Browser View</div>,
      },
      {
        kind: 'terminal',
        label: 'Terminal',
        allowMultiple: true,
        component: () => <div data-testid="right-terminal">Side Terminal</div>,
      },
      {
        kind: 'context-inspector',
        label: 'Inspector',
        allowMultiple: false,
        component: () => <InspectorContent session={session} subagents={subagents} />,
      },
    ]);

    const bottomRegistry = createBottomPaneRegistry([
      {
        kind: 'terminal',
        label: 'Bottom Terminal',
        allowMultiple: false,
        component: () => <div data-testid="bottom-terminal">Bottom Terminal View</div>,
      },
    ]);

    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      {
        id: 'pane-1',
        flexGrow: 0.35,
        activeTabId: 't-insp',
        tabs: [{ id: 't-insp', kind: 'context-inspector', closable: true }],
      },
      {
        id: 'pane-2',
        flexGrow: 0.35,
        activeTabId: 't-brw',
        tabs: [{ id: 't-brw', kind: 'browser', closable: true }],
      },
      {
        // 3rd pane must be capped out because MAX_RIGHT_PANES = 2.
        id: 'pane-3',
        flexGrow: 0.3,
        activeTabId: 't-term',
        tabs: [{ id: 't-term', kind: 'terminal', closable: true }],
      },
    ]);

    const [bottomOpen, setBottomOpen] = createSignal(true);
    const [bottomTabs, setBottomTabs] = createSignal<readonly BottomDrawerTabState[]>([
      { id: 'bt-1', kind: 'terminal', closable: true },
    ]);

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <div>
          <RightSplitHost
            panes={panes()}
            registry={rightRegistry}
            onSelectTab={() => {}}
            onCloseTab={(paneId, tabId) => {
              setPanes((prev) =>
                prev
                  .slice(0, MAX_RIGHT_PANES)
                  .map((p) =>
                    p.id === paneId ? { ...p, tabs: p.tabs.filter((t) => t.id !== tabId) } : p,
                  ),
              );
            }}
            onSpawnTab={() => {}}
            onSplitRight={() => {}}
          />
          <BottomDrawerHost
            open={bottomOpen()}
            tabs={bottomTabs()}
            activeTabId="bt-1"
            registry={bottomRegistry}
            onSelectTab={() => {}}
            onCloseTab={(tabId) => {
              setBottomTabs((prev) => prev.filter((t) => t.id !== tabId));
              setBottomOpen(false);
            }}
            onSpawnTab={() => {}}
            onToggleShortcut={() => {
              toggledShortcuts.push(1);
            }}
          />
        </div>
      </PrimitiveI18nProvider>
    ));

    expect(MAX_RIGHT_PANES).toBe(2);
    expect(view.container.querySelectorAll('[data-right-pane-id]')).toHaveLength(2);
    expect(view.queryByTestId('right-terminal')).toBeNull();
    expect(view.getByText('Sonnet Reviewer')).toBeTruthy();

    // Collapsible Subagents section in Context Inspector.
    const subagentsToggle = view.getByRole('button', { name: /Subagents/i });
    expect(subagentsToggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(subagentsToggle);
    expect(subagentsToggle.getAttribute('aria-expanded')).toBe('false');

    // BottomDrawerHost shares <PaneTabBar /> and renders active terminal view.
    expect(view.getByTestId('bottom-terminal')).toBeTruthy();

    // Ctrl+` fires onToggleShortcut on BottomDrawerHost.
    const drawer = view.container.querySelector('[data-bottom-drawer-host="true"]') as HTMLElement;
    expect(drawer).toBeTruthy();
    fireEvent.keyDown(drawer, { key: '`', ctrlKey: true });
    expect(toggledShortcuts).toHaveLength(1);

    // Closing last tab in pane-2 auto-collapses pane-2 down to 1 pane.
    const pane2 = view.container.querySelector('[data-right-pane-id="pane-2"]') as HTMLElement;
    const closeBtn = within(pane2).getByRole('button', { name: /close/i });
    fireEvent.click(closeBtn);
    await waitFor(() => {
      expect(view.container.querySelectorAll('[data-right-pane-id]')).toHaveLength(1);
    });
  });

  test('ChecklistBlock renders via InlineBlockHost and forwards toggle & stale refresh callbacks', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);

    const toggled: Array<{ itemId: string; revision: number; nextChecked: boolean }> = [];
    let refreshed = 0;

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <InlineBlockHost<ChecklistBlockPayload>
          id="stream-checklist-1"
          kind="checklist"
          registry={registry}
          payload={{
            stale: true,
            plan: [{ content: 'Audit primitives', status: 'completed', priority: 'medium' }],
            items: [
              { itemId: 'chk-1', label: 'Wire FileExplorerPane', checked: false, revision: 2 },
            ],
            onToggle: (itemId, revision, nextChecked) => {
              toggled.push({ itemId, revision, nextChecked });
            },
            onRefresh: () => {
              refreshed += 1;
            },
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const host = view.container.querySelector(
      '[data-inline-block-host="stream-checklist-1"][data-inline-block-kind="checklist"]',
    );
    expect(host).toBeTruthy();
    expect(host?.querySelector('[data-collapsible-card="true"]')).toBeTruthy();
    expect(view.getByText('1/2')).toBeTruthy();

    fireEvent.click(view.getByRole('button', { name: 'Wire FileExplorerPane' }));
    expect(toggled).toEqual([{ itemId: 'chk-1', revision: 2, nextChecked: true }]);

    fireEvent.click(view.getByRole('button', { name: 'Refresh checklist' }));
    expect(refreshed).toBe(1);
  });

  test('FileExplorerPane mounts via RightPaneRegistry and RightSplitHost disables Split Right at MAX_RIGHT_PANES', async () => {
    const openedDirs: string[] = [];
    const openedFiles: string[] = [];
    const [relPath, setRelPath] = createSignal('');
    const [preview, setPreview] = createSignal<{
      relPath: string;
      isBinary: boolean;
      truncated: boolean;
      content: string;
    } | null>(null);

    const workspaceSession = {
      activeWorktreePath: () => 'C:/repo/usagii',
      explorerRelPath: relPath,
      explorerEntries: () => [
        { name: 'src', relPath: 'src', isDir: true, sizeBytes: 0 },
        { name: 'README.md', relPath: 'README.md', isDir: false, sizeBytes: 42 },
      ],
      previewFile: preview,
      openExplorerDir: async (next: string) => {
        openedDirs.push(next);
        setRelPath(next);
      },
      openExplorerFile: async (next: string) => {
        openedFiles.push(next);
        setPreview({
          relPath: next,
          isBinary: false,
          truncated: false,
          content: '# usagii',
        });
      },
    } as unknown as WorkspaceSession;

    const rightRegistry = createRightPaneRegistry([
      {
        kind: 'file-explorer',
        label: 'Explorer',
        allowMultiple: false,
        component: () => <FileExplorerPane session={workspaceSession} />,
      },
      {
        kind: 'browser',
        label: 'Browser',
        allowMultiple: true,
        component: () => <div>Browser</div>,
      },
    ]);

    const [panes, setPanes] = createSignal<readonly RightPaneColumnState[]>([
      { id: 'pane-1', activeTabId: 't-exp', tabs: [{ id: 't-exp', kind: 'file-explorer' }] },
      { id: 'pane-2', activeTabId: 't-brw', tabs: [{ id: 't-brw', kind: 'browser' }] },
    ]);

    const i18n = createI18n('en');
    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <RightSplitHost
          panes={panes()}
          registry={rightRegistry}
          onSelectTab={() => {}}
          onCloseTab={(paneId, tabId) => {
            setPanes((prev) =>
              prev.map((p) =>
                p.id === paneId ? { ...p, tabs: p.tabs.filter((t) => t.id !== tabId) } : p,
              ),
            );
          }}
          onSpawnTab={() => {}}
          onSplitRight={() => {}}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.container.querySelector('[data-file-explorer-pane="true"]')).toBeTruthy();

    fireEvent.click(
      view.container.querySelector('[data-explorer-entry="src"]') as HTMLButtonElement,
    );
    expect(openedDirs).toEqual(['src']);

    fireEvent.click(
      view.container.querySelector('[data-explorer-entry="README.md"]') as HTMLButtonElement,
    );
    await waitFor(() => {
      expect(openedFiles).toEqual(['README.md']);
      expect(
        view.container.querySelector('[data-explorer-preview="README.md"]')?.textContent,
      ).toContain('# usagii');
    });

    // At MAX_RIGHT_PANES = 2, Split Right is disabled in the PaneTabBar More menu.
    const moreBtn = view.container.querySelector(
      '[data-right-pane-id="pane-1"] [data-pane-more-trigger="true"]',
    ) as HTMLButtonElement;
    fireEvent.click(moreBtn);
    const splitRightBtn = view.container.querySelector(
      '[data-split-right-trigger="true"]',
    ) as HTMLButtonElement;
    expect(splitRightBtn.disabled).toBe(true);
  });

  test('ModalHost coordinates setModalOverlayActive(true/false) across modal open/close lifecycles', () => {
    const transitions: boolean[] = [];
    const modalRegistry = createModalRegistry([
      {
        id: 'confirm',
        title: 'Confirm Action',
        size: 'sm',
        dismissible: true,
        component: (modalProps) => (
          <button type="button" onClick={modalProps.onClose}>
            Done
          </button>
        ),
      },
    ]);

    const [stack, setStack] = createSignal<readonly { instanceId: string; modalId: 'confirm' }[]>(
      [],
    );

    const view = render(() => (
      <ModalHost
        stack={stack()}
        registry={modalRegistry}
        onClose={(id) => {
          setStack((prev) => prev.filter((item) => item.instanceId !== id));
        }}
        onModalOverlayActiveChange={(active) => transitions.push(active)}
      />
    ));

    expect(isModalOverlayActive()).toBe(false);

    setStack([{ instanceId: 'm-1', modalId: 'confirm' }]);
    expect(isModalOverlayActive()).toBe(true);
    expect(transitions).toEqual([true]);

    fireEvent.click(view.getByRole('button', { name: 'Done' }));
    expect(stack()).toHaveLength(0);
    expect(isModalOverlayActive()).toBe(false);
    expect(transitions).toEqual([true, false]);
  });

  test('PaneTabBar implements Zero-Shift Corner-Pinned Concentric Tab Hybrid geometry', async () => {
    const tokens = await Bun.file(new URL('../src/styles/tokens.css', import.meta.url)).text();
    const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();

    expect(tokens).toContain('--ura-radius-panel: 16px;');
    expect(css).toContain('padding: 0 12px 0 0;');
    expect(css).toContain('--ura-tab-top-radius: max(4px, calc(var(--ura-radius-panel) - 6px));');
    expect(css).toContain(
      '--ura-tab-flush-radius: calc(var(--ura-radius-panel) - var(--ura-hairline));',
    );
    expect(css).toContain('border: var(--ura-hairline) solid transparent;');
    expect(css).toContain('.ura-pane-tab-bar .ura-strip-tab:first-child,');
    const stripTabBlock =
      css.match(
        /\.ura-pane-tab-bar \.ura-strip-tab,\s*\.ura-browser-tab-strip \.ura-strip-tab\s*\{[^}]+\}/,
      )?.[0] ?? '';
    expect(stripTabBlock).toContain('height: 36px;');
    expect(css).toContain('border-top: 0;');
    expect(css).toContain('border-top-left-radius: var(--ura-tab-flush-radius);');
    expect(css).toContain(
      '.ura-pane-tab-bar .ura-strip-tab:not(:first-child)[data-active="true"]::before,',
    );
    expect(css).not.toContain('height: 37px;');
  });
});
