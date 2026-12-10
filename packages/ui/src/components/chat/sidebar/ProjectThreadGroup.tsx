import type { JSX } from '@solidjs/web';
import type { ThreadListItem } from '@usagii/shared';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { ChevronRight, Folder, GitBranch, Plus } from '../../../primitives/icon';
import { Collapse } from '../../../primitives/motion';
import { usePrimitiveTranslate } from '../../primitives/shared';

export interface ProjectThreadGroupProps {
  readonly projectId: string;
  readonly projectName: string;
  readonly showActive: boolean;
  readonly threads: readonly ThreadListItem[];
  readonly canCreateThread: boolean;
  readonly creatingProjectThread?: boolean;
  readonly onSelectProject: () => void;
  readonly onCreateThread: (worktree: boolean) => void;
  readonly renderThreadRow: (item: ThreadListItem) => JSX.Element;
}

/** Collapsible sidebar group for a single project with worktree and new-thread actions. */
export function ProjectThreadGroup(props: ProjectThreadGroupProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [projectOpen, setProjectOpen] = createSignal(true);
  const projectGroupId = createUniqueId();

  return (
    <div class="ura-sidebar-group">
      <div class="ura-sidebar-group-header ura-sidebar-project-header">
        <Show when={props.showActive}>
          <button
            type="button"
            aria-label={t('chat.threads.projectThreads', { project: props.projectName })}
            aria-expanded={projectOpen() ? 'true' : 'false'}
            aria-controls={projectGroupId}
            data-icon-size="14"
            onClick={() => setProjectOpen((prev) => !prev)}
            class="ura-sidebar-group-toggle ura-icon-pressable"
          >
            <ChevronRight
              class="ura-chevron ura-sidebar-group-chev stroke-icon w-3 h-3 shrink-0"
              data-open={projectOpen() ? 'true' : undefined}
              aria-hidden="true"
            />
          </button>
        </Show>
        <button
          type="button"
          onClick={() => props.onSelectProject()}
          class="flex-1 min-w-0 inline-flex items-center gap-1.5 border-0 bg-transparent p-0 text-left text-caption font-label text-fg-primary cursor-pointer"
        >
          <Folder class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden="true" />
          <span class="truncate">{props.projectName}</span>
        </button>
        <div class="ura-sidebar-group-trail">
          <span class="ura-sidebar-group-count ura-sidebar-project-count">
            {String(props.threads.length)}
          </span>
          <Show when={props.canCreateThread}>
            <div class="ura-sidebar-project-actions">
              <button
                type="button"
                aria-label={t('chat.threads.newWorktreeInProject', {
                  project: props.projectName,
                })}
                title={t('chat.threads.newWorktree')}
                data-icon-size="14"
                disabled={props.creatingProjectThread}
                onClick={() => props.onCreateThread(true)}
                class="ura-sidebar-group-action ura-icon-pressable"
              >
                <GitBranch class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={t('chat.threads.newInProject', { project: props.projectName })}
                title={t('chat.threads.newInProject', { project: props.projectName })}
                data-icon-size="14"
                disabled={props.creatingProjectThread}
                onClick={() => props.onCreateThread(false)}
                class="ura-sidebar-group-action ura-icon-pressable"
              >
                <Plus class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
              </button>
            </div>
          </Show>
        </div>
      </div>
      <Collapse id={projectGroupId} open={props.showActive && projectOpen()}>
        <div class="ura-sidebar-group-body">
          <ul class="ura-thread-list">
            <For each={props.threads}>{(item) => props.renderThreadRow(item)}</For>
          </ul>
        </div>
      </Collapse>
    </div>
  );
}
