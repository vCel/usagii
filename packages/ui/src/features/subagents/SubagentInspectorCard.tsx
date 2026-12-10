import type { JSX } from '@solidjs/web';
import {
  isSubagentInheritHarnessId,
  type PendingApprovalItem,
  type SubagentProfile,
  type SubagentRoleKind,
  type SubagentRunState,
  type SubagentStep,
  type SubagentStepStatus,
} from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { IconButton } from '../../primitives/controls/IconButton';
import {
  Bot,
  Check,
  Code,
  Compass,
  FileText,
  FlaskConical,
  GitBranch,
  Maximize2,
  Minimize,
  PanelRight,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  X,
} from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';

/** Compact collapsed tile shows up to 4 tool-chip slots (3 icons + `+N` overflow pill when >4). */
export const MAX_COMPACT_CHIPS = 4;

export type SubagentDisplayStatus = 'running' | 'needs_you' | 'completed' | 'failed' | 'cancelled';

export type SubagentStepToolKind = 'search' | 'file' | 'terminal' | 'git' | 'shield' | 'check';

const KNOWN_MODEL_LABELS: Readonly<Record<string, string>> = {
  'gemini-2.5-flash': 'Gemini 2.5 Flash',
  'gemini-2.5-pro': 'Gemini 2.5 Pro',
  'claude-sonnet-4-5': 'Sonnet 4.5',
  'claude-opus-4-5': 'Opus 4.5',
  'claude-haiku-4-5': 'Haiku 4.5',
  'gpt-5-mini': 'GPT-5 Mini',
  'gpt-5': 'GPT-5',
  'o4-mini': 'o4-mini',
};

/**
 * Formats a clean, jargon-free model subtitle for Inspector subagent cards (e.g.
 * `google/gemini-2.5-flash` -> `Gemini 2.5 Flash`, `claude-sonnet-4-5` -> `Sonnet 4.5`).
 * Never exposes internal `in-process` or `sub-01` identifiers. An `'inherit'` profile (legacy
 * `'direct-api'`) runs on the parent chat's harness with that harness's own model, so without an
 * explicit `modelId` it shows `inheritLabel` ("Inherit current") instead of its unused profile model.
 */
