import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { SendQueueMode, ThreadListItem } from '@usagii/shared';
import { Composer } from '../src/components/chat/Composer';
import { ThreadSidebar } from '../src/components/chat/ThreadSidebar';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { GlobalToastStack } from '../src/components/primitives/shared';
import {
  type InlineDiffPayload,
  type InlineQuestionPayload,
  registerDefaultChatInlineBlocks,
} from '../src/features/chat/ChatInlineBlocks';
import { DiffHunkActions, formatHunkReference } from '../src/features/diff/DiffHunkActions';
import { InspectorContent } from '../src/features/inspector';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';
import type { PayloadOf } from '../src/lib/engine-ipc';
import { createOrderedDraft, type OrderedDraftState } from '../src/lib/ordered-draft';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { ChatWorkspace } from '../src/pages/ChatWorkspace';
import { InlineBlockHost } from '../src/primitives';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

afterEach(cleanup);

async function waitForCondition(check: () => boolean, tries = 50): Promise<void> {
  for (let i = 0; i < tries; i += 1) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 0));
  }
  throw new Error('condition not reached');
}

function makeBaseChatSession(
  options: {
    readonly threads?: readonly ThreadListItem[];
    readonly activeTurns?: readonly HydratedTurn[];
    readonly permission?: 'full' | 'ask' | 'read_only';
    readonly initialDraftText?: string;
  } = {},
): {
  session: ChatSession;
  getDraftText: () => string;
  setPermissionSignal: (p: 'full' | 'ask' | 'read_only') => void;
} {
  const [draft, setDraft] = createSignal<OrderedDraftState>(
    createOrderedDraft(options.initialDraftText ?? ''),
  );
  const [permission, setPermission] = createSignal<'full' | 'ask' | 'read_only' | null>(
    options.permission ?? 'ask',
  );
  const threads = options.threads ?? [];
  const turns = options.activeTurns ?? [];

  const session = {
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
    threads: () => threads,
    threadFilter: () => 'active',
    activeThreadId: () => threads[0]?.threadId ?? 'thread-1',
    activeThread: () => ({
      threadId: threads[0]?.threadId ?? 'thread-1',
      title: 'Test Thread',
      archived: false,
      pinned: false,
      turns,
    }),
    streamingTextByTurn: () => ({}),
    pendingApprovals: () => [],
    checklistItems: () => [],
    checklistStale: () => false,
    highlightedAnchor: () => null,
    savedNotes: () => [],
    sideChat: () => [],
    thumbsUp: () => ({}),
    searchQuery: () => '',
    searchHits: () => [],
    preset: () => 'builder',
    route: () => 'fake',
    selectedHarnessId: () => null,
    modelId: () => null,
    providerId: () => null,
    effort: () => 'default',
    permission,
    renderMode: () => 'auto',
    errorCode: () => null,
    contextTokens: () => 1000,
    localFavorites: () => ({}),
    isLocalFavorite: () => false,
    harnessPicker: () => ({ order: [], hidden: [] }),
    setHarnessPicker: () => {},
    defaultNewSession: () => null,
    currentDraft: draft,
    updateCurrentDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => {
      setDraft((prev) => updater(prev));
    },
    setPermission: (next: 'full' | 'ask' | 'read_only' | null) => setPermission(next),
    setPreset: () => {},
    setEffort: () => {},
    setRoute: () => {},
    setSelectedHarnessId: () => {},
    setModelId: () => {},
    setProviderId: () => {},
    setLocalFavorite: () => {},
    setDefaultNewSession: () => {},
    sendCurrentDraft: async () => null,
    stopActiveTurn: async () => {},
    selectThread: async () => {},
    createAndOpenThread: async () => 'thread-2',
    setFilter: async () => {},
    search: async () => {},
    setThreadArchived: async () => {},
    setThreadPinned: async () => {},
  } as unknown as ChatSession;

  return {
    session,
    getDraftText: () =>
      draft()
        .parts.map((p) => (p.kind === 'text' ? p.text : ''))
        .join(''),
    setPermissionSignal: (p) => setPermission(p),
  };
}

