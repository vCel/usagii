import type { JSX } from '@solidjs/web';
import type { SearchHitItem, ThreadListItem, ThreadReviewStatus } from '@usagii/shared';
import { createMemo, createSignal, createUniqueId, For, Show } from 'solid-js';
import type { ChatSession } from '../../lib/chat-session';
import type { DirectoryPickerFn } from '../../lib/file-picker';
import type { ParallelSession } from '../../lib/parallel-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { ChromeIconButton } from '../../primitives/controls/ChromeIconButton';
import {
  Archive,
  ArrowUpDown,
  ChevronRight,
  Folder,
  FolderPlus,
  Pin,
  Search,
  SlidersHorizontal,
  SquarePen,
  X,
} from '../../primitives/icon';
import { Collapse } from '../../primitives/motion';
import { GlassPopover } from '../../primitives/overlay';
import { Checkbox } from '../primitives';
import { UNIVERSAL_BARE_INPUT_CLASS, usePrimitiveTranslate } from '../primitives/shared';
import { AddProjectPopover } from './sidebar/AddProjectPopover';
import { ProjectThreadGroup } from './sidebar/ProjectThreadGroup';
import { SidebarEnvSwitcher } from './sidebar/SidebarEnvSwitcher';
import { ThreadRow } from './sidebar/ThreadRow';

export interface ThreadSidebarProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly parallelSession?: ParallelSession;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly onCreateProjectThread?: (
    projectId: string,
    worktree: boolean,
  ) => Promise<{ threadId: string; branch?: string } | null>;
  readonly creatingProjectThread?: boolean;
  readonly onOpenGit?: () => void;
  readonly envKind: 'local' | 'wsl';
  readonly onToggleEnv: () => void;
}

function readStoredMap(key: string): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