export function formatSubagentModelLabel(
  modelId?: string,
  profile?: SubagentProfile,
  inheritLabel = '',
): string {
  if (modelId === undefined && profile && isSubagentInheritHarnessId(profile.harnessId)) {
    return inheritLabel;
  }
  const raw = (modelId ?? profile?.modelId ?? '').trim();
  if (!raw) return '';
  const stripped = raw.includes('/') ? (raw.split('/').pop() ?? raw) : raw;
  const known = KNOWN_MODEL_LABELS[stripped.toLowerCase()];
  if (known) return known;
  return stripped
    .replace(/^claude-/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Formats elapsed seconds as `m:ss` (e.g. `0:04`, `1:18`). */
export function formatSubagentElapsed(
  startedAt?: number,
  finishedAt?: number,
  nowMs: number = Date.now(),
): string {
  if (!startedAt) return '0:00';
  const end = finishedAt && finishedAt >= startedAt ? finishedAt : nowMs;
  const totalSec = Math.max(0, Math.floor((end - startedAt) / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? `0${secs}` : String(secs)}`;
}

/** Infers the semantic tool-call icon kind for a subagent step or live tool activity. */
export function inferSubagentStepToolKind(
  label: string,
  activity?: string,
  status?: SubagentStepStatus,
): SubagentStepToolKind {
  const text = `${label} ${activity ?? ''}`.toLowerCase();
  if (
    text.includes('search') ||
    text.includes('grep') ||
    text.includes('find') ||
    text.includes('scan') ||
    text.includes('explor') ||
    text.includes('map')
  ) {
    return 'search';
  }
  if (
    text.includes('test') ||
    text.includes('run ') ||
    text.includes('bash') ||
    text.includes('shell') ||
    text.includes('cmd') ||
    text.includes('build') ||
    text.includes('verify')
  ) {
    return 'terminal';
  }
  if (
    text.includes('git') ||
    text.includes('worktree') ||
    text.includes('branch') ||
    text.includes('diff') ||
    text.includes('merge') ||
    text.includes('commit')
  ) {
    return 'git';
  }
  if (
    text.includes('approv') ||
    text.includes('perm') ||
    text.includes('guard') ||
    text.includes('review') ||
    text.includes('audit')
  ) {
    return 'shield';
  }
  if (status === 'completed' && (text.includes('return') || text.includes('summar'))) {
    return 'check';
  }
  return 'file';
}

/**
 * Matches a parent-thread pending approval item belonging to a specific subagent run
 * (`SubagentApprovalScope` stamps `requestId: "apr-sub-<runId>-…"`, `toolCallId: "subagent:<runId>:…"`,
 * or spawn-gate `toolKey: "subagent.spawn:<profileId>"`).
 */
export function matchPendingApprovalForRun(
  run: SubagentRunState,
  pendingApprovals?: readonly PendingApprovalItem[],
): PendingApprovalItem | undefined {
  if (!pendingApprovals || pendingApprovals.length === 0) return undefined;
  const reqPrefix = `apr-sub-${run.runId}-`;
  const toolCallPrefix = `subagent:${run.runId}:`;
  const exact = pendingApprovals.find(
    (item) => item.requestId.startsWith(reqPrefix) || item.toolCallId.startsWith(toolCallPrefix),
  );
  if (exact) return exact;
  if (run.status === 'pending') {
    const spawnKey = `subagent.spawn:${run.profileId}`;
    return pendingApprovals.find((item) => item.toolKey === spawnKey);
  }
  return undefined;
}

export function renderSubagentRoleIcon(roleKind?: SubagentRoleKind, compact = false): JSX.Element {
  const cls = compact ? 'stroke-icon w-3 h-3 shrink-0' : 'stroke-icon w-3.5 h-3.5 shrink-0';
  switch (roleKind) {
    case 'explore':
      return <Compass class={cls} aria-hidden="true" />;
    case 'implement':
      return <Code class={cls} aria-hidden="true" />;
    case 'review':
      return <ShieldCheck class={cls} aria-hidden="true" />;
    case 'verify':
      return <FlaskConical class={cls} aria-hidden="true" />;
    default:
      return <Bot class={cls} aria-hidden="true" />;
  }
}

export function renderSubagentToolIcon(
  kind: SubagentStepToolKind,
  status?: SubagentStepStatus,
): JSX.Element {
  const cls = 'stroke-icon w-3 h-3 shrink-0';
  if (status === 'failed') {
    return <X class={cls} aria-hidden="true" />;
  }
  switch (kind) {
    case 'search':
      return <Search class={cls} aria-hidden="true" />;
    case 'terminal':
      return <Terminal class={cls} aria-hidden="true" />;
    case 'git':
      return <GitBranch class={cls} aria-hidden="true" />;
    case 'shield':
      return <ShieldCheck class={cls} aria-hidden="true" />;
    case 'check':
      return <Check class={cls} aria-hidden="true" />;
    default:
      return <FileText class={cls} aria-hidden="true" />;
  }
}

export interface SubagentInspectorCardProps {
  readonly run: SubagentRunState;
  readonly profile?: SubagentProfile;
  readonly modelLabel?: string;
  readonly pendingApproval?: PendingApprovalItem;
  readonly sideChatActive?: boolean;
  readonly defaultCollapsed?: boolean;
  readonly onOpenSideChat: (runId: string) => void;
  readonly onRespondApproval?: (requestId: string, decision: 'allow_once' | 'reject_once') => void;
  readonly onAbort?: (run: SubagentRunState) => void;
  readonly onRetry?: (run: SubagentRunState) => void;
}

/**
 * What the hover tooltip describes. Steps are referenced by `SubagentStep.index` (never by object)
 * so the tooltip re-reads the live step from `props.run` on every `subagent.update`.
 */
type PopoverTarget =
  | { readonly kind: 'step'; readonly stepIndex: number; readonly anchor: HTMLElement }
  | { readonly kind: 'overflow'; readonly anchor: HTMLElement };

/**
 * @primitive SubagentInspectorCard
 * @invariants
 * - Renders inside the 300px Inspector `.ura-ctx-card` `Subagents` container (expanded worker card + collapsible compact tile) matching the local-only (untracked) `docs/design/mocks/subagent-card-mockup.html`.
 * - Header displays role icon, profile name, clean model subtitle only (never `in-process` / `sub-01`), status pill, `PanelRight` side-chat button, and `Minimize` collapse button.
 * - Proportional `5px` segmented progress bar has zero layout/height shift on hover; hovering a segment, step row, or compact `+N` overflow chip blooms a left-anchored `<GlassPopover role="tooltip" placement="left" />` linked through the anchor's `aria-describedby`.
 * - The tooltip stores the step's `index` (never the object) and re-reads it from `props.run`; steps render through `<For keyed={false}>` so live `subagent.update` frames patch the DOM in place. Every collapse/expand closes the tooltip and cancels its close timer.
 * - Pending segments (`data-interactive="false"`) are native-disabled: unfocusable, unclickable, no tooltip, no side chat.
 * - Collapsed compact tile caps tool-call chips at `MAX_COMPACT_CHIPS = 4` (`[ic][ic][ic][+N]` with right-aligned `+N` pill matching chip height).
 * - Composes strictly from `<Button />`, `<IconButton />`, `<GlassPopover />`, and `<Icon />` primitives with zero raw interactive tags or hardcoded literals.
 * @consumers `InspectorContent.tsx`, `packages/ui/test/subagent-inspector-card.test.tsx`
 */
export function SubagentInspectorCard(props: SubagentInspectorCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [collapsed, setCollapsedState] = createSignal(Boolean(props.defaultCollapsed));
  const [nowMs, setNowMs] = createSignal(Date.now());
  const [popoverTarget, setPopoverTarget] = createSignal<PopoverTarget | null>(null);
  const [displayedTarget, setDisplayedTarget] = createSignal<PopoverTarget | null>(null);
  const tooltipId = `ura-sa-tooltip-${createUniqueId()}`;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  createEffect(
    () => popoverTarget(),
    (target) => {
      if (target) setDisplayedTarget(target);
    },
  );

  const isRunning = (): boolean => props.run.status === 'running' || props.run.status === 'pending';

  createEffect(
    () => isRunning(),
    (running) => {
      if (!running) return;
      const id = setInterval(() => setNowMs(Date.now()), 1000);
      return () => clearInterval(id);
    },
  );

  onCleanup(() => {
    if (closeTimer !== undefined) clearTimeout(closeTimer);
  });

  const cancelPopoverClose = (): void => {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  };

  const schedulePopoverClose = (): void => {
    cancelPopoverClose();
    closeTimer = setTimeout(() => {
      setPopoverTarget(null);
      closeTimer = undefined;
    }, 110);
  };

  const closePopoverNow = (): void => {
    cancelPopoverClose();
    setPopoverTarget(null);
  };

  /** Every collapse/expand swaps the DOM the tooltip is anchored to, so it always closes first. */
  const setCollapsed = (next: boolean): void => {
    closePopoverNow();
    setCollapsedState(next);
  };

  const openStepPopover = (stepIndex: number, anchor: HTMLElement): void => {
    cancelPopoverClose();
    setPopoverTarget({ kind: 'step', stepIndex, anchor });
  };

  const openOverflowPopover = (anchor: HTMLElement): void => {
    cancelPopoverClose();
    setPopoverTarget({ kind: 'overflow', anchor });
  };

  const popoverStep = createMemo((): SubagentStep | undefined => {
    const target = displayedTarget();
    if (target?.kind !== 'step') return undefined;
    return props.run.steps.find((step) => step.index === target.stepIndex);
  });

  /** `aria-describedby` for an anchor: the tooltip id while it describes that anchor. */
  const describedBy = (anchor: HTMLElement | undefined): string | undefined =>
    anchor !== undefined && popoverTarget()?.anchor === anchor ? tooltipId : undefined;

  const displayStatus = createMemo((): SubagentDisplayStatus => {
    if (props.pendingApproval) return 'needs_you';
    switch (props.run.status) {
      case 'completed':
        return 'completed';
      case 'failed':
        return 'failed';
      case 'cancelled':
        return 'cancelled';
      default:
        return 'running';
    }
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

  const roleName = (): string =>
    props.run.profileName ?? props.profile?.name ?? props.run.profileId;

  const modelSubtitle = createMemo((): string => {
    if (props.modelLabel !== undefined) return props.modelLabel;
    return formatSubagentModelLabel(
      undefined,
      props.profile,
      t('subagents.settings.harness.inherit'),
    );
  });

  const elapsedLabel = createMemo((): string =>
    formatSubagentElapsed(props.run.startedAt, props.run.finishedAt, nowMs()),
  );

  const totalSteps = (): number => Math.max(1, props.run.totalSteps || props.run.steps.length);

  const completedStepsCount = createMemo(
    () => props.run.steps.filter((step) => step.status === 'completed').length,
  );

  const progressFraction = createMemo((): string => {
    const total = totalSteps();
    if (props.run.status === 'completed') return `${total}/${total}`;
    const done = completedStepsCount();
    const current = Math.max(done, Math.min(total, props.run.currentStep));
    return `${current}/${total}`;
  });

  const activeStep = createMemo((): SubagentStep | undefined => {
    const runningStep = props.run.steps.find((s) => s.status === 'running');
    if (runningStep) return runningStep;
    const byIdx = props.run.steps.find((s) => s.index === props.run.currentStep);
    if (byIdx) return byIdx;
    return props.run.steps[props.run.steps.length - 1];
  });

  const activeWellText = createMemo((): string => {
    const approval = props.pendingApproval;
    if (approval) {
      return approval.title || approval.toolKey;
    }
    if (props.run.status === 'completed') {
      const doneSummary = activeStep()?.summary?.trim() || props.run.returnEnvelope?.trim();
      return doneSummary
        ? `${t('subagents.inspector.doneIn', { duration: elapsedLabel() })} · ${doneSummary}`
        : t('subagents.inspector.doneIn', { duration: elapsedLabel() });
    }
    if (props.run.status === 'failed' || props.run.status === 'cancelled') {
      return (
        props.run.returnEnvelope?.trim() ||
        activeStep()?.summary?.trim() ||
        (props.run.status === 'cancelled'
          ? t('subagents.status.stopped')
          : t('subagents.status.failed'))
      );
    }
    const activity = props.run.activeToolActivity?.trim();
    if (activity) return activity;
    return activeStep()?.label ?? roleName();
  });

  const recentFinishedSteps = createMemo((): readonly SubagentStep[] =>
    props.run.steps
      .filter((step) => step.status === 'completed' || step.status === 'failed')
      .slice(-3)
      .reverse(),
  );

  const compactChips = createMemo(() => {
    const steps = props.run.steps;
    if (steps.length <= MAX_COMPACT_CHIPS) {
      return { visible: steps, folded: [] as readonly SubagentStep[] };
    }
    const visibleCount = MAX_COMPACT_CHIPS - 1;
    return {
      visible: steps.slice(0, visibleCount),
      folded: steps.slice(visibleCount),
    };
  });

  const segmentVisualState = (
    step: SubagentStep,
  ): 'completed' | 'running' | 'needs_you' | 'failed' | 'pending' => {
    if (step.status === 'completed') return 'completed';
    if (step.status === 'failed') return 'failed';
    if (
      props.pendingApproval &&
      (step.status === 'running' || step.index === props.run.currentStep)
    ) {
      return 'needs_you';
    }
    if (step.status === 'running') return 'running';
    return 'pending';
  };

  const stepStatusText = (status: SubagentStepStatus): string => {
    switch (status) {
      case 'completed':
        return t('subagents.status.done');
      case 'running':
        return t('subagents.status.running');
      case 'failed':
        return t('subagents.status.failed');
      case 'skipped':
        return t('subagents.status.stopped');
      default:
        return t('subagents.status.pending');
    }
  };

  return (
    <article
      data-flip-item
      data-subagent-worker={props.run.runId}
      data-status={displayStatus()}
      data-collapsed={collapsed() ? 'true' : 'false'}
      class="ura-sa-worker-shell"
    >
      <Show
        when={!collapsed()}
        fallback={
          <div class="ura-sa-compact-body">
            <div class="ura-sa-compact-expand-wrap">
              <ActionRow
                variant="compact"
                class="w-full"
                ariaLabel={t('subagents.inspector.expandCard', { name: roleName() })}
                onClick={() => setCollapsed(false)}
              >
                <span class="ura-sa-compact-left">
                  <span class="ura-sa-compact-vendor">
                    {renderSubagentRoleIcon(props.run.roleKind ?? props.profile?.roleKind, true)}
                  </span>
                  <span class="ura-sa-compact-name">{roleName()}</span>
                </span>
              </ActionRow>
            </div>

            <div class="ura-sa-chip-strip" data-subagent-compact-chips={props.run.runId}>
              <For keyed={false} each={compactChips().visible}>
                {(step) => {
                  const kind = () =>
                    inferSubagentStepToolKind(step().label, undefined, step().status);
                  const state = () => segmentVisualState(step());
                  let chipRef: HTMLSpanElement | undefined;
                  return (
                    <span
                      ref={chipRef}
                      class="ura-sa-chip-wrap"
                      data-subagent-chip="true"
                      onPointerEnter={() => {
                        if (chipRef) openStepPopover(step().index, chipRef);
                      }}
                      onPointerLeave={schedulePopoverClose}
                      onFocusIn={() => {
                        if (chipRef) openStepPopover(step().index, chipRef);
                      }}
                      onFocusOut={schedulePopoverClose}
                    >
                      <ActionRow
                        variant="compact"
                        ariaLabel={`${step().index}/${totalSteps()} ${step().label}`}
                        ariaDescribedBy={describedBy(chipRef)}
                        onClick={() => setCollapsed(false)}
                      >
                        <span class="ura-sa-mini-chip-inner" data-state={state()}>
                          {renderSubagentToolIcon(kind(), step().status)}
                        </span>
                      </ActionRow>
                    </span>
                  );
                }}
              </For>
              <Show when={compactChips().folded.length > 0}>
                {(() => {
                  let overflowRef: HTMLSpanElement | undefined;
                  return (
                    <span
                      ref={overflowRef}
                      class="ura-sa-chip-wrap"
                      data-subagent-overflow-pill="true"
                      onPointerEnter={() => {
                        if (overflowRef) openOverflowPopover(overflowRef);
                      }}
                      onPointerLeave={schedulePopoverClose}
                      onFocusIn={() => {
                        if (overflowRef) openOverflowPopover(overflowRef);
                      }}
                      onFocusOut={schedulePopoverClose}
                    >
                      <ActionRow
                        variant="compact"
                        ariaLabel={t('subagents.inspector.moreSteps', {
                          count: String(compactChips().folded.length),
                        })}
                        ariaDescribedBy={describedBy(overflowRef)}
                        onClick={() => setCollapsed(false)}
                      >
                        <span class="ura-sa-mini-overflow-label font-code">
                          {`+${compactChips().folded.length}`}
                        </span>
                      </ActionRow>
                    </span>
                  );
                })()}
              </Show>
            </div>

            <div class="ura-sa-compact-right">
              <span
                class="ura-sa-dot-only"
                data-status={displayStatus()}
                aria-hidden="true"
                title={statusLabel()}
              />
              <span class="sr-only">{statusLabel()}</span>
              <span class="ura-sa-well-time font-code">{elapsedLabel()}</span>
              <IconButton
                size="xs"
                variant="ghost"
                ariaLabel={t('subagents.inspector.expandCard', { name: roleName() })}
                icon={<Maximize2 class="stroke-icon w-3 h-3" aria-hidden="true" />}
                onClick={() => setCollapsed(false)}
              />
            </div>
          </div>
        }
      >
        <div class="ura-sa-tile-body">
          {/* Header: role icon, name + clean model subtitle, status pill, side chat + collapse buttons */}
          <header class="ura-sa-top">
            <div class="ura-sa-ident">
              <span class="ura-sa-vendor-box">
                {renderSubagentRoleIcon(props.run.roleKind ?? props.profile?.roleKind)}
              </span>
              <div class="ura-sa-name-col">
                <span class="ura-sa-role">{roleName()}</span>
                <Show when={modelSubtitle().length > 0}>
                  <span class="ura-sa-subline" data-subagent-model-subtitle="true">
                    {modelSubtitle()}
                  </span>
                </Show>
              </div>
            </div>

            <div class="ura-sa-top-right">
              <span class="ura-sa-badge" data-status={displayStatus()}>
                <span class="ura-sa-badge-dot" aria-hidden="true" />
                <span>{statusLabel()}</span>
              </span>
              <IconButton
                size="xs"
                variant="ghost"
                active={Boolean(props.sideChatActive)}
                ariaLabel={t('subagents.inspector.openSideChat', { name: roleName() })}
                icon={<PanelRight class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                onClick={() => props.onOpenSideChat(props.run.runId)}
              />
              <IconButton
                size="xs"
                variant="ghost"
                ariaLabel={t('subagents.inspector.collapseCard', { name: roleName() })}
                icon={<Minimize class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                onClick={() => setCollapsed(true)}
              />
            </div>
          </header>

          {/* Recessed Active Step Well */}
          <div class="ura-sa-well" data-status={displayStatus()}>
            <div class="ura-sa-well-left">
              <span class="ura-sa-tool-sq" data-status={displayStatus()}>
                <Show
                  when={!props.pendingApproval}
                  fallback={<ShieldAlert class="stroke-icon w-3 h-3" aria-hidden="true" />}
                >
                  <Show
                    when={props.run.status !== 'completed'}
                    fallback={<Check class="stroke-icon w-3 h-3" aria-hidden="true" />}
                  >
                    <Show
                      when={props.run.status !== 'failed' && props.run.status !== 'cancelled'}
                      fallback={<X class="stroke-icon w-3 h-3" aria-hidden="true" />}
                    >
                      {renderSubagentToolIcon(
                        inferSubagentStepToolKind(
                          activeStep()?.label ?? '',
                          props.run.activeToolActivity,
                          activeStep()?.status,
                        ),
                      )}
                    </Show>
                  </Show>
                </Show>
              </span>
              <span
                class="ura-sa-well-text"
                data-shimmer={displayStatus() === 'running' ? 'true' : undefined}
                title={activeWellText()}
              >
                {activeWellText()}
              </span>
            </div>
            <span class="ura-sa-well-time font-code">{elapsedLabel()}</span>
          </div>

          {/* Zero-shift Proportional Segmented Progress Bar */}
          <section
            class="ura-sa-seg-track"
            aria-label={t('subagents.card.roadmapAria', { name: roleName() })}
          >
            <For keyed={false} each={props.run.steps}>
              {(step) => {
                const state = () => segmentVisualState(step());
                // Pending segments are inert: unfocusable, unclickable, and never open the tooltip.
                const interactive = () => state() !== 'pending';
                let segRef: HTMLDivElement | undefined;
                createEffect(
                  () => ({ inert: !interactive(), anchor: popoverTarget()?.anchor }),
                  ({ inert, anchor }) => {
                    if (inert && segRef && anchor === segRef) {
                      closePopoverNow();
                    }
                  },
                );
                return (
                  <div
                    ref={segRef}
                    class="ura-sa-seg-hit"
                    data-state={state()}
                    data-finished={props.run.status === 'completed' ? 'true' : undefined}
                    data-interactive={interactive() ? 'true' : 'false'}
                    onPointerEnter={() => {
                      if (segRef && interactive()) openStepPopover(step().index, segRef);
                    }}
                    onPointerLeave={schedulePopoverClose}
                    onFocusIn={() => {
                      if (segRef && interactive()) openStepPopover(step().index, segRef);
                    }}
                    onFocusOut={schedulePopoverClose}
                  >
                    <ActionRow
                      variant="compact"
                      class="w-full"
                      disabled={!interactive()}
                      ariaLabel={`${step().index}/${totalSteps()} ${step().label}`}
                      ariaDescribedBy={describedBy(segRef)}
                      onClick={() => {
                        if (interactive()) props.onOpenSideChat(props.run.runId);
                      }}
                    >
                      <span class="ura-sa-seg-bar">
                        <Show when={state() === 'running' || state() === 'needs_you'}>
                          <span class="ura-sa-seg-fill" />
                        </Show>
                      </span>
                    </ActionRow>
                  </div>
                );
              }}
            </For>
          </section>

          {/* Flush-left Completed / Recent Step Rows */}
          <Show when={recentFinishedSteps().length > 0}>
            <ol class="ura-sa-steps-list">
              <For keyed={false} each={recentFinishedSteps()}>
                {(step, idx) => {
                  const kind = () =>
                    inferSubagentStepToolKind(step().label, undefined, step().status);
                  let rowRef: HTMLLIElement | undefined;
                  // Keep the hovered step tooltip synced if `recentFinishedSteps` shifts under this row.
                  createEffect(
                    () => ({ currentStepIndex: step().index, target: popoverTarget() }),
                    ({ currentStepIndex, target }) => {
                      if (
                        rowRef &&
                        target?.kind === 'step' &&
                        target.anchor === rowRef &&
                        target.stepIndex !== currentStepIndex
                      ) {
                        setPopoverTarget({
                          kind: 'step',
                          stepIndex: currentStepIndex,
                          anchor: rowRef,
                        });
                      }
                    },
                  );
                  return (
                    <li
                      ref={rowRef}
                      class="ura-sa-step-item"
                      data-age={String(idx)}
                      onPointerEnter={() => {
                        if (rowRef) openStepPopover(step().index, rowRef);
                      }}
                      onPointerLeave={schedulePopoverClose}
                      onFocusIn={() => {
                        if (rowRef) openStepPopover(step().index, rowRef);
                      }}
                      onFocusOut={schedulePopoverClose}
                    >
                      <ActionRow
                        variant="compact"
                        class="w-full"
                        ariaDescribedBy={describedBy(rowRef)}
                        onClick={() => props.onOpenSideChat(props.run.runId)}
                      >
                        <span class="ura-sa-step-row-inner">
                          <span class="ura-sa-step-left">
                            <span class="ura-sa-step-ic">
                              {renderSubagentToolIcon(kind(), step().status)}
                            </span>
                            <span class="ura-sa-step-label">{step().label}</span>
                          </span>
                          <span class="ura-sa-step-dur font-code">
                            {`${step().index}/${totalSteps()}`}
                          </span>
                        </span>
                      </ActionRow>
                    </li>
                  );
                }}
              </For>
            </ol>
          </Show>

          {/* Footer: Needs-You Approval Gate OR Full-Width Retry OR Progress Counter (+ Stop) */}
          <footer class="ura-sa-foot">
            <Show
              when={props.pendingApproval}
              keyed
              fallback={
                <Show
                  when={
                    (props.run.status === 'failed' || props.run.status === 'cancelled') &&
                    props.onRetry
                  }
                  fallback={
                    <>
                      <div class="ura-sa-foot-left">
                        <Show when={isRunning() && props.onAbort}>
                          {(abort) => (
                            <Button
                              variant="ghost"
                              size="xs"
                              leadingIcon={
                                <Square class="stroke-icon w-2.5 h-2.5" aria-hidden="true" />
                              }
                              onClick={() => abort()(props.run)}
                            >
                              {t('subagents.inspector.stop')}
                            </Button>
                          )}
                        </Show>
                      </div>
                      <div class="ura-sa-foot-right">
                        <span class="ura-sa-frac font-code" data-subagent-progress="true">
                          {progressFraction()}
                        </span>
                      </div>
                    </>
                  }
                >
                  <Button
                    variant="secondary"
                    size="sm"
                    class="w-full"
                    leadingIcon={<RotateCcw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                    onClick={() => props.onRetry?.(props.run)}
                  >
                    {t('subagents.inspector.retry')}
                  </Button>
                </Show>
              }
            >
              {(approval) => (
                <div class="ura-sa-gate-split" data-subagent-approval-gate={approval.requestId}>
                  <Button
                    variant="destructive"
                    size="sm"
                    class="w-full"
                    onClick={() => props.onRespondApproval?.(approval.requestId, 'reject_once')}
                  >
                    {t('subagents.inspector.decline')}
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    class="w-full"
                    onClick={() => props.onRespondApproval?.(approval.requestId, 'allow_once')}
                  >
                    {t('subagents.inspector.allow')}
                  </Button>
                </div>
              )}
            </Show>
          </footer>
        </div>
      </Show>

      {/* Left-anchored hover tooltip for step & +N overflow inspection (non-interactive) */}
      <GlassPopover
        open={popoverTarget() !== null}
        onClose={closePopoverNow}
        id={tooltipId}
        role="tooltip"
        ariaLabel={t('subagents.card.roadmapAria', { name: roleName() })}
        placement="left"
        align="start"
        originBloom
        anchorEl={() => displayedTarget()?.anchor}
        onPointerEnter={cancelPopoverClose}
        onPointerLeave={schedulePopoverClose}
      >
        <div class="ura-sa-step-popover-body">
          <Show
            when={popoverStep()}
            fallback={
              <Show when={displayedTarget()?.kind === 'overflow'}>
                <div class="ura-sa-pop-overflow">
                  <div class="ura-sa-pop-head">
                    <span class="ura-sa-pop-title">{roleName()}</span>
                    <span class="ura-sa-pop-meta font-code">
                      {t('subagents.inspector.moreSteps', {
                        count: String(compactChips().folded.length),
                      })}
                    </span>
                  </div>
                  <div class="ura-sa-pop-overflow-list">
                    <For keyed={false} each={compactChips().folded}>
                      {(step) => (
                        <div class="ura-sa-pop-overflow-row">
                          <span class="ura-sa-pop-overflow-left">
                            {renderSubagentToolIcon(
                              inferSubagentStepToolKind(step().label, undefined, step().status),
                              step().status,
                            )}
                            <span>{step().label}</span>
                          </span>
                          <span class="ura-sa-pop-meta font-code">
                            {`${step().index}/${totalSteps()}`}
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </div>
              </Show>
            }
          >
            {(step) => (
              <div class="ura-sa-pop-step">
                <div class="ura-sa-pop-head">
                  <span class="ura-sa-pop-title">{step().label}</span>
                  <span class="ura-sa-pop-meta font-code">
                    {`${step().index}/${totalSteps()} · ${stepStatusText(step().status)}`}
                  </span>
                </div>
                <Show when={step().summary?.trim()}>
                  {(summary) => <p class="ura-sa-pop-summary">{summary()}</p>}
                </Show>
                <Show
                  when={
                    step().status === 'running' && props.run.activeToolActivity?.trim()
                      ? props.run.activeToolActivity.trim()
                      : undefined
                  }
                >
                  {(activity) => <div class="ura-sa-pop-code font-code">{activity()}</div>}
                </Show>
              </div>
            )}
          </Show>
        </div>
      </GlassPopover>
    </article>
  );
}
