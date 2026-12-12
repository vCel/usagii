import type { ToolOutputRef } from '@usagii/shared';
import type { HydratedActivity, HydratedPlanEntry } from '../../../lib/chat-session';

export interface ThinkingChip {
  readonly label: string;
  readonly detail: string;
}

type StepKind = 'search' | 'read' | 'execute' | 'edit' | 'thought' | 'other' | 'plan';

export interface ThinkingStep {
  readonly id: string;
  readonly kind: StepKind;
  readonly state: 'past' | 'current' | 'failed';
  readonly failed: boolean;
  readonly text?: string;
  readonly detail?: string;
  readonly value?: string;
  /** Full workspace-relative file path when the step targets a single file (read/edit). */
  readonly filePath?: string;
  readonly description?: string;
  readonly count?: number;
  readonly toolCallCount?: number;
  readonly durationMs?: number;
  readonly durationTier?: 1 | 2 | 3 | 4 | 5;
  readonly chips: readonly ThinkingChip[];
  readonly summary?: string;
  /** Full inline tool output, when persisted (display-only; rendering still uses `summary`). */
  readonly fullOutput?: string;
  /** Large-output blob reference for lazy fetch on expand; rendering still uses `summary`. */
  readonly outputRef?: ToolOutputRef;
  /**
   * Every grouped tool's large-output blob reference, deduped by digest in
   * encounter order. `outputRef` remains the first entry for backward compat.
   */
  readonly outputRefs?: readonly ToolOutputRef[];
  readonly exitCode?: number;
}

export interface ThinkingChapter {
  readonly id: string;
  readonly title?: string;
  readonly state: 'past' | 'current' | 'failed';
  readonly steps: readonly ThinkingStep[];
}

const CHIP_LIMIT = 4;
const UNHEADED_CHAPTER_CHUNK = 3;
const TERMINAL_PUNCTUATION_RE = /[.!?:;)\]"'。！？：；]$/;
const STRUCTURAL_BLOCK_START_RE = /^(?:\*\*|#{1,6}\s|[-*+]\s|\d+\.\s|```|>)/;
const LOWERCASE_CONTINUATION_RE = /^[a-z]/;
const TITLE_ONLY_RE = /^\*\*[^*\n]+\*\*(?:\s*\n[\s\S]+)?$/;

export function visibleThinkingChips(chips: readonly ThinkingChip[], expanded: boolean) {
  return expanded
    ? { chips, more: 0 }
    : { chips: chips.slice(0, CHIP_LIMIT), more: Math.max(0, chips.length - CHIP_LIMIT) };
}

const GENERIC_EXECUTE_TITLES = new Set([
  'shell',
  'bash',
  'sh',
  'cmd',
  'powershell',
  'pwsh',
  'terminal',
  'execute',
  'run',
]);

function isGenericExecuteTitle(title: string | undefined): boolean {
  if (!title) return true;
  return GENERIC_EXECUTE_TITLES.has(title.trim().toLowerCase());
}

const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function parseThoughtSegments(raw: string): Array<{ title?: string; body: string }> {
  const normalized = raw.replace(/\r\n/g, '\n');
  const rawBlocks = normalized
    .split(/\n\s*\n+/)
    .map((block) => block.trim())
    .filter(Boolean);

  // Heal broken mid-sentence wraps (e.g. "...conductor\n\ntrack state.") while keeping headings/lists intact.
  const blocks: string[] = [];
  for (const block of rawBlocks) {
    const prev = blocks.at(-1);
    if (
      prev !== undefined &&
      !TITLE_ONLY_RE.test(prev) &&
      !TERMINAL_PUNCTUATION_RE.test(prev) &&
      !STRUCTURAL_BLOCK_START_RE.test(block) &&
      LOWERCASE_CONTINUATION_RE.test(block)
    ) {
      blocks[blocks.length - 1] = `${prev} ${block}`;
    } else {
      blocks.push(block);
    }
  }

  return blocks.map((block) => {
    const headingBody = block.match(/^\*\*([^*\n]+)\*\*\s*\n([\s\S]+)$/);
    if (headingBody) {
      return {
        title: headingBody[1]?.trim() ?? '',
        body: headingBody[2]?.trim() ?? '',
      };
    }
    const standaloneHeading = block.match(/^\*\*([^*\n]+)\*\*$/);
    if (standaloneHeading) {
      return { body: standaloneHeading[1]?.trim() ?? '' };
    }
    return { body: block };
  });
}

function chapterState(steps: readonly ThinkingStep[]): 'past' | 'current' | 'failed' {
  if (steps.some((step) => step.state === 'failed')) return 'failed';
  if (steps.some((step) => step.state === 'current')) return 'current';
  return 'past';
}

/** Groups thought/plan steps into scannable semantic chapters (titled sections or <=3-step chunks). */
export function groupThoughtChapters(steps: readonly ThinkingStep[]): ThinkingChapter[] {
  const chapters: ThinkingChapter[] = [];
  let active: { id: string; title?: string; steps: ThinkingStep[] } | undefined;

  const flush = () => {
    if (!active || active.steps.length === 0) return;
    chapters.push({
      id: active.id,
      title: active.title,
      state: chapterState(active.steps),
      steps: active.steps,
    });
    active = undefined;
  };

  for (const step of steps) {
    const isTitledThought = step.kind === 'thought' && step.detail !== undefined;
    if (isTitledThought) {
      flush();
      active = { id: step.id, title: step.text, steps: [step] };
      continue;
    }
    if (!active) {
      active = { id: step.id, steps: [step] };
      continue;
    }
    if (!active.title && active.steps.length >= UNHEADED_CHAPTER_CHUNK) {
      flush();
      active = { id: step.id, steps: [step] };
      continue;
    }
    active.steps.push(step);
  }
  flush();
  return chapters;
}

function urlLabel(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `${url.host}${url.pathname === '/' ? '' : url.pathname}`;
    }
  } catch {
    // Not every harness emits an absolute URL.
  }
  return value;
}

