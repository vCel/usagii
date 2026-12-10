import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { createMemo, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { GitBranch } from '../icon';

export interface CommitGraphItem {
  readonly id: string;
  readonly shortId: string;
  readonly title: string;
  readonly author: string;
  readonly timeLabel: string;
  readonly parents?: readonly string[];
  readonly refs?: readonly string[];
  readonly badge?: string;
  readonly tone?: 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'error';
  /** Optional preferred lane index (0 = primary accent, 1 = blue/green branch/worktree lane). */
  readonly laneHint?: number;
  /** Optional diff summary stats shown in inline two-line commit rows. */
  readonly filesChanged?: number;
  readonly additions?: number;
  readonly deletions?: number;
}

export interface CommitGraphProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly statusLabel?: string;
  readonly statusTone?: 'neutral' | 'info' | 'success' | 'warning' | 'error';
  readonly items: readonly CommitGraphItem[];
  /** Compact mode for narrow inspector cards (hides author column, tighter vertical rhythm). */
  readonly compact?: boolean;
  /** Visual variant: `'inline'` renders a borderless Apple-style chat card with two-line commit rows. */
  readonly variant?: 'default' | 'inline';
  /** Optional right-aligned header action (e.g. `Open Git` pill in inline chat blocks). */
  readonly headerAction?: JSX.Element;
  readonly onSelectCommit?: (id: string) => void;
  readonly footer?: JSX.Element;
  readonly class?: string;
}

interface PositionedNode {
  readonly item: CommitGraphItem;
  readonly row: number;
  readonly lane: number;
  readonly colorIndex: number;
}

interface GraphEdge {
  readonly fromLane: number;
  readonly fromRow: number;
  readonly toLane: number;
  readonly toRow: number;
  readonly colorIndex: number;
}

const ROW_HEIGHT = 30;
const INLINE_ROW_HEIGHT = 48;
const LANE_SPACING = 14;
const LEFT_PAD = 10;
const MAX_LANES = 5;
const REMOTE_REF_PREFIXES = ['origin/', 'upstream/'] as const;

function visibleCommitRefs(
  refs: readonly string[] | undefined,
  compact: boolean | undefined,
): readonly string[] {
  if (!refs || refs.length === 0) return [];
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const raw of refs) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }
  const deduped = unique.filter((refName) => {
    for (const prefix of REMOTE_REF_PREFIXES) {
      if (refName.startsWith(prefix) && seen.has(refName.slice(prefix.length))) {
        return false;
      }
    }
    return true;
  });
  return deduped.slice(0, compact ? 1 : 2);
}