describe('Codex-inspired ergonomics & execution UI', () => {
  test('InlineQuestionCard mounts via InlineBlockHost and submits option chip or free text', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const answers: Array<{ id: string; text: string; optionId?: string }> = [];

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InlineBlockHost<InlineQuestionPayload>
          id="q-1"
          kind="inline_question"
          registry={registry}
          payload={{
            questionId: 'q-1',
            prompt: 'Which test runner should I use?',
            options: [
              { id: 'bun', label: 'Bun test' },
              { id: 'vitest', label: 'Vitest' },
            ],
            allowFreeText: true,
            onAnswer: (id, answer) => {
              answers.push({ id, ...answer });
            },
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.getByText('Which test runner should I use?')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Bun test' }));
    expect(answers).toEqual([{ id: 'q-1', optionId: 'bun', text: 'Bun test' }]);
    expect(view.getByText('Answered: Bun test')).toBeTruthy();

    // Free-text fallback on a second card
    const freeAnswers: string[] = [];
    const view2 = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InlineBlockHost<InlineQuestionPayload>
          id="q-2"
          kind="inline_question"
          registry={registry}
          payload={{
            questionId: 'q-2',
            prompt: 'Target branch name?',
            options: [],
            allowFreeText: true,
            onAnswer: (_id, answer) => {
              freeAnswers.push(answer.text);
            },
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const input = view2.getByPlaceholderText('Or type a custom answer…') as HTMLInputElement;
    fireEvent.input(input, { target: { value: 'feat/codex-ergonomics' } });
    fireEvent.click(view2.getByRole('button', { name: 'Send answer' }));
    expect(freeAnswers).toEqual(['feat/codex-ergonomics']);
  });

  test('InlineQuestionCard rolls back the optimistic answer when an async onAnswer rejects', async () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InlineBlockHost<InlineQuestionPayload>
          id="q-async"
          kind="inline_question"
          registry={registry}
          payload={{
            questionId: 'q-async',
            prompt: 'Which runner?',
            options: [{ id: 'bun', label: 'Bun test' }],
            allowFreeText: true,
            onAnswer: () => Promise.reject(new Error('rejected')),
          }}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'Bun test' }));
    expect(view.getByText('Answered: Bun test')).toBeTruthy();
    await waitFor(() => expect(view.queryByText('Answered: Bun test')).toBeNull());
    expect(view.getByRole('button', { name: 'Bun test' }).hasAttribute('disabled')).toBe(false);
  });

  test('ThreadSidebar shows supervision status dots and omits raw +N -M diff badges', () => {
    const threads: ThreadListItem[] = [
      {
        threadId: '11111111-1111-4111-8111-111111111111',
        title: 'Active Review Thread',
        archived: false,
        pinned: false,
        updatedAt: 100,
        activeTurnId: null,
        reviewStatus: 'needs_review',
        diffStats: { additions: 14, deletions: 3 },
      },
      {
        threadId: '22222222-2222-4222-8222-222222222222',
        title: 'Idle Thread',
        archived: false,
        pinned: false,
        updatedAt: 90,
        activeTurnId: null,
        reviewStatus: 'idle',
      },
    ];
    const { session } = makeBaseChatSession({ threads });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar session={session} envKind="local" onToggleEnv={() => {}} />
      </PrimitiveI18nProvider>
    ));

    expect(view.queryByText('+14')).toBeNull();
    expect(view.queryByText('-3')).toBeNull();
    expect(view.container.querySelector('[data-status="needs_review"]')).toBeTruthy();
    expect(view.container.querySelector('[data-status="idle"]')).toBeTruthy();
    expect(view.queryByRole('button', { name: 'Needs Review (1)' })).toBeNull();
    expect(view.getByText('Active Review Thread')).toBeTruthy();
    expect(view.getByText('Idle Thread')).toBeTruthy();
  });

  test('ThreadSidebar replaces timestamp with a spinner-only running indicator when active', () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const threads: ThreadListItem[] = [
      {
        threadId: '11111111-1111-4111-8111-111111111111',
        title: 'Live Thread',
        archived: false,
        pinned: false,
        updatedAt: nowSec,
        activeTurnId: 'turn-live-99',
        reviewStatus: 'idle',
      },
      {
        threadId: '22222222-2222-4222-8222-222222222222',
        title: 'Background Active Thread',
        archived: false,
        pinned: false,
        updatedAt: nowSec,
        activeTurnId: null,
        reviewStatus: 'running',
      },
      {
        threadId: '33333333-3333-4333-8333-333333333333',
        title: 'Finished Thread',
        archived: false,
        pinned: false,
        updatedAt: nowSec,
        activeTurnId: null,
        reviewStatus: 'idle',
      },
    ];
    const { session } = makeBaseChatSession({ threads });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ThreadSidebar session={session} envKind="local" onToggleEnv={() => {}} />
      </PrimitiveI18nProvider>
    ));

    const rows = Array.from(view.container.querySelectorAll('.ura-thread-row'));
    const liveRow = rows.find((row) => row.textContent?.includes('Live Thread'));
    const statusRunningRow = rows.find((row) =>
      row.textContent?.includes('Background Active Thread'),
    );
    const idleRow = rows.find((row) => row.textContent?.includes('Finished Thread'));

    for (const activeRow of [liveRow, statusRunningRow]) {
      expect(activeRow).toBeTruthy();
      expect(
        activeRow?.querySelector('.ura-thread-trail-slot .ura-thread-running-spinner'),
      ).toBeTruthy();
      expect(activeRow?.querySelector('.ura-thread-status-dot')).toBeNull();
      expect(activeRow?.querySelector('.ura-thread-age')).toBeNull();
      expect(activeRow?.textContent).not.toContain('Running');
      expect(
        activeRow
          ?.querySelector('.ura-thread-running-indicator[role="img"]')
          ?.getAttribute('aria-label'),
      ).toBe('Running');
      expect(activeRow?.querySelector('[role="status"]')).toBeNull();
    }

    expect(idleRow).toBeTruthy();
    expect(idleRow?.querySelector('.ura-thread-running-spinner')).toBeNull();
    expect(idleRow?.querySelector('.ura-thread-age')).toBeTruthy();
  });

  test('Composer omits redundant Sandbox readout and + Worktree button while keeping Steer/Queue mid-stream mode', async () => {
    const midStreamCalls: Array<{ mode: SendQueueMode; prompt: string }> = [];
    const activeTurn: HydratedTurn = {
      turnId: 'turn-live-1',
      presetId: 'builder',
      presetVersion: 1,
      route: 'fake',
      harnessId: null,
      model: 'fake',
      effort: 'default',
      permission: 'ask',
      prompt: 'Running',
      parts: [{ ordinal: 0, kind: 'text', text: 'Running' }],
      assistantText: 'Working…',
      thoughtText: '',
      tools: [],
      activity: [],
      plan: [],
      approvals: [],
      handoffs: [],
      unknownVariants: [],
      status: 'open',
      needsReview: false,
      reason: null,
      lastSeq: '1',
      byteEnd: 0,
    };

    const { session, getDraftText } = makeBaseChatSession({
      activeTurns: [activeTurn],
      initialDraftText: 'Please check edge cases',
    });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Composer
          session={session}
          onSendMidStream={async (mode, prompt) => {
            midStreamCalls.push({ mode, prompt });
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.queryByText('Workspace · On-Request')).toBeNull();
    expect(view.queryByRole('button', { name: '+ Worktree' })).toBeNull();

    // Steer vs Queue mid-stream send (single-slot replacement + Ctrl+Enter alternate mode).
    // A synchronous double click hits the in-flight guard: exactly one send.
    const steerBtn = view.getByRole('button', { name: 'Steer active turn' });
    fireEvent.click(steerBtn);
    fireEvent.click(steerBtn);
    expect(midStreamCalls).toEqual([{ mode: 'steer', prompt: 'Please check edge cases' }]);
    await waitForCondition(() => getDraftText() === '');

    session.updateCurrentDraft(() => createOrderedDraft('Please check edge cases'));
    const textarea = view.container.querySelector('textarea');
    expect(textarea).toBeTruthy();
    if (textarea) {
      fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    }
    expect(midStreamCalls).toEqual([
      { mode: 'steer', prompt: 'Please check edge cases' },
      { mode: 'queue', prompt: 'Please check edge cases' },
    ]);
  });

  test('mid-stream send keeps image attachments in the draft and /rewind never becomes a steer', async () => {
    const midStreamCalls: Array<{ mode: SendQueueMode; prompt: string }> = [];
    const rewound: string[] = [];
    const base = {
      presetId: 'builder',
      presetVersion: 1,
      route: 'fake',
      harnessId: null,
      model: 'fake',
      effort: 'default',
      permission: 'ask',
      prompt: 'p',
      parts: [{ ordinal: 0, kind: 'text', text: 'p' }],
      assistantText: '',
      thoughtText: '',
      tools: [],
      activity: [],
      plan: [],
      approvals: [],
      handoffs: [],
      unknownVariants: [],
      needsReview: false,
      lastSeq: '1',
      byteEnd: 0,
    } as const;
    const done = {
      ...base,
      turnId: 'turn-done',
      status: 'completed',
      reason: 'done',
    } as HydratedTurn;
    const live = { ...base, turnId: 'turn-live', status: 'open', reason: null } as HydratedTurn;
    const { session, getDraftText } = makeBaseChatSession({
      activeTurns: [done, live],
      initialDraftText: '/rewind',
    });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Composer
          session={session}
          onSendMidStream={async (mode, prompt) => {
            midStreamCalls.push({ mode, prompt });
          }}
          onRewindTurn={(turnId) => void rewound.push(turnId)}
        />
      </PrimitiveI18nProvider>
    ));
    const textarea = view.container.querySelector('textarea');
    if (textarea) fireEvent.keyDown(textarea, { key: 'Enter' });
    // Neither steered to the agent nor rewound: the engine would refuse while a turn runs, so
    // the Composer shows the busy toast and keeps the draft.
    expect(midStreamCalls).toEqual([]);
    expect(rewound).toEqual([]);
    // Same through the send button (shares the mid-stream path).
    fireEvent.click(view.getByRole('button', { name: 'Steer active turn' }));
    expect(midStreamCalls).toEqual([]);
    expect(getDraftText()).toBe('/rewind');

    // Text + image draft: only the text is queued; the image part stays.
    session.updateCurrentDraft(() => ({
      parts: [
        { id: 'text-1', kind: 'text', text: 'look at this' },
        {
          id: 'img-1',
          kind: 'image',
          slotId: 'slot-1',
          label: 'shot.png',
          mediaType: 'image/png',
          status: 'ready',
        },
      ],
      undoStack: [],
      redoStack: [],
      nextSeq: 3,
    }));
    fireEvent.click(view.getByRole('button', { name: 'Steer active turn' }));
    expect(midStreamCalls).toEqual([{ mode: 'steer', prompt: 'look at this' }]);
    await waitForCondition(() => session.currentDraft().parts.every((p) => p.kind !== 'text'));
    expect(session.currentDraft().parts.map((p) => p.kind)).toEqual(['image']);
  });

  test('DiffHunkActions & InlineDiffBlock format file:Lstart-Lend and inject into composer or revert', () => {
    expect(formatHunkReference('src/app.ts', 12, 18)).toBe('src/app.ts:L12-L18');
    expect(formatHunkReference('src/app.ts', 5)).toBe('src/app.ts:L5');

    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const reverted: string[] = [];
    const asked: string[] = [];

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InlineBlockHost<InlineDiffPayload>
          id="diff-1"
          kind="inline-diff"
          registry={registry}
          payload={{
            toolCallId: 'tc-1',
            title: 'src/app.ts',
            summary: '+2 -1 src/app.ts',
            filePath: 'src/app.ts',
            hunks: [
              {
                hunkId: 'h-1',
                header: '@@ -10,3 +10,4 @@',
                startLine: 10,
                endLine: 13,
                patch: '@@ -10,1 +10,2 @@\n+line\n',
              },
            ],
            onRevertHunk: (_fp, _patch, hunkId) => reverted.push(hunkId),
            onAskHunk: (ref) => asked.push(ref),
          }}
        />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'src/app.ts' }));
    fireEvent.click(view.getByRole('button', { name: 'Revert' }));
    fireEvent.click(view.getByRole('button', { name: 'Ask & Fix' }));
    expect(reverted).toEqual(['h-1']);
    expect(asked).toEqual(['src/app.ts:L10-L13']);

    // InspectorContent hunk injection into composer draft
    const { session, getDraftText } = makeBaseChatSession();
    const workspaceSession = {
      activeProjectId: () => 'proj-1',
      activeWorktreePath: () => 'C:\\repo',
      projects: () => [
        { projectId: 'proj-1', name: 'usagii', rootPath: 'C:\\repo', defaultBranch: 'main' },
      ],
      gitStatus: () => ({ branch: 'main', headOid: 'abc1234', worktrees: [] }),
      diffFiles: () => [
        {
          oldPath: 'packages/ui/src/App.tsx',
          newPath: 'packages/ui/src/App.tsx',
          status: 'modified',
          isBinary: false,
          addedCount: 3,
          removedCount: 1,
          hunks: [
            {
              hunkId: 'h-insp-1',
              header: '@@ -20,2 +20,4 @@',
              oldStart: 20,
              oldLines: 2,
              newStart: 20,
              newLines: 4,
              patch: '@@ -20,2 +20,4 @@\n+x\n',
              lines: [],
            },
          ],
        },
      ],
      diffFileDetails: () => ({}),
      loadFileDiff: async () => null,
      commits: () => [],
      applyHunk: async () => {},
      selectWorktree: async () => {},
    } as unknown as WorkspaceSession;

    const insp = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <InspectorContent session={session} workspaceSession={workspaceSession} />
      </PrimitiveI18nProvider>
    ));
    fireEvent.click(insp.getByRole('button', { name: /Changes/ }));
    fireEvent.click(insp.getByRole('button', { name: 'Ask & Fix' }));
    expect(getDraftText()).toContain('packages/ui/src/App.tsx:L20-L23');
    expect(typeof DiffHunkActions).toBe('function');
  });

  test('Composer /rewind command invokes onRewindTurn with the latest turnId', () => {
    const rewound: string[] = [];
    const completedTurn: HydratedTurn = {
      turnId: 'turn-rewind-1',
      presetId: 'builder',
      presetVersion: 1,
      route: 'fake',
      harnessId: null,
      model: 'fake',
      effort: 'default',
      permission: 'ask',
      prompt: 'Edit file',
      parts: [{ ordinal: 0, kind: 'text', text: 'Edit file' }],
      assistantText: 'Done.',
      thoughtText: '',
      tools: [],
      activity: [],
      plan: [],
      approvals: [],
      handoffs: [],
      unknownVariants: [],
      status: 'completed',
      needsReview: false,
      reason: 'done',
      lastSeq: '1',
      byteEnd: 0,
    };
    const { session, getDraftText } = makeBaseChatSession({
      activeTurns: [completedTurn],
      initialDraftText: '/rewind',
    });

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Composer session={session} onRewindTurn={(turnId) => void rewound.push(turnId)} />
      </PrimitiveI18nProvider>
    ));

    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    expect(rewound).toEqual(['turn-rewind-1']);
    expect(getDraftText()).toBe('');
  });

  test('Composer /rewind targets the latest turn with captured edits when the list is known', () => {
    const mk = (turnId: string): HydratedTurn =>
      ({
        turnId,
        presetId: 'builder',
        presetVersion: 1,
        route: 'fake',
        harnessId: null,
        model: 'fake',
        effort: 'default',
        permission: 'ask',
        prompt: 'p',
        parts: [{ ordinal: 0, kind: 'text', text: 'p' }],
        assistantText: '',
        thoughtText: '',
        tools: [],
        activity: [],
        plan: [],
        approvals: [],
        handoffs: [],
        unknownVariants: [],
        status: 'completed',
        needsReview: false,
        reason: 'done',
        lastSeq: '1',
        byteEnd: 0,
      }) as HydratedTurn;
    const rewound: string[] = [];
    const { session, getDraftText } = makeBaseChatSession({
      activeTurns: [mk('turn-edited'), mk('turn-chat-only')],
      initialDraftText: '/rewind',
    });
    const [captured, setCaptured] = createSignal<ReadonlySet<string>>(new Set(['turn-edited']));
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Composer
          session={session}
          checkpointTurnIds={captured()}
          onRewindTurn={(turnId) => void rewound.push(turnId)}
        />
      </PrimitiveI18nProvider>
    ));
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    expect(rewound).toEqual(['turn-edited']);

    // Nothing captured anywhere: no rewind call, the draft is cleared (toast explains).
    setCaptured(new Set<string>());
    session.updateCurrentDraft(() => createOrderedDraft('/rewind'));
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    expect(rewound).toEqual(['turn-edited']);
    expect(getDraftText()).toBe('');
  });

  test('/rewind with no target never reaches the agent; an image-only draft keeps Stop during a turn', () => {
    const { session, getDraftText } = makeBaseChatSession({ initialDraftText: '/rewind' });
    let sent = 0;
    (session as { sendCurrentDraft: () => Promise<void> }).sendCurrentDraft = async () => {
      sent += 1;
    };
    const rewound: string[] = [];
    const idleView = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Composer session={session} onRewindTurn={(turnId) => void rewound.push(turnId)} />
      </PrimitiveI18nProvider>
    ));
    // No turns and no checkpoint list: the Send button must not post "/rewind" as a prompt.
    fireEvent.click(idleView.getByRole('button', { name: 'Send' }));
    expect(sent).toBe(0);
    expect(rewound).toEqual([]);
    expect(getDraftText()).toBe('');
    cleanup();

    const live = {
      turnId: 'turn-live-img',
      presetId: 'builder',
      presetVersion: 1,
      route: 'fake',
      harnessId: null,
      model: 'fake',
      effort: 'default',
      permission: 'ask',
      prompt: 'p',
      parts: [{ ordinal: 0, kind: 'text', text: 'p' }],
      assistantText: '',
      thoughtText: '',
      tools: [],
      activity: [],
      plan: [],
      approvals: [],
      handoffs: [],
      unknownVariants: [],
      status: 'open',
      needsReview: false,
      reason: null,
      lastSeq: '1',
      byteEnd: 0,
    } as HydratedTurn;
    const running = makeBaseChatSession({ activeTurns: [live] });
    running.session.updateCurrentDraft(() => ({
      parts: [
        {
          id: 'img-1',
          kind: 'image',
          slotId: 'slot-1',
          label: 'shot.png',
          mediaType: 'image/png',
          status: 'ready',
        },
      ],
      undoStack: [],
      redoStack: [],
      nextSeq: 2,
    }));
    const runningView = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Composer session={running.session} onSendMidStream={async () => true} />
      </PrimitiveI18nProvider>
    ));
    expect(runningView.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(runningView.queryByRole('button', { name: 'Steer active turn' })).toBeNull();
  });

  test('ChatWorkspace rewinds only after confirm, pins the thread, and edit refuses a gone item', async () => {
    const done = {
      turnId: 'turn-ws-1',
      presetId: 'builder',
      presetVersion: 1,
      route: 'fake',
      harnessId: null,
      model: 'fake',
      effort: 'default',
      permission: 'ask',
      prompt: 'Edit file',
      parts: [{ ordinal: 0, kind: 'text', text: 'Edit file' }],
      assistantText: 'Done.',
      thoughtText: '',
      tools: [],
      activity: [],
      plan: [],
      approvals: [],
      handoffs: [],
      unknownVariants: [],
      status: 'completed',
      needsReview: false,
      reason: 'done',
      lastSeq: '1',
      byteEnd: 0,
    } as HydratedTurn;
    const { session, getDraftText } = makeBaseChatSession({
      activeTurns: [done],
      initialDraftText: '/rewind',
    });
    const confirms: string[] = [];
    let answer = false;
    const rewinds: Array<{ turnId: string; threadId?: string }> = [];
    const cancels: Array<{ id: string; threadId?: string }> = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ChatWorkspace
          session={session}
          inspectorOpen={false}
          hideHeader
          confirmRewind={async (turnId) => {
            confirms.push(turnId);
            return answer;
          }}
          onRewindTurn={(turnId, threadId) => {
            rewinds.push({ turnId, threadId });
            return null;
          }}
          queuedFollowUps={[
            {
              id: 'q-gone',
              threadId: 'thread-1',
              prompt: 'already sent',
              mode: 'queue',
              status: 'queued',
              createdAt: 1,
            },
          ]}
          onCancelQueued={(id, threadId) => {
            cancels.push({ id, threadId });
            return false; // the engine reports the item was already dispatched
          }}
        />
      </PrimitiveI18nProvider>
    ));

    // Declined confirm: no rewind call.
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitForCondition(() => confirms.length === 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(rewinds).toEqual([]);

    // Accepted confirm: rewind runs for the thread captured before the confirm.
    answer = true;
    session.updateCurrentDraft(() => createOrderedDraft('/rewind'));
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    await waitForCondition(() => rewinds.length === 1);
    expect(rewinds[0]).toEqual({ turnId: 'turn-ws-1', threadId: 'thread-1' });

    // Edit on an item the engine says is gone: the draft is left alone.
    session.updateCurrentDraft(() => createOrderedDraft('my draft'));
    fireEvent.click(view.getByRole('button', { name: 'Edit follow-up' }));
    await waitForCondition(() => cancels.length === 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(cancels[0]).toEqual({ id: 'q-gone', threadId: 'thread-1' });
    expect(getDraftText()).toBe('my draft');
  });
});

