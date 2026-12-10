import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { Timeline } from '../src/components/chat/Timeline';
import { ThinkingBlock } from '../src/components/chat/thinking/ThinkingBlock';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { registerDefaultChatInlineBlocks } from '../src/features/chat/ChatInlineBlocks';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedActivity, HydratedTurn } from '../src/lib/chat-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import type { WorkspaceSession } from '../src/lib/workspace-session';
import { createInlineBlockRegistry } from '../src/registries/inlineBlockRegistry';

function makeTurn(overrides: Partial<HydratedTurn> = {}): HydratedTurn {
  return {
    turnId: 'turn-1',
    presetId: 'builder',
    presetVersion: 1,
    route: 'acp',
    harnessId: 'opencode',
    model: 'sonnet',
    effort: 'default',
    permission: 'ask',
    prompt: 'Run tests and edit',
    parts: [{ ordinal: 0, kind: 'text', text: 'Run tests and edit' }],
    assistantText: 'Done.',
    thoughtText: 'Check the suite.',
    tools: [
      {
        toolCallId: 'tc-run',
        title: 'npm test',
        toolKind: 'execute',
        status: 'completed',
        summary: 'All green',
        exitCode: 0,
      },
      {
        toolCallId: 'tc-edit',
        title: 'Patch',
        toolKind: 'edit',
        status: 'completed',
        summary: '+1 -1 src/app.ts',
      },
    ],
    activity: [
      { kind: 'thought', id: 'thought-1', text: 'Check the suite.' },
      {
        kind: 'tool',
        id: 'tool:tc-run',
        toolCallId: 'tc-run',
        title: 'npm test',
        toolKind: 'execute',
        status: 'completed',
        summary: 'All green',
        exitCode: 0,
        command: 'npm test',
      },
      {
        kind: 'tool',
        id: 'tool:tc-edit',
        toolCallId: 'tc-edit',
        title: 'Patch',
        toolKind: 'edit',
        status: 'completed',
        summary: '+1 -1 src/app.ts',
        paths: ['src/app.ts'],
      },
    ],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status: 'completed',
    reason: 'done',
    needsReview: false,
    lastSeq: '1',
    byteEnd: 0,
    startedAt: 1_700_000_000_000,
    endedAt: 1_700_000_000_500,
    ...overrides,
  };
}

function makeSession(turn: HydratedTurn): ChatSession {
  return {
    harnesses: () => [],
    modelsByHarness: () => ({}),
    threads: () => [],
    threadFilter: () => 'active',
    activeThreadId: () => 'thread-1',
    activeThread: () => ({
      threadId: 'thread-1',
      title: 'Test Thread',
      archived: false,
      pinned: false,
      turns: [turn],
    }),
    streamingTextByTurn: () => ({}),
    pendingApprovals: () => [],
    checklistItems: () => [],
    checklistStale: () => false,
    highlightedAnchor: () => null,
    savedNotes: () => [],
    sideChat: () => [],
    thumbsUp: () => ({}),
    selectedPreset: () => 'builder',
    directRouteConfigured: () => false,
    error: () => null,
  } as unknown as ChatSession;
}

afterEach(cleanup);

test.each([
  ['git commit -m example', false],
  ['cd C:/other && git commit -m example', false],
  ['git -C C:/other commit -m example', false],
  ['git -C "C:/my repo" commit -m example && git -C C:/other push', false],
  ['git -C "C:/my repo" commit -m example', true],
])(
  'shows the inline Git graph only for an explicit active-worktree command: %s',
  (command, show) => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const workspaceSession = {
      activeWorktreePath: () => 'C:\\my repo',
      gitStatus: () => ({ branch: 'main' }),
      commits: () => [
        {
          oid: 'abcdef1234567890',
          shortOid: 'abcdef1',
          author: 'Alice',
          dateIso: '2026-11-22T10:00:00Z',
          subject: 'Active worktree commit',
        },
      ],
    } as unknown as WorkspaceSession;
    const tool = {
      kind: 'tool',
      id: 'tool:git',
      toolCallId: 'git',
      toolKind: 'execute',
      status: 'completed',
      command,
      title: 'git commit',
    } as const;
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={makeSession(makeTurn({ tools: [tool], activity: [tool] }))}
          workspaceSession={workspaceSession}
          inlineBlocks={registry}
        />
      </PrimitiveI18nProvider>
    ));

    expect(Boolean(view.queryByText('Active worktree commit'))).toBe(show);
    expect(Boolean(view.queryByRole('button', { name: /Active worktree commit/ }))).toBe(false);
  },
);