function layoutCommitGraph(items: readonly CommitGraphItem[]): {
  readonly nodes: PositionedNode[];
  readonly edges: GraphEdge[];
  readonly laneCount: number;
} {
  const indexById = new Map<string, number>();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item) indexById.set(item.id, i);
  }

  const activeLanes: Array<string | null> = [];
  const laneByRow = new Map<number, number>();
  const nodes: PositionedNode[] = [];
  let maxLane = 0;

  for (let row = 0; row < items.length; row += 1) {
    const item = items[row];
    if (!item) continue;

    let lane = activeLanes.indexOf(item.id);
    if (lane === -1 && item.laneHint !== undefined) {
      const hinted = Math.min(MAX_LANES - 1, Math.max(0, Math.round(item.laneHint)));
      while (activeLanes.length <= hinted) activeLanes.push(null);
      if (activeLanes[hinted] === null) {
        lane = hinted;
        activeLanes[lane] = item.id;
      }
    }
    if (lane === -1) {
      const free = activeLanes.indexOf(null);
      if (free !== -1) {
        lane = free;
        activeLanes[lane] = item.id;
      } else if (activeLanes.length < MAX_LANES) {
        lane = activeLanes.length;
        activeLanes.push(item.id);
      } else {
        lane = MAX_LANES - 1;
        activeLanes[lane] = item.id;
      }
    }

    if (lane > maxLane) maxLane = lane;
    laneByRow.set(row, lane);
    nodes.push({ item, row, lane, colorIndex: lane % 4 });

    // Collapse any duplicate lanes waiting on this same commit.
    for (let l = 0; l < activeLanes.length; l += 1) {
      if (l !== lane && activeLanes[l] === item.id) {
        activeLanes[l] = null;
      }
    }

    const parents = (item.parents ?? []).filter((pid) => indexById.has(pid));
    if (parents.length === 0) {
      activeLanes[lane] = null;
    } else {
      const firstParent = parents[0];
      if (firstParent !== undefined) {
        const parentRow = indexById.get(firstParent);
        const parentItem = parentRow !== undefined ? items[parentRow] : undefined;
        if (
          item.laneHint !== undefined &&
          item.laneHint > 0 &&
          lane > 0 &&
          parentItem !== undefined &&
          parentItem.laneHint === undefined &&
          activeLanes[0] === null &&
          !activeLanes.includes(firstParent)
        ) {
          activeLanes[0] = firstParent;
          activeLanes[lane] = null;
        } else {
          activeLanes[lane] = firstParent;
        }
      }
      for (let p = 1; p < parents.length; p += 1) {
        const parentId = parents[p];
        if (!parentId || activeLanes.includes(parentId)) continue;
        const free = activeLanes.indexOf(null);
        if (free !== -1) {
          activeLanes[free] = parentId;
        } else if (activeLanes.length < MAX_LANES) {
          activeLanes.push(parentId);
        }
      }
    }
  }

  const edges: GraphEdge[] = [];
  for (const node of nodes) {
    const parents = node.item.parents ?? [];
    for (let p = 0; p < parents.length; p += 1) {
      const parentId = parents[p];
      if (!parentId) continue;
      const targetRow = indexById.get(parentId);
      if (targetRow === undefined) continue;
      const targetLane = laneByRow.get(targetRow) ?? node.lane;
      edges.push({
        fromLane: node.lane,
        fromRow: node.row,
        toLane: targetLane,
        toRow: targetRow,
        colorIndex: p === 0 ? node.colorIndex : targetLane % 4,
      });
    }
  }

  return { nodes, edges, laneCount: maxLane + 1 };
}

function laneX(lane: number): number {
  return LEFT_PAD + lane * LANE_SPACING;
}

function rowY(row: number, rowHeight: number): number {
  return row * rowHeight + rowHeight / 2;
}

function edgePath(edge: GraphEdge, rowHeight: number): string {
  const x1 = laneX(edge.fromLane);
  const y1 = rowY(edge.fromRow, rowHeight);
  const x2 = laneX(edge.toLane);
  const y2 = rowY(edge.toRow, rowHeight);
  if (x1 === x2) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midY = y1 + Math.min(rowHeight, (y2 - y1) * 0.5);
  return `M ${x1} ${y1} C ${x1} ${midY} ${x2} ${midY} ${x2} ${y2}`;
}

/**
 * @primitive CommitGraph
 * @invariants
 * - Domain-free multi-lane Bezier SVG commit graph display primitive with branch ref pills,
 *   short monospace IDs, author/time metadata, optional status header, and optional footer slot.
 * - Uses only Warm Usagi CSS variables (`--ura-*`) for lane strokes, nodes, and badges; zero raw
 *   color/px literals in JSX and zero imports from `features/*`, `adapters/*`, or domain schemas.
 * - Caps visible parallel lanes at 5 (`MAX_LANES = 5`) so wide branch topologies never crush
 *   commit subject readability; collapses remote-tracking refs (`origin/*`, `upstream/*`) when the
 *   matching local branch ref is already on the same commit, and caps visible ref pills to `1` in
 *   compact mode (`2` in full mode) while preserving the full ref list in the row `title`.
 * - Rows are focusable buttons only when `onSelectCommit` is provided.
 * - Optional per-item `laneHint` (clamped to `0..MAX_LANES - 1`) claims that lane when it is free
 *   (`1` = the blue `--ura-status-info-fg` worktree lane); when a hinted commit's first parent is
 *   unhinted and lane 0 is free, the parent continues on lane 0 so the branch visibly merges back.
 * @consumers `GitWorkspace`, `InspectorContent`, `ChatInlineBlocks` (`git-graph` inline block).
 */
