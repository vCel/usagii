import type { JSX } from '@solidjs/web';
import type { SubagentRunState, SubagentStepStatus } from '@usagii/shared';
import { createMemo, For, Show } from 'solid-js';
import { Badge } from '../../../components/primitives';
import { usePrimitiveTranslate } from '../../../components/primitives/shared';
import { Bot, Check, Clock, Cpu, X } from '../../../primitives/icon';
import { CollapsibleCard } from '../../../primitives/inline-block/CollapsibleCard';
import type {
  InlineBlockComponentProps,
  InlineBlockRegistry,
} from '../../../registries/inlineBlockRegistry';

export interface SubagentCardPayload {
  readonly run: SubagentRunState;
  readonly defaultOpen?: boolean;
}

/**
 * Formats the collapsed `"Now + Next"` summary pill for a subagent run, e.g.:
 * `2/5 · Updating protocol.ts (Editing protocol.ts…) → Next: Write migration`
 */
export function formatSubagentNowNextPill(run: SubagentRunState): string {
  const total = Math.max(1, run.totalSteps || run.steps.length);
  const clampedStep = Math.max(1, Math.min(total, run.currentStep));
  const activeStep =
    run.steps.find((step) => step.index === clampedStep) ??
    run.steps[clampedStep - 1] ??
    run.steps[0];
  const currentLabel = activeStep?.label ?? run.profileName ?? run.profileId;
  const activity = run.activeToolActivity?.trim();
  const nextLabel =
    run.nextStepLabel ??
    (run.status === 'running' || run.status === 'pending'
      ? run.steps.find((step) => step.index === clampedStep + 1)?.label
      : undefined);

  const nowSegment = activity ? `${currentLabel} (${activity})` : currentLabel;
  const nextSegment = nextLabel ? ` → Next: ${nextLabel}` : '';
  return `${clampedStep}/${total} · ${nowSegment}${nextSegment}`;
}

function statusBadgeTone(
  status: SubagentRunState['status'],
): 'neutral' | 'info' | 'success' | 'warning' | 'error' {
  switch (status) {
    case 'running':
      return 'info';
    case 'completed':
      return 'success';
    case 'failed':
      return 'error';
    case 'cancelled':
      return 'warning';
    default:
      return 'neutral';
  }
}

function stepDotClass(status: SubagentStepStatus): string {
  switch (status) {
    case 'completed':
      return 'ura-subagent-step-dot ura-subagent-step-dot-completed';
    case 'running':
      return 'ura-subagent-step-dot ura-subagent-step-dot-running';
    case 'failed':
      return 'ura-subagent-step-dot ura-subagent-step-dot-failed';
    case 'skipped':
      return 'ura-subagent-step-dot ura-subagent-step-dot-skipped';
    default:
      return 'ura-subagent-step-dot ura-subagent-step-dot-pending';
  }
}

/**
 * @primitive SubagentCard
 * @invariants
 * - Non-interactive, read-only inline stream block registered under `'subagent-card'` in `InlineBlockRegistry` and mounted inside `<InlineBlockHost />`.
 * - Composes strictly from `<CollapsibleCard />`, `<Badge />`, and `<Icon />` (`--ura-ease-expo-out` / shared `.ura-accordion`), displaying the collapsed `"Now + Next"` pill (`2/5 · Step (Activity…) → Next: Step`) and an expandable vertical roadmap drawer with `8px` step rows.
 * - Zero raw interactive tags, zero layout chrome, zero hardcoded hex/px literals, and zero direct `motion` / `@kobalte/core` imports.
 * @consumers `ChatInlineBlocks`, `<Timeline />`, `<InlineBlockHost />`, `InlineBlockRegistry`, `packages/ui/test/subagent-card.test.tsx`
 */
