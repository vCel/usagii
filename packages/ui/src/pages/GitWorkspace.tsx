import type { JSX } from '@solidjs/web';
import type { GitDiffFile, GitDiffHunk, GitDiffLine } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Button, Input, SegmentedControl, Select } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import { DiffHunkActions } from '../features/diff/DiffHunkActions';
import type { WorkspaceSession } from '../lib/workspace-session';
import { IconButton } from '../primitives/controls/IconButton';
import { SmartScrollArea } from '../primitives/controls/SmartScrollArea';
import { CommitGraph, type CommitGraphItem } from '../primitives/display';
import {
  ChevronRight,
  Columns2,
  GitBranch,
  GitCommitHorizontal,
  History,
  RefreshCw,
  Terminal,
  X,
} from '../primitives/icon';

const INITIAL_FILE_BATCH = 12;
const INITIAL_HUNK_BATCH = 6;
const INITIAL_COMMIT_BATCH = 20;
const INITIAL_BLAME_BATCH = 120;

function formatRelativeCommitTime(dateIso: string): string {
  const ms = Date.parse(dateIso);
  if (!Number.isFinite(ms)) return dateIso.slice(0, 10);
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return dateIso.slice(0, 10);
}

function splitDiffPath(filePath: string): { readonly base: string; readonly dir: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx === -1) return { base: filePath, dir: '' };
  return { base: filePath.slice(idx + 1), dir: filePath.slice(0, idx + 1) };
}

export interface GitWorkspaceProps {
  readonly session: WorkspaceSession;
  /** Which focused Git section to render (`'changes'` or `'history'`). Defaults to `'changes'`. */
  readonly section?: 'changes' | 'history';
  readonly onAskDiffReference?: (reference: string) => void;
  readonly onOpenHistory?: () => void;
  readonly onOpenChanges?: () => void;
}

function buildSplitRows(
  lines: readonly GitDiffLine[],
): Array<{ readonly left: GitDiffLine | null; readonly right: GitDiffLine | null }> {
  const rows: Array<{ readonly left: GitDiffLine | null; readonly right: GitDiffLine | null }> = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (!cur) break;
    if (cur.kind === 'context') {
      rows.push({ left: cur, right: cur });
      i += 1;
      continue;
    }
    const dels: GitDiffLine[] = [];
    const adds: GitDiffLine[] = [];
    while (i < lines.length && lines[i]?.kind === 'del') {
      const item = lines[i];
      if (item) dels.push(item);
      i += 1;
    }
    while (i < lines.length && lines[i]?.kind === 'add') {
      const item = lines[i];
      if (item) adds.push(item);
      i += 1;
    }
    const count = Math.max(dels.length, adds.length);
    for (let j = 0; j < count; j += 1) {
      rows.push({ left: dels[j] ?? null, right: adds[j] ?? null });
    }
  }
  return rows;
}

function diffLineClass(line: GitDiffLine | null): string {
  if (!line) return 'text-fg-muted';
  if (line.kind === 'add') return 'bg-status-success-bg text-status-success-fg';
  if (line.kind === 'del') return 'bg-safety-error-bg text-safety-error-fg';
  return 'text-fg-primary';
}

function formatDiffLine(line: GitDiffLine | null): string {
  if (!line) return ' ';
  const prefix = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
  const num = line.kind === 'del' ? (line.oldLine ?? '') : (line.newLine ?? line.oldLine ?? '');
  return `${String(num)} ${prefix} ${line.text}`;
}

