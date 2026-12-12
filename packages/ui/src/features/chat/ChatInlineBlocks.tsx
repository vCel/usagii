import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem, ToolOutputRef } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { ThinkingBlock } from '../../components/chat/thinking/ThinkingBlock';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { HydratedActivity, HydratedPlanEntry } from '../../lib/chat-session';
import { cn } from '../../lib/cn';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { CommitGraph, type CommitGraphItem } from '../../primitives/display';
import { Check, GitCommitHorizontal, ListChecks, ShieldAlert } from '../../primitives/icon';
import { CollapsibleCard } from '../../primitives/inline-block/CollapsibleCard';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { createFlipList } from '../../primitives/motion';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../registries/inlineBlockRegistry';
import { DiffHunkActions } from '../diff/DiffHunkActions';
import {
  AutoVerifyReceiptBlock,
  type AutoVerifyReceiptPayload,
  ensureAutoVerifyInlineBlock,
} from './blocks/AutoVerifyReceipt';
import {
  type InlineQuestionAnswer,
  InlineQuestionCard,
  type InlineQuestionPayload,
} from './blocks/InlineQuestionCard';
import {
  ensureSubagentInlineBlock,
  registerSubagentInlineBlock,
  SubagentCard,
  type SubagentCardPayload,
} from './blocks/SubagentCard';

export {
  AutoVerifyReceiptBlock,
  type AutoVerifyReceiptPayload,
  type InlineQuestionAnswer,
  InlineQuestionCard,
  type InlineQuestionPayload,
  SubagentCard,
  type SubagentCardPayload,
};

/**
 * @feature ChatInlineBlocks (`ReasoningPillBlock`, `ApprovalGateBlock`, `InlineDiffBlock`, `ChecklistBlock`)
 * @invariants
 * - Modular inline stream renderers mounted strictly through `<InlineBlockHost />` via `InlineBlockRegistry`.
 * - Approval gates, checklists, and tool/diff cards wrap bodies in `<CollapsibleCard />` (`<Collapse />` `expand` spring) on Warm Usagi semantic tokens (`9999px` pill actions + `12px` card frame) with zero raw hex/px literals or outer layout chrome.
 * - `ensureDefaultChatInlineBlocks` preserves any custom/plugin overrides already registered on `registry`.
 * @consumers `<Timeline />`, `<InspectorContent />`, `<InlineBlockHost />`, `InlineBlockRegistry`, `AppShell.tsx`
 */

export interface ReasoningPillPayload {
  readonly live: boolean;
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly thoughtText: string;
  readonly startedAt?: number;
  readonly duration?: number;
  readonly pendingApprovals?: readonly PendingApprovalItem[];
  readonly onRespondApproval?: (requestId: string, decision: ApprovalGateDecision) => void;
  readonly onOpenParallel?: () => void;
  readonly onOpenFile?: (path: string) => void;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}

export type ApprovalGateDecision = 'allow_once' | 'allow_tool_in_thread' | 'reject_once';

export type ApprovalGatePayload =
  | {
      readonly mode: 'pending';
      readonly items: readonly PendingApprovalItem[];
      readonly onRespond: (requestId: string, decision: ApprovalGateDecision) => void;
    }
  | {
      readonly mode: 'recorded';
      readonly requestId: string;
      readonly title: string;
      readonly toolKey: string;
      readonly decision?: string;
    };

export interface InlineDiffHunkItem {
  readonly hunkId: string;
  readonly header: string;
  readonly startLine: number;
  readonly endLine?: number;
  readonly patch: string;
}

export interface InlineDiffPayload {
  readonly toolCallId: string;
  readonly title?: string;
  readonly summary?: string;
  readonly exitCode?: number;
  readonly filePath?: string;
  readonly hunks?: readonly InlineDiffHunkItem[];
  readonly onRevertHunk?: (filePath: string, hunkPatch: string, hunkId: string) => void;
  readonly onAskHunk?: (reference: string) => void;
  readonly onOpenParallel?: () => void;
}

export interface ChecklistItemPayload {
  readonly itemId: string;
  readonly label: string;
  readonly checked: boolean;
  readonly revision: number;
}

