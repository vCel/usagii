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
import { Check, FileTypeIcon, GitCommitHorizontal, ListChecks, ShieldAlert } from '../../primitives/icon';
import { CollapsibleCard } from '../../primitives/inline-block/CollapsibleCard';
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

function splitDiffPath(filePath: string | undefined): { name: string; dir: string } {
  if (!filePath) return { name: '', dir: '' };
  const normalized = filePath.replace(/\\/g, '/');
  const slash = normalized.lastIndexOf('/');
  if (slash < 0) return { name: normalized, dir: '' };
  return { name: normalized.slice(slash + 1), dir: normalized.slice(0, slash) };
}

function parseDiffPatchLines(patch: string): Array<{ kind: 'add' | 'del' | 'ctx'; text: string }> {
  return patch
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line, idx, arr) => !(idx === arr.length - 1 && line === ''))
    .map((line) => {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        return { kind: 'add' as const, text: line.slice(1) };
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        return { kind: 'del' as const, text: line.slice(1) };
      }
      return { kind: 'ctx' as const, text: line.startsWith(' ') ? line.slice(1) : line };
    });
}

function countDiffStats(hunks: readonly InlineDiffHunkItem[] | undefined): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks ?? []) {
    for (const line of parseDiffPatchLines(hunk.patch)) {
      if (line.kind === 'add') additions += 1;
      else if (line.kind === 'del') deletions += 1;
    }
  }
  return { additions, deletions };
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
            <div data-recorded-approval={ap.requestId} class="ura-approval-recorded">
              <div class="inline-flex items-center gap-2 min-w-0">
                <ShieldAlert
                  class="stroke-icon w-4 h-4 shrink-0 text-fg-muted"
                  aria-hidden="true"
                />
                <span class="text-caption font-label text-fg-primary truncate">{ap.title}</span>
                <Show when={ap.toolKey.length > 0}>
                  <span class="text-caption font-code text-fg-muted">{ap.toolKey}</span>
                </Show>
              </div>
              <Show when={ap.decision}>
                {(dec) => (
                  <Badge size="xs" tone={dec() === 'reject_once' ? 'warning' : 'success'}>
                    {t('chat.timeline.approvalResolved', { decision: dec() })}
                  </Badge>
                )}
              </Show>
            </div>
          )}
        </Show>
      }
    >
      {(pending) => (
        <div class="flex flex-col gap-3 max-w-message-max w-full">
          <For each={pending.items}>
            {(item) => {
              const isShell = () => item.toolKind === 'execute';
              const codeText = () => item.title.replace(/^Run\s+/i, '');
              const metaTag = () =>
                [isShell() ? 'bash' : item.toolKind, item.toolKey].filter(Boolean).join(' · ');
              return (
                <div data-pending-approval={item.requestId} class="ura-approval-sheet">
                  <div class="ura-approval-sheet-head">
                    <span class="ura-approval-sheet-title">{item.title}</span>
                    <Show when={metaTag().length > 0}>
                      <span class="ura-approval-sheet-tag">{metaTag()}</span>
                    </Show>
                  </div>
                  <pre class="ura-approval-code">
                    <Show when={isShell()}>
                      <span class="ura-approval-code-prompt" aria-hidden="true">
                        ${' '}
                      </span>
                    </Show>
                    {codeText()}
                  </pre>
                  <div class="ura-approval-sheet-footer">
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        pending.onRespond(item.requestId, 'reject_once');
                      }}
                    >
                      <span>{t('chat.timeline.approvalReject')}</span>
                    </Button>
                    <div class="inline-flex flex-wrap items-center gap-2">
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
                </div>
              );
            }}
          </For>
        </div>
      )}
    </Show>
  );
}

export function InlineDiffBlock(props: InlineBlockComponentProps<InlineDiffPayload>): JSX.Element {
  const t = usePrimitiveTranslate();
  const hasHunks = (): boolean => (props.payload.hunks?.length ?? 0) > 0;
  const hasSummary = (): boolean => Boolean(props.payload.summary?.trim());
  const pathParts = createMemo(() => splitDiffPath(props.payload.filePath));
  const stats = createMemo(() => countDiffStats(props.payload.hunks));

  return (
    <Show
      when={hasSummary() || hasHunks()}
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
      <div data-tool-call={props.payload.toolCallId} class="ura-inline-diff">
        <div class="ura-inline-diff-bar">
          <div class="ura-inline-diff-bar-left">
            <Show
              when={props.payload.filePath}
              fallback={
                <GitCommitHorizontal
                  class="stroke-icon w-3.5 h-3.5 shrink-0 text-fg-muted"
                  aria-hidden="true"
                />
              }
            >
              {(fp) => <FileTypeIcon path={fp()} />}
            </Show>
            <span class="ura-inline-diff-name">
              {pathParts().name || props.payload.title || t('chat.thinking.toolOutput')}
            </span>
            <Show when={pathParts().dir.length > 0}>
              <span class="ura-inline-diff-dir">{pathParts().dir}</span>
            </Show>
          </div>
          <div class="ura-inline-diff-bar-right">
            <Show when={hasHunks()}>
              <span class="ura-inline-diff-stats">
                <span class="ura-inline-diff-stat-add">+{stats().additions}</span>
                <span class="ura-inline-diff-stat-del">-{stats().deletions}</span>
              </span>
            </Show>
            <Show when={props.payload.exitCode !== undefined && props.payload.exitCode !== 0}>
              <span class="ura-tool-exit-chip font-code" data-ok="false">
                {t('chat.thinking.exitChip', { code: props.payload.exitCode ?? 0 })}
              </span>
            </Show>
            <Show when={props.payload.onOpenParallel}>
              {(onOpenParallel) => (
                <Button variant="ghost" size="xs" onClick={() => onOpenParallel()()}>
                  {t('chat.timeline.walkthroughAction')}
                </Button>
              )}
            </Show>
          </div>
        </div>

        <Show when={hasSummary() && !hasHunks()}>
          <pre class="ura-inline-diff-summary">{props.payload.summary}</pre>
        </Show>

        <Show when={hasHunks()}>
          <For each={props.payload.hunks}>
            {(hunk) => (
              <div class="ura-inline-diff-hunk">
                <div class="ura-inline-diff-hunk-bar">
                  <span class="truncate">{hunk.header}</span>
                  <Show when={props.payload.filePath}>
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
                  </Show>
                </div>
                <div class="ura-inline-diff-code">
                  <For each={parseDiffPatchLines(hunk.patch)}>
                    {(line) => (
                      <div class="ura-inline-diff-line" data-kind={line.kind}>
                        <span class="ura-inline-diff-gutter" aria-hidden="true">
                          {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                        </span>
                        <span class="ura-inline-diff-text">{line.text}</span>
                      </div>
                    )}
                  </For>
                </div>
              </div>
            )}
          </For>
        </Show>
      </div>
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
