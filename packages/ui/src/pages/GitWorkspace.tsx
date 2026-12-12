import type { JSX } from '@solidjs/web';
import type { GitDiffFile, GitDiffHunk, GitDiffLine } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Button, Input, SegmentedControl, Select } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import { formatHunkReference } from '../features/diff/DiffHunkActions';
import type { CatalogKey } from '../i18n/types';
import type { WorkspaceSession } from '../lib/workspace-session';
import { IconButton } from '../primitives/controls/IconButton';
import { SmartScrollArea } from '../primitives/controls/SmartScrollArea';
import { SplitMenuButton } from '../primitives/controls/SplitMenuButton';
import { CommitGraph, type CommitGraphItem, EmptyState } from '../primitives/display';
import {
  Archive,
  ArchiveArrowUp,
  ArrowDataTransferVertical,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Columns2,
  Download,
  Ellipsis,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  History,
  MessageSquare,
  Minus,
  Paperclip,
  Plus,
  RefreshCw,
  RotateCcw,
  Rows2,
  Search,
  Terminal,
  TextWrap,
  Trash2,
  X,
} from '../primitives/icon';
import { Collapse } from '../primitives/motion/Collapse';
import { GlassPopover } from '../primitives/overlay/GlassPopover';
import { toast } from '../primitives/overlay/GlassToastHost';

const INITIAL_FILE_BATCH = 12;
const INITIAL_HUNK_BATCH = 6;
const INITIAL_COMMIT_BATCH = 20;
const INITIAL_BLAME_BATCH = 120;

type CommitMode = 'commit' | 'commit_push' | 'commit_sync';

interface LineCommentTarget {
  readonly key: string;
  readonly filePath: string;
  readonly base: string;
  readonly lineNum: number;
  readonly anchorEl: HTMLElement;
}

const COMMIT_MODE_LABEL_KEYS: Readonly<Record<CommitMode, CatalogKey>> = {
  commit: 'git.commit.mode.commit',
  commit_push: 'git.commit.mode.commitPush',
  commit_sync: 'git.commit.mode.commitSync',
};

const CODE_TOKEN_RE =
  /(\/\/[^\n]*|'[^']*'|`[^`]*`|"[^"]*"|\b(?:const|let|var|if|else|for|of|in|while|return|export|import|from|class|async|await|function|readonly|interface|type|void|true|false|null|undefined|new|try|catch|throw|switch|case|break)\b|\b[A-Z][A-Za-z0-9_]*\b|\b\d[\d_]*\b)/g;

function highlightCodeTokens(raw: string): JSX.Element {
  if (!raw) return ' ';
  const nodes: JSX.Element[] = [];
  let last = 0;
  for (const match of raw.matchAll(CODE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) nodes.push(raw.slice(last, idx));
    const tok = match[0];
    let cls = 'ura-tok-keyword';
    if (tok.startsWith('//')) cls = 'ura-tok-comment';
    else if (tok[0] === "'" || tok[0] === '`' || tok[0] === '"') cls = 'ura-tok-string';
    else if (/^\d/.test(tok)) cls = 'ura-tok-number';
    else if (/^[A-Z]/.test(tok)) cls = 'ura-tok-type';
    nodes.push(<span class={cls}>{tok}</span>);
    last = idx + tok.length;
  }
  if (last < raw.length) nodes.push(raw.slice(last));
  return nodes.length > 0 ? nodes : ' ';
}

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

function getFileExtBadge(filePath: string): { readonly label: string; readonly group: string } {
  const dot = filePath.lastIndexOf('.');
  const ext = dot === -1 ? '' : filePath.slice(dot + 1).toLowerCase();
  if (ext === 'ts' || ext === 'tsx' || ext === 'js' || ext === 'jsx' || ext === 'mjs') {
    return { label: ext.toUpperCase(), group: 'ts' };
  }
  if (ext === 'css' || ext === 'scss') return { label: ext.toUpperCase(), group: 'style' };
  if (ext === 'json' || ext === 'toml' || ext === 'yaml' || ext === 'yml') {
    return { label: ext.slice(0, 4).toUpperCase(), group: 'data' };
  }
  if (ext === 'rs') return { label: 'RS', group: 'rust' };
  if (ext === 'md' || ext === 'txt') return { label: ext.toUpperCase(), group: 'doc' };
  return { label: (ext || 'FILE').slice(0, 4).toUpperCase(), group: 'other' };
}

function formatBlockRange(hunk: GitDiffHunk): { readonly range: string; readonly context: string } {
  const start = hunk.newStart || hunk.oldStart || 1;
  const count = Math.max(1, hunk.newLines || hunk.oldLines || 1);
  const end = start + count - 1;
  const ctxMatch = /^@@[^@]*@@\s*(.*)$/.exec(hunk.header);
  return {
    range: end > start ? `L${start}–${end}` : `L${start}`,
    context: ctxMatch?.[1]?.trim() ?? '',
  };
}

function truncateMiddle(text: string, maxLen = 88): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const head = Math.ceil((maxLen - 1) * 0.52);
  const tail = Math.floor((maxLen - 1) * 0.48);
  return `${clean.slice(0, head).trimEnd()}…${clean.slice(clean.length - tail).trimStart()}`;
}