export function ThreadSidebar(props: ThreadSidebarProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [groupOpen, setGroupOpen] = createSignal(true);
  const [pinnedOpen, setPinnedOpen] = createSignal(true);
  const [archivedOpen, setArchivedOpen] = createSignal(true);
  const pinnedId = createUniqueId();
  const groupId = createUniqueId();
  const [filterMenuOpen, setFilterMenuOpen] = createSignal(false);
  let filterAnchorEl: HTMLButtonElement | undefined;
  const [sortByTitle, setSortByTitle] = createSignal(false);
  const [showPinned, setShowPinned] = createSignal(true);
  const [showActive, setShowActive] = createSignal(true);
  const [showArchived, setShowArchived] = createSignal(false);
  const [openMenuThreadId, setOpenMenuThreadId] = createSignal<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = createSignal<string | null>(null);
  const [renameDraft, setRenameDraft] = createSignal('');
  const [titleOverrides, setTitleOverrides] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadTitles'),
  );
  const [threadProjects, setThreadProjects] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadProjects'),
  );
  const [threadWorktrees, setThreadWorktrees] = createSignal<Record<string, string>>(
    readStoredMap('usagii.threadWorktrees'),
  );
  const [addProjectOpen, setAddProjectOpen] = createSignal(false);
  const [addingProject, setAddingProject] = createSignal(false);
  let addProjectAnchorEl: HTMLButtonElement | undefined;

  const projectsList = () => props.workspaceSession?.projects() ?? [];
  const activeProjectId = () => props.workspaceSession?.activeProjectId() ?? null;
  const projectIds = createMemo(() => new Set(projectsList().map((project) => project.projectId)));

  const assignThreadProject = (threadId: string, projectId: string): void => {
    setThreadProjects((prev) => {
      const updated = { ...prev, [threadId]: projectId };
      try {
        window.localStorage.setItem('usagii.threadProjects', JSON.stringify(updated));
      } catch {
        // Ignore storage quota errors.
      }
      return updated;
    });
  };

  const assignThreadWorktree = (threadId: string, branchOrPath: string): void => {
    setThreadWorktrees((prev) => {
      const updated = { ...prev, [threadId]: branchOrPath };
      try {
        window.localStorage.setItem('usagii.threadWorktrees', JSON.stringify(updated));
      } catch {
        // Ignore storage quota errors.
      }
      return updated;
    });
  };

  const threadWorktreeLabel = (item: ThreadListItem): string | null => {
    const stored = threadWorktrees()[item.threadId];
    if (stored) return stored;
    if (props.session.activeThreadId() === item.threadId) {
      const wt = props.workspaceSession?.activeWorktreePath() ?? null;
      const root = projectsList().find((p) => p.projectId === activeProjectId())?.rootPath ?? null;
      if (wt && root && wt !== root) {
        return props.workspaceSession?.gitStatus()?.branch || wt.split(/[\\/]/).pop() || wt;
      }
    }
    return null;
  };

  const createProjectThread = async (projectId: string, worktree: boolean): Promise<void> => {
    const created = await props.onCreateProjectThread?.(projectId, worktree);
    if (!created) return;
    assignThreadProject(created.threadId, projectId);
    if (created.branch) assignThreadWorktree(created.threadId, created.branch);
  };

  const displayTitle = (item: ThreadListItem): string =>
    titleOverrides()[item.threadId] || item.title;

  const commitRename = (threadId: string): void => {
    if (renamingThreadId() !== threadId) return;
    const next = renameDraft().trim();
    setRenamingThreadId(null);
    if (!next) return;
    setTitleOverrides((prev) => {
      const updated = { ...prev, [threadId]: next };
      try {
        window.localStorage.setItem('usagii.threadTitles', JSON.stringify(updated));
      } catch {
        // Ignore storage quota errors.
      }
      return updated;
    });
  };

  const syncSessionFilter = (pinned: boolean, active: boolean, archived: boolean): void => {
    if (archived && (active || pinned)) {
      void props.session.setFilter('all');
    } else if (archived && !active && !pinned) {
      void props.session.setFilter('archived');
    } else if (pinned && !active && !archived) {
      void props.session.setFilter('pinned');
    } else {
      void props.session.setFilter('active');
    }
  };

  const handleNewThread = (): void => {
    void props.session.createAndOpenThread(t('chat.threads.newTitle'));
  };

  const sortThreads = (list: readonly ThreadListItem[]): ThreadListItem[] => {
    const copy = [...list];
    if (sortByTitle()) {
      copy.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)));
    }
    return copy;
  };

  const visibleThreads = props.session.threads;

  const threadReviewStatus = (item: ThreadListItem): ThreadReviewStatus => {
    if (item.reviewStatus) return item.reviewStatus;
    if (item.activeTurnId !== null) return 'running';
    if (
      props.session.activeThreadId() === item.threadId &&
      props.session.pendingApprovals().length > 0
    ) {
      return 'needs_input';
    }
    if (
      props.session.activeThreadId() === item.threadId &&
      props.session.activeThread()?.turns.some((turn) => turn.needsReview)
    ) {
      return 'needs_review';
    }
    return 'idle';
  };

  const pinnedThreads = (): ThreadListItem[] =>
    sortThreads(visibleThreads().filter((item) => item.pinned && !item.archived));

  const activeThreads = (): ThreadListItem[] =>
    sortThreads(
      visibleThreads().filter((item) => !item.archived && (!showPinned() || !item.pinned)),
    );

  const workspaceThreads = createMemo(() =>
    activeThreads().filter((item) => !projectIds().has(threadProjects()[item.threadId] ?? '')),
  );

  const archivedThreads = (): ThreadListItem[] =>
    sortThreads(visibleThreads().filter((item) => item.archived));

  const renderThreadRow = (item: ThreadListItem): JSX.Element => (
    <ThreadRow
      item={item}
      title={displayTitle(item)}
      worktreeLabel={threadWorktreeLabel(item)}
      status={threadReviewStatus(item)}
      selected={props.session.activeThreadId() === item.threadId}
      menuOpen={openMenuThreadId() === item.threadId}
      renaming={renamingThreadId() === item.threadId}
      renameDraft={renameDraft()}
      onSelect={() => void props.session.selectThread(item.threadId)}
      onToggleMenu={() =>
        setOpenMenuThreadId((prev) => (prev === item.threadId ? null : item.threadId))
      }
      onCloseMenu={() => setOpenMenuThreadId(null)}
      onPinToggle={() => void props.session.pinThread(item.threadId, !item.pinned)}
      onArchiveToggle={() => void props.session.archiveThread(item.threadId, !item.archived)}
      onStartRename={() => {
        setRenameDraft(displayTitle(item));
        setRenamingThreadId(item.threadId);
      }}
      onRenameDraftChange={setRenameDraft}
      onCommitRename={() => commitRename(item.threadId)}
      onCancelRename={() => setRenamingThreadId(null)}
    />
  );

  return (
    <aside
      aria-label={t('chat.threads.heading')}
      class="w-sidebar shrink-0 h-full min-h-0 flex flex-col gap-2 px-3 pb-3 pt-0 bg-bg-subtle overflow-hidden"
    >
      <div class="ura-sidebar-header flex items-center justify-start gap-1 pr-9 shrink-0">
        <div class="flex items-center gap-1 shrink-0">
          <Show when={props.workspaceSession || props.onCreateProjectThread}>
            <ChromeIconButton
              ref={(el) => {
                addProjectAnchorEl = el;
              }}
              variant="toolbar"
              ariaLabel={t('chat.threads.addProject')}
              title={t('chat.threads.addProject')}
              ariaHasPopup="menu"
              ariaExpanded={addProjectOpen()}
              disabled={addingProject()}
              onClick={() => setAddProjectOpen((prev) => !prev)}
              icon={() => <FolderPlus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            />
            <AddProjectPopover
              open={addProjectOpen()}
              anchorEl={() => addProjectAnchorEl}
              workspaceSession={props.workspaceSession}
              pickDirectory={props.pickDirectory}
              activeProjectId={activeProjectId()}
              hasCreateProjectThread={Boolean(props.onCreateProjectThread)}
              creatingProjectThread={props.creatingProjectThread}
              onCreateWorktree={(projectId) => void createProjectThread(projectId, true)}
              onBusyChange={setAddingProject}
              onClose={() => setAddProjectOpen(false)}
            />
          </Show>
          <ChromeIconButton
            variant="toolbar"
            ariaLabel={t('chat.threads.new')}
            title={t('chat.threads.new')}
            onClick={handleNewThread}
            icon={() => <SquarePen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
          />
        </div>
      </div>

      <div class="ura-sidebar-search shrink-0">
        <Search class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
        <input
          id="chat-thread-search"
          type="search"
          aria-label={t('chat.threads.searchLabel')}
          placeholder={t('chat.threads.searchPlaceholder')}
          value={props.session.searchQuery()}
          onInput={(ev) => {
            void props.session.search(ev.currentTarget.value);
          }}
          class={`${UNIVERSAL_BARE_INPUT_CLASS} text-caption`}
        />
        <Show when={props.session.searchQuery().length > 0}>
          <button
            type="button"
            aria-label={t('primitive.clear')}
            data-icon-size="14"
            onClick={() => {
              void props.session.search('');
            }}
            class="ura-sidebar-filter-btn ura-icon-pressable"
          >
            <X class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
          </button>
        </Show>
        <button
          ref={filterAnchorEl}
          type="button"
          aria-label={t('chat.threads.filterLabel')}
          aria-haspopup="dialog"
          aria-expanded={filterMenuOpen() ? 'true' : 'false'}
          title={t('chat.threads.filterLabel')}
          data-icon-size="14"
          data-active={
            sortByTitle() || showArchived() || !showPinned() || !showActive() ? 'true' : undefined
          }
          onClick={() => setFilterMenuOpen((prev) => !prev)}
          class="ura-sidebar-filter-btn ura-icon-pressable"
        >
          <SlidersHorizontal class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
        </button>
        <GlassPopover
          open={filterMenuOpen()}
          onClose={() => setFilterMenuOpen(false)}
          role="dialog"
          ariaLabel={t('chat.threads.filterLabel')}
          placement="down"
          align="end"
          shadow
          anchorEl={() => filterAnchorEl}
          class="ura-thread-menu p-2 flex flex-col gap-2"
        >
          <button
            type="button"
            aria-pressed={sortByTitle() ? 'true' : 'false'}
            onClick={() => setSortByTitle((prev) => !prev)}
            class="ura-thread-menu-item"
          >
            <ArrowUpDown class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{t('chat.threads.sort')}</span>
          </button>
          <hr class="ura-thread-menu-sep" />
          <Checkbox
            id="filter-section-pinned"
            label={t('chat.threads.filter.pinned')}
            checked={showPinned()}
            onChange={(checked) => {
              setShowPinned(checked);
              syncSessionFilter(checked, showActive(), showArchived());
            }}
          />
          <Checkbox
            id="filter-section-active"
            label={t('chat.threads.filter.active')}
            checked={showActive()}
            onChange={(checked) => {
              setShowActive(checked);
              syncSessionFilter(showPinned(), checked, showArchived());
            }}
          />
          <Checkbox
            id="filter-section-archived"
            label={t('chat.threads.filter.archived')}
            checked={showArchived()}
            onChange={(checked) => {
              setShowArchived(checked);
              syncSessionFilter(showPinned(), showActive(), checked);
            }}
          />
        </GlassPopover>
      </div>

      <div class="flex-1 min-h-0 overflow-y-auto scrollbar-ura flex flex-col gap-1">
        <Show
          when={props.session.searchQuery().trim().length > 0}
          fallback={
            <div class="flex flex-col gap-1">
              <Show when={showPinned() && pinnedThreads().length > 0}>
                <div class="ura-sidebar-group">
                  <button
                    type="button"
                    aria-expanded={pinnedOpen() ? 'true' : 'false'}
                    aria-controls={pinnedId}
                    onClick={() => setPinnedOpen((prev) => !prev)}
                    class="ura-sidebar-group-header"
                  >
                    <span class="inline-flex items-center gap-1.5 min-w-0">
                      <ChevronRight
                        class="ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
                        data-open={pinnedOpen() ? 'true' : undefined}
                        aria-hidden="true"
                      />
                      <Pin
                        class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                        aria-hidden="true"
                      />
                      <span class="truncate">{t('chat.threads.section.pinned')}</span>
                    </span>
                    <span class="ura-sidebar-group-count">{String(pinnedThreads().length)}</span>
                  </button>
                  <Collapse id={pinnedId} open={pinnedOpen()}>
                    <div class="ura-sidebar-group-body">
                      <ul class="ura-thread-list">
                        <For each={pinnedThreads()}>{renderThreadRow}</For>
                      </ul>
                    </div>
                  </Collapse>
                </div>
              </Show>

              <For each={projectsList()}>
                {(proj) => (
                  <ProjectThreadGroup
                    projectId={proj.projectId}
                    projectName={proj.name}
                    showActive={showActive()}
                    threads={activeThreads().filter(
                      (item) => threadProjects()[item.threadId] === proj.projectId,
                    )}
                    canCreateThread={Boolean(props.onCreateProjectThread)}
                    creatingProjectThread={props.creatingProjectThread}
                    onSelectProject={() =>
                      void props.workspaceSession?.selectProject(proj.projectId)
                    }
                    onCreateThread={(worktree) =>
                      void createProjectThread(proj.projectId, worktree)
                    }
                    renderThreadRow={renderThreadRow}
                  />
                )}
              </For>

              <Show when={showActive()}>
                <div class="ura-sidebar-group">
                  <button
                    type="button"
                    aria-expanded={groupOpen() ? 'true' : 'false'}
                    aria-controls={groupId}
                    onClick={() => setGroupOpen((prev) => !prev)}
                    class="ura-sidebar-group-header"
                  >
                    <span class="inline-flex items-center gap-1.5 min-w-0">
                      <ChevronRight
                        class="ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
                        data-open={groupOpen() ? 'true' : undefined}
                        aria-hidden="true"
                      />
                      <Folder
                        class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                        aria-hidden="true"
                      />
                      <span class="truncate">{t('chat.threads.projectGroup')}</span>
                    </span>
                    <span class="ura-sidebar-group-count">{String(workspaceThreads().length)}</span>
                  </button>

                  <Collapse id={groupId} open={groupOpen()}>
                    <div class="ura-sidebar-group-body">
                      <Show
                        when={workspaceThreads().length > 0}
                        fallback={
                          <p class="m-0 px-2 py-1.5 text-caption text-fg-muted">
                            {t('chat.threads.empty')}
                          </p>
                        }
                      >
                        <ul class="ura-thread-list">
                          <For each={workspaceThreads()}>{renderThreadRow}</For>
                        </ul>
                      </Show>
                    </div>
                  </Collapse>
                </div>
              </Show>

              <Show when={showArchived()}>
                <div class="ura-sidebar-group">
                  <button
                    type="button"
                    aria-expanded={archivedOpen() ? 'true' : 'false'}
                    onClick={() => setArchivedOpen((prev) => !prev)}
                    class="ura-sidebar-group-header"
                  >
                    <span class="inline-flex items-center gap-1.5 min-w-0">
                      <ChevronRight
                        class="ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
                        data-open={archivedOpen() ? 'true' : undefined}
                        aria-hidden="true"
                      />
                      <Archive
                        class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                        aria-hidden="true"
                      />
                      <span class="truncate">{t('chat.threads.section.archived')}</span>
                    </span>
                    <span class="ura-sidebar-group-count">{String(archivedThreads().length)}</span>
                  </button>
                  <Show when={archivedOpen()}>
                    <div class="ura-sidebar-group-body">
                      <ul class="ura-thread-list">
                        <For each={archivedThreads()}>{renderThreadRow}</For>
                      </ul>
                    </div>
                  </Show>
                </div>
              </Show>
            </div>
          }
        >
          <Show
            when={props.session.searchHits().length > 0}
            fallback={<p class="m-0 text-caption text-fg-muted">{t('chat.threads.searchEmpty')}</p>}
          >
            <For each={props.session.searchHits()}>
              {(hit: SearchHitItem) => (
                <button
                  type="button"
                  onClick={() => {
                    void props.session.jumpToSearchHit(hit);
                  }}
                  class="text-left p-2 rounded-panel border border-solid border-border-subtle bg-bg-elevated hover:bg-element-fill-hover flex flex-col gap-1 cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                >
                  <span class="text-body font-heading text-fg-primary truncate">
                    {titleOverrides()[hit.threadId] || hit.title}
                  </span>
                  <span class="text-caption text-fg-secondary break-words">{hit.excerpt}</span>
                </button>
              )}
            </For>
          </Show>
        </Show>
      </div>

      <SidebarEnvSwitcher envKind={props.envKind} onToggleEnv={props.onToggleEnv} />
    </aside>
  );
}
