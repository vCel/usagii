import type { JSX } from '@solidjs/web';
import type { ExternalAppCategory, ExternalAppEntry, ExternalAppId } from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Button, Input } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { IconButton } from '../../primitives/controls/IconButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { SplitMenuButton, type SplitMenuItem } from '../../primitives/controls/SplitMenuButton';
import { EmptyState } from '../../primitives/display';
import {
  ArrowUp,
  Code,
  Copy,
  ExternalLink,
  FileText,
  Folder,
  GitBranch,
  History,
  Terminal,
} from '../../primitives/icon';
import { toast } from '../../primitives/overlay/GlassToastHost';

const INITIAL_TREE_BATCH = 50;
const INITIAL_LINE_BATCH = 400;

/** Props for {@link FileExplorerPane}. */
export interface FileExplorerPaneProps {
  readonly session: WorkspaceSession;
  /**
   * - `'sidebar'`: Left-docked file tree only (clicking a file notifies `onSelectFile` to open preview on the right).
   * - `'preview'`: Right-pane file preview with joined `Open | v` SplitMenuButton (falls back to tree if no file selected).
   * - `'combined'`: Both tree and preview (default for standalone mounts and tests).
   */
  readonly mode?: 'combined' | 'sidebar' | 'preview';
  readonly onSelectFile?: (relPath: string) => void;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: (relPath: string) => void;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function appCategoryIcon(category: ExternalAppCategory): () => JSX.Element {
  if (category === 'explorer') {
    return () => <Folder class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
  if (category === 'terminal') {
    return () => <Terminal class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
  return () => <Code class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
}

function copyTextToClipboard(text: string): void {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined);
  }
}

function joinAbsolutePath(root: string, relPath: string): string {
  const usesBackslash = root.includes('\\') && !root.startsWith('/');
  const sep = usesBackslash ? '\\' : '/';
  const trimmedRoot = root.replace(/[\\/]+$/, '');
  const normalizedRel = relPath.replaceAll(usesBackslash ? '/' : '\\', sep).replace(/^[\\/]+/, '');
  return normalizedRel ? `${trimmedRoot}${sep}${normalizedRel}` : trimmedRoot;
}

/**
 * @primitive FileExplorerPane
 * @invariants
 * - Feature consumer mounted in `<SecondaryDrawerHost />` (`mode="sidebar"`) and `<RightSplitHost />` (`mode="preview"` / `'combined'`).
 * - Delegates scrolling to `<SmartScrollArea />` and external desktop-app launching to `<SplitMenuButton />` backed by dynamically probed host apps.
 * - Lazy-batches directory entries (`50`) and file preview lines (`400`) to prevent main-thread spikes on large repos or files.
 * - Zero raw `<button>`/`<input>`, inline styles, or custom layout chrome.
 * @consumers `<SecondaryDrawerHost />`, `<RightSplitHost />`, `RightPaneRegistry`, `AppShell.tsx`
 */
export function FileExplorerPane(props: FileExplorerPaneProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [filterText, setFilterText] = createSignal('');
  const [treeLimit, setTreeLimit] = createSignal(INITIAL_TREE_BATCH);
  const [lineLimit, setLineLimit] = createSignal(INITIAL_LINE_BATCH);
  const [wrapLines, setWrapLines] = createSignal(true);

  const mode = () => props.mode ?? 'combined';

  createEffect(
    () => undefined,
    () => {
      void props.session.loadExternalApps?.();
    },
  );

  const parentRelPath = (): string => {
    const current = props.session.explorerRelPath();
    if (!current) return '';
    const idx = current.lastIndexOf('/');
    return idx > 0 ? current.slice(0, idx) : '';
  };

  const gitFlagByPath = createMemo(() => {
    const map = new Map<string, string>();
    for (const entry of props.session.gitStatus?.()?.entries ?? []) {
      const code =
        entry.worktreeStatus !== ' ' && entry.worktreeStatus !== ''
          ? entry.worktreeStatus
          : entry.indexStatus;
      const key = entry.path.replaceAll('\\', '/');
      if (code === '?' || code === 'A') map.set(key, 'A');
      else if (code === 'D') map.set(key, 'D');
      else map.set(key, 'M');
    }
    return map;
  });

  const filteredEntries = createMemo(() => {
    const query = filterText().trim().toLowerCase();
    const all = props.session.explorerEntries();
    if (!query) return all;
    return all.filter((entry) => entry.name.toLowerCase().includes(query));
  });

  const visibleEntries = createMemo(() => filteredEntries().slice(0, treeLimit()));

  const detectedApps = (): readonly ExternalAppEntry[] => props.session.externalApps?.() ?? [];
  const defaultAppId = (): ExternalAppId | null => props.session.defaultExternalAppId?.() ?? null;
  const defaultApp = (): ExternalAppEntry | undefined =>
    detectedApps().find((a) => a.id === defaultAppId()) ?? detectedApps()[0];
  /** The host's own file manager (File Explorer / Finder / Files), only when it was detected. */
  const fileManagerApp = (): ExternalAppEntry | undefined =>
    detectedApps().find((a) => a.id === 'file-explorer');

  const openExternalWithFeedback = async (
    relPath?: string,
    appId?: ExternalAppId,
  ): Promise<void> => {
    if (!props.session.openExternal) return;
    const opened = await props.session.openExternal(relPath, appId);
    if (!opened) {
      toast.error(t('git.explorer.openFailed'));
    }
  };

  const buildOpenMenuItems = (): readonly SplitMenuItem[] => {
    const apps = detectedApps();
    const defId = defaultAppId();
    const items: SplitMenuItem[] = [];

    const ides = apps.filter((a) => a.category === 'ide');
    for (const app of ides) {
      items.push({
        id: `app:${app.id}`,
        label: app.id === defId ? t('git.explorer.openInApp', { app: app.label }) : app.label,
        section: t('git.explorer.sectionIdes'),
        icon: appCategoryIcon(app.category),
        isDefault: app.id === defId,
      });
    }

    const explorersAndTerms = apps.filter(
      (a) => a.category === 'explorer' || a.category === 'terminal',
    );
    for (const app of explorersAndTerms) {
      items.push({
        id: `app:${app.id}`,
        label: t('git.explorer.openInApp', { app: app.label }),
        section: t('git.explorer.sectionExplorersTerminals'),
        icon: appCategoryIcon(app.category),
        isDefault: !ides.length && app.id === defId,
      });
    }

    items.push(
      {
        id: 'copy-abs',
        label: t('git.explorer.copyAbsPath'),
        section: t('git.explorer.sectionFile'),
        icon: () => <Copy class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
      },
      {
        id: 'copy-rel',
        label: t('git.explorer.copyRelPath'),
        section: t('git.explorer.sectionFile'),
        icon: () => <Copy class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
      },
      {
        id: 'toggle-wrap',
        label: t('git.explorer.wrapLines'),
        section: t('git.explorer.sectionView'),
        checked: wrapLines(),
        icon: () => <FileText class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />,
      },
    );

    return items;
  };

  const handleOpenMenuSelect = (relPath: string, itemId: string): void => {
    if (itemId.startsWith('app:')) {
      const appId = itemId.slice(4) as ExternalAppId;
      void openExternalWithFeedback(relPath, appId);
      return;
    }
    if (itemId === 'copy-abs') {
      const root = props.session.activeWorktreePath() ?? '';
      copyTextToClipboard(joinAbsolutePath(root, relPath));
      return;
    }
    if (itemId === 'copy-rel') {
      copyTextToClipboard(relPath);
      return;
    }
    if (itemId === 'toggle-wrap') {
      setWrapLines((prev) => !prev);
    }
  };

  const renderTree = (): JSX.Element => (
    <div class="flex flex-col gap-2">
      <Input
        id={`explorer-filter-${mode()}`}
        label={t('git.tabs.explorer')}
        hideLabel
        placeholder={t('git.explorer.searchPlaceholder')}
        value={filterText()}
        onInput={(val) => {
          setFilterText(val);
          setTreeLimit(INITIAL_TREE_BATCH);
        }}
      />

      <div class="flex items-center justify-between gap-2 px-1">
        <span class="font-code text-caption text-fg-secondary truncate">
          {props.session.explorerRelPath() || '.'}
        </span>
        <div class="flex items-center gap-1 shrink-0">
          <Show when={props.session.explorerRelPath().length > 0}>
            <IconButton
              ariaLabel={t('git.explorer.up')}
              size="xs"
              radius="row"
              icon={<ArrowUp class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
              onClick={() => {
                setTreeLimit(INITIAL_TREE_BATCH);
                void props.session.openExplorerDir(parentRelPath());
              }}
            />
          </Show>
          <Show when={props.session.openExternal ? fileManagerApp() : undefined}>
            {(app) => (
              <IconButton
                ariaLabel={t('git.explorer.openInApp', { app: app().label })}
                size="xs"
                radius="row"
                icon={<ExternalLink class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
                onClick={() => {
                  void openExternalWithFeedback(
                    props.session.explorerRelPath() || undefined,
                    'file-explorer',
                  );
                }}
              />
            )}
          </Show>
          <Show when={mode() !== 'sidebar' ? props.onOpenGit : undefined}>
            {(onOpenGit) => (
              <Button variant="ghost" size="xs" onClick={() => onOpenGit()()}>
                <GitBranch class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t('shell.view.git')}</span>
              </Button>
            )}
          </Show>
        </div>
      </div>

      <Show
        when={visibleEntries().length > 0}
        fallback={<p class="m-0 px-2 py-2 text-caption text-fg-muted">{t('git.explorer.empty')}</p>}
      >
        <div class="flex flex-col gap-1">
          <For each={visibleEntries()}>
            {(entry) => {
              const isSelected = () =>
                !entry.isDir && props.session.previewFile()?.relPath === entry.relPath;
              const flag = () => gitFlagByPath().get(entry.relPath.replaceAll('\\', '/'));
              return (
                <ActionRow
                  data-explorer-entry={entry.relPath}
                  variant="compact"
                  ariaPressed={isSelected()}
                  onClick={() => {
                    if (entry.isDir) {
                      setTreeLimit(INITIAL_TREE_BATCH);
                      void props.session.openExplorerDir(entry.relPath);
                    } else {
                      setLineLimit(INITIAL_LINE_BATCH);
                      void props.session.openExplorerFile(entry.relPath);
                      props.onSelectFile?.(entry.relPath);
                    }
                  }}
                  class="justify-between w-full"
                >
                  <span class="inline-flex items-center gap-2 min-w-0 truncate">
                    <Show
                      when={entry.isDir}
                      fallback={
                        <FileText
                          class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                          aria-hidden="true"
                        />
                      }
                    >
                      <Folder
                        class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                        aria-hidden="true"
                      />
                    </Show>
                    <span class="truncate">{entry.name}</span>
                  </span>
                  <span class="inline-flex items-center gap-1.5 font-code text-caption text-fg-muted shrink-0">
                    <Show when={flag()}>
                      {(code) => (
                        <span
                          class={
                            code() === 'A'
                              ? 'text-status-success-fg font-heading'
                              : code() === 'D'
                                ? 'text-safety-error-fg font-heading'
                                : 'text-accent-fg font-heading'
                          }
                        >
                          {code()}
                        </span>
                      )}
                    </Show>
                    <Show when={!entry.isDir}>
                      <span>{formatByteSize(entry.sizeBytes)}</span>
                    </Show>
                  </span>
                </ActionRow>
              );
            }}
          </For>
          <Show when={filteredEntries().length > visibleEntries().length}>
            <Button
              size="xs"
              variant="ghost"
              onClick={() => setTreeLimit((prev) => prev + INITIAL_TREE_BATCH)}
            >
              {t('git.explorer.loadMoreEntries', {
                count: Math.min(
                  INITIAL_TREE_BATCH,
                  filteredEntries().length - visibleEntries().length,
                ),
                remaining: filteredEntries().length - visibleEntries().length,
              })}
            </Button>
          </Show>
        </div>
      </Show>
    </div>
  );

  const renderPreview = (): JSX.Element => (
    <Show
      when={props.session.previewFile()}
      fallback={
        <Show when={mode() === 'preview'} fallback={null}>
          <div class="flex flex-col gap-3 p-3">
            <p class="m-0 text-caption text-fg-muted">{t('git.explorer.selectToPreview')}</p>
            {renderTree()}
          </div>
        </Show>
      }
    >
      {(file) => {
        const lines = createMemo(() => file().content.split('\n'));
        const visibleLines = createMemo(() => lines().slice(0, lineLimit()));
        const primaryLabel = () => {
          const def = defaultApp();
          return def
            ? t('git.explorer.openInApp', { app: def.label })
            : t('git.explorer.openInDesktopApp');
        };
        const primaryIcon = () => {
          const def = defaultApp();
          return def
            ? appCategoryIcon(def.category)
            : () => <ExternalLink class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
        };
        return (
          <div
            data-explorer-preview={file().relPath}
            class="flex-1 min-h-0 flex flex-col bg-bg-canvas"
          >
            <div class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 ura-divider-b bg-bg-surface shrink-0">
              <div class="flex items-center gap-2 min-w-0">
                <span class="font-code text-caption text-fg-primary truncate">
                  {file().relPath}
                </span>
                <Show when={!file().isBinary}>
                  <span class="font-code text-caption text-fg-muted shrink-0">
                    {t('git.explorer.lineCount', { count: lines().length })}
                  </span>
                </Show>
                <Show when={file().truncated}>
                  <Badge tone="warning">{t('git.explorer.truncated')}</Badge>
                </Show>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    void props.session.loadBlame(file().relPath);
                    props.onOpenHistory?.(file().relPath);
                  }}
                >
                  <History class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t('git.explorer.blame')}</span>
                </Button>
                <SplitMenuButton
                  label={primaryLabel()}
                  textLabel={t('git.explorer.open')}
                  icon={primaryIcon()}
                  onClick={() => {
                    // Open exactly the app the label shows (the session may remember a
                    // different IDE than the engine's default).
                    void openExternalWithFeedback(file().relPath, defaultApp()?.id);
                  }}
                  menuLabel={t('git.explorer.chooseDesktopApp')}
                  items={buildOpenMenuItems()}
                  onSelect={(id) => handleOpenMenuSelect(file().relPath, id)}
                />
              </div>
            </div>

            <SmartScrollArea
              class="flex-1 min-h-0"
              viewportClass="p-3"
              watch={() => `${file().relPath}:${lineLimit()}`}
            >
              <Show
                when={!file().isBinary}
                fallback={
                  <p class="m-0 text-caption text-fg-muted">{t('git.explorer.binaryFile')}</p>
                }
              >
                <pre
                  class={
                    wrapLines()
                      ? 'm-0 font-code text-code text-fg-primary whitespace-pre-wrap break-words'
                      : 'm-0 font-code text-code text-fg-primary whitespace-pre overflow-x-auto'
                  }
                >
                  {visibleLines().join('\n')}
                </pre>
                <Show when={lines().length > visibleLines().length}>
                  <div class="pt-3">
                    <Button
                      size="xs"
                      variant="secondary"
                      onClick={() => setLineLimit((prev) => prev + INITIAL_LINE_BATCH)}
                    >
                      {t('git.explorer.loadMoreLines', {
                        count: Math.min(INITIAL_LINE_BATCH, lines().length - visibleLines().length),
                        remaining: lines().length - visibleLines().length,
                      })}
                    </Button>
                  </div>
                </Show>
              </Show>
            </SmartScrollArea>
          </div>
        );
      }}
    </Show>
  );

  return (
    <div
      data-file-explorer-pane="true"
      data-explorer-mode={mode()}
      class="flex-1 min-h-0 flex flex-col"
    >
      <Show
        when={props.session.activeWorktreePath()}
        fallback={
          <EmptyState
            icon={<Folder class="stroke-icon w-5 h-5" />}
            title={t('explorer.emptyTitle')}
            description={t('git.project.empty')}
          />
        }
      >
        <Show
          when={mode() === 'preview'}
          fallback={
            <SmartScrollArea class="flex-1 min-h-0" viewportClass="p-3">
              <div class="flex flex-col gap-3">
                {renderTree()}
                <Show when={mode() === 'combined'}>{renderPreview()}</Show>
              </div>
            </SmartScrollArea>
          }
        >
          {renderPreview()}
        </Show>
      </Show>
    </div>
  );
}
