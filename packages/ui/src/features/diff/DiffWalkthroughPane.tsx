import {
  type DiffLineAnnotation,
  FileDiff,
  parsePatchFiles,
  type SelectedLineRange,
} from '@pierre/diffs';
import type { JSX } from '@solidjs/web';
import {
  DIFF_COMMENT_BATCH_CAP,
  type DiffLineComment,
  type DiffSide,
  diffLineCommentSchema,
  type GitDiffFile,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Input, SegmentedControl } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { IconButton } from '../../primitives/controls/IconButton';
import { PillButton } from '../../primitives/controls/PillButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { EmptyState } from '../../primitives/display';
import { FileText, RotateCcw } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { DiffCommentBar } from './DiffCommentBar';
import { DiffHunkActions } from './DiffHunkActions';

export type DiffViewMode = 'unified' | 'split';

/** Changed function, method, class, or component candidate extracted from a file diff. */
export interface DiffSymbolCandidate {
  readonly filePath: string;
  readonly symbolName: string;
  readonly kind: string;
  readonly startLine: number;
}

export interface DraftLineAnchor {
  readonly filePath: string;
  readonly lineNumber: number;
  readonly side: DiffSide;
}

export interface DiffWalkthroughPaneProps {
  readonly files: readonly GitDiffFile[];
  /** Thread the pending review comments belong to; a change discards comments and the draft. */
  readonly activeThreadId?: string | null;
  /** Active turn id with a checkpoint, required for AST-scoped symbol revert. */
  readonly checkpointTurnId?: string | null;
  readonly busy?: boolean;
  /** Optional explicit symbol list; defaults to parsing hunk context headers. */
  readonly symbols?: readonly DiffSymbolCandidate[];
  readonly onRevertHunk?: (filePath: string, patch: string) => void | Promise<void>;
  readonly onAskFix?: (reference: string) => void;
  readonly onRevertSymbol?: (input: {
    readonly filePath: string;
    readonly symbolName: string;
    readonly kind?: string;
  }) => void | Promise<void>;
  readonly onSendReviewComments?: (comments: readonly DiffLineComment[]) => void;
}

interface StoredLineComment extends DiffLineComment {
  readonly id: string;
}