export function CommitGraph(props: CommitGraphProps): JSX.Element {
  const isInline = () => props.variant === 'inline';
  const rowHeight = () => (isInline() ? INLINE_ROW_HEIGHT : ROW_HEIGHT);
  const layout = createMemo(() => layoutCommitGraph(props.items));
  const svgWidth = () => LEFT_PAD * 2 + Math.max(0, layout().laneCount - 1) * LANE_SPACING;
  const svgHeight = () => Math.max(rowHeight(), layout().nodes.length * rowHeight());
  const inlineSubtitle = () =>
    props.subtitle ?? `${props.items.length} ${props.items.length === 1 ? 'commit' : 'commits'}`;

  return (
    <div
      class={cn('ura-cg-card', props.class)}
      data-compact={props.compact ? 'true' : 'false'}
      data-variant={props.variant ?? 'default'}
    >
      <Show when={props.title || props.statusLabel || props.headerAction}>
        <div class="ura-cg-header">
          <div class="ura-cg-title-group">
            <Show when={isInline()}>
              <span class="ura-cg-icon-well" aria-hidden="true">
                <GitBranch class="w-4 h-4 stroke-icon" />
              </span>
            </Show>
            <div class="ura-cg-title-stack">
              <Show when={props.title}>
                {(title) => <span class="ura-cg-title">{title()}</span>}
              </Show>
              <Show when={isInline() ? inlineSubtitle() : props.subtitle}>
                {(sub) => <span class="ura-cg-subtitle">{sub()}</span>}
              </Show>
            </div>
          </div>
          <Show
            when={props.headerAction}
            fallback={
              <Show when={props.statusLabel}>
                {(status) => (
                  <span class="ura-cg-status" data-tone={props.statusTone ?? 'success'}>
                    <span class="ura-cg-status-dot" aria-hidden="true" />
                    <span>{status()}</span>
                  </span>
                )}
              </Show>
            }
          >
            {(action) => <div class="ura-cg-header-action">{action()}</div>}
          </Show>
        </div>
      </Show>

      <div class="ura-cg-body" style={{ '--ura-cg-gutter': `${svgWidth() + 10}px` }}>
        <svg
          class="ura-cg-svg"
          width={svgWidth()}
          height={svgHeight()}
          viewBox={`0 0 ${svgWidth()} ${svgHeight()}`}
          fill="none"
          aria-hidden="true"
        >
          <For each={layout().edges}>
            {(edge) => (
              <path
                d={edgePath(edge, rowHeight())}
                class="ura-cg-edge"
                data-lane-color={edge.colorIndex}
                stroke-width={isInline() ? '1.75' : '1.5'}
                stroke-linecap="round"
              />
            )}
          </For>
          <For each={layout().nodes}>
            {(node) => (
              <>
                <Show when={isInline() && node.row === 0}>
                  <circle
                    cx={laneX(node.lane)}
                    cy={rowY(node.row, rowHeight())}
                    r={7.5}
                    class="ura-cg-node-halo"
                    data-lane-color={node.colorIndex}
                  />
                </Show>
                <circle
                  cx={laneX(node.lane)}
                  cy={rowY(node.row, rowHeight())}
                  r={node.row === 0 ? 4 : 3.25}
                  class="ura-cg-node"
                  data-lane-color={node.colorIndex}
                />
              </>
            )}
          </For>
        </svg>

        <ol class="ura-cg-list">
          <For each={layout().nodes}>
            {(node) => {
              const refs = createMemo(() => visibleCommitRefs(node.item.refs, props.compact));
              const hasDiffStats = () =>
                node.item.filesChanged !== undefined ||
                node.item.additions !== undefined ||
                node.item.deletions !== undefined;
              return (
                <li class="ura-cg-row-wrap">
                  <Dynamic
                    component={props.onSelectCommit ? 'button' : 'div'}
                    type={props.onSelectCommit ? 'button' : undefined}
                    class="ura-cg-row"
                    title={
                      node.item.refs?.length
                        ? `${node.item.title} (${node.item.refs.join(', ')})`
                        : node.item.title
                    }
                    onClick={props.onSelectCommit && (() => props.onSelectCommit?.(node.item.id))}
                  >
                    <Show
                      when={isInline()}
                      fallback={
                        <>
                          <span class="ura-cg-row-left">
                            <span class="ura-cg-subject" data-tone={node.item.tone}>
                              {node.item.title}
                            </span>
                            <Show when={refs().length > 0}>
                              <For each={refs()}>
                                {(refName) => (
                                  <span
                                    class="ura-cg-ref"
                                    data-lane-color={
                                      refName === 'main' || refName === 'master'
                                        ? 'main'
                                        : node.colorIndex
                                    }
                                  >
                                    {refName}
                                  </span>
                                )}
                              </For>
                            </Show>
                            <Show when={node.item.badge}>
                              {(badge) => <span class="ura-cg-badge">{badge()}</span>}
                            </Show>
                          </span>
                          <span class="ura-cg-meta">
                            <span class="ura-cg-sha">{node.item.shortId}</span>
                            <Show when={!props.compact}>
                              <span class="ura-cg-author">{node.item.author}</span>
                            </Show>
                            <Show when={node.item.timeLabel}>
                              {(time) => <span class="ura-cg-time">{time()}</span>}
                            </Show>
                          </span>
                        </>
                      }
                    >
                      <span class="ura-cg-inline-content">
                        <span class="ura-cg-inline-top">
                          <span class="ura-cg-subject" data-tone={node.item.tone}>
                            {node.item.title}
                          </span>
                          <Show when={node.item.timeLabel}>
                            {(time) => <span class="ura-cg-time">{time()}</span>}
                          </Show>
                        </span>
                        <span class="ura-cg-inline-bottom">
                          <span class="ura-cg-inline-refs">
                            <For each={refs()}>
                              {(refName) => (
                                <span
                                  class="ura-cg-ref"
                                  data-lane-color={
                                    refName === 'main' || refName === 'master'
                                      ? 'main'
                                      : node.colorIndex
                                  }
                                >
                                  {refName}
                                </span>
                              )}
                            </For>
                            <Show when={node.item.badge}>
                              {(badge) => <span class="ura-cg-badge">{badge()}</span>}
                            </Show>
                            <span class="ura-cg-sha">{node.item.shortId}</span>
                          </span>
                          <span class="ura-cg-inline-stats">
                            <Show
                              when={hasDiffStats()}
                              fallback={
                                <Show when={node.item.author}>
                                  {(author) => <span class="ura-cg-author">{author()}</span>}
                                </Show>
                              }
                            >
                              <Show when={node.item.filesChanged !== undefined}>
                                <span class="ura-cg-files">
                                  {`${node.item.filesChanged} ${node.item.filesChanged === 1 ? 'file' : 'files'}`}
                                </span>
                              </Show>
                              <Show when={node.item.additions !== undefined}>
                                <span class="ura-cg-stat-add">{`+${node.item.additions}`}</span>
                              </Show>
                              <Show when={node.item.deletions !== undefined}>
                                <span class="ura-cg-stat-del">{`−${node.item.deletions}`}</span>
                              </Show>
                            </Show>
                          </span>
                        </span>
                      </span>
                    </Show>
                  </Dynamic>
                </li>
              );
            }}
          </For>
        </ol>
      </div>

      <Show when={props.footer}>
        <div class="ura-cg-footer">{props.footer}</div>
      </Show>
    </div>
  );
}
