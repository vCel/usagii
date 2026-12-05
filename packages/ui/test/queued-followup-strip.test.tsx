import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import type { QueuedFollowUpItem } from '@usagii/shared';
import { createSignal } from 'solid-js';
import { Timeline } from '../src/components/chat/Timeline';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { QueuedFollowUpStrip } from '../src/features/chat/QueuedFollowUpStrip';
import { createI18n } from '../src/i18n/catalog';
import type { ChatSession, HydratedTurn } from '../src/lib/chat-session';

afterEach(cleanup);

function makeTurn(turnId: string, status: HydratedTurn['status']): HydratedTurn {
  return {
    turnId,
    presetId: 'builder',
    presetVersion: 1,
    route: 'fake',
    harnessId: null,
    model: 'mock-model',
    effort: 'default',
    permission: 'ask',
    prompt: 'Edit src.ts',
    parts: [{ ordinal: 0, kind: 'text', text: 'Edit src.ts' }],
    assistantText: 'Updated src.ts.',
    thoughtText: '',
    tools: [],
    activity: [],
    plan: [],
    approvals: [],
    handoffs: [],
    unknownVariants: [],
    status,
    needsReview: false,
    reason: null,
    lastSeq: '1',
    byteEnd: 15,
  };
}

describe('QueuedFollowUpStrip & Timeline Rewind trigger', () => {
  test('renders queued-only strip without badges, promotes queue -> steer, edits and deletes items', () => {
    const promoted: string[] = [];
    const edited: string[] = [];
    const deleted: string[] = [];

    const [items, setItems] = createSignal<readonly QueuedFollowUpItem[]>([
      {
        id: 'q-1',
        threadId: 't-1',
        prompt: 'Run typecheck after this',
        mode: 'queue',
        status: 'queued',
        createdAt: 1,
      },
      {
        id: 'q-2',
        threadId: 't-1',
        prompt: 'Also update docs',
        mode: 'queue',
        status: 'queued',
        createdAt: 2,
      },
      {
        id: 's-1',
        threadId: 't-1',
        prompt: 'Pending steer note',
        mode: 'steer',
        status: 'steer_queued',
        createdAt: 3,
      },
      {
        id: 'q-done',
        threadId: 't-1',
        prompt: 'Already consumed',
        mode: 'steer',
        status: 'consumed',
        createdAt: 4,
      },
    ]);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <QueuedFollowUpStrip
          items={items()}
          running={true}
          onPromoteToSteer={(id) => {
            promoted.push(id);
            setItems((prev) =>
              prev.map((item) =>
                item.id === id ? { ...item, mode: 'steer', status: 'steer_queued' } : item,
              ),
            );
          }}
          onEdit={(item) => {
            edited.push(item.id);
          }}
          onCancel={(id) => {
            deleted.push(id);
            setItems((prev) => prev.filter((item) => item.id !== id));
          }}
        />
      </PrimitiveI18nProvider>
    ));

    expect(view.getByText('Run typecheck after this')).toBeTruthy();
    expect(view.getByText('Also update docs')).toBeTruthy();
    expect(view.queryByText('Pending steer note')).toBeNull();
    expect(view.queryByText('Already consumed')).toBeNull();
    expect(view.queryByText('Steer')).toBeNull();
    expect(view.queryByText('Queued')).toBeNull();
    // The live region wraps the strip and stays mounted when the strip itself goes away.
    const live = view.container.querySelector('[data-queued-followup-live="true"]');
    expect(live?.getAttribute('aria-live')).toBe('polite');
    expect(live?.querySelector('[data-queued-followup-strip="true"]')).toBeTruthy();

    const editBtns = view.getAllByRole('button', { name: 'Edit follow-up' });
    if (editBtns[0]) fireEvent.click(editBtns[0]);
    expect(edited).toEqual(['q-1']);

    const promoteBtns = view.getAllByRole('button', { name: 'Promote to Steer' });
    if (promoteBtns[0]) fireEvent.click(promoteBtns[0]);
    expect(promoted).toEqual(['q-1']);
    expect(view.queryByText('Run typecheck after this')).toBeNull();

    const deleteBtn = view.getByRole('button', { name: 'Delete follow-up' });
    fireEvent.click(deleteBtn);
    expect(deleted).toEqual(['q-2']);
    expect(view.container.querySelector('[data-queued-followup-strip="true"]')).toBeNull();
    expect(view.container.querySelector('[data-queued-followup-live="true"]')).toBeTruthy();
  });

  test('renders icon-only Rewind (confirm owned by the caller) and inline pendingSteers bubbles', () => {
    const rewound: string[] = [];
    const editedSteer: string[] = [];
    const deletedSteer: string[] = [];
    const turns = [makeTurn('turn-ckpt', 'completed'), makeTurn('turn-no-ckpt', 'completed')];
    const pendingSteers: readonly QueuedFollowUpItem[] = [
      {
        id: 'steer-1',
        threadId: 'thread-1',
        prompt: 'Keep GlassPopover compact',
        mode: 'steer',
        status: 'steer_queued',
        createdAt: 10,
      },
    ];

    const session = {
      harnesses: () => [],
      activeThread: () => ({
        threadId: 'thread-1',
        title: 'Test',
        archived: false,
        pinned: false,
        turns,
      }),
      streamingTextByTurn: () => ({}),
      pendingApprovals: () => [],
      highlightedAnchor: () => null,
      thumbsUp: () => ({}),
    } as unknown as ChatSession;

    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline
          session={session}
          checkpointTurnIds={new Set(['turn-ckpt'])}
          onRewindTurn={(turnId) => {
            rewound.push(turnId);
          }}
          pendingSteers={pendingSteers}
          onEditSteer={(item) => {
            editedSteer.push(item.id);
          }}
          onCancelSteer={(id) => {
            deletedSteer.push(id);
          }}
        />
      </PrimitiveI18nProvider>
    ));

    const rewindButtons = view.getAllByRole('button', { name: 'Rewind' });
    expect(rewindButtons).toHaveLength(1);
    expect(rewindButtons[0]?.getAttribute('aria-haspopup')).toBe('dialog');
    if (rewindButtons[0]) fireEvent.click(rewindButtons[0]);
    // Timeline only triggers; ChatWorkspace confirms through ModalHost before rewinding.
    expect(view.queryByText('Rewind files?')).toBeNull();
    expect(rewound).toEqual(['turn-ckpt']);

    expect(view.getByText('Keep GlassPopover compact')).toBeTruthy();
    // Steers render in normal flow after the virtual track, not inside it (absolute rows would
    // overlap them at y=0).
    const steer = view.container.querySelector('[data-pending-steer-id="steer-1"]');
    expect(steer?.closest('[data-virtualized-timeline]')).toBeNull();
    expect(view.getByText('Steers at next step')).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Edit follow-up' }));
    expect(editedSteer).toEqual(['steer-1']);
    fireEvent.click(view.getByRole('button', { name: 'Delete follow-up' }));
    expect(deletedSteer).toEqual(['steer-1']);
  });

  test('hides Rewind while any turn in the thread is still open', () => {
    const session = {
      harnesses: () => [],
      activeThread: () => ({
        threadId: 'thread-1',
        title: 'Test',
        archived: false,
        pinned: false,
        turns: [makeTurn('turn-done', 'completed'), makeTurn('turn-live', 'open')],
      }),
      streamingTextByTurn: () => ({}),
      pendingApprovals: () => [],
      highlightedAnchor: () => null,
      thumbsUp: () => ({}),
    } as unknown as ChatSession;
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <Timeline session={session} onRewindTurn={() => undefined} />
      </PrimitiveI18nProvider>
    ));
    expect(view.queryAllByRole('button', { name: 'Rewind' })).toHaveLength(0);
  });
});
