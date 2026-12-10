import type { JSX } from '@solidjs/web';
import { createEffect, createMemo, createSignal, For, Show, untrack } from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { IconButton } from '../../primitives/controls/IconButton';
import { UnstyledButton } from '../../primitives/controls/UnstyledButton';
import { CommitGraph, type CommitGraphItem, SectionCard } from '../../primitives/display';
import {
  Check,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
} from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { ProjectChangesAccordion } from './ProjectChangesAccordion';

export interface ProjectDetailsCardProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
}

function formatShortTime(dateIso: string): string {
  const ms = Date.parse(dateIso);
  if (!Number.isFinite(ms)) return '';
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return 'now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

/**
 * Top Inspector card displaying active project identity, branch/worktree selector,
 * checks status, expandable diff summary, compact commit graph, and Git actions.
 */
export function ProjectDetailsCard(props: ProjectDetailsCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [branchMenuOpen, setBranchMenuOpen] = createSignal(false);
  let branchAnchorRef: HTMLDivElement | undefined;

  createEffect(
    () => props.session.activeThreadId(),
    () => {
      setBranchMenuOpen(false);
    },
  );

  const activeProject = () => {
    const projectId = props.workspaceSession?.activeProjectId();
    if (!projectId) return null;
    return props.workspaceSession?.projects().find((p) => p.projectId === projectId) ?? null;
  };

  const projectTitle = (): string => activeProject()?.name || t('chat.inspector.projectHeading');

  const activeWorktreePath = (): string | null =>
    props.workspaceSession?.activeWorktreePath() ?? null;

  const showWorktreeBadge = (): boolean => {
    const wt = activeWorktreePath();
    const root = activeProject()?.rootPath;
    return Boolean(wt && root && wt !== root);
  };

  const worktrees = () => props.workspaceSession?.gitStatus()?.worktrees ?? [];

  const activeBranch = (): string =>
    props.workspaceSession?.gitStatus()?.branch ||
    props.workspaceSession?.gitStatus()?.headOid?.slice(0, 7) ||
    activeProject()?.defaultBranch ||
    t('chat.inspector.branchFallback');

  const diffFiles = () => props.workspaceSession?.diffFiles() ?? [];
  const recentCommits = () => props.workspaceSession?.commits().slice(0, 6) ?? [];

  createEffect(
    () =>
      `${props.workspaceSession?.activeProjectId() ?? ''}|${activeWorktreePath() ?? ''}|${props.workspaceSession?.gitStatus()?.branch ?? ''}`,
    () => {
      const workspaceSession = untrack(() => props.workspaceSession);
      if (!workspaceSession || !untrack(workspaceSession.activeProjectId)) return;
      void workspaceSession.loadLog?.();
    },
  );

  const isWorktreeBranch = (): boolean => {
    if (showWorktreeBadge()) return true;
    const defaultBranch = activeProject()?.defaultBranch;
    const current = props.workspaceSession?.gitStatus()?.branch;
    return Boolean(current && defaultBranch && current !== defaultBranch);
  };

  const totalAdded = (): number => diffFiles().reduce((sum, file) => sum + file.addedCount, 0);
  const totalRemoved = (): number => diffFiles().reduce((sum, file) => sum + file.removedCount, 0);

  const commitGraphItems = createMemo((): readonly CommitGraphItem[] => {
    const commits = recentCommits();
    const baseBranch = activeProject()?.defaultBranch ?? 'main';
    const onWorktree = isWorktreeBranch();
    const baseCommitIdx = onWorktree ? commits.findIndex((c) => c.refs?.includes(baseBranch)) : -1;
    const mapped: CommitGraphItem[] = commits.map((c, idx) => ({
      id: c.oid,
      shortId: c.shortOid,
      title: c.subject,
      author: c.author,
      timeLabel: formatShortTime(c.dateIso),
      parents: c.parents,
      refs: c.refs,
      laneHint: baseCommitIdx > 0 && idx < baseCommitIdx ? 1 : undefined,
    }));
    const headOid = props.workspaceSession?.gitStatus()?.headOid ?? commits[0]?.oid;
    if (onWorktree && headOid && mapped.length > 0) {
      if (diffFiles().length > 0 || baseCommitIdx <= 0) {
        const wtBranch = activeBranch();
        const dirtySummary =
          diffFiles().length > 0
            ? t('git.history.worktreeModified', {
                count: diffFiles().length,
                added: totalAdded(),
                removed: totalRemoved(),
              })
            : wtBranch;
        mapped.unshift({
          id: `wt:${wtBranch}`,
          shortId: 'wt',
          title: dirtySummary,
          author: '',
          timeLabel: t('git.history.live'),
          parents: [headOid],
          refs: [wtBranch],
          laneHint: 1,
        });
      }
    }
    return mapped;
  });

  return (
    <SectionCard
      ariaLabel={t('chat.inspector.projectHeading')}
      header={
        <header class="ura-ctx-project-header">
          <div class="ura-ctx-project-identity min-w-0 flex-1">
            <span class="ura-ctx-folder-badge" aria-hidden="true">
              <Folder class="ura-ctx-folder-icon stroke-icon" />
            </span>
            <span class="ura-ctx-project-name truncate">{projectTitle()}</span>
            <Show when={showWorktreeBadge()}>
              <span
                class="ura-ctx-worktree-tag font-code truncate"
                title={
                  activeWorktreePath()
                    ? `${activeBranch()} — ${activeWorktreePath()}`
                    : activeBranch()
                }
              >
                · {activeBranch()}
              </span>
            </Show>
          </div>
          <div class="ura-ctx-project-actions">
            <IconButton
              variant="ghost"
              size="sm"
              radius="row"
              ariaLabel={t('chat.inspector.commitPush')}
              dataTooltip={t('chat.inspector.commitPush')}
              onClick={() => props.onOpenGit?.()}
              icon={
                <GitCommitHorizontal class="ura-ctx-action-icon stroke-icon" aria-hidden="true" />
              }
            />
          </div>
        </header>
      }
    >
      <div class="ura-ctx-kv-list">
        {/* Branch */}
        <div class="ura-ctx-kv-row">
          <span class="ura-ctx-kv-label">{t('chat.inspector.branchLabel')}</span>
          <div class="relative min-w-0" ref={branchAnchorRef}>
            <UnstyledButton
              variant="inline-picker-trigger"
              aria-expanded={branchMenuOpen() ? 'true' : 'false'}
              onClick={() => setBranchMenuOpen((prev) => !prev)}
            >
              <span class="font-code truncate">{activeBranch()}</span>
              <span class="ura-ctx-caret" aria-hidden="true">
                ▾
              </span>
            </UnstyledButton>

            <GlassPopover
              open={branchMenuOpen()}
              onClose={() => setBranchMenuOpen(false)}
              role="menu"
              ariaLabel={t('chat.inspector.branchLabel')}
              placement="down"
              align="end"
              originBloom
              anchorEl={() => branchAnchorRef}
            >
              <div class="ura-ctx-branch-popover">
                <For each={worktrees()}>
                  {(wt) => {
                    const isCurrent = () => {
                      const currentWt = activeWorktreePath();
                      if (currentWt) return wt.path === currentWt;
                      return wt.branch === activeBranch();
                    };
                    return (
                      <UnstyledButton
                        variant="popover-option"
                        role="menuitem"
                        onClick={() => {
                          setBranchMenuOpen(false);
                          void props.workspaceSession?.selectWorktree(wt.path);
                        }}
                      >
                        <span class="font-code truncate">{wt.branch || wt.path}</span>
                        <Show when={isCurrent()}>
                          <Check
                            class="ura-ctx-branch-check stroke-icon shrink-0"
                            aria-hidden="true"
                          />
                        </Show>
                      </UnstyledButton>
                    );
                  }}
                </For>
                <Show when={worktrees().length > 0}>
                  <div class="ura-divider-b" />
                </Show>
                <UnstyledButton
                  variant="popover-link"
                  role="menuitem"
                  onClick={() => {
                    setBranchMenuOpen(false);
                    props.onOpenGit?.();
                  }}
                >
                  <span>{t('chat.inspector.openGitWorkspace')}</span>
                </UnstyledButton>
              </div>
            </GlassPopover>
          </div>
        </div>

        {/* Checks */}
        <div class="ura-ctx-kv-row">
          <span class="ura-ctx-kv-label">{t('chat.inspector.checksLabel')}</span>
          <span class="ura-ctx-checks-value">
            <Check class="ura-ctx-check-icon stroke-icon shrink-0" aria-hidden="true" />
            <span>{t('chat.inspector.checksPassingShort')}</span>
          </span>
        </div>

        {/* Changes */}
        <ProjectChangesAccordion
          session={props.session}
          workspaceSession={props.workspaceSession}
          totalAdded={totalAdded()}
          totalRemoved={totalRemoved()}
          onOpenGit={props.onOpenGit}
        />

        <Show when={commitGraphItems().length > 0}>
          <div class="ura-ctx-graph-block">
            <CommitGraph
              compact
              items={commitGraphItems()}
              onSelectCommit={props.onOpenHistory ?? props.onOpenGit}
            />
          </div>
        </Show>

        <Show when={props.onOpenGit}>
          <div class="ura-ctx-pr-row">
            <Show when={isWorktreeBranch()}>
              <Button
                variant="secondary"
                tone="info"
                size="sm"
                fullWidth
                leadingIcon={<GitBranch class="size-4 stroke-icon shrink-0" aria-hidden="true" />}
                onClick={() => props.onOpenGit?.()}
              >
                {`Merge ${activeProject()?.defaultBranch ?? 'main'}`}
              </Button>
            </Show>
            <Button
              variant="secondary"
              size="sm"
              fullWidth
              leadingIcon={
                <GitPullRequest class="size-4 stroke-icon shrink-0" aria-hidden="true" />
              }
              onClick={() => props.onOpenGit?.()}
            >
              {t('chat.inspector.createPr')}
            </Button>
          </div>
        </Show>
      </div>
    </SectionCard>
  );
}