const SYMBOL_HEADER_PATTERNS: ReadonlyArray<{
  readonly regex: RegExp;
  readonly kind: string;
}> = [
  {
    regex: /\b(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/,
    kind: 'fn',
  },
  { regex: /\b(?:export\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 'class' },
  { regex: /\b(?:export\s+)?const\s+([A-Z][\w$]*)\s*=/, kind: 'component' },
  { regex: /\b(?:async\s+)?([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::\s*[^({]+)?\{?$/, kind: 'method' },
];

/** Display kinds whose engine outline kind differs (`ast-ledger` emits `function` / `function_binding`). */
const ENGINE_SYMBOL_KIND: Readonly<Record<string, string>> = {
  fn: 'function',
  component: 'function_binding',
};

/** Maps a candidate's display kind to the outline kind the engine's `turn.rewind.symbol` matches. */
export function toEngineSymbolKind(kind: string): string {
  return ENGINE_SYMBOL_KIND[kind] ?? kind;
}

/** Strips pane-local fields so the batch matches the strict `diffLineCommentSchema`. */
export function toDiffLineComments(
  comments: readonly (DiffLineComment & { readonly id?: string })[],
): readonly DiffLineComment[] {
  return comments.map(({ filePath, lineNumber, side, body }) => ({
    filePath,
    lineNumber,
    side,
    body,
  }));
}

/** Extracts unique function/class/component candidates from unified diff hunk headers. */
export function extractDiffSymbols(files: readonly GitDiffFile[]): readonly DiffSymbolCandidate[] {
  const seen = new Set<string>();
  const out: DiffSymbolCandidate[] = [];
  for (const file of files) {
    const filePath = file.newPath || file.oldPath;
    if (!filePath) continue;
    for (const hunk of file.hunks) {
      const ctxMatch = /^@@[^@]*@@\s*(.+)$/.exec(hunk.header);
      const context = ctxMatch?.[1]?.trim();
      if (!context) continue;
      for (const pattern of SYMBOL_HEADER_PATTERNS) {
        const hit = pattern.regex.exec(context);
        const symbolName = hit?.[1];
        if (!symbolName) continue;
        const key = `${filePath}::${symbolName}`;
        if (seen.has(key)) break;
        seen.add(key);
        out.push({
          filePath,
          symbolName,
          kind: pattern.kind,
          startLine: Math.max(1, hunk.newStart || hunk.oldStart || 1),
        });
        break;
      }
    }
  }
  return out;
}

function buildUnifiedPatch(file: GitDiffFile): string {
  const oldPath = file.oldPath || file.newPath;
  const newPath = file.newPath || file.oldPath;
  const lines: string[] = [
    `diff --git a/${oldPath} b/${newPath}`,
    `--- a/${oldPath}`,
    `+++ b/${newPath}`,
  ];
  for (const hunk of file.hunks) {
    lines.push(hunk.header);
    for (const line of hunk.lines) {
      const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
      lines.push(`${prefix}${line.text}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function splitFilePath(filePath: string): { readonly dir: string; readonly base: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx === -1) return { dir: '', base: filePath };
  return { dir: filePath.slice(0, idx + 1), base: filePath.slice(idx + 1) };
}

function readThemeType(): 'light' | 'dark' {
  if (typeof document === 'undefined') return 'dark';
  const mode = document.documentElement.getAttribute('data-mode');
  return mode === 'light' ? 'light' : 'dark';
}

interface PierreFileDiffHostProps {
  readonly file: GitDiffFile;
  readonly viewMode: DiffViewMode;
  readonly comments: readonly StoredLineComment[];
  readonly onGutterClick: (anchor: DraftLineAnchor) => void;
  readonly onRemoveComment: (commentId: string) => void;
  readonly reviewNoteLabel: string;
  readonly removeLabel: string;
}

function PierreFileDiffHost(props: PierreFileDiffHostProps): JSX.Element {
  let hostEl: HTMLDivElement | undefined;
  const filePath = (): string => props.file.newPath || props.file.oldPath;

  const parsedFileDiff = createMemo(() => {
    const patch = buildUnifiedPatch(props.file);
    const patches = parsePatchFiles(patch);
    return patches[0]?.files[0] ?? null;
  });

  createEffect(
    () => ({
      fileDiff: parsedFileDiff(),
      annotations: props.comments.map(
        (comment): DiffLineAnnotation<StoredLineComment> => ({
          side: comment.side,
          lineNumber: comment.lineNumber,
          metadata: comment,
        }),
      ),
      viewMode: props.viewMode,
      reviewNoteLabel: props.reviewNoteLabel,
      removeLabel: props.removeLabel,
    }),
    ({ fileDiff, annotations, viewMode, reviewNoteLabel, removeLabel }) => {
      const container = hostEl;
      if (!container || !fileDiff) return;

      const instance = new FileDiff<StoredLineComment>({
        diffStyle: viewMode,
        lineDiffType: 'word',
        themeType: readThemeType(),
        preferredHighlighter: 'shiki-js',
        disableFileHeader: true,
        enableGutterUtility: true,
        onGutterUtilityClick: (range: SelectedLineRange) => {
          const side: DiffSide = range.side === 'deletions' ? 'deletions' : 'additions';
          const lineNumber = Math.max(1, Math.trunc(range.end || range.start || 1));
          props.onGutterClick({
            filePath: filePath(),
            lineNumber,
            side,
          });
        },
        renderAnnotation: (annotation) => {
          const meta = annotation.metadata;
          if (!meta) return undefined;
          const wrap = document.createElement('div');
          wrap.className = 'ura-diff-note-surface';
          wrap.dataset.commentId = meta.id;

          const top = document.createElement('div');
          top.className = 'ura-diff-note-top';

          const metaEl = document.createElement('span');
          metaEl.className = 'ura-diff-note-meta';
          metaEl.textContent = `${reviewNoteLabel} · L${meta.lineNumber}`;
          top.appendChild(metaEl);

          const removeBtn = document.createElement('span');
          removeBtn.className = 'ura-diff-note-remove';
          removeBtn.setAttribute('role', 'button');
          removeBtn.setAttribute('tabindex', '0');
          removeBtn.setAttribute('aria-label', removeLabel);
          removeBtn.textContent = removeLabel;
          const triggerRemove = (): void => {
            props.onRemoveComment(meta.id);
          };
          removeBtn.addEventListener('click', triggerRemove);
          removeBtn.addEventListener('keydown', (event: KeyboardEvent) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              triggerRemove();
            }
          });
          top.appendChild(removeBtn);

          const bodyEl = document.createElement('div');
          bodyEl.className = 'ura-diff-note-body';
          bodyEl.textContent = meta.body;

          wrap.appendChild(top);
          wrap.appendChild(bodyEl);
          return wrap;
        },
      });

      container.textContent = '';
      try {
        instance.render({
          fileDiff,
          containerWrapper: container,
          lineAnnotations: annotations,
        });
      } catch {
        // Fallback for non-browser DOM test environments where Web Components / Shadow DOM are partial.
      }

      return () => {
        try {
          instance.cleanUp();
        } catch {
          // Ignore cleanup errors during teardown.
        }
      };
    },
  );

  return (
    <div
      ref={hostEl}
      class="ura-diff-pierre-host"
      data-diff-file={filePath()}
      data-diff-view={props.viewMode}
    />
  );
}

/**
 * Diff Walkthrough pane (`kind: 'diff'` in `RightPaneRegistry`, hosted by `<RightSplitHost />`).
 * Renders diffs via `@pierre/diffs` `FileDiff` (`lineDiffType: 'word'`), per-hunk `<DiffHunkActions />`,
 * AST-scoped symbol revert via `<GlassPopover />`, and batched line comments via `<DiffCommentBar />`.
 */
export function DiffWalkthroughPane(props: DiffWalkthroughPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [viewMode, setViewMode] = createSignal<DiffViewMode>('unified');
  const [symbolMenuOpen, setSymbolMenuOpen] = createSignal(false);
  const [symbolTriggerEl, setSymbolTriggerEl] = createSignal<HTMLElement | undefined>(undefined);
  const [comments, setComments] = createSignal<readonly StoredLineComment[]>([]);
  const [draftAnchor, setDraftAnchor] = createSignal<DraftLineAnchor | null>(null);
  const [draftBody, setDraftBody] = createSignal('');
  const [draftError, setDraftError] = createSignal<string | null>(null);
  // Thread the pending comments were written for; a batch is only ever sent to that thread.
  let commentsThreadId: string | null = props.activeThreadId ?? null;

  const resetComments = (): void => {
    setComments([]);
    setDraftAnchor(null);
    setDraftBody('');
    setDraftError(null);
  };

  let initializedThread = false;
  createEffect(
    () => props.activeThreadId ?? null,
    (threadId) => {
      if (!initializedThread) {
        initializedThread = true;
        return;
      }
      commentsThreadId = threadId;
      resetComments();
    },
  );

  const totalAdded = createMemo(() => props.files.reduce((sum, file) => sum + file.addedCount, 0));
  const totalRemoved = createMemo(() =>
    props.files.reduce((sum, file) => sum + file.removedCount, 0),
  );
  const symbols = createMemo<readonly DiffSymbolCandidate[]>(
    () => props.symbols ?? extractDiffSymbols(props.files),
  );
  const canRevertSymbol = (): boolean =>
    Boolean(props.onRevertSymbol && props.checkpointTurnId && symbols().length > 0);

  const commentsForFile = (filePath: string): readonly StoredLineComment[] =>
    comments().filter((c) => c.filePath === filePath);

  const openDraftForLine = (anchor: DraftLineAnchor): void => {
    setDraftAnchor(anchor);
    setDraftBody('');
    setDraftError(null);
  };

  const commitDraftComment = (): void => {
    const anchor = draftAnchor();
    if (!anchor) return;
    if (comments().length >= DIFF_COMMENT_BATCH_CAP) {
      setDraftError(
        t('diff.walkthrough.commentLimitReached', { max: String(DIFF_COMMENT_BATCH_CAP) }),
      );
      return;
    }
    const candidate: DiffLineComment = {
      filePath: anchor.filePath,
      lineNumber: anchor.lineNumber,
      side: anchor.side,
      body: draftBody().trim(),
    };
    const parsed = diffLineCommentSchema.safeParse(candidate);
    if (!parsed.success) {
      setDraftError(t('diff.walkthrough.commentEmptyError'));
      return;
    }
    const id = `diff-c-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setComments((prev) => [...prev, { ...parsed.data, id }]);
    setDraftAnchor(null);
    setDraftBody('');
    setDraftError(null);
  };

  const removeComment = (commentId: string): void => {
    setComments((prev) => prev.filter((item) => item.id !== commentId));
  };

  const handleSendBatch = (batch: readonly DiffLineComment[]): void => {
    if ((props.activeThreadId ?? null) === commentsThreadId) {
      props.onSendReviewComments?.(batch);
    }
    commentsThreadId = props.activeThreadId ?? null;
    resetComments();
  };

  return (
    <div class="ura-diff-walkthrough" data-diff-walkthrough="true">
      <header class="ura-diff-walkthrough-header">
        <div class="ura-diff-walkthrough-summary">
          <span class="ura-diff-walkthrough-title">{t('diff.walkthrough.title')}</span>
          <span class="ura-diff-walkthrough-counts">
            <span>{t('diff.walkthrough.fileCount', { count: String(props.files.length) })}</span>
            <span class="ura-diff-stat-add">+{totalAdded()}</span>
            <span class="ura-diff-stat-del">-{totalRemoved()}</span>
          </span>
        </div>

        <div class="ura-diff-walkthrough-controls">
          <SegmentedControl
            compact
            ariaLabel={t('diff.walkthrough.viewModeLabel')}
            value={viewMode()}
            onChange={(next) => {
              if (next === 'split' || next === 'unified') {
                setViewMode(next);
              }
            }}
            options={[
              { value: 'unified', label: t('diff.walkthrough.unified') },
              { value: 'split', label: t('diff.walkthrough.split') },
            ]}
          />

          <Show when={props.onRevertSymbol}>
            <div ref={setSymbolTriggerEl} class="ura-diff-symbol-anchor">
              <IconButton
                ariaLabel={t('diff.walkthrough.revertChanges')}
                title={t('diff.walkthrough.revertChanges')}
                variant="secondary"
                size="sm"
                disabled={props.busy || !canRevertSymbol()}
                icon={<RotateCcw class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                onClick={() => {
                  setSymbolMenuOpen((open) => !open);
                }}
              />
              <GlassPopover
                open={symbolMenuOpen()}
                anchorEl={symbolTriggerEl}
                placement="down"
                ariaLabel={t('diff.walkthrough.revertChanges')}
                onClose={() => {
                  setSymbolMenuOpen(false);
                }}
              >
                <div class="ura-diff-symbol-popover">
                  <div class="ura-diff-symbol-popover-title">
                    {t('diff.walkthrough.revertChanges')}
                  </div>
                  <For each={symbols()}>
                    {(sym) => (
                      <ActionRow
                        disabled={props.busy}
                        onClick={() => {
                          setSymbolMenuOpen(false);
                          void props.onRevertSymbol?.({
                            filePath: sym.filePath,
                            symbolName: sym.symbolName,
                            kind: toEngineSymbolKind(sym.kind),
                          });
                        }}
                      >
                        <span class="ura-diff-symbol-name">{sym.symbolName}</span>
                        <span class="ura-diff-symbol-meta">
                          <span class="ura-diff-symbol-kind">{sym.kind}</span>
                          <span>L{sym.startLine}</span>
                        </span>
                      </ActionRow>
                    )}
                  </For>
                </div>
              </GlassPopover>
            </div>
          </Show>
        </div>
      </header>

      <SmartScrollArea class="flex-1 min-h-0">
        <div class="ura-diff-walkthrough-scroll">
          <Show
            when={props.files.length > 0}
            fallback={
              <EmptyState
                icon={<FileText class="stroke-icon w-5 h-5" />}
                title={t('diff.walkthrough.emptyTitle')}
                description={t('diff.walkthrough.empty')}
              />
            }
          >
            <div class="ura-diff-walkthrough-list">
              <For each={props.files}>
                {(file) => {
                  const path = (): string => file.newPath || file.oldPath;
                  const parts = (): { readonly dir: string; readonly base: string } =>
                    splitFilePath(path());
                  return (
                    <article class="ura-git-diff-card" data-diff-card={path()}>
                      <div class="ura-git-diff-head">
                        <div class="ura-diff-file-identity">
                          <FileText
                            class="stroke-icon w-3.5 h-3.5 shrink-0 text-fg-muted"
                            aria-hidden="true"
                          />
                          <span class="ura-diff-file-path">
                            <Show when={parts().dir}>
                              <span class="ura-diff-file-dir">{parts().dir}</span>
                            </Show>
                            <span>{parts().base}</span>
                          </span>
                        </div>
                        <div class="ura-diff-file-stats">
                          <span class="ura-diff-stat-add">+{file.addedCount}</span>
                          <span class="ura-diff-stat-del">-{file.removedCount}</span>
                        </div>
                      </div>

                      <div class="ura-git-diff-body">
                        <Show when={file.hunks.length > 0}>
                          <div class="ura-diff-hunk-strip">
                            <For each={file.hunks}>
                              {(hunk) => {
                                const start = hunk.newStart || hunk.oldStart || 1;
                                const end =
                                  start + Math.max(0, (hunk.newLines || hunk.oldLines || 1) - 1);
                                return (
                                  <div class="ura-git-hunk-bar" data-diff-hunk={hunk.hunkId}>
                                    <span class="ura-diff-hunk-header">{hunk.header}</span>
                                    <DiffHunkActions
                                      filePath={path()}
                                      startLine={start}
                                      endLine={end}
                                      disabled={props.busy}
                                      onRevert={
                                        props.onRevertHunk
                                          ? () => {
                                              void props.onRevertHunk?.(path(), hunk.patch);
                                            }
                                          : undefined
                                      }
                                      onAskFix={props.onAskFix}
                                    />
                                  </div>
                                );
                              }}
                            </For>
                          </div>
                        </Show>

                        <PierreFileDiffHost
                          file={file}
                          viewMode={viewMode()}
                          comments={commentsForFile(path())}
                          onGutterClick={openDraftForLine}
                          onRemoveComment={removeComment}
                          reviewNoteLabel={t('diff.walkthrough.reviewNote')}
                          removeLabel={t('diff.walkthrough.removeComment')}
                        />

                        <Show
                          when={(() => {
                            const current = draftAnchor();
                            return current?.filePath === path() ? current : null;
                          })()}
                        >
                          {(anchor) => (
                            <div class="ura-diff-draft-wrap" data-diff-draft-composer="true">
                              <div class="ura-diff-note-surface">
                                <div class="ura-diff-note-top">
                                  <span class="ura-diff-note-meta">
                                    {t('diff.walkthrough.addNoteTitle', {
                                      line: String(anchor().lineNumber),
                                    })}
                                  </span>
                                </div>
                                <Input
                                  label={t('diff.walkthrough.reviewNote')}
                                  placeholder={t('diff.walkthrough.commentPlaceholder')}
                                  value={draftBody()}
                                  error={draftError() ?? undefined}
                                  onInput={(value) => {
                                    setDraftBody(value);
                                    if (draftError()) setDraftError(null);
                                  }}
                                />
                                <div class="ura-diff-draft-actions">
                                  <PillButton
                                    variant="ghost"
                                    size="xs"
                                    onClick={() => {
                                      setDraftAnchor(null);
                                      setDraftBody('');
                                      setDraftError(null);
                                    }}
                                  >
                                    <span>{t('diff.walkthrough.cancelComment')}</span>
                                  </PillButton>
                                  <PillButton
                                    variant="primary"
                                    size="xs"
                                    disabled={!draftBody().trim()}
                                    onClick={commitDraftComment}
                                  >
                                    <span>{t('diff.walkthrough.addComment')}</span>
                                  </PillButton>
                                </div>
                              </div>
                            </div>
                          )}
                        </Show>
                      </div>
                    </article>
                  );
                }}
              </For>
            </div>
          </Show>

          <DiffCommentBar
            comments={toDiffLineComments(comments())}
            busy={props.busy}
            onSend={handleSendBatch}
            onClear={() => {
              setComments([]);
            }}
          />
        </div>
      </SmartScrollArea>
    </div>
  );
}
