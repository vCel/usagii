import type { JSX } from '@solidjs/web';
import type {
  QueuedFollowUpItem,
  SendQueueMode,
  SubagentProfile,
  SubagentRunState,
  TimeFormat,
} from '@usagii/shared';
import { createMemo, createSignal, Show } from 'solid-js';
import { Composer, type ComposerModelSource } from '../components/chat/Composer';
import { SideChatDrawer } from '../components/chat/SideChatDrawer';
import { Timeline } from '../components/chat/Timeline';
import { spawnToast, usePrimitiveTranslate } from '../components/primitives/shared';
import { QueuedFollowUpStrip } from '../features/chat/QueuedFollowUpStrip';
import type { GenUiQuotedReference } from '../features/genui';
import { Inspector, type InspectorSubagentItem } from '../features/inspector';
import type { ChatSession } from '../lib/chat-session';
import type { ContextSession } from '../lib/context-session';
import type { PayloadOf } from '../lib/engine-ipc';
import type { FilePickerFn } from '../lib/file-picker';
import { createOrderedDraft, insertTextAt, type OrderedDraftState } from '../lib/ordered-draft';
import type { WorkspaceSession } from '../lib/workspace-session';
import { InlineAlert } from '../primitives/controls/InlineAlert';

export interface ChatWorkspaceProps {
  readonly session: ChatSession;
  readonly contextSession?: ContextSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly pickFile?: FilePickerFn;
  readonly sessionTitle?: string;
  readonly hideHeader?: boolean;
  readonly headerTrailing?: JSX.Element;
  readonly inspectorOpen: boolean;
  readonly onOpenGit?: () => void;
  readonly onOpenParallel?: () => void;
  readonly onOpenFile?: (path: string) => void;
  readonly subagents?: readonly InspectorSubagentItem[];
  readonly onFocusSubagent?: (id: string) => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
  readonly composerModels?: ComposerModelSource;
  readonly followStreaming?: boolean;
  readonly collapseLongUserMessages?: boolean;
  readonly stickyUserHeader?: boolean;
  readonly promptNavigator?: boolean;
  readonly inlineAssistantActions?: boolean;
  readonly timeFormat?: TimeFormat;
  /** `threadId` is the thread captured when the rewind was requested (before the confirm). */
  readonly onRewindTurn?: (
    turnId: string,
    threadId?: string,
  ) =>
    | Promise<PayloadOf<'turn.rewind.result'> | null | undefined>
    | PayloadOf<'turn.rewind.result'>
    | null
    | undefined;
  /**
   * Destructive-action confirm (AppShell routes it through `<ModalHost />`). Every rewind entry
   * point awaits it; without it, rewind is not offered at all.
   */
  readonly confirmRewind?: (turnId: string) => Promise<boolean>;
  readonly checkpointTurnIds?: ReadonlySet<string>;
  readonly activeTurnSendMode?: SendQueueMode;
  readonly queuedFollowUps?: readonly QueuedFollowUpItem[];
  readonly onSendMidStream?: (
    mode: SendQueueMode,
    prompt: string,
  ) => Promise<boolean | undefined> | boolean | undefined;
  /** `threadId` is the item's own thread, so the action holds across thread switches. */
  readonly onPromoteQueuedToSteer?: (
    id: string,
    threadId?: string,
  ) => Promise<boolean | undefined> | boolean | undefined;
  /** Resolves false when the item was already gone (dispatched) or the cancel failed. */
  readonly onCancelQueued?: (
    id: string,
    threadId?: string,
  ) => Promise<boolean | undefined> | boolean | undefined;
}

