import type { JSX } from '@solidjs/web';
import { createEffect, createSignal, createUniqueId, For, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import { cn } from '../../lib/cn';
import { insertTextAt } from '../../lib/ordered-draft';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { ChevronRight } from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { DiffHunkActions } from '../diff/DiffHunkActions';

export interface ProjectChangesAccordionProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly totalAdded: number;
  readonly totalRemoved: number;
  readonly onOpenGit?: () => void;
}

function splitDiffPath(filePath: string): { readonly base: string; readonly dir: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx === -1) return { base: filePath, dir: '' };
  return { base: filePath.slice(idx + 1), dir: filePath.slice(0, idx + 1) };
}

function formatHunkRange(
  startLine: number,
  endLine: number,
  header: string,
): { readonly range: string; readonly context: string } {
  const range = endLine > startLine ? `L${startLine}–${endLine}` : `L${startLine}`;
  const after = header.replace(/^@@[^@]*@@\s*/, '').trim();
  return { range, context: after };
}

/** Expandable working-tree diff summary, file list, and per-hunk actions inside {@link ProjectDetailsCard}. */
export function ProjectChangesAccordion(props: ProjectChangesAccordionProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [changesExpanded, setChangesExpanded] = createSignal(false);
  const [visibleDiffCount, setVisibleDiffCount] = createSignal(20);
  const [expandedDiffFiles, setExpandedDiffFiles] = createSignal<Readonly<Record<string, boolean>>>(
    {},
  );
  const changesId = createUniqueId();

  const diffFiles = () => props.workspaceSession?.diffFiles() ?? [];
  const resolveFile = (file: typeof diffFiles extends () => readonly (infer T)[] ? T : never) => {
    const details = props.workspaceSession?.diffFileDetails();
    return details && Object.hasOwn(details, file.newPath) ? (details[file.newPath] ?? file) : file;
  };

  createEffect(
    () => [changesExpanded(), diffFiles()] as const,
    ([expanded, files]) => {
      if (!expanded || files.length !== 1) return;
      const only = files[0];
      if (only && !only.isBinary && only.hunks.length === 0) {
        void props.workspaceSession?.loadFileDiff(only.newPath, only.oldPath);
      }
    },
  );

  const isFileExpanded = (filePath: string, hunkCount: number): boolean => {
    const explicit = expandedDiffFiles()[filePath];
    if (explicit !== undefined) return explicit;
    return diffFiles().length === 1 && hunkCount <= 2;
  };

  const toggleFileExpanded = (filePath: string, oldPath: string, hunkCount: number): void => {
    const next = !isFileExpanded(filePath, hunkCount);
    setExpandedDiffFiles((prev) => ({ ...prev, [filePath]: next }));
    if (next && hunkCount === 0) {
      void props.workspaceSession?.loadFileDiff(filePath, oldPath);
    }
  };

  const diffBarCounts = (): { readonly greenCount: number; readonly redCount: number } => {
    const total = props.totalAdded + props.totalRemoved;
    if (total === 0) return { greenCount: 0, redCount: 0 };
    const greenCount =
      props.totalAdded === 0
        ? 0
        : props.totalRemoved === 0
          ? 5
          : Math.max(1, Math.min(4, Math.round((props.totalAdded / total) * 5)));
    return { greenCount, redCount: 5 - greenCount };
  };

  return (
    <div class="ura-ctx-changes-block">
      <UnstyledButton
        variant="section-accordion-toggle"
        aria-expanded={changesExpanded() ? 'true' : 'false'}
        aria-controls={changesId}
        onClick={() => setChangesExpanded((prev) => !prev)}
      >
        <span class="ura-ctx-changes-left">
          <span>{t('chat.inspector.changesLabel')}</span>
          <ChevronRight
            class="ura-ctx-chevron ura-chevron stroke-icon"
            data-open={changesExpanded() ? 'true' : 'false'}
            aria-hidden="true"
          />
        </span>
        <span class="font-code ura-ctx-diff-summary">
          <span
            class={cn({
              'ura-ctx-diff-add': props.totalAdded > 0,
              'ura-ctx-diff-zero': props.totalAdded === 0,
            })}
          >
            {`+${props.totalAdded}`}
          </span>
          <span
            class={cn({
              'ura-ctx-diff-del': props.totalRemoved > 0,
              'ura-ctx-diff-zero': props.totalRemoved === 0,
            })}
          >
            {`-${props.totalRemoved}`}
          </span>
          <Show when={props.totalAdded + props.totalRemoved > 0}>
            <span class="ura-ctx-diff-bars" aria-hidden="true">
              <For each={Array.from({ length: diffBarCounts().greenCount })}>
                {() => <i class="is-add" />}
              </For>
              <For each={Array.from({ length: diffBarCounts().redCount })}>
                {() => <i class="is-del" />}
              </For>
            </span>
          </Show>
        </span>
      </UnstyledButton>

      <Collapse id={changesId} open={changesExpanded()}>
        <div class="flow-root">
          <Show when={diffFiles().length > 0}>
            <div class="ura-ctx-diff-scroll flex flex-col">
              <SmartScrollArea
                class="flex-1 min-h-0"
                watch={() => `${diffFiles().length}:${visibleDiffCount()}`}
              >
                <div class="ura-ctx-diff-viewport ura-ctx-diff-list">
                  <For each={diffFiles().slice(0, visibleDiffCount())}>
                    {(summary) => {
                      const file = () => resolveFile(summary);
                      const parts = splitDiffPath(summary.newPath);
                      const canExpand = () => !summary.isBinary;
                      const hasHunks = () => file().hunks.length > 0;
                      const expanded = () => isFileExpanded(summary.newPath, file().hunks.length);
                      const fileCollapseId = createUniqueId();
                      return (
                        <div class="ura-ctx-diff-card">
                          <UnstyledButton
                            variant="file-row"
                            aria-expanded={
                              canExpand() ? (expanded() ? 'true' : 'false') : undefined
                            }
                            aria-controls={canExpand() ? fileCollapseId : undefined}
                            title={summary.newPath}
                            onClick={() => {
                              if (canExpand()) {
                                toggleFileExpanded(
                                  summary.newPath,
                                  summary.oldPath,
                                  file().hunks.length,
                                );
                              } else {
                                props.onOpenGit?.();
                              }
                            }}
                          >
                            <Show when={canExpand()}>
                              <ChevronRight
                                class="ura-ctx-diff-chev ura-chevron stroke-icon shrink-0"
                                data-open={expanded() ? 'true' : 'false'}
                                aria-hidden="true"
                              />
                            </Show>
                            <span
                              class="font-code ura-ctx-diff-name-wrap min-w-0 flex-1"
                              data-base={parts.base}
                              data-dir={parts.dir || undefined}
                            >
                              <span class="sr-only">{summary.newPath}</span>
                            </span>
                            <Show when={file().hunks.length > 1}>
                              <span class="font-code ura-ctx-diff-hunk-badge">
                                {String(file().hunks.length)}
                              </span>
                            </Show>
                            <span class="font-code ura-ctx-diff-file-counts shrink-0">
                              <span class="ura-ctx-diff-add">{`+${summary.addedCount}`}</span>
                              <span class="ura-ctx-diff-del">{`-${summary.removedCount}`}</span>
                            </span>
                          </UnstyledButton>
                          <Show when={hasHunks()}>
                            <Collapse id={fileCollapseId} open={expanded()}>
                              <div class="ura-ctx-hunk-list">
                                <For each={file().hunks}>
                                  {(hunk) => {
                                    const startLine = hunk.newStart || hunk.oldStart || 1;
                                    const endLine =
                                      startLine +
                                      Math.max(0, (hunk.newLines || hunk.oldLines || 1) - 1);
                                    const formatted = formatHunkRange(
                                      startLine,
                                      endLine,
                                      hunk.header,
                                    );
                                    return (
                                      <div
                                        data-inspector-hunk={hunk.hunkId}
                                        title={hunk.header}
                                        class="ura-ctx-hunk-row"
                                      >
                                        <span class="ura-ctx-hunk-range font-code">
                                          <span>{formatted.range}</span>
                                          <Show when={formatted.context.length > 0}>
                                            <span class="ura-ctx-hunk-ctx">
                                              {formatted.context}
                                            </span>
                                          </Show>
                                        </span>
                                        <span class="ura-ctx-hunk-actions">
                                          <DiffHunkActions
                                            compact
                                            filePath={summary.newPath}
                                            startLine={startLine}
                                            endLine={endLine}
                                            onRevert={
                                              props.workspaceSession
                                                ? () => {
                                                    void props.workspaceSession?.applyHunk(
                                                      'revert_hunk',
                                                      summary.newPath,
                                                      hunk.patch,
                                                      props.session.activeThreadId() ?? undefined,
                                                    );
                                                  }
                                                : undefined
                                            }
                                            onAskFix={(ref) => {
                                              props.session.updateCurrentDraft((prev) =>
                                                insertTextAt(prev, `${ref} `),
                                              );
                                            }}
                                          />
                                        </span>
                                      </div>
                                    );
                                  }}
                                </For>
                              </div>
                            </Collapse>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                  <Show when={diffFiles().length > visibleDiffCount()}>
                    <Button
                      size="xs"
                      variant="ghost"
                      fullWidth
                      onClick={() => setVisibleDiffCount((prev) => prev + 20)}
                    >
                      {`Show ${Math.min(20, diffFiles().length - visibleDiffCount())} more (${diffFiles().length - visibleDiffCount()} left)`}
                    </Button>
                  </Show>
                </div>
              </SmartScrollArea>
            </div>
          </Show>
        </div>
      </Collapse>
    </div>
  );
}