export interface ChecklistBlockPayload {
  readonly title?: string;
  readonly plan?: readonly HydratedPlanEntry[];
  readonly items: readonly ChecklistItemPayload[];
  readonly stale?: boolean;
  readonly embedded?: boolean;
  readonly onToggle?: (itemId: string, revision: number, nextChecked: boolean) => void;
  readonly onRefresh?: () => void;
}

export interface GitGraphBlockPayload {
  readonly title: string;
  readonly subtitle?: string;
  readonly statusLabel?: string;
  readonly statusTone?: 'neutral' | 'info' | 'success' | 'warning' | 'error';
  readonly items: readonly CommitGraphItem[];
  readonly onOpenGit?: () => void;
}

export function GitGraphBlock(props: InlineBlockComponentProps<GitGraphBlockPayload>): JSX.Element {
  return (
    <CommitGraph
      variant="inline"
      title={props.payload.title}
      subtitle={props.payload.subtitle}
      statusLabel={props.payload.statusLabel}
      statusTone={props.payload.statusTone}
      items={props.payload.items}
      headerAction={
        props.payload.onOpenGit ? (
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              props.payload.onOpenGit?.();
            }}
          >
            Open Git
          </Button>
        ) : undefined
      }
      onSelectCommit={props.payload.onOpenGit}
    />
  );
}

export function ReasoningPillBlock(
  props: InlineBlockComponentProps<ReasoningPillPayload>,
): JSX.Element {
  return (
    <ThinkingBlock
      live={props.payload.live}
      activity={props.payload.activity}
      plan={props.payload.plan}
      thoughtText={props.payload.thoughtText}
      startedAt={props.payload.startedAt}
      duration={props.payload.duration}
      pendingApprovals={props.payload.pendingApprovals}
      onRespondApproval={props.payload.onRespondApproval}
      onOpenParallel={props.payload.onOpenParallel}
      onOpenFile={props.payload.onOpenFile}
      onFetchToolOutput={props.payload.onFetchToolOutput}
    />
  );
}

export function ApprovalGateBlock(
  props: InlineBlockComponentProps<ApprovalGatePayload>,
): JSX.Element {
  const t = usePrimitiveTranslate();

  return (
    <Show
      when={props.payload.mode === 'pending' ? props.payload : undefined}
      keyed
      fallback={
        <Show when={props.payload.mode === 'recorded' ? props.payload : undefined} keyed>
          {(ap) => (
            <EmbeddedSection>
              <div
                data-recorded-approval={ap.requestId}
                class="flex flex-wrap items-center justify-between gap-2 text-caption"
              >
                <div class="inline-flex items-center gap-2 min-w-0">
                  <ShieldAlert
                    class="stroke-icon w-4 h-4 shrink-0 text-fg-muted"
                    aria-hidden="true"
                  />
                  <span class="font-medium text-fg-primary truncate">{ap.title}</span>
                  <Show when={ap.toolKey.length > 0}>
                    <span class="font-code text-fg-muted">{ap.toolKey}</span>
                  </Show>
                </div>
                <Show when={ap.decision}>
                  {(dec) => (
                    <Badge tone={dec() === 'reject_once' ? 'warning' : 'success'}>
                      {t('chat.timeline.approvalResolved', { decision: dec() })}
                    </Badge>
                  )}
                </Show>
              </div>
            </EmbeddedSection>
          )}
        </Show>
      }
    >
      {(pending) => (
        <EmbeddedSection
          title={t('chat.timeline.approvalHeading')}
          badge={<Badge tone="warning">{String(pending.items.length)}</Badge>}
        >
          <div class="flex flex-col gap-3 max-w-message-max w-full">
            <For each={pending.items}>
              {(item) => (
                <div data-pending-approval={item.requestId} class="flex flex-col gap-2.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="inline-flex items-center gap-2 min-w-0">
                      <ShieldAlert
                        class="stroke-icon w-4 h-4 shrink-0 text-safety-warning-fg"
                        aria-hidden="true"
                      />
                      <span class="text-body font-medium text-fg-primary">{item.title}</span>
                    </div>
                    <Show when={item.toolKey.length > 0}>
                      <span class="text-caption font-code text-fg-muted">{item.toolKey}</span>
                    </Show>
                  </div>
                  <div class="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        pending.onRespond(item.requestId, 'reject_once');
                      }}
                    >
                      <span>{t('chat.timeline.approvalReject')}</span>
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        pending.onRespond(item.requestId, 'allow_tool_in_thread');
                      }}
                    >
                      <span>{t('chat.timeline.approvalAllowThread')}</span>
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={() => {
                        pending.onRespond(item.requestId, 'allow_once');
                      }}
                    >
                      <span>{t('chat.timeline.approvalAllowOnce')}</span>
                    </Button>
                  </div>
                </div>
              )}
            </For>
          </div>
        </EmbeddedSection>
      )}
    </Show>
  );
}