export function ChatWorkspace(props: ChatWorkspaceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [localQueued, setLocalQueued] = createSignal<readonly QueuedFollowUpItem[]>([]);
  const activeThreadId = () => props.session.activeThread()?.threadId ?? 'default';
  const isTurnRunning = () =>
    Boolean(props.session.activeThread()?.turns.some((turn) => turn.status === 'open'));
  const displayedQueued = (): readonly QueuedFollowUpItem[] =>
    props.queuedFollowUps ?? localQueued().filter((item) => item.threadId === activeThreadId());
  const pendingSteers = (): readonly QueuedFollowUpItem[] =>
    displayedQueued().filter(
      (item) => item.mode === 'steer' && item.status !== 'consumed' && item.status !== 'cancelled',
    );

  const handleSendMidStream = async (mode: SendQueueMode, prompt: string): Promise<boolean> => {
    if (props.onSendMidStream) {
      const ok = await props.onSendMidStream(mode, prompt);
      return ok !== false;
    }
    const item: QueuedFollowUpItem = {
      id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      threadId: activeThreadId(),
      prompt,
      mode,
      status: mode === 'steer' ? 'steer_queued' : 'queued',
      createdAt: Date.now(),
    };
    setLocalQueued((prev) => [...prev, item]);
    return true;
  };

  /** The item's own thread (queue actions must not follow a later thread switch). */
  const threadOfItem = (id: string): string | undefined =>
    displayedQueued().find((item) => item.id === id)?.threadId;

  const handlePromoteToSteer = async (id: string): Promise<void> => {
    if (props.onPromoteQueuedToSteer) {
      await props.onPromoteQueuedToSteer(id, threadOfItem(id));
      return;
    }
    setLocalQueued((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, mode: 'steer', status: 'steer_queued' } : item,
      ),
    );
  };

  const handleCancelQueued = async (id: string, threadId?: string): Promise<boolean> => {
    if (props.onCancelQueued) {
      return (await props.onCancelQueued(id, threadId ?? threadOfItem(id))) !== false;
    }
    setLocalQueued((prev) => prev.filter((item) => item.id !== id));
    return true;
  };

  const deleteQueued = async (id: string): Promise<void> => {
    await handleCancelQueued(id);
  };

  /**
   * Pulls a queued item back into the Composer. The item is cancelled first and only lands in
   * the draft once the cancel succeeded, so it can never be both queued and drafted; the text is
   * appended to (never replaces) whatever the user is already typing.
   */
  const handleEditBuffered = async (item: QueuedFollowUpItem): Promise<void> => {
    const cancelled = await handleCancelQueued(item.id, item.threadId);
    if (!cancelled) {
      spawnToast('info', t('chat.queue.editGone'));
      return;
    }
    // Written to the item's own thread draft, even if the user switched threads meanwhile.
    const appendPrompt = (prev: OrderedDraftState): OrderedDraftState => {
      const hasText = prev.parts.some((p) => p.kind === 'text' && p.text.trim().length > 0);
      if (prev.parts.length === 0) return createOrderedDraft(item.prompt);
      return insertTextAt(prev, hasText ? `\n${item.prompt}` : item.prompt);
    };
    if (props.session.updateDraftForThread) {
      props.session.updateDraftForThread(item.threadId, appendPrompt);
    } else {
      props.session.updateCurrentDraft(appendPrompt);
    }
  };

  const executeRewind = async (turnId: string): Promise<void> => {
    if (!props.onRewindTurn || !props.confirmRewind) return;
    // Pin the thread now: the confirm is async and the user may switch threads while it is open.
    const threadId = props.session.activeThread()?.threadId;
    if (!(await props.confirmRewind(turnId))) return;
    const result = await props.onRewindTurn(turnId, threadId);
    if (!result) return;
    if (result.outcome === 'reset') {
      spawnToast('warning', t('chat.rewind.attemptReset'));
      return;
    }
    if (result.outcome === 'reset_failed') {
      spawnToast('error', t('chat.rewind.attemptResetFailed'));
      return;
    }
    // Counts are the true totals; the file lists may be capped (`truncated`).
    const restored = result.restoredCount;
    const removed = result.removedCount;
    const skipped = result.skippedCount;
    // A refusal (e.g. an uncaptured directory conflicting with a checkpoint file) also has all
    // counts at zero: report it as the failure it is, with the reason, never as "nothing captured".
    if (result.outcome === 'refused' && result.refusalReason !== 'no_checkpoint') {
      spawnToast('error', t('chat.rewind.refused', { reason: result.refusalReason ?? 'unknown' }));
      return;
    }
    if (restored === 0 && removed === 0 && skipped === 0) {
      // "Nothing captured" only for a completed rewind or a turn with no checkpoint. Any other
      // zero-count result that did not rewind (missing/unknown outcome, a partial with no paths)
      // is still a failure and must not read as success.
      if (result.rewound || result.refusalReason === 'no_checkpoint') {
        spawnToast('info', t('chat.rewind.nothingCaptured'));
      } else {
        spawnToast(
          'error',
          t('chat.rewind.refused', { reason: result.refusalReason ?? 'unknown' }),
        );
      }
      return;
    }
    spawnToast(
      result.rewound ? 'success' : 'warning',
      t('chat.rewind.summary', {
        turns: String(result.turnsIncluded),
        restored: String(restored),
        removed: String(removed),
        skipped: String(skipped),
      }),
    );
  };

  const canRewind = (): boolean => Boolean(props.onRewindTurn && props.confirmRewind);

  const errorText = (code: string) => {
    switch (code) {
      case 'key_required':
        return t('chat.error.keyRequired');
      case 'not_found':
        return t('chat.error.notFound');
      case 'harness_unavailable':
        return t('chat.error.harnessUnavailable');
      case 'prompt_blocked':
        return t('chat.error.promptBlocked');
      case 'thread_busy':
        return t('chat.error.threadBusy');
      default:
        return t('chat.error.generic', { code });
    }
  };

  const [quotedGenUiRefs, setQuotedGenUiRefs] = createSignal<readonly GenUiQuotedReference[]>([]);

  const activeQuotedGenUiRefs = createMemo(() => {
    const activeThread = props.session.activeThreadId() ?? undefined;
    return quotedGenUiRefs().filter(
      (item) => item.threadId === undefined || item.threadId === activeThread,
    );
  });

  const handleQuoteGenUiBlock = (ref: GenUiQuotedReference): void => {
    const sourceThreadId = ref.threadId ?? props.session.activeThreadId() ?? undefined;
    setQuotedGenUiRefs((prev) => [...prev, { ...ref, threadId: sourceThreadId }]);
  };

  return (
    <div
      data-no-floating-header={props.hideHeader ? 'true' : undefined}
      class="relative flex-1 min-w-0 min-h-0 flex bg-bg-canvas overflow-hidden"
    >
      <Show when={!props.hideHeader}>
        <header
          data-tauri-drag-region
          data-chat-floating-header="true"
          class="ura-chat-floating-header"
        >
          <div
            data-tauri-drag-region
            class="flex-1 min-w-0 flex items-center justify-start self-stretch"
          >
            <span data-tauri-drag-region class="text-body font-heading text-fg-primary truncate">
              {props.sessionTitle ?? props.session.activeThread()?.title ?? t('shell.view.chat')}
            </span>
          </div>
          <Show when={props.headerTrailing}>
            {(trailing) => <div class="flex items-center shrink-0">{trailing()}</div>}
          </Show>
        </header>
      </Show>
      <div class="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        {/* Always mounted with hideHeader so an empty/blank title never collapses it (no 36px layout shift). */}
        <Show when={props.hideHeader}>
          <div
            data-chat-title-bar="true"
            class="h-control-height pr-4 ura-topbar-title-shift flex items-center justify-start shrink-0 bg-bg-canvas"
          >
            <span class="text-body font-heading leading-none text-fg-primary truncate">
              {props.sessionTitle?.trim() ||
                props.session.activeThread()?.title?.trim() ||
                t('shell.view.chat')}
            </span>
          </div>
        </Show>
        <Show when={props.session.errorCode()}>
          {(code) => <InlineAlert class="ura-chat-error-banner mx-6" message={errorText(code())} />}
        </Show>

        <Timeline
          session={props.session}
          workspaceSession={props.workspaceSession}
          onOpenGit={props.onOpenGit}
          onOpenParallel={props.onOpenParallel}
          onOpenFile={props.onOpenFile}
          onOpenSettings={props.composerModels?.onAddProvider}
          followStreaming={props.followStreaming}
          collapseLongUserMessages={props.collapseLongUserMessages}
          stickyUserHeader={props.stickyUserHeader}
          promptNavigator={props.promptNavigator}
          inlineAssistantActions={props.inlineAssistantActions}
          timeFormat={props.timeFormat}
          checkpointTurnIds={props.checkpointTurnIds}
          onRewindTurn={canRewind() ? executeRewind : undefined}
          pendingSteers={pendingSteers()}
          onEditSteer={handleEditBuffered}
          onCancelSteer={deleteQueued}
          onQuoteGenUiBlock={handleQuoteGenUiBlock}
        />
        <QueuedFollowUpStrip
          items={displayedQueued()}
          running={isTurnRunning()}
          onPromoteToSteer={handlePromoteToSteer}
          onEdit={handleEditBuffered}
          onCancel={deleteQueued}
        />
        <div class="relative">
          <Composer
            session={props.session}
            models={props.composerModels}
            contextSession={props.contextSession}
            workspaceSession={props.workspaceSession}
            pickFile={props.pickFile}
            activeTurnSendMode={props.activeTurnSendMode}
            onSendMidStream={handleSendMidStream}
            onRewindTurn={canRewind() ? executeRewind : undefined}
            checkpointTurnIds={props.checkpointTurnIds}
            quotedReferences={activeQuotedGenUiRefs()}
            onRemoveQuotedReference={(id) =>
              setQuotedGenUiRefs((prev) => prev.filter((item) => item.id !== id))
            }
            onClearQuotedReferences={() => {
              const activeThread = props.session.activeThreadId() ?? undefined;
              setQuotedGenUiRefs((prev) =>
                prev.filter(
                  (item) => item.threadId !== undefined && item.threadId !== activeThread,
                ),
              );
            }}
            onConsumeQuotedReferences={(ids) => {
              const consumed = new Set(ids);
              setQuotedGenUiRefs((prev) => prev.filter((item) => !consumed.has(item.id)));
            }}
          />
        </div>
      </div>

      <Inspector
        session={props.session}
        workspaceSession={props.workspaceSession}
        open={props.inspectorOpen}
        onOpenGit={props.onOpenGit}
        subagents={props.subagents}
        onFocusSubagent={props.onFocusSubagent}
        subagentRuns={props.subagentRuns}
        subagentProfiles={props.subagentProfiles}
        activeSubagentSideChatId={props.activeSubagentSideChatId}
        onOpenSubagentSideChat={props.onOpenSubagentSideChat}
        onAbortSubagent={props.onAbortSubagent}
        onRetrySubagent={props.onRetrySubagent}
      />
      <SideChatDrawer session={props.session} />
    </div>
  );
}