type Tool = Extract<HydratedActivity, { kind: 'tool' }>;
const toolKind = (tool: Tool) =>
  tool.toolKind === 'fetch' || tool.toolKind === 'search'
    ? 'search'
    : tool.toolKind === 'read' || tool.toolKind === 'execute' || tool.toolKind === 'edit'
      ? tool.toolKind
      : 'other';

export function mapThinkingSteps(
  activity: readonly HydratedActivity[],
  plan: readonly HydratedPlanEntry[],
  live: boolean,
): ThinkingStep[] {
  const latestTool = activity.findLast(
    (item) => item.kind === 'tool' && item.status === 'in_progress',
  );
  const lastMeaningful = activity.findLast(
    (item) => item.kind === 'tool' || (item.kind === 'thought' && item.text.trim().length > 0),
  );
  const current = live
    ? (latestTool ?? (lastMeaningful?.kind === 'thought' ? lastMeaningful : undefined))
    : undefined;
  const steps: ThinkingStep[] = [];
  let tools: Tool[] = [];
  let thoughtBlock: { id: string; text: string; isCurrent: boolean } | undefined;

  function flushThoughts() {
    if (!thoughtBlock) return;
    const segments = parseThoughtSegments(thoughtBlock.text);
    for (const [index, segment] of segments.entries()) {
      steps.push({
        id: index === 0 ? thoughtBlock.id : `${thoughtBlock.id}:${index}`,
        kind: 'thought',
        state: thoughtBlock.isCurrent && index === segments.length - 1 ? 'current' : 'past',
        failed: false,
        text: segment.title ?? segment.body,
        detail: segment.title ? segment.body : undefined,
        chips: [],
      });
    }
    thoughtBlock = undefined;
  }

  function flushTools() {
    const first = tools[0];
    if (!first) return;
    const kind = toolKind(first);
    const outputs = tools.filter(
      (tool) =>
        !['search', 'fetch', 'read', 'think'].includes(tool.toolKind) &&
        (tool.summary || tool.fullOutput || tool.outputRef || tool.exitCode !== undefined),
    );
    const exitCode =
      outputs.find((tool) => tool.exitCode !== undefined)?.exitCode ??
      tools.find((tool) => tool.exitCode !== undefined)?.exitCode;
    const failed =
      tools.some((tool) => tool.status === 'failed') || (exitCode !== undefined && exitCode !== 0);
    const paths = [...new Set(tools.flatMap((tool) => tool.paths ?? []))];
    const sources = [
      ...new Set(
        tools.flatMap((tool) => [...(tool.query ? [tool.query] : []), ...(tool.urls ?? [])]),
      ),
    ];
    const chips =
      kind === 'search'
        ? sources.map((detail) => ({ label: urlLabel(detail), detail }))
        : kind === 'read'
          ? paths.map((detail) => ({ label: fileName(detail), detail }))
          : [];
    const value = kind === 'execute' ? first.command : kind === 'edit' ? paths[0] : undefined;
    const description =
      first.description?.trim() ||
      (kind === 'execute' && !isGenericExecuteTitle(first.title) && first.title.trim() !== value
        ? first.title.trim()
        : undefined);
    const summary = outputs
      .map((tool) => tool.summary)
      .filter(Boolean)
      .join('\n\n');
    const fullOutput = outputs
      .map((tool) => tool.fullOutput)
      .filter(Boolean)
      .join('\n\n');
    const outputRefs: ToolOutputRef[] = [];
    const seenDigests = new Set<string>();
    for (const tool of tools) {
      const ref = tool.outputRef;
      if (!ref || seenDigests.has(ref.digest)) continue;
      seenDigests.add(ref.digest);
      outputRefs.push(ref);
    }
    const outputRef = outputRefs[0];
    const fallbackTitles = [
      ...new Set(
        tools
          .filter((tool) => {
            if (kind === 'search') return !tool.query && !tool.urls?.length;
            if (kind === 'read') return !tool.paths?.length;
            return !value;
          })
          .map((tool) => tool.title),
      ),
    ];
    let firstTs: number | undefined;
    let lastTs: number | undefined;
    for (const tool of tools) {
      if (tool.createdAt !== undefined) {
        firstTs = firstTs === undefined ? tool.createdAt : Math.min(firstTs, tool.createdAt);
      }
      const endTs = tool.updatedAt ?? tool.createdAt;
      if (endTs !== undefined) {
        lastTs = lastTs === undefined ? endTs : Math.max(lastTs, endTs);
      }
    }
    const durationMs =
      firstTs !== undefined && lastTs !== undefined && lastTs > firstTs
        ? lastTs - firstTs
        : undefined;

    steps.push({
      id: first.id,
      kind,
      state: tools.some((tool) => tool === current) ? 'current' : failed ? 'failed' : 'past',
      failed,
      text: fallbackTitles.join(' · ') || undefined,
      value: kind === 'edit' && value ? fileName(value) : value,
      ...(paths[0] && (kind === 'edit' || (kind === 'read' && paths.length === 1))
        ? { filePath: paths[0] }
        : {}),
      description: description || undefined,
      count: kind === 'read' ? paths.length || undefined : undefined,
      toolCallCount: tools.length,
      durationMs,
      chips,
      summary: summary || undefined,
      ...(fullOutput ? { fullOutput } : {}),
      ...(outputRef ? { outputRef } : {}),
      ...(outputRefs.length > 0 ? { outputRefs } : {}),
      exitCode,
    });
    tools = [];
  }

  for (const item of activity) {
    if (item.kind === 'tool') {
      flushThoughts();
      const kind = toolKind(item);
      const first = tools[0];
      if (first && ((kind !== 'read' && kind !== 'search') || toolKind(first) !== kind)) {
        flushTools();
      }
      tools.push(item);
    } else {
      flushTools();
      if (!item.text.trim()) continue;
      if (thoughtBlock) {
        thoughtBlock = {
          id: thoughtBlock.id,
          text: thoughtBlock.text + item.text,
          isCurrent: thoughtBlock.isCurrent || item === current,
        };
      } else {
        thoughtBlock = {
          id: item.id,
          text: item.text,
          isCurrent: item === current,
        };
      }
    }
  }
  flushTools();
  flushThoughts();
  for (const [index, entry] of plan.entries()) {
    steps.push({
      id: `plan:${index}`,
      kind: 'plan',
      state: 'past',
      failed: false,
      text: entry.content,
      value: entry.status,
      chips: [],
    });
  }

  let maxToolDurationMs = 0;
  for (const step of steps) {
    if (step.kind !== 'thought' && step.durationMs !== undefined) {
      maxToolDurationMs = Math.max(maxToolDurationMs, step.durationMs);
    }
  }
  if (maxToolDurationMs > 0) {
    return steps.map((step) => {
      if (step.kind === 'thought' || step.durationMs === undefined) return step;
      const tier = Math.min(5, Math.max(1, Math.ceil((step.durationMs / maxToolDurationMs) * 5))) as
        | 1
        | 2
        | 3
        | 4
        | 5;
      return { ...step, durationTier: tier };
    });
  }

  return steps;
}