describe('tool rows render once, at their chronological place', () => {
  test('activity-backed tools do not also render as standalone inline-diff rows', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={makeSession(makeTurn())}
          inlineBlocks={registry}
          onOpenParallel={() => {}}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.container.querySelectorAll('[data-inline-block-kind="inline-diff"]').length).toBe(
      0,
    );
    expect(view.container.querySelectorAll('[data-tool-call]').length).toBe(0);
    expect(view.container.textContent?.match(/Exit code: 0/g)?.length ?? 0).toBe(1);
  });

  test('the compact execute row hides Exit code: 0 on the collapsed row and expands to show command, output, and exit code', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={makeSession(makeTurn())} inlineBlocks={registry} />
      </PrimitiveI18nProvider>
    ));

    const runRow = [...view.container.querySelectorAll<HTMLElement>('.ura-tool-row')].find((row) =>
      row.textContent?.includes('npm test'),
    );
    expect(runRow).toBeTruthy();
    const rowBtn = runRow?.querySelector('.ura-tool-row-btn') as HTMLElement;
    expect(rowBtn.querySelector('.ura-tool-exit-chip')).toBeNull();
    expect(runRow?.textContent).toContain('Exit code: 0');
    fireEvent.click(rowBtn);
    expect(runRow?.querySelector('code')?.textContent).toContain('$ npm test');
    expect(runRow?.querySelector('pre')?.textContent).toBe('All green');
  });

  test.each([1, 2])('keeps expanded output during live updates with %i tool rows', (rowCount) => {
    const [activity, setActivity] = createSignal<readonly HydratedActivity[]>(
      makeTurn().activity.slice(0, 1 + rowCount),
    );
    const view = render(() => (
      <ThinkingBlock live activity={activity()} plan={[]} thoughtText="" />
    ));
    fireEvent.click(
      view.getByRole('button', { name: rowCount === 1 ? 'Used 1 tool' : 'Used 2 tools' }),
    );
    const runButton = () => view.getByRole('button', { name: /npm test/ });
    const button = runButton();
    fireEvent.click(button);
    expect(view.getByText('All green')).toBeTruthy();

    setActivity((items) => [...items, { kind: 'thought', id: 'thought-2', text: 'Next step.' }]);
    expect(runButton()).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByText('All green')).toBeTruthy();

    setActivity((items) =>
      items.map((item) =>
        item.kind === 'tool' && item.toolCallId === 'tc-run'
          ? { ...item, summary: 'Updated output' }
          : item,
      ),
    );
    expect(runButton()).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(view.getByText('Updated output')).toBeTruthy();
  });

  test('Walkthrough stays only on the edit row and is not repeated', () => {
    const registry = createInlineBlockRegistry();
    registerDefaultChatInlineBlocks(registry);
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={makeSession(makeTurn())}
          inlineBlocks={registry}
          onOpenParallel={() => {}}
        />
      </PrimitiveI18nProvider>
    ));

    const walkthroughs = [...view.container.querySelectorAll('button')].filter(
      (button) => button.textContent?.trim() === 'Walkthrough →',
    );
    expect(walkthroughs.length).toBe(1);
    const editRow = walkthroughs[0]?.closest<HTMLElement>('.ura-tool-row');
    expect(editRow?.textContent).toContain('Edited app.ts');
  });
});