export function InlineDiffBlock(props: InlineBlockComponentProps<InlineDiffPayload>): JSX.Element {
  const t = usePrimitiveTranslate();
  const hasSummary = (): boolean => Boolean(props.payload.summary?.trim());

  return (
    <Show
      when={hasSummary()}
      fallback={
        <div data-tool-call={props.payload.toolCallId} class="ura-tool-output-compact">
          <div class="ura-tool-output-compact-left">
            <GitCommitHorizontal
              class="stroke-icon w-3 h-3 shrink-0 text-fg-muted"
              aria-hidden="true"
            />
            <span class="text-caption font-label text-fg-secondary truncate">
              {props.payload.title || t('chat.thinking.toolOutput')}
            </span>
            <Show when={props.payload.exitCode !== undefined && props.payload.exitCode !== 0}>
              <span class="ura-tool-exit-chip font-code" data-ok="false">
                {t('chat.thinking.exitChip', { code: props.payload.exitCode ?? 0 })}
              </span>
            </Show>
          </div>
          <Show when={props.payload.onOpenParallel}>
            {(onOpenParallel) => (
              <Button variant="ghost" size="xs" onClick={() => onOpenParallel()()}>
                {t('chat.timeline.walkthroughAction')}
              </Button>
            )}
          </Show>
        </div>
      }
    >
      <CollapsibleCard
        title={props.payload.title || t('chat.thinking.toolOutput')}
        icon={
          <GitCommitHorizontal
            class="stroke-icon w-3 h-3 shrink-0 text-fg-muted"
            aria-hidden="true"
          />
        }
        statusBadge={
          <Show when={props.payload.exitCode !== undefined && props.payload.exitCode !== 0}>
            <span class="ura-tool-exit-chip font-code" data-ok="false">
              {t('chat.thinking.exitChip', { code: props.payload.exitCode ?? 0 })}
            </span>
          </Show>
        }
        actions={
          <Show when={props.payload.onOpenParallel}>
            {(onOpenParallel) => (
              <Button variant="ghost" size="xs" onClick={() => onOpenParallel()()}>
                {t('chat.timeline.walkthroughAction')}
              </Button>
            )}
          </Show>
        }
        defaultOpen={false}
      >
        <div
          data-tool-call={props.payload.toolCallId}
          class="flex flex-col items-start gap-2 pt-1 text-caption text-fg-secondary"
        >
          <pre class="m-0 max-w-full whitespace-pre-wrap break-words font-code">
            {props.payload.summary}
          </pre>
          <Show when={props.payload.filePath && (props.payload.hunks?.length ?? 0) > 0}>
            <div class="w-full flex flex-col gap-1">
              <For each={props.payload.hunks}>
                {(hunk) => (
                  <div class="flex flex-wrap items-center justify-between gap-2 rounded-control border border-solid border-border-subtle bg-bg-surface px-2 py-1">
                    <span class="font-code text-caption text-fg-muted truncate">{hunk.header}</span>
                    <DiffHunkActions
                      filePath={props.payload.filePath ?? ''}
                      startLine={hunk.startLine}
                      endLine={hunk.endLine}
                      onRevert={
                        props.payload.onRevertHunk
                          ? () =>
                              props.payload.onRevertHunk?.(
                                props.payload.filePath ?? '',
                                hunk.patch,
                                hunk.hunkId,
                              )
                          : undefined
                      }
                      onAskFix={props.payload.onAskHunk}
                    />
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </CollapsibleCard>
    </Show>
  );
}

export function ChecklistBlock(
  props: InlineBlockComponentProps<ChecklistBlockPayload>,
): JSX.Element {
  const t = usePrimitiveTranslate();
  const flipRef = createFlipList({ exitGhosts: false });
  const planEntries = (): readonly HydratedPlanEntry[] => props.payload.plan ?? [];
  const itemsById = createMemo(
    () => new Map(props.payload.items.map((item) => [item.itemId, item])),
  );
  const itemIds = () => [...itemsById().keys()];
  const totalCount = (): number => planEntries().length + props.payload.items.length;
  const doneCount = (): number =>
    planEntries().filter((entry) => entry.status === 'completed').length +
    props.payload.items.filter((item) => item.checked).length;

  const renderBody = (): JSX.Element => (
    <div data-checklist-block={props.id} class="flex flex-col gap-2">
      <Show when={props.payload.stale}>
        <div
          role="status"
          class="rounded-control border border-solid border-safety-warning-border bg-safety-warning-bg p-3 flex flex-col gap-2"
        >
          <span class="text-caption text-safety-warning-fg">
            {t('chat.inspector.checklistStale')}
          </span>
          <Button
            variant="secondary"
            onClick={() => {
              props.payload.onRefresh?.();
            }}
          >
            {t('chat.inspector.checklistRefresh')}
          </Button>
        </div>
      </Show>

      <div class="ura-ctx-task-list" ref={flipRef}>
        <For each={planEntries()}>
          {(entry) => (
            <div
              class="ura-ctx-task-row is-readonly"
              data-active={entry.status === 'in_progress' ? 'true' : undefined}
              data-flip-item=""
            >
              <Show
                when={entry.status === 'completed'}
                fallback={
                  <Show
                    when={entry.status === 'in_progress'}
                    fallback={<span class="ura-ctx-circle" aria-hidden="true" />}
                  >
                    <span class="ura-ctx-spinner" aria-hidden="true" />
                  </Show>
                }
              >
                <span class="ura-ctx-task-check-wrap" aria-hidden="true">
                  <Check class="ura-ctx-task-check stroke-icon shrink-0" aria-hidden="true" />
                </span>
              </Show>
              <span
                class={cn('ura-ctx-task-text', {
                  'is-done': entry.status === 'completed',
                  'is-active': entry.status === 'in_progress',
                })}
              >
                {entry.content}
              </span>
            </div>
          )}
        </For>

        <For each={itemIds()}>
          {(itemId) => {
            const item = () => itemsById().get(itemId);
            return (
              <ActionRow
                variant="compact"
                data-flip-item={itemId}
                ariaLabel={item()?.label}
                ariaPressed={item()?.checked}
                onClick={() => {
                  const current = item();
                  if (current) props.payload.onToggle?.(itemId, current.revision, !current.checked);
                }}
                class="ura-ctx-task-row"
              >
                <Show
                  when={item()?.checked}
                  fallback={<span class="ura-ctx-circle" aria-hidden="true" />}
                >
                  <span class="ura-ctx-task-check-wrap" aria-hidden="true">
                    <Check class="ura-ctx-task-check stroke-icon shrink-0" aria-hidden="true" />
                  </span>
                </Show>
                <span
                  class={cn('ura-ctx-task-text', {
                    'is-done': item()?.checked,
                  })}
                >
                  {item()?.label}
                </span>
              </ActionRow>
            );
          }}
        </For>
      </div>
    </div>
  );

  const progressPct = (): number =>
    totalCount() > 0 ? Math.round((doneCount() / totalCount()) * 100) : 0;

  return (
    <Show
      when={props.payload.embedded}
      fallback={
        <CollapsibleCard
          id={`checklist-${props.id}`}
          title={props.payload.title ?? t('chat.inspector.taskListHeading')}
          icon={
            <ListChecks class="stroke-icon w-4 h-4 shrink-0 text-fg-secondary" aria-hidden="true" />
          }
          statusBadge={
            <span class="inline-flex items-center gap-2">
              <span class="ura-checklist-progress-track" aria-hidden="true">
                <span
                  class="ura-checklist-progress-fill"
                  style={{ width: `${progressPct()}%` }}
                />
              </span>
              <Badge
                size="xs"
                showIcon={false}
                tone={doneCount() === totalCount() && totalCount() > 0 ? 'success' : 'neutral'}
              >
                {t('chat.inspector.taskProgress', {
                  done: String(doneCount()),
                  total: String(totalCount()),
                })}
              </Badge>
            </span>
          }
          defaultOpen
        >
          {renderBody()}
        </CollapsibleCard>
      }
    >
      {renderBody()}
    </Show>
  );
}

/**
 * Registers built-in chat inline stream renderers (`reasoning-pill`, `approval-gate`, `inline-diff`,
 * `checklist`, `git-graph`, `inline_question`, `subagent-card`, `auto-verify-receipt`). `subagent-card` is always
 * registered; cards only render when the thread actually has subagent runs, which the persisted
 * `subagents.enabled` setting governs engine-side.
 */
export function registerDefaultChatInlineBlocks(registry: InlineBlockRegistry): () => void {
  const disposers = [
    registry.register<ReasoningPillPayload>({
      kind: 'reasoning-pill',
      label: 'Reasoning',
      component: ReasoningPillBlock,
    }),
    registry.register<ApprovalGatePayload>({
      kind: 'approval-gate',
      label: 'Approval Gate',
      component: ApprovalGateBlock,
    }),
    registry.register<InlineDiffPayload>({
      kind: 'inline-diff',
      label: 'Tool & Diff Output',
      component: InlineDiffBlock,
    }),
    registry.register<ChecklistBlockPayload>({
      kind: 'checklist',
      label: 'Checklist',
      component: ChecklistBlock,
    }),
    registry.register<GitGraphBlockPayload>({
      kind: 'git-graph',
      label: 'Git Commit Graph',
      component: GitGraphBlock,
    }),
    registry.register<InlineQuestionPayload>({
      kind: 'inline_question',
      label: 'Clarification Question',
      component: InlineQuestionCard,
    }),
    registerSubagentInlineBlock(registry),
    registry.register<AutoVerifyReceiptPayload>({
      kind: 'auto-verify-receipt',
      label: 'Auto-Verify receipt',
      component: AutoVerifyReceiptBlock,
    }),
  ];

  return () => {
    for (const dispose of disposers) {
      dispose();
    }
  };
}

/** Ensures built-in chat inline renderers exist on `registry` without clobbering custom overrides. */
export function ensureDefaultChatInlineBlocks(registry: InlineBlockRegistry): void {
  if (!registry.has('reasoning-pill')) {
    registry.register<ReasoningPillPayload>({
      kind: 'reasoning-pill',
      label: 'Reasoning',
      component: ReasoningPillBlock,
    });
  }
  if (!registry.has('approval-gate')) {
    registry.register<ApprovalGatePayload>({
      kind: 'approval-gate',
      label: 'Approval Gate',
      component: ApprovalGateBlock,
    });
  }
  if (!registry.has('inline-diff')) {
    registry.register<InlineDiffPayload>({
      kind: 'inline-diff',
      label: 'Tool & Diff Output',
      component: InlineDiffBlock,
    });
  }
  if (!registry.has('checklist')) {
    registry.register<ChecklistBlockPayload>({
      kind: 'checklist',
      label: 'Checklist',
      component: ChecklistBlock,
    });
  }
  if (!registry.has('git-graph')) {
    registry.register<GitGraphBlockPayload>({
      kind: 'git-graph',
      label: 'Git Commit Graph',
      component: GitGraphBlock,
    });
  }
  if (!registry.has('inline_question')) {
    registry.register<InlineQuestionPayload>({
      kind: 'inline_question',
      label: 'Clarification Question',
      component: InlineQuestionCard,
    });
  }
  ensureSubagentInlineBlock(registry);
  ensureAutoVerifyInlineBlock(registry);
}
