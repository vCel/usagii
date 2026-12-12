import type { JSX } from '@solidjs/web';
import type { PendingApprovalItem, ToolOutputRef } from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  Match,
  Show,
  Switch,
} from 'solid-js';
import type { HydratedActivity, HydratedPlanEntry } from '../../../lib/chat-session';
import {
  BrainIcon,
  Check,
  ChevronRight,
  File,
  FileTypeIcon,
  Globe,
  Pencil,
  ShieldAlert,
  Terminal,
  Wrench,
} from '../../../primitives/icon';
import {
  Collapse,
  OrbitalIconSpinner,
  StreamingText,
} from '../../../primitives/motion';
import { Button } from '../../primitives';
import { usePrimitiveTranslate } from '../../primitives/shared';
import {
  groupThoughtChapters,
  mapThinkingSteps,
  type ThinkingChapter,
  type ThinkingStep,
  visibleThinkingChips,
} from './thinking-steps';

export type ThinkingApprovalDecision = 'allow_once' | 'allow_tool_in_thread' | 'reject_once';

interface ThinkingBlockProps {
  readonly live: boolean;
  readonly activity: readonly HydratedActivity[];
  readonly plan: readonly HydratedPlanEntry[];
  readonly thoughtText: string;
  readonly startedAt?: number;
  readonly duration?: number;
  readonly pendingApprovals?: readonly PendingApprovalItem[];
  readonly onRespondApproval?: (requestId: string, decision: ThinkingApprovalDecision) => void;
  readonly onOpenParallel?: () => void;
  readonly onOpenFile?: (path: string) => void;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}

function formatStepDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function ThinkingBlock(props: ThinkingBlockProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const id = createUniqueId();
  const toolsId = createUniqueId();
  const [override, setOverride] = createSignal<boolean>();
  const [toolsOverride, setToolsOverride] = createSignal<boolean>();
  const [showFullTrail, setShowFullTrail] = createSignal(false);
  const [now, setNow] = createSignal(Date.now());
  const [frozenElapsed, setFrozenElapsed] = createSignal<number>();

  const effectiveActivity = createMemo((): readonly HydratedActivity[] => {
    const liveThought = props.thoughtText;
    if (props.activity.length === 0) {
      return liveThought.trim()
        ? ([{ kind: 'thought', id: 'thought-fallback', text: liveThought }] as const)
        : props.activity;
    }
    if (!liveThought) return props.activity;
    let hydratedThought = '';
    for (const item of props.activity) {
      if (item.kind === 'thought') hydratedThought += item.text;
    }
    if (hydratedThought.length === 0) {
      return liveThought.trim()
        ? [...props.activity, { kind: 'thought', id: 'thought-live', text: liveThought } as const]
        : props.activity;
    }
    if (liveThought.length <= hydratedThought.length || !liveThought.startsWith(hydratedThought)) {
      return props.activity;
    }
    const trailing = liveThought.slice(hydratedThought.length);
    if (!trailing.trim()) return props.activity;
    return [...props.activity, { kind: 'thought', id: 'thought-live', text: trailing } as const];
  });

  const steps = createMemo(() => mapThinkingSteps(effectiveActivity(), props.plan, props.live));
  const thoughtSteps = createMemo(() =>
    steps().filter((step) => step.kind === 'thought' || step.kind === 'plan'),
  );
  const thoughtChapters = createMemo(() => groupThoughtChapters(thoughtSteps()));
  const allToolSteps = createMemo(() =>
    steps().filter((step) => step.kind !== 'thought' && step.kind !== 'plan'),
  );
  const hasThought = createMemo(() => thoughtSteps().length > 0);
  const pendingApprovals = () => props.pendingApprovals ?? [];
  const hasTools = createMemo(() => allToolSteps().length > 0 || pendingApprovals().length > 0);
  const toolsById = createMemo(() => new Map(allToolSteps().map((step) => [step.id, step])));
  const toolStepIds = createMemo(() => [...toolsById().keys()]);

  const toolCallCount = createMemo(() =>
    allToolSteps().reduce((count, step) => count + (step.toolCallCount ?? 0), 0),
  );
  const allDistinctKinds = createMemo(() => {
    const seen: ThinkingStep['kind'][] = [];
    for (const step of allToolSteps()) {
      if (!seen.includes(step.kind)) seen.push(step.kind);
    }
    return seen;
  });
  const visibleToolKinds = createMemo(() => allDistinctKinds().slice(0, 3));
  const overflowToolKinds = createMemo(() => Math.max(0, allDistinctKinds().length - 3));

  const anyToolActive = createMemo(
    () =>
      pendingApprovals().length > 0 ||
      (props.live && allToolSteps().some((step) => step.state === 'current')),
  );
  const thoughtActive = createMemo(
    () =>
      props.live &&
      !anyToolActive() &&
      (thoughtSteps().some((step) => step.state === 'current') || (!hasTools() && !hasThought())),
  );
  const canCapTrail = createMemo(() => !thoughtActive() && thoughtSteps().length > 4);
  const expanded = () => override() ?? thoughtActive();
  const toolsExpanded = () => toolsOverride() ?? anyToolActive();

  // A brand-new pending approval must reveal the approval controls even when the
  // user had manually collapsed the tool card. Remember which approvals we have
  // already surfaced so re-renders with the same IDs never re-expand the card
  // against the user's choice, and prune IDs for approvals that have resolved so
  // future approvals (including a reused ID) behave cleanly.
  const seenApprovalIds = new Set<string>();
  createEffect(
    () => pendingApprovals().map((item) => item.requestId),
    (requestIds) => {
      const currentIds = new Set(requestIds);
      for (const id of seenApprovalIds) {
        if (!currentIds.has(id)) seenApprovalIds.delete(id);
      }
      let hasNewApproval = false;
      for (const id of currentIds) {
        if (!seenApprovalIds.has(id)) {
          seenApprovalIds.add(id);
          hasNewApproval = true;
        }
      }
      if (hasNewApproval) setToolsOverride(undefined);
    },
  );

  const start = () =>
    props.startedAt ?? effectiveActivity().find((item) => item.createdAt !== undefined)?.createdAt;
  createEffect(
    () => (props.live ? start() : undefined),
    (started) => {
      if (started === undefined) return undefined;
      const sample = () => {
        const current = Date.now();
        setNow(current);
        setFrozenElapsed(Math.max(0, current - started));
      };
      sample();
      const timer = setInterval(sample, 1000);
      return () => clearInterval(timer);
    },
  );

  const elapsed = createMemo(() => {
    const started = start();
    if (props.live) return started === undefined ? undefined : Math.max(0, now() - started);
    if (props.duration !== undefined) return props.duration;
    let first: number | undefined;
    let last: number | undefined;
    for (const item of effectiveActivity()) {
      const time = item.kind === 'tool' ? (item.updatedAt ?? item.createdAt) : item.createdAt;
      if (item.createdAt !== undefined) first = Math.min(first ?? item.createdAt, item.createdAt);
      if (time !== undefined) last = Math.max(last ?? time, time);
    }
    if (first !== undefined && last !== undefined && last > first) return last - first;
    return frozenElapsed();
  });

  const seconds = () => {
    const ms = elapsed();
    if (ms === undefined) return undefined;
    return props.live ? Math.floor(ms / 1000) : Math.max(1, Math.round(ms / 1000));
  };

  const firstThoughtPreview = createMemo(() => {
    const first = thoughtSteps().find((s) => s.kind === 'thought');
    const raw = first?.detail ?? first?.text ?? '';
    return raw.replace(/\s+/g, ' ').trim();
  });

  const labelText = () => t(thoughtActive() ? 'chat.thinking.live' : 'chat.thinking.done');
  const toolsSummaryLabel = () => {
    if (pendingApprovals().length > 0) return t('chat.timeline.status.approval');
    const count = toolCallCount();
    if (anyToolActive()) {
      return count === 1
        ? t('chat.thinking.usingOneTool')
        : t('chat.thinking.usingTools', { count });
    }
    return count === 1 ? t('chat.thinking.usedOneTool') : t('chat.thinking.usedTools', { count });
  };

  return (
    <div
      class="ura-thinking-stack"
      data-live={props.live}
      aria-busy={props.live ? 'true' : undefined}
    >
      {/* 1. Expressive Full-Width Thinking Disclosure */}
      <Show when={hasThought() || !hasTools()}>
        <div
          class="ura-thinking"
          data-live={thoughtActive() ? 'true' : 'false'}
          data-expanded={expanded() ? 'true' : 'false'}
        >
          <button
            type="button"
            class="ura-thinking-header"
            aria-expanded={expanded() ? 'true' : 'false'}
            aria-controls={id}
            onClick={() => setOverride(!expanded())}
          >
            <OrbitalIconSpinner active={thoughtActive()}>
              <BrainIcon class="ura-thinking-icon stroke-icon size-3.5 shrink-0" aria-hidden="true" />
            </OrbitalIconSpinner>
            <span class="ura-thinking-label" data-text={labelText()}>
              {labelText()}
            </span>
            <Show when={seconds() !== undefined}>
              <span class="ura-thinking-time">
                {t('chat.thinking.seconds', { seconds: seconds() ?? 0 })}
              </span>
            </Show>
            <Show when={!expanded() && firstThoughtPreview()}>
              {(preview) => <span class="ura-thinking-preview">{preview()}</span>}
            </Show>
            <ChevronRight class="ura-thinking-chevron size-4 shrink-0" aria-hidden="true" />
          </button>
          <Collapse id={id} open={expanded()}>
            <Show when={thoughtSteps().length > 0}>
              <div class="flow-root">
                <div
                  class="ura-thinking-trail-wrap smart-scroll"
                  data-capped={canCapTrail() && !showFullTrail() ? 'true' : 'false'}
                >
                  <ol class="ura-thinking-steps">
                    <For each={thoughtChapters()}>
                      {(chapter) => <ThinkingChapterRow chapter={chapter} live={thoughtActive()} />}
                    </For>
                  </ol>
                </div>
                <Show when={canCapTrail()}>
                  <button
                    type="button"
                    class="ura-thinking-quiet ura-thinking-trail-toggle"
                    aria-expanded={showFullTrail() ? 'true' : 'false'}
                    onClick={() => setShowFullTrail((prev) => !prev)}
                  >
                    {t(showFullTrail() ? 'chat.thinking.hideRaw' : 'chat.thinking.showRaw')}
                  </button>
                </Show>
              </div>
            </Show>
          </Collapse>
        </div>
      </Show>

      {/* 2. Harmonized Separate Tool Calls Card */}
      <Show when={hasTools()}>
        <div
          class="ura-tools-card"
          data-expanded={toolsExpanded() ? 'true' : 'false'}
          data-live={anyToolActive() ? 'true' : 'false'}
        >
          <button
            type="button"
            class="ura-tools-hdr"
            aria-expanded={toolsExpanded() ? 'true' : 'false'}
            aria-controls={toolsId}
            onClick={() => setToolsOverride(!toolsExpanded())}
          >
            <span class="ura-tools-hdr-left">
              <span class="ura-tool-icon-stack" aria-hidden="true">
                <For each={visibleToolKinds()}>
                  {(kind) => (
                    <span class="ura-tool-icon-badge">
                      <ToolKindIcon kind={kind} class="size-3 shrink-0" />
                    </span>
                  )}
                </For>
                <Show when={overflowToolKinds() > 0}>
                  <span class="ura-tool-overflow-badge">+{overflowToolKinds()}</span>
                </Show>
              </span>
              <span class="ura-tool-group-label">{toolsSummaryLabel()}</span>
            </span>

            <span class="ura-tools-hdr-right">
              <Show when={seconds() !== undefined}>
                <span class="ura-thinking-time">
                  {t('chat.thinking.seconds', { seconds: seconds() ?? 0 })}
                </span>
              </Show>
              <Show
                when={anyToolActive()}
                fallback={
                  <Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />
                }
              >
                <span class="ura-tool-spinner" aria-hidden="true" />
              </Show>
              <ChevronRight class="ura-thinking-chevron size-4 shrink-0" aria-hidden="true" />
            </span>
          </button>

          <Collapse id={toolsId} open={toolsExpanded()}>
            <div class="ura-tools-body">
              <Show when={toolStepIds().length > 0}>
                <ol class="ura-tool-group-list">
                  <For each={toolStepIds()}>
                    {(key) => (
                      <Show when={toolsById().get(key)}>
                        {(step) => (
                          <BorderlessToolRow
                            step={step()}
                            live={props.live}
                            onOpenParallel={props.onOpenParallel}
                            onOpenFile={props.onOpenFile}
                            onFetchToolOutput={props.onFetchToolOutput}
                          />
                        )}
                      </Show>
                    )}
                  </For>
                </ol>
              </Show>

              <Show when={pendingApprovals().length > 0}>
                <section class="ura-tool-approvals" aria-label={t('chat.timeline.approvalHeading')}>
                  <For each={pendingApprovals()}>
                    {(item) => (
                      <div data-pending-approval={item.requestId} class="ura-tool-approval-row">
                        <div class="ura-tool-approval-info">
                          <ShieldAlert
                            class="size-4 shrink-0 text-safety-warning-fg"
                            aria-hidden="true"
                          />
                          <div class="min-w-0 flex flex-col gap-1">
                            <span class="text-caption font-label text-fg-primary truncate">
                              {item.title}
                            </span>
                            <Show when={item.toolKey}>
                              <span class="text-caption font-code text-fg-muted truncate">
                                {item.toolKey}
                              </span>
                            </Show>
                          </div>
                        </div>
                        <div class="ura-tool-approval-actions">
                          <Button
                            variant="destructive"
                            size="xs"
                            onClick={() => props.onRespondApproval?.(item.requestId, 'reject_once')}
                          >
                            {t('chat.timeline.approvalReject')}
                          </Button>
                          <Button
                            variant="secondary"
                            size="xs"
                            onClick={() =>
                              props.onRespondApproval?.(item.requestId, 'allow_tool_in_thread')
                            }
                          >
                            {t('chat.timeline.approvalAllowThread')}
                          </Button>
                          <Button
                            variant="primary"
                            size="xs"
                            onClick={() => props.onRespondApproval?.(item.requestId, 'allow_once')}
                          >
                            {t('chat.timeline.approvalAllowOnce')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </For>
                </section>
              </Show>
            </div>
          </Collapse>
        </div>
      </Show>
    </div>
  );
}

function ToolKindIcon(props: { kind: ThinkingStep['kind']; class?: string }): JSX.Element {
  const cls = () => props.class ?? 'size-3 shrink-0';
  return (
    <Switch fallback={<Wrench class={cls()} aria-hidden="true" />}>
      <Match when={props.kind === 'search'}>
        <Globe class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'read'}>
        <File class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'edit'}>
        <Pencil class={cls()} aria-hidden="true" />
      </Match>
      <Match when={props.kind === 'execute'}>
        <Terminal class={cls()} aria-hidden="true" />
      </Match>
    </Switch>
  );
}

function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const trimDecimal = (value: number): string => String(Number.parseFloat(value.toFixed(1)));
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${trimDecimal(bytes / 1024)} KB`;
  return `${trimDecimal(bytes / (1024 * 1024))} MB`;
}

function utf8ByteLength(text: string): number {
  try {
    return new TextEncoder().encode(text).length;
  } catch {
    return text.length;
  }
}

interface RefFullOutputState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly fetched?: string;
  readonly failed: boolean;
  readonly errorMessage?: string;
}

const DEFAULT_REF_STATE: RefFullOutputState = { open: false, loading: false, failed: false };

/**
 * Quiet ghost toggles under a tool row's summary `<pre>` that lazily reveal
 * full outputs in second `<pre>`s (variant A). An inline `fullOutput` that
 * differs from `summary` renders immediately; each entry of `outputRefs`
 * (falling back to the singular `outputRef`) gets its own toggle, fetched via
 * `onFetchToolOutput` only on click, cached per digest, and toggled
 * independently. Blocks stack in ref order after the summary `<pre>`.
 */
function FullOutputBlock(props: {
  readonly step: ThinkingStep;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const preId = createUniqueId();
  const [inlineOpen, setInlineOpen] = createSignal(false);
  const [refStates, setRefStates] = createSignal<Readonly<Record<string, RefFullOutputState>>>({});

  const refs = (): readonly ToolOutputRef[] => {
    const step = props.step;
    const list = step.outputRefs?.length ? step.outputRefs : step.outputRef ? [step.outputRef] : [];
    const seen = new Set<string>();
    const deduped: ToolOutputRef[] = [];
    for (const ref of list) {
      if (seen.has(ref.digest)) continue;
      seen.add(ref.digest);
      deduped.push(ref);
    }
    return deduped;
  };

  const hasInlineFullOutput = (): boolean => {
    const step = props.step;
    return Boolean(step.fullOutput) && step.fullOutput !== step.summary;
  };
  const hasFullOutput = (): boolean => hasInlineFullOutput() || refs().length > 0;

  // Reset the revealed/cache state whenever the step identity or blob refs
  // change (a new inline output supersedes the previous refs and vice versa).
  let lastResetKey: string | undefined;
  createEffect(
    () => JSON.stringify([props.step.id, refs().map((ref) => ref.digest)]),
    (key) => {
      if (lastResetKey === key) return;
      lastResetKey = key;
      setInlineOpen(false);
      setRefStates({});
    },
  );

  const refState = (ref: ToolOutputRef): RefFullOutputState =>
    refStates()[ref.digest] ?? DEFAULT_REF_STATE;
  const patchRefState = (digest: string, patch: Partial<RefFullOutputState>): void => {
    setRefStates((prev) => ({
      ...prev,
      [digest]: { ...(prev[digest] ?? DEFAULT_REF_STATE), ...patch },
    }));
  };
  const isCurrentRef = (stepId: string, digest: string): boolean =>
    props.step.id === stepId && refs().some((ref) => ref.digest === digest);

  const handleRefToggle = async (ref: ToolOutputRef): Promise<void> => {
    const state = refState(ref);
    if (state.loading) return;
    if (state.open) {
      patchRefState(ref.digest, { open: false });
      return;
    }
    if (state.fetched !== undefined) {
      patchRefState(ref.digest, { open: true });
      return;
    }
    const stepId = props.step.id;
    const digest = ref.digest;
    // A retry click clears the previous failure before fetching again.
    patchRefState(digest, { failed: false, errorMessage: undefined });
    const fetcher = props.onFetchToolOutput;
    if (!fetcher) {
      console.error(`Failed to load full tool output for digest ${digest}: no fetcher available`);
      if (isCurrentRef(stepId, digest)) patchRefState(digest, { failed: true });
      return;
    }
    patchRefState(digest, { loading: true });
    try {
      const text = await fetcher(ref);
      // The ref changed (or row was reset) while fetching: drop the stale result.
      if (!isCurrentRef(stepId, digest)) return;
      if (text === undefined) {
        console.error(`Failed to load full tool output for digest ${digest}`);
        patchRefState(digest, { failed: true, errorMessage: undefined });
        return;
      }
      patchRefState(digest, {
        fetched: text,
        open: true,
        failed: false,
        errorMessage: undefined,
      });
    } catch (error) {
      console.error('Failed to load full tool output', error);
      if (isCurrentRef(stepId, digest)) {
        patchRefState(digest, {
          failed: true,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    } finally {
      if (isCurrentRef(stepId, digest)) patchRefState(digest, { loading: false });
    }
  };

  const inlineLabel = (): string => {
    const base = t(inlineOpen() ? 'chat.thinking.hideFullOutput' : 'chat.thinking.showFullOutput');
    const size = props.step.fullOutput ? formatByteSize(utf8ByteLength(props.step.fullOutput)) : '';
    return size ? `${base} · ${size}` : base;
  };

  return (
    <Show when={hasFullOutput()}>
      <Show when={hasInlineFullOutput()}>
        <Button
          variant="ghost"
          size="xs"
          ariaExpanded={inlineOpen()}
          ariaControls={preId}
          onClick={() => {
            setInlineOpen((prev) => !prev);
          }}
        >
          <span>{inlineLabel()}</span>
        </Button>
        <Show when={inlineOpen() && props.step.fullOutput !== undefined}>
          <pre
            id={preId}
            class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary"
          >
            {props.step.fullOutput}
          </pre>
        </Show>
      </Show>
      <For each={refs()}>
        {(ref) => {
          const state = () => refState(ref);
          const refPreId = `${preId}-${ref.digest.replace(/[^A-Za-z0-9_-]/g, '-')}`;
          const label = (): string => {
            const current = state();
            if (current.loading) return t('chat.thinking.loadingFullOutput');
            if (current.failed) return t('chat.thinking.fullOutputFailed');
            const base = t(
              current.open ? 'chat.thinking.hideFullOutput' : 'chat.thinking.showFullOutput',
            );
            const size = formatByteSize(ref.byteLength);
            return size ? `${base} · ${size}` : base;
          };
          return (
            <>
              <Button
                variant="ghost"
                size="xs"
                ariaExpanded={state().open}
                ariaControls={refPreId}
                disabled={state().loading}
                title={state().failed && state().errorMessage ? state().errorMessage : undefined}
                onClick={() => {
                  void handleRefToggle(ref);
                }}
              >
                <span>{label()}</span>
              </Button>
              <Show when={state().open && state().fetched !== undefined}>
                <pre
                  id={refPreId}
                  class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary"
                >
                  {state().fetched}
                </pre>
              </Show>
            </>
          );
        }}
      </For>
    </Show>
  );
}

function BorderlessToolRow(props: {
  readonly step: ThinkingStep;
  readonly live: boolean;
  readonly onOpenParallel?: () => void;
  readonly onOpenFile?: (path: string) => void;
  readonly onFetchToolOutput?: (ref: ToolOutputRef) => Promise<string | undefined>;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [allChips, setAllChips] = createSignal(false);
  const chips = createMemo(() => visibleThinkingChips(props.step.chips, allChips()));
  const isSingleFileRead = () =>
    props.step.kind === 'read' &&
    props.step.count === 1 &&
    Boolean(props.step.chips[0]?.label);
  const showChips = () => chips().chips.length > 0 && !isSingleFileRead();

  const titleParts = createMemo((): {
    verb: string;
    target?: string;
    filePath?: string;
  } => {
    const item = props.step;
    const active = item.state === 'current';
    if (item.kind === 'read') {
      if (item.count === 1 && item.chips[0]?.label) {
        return {
          verb: active ? 'Reading' : 'Read',
          target: item.chips[0].label,
          filePath: item.filePath ?? item.chips[0].detail,
        };
      }
      if (item.count !== undefined) {
        return {
          verb: active ? 'Reading' : 'Read',
          target: `${item.count} files`,
        };
      }
      return { verb: active ? 'Reading' : 'Read', target: item.text };
    }
    if (item.kind === 'edit') {
      return {
        verb: active ? 'Editing' : 'Edited',
        target: item.value ?? item.text,
        filePath: item.filePath,
      };
    }
    if (item.kind === 'search') {
      return {
        verb: active ? 'Searching' : 'Searched',
        target: item.value ?? item.text,
      };
    }
    if (item.kind === 'execute') {
      const raw = item.description || item.value || item.text || '';
      const cleaned = raw.replace(/^Run\s+/i, '');
      return {
        verb: active ? 'Running' : 'Ran',
        target: cleaned || undefined,
      };
    }
    return { verb: item.text ?? item.kind };
  });

  const heading = () => {
    const p = titleParts();
    return p.target ? `${p.verb} ${p.target}` : p.verb;
  };
  const showInlineCommand = () =>
    props.step.kind === 'execute' &&
    Boolean(props.step.description) &&
    Boolean(props.step.value) &&
    !props.step.description?.includes(props.step.value ?? '');
  const hasDetail = () =>
    Boolean(props.step.detail) ||
    Boolean(props.step.summary) ||
    Boolean(props.step.fullOutput) ||
    Boolean(props.step.outputRef) ||
    Boolean(props.step.outputRefs?.length) ||
    (props.step.kind === 'execute' &&
      (Boolean(props.step.value) ||
        Boolean(props.step.description) ||
        props.step.exitCode !== undefined)) ||
    showChips() ||
    (props.step.kind === 'search' &&
      props.step.text !== heading() &&
      Boolean(props.step.text));

  const openFileTarget = (path: string, event: MouseEvent | KeyboardEvent) => {
    event.stopPropagation();
    props.onOpenFile?.(path);
  };

  return (
    <li class="ura-tool-row" data-state={props.step.state}>
      <button
        type="button"
        class="ura-tool-row-btn"
        data-expandable={hasDetail() ? 'true' : 'false'}
        aria-expanded={hasDetail() ? (open() ? 'true' : 'false') : undefined}
        onClick={() => {
          if (hasDetail()) setOpen((prev) => !prev);
        }}
      >
        <span class="ura-tool-row-left">
          <ToolKindIcon kind={props.step.kind} class="size-4 shrink-0 text-fg-muted" />
          <Show
            when={showInlineCommand()}
            fallback={
              <span class="ura-tool-row-title" title={heading()}>
                <span class="ura-tool-row-verb">{titleParts().verb}</span>
                <Show when={titleParts().target}>
                  {(target) => (
                    <Show
                      when={props.step.kind === 'execute'}
                      fallback={
                        <Show
                          when={titleParts().filePath && props.onOpenFile}
                          fallback={
                            <span class="ura-tool-row-target">
                              <Show when={titleParts().filePath}>
                                {(fp) => <FileTypeIcon path={fp()} />}
                              </Show>
                              <span>{target()}</span>
                            </span>
                          }
                        >
                          <span
                            role="link"
                            tabindex={0}
                            class="ura-tool-row-file-link"
                            title={titleParts().filePath}
                            onClick={(e) => {
                              const p = titleParts().filePath;
                              if (p) openFileTarget(p, e);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                const p = titleParts().filePath;
                                if (p) openFileTarget(p, e);
                              }
                            }}
                          >
                            <Show when={titleParts().filePath}>
                              {(fp) => <FileTypeIcon path={fp()} />}
                            </Show>
                            <span>{target()}</span>
                          </span>
                        </Show>
                      }
                    >
                      <code class="ura-tool-cmd-pill">
                        <span class="ura-tool-cmd-prompt" aria-hidden="true">
                          $
                        </span>
                        <span class="truncate">{target()}</span>
                      </code>
                    </Show>
                  )}
                </Show>
              </span>
            }
          >
            <span
              class="ura-tool-row-title-group"
              title={`${props.step.description} — ${props.step.value}`}
            >
              <span class="ura-tool-row-desc">{props.step.description}</span>
              <code class="ura-tool-row-cmd-inline font-code">{props.step.value}</code>
            </span>
          </Show>
        </span>
        <span class="ura-tool-row-right">
          <Show when={props.step.exitCode !== undefined && props.step.exitCode !== 0}>
            <span class="ura-tool-exit-chip font-code" data-ok="false">
              {t('chat.thinking.exitChip', { code: props.step.exitCode ?? 0 })}
            </span>
          </Show>
          <Show when={props.step.durationMs !== undefined}>
            <span class="ura-tool-dur-label font-code">
              {formatStepDuration(props.step.durationMs ?? 0)}
            </span>
          </Show>
          <Show
            when={props.live && props.step.state === 'current'}
            fallback={
              <Show
                when={props.step.failed}
                fallback={
                  <>
                    <Check class="size-3 text-status-success-fg shrink-0" aria-hidden="true" />
                    <span class="sr-only">{t('chat.thinking.planCompleted')}</span>
                  </>
                }
              >
                <Show when={props.step.exitCode === undefined || props.step.exitCode === 0}>
                  <ShieldAlert class="size-3 text-safety-warning-fg shrink-0" aria-hidden="true" />
                </Show>
                <span class="sr-only">{t('chat.thinking.failed')}</span>
              </Show>
            }
          >
            <span class="ura-tool-spinner" aria-hidden="true" />
          </Show>
          <Show when={hasDetail()}>
            <ChevronRight
              class="ura-tool-row-chevron size-3 shrink-0 text-fg-muted"
              aria-hidden="true"
            />
          </Show>
        </span>
      </button>
      <Show when={props.step.kind === 'edit' && props.onOpenParallel}>
        {(onOpenParallel) => (
          <div class="ura-tool-row-action">
            <Button variant="ghost" size="xs" onClick={() => onOpenParallel()()}>
              {t('chat.timeline.walkthroughAction')}
            </Button>
          </div>
        )}
      </Show>
      <Show when={hasDetail()}>
        <Collapse open={open()} spring="expand">
          <div class="ura-tool-row-detail">
            <Show when={props.step.kind === 'execute'}>
              <div class="ura-tool-cmd-detail">
                <Show when={props.step.value}>
                  {(command) => (
                    <div class="ura-tool-cmd-box">
                      <code class="ura-tool-cmd-code font-code">{`$ ${command()}`}</code>
                    </div>
                  )}
                </Show>
                <Show when={props.step.summary}>
                  {(summary) => (
                    <pre class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary">
                      {summary()}
                    </pre>
                  )}
                </Show>
                <FullOutputBlock step={props.step} onFetchToolOutput={props.onFetchToolOutput} />
                <Show when={props.step.exitCode !== undefined}>
                  <span
                    class="ura-tool-exit-detail font-code"
                    data-ok={props.step.exitCode === 0 ? 'true' : 'false'}
                  >
                    {t('chat.thinking.exitCode', { code: props.step.exitCode ?? 0 })}
                  </span>
                </Show>
              </div>
            </Show>
            <Show when={props.step.kind !== 'execute' && props.step.summary}>
              {(summary) => (
                <pre class="ura-tool-output-pre m-0 max-w-full whitespace-pre-wrap break-words font-code text-caption text-fg-secondary">
                  {summary()}
                </pre>
              )}
            </Show>
            <Show when={props.step.kind !== 'execute'}>
              <FullOutputBlock step={props.step} onFetchToolOutput={props.onFetchToolOutput} />
            </Show>
            <Show when={props.step.detail}>
              {(detail) => <div class="ura-thinking-detail">{detail()}</div>}
            </Show>
            <Show
              when={
                (props.step.kind === 'search' || props.step.kind === 'read') &&
                props.step.text !== heading() &&
                props.step.text
              }
            >
              {(text) => <div class="ura-thinking-detail">{text()}</div>}
            </Show>
            <Show when={showChips()}>
              <div class="ura-thinking-chips">
                <For each={chips().chips}>
                  {(chip) => (
                    <span
                      class={
                        props.step.kind !== 'search' && props.onOpenFile
                          ? 'ura-thinking-chip ura-tool-row-file-link'
                          : 'ura-thinking-chip'
                      }
                      role={props.step.kind !== 'search' && props.onOpenFile ? 'link' : undefined}
                      tabindex={props.step.kind !== 'search' && props.onOpenFile ? 0 : undefined}
                      title={chip.detail}
                      onClick={(e) => {
                        if (props.step.kind !== 'search' && props.onOpenFile && chip.detail) {
                          openFileTarget(chip.detail, e);
                        }
                      }}
                      onKeyDown={(e) => {
                        if (
                          props.step.kind !== 'search' &&
                          props.onOpenFile &&
                          chip.detail &&
                          (e.key === 'Enter' || e.key === ' ')
                        ) {
                          e.preventDefault();
                          openFileTarget(chip.detail, e);
                        }
                      }}
                    >
                      <Show
                        when={props.step.kind === 'search'}
                        fallback={<FileTypeIcon path={chip.detail || chip.label} />}
                      >
                        <Globe class="size-3 shrink-0" aria-hidden="true" />
                      </Show>
                      <span class="truncate">{chip.label}</span>
                    </span>
                  )}
                </For>
                <Show when={allChips() || chips().more > 0}>
                  <button
                    type="button"
                    class="ura-thinking-quiet"
                    aria-expanded={allChips() ? 'true' : 'false'}
                    onClick={() => setAllChips(!allChips())}
                  >
                    {allChips()
                      ? t('chat.thinking.fewer')
                      : t('chat.thinking.more', { count: chips().more })}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </Collapse>
      </Show>
      <Show when={!open() && showChips()}>
        <div class="ura-tool-row-detail">
          <div class="ura-thinking-chips">
            <For each={chips().chips}>
              {(chip) => (
                <span
                  class={
                    props.step.kind !== 'search' && props.onOpenFile
                      ? 'ura-thinking-chip ura-tool-row-file-link'
                      : 'ura-thinking-chip'
                  }
                  role={props.step.kind !== 'search' && props.onOpenFile ? 'link' : undefined}
                  tabindex={props.step.kind !== 'search' && props.onOpenFile ? 0 : undefined}
                  title={chip.detail}
                  onClick={(e) => {
                    if (props.step.kind !== 'search' && props.onOpenFile && chip.detail) {
                      openFileTarget(chip.detail, e);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (
                      props.step.kind !== 'search' &&
                      props.onOpenFile &&
                      chip.detail &&
                      (e.key === 'Enter' || e.key === ' ')
                    ) {
                      e.preventDefault();
                      openFileTarget(chip.detail, e);
                    }
                  }}
                >
                  <Show
                    when={props.step.kind === 'search'}
                    fallback={<File class="size-3 shrink-0" aria-hidden="true" />}
                  >
                    <Globe class="size-3 shrink-0" aria-hidden="true" />
                  </Show>
                  <span class="truncate">{chip.label}</span>
                </span>
              )}
            </For>
            <Show when={allChips() || chips().more > 0}>
              <button
                type="button"
                class="ura-thinking-quiet"
                aria-expanded={allChips() ? 'true' : 'false'}
                onClick={() => setAllChips(!allChips())}
              >
                {allChips()
                  ? t('chat.thinking.fewer')
                  : t('chat.thinking.more', { count: chips().more })}
              </button>
            </Show>
          </div>
        </div>
      </Show>
    </li>
  );
}

function ThinkingChapterRow(props: {
  readonly chapter: ThinkingChapter;
  readonly live: boolean;
}): JSX.Element {
  const t = usePrimitiveTranslate();
  const planStatus = (step: ThinkingStep): string | undefined => {
    if (step.kind !== 'plan') return undefined;
    if (step.value === 'completed') return t('chat.thinking.planCompleted');
    if (step.value === 'in_progress') return t('chat.thinking.planInProgress');
    return t('chat.thinking.planPending');
  };

  return (
    <li
      class="ura-thinking-step"
      data-state={props.chapter.state}
      aria-current={props.chapter.state === 'current' ? 'step' : undefined}
    >
      <span class="ura-thinking-marker" aria-hidden="true">
        <span class="ura-thinking-dot" />
      </span>
      <div class="ura-thinking-step-content">
        <Show when={props.chapter.title}>
          {(title) => <span class="ura-thinking-step-title">{title()}</span>}
        </Show>
        <For each={props.chapter.steps}>
          {(step) => {
            const body = () => (step.kind === 'thought' && step.detail ? step.detail : step.text);
            const chips = () => visibleThinkingChips(step.chips, false);
            const status = () => planStatus(step);
            return (
              <div class="ura-thinking-chapter-item">
                <Show when={body()}>
                  {(text) => (
                    <div class="ura-thinking-thought-body">
                      <StreamingText text={text()} live={props.live && step.state === 'current'} />
                    </div>
                  )}
                </Show>
                <Show when={status()}>
                  {(label) => <span class="ura-thinking-detail">{label()}</span>}
                </Show>
                <Show when={chips().chips.length > 0}>
                  <div class="ura-thinking-chips">
                    <For each={chips().chips}>
                      {(chip) => (
                        <span class="ura-thinking-chip" title={chip.detail}>
                          <File class="size-3 shrink-0" aria-hidden="true" />
                          <span class="truncate">{chip.label}</span>
                        </span>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </li>
  );
}