export function SubagentCard(props: InlineBlockComponentProps<SubagentCardPayload>): JSX.Element {
  const t = usePrimitiveTranslate();
  const run = () => props.payload.run;
  const pillSummary = createMemo(() => formatSubagentNowNextPill(run()));
  const roleLabel = createMemo(() => run().profileName ?? run().roleKind ?? run().profileId);
  const statusLabel = createMemo(() => {
    switch (run().status) {
      case 'running':
        return t('subagents.status.running');
      case 'completed':
        return t('subagents.status.completed');
      case 'failed':
        return t('subagents.status.failed');
      case 'cancelled':
        return t('subagents.status.cancelled');
      default:
        return t('subagents.status.pending');
    }
  });

  return (
    <CollapsibleCard
      id={`subagent-${run().runId}`}
      defaultOpen={props.payload.defaultOpen ?? false}
      icon={<Bot class="stroke-icon w-4 h-4 shrink-0 text-accent-fg" aria-hidden="true" />}
      title={
        <span
          class="ura-subagent-pill"
          data-subagent-pill="true"
          data-subagent-status={run().status}
        >
          <span class="ura-subagent-pill-text">{pillSummary()}</span>
        </span>
      }
      subtitle={
        <Show when={run().executionMode === 'in_process'}>
          <span class="ura-subagent-fast-tag">
            <Cpu class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
            <span>{t('subagents.mode.inProcess')}</span>
          </span>
        </Show>
      }
      statusBadge={
        <div class="flex items-center gap-2">
          <Badge tone="neutral">{roleLabel()}</Badge>
          <Badge tone={statusBadgeTone(run().status)}>{statusLabel()}</Badge>
        </div>
      }
    >
      <section
        class="ura-subagent-drawer"
        data-subagent-roadmap={run().runId}
        aria-label={t('subagents.card.roadmapAria', { name: roleLabel() })}
      >
        <ol class="ura-subagent-roadmap-list">
          <For each={run().steps}>
            {(step) => {
              const isCurrent = () =>
                step.index === run().currentStep &&
                (run().status === 'running' || run().status === 'pending');
              return (
                <li
                  class="ura-subagent-step-row"
                  data-step-index={String(step.index)}
                  data-step-status={step.status}
                  aria-current={isCurrent() ? 'step' : undefined}
                >
                  <span class={stepDotClass(step.status)} aria-hidden="true">
                    <Show when={step.status === 'completed'}>
                      <Check class="stroke-icon w-3 h-3" />
                    </Show>
                    <Show when={step.status === 'failed'}>
                      <X class="stroke-icon w-3 h-3" />
                    </Show>
                    <Show when={step.status === 'pending' || step.status === 'skipped'}>
                      <Clock class="stroke-icon w-3 h-3" />
                    </Show>
                  </span>
                  <div class="ura-subagent-step-body">
                    <div class="ura-subagent-step-head">
                      <span class="ura-subagent-step-counter">
                        {step.index}/{run().totalSteps}
                      </span>
                      <span class="ura-subagent-step-label">{step.label}</span>
                    </div>
                    <Show when={isCurrent() && run().activeToolActivity}>
                      {(activity) => (
                        <div class="ura-subagent-step-meta" data-subagent-activity="true">
                          {activity()}
                        </div>
                      )}
                    </Show>
                    <Show when={step.summary}>
                      {(summary) => <div class="ura-subagent-step-summary">{summary()}</div>}
                    </Show>
                  </div>
                </li>
              );
            }}
          </For>
        </ol>

        <Show when={run().returnEnvelope}>
          {(envelope) => (
            <div class="ura-subagent-envelope" data-subagent-envelope="true">
              <div class="ura-subagent-envelope-heading">{t('subagents.card.returnSummary')}</div>
              <p class="ura-subagent-envelope-body">{envelope()}</p>
            </div>
          )}
        </Show>
      </section>
    </CollapsibleCard>
  );
}

/** Registers `<SubagentCard />` under `'subagent-card'` on an `InlineBlockRegistry`. */
export function registerSubagentInlineBlock(registry: InlineBlockRegistry): () => void {
  return registry.register<SubagentCardPayload>({
    kind: 'subagent-card',
    label: 'Subagent Progress',
    component: SubagentCard,
  });
}

/** Ensures `'subagent-card'` is registered without overwriting custom/plugin registrations. */
export function ensureSubagentInlineBlock(registry: InlineBlockRegistry): void {
  if (!registry.has('subagent-card')) {
    registerSubagentInlineBlock(registry);
  }
}
