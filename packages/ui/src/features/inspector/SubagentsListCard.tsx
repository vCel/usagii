import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import { SectionCard } from '../../primitives/display';
import { Bot } from '../../primitives/icon';
import { createFlipList } from '../../primitives/motion';
import {
  matchPendingApprovalForRun,
  SubagentInspectorCard,
} from '../subagents/SubagentInspectorCard';

export interface InspectorSubagentItem {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly model: string;
  readonly status: 'running' | 'waiting' | 'completed' | 'failed';
}

export interface SubagentsListCardProps {
  readonly session: ChatSession;
  readonly subagents?: readonly InspectorSubagentItem[];
  readonly onFocusSubagent?: (id: string) => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
}

function subagentTone(
  status: InspectorSubagentItem['status'],
): 'info' | 'success' | 'warning' | 'error' {
  if (status === 'completed') return 'success';
  if (status === 'failed') return 'error';
  if (status === 'waiting') return 'warning';
  return 'info';
}

function sameIdList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

/** Collapsible Inspector card listing live subagent runs and summary items via shared {@link SectionCard}. */
export function SubagentsListCard(props: SubagentsListCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [subagentsExpanded, setSubagentsExpanded] = createSignal(true);
  const subagentsFlipRef = createFlipList();

  const subagentRuns = (): readonly SubagentRunState[] => props.subagentRuns ?? [];
  // Keyed by runId (not object identity): live `subagent.update` frames replace run objects every
  // ~16 ms, and an identity-keyed <For> would remount every card (losing collapse/popover state).
  const subagentRunsById = createMemo(
    () => new Map(subagentRuns().map((run) => [run.runId, run] as const)),
  );
  const subagentRunIds = createMemo(() => subagentRuns().map((run) => run.runId), {
    equals: sameIdList,
  });
  const subagentProfilesById = createMemo(
    () => new Map((props.subagentProfiles ?? []).map((p) => [p.id, p] as const)),
  );
  const subagentList = (): readonly InspectorSubagentItem[] => props.subagents ?? [];
  const subagentsById = createMemo(
    () => new Map(subagentList().map((agent) => [agent.id, agent] as const)),
  );
  const subagentIds = createMemo(() => [...subagentsById().keys()]);
  const totalSubagentCount = (): number => subagentRuns().length + subagentList().length;

  const activeSubagentCount = (): number =>
    subagentRuns().filter((run) => run.status === 'running' || run.status === 'pending').length +
    subagentList().filter((agent) => agent.status === 'running' || agent.status === 'waiting')
      .length;

  return (
    <SectionCard
      ariaLabel={t('chat.inspector.subagentsHeading')}
      title={t('chat.inspector.subagentsHeading')}
      idle={totalSubagentCount() === 0}
      collapsible
      open={subagentsExpanded()}
      onOpenChange={setSubagentsExpanded}
      trailing={
        <Show
          when={activeSubagentCount() > 0}
          fallback={<span class="font-code ura-ctx-count">{String(totalSubagentCount())}</span>}
        >
          <span class="ura-ctx-active-count">
            {t('chat.inspector.subagentsActive', { count: String(activeSubagentCount()) })}
          </span>
        </Show>
      }
    >
      <div ref={subagentsFlipRef} class="relative flex flex-col gap-2 pt-2">
        <For each={subagentRunIds()}>
          {(runId) => (
            <Show when={subagentRunsById().get(runId)}>
              {(run) => (
                <SubagentInspectorCard
                  run={run()}
                  profile={subagentProfilesById().get(run().profileId)}
                  pendingApproval={matchPendingApprovalForRun(
                    run(),
                    props.session.pendingApprovals(),
                  )}
                  sideChatActive={props.activeSubagentSideChatId === runId}
                  onOpenSideChat={(id) => props.onOpenSubagentSideChat?.(id)}
                  onRespondApproval={(requestId, decision) => {
                    void props.session.respondToApproval(requestId, decision);
                  }}
                  onAbort={props.onAbortSubagent}
                  onRetry={props.onRetrySubagent}
                />
              )}
            </Show>
          )}
        </For>
        <For each={subagentIds()}>
          {(id) => (
            <Show when={subagentsById().get(id)}>
              {(agent) => (
                <div
                  data-flip-item
                  class="rounded-control border border-solid border-border-subtle bg-bg-surface p-2 flex flex-col gap-1"
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="inline-flex items-center gap-1 text-caption font-label text-fg-primary truncate">
                      <Bot class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                      <span class="truncate">{agent().name}</span>
                    </span>
                    <Badge tone={subagentTone(agent().status)}>{agent().status}</Badge>
                  </div>
                  <div class="flex items-center justify-between gap-2 text-caption text-fg-secondary">
                    <span class="truncate">
                      {agent().role} · {agent().model}
                    </span>
                    <Show when={props.onFocusSubagent}>
                      {(onFocus) => (
                        <Button variant="ghost" size="sm" onClick={() => onFocus()(id)}>
                          {t('chat.inspector.subagentFocus')}
                        </Button>
                      )}
                    </Show>
                  </div>
                </div>
              )}
            </Show>
          )}
        </For>
      </div>
    </SectionCard>
  );
}
