import type { JSX } from '@solidjs/web';
import type {
  PendingApprovalItem,
  SubagentProfile,
  SubagentRunState,
  SubagentStep,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Button, Input } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { ArrowUp, Bot, RotateCcw, ShieldAlert, Square } from '../../primitives/icon';
import {
  formatSubagentElapsed,
  formatSubagentModelLabel,
  inferSubagentStepToolKind,
  matchPendingApprovalForRun,
  renderSubagentRoleIcon,
  renderSubagentToolIcon,
  type SubagentDisplayStatus,
} from './SubagentInspectorCard';

export interface SubagentSideChatPaneProps {
  readonly runs: readonly SubagentRunState[];
  readonly activeRunId: string | null;
  readonly profiles?: readonly SubagentProfile[];
  readonly pendingApprovals?: readonly PendingApprovalItem[];
  readonly onSelectRun: (runId: string) => void;
  readonly onRespondApproval?: (requestId: string, decision: 'allow_once' | 'reject_once') => void;
  readonly onAbort?: (run: SubagentRunState) => void;
  readonly onRetry?: (run: SubagentRunState) => void;
  readonly onSendFollowUp?: (run: SubagentRunState, message: string) => void;
}

/**
 * @primitive SubagentSideChatPane
 * @invariants
 * - Domain view mounted strictly inside `rightPaneRegistry` (`'subagent-chat'`) hosted by `<RightSplitHost />` + `<PaneTabBar />`; owns zero split, tab, or resize chrome.
 * - Displays live worker status, clean model subtitle, zero-shift proportional step bar, full step-by-step roadmap, bounded return envelope, synchronized approval gate (`Decline`/`Allow`), and follow-up steer composer.
 * - Composes strictly from `<SmartScrollArea />`, `<Button />`, `<Input />`, and `<Icon />` primitives with zero raw interactive tags or hardcoded literals.
 * - Live `subagent.update` frames patch the mounted pane in place (non-keyed `<Show>`, `<For keyed={false}>` step lists), so scroll position, the follow-up input and its focus survive updates.
 * - `activeRunId` set but absent from `runs` renders the empty state (never a different run); with no selection the latest run shows.
 * - The run switcher is a `<fieldset>` (implicit `role="group"`) of `aria-pressed` toggle buttons labelled by the Subagents heading.
 * @consumers `AppShell.tsx` (`shellRightPaneRegistry` `'subagent-chat'`), `packages/ui/test/subagent-inspector-card.test.tsx`
 */