describe('ChatWorkspace rewind result toasts', () => {
  const doneTurn = {
    turnId: 'turn-toast-1',
    presetId: 'builder',
    presetVersion: 1,
    route: 'fake',
    harnessId: null,
    model: 'fake',
    effort: 'default',
    permission: 'ask',
    prompt: 'Edit file',
    parts: [{ ordinal: 0, kind: 'text', text: 'Edit file' }],
    assistantText: 'Done.',
    thoughtText: '',
    tools: [],
    activity: [],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status: 'completed',
    needsReview: false,
    reason: 'done',
    lastSeq: '1',
    byteEnd: 0,
  } as HydratedTurn;

  const zeroResult = (
    over: Partial<PayloadOf<'turn.rewind.result'>>,
  ): PayloadOf<'turn.rewind.result'> => ({
    threadId: 'thread-1',
    turnId: 'turn-toast-1',
    rewound: false,
    restoredFiles: [],
    removedFiles: [],
    skippedFiles: [],
    restoredCount: 0,
    removedCount: 0,
    skippedCount: 0,
    truncated: false,
    scope: 'code',
    turnsIncluded: 1,
    ...over,
  });

  /**
   * Runs `/rewind` through ChatWorkspace and returns the toast card carrying `message` that this
   * rewind created: cards already shown when it starts (the toast store outlives `cleanup()`, so a
   * previous rewind's toast may still be displayed) never count.
   */
  async function rewindToast(
    result: PayloadOf<'turn.rewind.result'>,
    message: string,
  ): Promise<HTMLElement> {
    const { session } = makeBaseChatSession({
      activeTurns: [doneTurn],
      initialDraftText: '/rewind',
    });
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <GlobalToastStack />
        <ChatWorkspace
          session={session}
          inspectorOpen={false}
          hideHeader
          confirmRewind={() => Promise.resolve(true)}
          onRewindTurn={() => Promise.resolve(result)}
        />
      </PrimitiveI18nProvider>
    ));
    const before = new Set(view.container.querySelectorAll<HTMLElement>('.ura-toast-card'));
    fireEvent.click(view.getByRole('button', { name: 'Send' }));
    let card: HTMLElement | undefined;
    await waitForCondition(() => {
      card = [...view.container.querySelectorAll<HTMLElement>('.ura-toast-card')].find(
        (el) => !before.has(el) && el.textContent?.includes(message),
      );
      return card !== undefined;
    });
    return card as HTMLElement;
  }

  test('a non-rewound zero-count result without a reason is an error, not "nothing captured"', async () => {
    const card = await rewindToast(
      zeroResult({ outcome: 'partial' }),
      'Rewind could not run (unknown)',
    );
    expect(card.classList.contains('border-safety-error-border')).toBe(true);
  });

  test('a refusal reason is surfaced as an error toast', async () => {
    const card = await rewindToast(
      zeroResult({ outcome: 'refused', refusalReason: 'directory_conflict' }),
      'Rewind could not run (directory_conflict)',
    );
    expect(card.classList.contains('border-safety-error-border')).toBe(true);
  });

  test('no checkpoint, or a completed zero-count rewind, reads as "nothing captured"', async () => {
    const none = await rewindToast(
      zeroResult({ outcome: 'refused', refusalReason: 'no_checkpoint' }),
      'No brokered file edits were captured',
    );
    expect(none.classList.contains('border-border-subtle')).toBe(true);
    cleanup();
    const done = await rewindToast(
      zeroResult({ rewound: true, outcome: 'completed' }),
      'No brokered file edits were captured',
    );
    expect(done.classList.contains('border-border-subtle')).toBe(true);
  });
});
