import type { JSX } from '@solidjs/web';
import { createSignal, Show } from 'solid-js';
import type { DirectoryPickerFn } from '../../../lib/file-picker';
import type { WorkspaceSession } from '../../../lib/workspace-session';
import { Folder, GitBranch, Plus } from '../../../primitives/icon';
import { GlassPopover } from '../../../primitives/overlay';
import { Button, Input } from '../../primitives';
import { spawnToast, usePrimitiveTranslate } from '../../primitives/shared';

export interface AddProjectPopoverProps {
  readonly open: boolean;
  readonly anchorEl: () => HTMLElement | undefined;
  readonly workspaceSession?: WorkspaceSession;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly activeProjectId: string | null;
  readonly hasCreateProjectThread: boolean;
  readonly creatingProjectThread?: boolean;
  readonly onCreateWorktree: (projectId: string) => void;
  readonly onBusyChange: (busy: boolean) => void;
  readonly onClose: () => void;
}

/** Origin-blooming popover for spawning a worktree thread or adding a local/cloned/blank project. */
export function AddProjectPopover(props: AddProjectPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [mode, setMode] = createSignal<'menu' | 'git' | 'blank' | 'local'>('menu');
  const [inputPath, setInputPath] = createSignal('');
  const [inputName, setInputName] = createSignal('');
  const [inputUrl, setInputUrl] = createSignal('');
  const [adding, setAdding] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const setBusy = (next: boolean): void => {
    setAdding(next);
    props.onBusyChange(next);
  };

  const closeReset = (): void => {
    if (adding()) return;
    setError(null);
    setMode('menu');
    props.onClose();
  };

  const handleImportLocalProject = async (): Promise<void> => {
    if (props.pickDirectory) {
      const workspace = props.workspaceSession;
      if (!workspace || adding()) return;
      props.onClose();
      setBusy(true);
      try {
        const picked = await props.pickDirectory(t('chat.threads.addProject.local'));
        if (picked && !(await workspace.importProject(picked))) {
          spawnToast('error', t('chat.threads.addProject.failed'));
        }
      } catch {
        spawnToast('error', t('chat.threads.addProject.failed'));
      } finally {
        setBusy(false);
      }
      return;
    }
    setError(null);
    setMode('local');
  };

  const submitForm = async (): Promise<void> => {
    const workspace = props.workspaceSession;
    const currentMode = mode();
    const rootPath = inputPath().trim();
    const name = inputName().trim() || undefined;
    const url = inputUrl().trim();
    if (!workspace || currentMode === 'menu' || !rootPath || adding()) return;
    if (currentMode === 'git' && !/^(?:https|ssh):\/\//.test(url)) {
      setError(t('chat.threads.addProject.invalidUrl'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok =
        currentMode === 'local'
          ? await workspace.importProject(rootPath)
          : await workspace.createProject(
              currentMode === 'git'
                ? { mode: 'clone', rootPath, url }
                : { mode: 'blank', rootPath, name },
            );
      if (!ok) {
        const code = workspace.errorCode();
        const keys = {
          destination_exists: 'chat.threads.addProject.destinationExists',
          destination_unavailable: 'chat.threads.addProject.destinationUnavailable',
          invalid_clone_url: 'chat.threads.addProject.invalidUrl',
          invalid_worktree: 'chat.threads.addProject.invalidPath',
        } as const;
        const key = Object.entries(keys).find(([errorCode]) => errorCode === code)?.[1];
        setError(t(key ?? 'chat.threads.addProject.failed'));
        return;
      }
      setInputPath('');
      setInputName('');
      setInputUrl('');
      setMode('menu');
      props.onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <GlassPopover
      open={props.open}
      onClose={closeReset}
      role="dialog"
      ariaLabel={t('chat.threads.addProject')}
      placement="down"
      align="start"
      shadow
      originBloom
      anchorEl={props.anchorEl}
      class="ura-add-project-popover p-2 flex flex-col gap-1"
    >
      <Show
        when={mode() === 'menu'}
        fallback={
          <form
            aria-busy={adding() ? 'true' : 'false'}
            class="flex flex-col gap-2 p-1"
            onSubmit={(event) => {
              event.preventDefault();
              void submitForm();
            }}
          >
            <Show when={mode() === 'git'}>
              <Input
                label={t('chat.threads.addProject.git')}
                value={inputUrl()}
                onInput={setInputUrl}
                placeholder={t('chat.threads.addProject.urlPlaceholder')}
                disabled={adding()}
                required
                spellcheck={false}
              />
            </Show>
            <Show when={mode() === 'blank'}>
              <Input
                label={t('chat.threads.addProject.namePlaceholder')}
                value={inputName()}
                onInput={setInputName}
                placeholder={t('chat.threads.addProject.namePlaceholder')}
                disabled={adding()}
              />
            </Show>
            <Input
              label={t(
                mode() === 'local'
                  ? 'chat.threads.addProject.pathPlaceholder'
                  : 'chat.threads.addProject.destination',
              )}
              value={inputPath()}
              onInput={setInputPath}
              placeholder={t('chat.threads.addProject.pathPlaceholder')}
              disabled={adding()}
              required
            />
            <Show when={error()}>
              <p role="alert" class="m-0 text-caption text-fg-primary">
                {error()}
              </p>
            </Show>
            <div class="flex items-center justify-end gap-2">
              <Button
                size="xs"
                variant="ghost"
                disabled={adding()}
                onClick={() => {
                  setError(null);
                  setMode('menu');
                }}
              >
                {t('preview.dialog.cancel')}
              </Button>
              <Button
                type="submit"
                size="xs"
                variant="primary"
                disabled={
                  adding() || !inputPath().trim() || (mode() === 'git' && !inputUrl().trim())
                }
              >
                {t(
                  adding() ? 'chat.threads.addProject.pending' : 'chat.threads.addProject.confirm',
                )}
              </Button>
            </div>
          </form>
        }
      >
        <Show when={props.hasCreateProjectThread}>
          <button
            type="button"
            disabled={!props.activeProjectId || props.creatingProjectThread}
            onClick={() => {
              const projectId = props.activeProjectId;
              if (projectId) {
                props.onClose();
                props.onCreateWorktree(projectId);
              }
            }}
            class="ura-thread-menu-item"
          >
            <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{t('chat.threads.newWorktree')}</span>
          </button>
          <Show when={props.workspaceSession}>
            <hr class="ura-thread-menu-sep" />
          </Show>
        </Show>
        <Show when={props.workspaceSession}>
          <button
            type="button"
            onClick={() => {
              void handleImportLocalProject();
            }}
            class="ura-thread-menu-item"
          >
            <Folder class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span class="flex flex-col min-w-0">
              <span>{t('chat.threads.addProject.local')}</span>
              <span class="text-caption text-fg-muted">
                {t('chat.threads.addProject.localDesc')}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode('git');
            }}
            class="ura-thread-menu-item"
          >
            <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span class="flex flex-col min-w-0">
              <span>{t('chat.threads.addProject.git')}</span>
              <span class="text-caption text-fg-muted">{t('chat.threads.addProject.gitDesc')}</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setMode('blank');
            }}
            class="ura-thread-menu-item"
          >
            <Plus class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
            <span class="flex flex-col min-w-0">
              <span>{t('chat.threads.addProject.blank')}</span>
              <span class="text-caption text-fg-muted">
                {t('chat.threads.addProject.blankDesc')}
              </span>
            </span>
          </button>
        </Show>
      </Show>
    </GlassPopover>
  );
}