export function SubagentSideChatPane(props: SubagentSideChatPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [draftsByRunId, setDraftsByRunId] = createSignal<ReadonlyMap<string, string>>(new Map());
  const [nowMs, setNowMs] = createSignal(Date.now());

  const activeRun = createMemo((): SubagentRunState | undefined => {
    if (props.runs.length === 0) return undefined;
    // An explicit selection that is not in this thread shows the empty state, never another run.
    if (props.activeRunId) return props.runs.find((r) => r.runId === props.activeRunId);
    return props.runs[props.runs.length - 1];
  });

  const draft = (): string => {
    const id = activeRun()?.runId;
    return id ? (draftsByRunId().get(id) ?? '') : '';
  };

  const setDraft = (next: string): void => {
    const id = activeRun()?.runId;
    if (!id) return;
    setDraftsByRunId((prev) => {
      const copy = new Map(prev);
      if (next.length === 0) copy.delete(id);
      else copy.set(id, next);
      return copy;
    });
  };

  const activeProfile = createMemo((): SubagentProfile | undefined => {
    const run = activeRun();
    if (!run || !props.profiles) return undefined;
    return props.profiles.find((p) => p.id === run.profileId);
  });

  const pendingApproval = createMemo((): PendingApprovalItem | undefined => {
    const run = activeRun();
    if (!run) return undefined;
    return matchPendingApprovalForRun(run, props.pendingApprovals);
  });

  const isRunning = (): boolean => {
    const status = activeRun()?.status;
    return status === 'running' || status === 'pending';
  };

  createEffect(
    () => isRunning(),
    (running) => {
      if (!running) return;
      const id = setInterval(() => setNowMs(Date.now()), 1000);
      return () => clearInterval(id);
    },
  );

  const displayStatus = createMemo((): SubagentDisplayStatus => {
    if (pendingApproval()) return 'needs_you';
    const status = activeRun()?.status;
    if (status === 'completed') return 'completed';
    if (status === 'failed') return 'failed';
    if (status === 'cancelled') return 'cancelled';
    return 'running';
  });

  const statusLabel = createMemo((): string => {
    switch (displayStatus()) {
      case 'needs_you':
        return t('subagents.status.needsYou');
      case 'completed':
        return t('subagents.status.done');
      case 'failed':
        return t('subagents.status.failed');
      case 'cancelled':
        return t('subagents.status.stopped');
      default:
        return t('subagents.status.running');
    }
  });

  const handleSend = (): void => {
    const run = activeRun();
    const text = draft().trim();
    if (!run || !text || !props.onSendFollowUp) return;
    props.onSendFollowUp(run, text);
    setDraft('');
  };

  const segmentVisualState = (
    run: SubagentRunState,
    step: SubagentStep,
  ): 'completed' | 'running' | 'needs_you' | 'failed' | 'pending' => {
    if (step.status === 'completed') return 'completed';
    if (step.status === 'failed') return 'failed';
    if (pendingApproval() && (step.status === 'running' || step.index === run.currentStep)) {
      return 'needs_you';
    }
    if (step.status === 'running') return 'running';
    return 'pending';
  };

  return (
    <section
      class="ura-sa-sidechat"
      data-subagent-sidechat="true"
      aria-label={t('subagents.sideChat.heading')}
    >
      {/* Non-keyed: live updates patch the pane in place (scroll position and input focus survive). */}
      <Show
        when={activeRun()}
        fallback={
          <div class="ura-sa-sidechat-empty">
            <Bot class="stroke-icon w-5 h-5 text-fg-muted" aria-hidden="true" />
            <p class="ura-sa-sidechat-empty-text">{t('subagents.sideChat.empty')}</p>
          </div>
        }
      >
        {(run) => {
          const roleName = () => run().profileName ?? activeProfile()?.name ?? run().profileId;
          const modelLabel = () =>
            formatSubagentModelLabel(
              undefined,
              activeProfile(),
              t('subagents.settings.harness.inherit'),
            );
          const totalSteps = () => Math.max(1, run().totalSteps || run().steps.length);
          const elapsed = () => formatSubagentElapsed(run().startedAt, run().finishedAt, nowMs());

          return (
            <>
              <Show when={props.runs.length > 1}>
                {/* <fieldset> = implicit role="group": a labelled set of aria-pressed toggles. */}
                <fieldset
                  class="ura-sa-sidechat-switcher"
                  aria-label={t('chat.inspector.subagentsHeading')}
                >
                  <For keyed={false} each={props.runs}>
                    {(candidate) => {
                      const selected = () => candidate().runId === run().runId;
                      return (
                        <Button
                          variant={selected() ? 'secondary' : 'ghost'}
                          size="xs"
                          ariaPressed={selected()}
                          onClick={() => props.onSelectRun(candidate().runId)}
                        >
                          {candidate().profileName ?? candidate().profileId}
                        </Button>
                      );
                    }}
                  </For>
                </fieldset>
              </Show>

              <header class="ura-sa-sidechat-header">
                <div class="ura-sa-ident">
                  <span class="ura-sa-vendor-box">
                    {renderSubagentRoleIcon(run().roleKind ?? activeProfile()?.roleKind)}
                  </span>
                  <div class="ura-sa-name-col">
                    <span class="ura-sa-role">{roleName()}</span>
                    <Show when={modelLabel().length > 0}>
                      <span class="ura-sa-subline">{modelLabel()}</span>
                    </Show>
                  </div>
                </div>

                <div class="ura-sa-top-right">
                  <span class="ura-sa-badge" data-status={displayStatus()}>
                    <span class="ura-sa-badge-dot" aria-hidden="true" />
                    <span>{statusLabel()}</span>
                  </span>
                  <span class="ura-sa-well-time font-code">{elapsed()}</span>
                  <Show when={isRunning() && props.onAbort}>
                    {(abort) => (
                      <Button
                        variant="ghost"
                        size="xs"
                        leadingIcon={<Square class="stroke-icon w-2.5 h-2.5" aria-hidden="true" />}
                        onClick={() => abort()(run())}
                      >
                        {t('subagents.inspector.stop')}
                      </Button>
                    )}
                  </Show>
                  <Show
                    when={
                      (run().status === 'failed' || run().status === 'cancelled') && props.onRetry
                    }
                  >
                    {(retry) => (
                      <Button
                        variant="secondary"
                        size="xs"
                        leadingIcon={<RotateCcw class="stroke-icon w-3 h-3" aria-hidden="true" />}
                        onClick={() => retry()(run())}
                      >
                        {t('subagents.inspector.retry')}
                      </Button>
                    )}
                  </Show>
                </div>
              </header>

              <div class="ura-sa-sidechat-progress">
                <div class="ura-sa-seg-track">
                  <For keyed={false} each={run().steps}>
                    {(step) => {
                      const state = () => segmentVisualState(run(), step());
                      return (
                        <div
                          class="ura-sa-seg-hit"
                          data-state={state()}
                          data-finished={run().status === 'completed' ? 'true' : undefined}
                          data-interactive="false"
                        >
                          <span class="ura-sa-seg-bar">
                            <Show when={state() === 'running' || state() === 'needs_you'}>
                              <span class="ura-sa-seg-fill" />
                            </Show>
                          </span>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </div>

              <SmartScrollArea
                class="flex-1 min-h-0"
                viewportClass="h-full overflow-y-auto overflow-x-hidden"
                watch={() =>
                  `${run().runId}:${run().currentStep}:${run().status}:${run().steps.length}`
                }
              >
                <div class="ura-sa-sidechat-body">
                  <Show when={pendingApproval()} keyed>
                    {(approval) => (
                      <div
                        class="ura-sa-sc-approval"
                        data-subagent-sidechat-approval={approval.requestId}
                      >
                        <div class="ura-sa-sc-approval-head">
                          <ShieldAlert class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                          <div class="ura-sa-sc-approval-copy">
                            <span class="ura-sa-sc-approval-title">{approval.title}</span>
                            <Show when={approval.toolKey}>
                              <span class="ura-sa-sc-approval-key font-code">
                                {approval.toolKey}
                              </span>
                            </Show>
                          </div>
                        </div>
                        <div class="ura-sa-gate-split">
                          <Button
                            variant="destructive"
                            size="sm"
                            class="w-full"
                            onClick={() =>
                              props.onRespondApproval?.(approval.requestId, 'reject_once')
                            }
                          >
                            {t('subagents.inspector.decline')}
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            class="w-full"
                            onClick={() =>
                              props.onRespondApproval?.(approval.requestId, 'allow_once')
                            }
                          >
                            {t('subagents.inspector.allow')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </Show>

                  <ol
                    class="ura-sa-sc-events"
                    aria-label={t('subagents.card.roadmapAria', { name: roleName() })}
                  >
                    <For keyed={false} each={run().steps}>
                      {(step) => {
                        const kind = () =>
                          inferSubagentStepToolKind(step().label, undefined, step().status);
                        const isStepCurrent = () =>
                          step().status === 'running' ||
                          (step().index === run().currentStep && isRunning());
                        return (
                          <li
                            class="ura-sa-sc-event"
                            data-step-index={String(step().index)}
                            data-step-status={step().status}
                          >
                            <div class="ura-sa-sc-event-top">
                              <span class="ura-sa-sc-event-left">
                                <span class="ura-sa-step-ic">
                                  {renderSubagentToolIcon(kind(), step().status)}
                                </span>
                                <span class="ura-sa-sc-event-title">{step().label}</span>
                              </span>
                              <span class="ura-sa-step-dur font-code">
                                {`${step().index}/${totalSteps()}`}
                              </span>
                            </div>
                            <Show when={isStepCurrent() && run().activeToolActivity?.trim()}>
                              {(activity) => (
                                <div class="ura-sa-sc-event-target font-code">{activity()}</div>
                              )}
                            </Show>
                            <Show when={step().summary?.trim()}>
                              {(summary) => <p class="ura-sa-sc-event-summary">{summary()}</p>}
                            </Show>
                          </li>
                        );
                      }}
                    </For>
                  </ol>

                  <Show when={run().returnEnvelope?.trim()}>
                    {(envelope) => (
                      <div class="ura-sa-sc-envelope" data-subagent-sidechat-envelope="true">
                        <strong class="ura-sa-sc-envelope-heading">
                          {t('subagents.card.returnSummary')}
                        </strong>
                        <p class="ura-sa-sc-envelope-body">{envelope()}</p>
                      </div>
                    )}
                  </Show>
                </div>
              </SmartScrollArea>

              <Show when={props.onSendFollowUp}>
                <form
                  class="ura-sa-sidechat-composer"
                  onSubmit={(ev) => {
                    ev.preventDefault();
                    handleSend();
                  }}
                >
                  <div class="ura-sa-sidechat-input-wrap">
                    <Input
                      hideLabel
                      label={t('subagents.sideChat.followUpPlaceholder', { name: roleName() })}
                      placeholder={t('subagents.sideChat.followUpPlaceholder', {
                        name: roleName(),
                      })}
                      value={draft()}
                      onInput={setDraft}
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    iconOnly
                    disabled={draft().trim().length === 0}
                    ariaLabel={t('subagents.sideChat.sendFollowUp')}
                  >
                    <ArrowUp class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                  </Button>
                </form>
              </Show>
            </>
          );
        }}
      </Show>
    </section>
  );
}