export interface GitWorkspaceProps {
  readonly session: WorkspaceSession;
  /** Which focused Git section to render (`'changes'` or `'history'`). Defaults to `'changes'`. */
  readonly section?: 'changes' | 'history';
  readonly onAskDiffReference?: (reference: string) => void;
  readonly onOpenFilePreview?: (relPath: string) => void;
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

export function GitWorkspace(props: GitWorkspaceProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const section = () => props.section ?? 'changes';

  // Changes state
  const [commitMessage, setCommitMessage] = createSignal('');
  const [commitMode, setCommitMode] = createSignal<CommitMode>('commit');
  const [commitBusy, setCommitBusy] = createSignal(false);
  const [wrapLines, setWrapLines] = createSignal(true);
  const [scrolled, setScrolled] = createSignal(false);

  // Popover states
  const [overflowOpen, setOverflowOpen] = createSignal(false);
  const [syncOpen, setSyncOpen] = createSignal(false);
  const [branchOpen, setBranchOpen] = createSignal(false);
  const [commitOpen, setCommitOpen] = createSignal(false);
  const [branchQuery, setBranchQuery] = createSignal('');
  const [creatingBranch, setCreatingBranch] = createSignal(false);
  const [newBranchName, setNewBranchName] = createSignal('');
  const [recentBranches, setRecentBranches] = createSignal<readonly string[]>([]);

  // Anchor refs for GlassPopover
  const [overflowAnchor, setOverflowAnchor] = createSignal<HTMLElement>();
  const [syncAnchor, setSyncAnchor] = createSignal<HTMLElement>();
  const [branchAnchor, setBranchAnchor] = createSignal<HTMLElement>();
  const [commitAnchor, setCommitAnchor] = createSignal<HTMLElement>();

  // Floating per-line comments + compact hover preview
  const [lineComments, setLineComments] = createSignal<Readonly<Record<string, string>>>({});
  const [activeComment, setActiveComment] = createSignal<LineCommentTarget | null>(null);
  const [commentDraft, setCommentDraft] = createSignal('');
  const [hoverPreview, setHoverPreview] = createSignal<{
    readonly lineNum: number;
    readonly text: string;
    readonly anchorEl: HTMLElement;
  } | null>(null);

  // File & hunk lazy pagination (all files collapsed by default)
  const [fileLimit, setFileLimit] = createSignal(INITIAL_FILE_BATCH);
  const [expandedFiles, setExpandedFiles] = createSignal<Readonly<Record<string, boolean>>>({});
  const [hunkLimits, setHunkLimits] = createSignal<Readonly<Record<string, number>>>({});
  const [sentinelEl, setSentinelEl] = createSignal<HTMLDivElement>();

  // History & terminal state (preserved)
  const [terminalOpen, setTerminalOpen] = createSignal(false);
  const [terminalInput, setTerminalInput] = createSignal('');
  const [commitQuery, setCommitQuery] = createSignal('');
  const [commitLimit, setCommitLimit] = createSignal(INITIAL_COMMIT_BATCH);
  const [blameLimit, setBlameLimit] = createSignal(INITIAL_BLAME_BATCH);

  // Reset pagination, collapsed state & saved comments when switching repo, worktree, branch, or staged scope.
  createEffect(
    () => [
      props.session.activeProjectId(),
      props.session.activeWorktreePath(),
      props.session.gitStatus()?.branch ?? null,
      props.session.diffStaged(),
    ],
    () => {
      setFileLimit(INITIAL_FILE_BATCH);
      setExpandedFiles({});
      setHunkLimits({});
      setLineComments({});
      setActiveComment(null);
      setHoverPreview(null);
    },
  );

  // Reload file details for cards that remain open after a refresh invalidates `diffFileDetails`.
  createEffect(
    () =>
      [
        props.session.diffFiles(),
        props.session.diffFileDetails(),
        props.session.loadingDiffFiles(),
        props.session.failedDiffFiles?.() ?? {},
        expandedFiles(),
      ] as const,
    ([files, details, loading, failed, expanded]) => {
      for (const file of files) {
        if (!expanded[file.newPath]) continue;
        if (file.hunks.length > 0) continue;
        if (Object.hasOwn(details, file.newPath)) continue;
        if (Object.hasOwn(loading, file.newPath)) continue;
        if (Object.hasOwn(failed, file.newPath)) continue;
        void props.session.loadFileDiff(file.newPath, file.oldPath);
      }
    },
  );

  // Auto-load next lazy batch of diff files when sentinel scrolls into view.
  createEffect(
    () => {
      const el = sentinelEl();
      if (!el || typeof IntersectionObserver !== 'function') return null;
      const total = props.session.diffFiles().length;
      if (fileLimit() >= total) return null;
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

  const currentBranch = createMemo(() => props.session.gitStatus()?.branch ?? 'HEAD');
  const aheadCount = createMemo(() => props.session.gitStatus()?.aheadBehind?.ahead ?? 0);
  const behindCount = createMemo(() => props.session.gitStatus()?.aheadBehind?.behind ?? 0);

  const statusEntryByPath = createMemo(() => {
    const map = new Map<string, { indexStatus: string; worktreeStatus: string }>();
    for (const entry of props.session.gitStatus()?.entries ?? []) {
      map.set(entry.path, { indexStatus: entry.indexStatus, worktreeStatus: entry.worktreeStatus });
    }
    return map;
  });

  const stagedFileCount = createMemo(() => {
    const entries = props.session.gitStatus()?.entries ?? [];
    return entries.filter((e) => e.indexStatus !== '.' && e.indexStatus !== '?').length;
  });

  const unstagedFileCount = createMemo(() => {
    const entries = props.session.gitStatus()?.entries ?? [];
    return entries.filter((e) => e.worktreeStatus !== '.').length;
  });

  const totalAdded = createMemo(() =>
    props.session.diffFiles().reduce((sum, f) => sum + f.addedCount, 0),
  );
  const totalRemoved = createMemo(() =>
    props.session.diffFiles().reduce((sum, f) => sum + f.removedCount, 0),
  );

  const visibleDiffFiles = createMemo(() => props.session.diffFiles().slice(0, fileLimit()));

  const isFileExpanded = (filePath: string): boolean => Boolean(expandedFiles()[filePath]);

  const toggleFileExpanded = (file: GitDiffFile): void => {
    const next = !isFileExpanded(file.newPath);
    setExpandedFiles((prev) => ({ ...prev, [file.newPath]: next }));
    if (next) {
      void props.session.loadFileDiff(file.newPath, file.oldPath);
    }
  };

  const closeTopPopovers = (): void => {
    setOverflowOpen(false);
    setSyncOpen(false);
    setBranchOpen(false);
    setCommitOpen(false);
  };

  const filteredRecentBranches = createMemo(() => {
    const q = branchQuery().trim().toLowerCase();
    const cur = currentBranch();
    const base = recentBranches().length > 0 ? recentBranches() : cur ? [cur] : [];
    return base.filter((b) => !q || b.toLowerCase().includes(q));
  });

  const filteredLocalBranches = createMemo(() => {
    const q = branchQuery().trim().toLowerCase();
    const recSet = new Set(filteredRecentBranches());
    const all = props.session.branches();
    const list = all.length > 0 ? all : [currentBranch()];
    return list.filter((b) => !recSet.has(b) && (!q || b.toLowerCase().includes(q)));
  });

  const handleBranchCheckout = (branch: string): void => {
    if (branch === currentBranch()) {
      setBranchOpen(false);
      return;
    }
    setBranchOpen(false);
    void props.session.checkoutBranch(branch).then((ok) => {
      if (ok) {
        setRecentBranches((prev) => [branch, ...prev.filter((b) => b !== branch)].slice(0, 3));
        toast.info(t('git.toast.switchedBranch', { branch }));
      }
    });
  };

  const handleBranchCreate = (): void => {
    const name = newBranchName().trim();
    if (!name) return;
    setBranchOpen(false);
    setCreatingBranch(false);
    setNewBranchName('');
    void props.session.createBranch(name).then((ok) => {
      if (ok) {
        setRecentBranches((prev) => [name, ...prev.filter((b) => b !== name)].slice(0, 3));
        toast.info(t('git.toast.createdBranch', { branch: name }));
      }
    });
  };

  const handleCommitSubmit = async (modeOverride?: CommitMode): Promise<void> => {
    const msg = commitMessage().trim();
    if (!msg || commitBusy()) return;
    const mode = modeOverride ?? commitMode();
    const targetWorktree = props.session.activeWorktreePath();
    const targetBranch = currentBranch();
    const isSameCheckout = (): boolean =>
      Boolean(targetWorktree) &&
      props.session.activeWorktreePath() === targetWorktree &&
      currentBranch() === targetBranch;
    setCommitBusy(true);
    try {
      const ok = await props.session.commit(msg);
      if (!ok) return;
      setCommitMessage('');
      setCommitOpen(false);
      if (mode === 'commit_push') {
        if (!isSameCheckout()) {
          toast.info(t('git.toast.committedCheckoutBeforePush'));
          return;
        }
        const pushed = await props.session.syncGit('push', undefined, targetWorktree ?? undefined);
        toast.info(
          pushed
            ? t('git.toast.committedPushed', { branch: targetBranch })
            : t('git.toast.committedPushFailed', { branch: targetBranch }),
        );
      } else if (mode === 'commit_sync') {
        if (!isSameCheckout()) {
          toast.info(t('git.toast.committedCheckoutBeforeSync'));
          return;
        }
        const pulled = await props.session.syncGit('pull', undefined, targetWorktree ?? undefined);
        if (!pulled) {
          toast.info(t('git.toast.committedPullFailed', { branch: targetBranch }));
          return;
        }
        if (!isSameCheckout()) {
          toast.info(t('git.toast.pulledCheckoutBeforePush'));
          return;
        }
        const pushed = await props.session.syncGit('push', undefined, targetWorktree ?? undefined);
        toast.info(
          pushed
            ? t('git.toast.committedSynced', { branch: targetBranch })
            : t('git.toast.pulledPushFailed', { branch: targetBranch }),
        );
      } else {
        toast.info(t('git.toast.committed'));
      }
    } finally {
      setCommitBusy(false);
    }
  };

  const openLineCommentEditor = (
    filePath: string,
    side: 'old' | 'new',
    lineNum: number,
    anchorEl: HTMLElement,
  ): void => {
    setHoverPreview(null);
    closeTopPopovers();
    const key = `${filePath}::${side}::${lineNum}`;
    const { base } = splitDiffPath(filePath);
    setCommentDraft(lineComments()[key] ?? '');
    setActiveComment({ key, filePath, base, lineNum, anchorEl });
  };

  const saveLineComment = (): void => {
    const target = activeComment();
    const body = commentDraft().trim();
    if (!target || !body) return;
    setLineComments((prev) => ({ ...prev, [target.key]: body }));
    const sideLabel = target.key.includes('::old::') ? 'old ' : '';
    props.onAskDiffReference?.(`${target.filePath}:${sideLabel}L${target.lineNum} — ${body}`);
    setActiveComment(null);
    setCommentDraft('');
    toast.info(
      t('git.toast.commentAttached', {
        ref: `${target.base}:${sideLabel}L${target.lineNum}`,
      }),
    );
  };

  const deleteLineComment = (): void => {
    const target = activeComment();
    if (!target) return;
    setLineComments((prev) => {
      const next = { ...prev };
      delete next[target.key];
      return next;
    });
    setActiveComment(null);
    setCommentDraft('');
  };

  const renderCommentTrigger = (
    filePath: string,
    side: 'old' | 'new',
    lineNum: number | null,
  ): JSX.Element => {
    if (!lineNum) return <span class="ura-git-comment-slot" />;
    const key = `${filePath}::${side}::${lineNum}`;
    const savedText = () => lineComments()[key];
    const hasSaved = () => Boolean(savedText());
    return (
      <span class="ura-git-comment-slot">
        <button
          type="button"
          class="ura-git-comment-btn"
          data-has-comment={hasSaved() ? 'true' : 'false'}
          title={hasSaved() ? undefined : t('git.comment.add', { line: lineNum })}
          aria-label={
            hasSaved()
              ? t('git.comment.edit', { line: lineNum })
              : t('git.comment.add', { line: lineNum })
          }
          onClick={(e) => {
            e.stopPropagation();
            openLineCommentEditor(filePath, side, lineNum, e.currentTarget);
          }}
          onPointerEnter={(e) => {
            const text = savedText();
            if (text && !activeComment()) {
              setHoverPreview({ lineNum, text, anchorEl: e.currentTarget });
            }
          }}
          onPointerLeave={() => {
            setHoverPreview(null);
          }}
        >
          <Show
            when={hasSaved()}
            fallback={<Plus class="w-3 h-3 stroke-icon" aria-hidden="true" />}
          >
            <MessageSquare class="w-2.5 h-2.5 stroke-icon" aria-hidden="true" />
          </Show>
        </button>
      </span>
    );
  };

  const renderHunk = (
    filePath: string,
    hunk: GitDiffHunk,
    showStageBlock: boolean,
  ): JSX.Element => {
    const meta = formatBlockRange(hunk);
    const startLine = hunk.newStart || hunk.oldStart || 1;
    const endLine = startLine + Math.max(0, (hunk.newLines || hunk.oldLines || 1) - 1);
    const blockRef = formatHunkReference(filePath, startLine, endLine);

    return (
      <div data-diff-hunk={hunk.hunkId} class="ura-git-hunk-block">
        <div class="ura-git-hunk-bar">
          <div class="flex items-center gap-2 min-w-0">
            <span class="ura-git-block-range">{meta.range}</span>
            <Show when={meta.context}>
              <span class="font-code text-caption text-fg-secondary truncate">{meta.context}</span>
            </Show>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <Show when={!props.session.diffStaged()}>
              <IconButton
                ariaLabel={t('git.block.revert')}
                title={t('git.block.revert')}
                size="xs"
                variant="ghost"
                icon={<RotateCcw class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                onClick={() => {
                  void props.session.applyHunk('revert_hunk', filePath, hunk.patch);
                }}
              />
            </Show>
            <Show when={props.onAskDiffReference}>
              {(onAsk) => (
                <IconButton
                  ariaLabel={t('git.block.askFix')}
                  title={t('git.block.askFix')}
                  size="xs"
                  variant="ghost"
                  icon={
                    <MessageSquare class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  }
                  onClick={() => onAsk()(blockRef)}
                />
              )}
            </Show>
            <Show when={showStageBlock}>
              <IconButton
                ariaLabel={t(props.session.diffStaged() ? 'git.block.unstage' : 'git.block.stage')}
                title={t(props.session.diffStaged() ? 'git.block.unstage' : 'git.block.stage')}
                size="xs"
                variant="ghost"
                icon={
                  props.session.diffStaged() ? (
                    <Minus class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  ) : (
                    <Plus class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  )
                }
                onClick={() => {
                  void props.session.applyHunk(
                    props.session.diffStaged() ? 'unstage_hunk' : 'stage_hunk',
                    filePath,
                    hunk.patch,
                  );
                }}
              />
            </Show>
          </div>
        </div>

        <Show
          when={props.session.diffLayout() === 'split'}
          fallback={
            <div class="ura-git-code-well">
              <For each={hunk.lines}>
                {(line) => {
                  const side: 'old' | 'new' = line.kind === 'del' ? 'old' : 'new';
                  const lineNum =
                    side === 'old'
                      ? (line.oldLine ?? null)
                      : (line.newLine ?? line.oldLine ?? null);
                  const sign = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' ';
                  const hasComment = () =>
                    lineNum !== null && Boolean(lineComments()[`${filePath}::${side}::${lineNum}`]);
                  return (
                    <div
                      class="ura-git-code-row"
                      data-kind={line.kind}
                      data-has-comment={hasComment() ? 'true' : 'false'}
                    >
                      {renderCommentTrigger(filePath, side, lineNum)}
                      <span class="ura-git-code-ln ura-git-code-ln-old">{line.oldLine ?? ''}</span>
                      <span class="ura-git-code-ln ura-git-code-ln-new">{line.newLine ?? ''}</span>
                      <span class="ura-git-code-sign">{sign}</span>
                      <span class="ura-git-code-text">{highlightCodeTokens(line.text)}</span>
                    </div>
                  );
                }}
              </For>
            </div>
          }
        >
          <div data-diff-split="true" class="ura-git-code-well">
            <For each={buildSplitRows(hunk.lines)}>
              {(pair) => (
                <div class="ura-git-split-row">
                  <div class="ura-git-split-cell" data-kind={pair.left ? pair.left.kind : 'empty'}>
                    {renderCommentTrigger(filePath, 'old', pair.left?.oldLine ?? null)}
                    <span class="ura-git-code-ln">{pair.left?.oldLine ?? ''}</span>
                    <span class="ura-git-code-sign">
                      {pair.left?.kind === 'del' ? '-' : pair.left ? ' ' : ''}
                    </span>
                    <span class="ura-git-code-text">
                      {pair.left ? highlightCodeTokens(pair.left.text) : ' '}
                    </span>
                  </div>
                  <div
                    class="ura-git-split-cell"
                    data-kind={pair.right ? pair.right.kind : 'empty'}
                  >
                    {renderCommentTrigger(filePath, 'new', pair.right?.newLine ?? null)}
                    <span class="ura-git-code-ln">{pair.right?.newLine ?? ''}</span>
                    <span class="ura-git-code-sign">
                      {pair.right?.kind === 'add' ? '+' : pair.right ? ' ' : ''}
                    </span>
                    <span class="ura-git-code-text">
                      {pair.right ? highlightCodeTokens(pair.right.text) : ' '}
                    </span>
                  </div>
                </div>
              )}
            </For>
          </div>
        </Show>
      </div>
    );
  };

  // History memos (preserved)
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
    const curBranch = props.session.gitStatus()?.branch ?? '';
    const onWorktree = Boolean(curBranch && curBranch !== baseBranch);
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
          id: `wt:${curBranch}`,
          shortId: 'wt',
          title:
            props.session.diffFiles().length > 0
              ? t('git.history.worktreeModified', {
                  count: props.session.diffFiles().length,
                  added: totalAdded(),
                  removed: totalRemoved(),
                })
              : curBranch,
          author: '',
          timeLabel: t('git.history.live'),
          parents: [headOid],
          refs: [curBranch],
          laneHint: 1,
        });
      }
    }
    return mapped;
  });

  return (
    <div
      data-git-section={section()}
      data-diff-wrap={wrapLines() ? 'true' : 'false'}
      class="flex-1 min-w-0 min-h-0 flex flex-col bg-bg-canvas overflow-hidden"
    >
      {/* Visually-hidden page landmark heading for screen readers; History renders its own visible header below */}
      <Show when={section() !== 'history'}>
        <h1 class="sr-only">{t('git.workspace.heading')}</h1>
      </Show>
      {/* History section keeps its compact header; Changes uses the unified calm Apple toolbar below */}
      <Show when={section() === 'history'}>
        <header class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 ura-divider-b bg-bg-surface shrink-0">
          <div class="flex flex-wrap items-center gap-2 min-w-0">
            <History class="stroke-icon w-4 h-4 text-fg-secondary shrink-0" aria-hidden="true" />
            <h1 class="m-0 font-ui font-heading text-caption text-fg-primary">
              {t('git.tabs.history')}
            </h1>
            <Show when={props.session.gitStatus()?.branch}>
              {(branch) => <span class="ura-git-branch-pill font-code">{branch()}</span>}
            </Show>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <Show when={props.onOpenChanges}>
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
                void props.session.loadLog();
              }}
            />
          </div>
        </header>
      </Show>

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
          <EmptyState
            icon={<GitBranch class="stroke-icon w-5 h-5" />}
            title={t('explorer.emptyTitle')}
            description={t('git.project.empty')}
          />
        }
      >
        <Show
          when={section() === 'history'}
          fallback={
            <div class="flex-1 min-h-0 flex flex-col">
              {/* Calm 2-Group Apple Toolbar: Left (Unstaged|Staged + stats) · Right ([•••] [↕] [branch ⌄] [Commit]) */}
              <header class="ura-git-changes-toolbar" data-scrolled={scrolled() ? 'true' : 'false'}>
                <div class="flex items-center gap-2 min-w-0">
                  <SegmentedControl<'unstaged' | 'staged'>
                    ariaLabel={t('git.tabs.changes')}
                    compact
                    value={props.session.diffStaged() ? 'staged' : 'unstaged'}
                    options={[
                      {
                        value: 'unstaged',
                        label: (
                          <span class="inline-flex items-center gap-1.5">
                            <span>{t('git.changes.unstaged')}</span>
                            <Show when={unstagedFileCount() > 0}>
                              <span class="font-code text-fg-muted">{unstagedFileCount()}</span>
                            </Show>
                          </span>
                        ),
                      },
                      {
                        value: 'staged',
                        label: (
                          <span class="inline-flex items-center gap-1.5">
                            <span>{t('git.changes.staged')}</span>
                            <Show when={stagedFileCount() > 0}>
                              <span class="font-code text-fg-muted">{stagedFileCount()}</span>
                            </Show>
                          </span>
                        ),
                      },
                    ]}
                    onChange={(v) => {
                      void props.session.setDiffStaged(v === 'staged');
                    }}
                  />
                  <Show when={props.session.diffFiles().length > 0}>
                    <span class="font-code text-caption inline-flex items-center gap-1.5">
                      <span class="text-status-success-fg">{`+${totalAdded()}`}</span>
                      <span class="text-safety-error-fg">{`-${totalRemoved()}`}</span>
                    </span>
                  </Show>
                </div>

                <div class="flex items-center gap-1.5 shrink-0">
                  {/* 1. Overflow Menu (Changes · Stash · Diff view · Refresh & History) */}
                  <div class="relative inline-flex" ref={setOverflowAnchor}>
                    <IconButton
                      ariaLabel={t('git.menu.more')}
                      title={t('git.menu.more')}
                      size="sm"
                      active={overflowOpen()}
                      icon={<Ellipsis class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                      onClick={() => {
                        const next = !overflowOpen();
                        closeTopPopovers();
                        setOverflowOpen(next);
                      }}
                    />
                    <GlassPopover
                      open={overflowOpen()}
                      onClose={() => setOverflowOpen(false)}
                      anchorEl={overflowAnchor}
                      align="end"
                      role="menu"
                      ariaLabel={t('git.menu.moreGit')}
                      class="ura-git-menu-popover"
                    >
                      <div class="ura-git-pop-section">{t('git.tabs.changes')}</div>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setOverflowOpen(false);
                          void props.session.applyHunk(
                            props.session.diffStaged() ? 'unstage_all' : 'stage_all',
                          );
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Show
                            when={props.session.diffStaged()}
                            fallback={<Plus class="stroke-icon w-3.5 h-3.5 text-fg-muted" />}
                          >
                            <Minus class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          </Show>
                          <span>
                            {t(
                              props.session.diffStaged()
                                ? 'git.menu.unstageAll'
                                : 'git.menu.stageAll',
                            )}
                          </span>
                        </span>
                      </button>

                      <div class="ura-git-pop-divider" />
                      <div class="ura-git-pop-section">{t('git.menu.stash')}</div>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setOverflowOpen(false);
                          void props.session.syncGit('stash_push').then((ok) => {
                            if (ok) toast.info(t('git.toast.stashed'));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Archive class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.menu.stashPush')}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setOverflowOpen(false);
                          void props.session.syncGit('stash_pop').then((ok) => {
                            if (ok) toast.info(t('git.toast.stashPopped'));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <ArchiveArrowUp class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.menu.stashPop')}</span>
                        </span>
                      </button>

                      <div class="ura-git-pop-divider" />
                      <div class="ura-git-pop-section">{t('git.menu.diffView')}</div>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={props.session.diffLayout() === 'unified' ? 'true' : 'false'}
                        class="ura-git-menu-row"
                        onClick={() => {
                          props.session.setDiffLayout('unified');
                          setOverflowOpen(false);
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Rows2 class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.changes.unified')}</span>
                        </span>
                        <Show when={props.session.diffLayout() === 'unified'}>
                          <Check class="stroke-icon w-3.5 h-3.5 text-accent-fg" />
                        </Show>
                      </button>
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={props.session.diffLayout() === 'split' ? 'true' : 'false'}
                        class="ura-git-menu-row"
                        onClick={() => {
                          props.session.setDiffLayout('split');
                          setOverflowOpen(false);
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Columns2 class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.changes.split')}</span>
                        </span>
                        <Show when={props.session.diffLayout() === 'split'}>
                          <Check class="stroke-icon w-3.5 h-3.5 text-accent-fg" />
                        </Show>
                      </button>
                      <button
                        type="button"
                        role="menuitemcheckbox"
                        aria-checked={wrapLines() ? 'true' : 'false'}
                        class="ura-git-menu-row"
                        onClick={() => {
                          setWrapLines((prev) => !prev);
                          setOverflowOpen(false);
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <TextWrap class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.explorer.wrapLines')}</span>
                        </span>
                        <Show when={wrapLines()}>
                          <Check class="stroke-icon w-3.5 h-3.5 text-accent-fg" />
                        </Show>
                      </button>

                      <Show
                        when={
                          props.session.projects().length > 1 ||
                          (props.session.gitStatus()?.worktrees.length ?? 0) > 1
                        }
                      >
                        <div class="ura-git-pop-divider" />
                        <div class="flex flex-col gap-1.5 px-1 py-1">
                          <Show when={props.session.projects().length > 1}>
                            <Select<string>
                              id="git-project-select-changes"
                              label={t('git.project.selectLabel')}
                              hideLabel
                              compact
                              value={props.session.activeProjectId() ?? ''}
                              options={props.session.projects().map((p) => ({
                                value: p.projectId,
                                label: `${p.name} (${p.envKind})`,
                              }))}
                              onChange={(pid) => {
                                setOverflowOpen(false);
                                void props.session.selectProject(pid);
                              }}
                            />
                          </Show>
                          <Show when={(props.session.gitStatus()?.worktrees.length ?? 0) > 1}>
                            <Select<string>
                              id="git-worktree-select-changes"
                              label={t('git.worktree.label')}
                              hideLabel
                              compact
                              value={props.session.activeWorktreePath() ?? ''}
                              options={(props.session.gitStatus()?.worktrees ?? []).map((wt) => ({
                                value: wt.path,
                                label: wt.branch || wt.path,
                              }))}
                              onChange={(path) => {
                                setOverflowOpen(false);
                                void props.session.selectWorktree(path);
                              }}
                            />
                          </Show>
                        </div>
                      </Show>

                      <div class="ura-git-pop-divider" />
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setOverflowOpen(false);
                          void props.session.refreshGit();
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <RefreshCw class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.refresh')}</span>
                        </span>
                      </button>
                      <Show when={props.onOpenHistory}>
                        {(openHistory) => (
                          <button
                            type="button"
                            role="menuitem"
                            class="ura-git-menu-row"
                            onClick={() => {
                              setOverflowOpen(false);
                              openHistory()();
                            }}
                          >
                            <span class="inline-flex items-center gap-2">
                              <History class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                              <span>{t('git.tabs.history')}</span>
                            </span>
                          </button>
                        )}
                      </Show>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setOverflowOpen(false);
                          setTerminalOpen((prev) => !prev);
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Terminal class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.terminal.toggle')}</span>
                        </span>
                      </button>
                    </GlassPopover>
                  </div>

                  {/* 2. Dedicated Git Sync Menu (Push · Pull · Fetch) */}
                  <div class="relative inline-flex" ref={setSyncAnchor}>
                    <IconButton
                      ariaLabel={t('git.sync.label')}
                      title={t('git.sync.label')}
                      size="sm"
                      active={syncOpen()}
                      icon={
                        <ArrowDataTransferVertical
                          class="stroke-icon w-4 h-4 shrink-0"
                          aria-hidden="true"
                        />
                      }
                      onClick={() => {
                        const next = !syncOpen();
                        closeTopPopovers();
                        setSyncOpen(next);
                      }}
                    />
                    <Show when={aheadCount() > 0 || behindCount() > 0}>
                      <span class="ura-git-sync-dot" aria-hidden="true" />
                    </Show>
                    <GlassPopover
                      open={syncOpen()}
                      onClose={() => setSyncOpen(false)}
                      anchorEl={syncAnchor}
                      align="end"
                      role="menu"
                      ariaLabel={t('git.sync.menuLabel')}
                      class="ura-git-menu-popover"
                    >
                      <div class="ura-git-pop-section">{t('git.sync.push')}</div>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setSyncOpen(false);
                          void props.session.syncGit('push').then((ok) => {
                            if (ok) toast.info(t('git.toast.pushed', { branch: currentBranch() }));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <ArrowUp class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.sync.pushTo', { branch: currentBranch() })}</span>
                        </span>
                        <Show when={aheadCount() > 0}>
                          <span class="ura-git-menu-badge">{`↑ ${aheadCount()}`}</span>
                        </Show>
                      </button>

                      <div class="ura-git-pop-divider" />
                      <div class="ura-git-pop-section">{t('git.sync.pull')}</div>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setSyncOpen(false);
                          void props.session.syncGit('pull').then((ok) => {
                            if (ok) toast.info(t('git.toast.pulled', { branch: currentBranch() }));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <ArrowDown class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.sync.pullFrom', { branch: currentBranch() })}</span>
                        </span>
                        <Show when={behindCount() > 0}>
                          <span class="ura-git-menu-badge">{`↓ ${behindCount()}`}</span>
                        </Show>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setSyncOpen(false);
                          void props.session.syncGit('pull_origin').then((ok) => {
                            if (ok) toast.info(t('git.toast.pulledOrigin'));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <ArrowDown class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.sync.pullOrigin')}</span>
                        </span>
                      </button>

                      <div class="ura-git-pop-divider" />
                      <div class="ura-git-pop-section">{t('git.sync.fetch')}</div>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setSyncOpen(false);
                          void props.session.syncGit('fetch', currentBranch()).then((ok) => {
                            if (ok) toast.info(t('git.toast.fetched', { branch: currentBranch() }));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Download class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.sync.fetchBranch', { branch: currentBranch() })}</span>
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        class="ura-git-menu-row"
                        onClick={() => {
                          setSyncOpen(false);
                          void props.session.syncGit('fetch_origin').then((ok) => {
                            if (ok) toast.info(t('git.toast.fetchedOrigin'));
                          });
                        }}
                      >
                        <span class="inline-flex items-center gap-2">
                          <Download class="stroke-icon w-3.5 h-3.5 text-fg-muted" />
                          <span>{t('git.sync.fetchOrigin')}</span>
                        </span>
                      </button>
                    </GlassPopover>
                  </div>

                  {/* 3. Ghost Branch Switcher */}
                  <div class="relative inline-flex" ref={setBranchAnchor}>
                    <button
                      type="button"
                      class="ura-git-branch-trigger"
                      aria-expanded={branchOpen() ? 'true' : 'false'}
                      aria-haspopup="dialog"
                      title={t('git.branch.switch')}
                      onClick={() => {
                        const next = !branchOpen();
                        closeTopPopovers();
                        setBranchOpen(next);
                        if (next) void props.session.loadBranches();
                      }}
                    >
                      <GitBranch
                        class="stroke-icon w-3.5 h-3.5 text-accent-fg shrink-0"
                        aria-hidden="true"
                      />
                      <span class="truncate">{currentBranch()}</span>
                      <ChevronDown
                        class="stroke-icon w-3 h-3 text-fg-muted shrink-0"
                        aria-hidden="true"
                      />
                    </button>
                    <GlassPopover
                      open={branchOpen()}
                      onClose={() => setBranchOpen(false)}
                      anchorEl={branchAnchor}
                      align="end"
                      role="dialog"
                      ariaLabel={t('git.branch.switch')}
                      class="ura-git-branch-popover"
                    >
                      <div class="ura-git-pop-search">
                        <Search class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0" />
                        <input
                          type="text"
                          value={branchQuery()}
                          placeholder={t('git.branch.searchPlaceholder')}
                          aria-label={t('git.branch.searchLabel')}
                          onInput={(e) => setBranchQuery(e.currentTarget.value)}
                        />
                      </div>

                      <Show when={filteredRecentBranches().length > 0}>
                        <div class="ura-git-pop-section">{t('git.branch.recent')}</div>
                        <For each={filteredRecentBranches()}>
                          {(b) => (
                            <button
                              type="button"
                              class="ura-git-menu-row font-code"
                              data-current={b === currentBranch() ? 'true' : 'false'}
                              onClick={() => handleBranchCheckout(b)}
                            >
                              <span class="inline-flex items-center gap-2 min-w-0">
                                <GitBranch
                                  class={
                                    b === currentBranch()
                                      ? 'stroke-icon w-3 h-3 text-accent-fg shrink-0'
                                      : 'stroke-icon w-3 h-3 text-fg-muted shrink-0'
                                  }
                                />
                                <span class="truncate">{b}</span>
                              </span>
                              <Show when={b === currentBranch()}>
                                <Check class="stroke-icon w-3.5 h-3.5 text-accent-fg shrink-0" />
                              </Show>
                            </button>
                          )}
                        </For>
                      </Show>

                      <Show when={filteredLocalBranches().length > 0}>
                        <div class="ura-git-pop-section">{t('git.branch.local')}</div>
                        <For each={filteredLocalBranches()}>
                          {(b) => (
                            <button
                              type="button"
                              class="ura-git-menu-row font-code"
                              data-current={b === currentBranch() ? 'true' : 'false'}
                              onClick={() => handleBranchCheckout(b)}
                            >
                              <span class="inline-flex items-center gap-2 min-w-0">
                                <GitBranch class="stroke-icon w-3 h-3 text-fg-muted shrink-0" />
                                <span class="truncate">{b}</span>
                              </span>
                              <Show when={b === currentBranch()}>
                                <Check class="stroke-icon w-3.5 h-3.5 text-accent-fg shrink-0" />
                              </Show>
                            </button>
                          )}
                        </For>
                      </Show>

                      <div class="ura-git-pop-divider" />
                      <Show
                        when={creatingBranch()}
                        fallback={
                          <button
                            type="button"
                            class="ura-git-menu-row text-fg-secondary"
                            onClick={() => setCreatingBranch(true)}
                          >
                            <span class="inline-flex items-center gap-2">
                              <Plus class="stroke-icon w-3.5 h-3.5" />
                              <span>{t('git.branch.new')}</span>
                            </span>
                          </button>
                        }
                      >
                        <div class="flex items-center gap-1.5 p-1">
                          <div class="flex-1 min-w-0">
                            <Input
                              id="git-new-branch-input"
                              label={t('git.branch.newNameLabel')}
                              hideLabel
                              value={newBranchName()}
                              placeholder="feat/my-branch"
                              onInput={setNewBranchName}
                            />
                          </div>
                          <Button
                            size="xs"
                            variant="primary"
                            disabled={!newBranchName().trim()}
                            onClick={handleBranchCreate}
                          >
                            Create
                          </Button>
                        </div>
                      </Show>
                    </GlassPopover>
                  </div>

                  {/* 4. Primary Commit Button -> Unified Commit Popover */}
                  <div class="relative inline-flex" ref={setCommitAnchor}>
                    <button
                      type="button"
                      class="ura-git-commit-trigger"
                      aria-expanded={commitOpen() ? 'true' : 'false'}
                      aria-haspopup="dialog"
                      onClick={() => {
                        const next = !commitOpen();
                        closeTopPopovers();
                        setCommitOpen(next);
                      }}
                    >
                      <GitCommitHorizontal
                        class="stroke-icon w-3.5 h-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{t('git.changes.commitAction')}</span>
                      <Show when={stagedFileCount() > 0}>
                        <span class="ura-git-commit-count">{stagedFileCount()}</span>
                      </Show>
                    </button>

                    <GlassPopover
                      open={commitOpen()}
                      onClose={() => setCommitOpen(false)}
                      anchorEl={commitAnchor}
                      align="end"
                      role="dialog"
                      ariaLabel={t('git.commit.dialogLabel')}
                      class="ura-git-commit-popover"
                    >
                      <textarea
                        id="git-commit-message"
                        class="ura-git-composer-textarea"
                        aria-label={t('git.changes.commitLabel')}
                        value={commitMessage()}
                        placeholder={t('git.changes.commitPlaceholder')}
                        onInput={(e) => setCommitMessage(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                            e.preventDefault();
                            void handleCommitSubmit();
                          }
                        }}
                      />
                      <div class="ura-git-composer-foot">
                        <span class="inline-flex items-center gap-1.5 text-caption text-fg-muted">
                          <span class="ura-git-staged-dot" aria-hidden="true" />
                          <span>{t('git.commit.stagedCount', { count: stagedFileCount() })}</span>
                        </span>
                        <SplitMenuButton
                          label={`${t(COMMIT_MODE_LABEL_KEYS[commitMode()])} (Ctrl+Enter)`}
                          textLabel={t(COMMIT_MODE_LABEL_KEYS[commitMode()])}
                          menuLabel={t('git.commit.options')}
                          disabled={!commitMessage().trim() || commitBusy()}
                          icon={() => (
                            <GitCommitHorizontal
                              class="stroke-icon w-3.5 h-3.5 shrink-0"
                              aria-hidden="true"
                            />
                          )}
                          onClick={() => {
                            void handleCommitSubmit();
                          }}
                          items={[
                            {
                              id: 'commit',
                              label: t('git.commit.mode.commit'),
                              hint: t('git.commit.hint.local'),
                              checked: commitMode() === 'commit',
                            },
                            {
                              id: 'commit_push',
                              label: t('git.commit.mode.commitPush'),
                              hint: '↑ origin',
                              checked: commitMode() === 'commit_push',
                            },
                            {
                              id: 'commit_sync',
                              label: t('git.commit.mode.commitSync'),
                              hint: t('git.commit.hint.sync'),
                              checked: commitMode() === 'commit_sync',
                            },
                          ]}
                          onSelect={(id) => {
                            const nextMode = id as CommitMode;
                            setCommitMode(nextMode);
                            void handleCommitSubmit(nextMode);
                          }}
                        />
                      </div>
                    </GlassPopover>
                  </div>
                </div>

                <div class="ura-git-scroll-edge" aria-hidden="true" />
              </header>

              <Show when={props.session.staleWarning()}>
                <div
                  role="status"
                  class="mx-3 mt-2 flex flex-wrap items-center justify-between gap-2 rounded-panel border border-solid border-safety-warning-border bg-safety-warning-bg px-3 py-2 text-caption text-safety-warning-fg shrink-0"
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
                onScroll={(e) => {
                  const target = e.currentTarget as HTMLElement | null;
                  setScrolled((target?.scrollTop ?? 0) > 4);
                }}
              >
                <Show
                  when={visibleDiffFiles().length > 0}
                  fallback={
                    <EmptyState
                      icon={<Check class="stroke-icon w-5 h-5" />}
                      title={
                        props.session.diffStaged()
                          ? t('git.changes.noStaged')
                          : unstagedFileCount() > 0
                            ? t('git.changes.noTracked')
                            : t('git.changes.clean')
                      }
                      description={
                        !props.session.diffStaged() && unstagedFileCount() > 0
                          ? t(
                              unstagedFileCount() === 1
                                ? 'git.changes.untrackedOne'
                                : 'git.changes.untrackedOther',
                              { count: unstagedFileCount() },
                            )
                          : t('git.changes.empty')
                      }
                    />
                  }
                >
                  <div class="flex flex-col gap-2.5">
                    <For each={visibleDiffFiles()}>
                      {(file) => {
                        const parts = splitDiffPath(file.newPath);
                        const extBadge = getFileExtBadge(file.newPath);
                        const expanded = () => isFileExpanded(file.newPath);
                        const detailed = () => {
                          const details = props.session.diffFileDetails();
                          if (Object.hasOwn(details, file.newPath)) {
                            const entry = details[file.newPath];
                            if (entry && Array.isArray(entry.hunks)) return entry;
                          }
                          return file.hunks.length > 0 ? file : null;
                        };
                        const isLoading = () => {
                          const loading = props.session.loadingDiffFiles();
                          return (
                            Object.hasOwn(loading, file.newPath) && Boolean(loading[file.newPath])
                          );
                        };
                        const isFailed = () => {
                          const failed = props.session.failedDiffFiles?.();
                          return Boolean(
                            failed && Object.hasOwn(failed, file.newPath) && failed[file.newPath],
                          );
                        };
                        const hunkCap = () => hunkLimits()[file.newPath] ?? INITIAL_HUNK_BATCH;
                        const statusLetter = () => {
                          const entry = statusEntryByPath().get(file.newPath);
                          if (!entry) return 'M';
                          const ch = props.session.diffStaged()
                            ? entry.indexStatus[0]
                            : entry.worktreeStatus[0];
                          return ch && ch !== '.' ? ch : 'M';
                        };
                        const stageFileLabel = () =>
                          props.session.diffStaged()
                            ? t('git.changes.unstageFile')
                            : t('git.changes.stageFile');

                        return (
                          <section
                            data-diff-file={file.newPath}
                            data-open={expanded() ? 'true' : 'false'}
                            class="ura-git-diff-card"
                          >
                            <div class="ura-git-diff-head">
                              <button
                                type="button"
                                aria-expanded={expanded() ? 'true' : 'false'}
                                aria-label={t('git.file.toggleDiff', { file: file.newPath })}
                                onClick={() => toggleFileExpanded(file)}
                                class="ura-git-diff-toggle"
                              />
                              <div class="ura-git-diff-head-left">
                                <ChevronRight
                                  class="ura-chevron ura-ctx-diff-chev stroke-icon shrink-0"
                                  data-open={expanded() ? 'true' : 'false'}
                                  aria-hidden="true"
                                />
                                <span
                                  class="ura-git-file-icon"
                                  data-ext-group={extBadge.group}
                                  aria-hidden="true"
                                >
                                  {extBadge.label}
                                </span>
                                <span
                                  class="font-code ura-ctx-diff-name-wrap min-w-0 flex-1"
                                  data-base={parts.base}
                                  data-dir={parts.dir || undefined}
                                >
                                  <span class="sr-only">{file.newPath}</span>
                                </span>
                              </div>

                              <div class="ura-git-diff-head-right">
                                <div class="ura-git-diff-head-stats">
                                  <span class="font-code text-caption text-accent-fg">
                                    {statusLetter()}
                                  </span>
                                  <span class="font-code text-caption inline-flex items-center gap-1.5">
                                    <span class="text-status-success-fg">{`+${file.addedCount}`}</span>
                                    <span class="text-safety-error-fg">{`-${file.removedCount}`}</span>
                                  </span>
                                </div>
                                <div class="ura-git-diff-head-actions">
                                  <Show when={!props.session.diffStaged()}>
                                    <IconButton
                                      ariaLabel={t('git.file.revertLabel', { file: parts.base })}
                                      title={t('git.file.revert')}
                                      size="xs"
                                      variant="ghost"
                                      icon={
                                        <RotateCcw
                                          class="stroke-icon w-3.5 h-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                      }
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        void props.session.applyHunk('revert_file', file.newPath);
                                      }}
                                    />
                                  </Show>
                                  <Show when={props.onAskDiffReference}>
                                    {(onAsk) => (
                                      <IconButton
                                        ariaLabel={t('git.file.askFixLabel', { file: parts.base })}
                                        title={t('git.file.askFix')}
                                        size="xs"
                                        variant="ghost"
                                        icon={
                                          <MessageSquare
                                            class="stroke-icon w-3.5 h-3.5 shrink-0"
                                            aria-hidden="true"
                                          />
                                        }
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onAsk()(file.newPath);
                                        }}
                                      />
                                    )}
                                  </Show>
                                  <Show when={props.onOpenFilePreview}>
                                    {(onPreview) => (
                                      <IconButton
                                        ariaLabel={t('git.file.openPreviewLabel', {
                                          file: parts.base,
                                        })}
                                        title={t('git.file.openPreview')}
                                        size="xs"
                                        variant="ghost"
                                        icon={
                                          <FileText
                                            class="stroke-icon w-3.5 h-3.5 shrink-0"
                                            aria-hidden="true"
                                          />
                                        }
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          onPreview()(file.newPath);
                                        }}
                                      />
                                    )}
                                  </Show>
                                  <IconButton
                                    ariaLabel={stageFileLabel()}
                                    title={stageFileLabel()}
                                    size="xs"
                                    variant="ghost"
                                    icon={
                                      props.session.diffStaged() ? (
                                        <Minus
                                          class="stroke-icon w-3.5 h-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                      ) : (
                                        <Plus
                                          class="stroke-icon w-3.5 h-3.5 shrink-0"
                                          aria-hidden="true"
                                        />
                                      )
                                    }
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void props.session.applyHunk(
                                        props.session.diffStaged() ? 'unstage_file' : 'stage_file',
                                        file.newPath,
                                      );
                                    }}
                                  />
                                </div>
                              </div>
                            </div>

                            {/* Animated lazy-mount diff body: zero DOM or diff fetch until opened */}
                            <Collapse open={expanded()} lazy>
                              <div class="ura-git-diff-body">
                                <Show
                                  when={!isLoading() && detailed()}
                                  fallback={
                                    <Show
                                      when={isLoading() || !isFailed()}
                                      fallback={
                                        <div class="flex items-center justify-between gap-2 px-3 py-2 text-caption text-fg-muted">
                                          <span>{t('git.file.loadFailed')}</span>
                                          <Button
                                            size="xs"
                                            variant="ghost"
                                            onClick={() =>
                                              void props.session.loadFileDiff(
                                                file.newPath,
                                                file.oldPath,
                                              )
                                            }
                                          >
                                            Retry
                                          </Button>
                                        </div>
                                      }
                                    >
                                      <div class="ura-git-skeleton" aria-busy="true">
                                        <div class="ura-git-skel-line" />
                                        <div class="ura-git-skel-line" />
                                        <div class="ura-git-skel-line" />
                                      </div>
                                    </Show>
                                  }
                                >
                                  {(loadedFile) => {
                                    const hunks = () => loadedFile().hunks;
                                    const showStageBlock = () => hunks().length > 1;
                                    return (
                                      <>
                                        <For each={hunks().slice(0, hunkCap())}>
                                          {(hunk) =>
                                            renderHunk(file.newPath, hunk, showStageBlock())
                                          }
                                        </For>
                                        <Show when={hunks().length > hunkCap()}>
                                          <div class="ura-git-lazy-bar">
                                            <span>
                                              {t('git.file.showingBlocks', {
                                                shown: hunkCap(),
                                                total: hunks().length,
                                              })}
                                            </span>
                                            <Button
                                              size="xs"
                                              variant="ghost"
                                              onClick={() =>
                                                setHunkLimits((prev) => ({
                                                  ...prev,
                                                  [file.newPath]: hunks().length,
                                                }))
                                              }
                                            >
                                              {t('git.file.showMoreBlocks', {
                                                count: hunks().length - hunkCap(),
                                              })}
                                            </Button>
                                          </div>
                                        </Show>
                                      </>
                                    );
                                  }}
                                </Show>
                              </div>
                            </Collapse>
                          </section>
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

              {/* Floating Line Comment Editor Popover (zero layout shift) */}
              <GlassPopover
                open={Boolean(activeComment())}
                onClose={() => setActiveComment(null)}
                anchorEl={() => activeComment()?.anchorEl}
                align="start"
                role="dialog"
                ariaLabel={t('git.comment.addLabel')}
                class="ura-git-line-comment-popover"
              >
                <textarea
                  class="ura-git-composer-textarea"
                  aria-label={t('git.comment.inputLabel')}
                  value={commentDraft()}
                  placeholder={t('git.comment.placeholder')}
                  onInput={(e) => setCommentDraft(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      saveLineComment();
                    }
                  }}
                />
                <div class="ura-git-composer-foot">
                  <div class="flex items-center gap-2 min-w-0 font-code text-caption">
                    <span class="text-fg-secondary truncate">{activeComment()?.base}</span>
                    <span class="ura-git-line-chip">
                      {t('git.comment.lineChip', { line: activeComment()?.lineNum ?? '' })}
                    </span>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <Show
                      when={(() => {
                        const target = activeComment();
                        return target ? Boolean(lineComments()[target.key]) : false;
                      })()}
                    >
                      <IconButton
                        ariaLabel={t('git.comment.remove')}
                        title={t('git.comment.remove')}
                        size="xs"
                        variant="ghost"
                        icon={<Trash2 class="stroke-icon w-3.5 h-3.5 shrink-0" />}
                        onClick={deleteLineComment}
                      />
                    </Show>
                    <button
                      type="button"
                      class="ura-git-attach-icon-btn"
                      title={t('git.comment.attachTitle')}
                      aria-label={t('git.comment.attachLabel')}
                      disabled={!commentDraft().trim()}
                      onClick={saveLineComment}
                    >
                      <Paperclip class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </GlassPopover>

              {/* Compact Hover Preview Popover for saved line comments */}
              <GlassPopover
                open={Boolean(hoverPreview()) && !activeComment()}
                onClose={() => setHoverPreview(null)}
                anchorEl={() => hoverPreview()?.anchorEl}
                align="start"
                role="tooltip"
                id="git-line-comment-preview"
                class="ura-git-comment-preview"
              >
                <div class="flex items-center justify-between gap-2 pb-1">
                  <span class="ura-git-line-chip">
                    {t('git.comment.lineChip', { line: hoverPreview()?.lineNum ?? '' })}
                  </span>
                  <span class="text-caption text-fg-muted">{t('git.comment.clickToEdit')}</span>
                </div>
                <div class="text-caption text-fg-primary break-words">
                  {(() => {
                    const preview = hoverPreview();
                    return preview ? truncateMiddle(preview.text, 88) : '';
                  })()}
                </div>
              </GlassPopover>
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
                  fallback={
                    <EmptyState
                      icon={<History class="stroke-icon w-5 h-5" />}
                      title={t('git.history.noCommits')}
                      description={t('git.history.empty')}
                    />
                  }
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
                    <div class="flex flex-col rounded-panel border border-solid border-border-subtle bg-bg-elevated overflow-hidden">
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