export function GitWorkspace(props: GitWorkspaceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const section = () => props.section ?? 'changes';

  const [commitMessage, setCommitMessage] = createSignal('');
  const [terminalOpen, setTerminalOpen] = createSignal(false);
  const [terminalInput, setTerminalInput] = createSignal('');
  const [fileLimit, setFileLimit] = createSignal(INITIAL_FILE_BATCH);
  const [expandedFiles, setExpandedFiles] = createSignal<Readonly<Record<string, boolean>>>({});
  const [hunkLimits, setHunkLimits] = createSignal<Readonly<Record<string, number>>>({});
  const [commitQuery, setCommitQuery] = createSignal('');
  const [commitLimit, setCommitLimit] = createSignal(INITIAL_COMMIT_BATCH);
  const [blameLimit, setBlameLimit] = createSignal(INITIAL_BLAME_BATCH);
  const [sentinelEl, setSentinelEl] = createSignal<HTMLDivElement>();

  // Reset pagination when switching repo/worktree or staged/unstaged mode.
  createEffect(
    () => [props.session.activeWorktreePath(), props.session.diffStaged()],
    () => {
      setFileLimit(INITIAL_FILE_BATCH);
      setExpandedFiles({});
      setHunkLimits({});
    },
  );

  // Auto-load next lazy batch of diff files when sentinel scrolls into view.
  createEffect(
    () => {
      const el = sentinelEl();
      if (!el || typeof IntersectionObserver !== 'function') return null;
      const total = props.session.diffFiles().length;
      if (fileLimit() >= total) return null;
      // A fresh object re-observes after every batch so a still-visible sentinel loads the next one.
      return { el };
    },
    (target) => {
      if (!target) return;
      const el = target.el;
      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setFileLimit((prev) =>
              Math.min(props.session.diffFiles().length, prev + INITIAL_FILE_BATCH),
            );
          }
        },
        { rootMargin: '160px' },
      );
      io.observe(el);
      return () => io.disconnect();
    },
  );

  // Ensure commit history is loaded when viewing the History & Blame section.
  createEffect(
    () => {
      if (section() !== 'history') return false;
      const path = props.session.activeWorktreePath();
      if (!path) return false;
      return props.session.commits().length === 0;
    },
    (needsLog) => {
      if (needsLog) void props.session.loadLog();
    },
  );

  const activeProject = createMemo(() => {
    const pid = props.session.activeProjectId();
    return props.session.projects().find((p) => p.projectId === pid) ?? null;
  });

  const totalAdded = createMemo(() =>
    props.session.diffFiles().reduce((sum, f) => sum + f.addedCount, 0),
  );
  const totalRemoved = createMemo(() =>
    props.session.diffFiles().reduce((sum, f) => sum + f.removedCount, 0),
  );

  const visibleDiffFiles = createMemo(() => props.session.diffFiles().slice(0, fileLimit()));

  const isFileExpanded = (file: GitDiffFile, index: number): boolean => {
    const explicit = expandedFiles()[file.newPath];
    if (explicit !== undefined) return explicit;
    return index === 0 && file.hunks.length <= 4;
  };

  const toggleFileExpanded = (file: GitDiffFile, index: number): void => {
    const next = !isFileExpanded(file, index);
    setExpandedFiles((prev) => ({ ...prev, [file.newPath]: next }));
  };

  const collapseAllFiles = (): void => {
    const next: Record<string, boolean> = {};
    for (const file of props.session.diffFiles()) {
      next[file.newPath] = false;
    }
    setExpandedFiles(next);
  };

  const filteredCommits = createMemo(() => {
    const q = commitQuery().trim().toLowerCase();
    const list = props.session.commits();
    if (!q) return list;
    return list.filter(
      (c) =>
        c.subject.toLowerCase().includes(q) ||
        c.shortOid.toLowerCase().includes(q) ||
        c.author.toLowerCase().includes(q),
    );
  });

  const historyGraphItems = createMemo((): readonly CommitGraphItem[] => {
    const commits = filteredCommits().slice(0, commitLimit());
    const baseBranch = activeProject()?.defaultBranch ?? 'main';
    const currentBranch = props.session.gitStatus()?.branch ?? '';
    const onWorktree = Boolean(currentBranch && currentBranch !== baseBranch);
    const baseIdx = onWorktree ? commits.findIndex((c) => c.refs?.includes(baseBranch)) : -1;

    const mapped: CommitGraphItem[] = commits.map((commit, idx) => ({
      id: commit.oid,
      shortId: commit.shortOid,
      title: commit.subject,
      author: commit.author,
      timeLabel: formatRelativeCommitTime(commit.dateIso),
      parents: commit.parents,
      refs: commit.refs,
      laneHint: baseIdx > 0 && idx < baseIdx ? 1 : undefined,
    }));

    const headOid = props.session.gitStatus()?.headOid ?? commits[0]?.oid;
    if (onWorktree && headOid && mapped.length > 0 && !commitQuery().trim()) {
      if (props.session.diffFiles().length > 0 || baseIdx <= 0) {
        mapped.unshift({
          id: `wt:${currentBranch}`,
          shortId: 'wt',
          title:
            props.session.diffFiles().length > 0
              ? t('git.history.worktreeModified', {
                  count: props.session.diffFiles().length,
                  added: totalAdded(),
                  removed: totalRemoved(),
                })
              : currentBranch,
          author: '',
          timeLabel: t('git.history.live'),
          parents: [headOid],
          refs: [currentBranch],
          laneHint: 1,
        });
      }
    }
    return mapped;
  });

  const renderHunk = (filePath: string, hunk: GitDiffHunk): JSX.Element => (
    <div data-diff-hunk={hunk.hunkId} class="ura-git-hunk-block">
      <div class="ura-git-hunk-bar">
        <span class="font-code text-caption text-fg-secondary truncate">{hunk.header}</span>
        <div class="flex items-center gap-1.5 shrink-0">
          <DiffHunkActions
            filePath={filePath}
            startLine={hunk.newStart || hunk.oldStart || 1}
            endLine={
              (hunk.newStart || hunk.oldStart || 1) +
              Math.max(0, (hunk.newLines || hunk.oldLines || 1) - 1)
            }
            onRevert={() => {
              void props.session.applyHunk('revert_hunk', filePath, hunk.patch);
            }}
            onAskFix={props.onAskDiffReference}
          />
          <Button
            size="xs"
            variant="secondary"
            onClick={() => {
              void props.session.applyHunk(
                props.session.diffStaged() ? 'unstage_hunk' : 'stage_hunk',
                filePath,
                hunk.patch,
              );
            }}
          >
            {props.session.diffStaged() ? t('git.changes.unstageHunk') : t('git.changes.stageHunk')}
          </Button>
        </div>
      </div>

      <Show
        when={props.session.diffLayout() === 'split'}
        fallback={
          <div class="flex flex-col font-code text-code overflow-x-auto py-1">
            <For each={hunk.lines}>
              {(line) => (
                <div class={`px-2.5 whitespace-pre-wrap break-words ${diffLineClass(line)}`}>
                  {formatDiffLine(line)}
                </div>
              )}
            </For>
          </div>
        }
      >
        <div data-diff-split="true" class="flex flex-col font-code text-code overflow-x-auto py-1">
          <For each={buildSplitRows(hunk.lines)}>
            {(pair) => (
              <div class="flex flex-row gap-2">
                <div
                  class={`flex-1 min-w-0 px-2 whitespace-pre-wrap break-words ${diffLineClass(pair.left)}`}
                >
                  {formatDiffLine(pair.left)}
                </div>
                <div
                  class={`flex-1 min-w-0 px-2 whitespace-pre-wrap break-words ${diffLineClass(pair.right)}`}
                >
                  {formatDiffLine(pair.right)}
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );

  return (
    <div
      data-git-section={section()}
      class="flex-1 min-w-0 min-h-0 flex flex-col bg-bg-canvas overflow-hidden"
    >
      <header class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 ura-divider-b bg-bg-surface shrink-0">
        <div class="flex flex-wrap items-center gap-2 min-w-0">
          <Show
            when={section() === 'history'}
            fallback={
              <GitBranch
                class="stroke-icon w-4 h-4 text-fg-secondary shrink-0"
                aria-hidden="true"
              />
            }
          >
            <History class="stroke-icon w-4 h-4 text-fg-secondary shrink-0" aria-hidden="true" />
          </Show>
          <h1 class="m-0 font-ui font-heading text-caption text-fg-primary">
            {section() === 'history' ? t('git.tabs.history') : t('git.workspace.heading')}
          </h1>
          <Show when={props.session.gitStatus()?.branch}>
            {(branch) => <span class="ura-git-branch-pill font-code">{branch()}</span>}
          </Show>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <Show when={props.session.projects().length > 1}>
            <Select<string>
              id={`git-project-select-${section()}`}
              label={t('git.project.selectLabel')}
              hideLabel
              compact
              value={props.session.activeProjectId() ?? ''}
              options={props.session.projects().map((p) => ({
                value: p.projectId,
                label: `${p.name} (${p.envKind})`,
              }))}
              onChange={(pid) => {
                void props.session.selectProject(pid);
              }}
            />
          </Show>

          <Show when={(props.session.gitStatus()?.worktrees.length ?? 0) > 1}>
            <Select<string>
              id={`git-worktree-select-${section()}`}
              label={t('git.worktree.label')}
              hideLabel
              compact
              value={props.session.activeWorktreePath() ?? ''}
              options={(props.session.gitStatus()?.worktrees ?? []).map((wt) => ({
                value: wt.path,
                label: wt.branch || wt.path,
              }))}
              onChange={(path) => {
                void props.session.selectWorktree(path);
              }}
            />
          </Show>

          <Show when={section() === 'changes' && props.onOpenHistory}>
            {(openHistory) => (
              <Button size="xs" variant="ghost" onClick={() => openHistory()()}>
                <History class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('git.tabs.history')}</span>
              </Button>
            )}
          </Show>

          <Show when={section() === 'history' && props.onOpenChanges}>
            {(openChanges) => (
              <Button size="xs" variant="ghost" onClick={() => openChanges()()}>
                <GitBranch class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('git.tabs.changes')}</span>
              </Button>
            )}
          </Show>

          <IconButton
            ariaLabel={t('git.refresh')}
            size="xs"
            radius="row"
            icon={<RefreshCw class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            onClick={() => {
              void props.session.refreshGit();
              if (section() === 'history') void props.session.loadLog();
            }}
          />

          <IconButton
            ariaLabel={t('git.terminal.toggle')}
            size="xs"
            radius="row"
            active={terminalOpen()}
            icon={<Terminal class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
            onClick={() => setTerminalOpen((prev) => !prev)}
          />
        </div>
      </header>

      <Show when={props.session.errorCode()}>
        {(code) => (
          <div
            role="alert"
            class="px-3 py-2 bg-safety-error-bg ura-divider-b text-caption text-safety-error-fg shrink-0"
          >
            {t('git.error.generic', { code: code() })}
          </div>
        )}
      </Show>

      <Show
        when={props.session.activeWorktreePath()}
        fallback={
          <div class="p-4">
            <div class="rounded-card border border-solid border-border-subtle bg-bg-elevated p-4 text-body text-fg-muted">
              {t('git.project.empty')}
            </div>
          </div>
        }
      >
        <Show
          when={section() === 'history'}
          fallback={
            <div class="flex-1 min-h-0 flex flex-col">
              <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 ura-divider-b bg-bg-surface shrink-0">
                <SegmentedControl<'unstaged' | 'staged'>
                  ariaLabel={t('git.tabs.changes')}
                  value={props.session.diffStaged() ? 'staged' : 'unstaged'}
                  options={[
                    { value: 'unstaged', label: t('git.changes.unstaged') },
                    { value: 'staged', label: t('git.changes.staged') },
                  ]}
                  onChange={(v) => {
                    void props.session.setDiffStaged(v === 'staged');
                  }}
                />
                <div class="flex flex-wrap items-center gap-2">
                  <Show when={props.session.diffFiles().length > 0}>
                    <span class="font-code text-caption inline-flex items-center gap-1.5">
                      <span class="text-status-success-fg">{`+${totalAdded()}`}</span>
                      <span class="text-safety-error-fg">{`-${totalRemoved()}`}</span>
                    </span>
                  </Show>
                  <SegmentedControl<'unified' | 'split'>
                    ariaLabel={t('git.changes.unified')}
                    value={props.session.diffLayout()}
                    options={[
                      { value: 'unified', label: t('git.changes.unified') },
                      {
                        value: 'split',
                        label: (
                          <span class="inline-flex items-center gap-1">
                            <Columns2 class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            <span>{t('git.changes.split')}</span>
                          </span>
                        ),
                      },
                    ]}
                    onChange={(v) => props.session.setDiffLayout(v)}
                  />
                  <Show when={props.session.diffFiles().length > 1}>
                    <Button size="xs" variant="ghost" onClick={collapseAllFiles}>
                      Collapse all
                    </Button>
                  </Show>
                </div>
              </div>

              <Show when={props.session.staleWarning()}>
                <div
                  role="status"
                  class="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-card border border-solid border-safety-warning-border bg-safety-warning-bg px-3 py-2 text-caption text-safety-warning-fg shrink-0"
                >
                  <span>{t('git.changes.staleWarning')}</span>
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      void props.session.refreshGit();
                    }}
                  >
                    {t('git.refresh')}
                  </Button>
                </div>
              </Show>

              <SmartScrollArea
                class="flex-1 min-h-0"
                viewportClass="p-3"
                watch={() => `${props.session.diffFiles().length}:${fileLimit()}`}
              >
                <Show
                  when={visibleDiffFiles().length > 0}
                  fallback={<p class="m-0 text-caption text-fg-muted">{t('git.changes.empty')}</p>}
                >
                  <div class="flex flex-col gap-2">
                    <For each={visibleDiffFiles()}>
                      {(file, index) => {
                        const parts = splitDiffPath(file.newPath);
                        const expanded = () => isFileExpanded(file, index());
                        const hunkCap = () => hunkLimits()[file.newPath] ?? INITIAL_HUNK_BATCH;
                        return (
                          <div data-diff-file={file.newPath} class="ura-git-diff-card">
                            <div class="ura-git-diff-head">
                              <button
                                type="button"
                                aria-expanded={expanded() ? 'true' : 'false'}
                                onClick={() => toggleFileExpanded(file, index())}
                                class="ura-git-diff-toggle"
                              >
                                <ChevronRight
                                  class="ura-chevron ura-ctx-diff-chev stroke-icon shrink-0"
                                  data-open={expanded() ? 'true' : 'false'}
                                  aria-hidden="true"
                                />
                                <span
                                  class="font-code ura-ctx-diff-name-wrap min-w-0 flex-1"
                                  data-base={parts.base}
                                  data-dir={parts.dir || undefined}
                                >
                                  <span class="sr-only">{file.newPath}</span>
                                </span>
                                <Show when={file.hunks.length > 1}>
                                  <span class="font-code ura-ctx-diff-hunk-badge">
                                    {`${file.hunks.length} hunks`}
                                  </span>
                                </Show>
                              </button>
                              <div class="flex items-center gap-2 shrink-0">
                                <span class="font-code text-caption inline-flex items-center gap-1.5">
                                  <span class="text-status-success-fg">{`+${file.addedCount}`}</span>
                                  <span class="text-safety-error-fg">{`-${file.removedCount}`}</span>
                                </span>
                                <Button
                                  size="xs"
                                  variant="secondary"
                                  onClick={() => {
                                    void props.session.applyHunk(
                                      props.session.diffStaged() ? 'unstage_file' : 'stage_file',
                                      file.newPath,
                                    );
                                  }}
                                >
                                  {props.session.diffStaged()
                                    ? t('git.changes.unstageFile')
                                    : t('git.changes.stageFile')}
                                </Button>
                              </div>
                            </div>

                            {/* Lazy hunk mount: zero hunk DOM nodes created until expanded */}
                            <Show when={expanded()}>
                              <div class="ura-git-diff-body">
                                <For each={file.hunks.slice(0, hunkCap())}>
                                  {(hunk) => renderHunk(file.newPath, hunk)}
                                </For>
                                <Show when={file.hunks.length > hunkCap()}>
                                  <div class="ura-git-lazy-bar">
                                    <span>{`Showing ${hunkCap()} of ${file.hunks.length} hunks`}</span>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onClick={() =>
                                        setHunkLimits((prev) => ({
                                          ...prev,
                                          [file.newPath]: file.hunks.length,
                                        }))
                                      }
                                    >
                                      {`Show ${file.hunks.length - hunkCap()} more hunks`}
                                    </Button>
                                  </div>
                                </Show>
                              </div>
                            </Show>
                          </div>
                        );
                      }}
                    </For>

                    <Show when={props.session.diffFiles().length > visibleDiffFiles().length}>
                      <div ref={setSentinelEl} class="ura-git-lazy-bar">
                        <span>
                          {t('git.changes.showingFiles', {
                            shown: visibleDiffFiles().length,
                            total: props.session.diffFiles().length,
                          })}
                        </span>
                        <Button
                          size="xs"
                          variant="secondary"
                          onClick={() =>
                            setFileLimit((prev) =>
                              Math.min(props.session.diffFiles().length, prev + INITIAL_FILE_BATCH),
                            )
                          }
                        >
                          {t('git.changes.loadMore', {
                            count: Math.min(
                              INITIAL_FILE_BATCH,
                              props.session.diffFiles().length - visibleDiffFiles().length,
                            ),
                          })}
                        </Button>
                      </div>
                    </Show>
                  </div>
                </Show>
              </SmartScrollArea>

              <div class="flex items-end gap-2 px-3 py-2 ura-divider-t bg-bg-surface shrink-0">
                <div class="flex-1 min-w-0">
                  <Input
                    id="git-commit-message"
                    label={t('git.changes.commitLabel')}
                    hideLabel
                    value={commitMessage()}
                    placeholder={t('git.changes.commitPlaceholder')}
                    onInput={setCommitMessage}
                  />
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!commitMessage().trim()}
                  onClick={() => {
                    const msg = commitMessage().trim();
                    if (!msg) return;
                    void props.session.commit(msg).then((ok) => {
                      if (ok) setCommitMessage('');
                    });
                  }}
                >
                  <GitCommitHorizontal
                    class="stroke-icon w-3.5 h-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{t('git.changes.commitAction')}</span>
                </Button>
              </div>
            </div>
          }
        >
          {/* Separate History & Blame Section */}
          <div class="flex-1 min-h-0 flex flex-col">
            <div class="flex items-center gap-2 px-3 py-2 ura-divider-b bg-bg-surface shrink-0">
              <div class="flex-1 min-w-0">
                <Input
                  id="git-history-filter"
                  label={t('git.tabs.history')}
                  hideLabel
                  value={commitQuery()}
                  placeholder={t('git.history.filterPlaceholder')}
                  onInput={(val) => {
                    setCommitQuery(val);
                    setCommitLimit(INITIAL_COMMIT_BATCH);
                  }}
                />
              </div>
              <span class="font-code text-caption text-fg-muted shrink-0">
                {t('git.history.commitCount', { count: filteredCommits().length })}
              </span>
            </div>

            <SmartScrollArea
              class="flex-1 min-h-0"
              viewportClass="p-3"
              watch={() => `${historyGraphItems().length}:${props.session.blameLines().length}`}
            >
              <div class="flex flex-col gap-3">
                <Show
                  when={historyGraphItems().length > 0}
                  fallback={<p class="m-0 text-caption text-fg-muted">{t('git.history.empty')}</p>}
                >
                  <CommitGraph
                    title={props.session.gitStatus()?.branch ?? t('git.tabs.history')}
                    items={historyGraphItems()}
                  />
                  <Show when={filteredCommits().length > commitLimit()}>
                    <div class="ura-git-lazy-bar">
                      <span>
                        {t('git.history.showingCommits', {
                          shown: commitLimit(),
                          total: filteredCommits().length,
                        })}
                      </span>
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => setCommitLimit((prev) => prev + INITIAL_COMMIT_BATCH)}
                      >
                        {t('git.history.loadOlderCommits', {
                          count: Math.min(
                            INITIAL_COMMIT_BATCH,
                            filteredCommits().length - commitLimit(),
                          ),
                        })}
                      </Button>
                    </div>
                  </Show>
                </Show>

                <Show when={props.session.blameFile()}>
                  {(file) => (
                    <div class="flex flex-col rounded-card border border-solid border-border-subtle bg-bg-elevated overflow-hidden">
                      <div class="flex items-center justify-between gap-2 px-3 py-2 ura-divider-b bg-bg-surface">
                        <span class="font-heading text-caption text-fg-primary truncate">
                          {t('git.blame.heading', { file: file() })}
                        </span>
                        <span class="font-code text-caption text-fg-muted shrink-0">
                          {t('git.blame.lineCount', { count: props.session.blameLines().length })}
                        </span>
                      </div>
                      <div class="flex flex-col font-code text-code overflow-x-auto py-1">
                        <For each={props.session.blameLines().slice(0, blameLimit())}>
                          {(bl) => (
                            <div class="px-3 py-1 whitespace-pre-wrap break-words text-fg-primary">
                              {`${bl.lineNumber} [${bl.oid.slice(0, 7)} ${bl.author}] ${bl.text}`}
                            </div>
                          )}
                        </For>
                      </div>
                      <Show when={props.session.blameLines().length > blameLimit()}>
                        <div class="ura-git-lazy-bar">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setBlameLimit((prev) => prev + INITIAL_BLAME_BATCH)}
                          >
                            {t('git.blame.showMoreLines', {
                              count: Math.min(
                                INITIAL_BLAME_BATCH,
                                props.session.blameLines().length - blameLimit(),
                              ),
                            })}
                          </Button>
                        </div>
                      </Show>
                    </div>
                  )}
                </Show>
              </div>
            </SmartScrollArea>
          </div>
        </Show>
      </Show>

      <Show when={terminalOpen()}>
        <section
          aria-label={t('git.terminal.toggle')}
          class="ura-divider-t bg-bg-surface p-3 flex flex-col gap-2 shrink-0"
        >
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-2">
              <Terminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
              <span class="font-heading text-caption text-fg-primary">
                {t('git.terminal.toggle')}
              </span>
              <Show when={props.session.terminalExited()}>
                <Badge tone="warning">{t('git.terminal.exited')}</Badge>
              </Show>
            </div>
            <div class="flex items-center gap-2">
              <Show
                when={props.session.terminalId()}
                fallback={
                  <Button
                    size="xs"
                    variant="primary"
                    disabled={!props.session.activeWorktreePath()}
                    onClick={() => {
                      void props.session.openTerminal();
                    }}
                  >
                    <span>{t('git.terminal.open')}</span>
                  </Button>
                }
              >
                <Button
                  size="xs"
                  variant="destructive"
                  onClick={() => {
                    void props.session.closeTerminal();
                  }}
                >
                  <X class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('git.terminal.close')}</span>
                </Button>
              </Show>
            </div>
          </div>

          <Show when={props.session.terminalId()}>
            <pre
              data-terminal-output="true"
              class="m-0 rounded-panel border border-solid border-border-subtle bg-bg-elevated p-2 font-code text-code text-fg-primary whitespace-pre-wrap break-words overflow-y-auto scrollbar-ura"
            >
              {props.session.terminalOutput()}
            </pre>
            <div class="flex items-end gap-2">
              <div class="flex-1 min-w-0">
                <Input
                  id="git-terminal-input"
                  label={t('git.terminal.inputLabel')}
                  value={terminalInput()}
                  placeholder={t('git.terminal.inputPlaceholder')}
                  onInput={setTerminalInput}
                />
              </div>
              <Button
                size="sm"
                variant="primary"
                disabled={!terminalInput().trim()}
                onClick={() => {
                  const cmd = `${terminalInput()}\r\n`;
                  void props.session.sendTerminalInput(cmd).then(() => setTerminalInput(''));
                }}
              >
                {t('git.terminal.send')}
              </Button>
            </div>
          </Show>
        </section>
      </Show>
    </div>
  );
}
