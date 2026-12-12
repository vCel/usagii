import type { JSX } from '@solidjs/web';
import { Dynamic } from '@solidjs/web';
import { type SubagentProfile, type SubagentRunState, TERMINAL_PROFILE_IDS } from '@usagii/shared';
import {
  createEffect,
  createMemo,
  createSignal,
  Loading,
  lazy,
  onCleanup,
  Show,
  untrack,
} from 'solid-js';
import { SideChatDrawer } from './components/chat/SideChatDrawer';
import { ThreadSidebar } from './components/chat/ThreadSidebar';
import { Button, PrimitiveI18nProvider } from './components/primitives';
import { GlobalGlassTooltip, spawnToast } from './components/primitives/shared';
import { BrowserTabStrip } from './features/browser/BrowserTabStrip';
import { registerDefaultChatInlineBlocks } from './features/chat/ChatInlineBlocks';
import { formatDiffCommentBatch } from './features/diff/DiffCommentBar';
import { DiffWalkthroughPane } from './features/diff/DiffWalkthroughPane';
import { registerGenUiInlineBlocks } from './features/genui';
import {
  InspectorContent,
  type InspectorSubagentItem,
  InspectorTitlebarButton,
} from './features/inspector';
import { AutoVerifySettings } from './features/project-settings/AutoVerifySettings';
import { SubagentSideChatPane } from './features/subagents/SubagentSideChatPane';
import { createDemoTerminalIpc } from './features/terminal/demoTerminalIpc';
import { TerminalHeaderActions, TerminalKeyRow } from './features/terminal/TerminalChrome';
import { createTerminalSessions } from './features/terminal/terminalSessions';
import { registerJitInstallBlock } from './features/tools/JitInstallCard';
import { resolveRailUsageMeters } from './features/usage/railMeters';
import { UsageLimitRings } from './features/usage/UsageLimitRings';
import { createI18n } from './i18n/catalog';
import type { SupportedLocale } from './i18n/types';
import { type AhpClientPort, createAhpClient } from './lib/ahp-client';
import { createAppearanceSession } from './lib/appearance-session';
import { createAutomationSession } from './lib/automation-session';
import { createBrowserSettings } from './lib/browser-settings';
import { createBrowserShortcuts } from './lib/browser-shortcuts';
import { browserTabTitle } from './lib/browser-tab-title';
import { createChatSession } from './lib/chat-session';
import { createContextSession } from './lib/context-session';
import type { ProjectSettingsIpc } from './lib/engine-ipc';
import {
  AppearanceIpcError,
  type AutomationSessionIpc,
  type ChatSessionIpc,
  type ContextSessionIpc,
  type EngineIpc,
  type ExtensibilitySessionIpc,
  type OptionalToolsSessionIpc,
  type ParallelSessionIpc,
  type PayloadOf,
  type ProviderSessionIpc,
  type QualificationSessionIpc,
  type SubagentDispatchIpc,
  type WorkspaceSessionIpc,
} from './lib/engine-ipc';
import { createExtensibilitySession } from './lib/extensibility-session';
import type { DirectoryPickerFn, FilePickerFn } from './lib/file-picker';
import {
  resolveAutomationIpc,
  resolveBrowserStorage,
  resolveChatIpc,
  resolveContextIpc,
  resolveExtensibilityIpc,
  resolveOptionalToolsIpc,
  resolveParallelIpc,
  resolvePreviewIpc,
  resolvePreviewTabPort,
  resolveProviderIpc,
  resolveQualificationIpc,
  resolveWorkspaceIpc,
  type ShellIpcInput,
} from './lib/noop-ipc';
import { insertTextAt } from './lib/ordered-draft';
import { createParallelSession } from './lib/parallel-session';
import { createPreviewHistory } from './lib/preview-history';
import { connectKeyRelay, type PreviewIpcPort } from './lib/preview-ipc';
import { createPreviewSession } from './lib/preview-session';
import { createPreviewTabOwnership, createPreviewTabSession } from './lib/preview-tab-session';
import { createProjectSettings } from './lib/project-settings';
import { createProviderSession } from './lib/provider-session';
import { createQualificationSession } from './lib/qualification-session';
import { bindSpawnSlashCommands } from './lib/spawn-slash-commands';
import { type SubagentPromptPort, sendSubagentPrompt } from './lib/subagent-prompt';
import { createSubagentSession, type SubagentSessionIpcPort } from './lib/subagent-session';
import { createSubagentSettings, type SubagentSettingsIpcPort } from './lib/subagent-settings';
import { resolveSubagentSideChatPlacement } from './lib/subagent-side-chat';
import { createUsageRailSettings, type UsageRailSettingsIpcPort } from './lib/usage-rail-settings';
import { syncNativeWindowBackground } from './lib/window-background';
import {
  createLocalStorageLayoutPort,
  createWorkspaceLayout,
  type LayoutStoragePort,
  type LeftPanelId,
  SPLIT_RATIO_MAX,
  SPLIT_RATIO_MIN,
  type SplitPanelId,
  TERMINAL_HEIGHT_MAX_PX,
  TERMINAL_HEIGHT_MIN_PX,
} from './lib/workspace-layout';
import { createWorkspaceSession } from './lib/workspace-session';
import { AppearancePanel } from './pages/AppearancePanel';
import { AutomationPanel } from './pages/AutomationPanel';
import { BrowserSettingsPanel } from './pages/BrowserSettingsPanel';
import { ChatWorkspace } from './pages/ChatWorkspace';
import { ContextCachePanel } from './pages/ContextCachePanel';
import { Diagnostics } from './pages/Diagnostics';
import { ExtensionsPanel } from './pages/ExtensionsPanel';
import { HarnessesPanel } from './pages/HarnessesPanel';
import { ProvidersPanel } from './pages/ProvidersPanel';
import { QualificationPanel } from './pages/QualificationPanel';
import { RepoAgentImportPreview } from './pages/RepoAgentImportPreview';
import { SubagentsSettingsPanel } from './pages/SubagentsSettingsPanel';
import { UsageSettingsPanel } from './pages/UsageSettingsPanel';

const loadFileExplorerPane = () => import('./features/explorer/FileExplorerPane');
const loadTerminalView = () => import('./features/terminal/TerminalView');
const loadBrowserPreviewPanel = () => import('./pages/BrowserPreviewPanel');
const loadGitWorkspace = () => import('./pages/GitWorkspace');

const LazyFileExplorerPane = lazy(() =>
  loadFileExplorerPane().then((m) => ({ default: m.FileExplorerPane })),
);
const LazyTerminalView = lazy(() => loadTerminalView().then((m) => ({ default: m.TerminalView })));
const LazyBrowserPreviewPanel = lazy(() =>
  loadBrowserPreviewPanel().then((m) => ({ default: m.BrowserPreviewPanel })),
);
const LazyGitWorkspace = lazy(() => loadGitWorkspace().then((m) => ({ default: m.GitWorkspace })));

function preloadHeavyPaneModules(): void {
  void loadFileExplorerPane();
  void loadTerminalView();
  void loadBrowserPreviewPanel();
  void loadGitWorkspace();
}

import {
  ActivityRail,
  BottomDrawerHost,
  type BottomDrawerTabState,
  ChromeIconButton,
  GlassToastHost,
  type IndexLeaveGuardApi,
  IndexTabsHost,
  isModalOverlayActive,
  MAX_RIGHT_PANES,
  ModalHost,
  PaneLauncher,
  type RightPaneColumnState,
  type RightPaneTabState,
  RightSplitHost,
  SecondaryDrawerHost,
  WindowControls,
  WorkspaceShell,
} from './primitives';
import {
  Activity,
  Bot,
  Columns2,
  FolderOpen,
  Gauge,
  GitBranch,
  Globe,
  History,
  Home,
  Layers,
  Maximize,
  MessageSquare,
  Minimize,
  Palette,
  PanelLeft,
  PanelRight,
  Plug,
  Puzzle,
  Settings,
  ShieldCheck,
  SquareTerminal,
  Terminal,
  Workflow,
} from './primitives/icon';
import { isInstantMotion } from './primitives/motion';
import {
  createBottomPaneRegistry,
  createDrawerRegistry,
  createModalRegistry,
  createRightPaneRegistry,
  createSettingsRegistry,
  inlineBlockRegistry,
  type RightPaneKind,
  slashCommandRegistry,
  usageMeterRegistry,
} from './registries';
import { createTerminalProfileRegistry } from './registries/terminalProfileRegistry';
import { startThemeController } from './theme/apply-theme';
import type { MediaQueryPort, ResolvedAppearance } from './theme/media-queries';

/** `/spawn:` approval polling cadence, and how long to poll before the run is first seen. */
const DISPATCH_APPROVAL_POLL_MS = 1_000;
const DISPATCH_APPROVAL_UNSEEN_WATCH_MS = 130_000;

/** Production ports come from the entrypoint; tests inject fakes. */
export interface AppShellProps {
  readonly showDiagnostics?: boolean;
  readonly ipc: ShellIpcInput;
  readonly chatIpc?: ChatSessionIpc;
  /** Tauri bridge for the AHP relay (desktop only). Absent: chat stays on v1. */
  readonly ahpPort?: AhpClientPort;
  readonly workspaceIpc?: WorkspaceSessionIpc;
  readonly providerIpc?: ProviderSessionIpc;
  readonly parallelIpc?: ParallelSessionIpc;
  readonly extensibilityIpc?: ExtensibilitySessionIpc;
  readonly automationIpc?: AutomationSessionIpc;
  readonly qualificationIpc?: QualificationSessionIpc;
  readonly contextIpc?: ContextSessionIpc;
  readonly optionalToolsIpc?: OptionalToolsSessionIpc;
  readonly previewIpc?: PreviewIpcPort;
  readonly pickFile: FilePickerFn;
  readonly pickDirectory?: DirectoryPickerFn;
  readonly mediaPort: MediaQueryPort;
  readonly themeRoot: HTMLElement;
  readonly locale: SupportedLocale;
  /** Defaults to localStorage under `usagii.layout.v1`. */
  readonly layoutStorage?: LayoutStoragePort;
  /** Reopen the side pane at launch if it was open last time. Default false: the app starts with it closed. */
  readonly restoreSidePaneOnLaunch?: boolean;
}

type DrawerPanel = LeftPanelId;
type SettingsTab =
  | 'appearance'
  | 'browser'
  | 'project'
  | 'diagnostics'
  | 'providers'
  | 'harnesses'
  | 'context'
  | 'subagents'
  | 'usage'
  | 'extensions'
  | 'qualification';

export {
  createNoopAutomationIpc,
  createNoopChatIpc,
  createNoopContextIpc,
  createNoopExtensibilityIpc,
  createNoopParallelIpc,
  createNoopPreviewIpc,
  createNoopProviderIpc,
  createNoopQualificationIpc,
  createNoopWorkspaceIpc,
} from './lib/noop-ipc';

// Rounded so float noise from `1 - x` never reaches aria-valuemin/max.
const CHAT_SHARE_MIN = Math.round((1 - SPLIT_RATIO_MAX) * 1000) / 1000;
const CHAT_SHARE_MAX = Math.round((1 - SPLIT_RATIO_MIN) * 1000) / 1000;
const SPLIT_OVERLAY_BREAKPOINT_PX = 900;

/** Owns the single theme controller, appearance, chat, workspace, providers and preview sessions for every view. */
export function AppShell(props: AppShellProps): JSX.Element {
  const i18n = createI18n(props.locale);
  const showDiagnostics = (): boolean => props.showDiagnostics === true;
  const appearanceSession = createAppearanceSession(props.ipc);
  const ahpClient = props.ahpPort ? createAhpClient(props.ahpPort) : undefined;
  const authoritativeThreadBindings = new Map<
    string,
    { readonly rootPath: string; readonly distro: string | undefined }
  >();
  const rawChatIpc = resolveChatIpc(props);
  const chatIpc = {
    ...rawChatIpc,
    async setThreadWorktree(threadId: string, rootPath: string) {
      const result = await rawChatIpc.setThreadWorktree(threadId, rootPath);
      authoritativeThreadBindings.set(result.threadId, {
        rootPath: result.rootPath,
        distro: result.distro ?? undefined,
      });
      return result;
    },
  };
  const chatSession = createChatSession(chatIpc, {
    ...(ahpClient ? { ahp: ahpClient } : {}),
    renderMode: () => (appearanceSession.state().settings.visualResponses ? 'auto' : 'text-only'),
  });
  createEffect(
    () => undefined,
    () => {
      void ahpClient?.connect();
    },
  );
  onCleanup(() => ahpClient?.dispose());
  const workspaceIpc = resolveWorkspaceIpc(props);
  const workspaceSession = createWorkspaceSession(workspaceIpc);
  const parallelSession = createParallelSession(resolveParallelIpc(props));
  const providerSession = createProviderSession(resolveProviderIpc(props));
  const extensibilitySession = createExtensibilitySession(resolveExtensibilityIpc(props));
  const automationSession = createAutomationSession(resolveAutomationIpc(props));
  const qualificationSession = createQualificationSession(resolveQualificationIpc(props));
  const contextSession = createContextSession(resolveContextIpc(props));
  const optionalToolsIpc = resolveOptionalToolsIpc(props);
  createEffect(
    () => undefined,
    () => {
      const unregisterChatBlocks = registerDefaultChatInlineBlocks(inlineBlockRegistry);
      const unregisterGenUiBlocks = registerGenUiInlineBlocks(inlineBlockRegistry);
      const unregisterJitInstall = registerJitInstallBlock(inlineBlockRegistry, {
        onInstallAndContinue: async (toolId) => {
          if (!optionalToolsIpc) {
            throw new Error('Optional tools service is unavailable');
          }
          const spec = await optionalToolsIpc.installOptionalTool(toolId);
          if (spec.status !== 'ready') {
            throw new Error(spec.errorMessage ?? 'Optional tool installation failed');
          }
        },
      });
      return () => {
        unregisterChatBlocks();
        unregisterGenUiBlocks();
        unregisterJitInstall();
      };
    },
  );
  const previewIpc = resolvePreviewIpc(props);
  const previewSession = createPreviewSession({ ipc: previewIpc });
  const terminalProfiles = createTerminalProfileRegistry(
    TERMINAL_PROFILE_IDS.map((id) => ({ id, label: i18n.t(`terminal.profile.${id}`) })),
  );
  // Dev-only `?terminalDemo`: a fake shell so the terminal can be looked at in the browser build.
  const terminalDemo =
    Boolean(import.meta.env?.DEV) &&
    typeof location !== 'undefined' &&
    new URLSearchParams(location.search).has('terminalDemo');
  const terminalSessions = createTerminalSessions({
    ipc: terminalDemo ? createDemoTerminalIpc() : workspaceIpc,
    // The noop transport (browser dev build, tests) cannot spawn shells.
    available: () => terminalDemo || Boolean(props.workspaceIpc) || 'listProjects' in props.ipc,
    cwd: workspaceSession.activeWorktreePath,
    distro: () =>
      workspaceSession.projects().find((p) => p.projectId === workspaceSession.activeProjectId())
        ?.distro ?? undefined,
    openLink: (url) => {
      if (/^https?:\/\//i.test(url)) void previewIpc.openExternal?.(url);
    },
    // The last shell ended (e.g. `exit`): fold the drawer away like VS Code hides its panel.
    onEmpty: () => layout.setTerminalOpen(false),
  });
  onCleanup(() => terminalSessions.dispose());
  const terminalT = (key: `terminal.${string}`): string =>
    i18n.t(key as Parameters<typeof i18n.t>[0]);
  const browserStorage = resolveBrowserStorage();
  const browserSettings = createBrowserSettings(browserStorage);
  const subagentSettingsIpc: SubagentSettingsIpcPort | undefined =
    'getSubagentSettings' in props.ipc &&
    typeof props.ipc.getSubagentSettings === 'function' &&
    'setSubagentSettings' in props.ipc &&
    typeof props.ipc.setSubagentSettings === 'function'
      ? (props.ipc as unknown as SubagentSettingsIpcPort)
      : undefined;
  const subagentSettings = createSubagentSettings(browserStorage, subagentSettingsIpc);
  const usageRailSettingsIpc: UsageRailSettingsIpcPort | undefined =
    'getUsageRailSettings' in props.ipc &&
    typeof props.ipc.getUsageRailSettings === 'function' &&
    'setUsageRailSettings' in props.ipc &&
    typeof props.ipc.setUsageRailSettings === 'function'
      ? (props.ipc as unknown as UsageRailSettingsIpcPort)
      : undefined;
  const usageRailSettings = createUsageRailSettings(usageRailSettingsIpc);
  // The IPC port is fixed for the shell's lifetime: feature-detect it once.
  const projectSettingsIpc: ProjectSettingsIpc | undefined = untrack(() => {
    const ipc = props.ipc;
    return 'getProjectSettings' in ipc &&
      typeof ipc.getProjectSettings === 'function' &&
      'setProjectSettings' in ipc &&
      typeof ipc.setProjectSettings === 'function'
      ? (ipc as unknown as ProjectSettingsIpc)
      : undefined;
  });
  // Keyed by the active workspace root: the same root the engine verifies a thread's turns in.
  const projectSettings = createProjectSettings(
    workspaceSession.activeWorktreePath,
    projectSettingsIpc,
  );
  // Real sources only: `usageMeterRegistry` ships empty, so the rail tracker stays hidden until one registers.
  const railUsageMeters = createMemo(() =>
    resolveRailUsageMeters(
      usageMeterRegistry.list(),
      usageRailSettings.settings(),
      usageRailSettings.hydrated(),
    ),
  );
  const subagentSessionIpc: SubagentSessionIpcPort | undefined =
    'listSubagents' in props.ipc &&
    typeof props.ipc.listSubagents === 'function' &&
    'abortSubagent' in props.ipc &&
    typeof props.ipc.abortSubagent === 'function'
      ? (props.ipc as unknown as SubagentSessionIpcPort)
      : undefined;
  const subagentSession = createSubagentSession(subagentSessionIpc);
  subagentSession.bindActiveThread(chatSession.activeThreadId);
  // User-initiated subagent work: `/spawn:<role>` dispatch + manual Sync Repo Agents.
  const subagentDispatchIpc: SubagentDispatchIpc | undefined =
    'dispatchSubagent' in props.ipc &&
    typeof props.ipc.dispatchSubagent === 'function' &&
    'scanRepoAgents' in props.ipc &&
    typeof props.ipc.scanRepoAgents === 'function' &&
    'importRepoAgents' in props.ipc &&
    typeof props.ipc.importRepoAgents === 'function'
      ? (props.ipc as unknown as SubagentDispatchIpc)
      : undefined;
  if (subagentDispatchIpc) {
    const dispatchIpc = subagentDispatchIpc;
    bindSpawnSlashCommands({
      registry: slashCommandRegistry,
      settings: subagentSettings.settings,
      hydrated: subagentSettings.hydrated,
      activeThreadId: chatSession.activeThreadId,
      dispatch: (threadId, profileId, task) =>
        dispatchIpc.dispatchSubagent(threadId, profileId, task),
      harnessLabel: (harnessId) =>
        providerSession.harnesses().find((h) => h.manifest.harnessId === harnessId)?.manifest
          .displayName ?? harnessId,
      t: (key, params) => i18n.t(key, params),
      notify: (tone, message) => {
        spawnToast(tone, message);
      },
      onStarted: (threadId, runId) => watchDispatchApprovals(threadId, runId),
    });
  }
  /**
   * A `/spawn:` run's approvals (the write-role spawn gate and its child's edits) open without a
   * running turn, so no AHP gate event announces them: poll `approval.list` while the run is
   * pending/running, and for up to the engine's approval timeout before it is first seen.
   */
  function watchDispatchApprovals(threadId: string, runId: string): void {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const run = subagentSession.getRun(runId);
      const live = run ? run.status === 'pending' || run.status === 'running' : true;
      const expired = !run && Date.now() - startedAt > DISPATCH_APPROVAL_UNSEEN_WATCH_MS;
      void chatSession.refreshApprovals(threadId);
      // Self-terminating: stops once the run settles or was never seen within the timeout.
      if (!live || expired) clearInterval(timer);
    }, DISPATCH_APPROVAL_POLL_MS);
  }
  /** Sync Repo Agents preview state (scan result shown in `<ModalHost />`); `null` = closed. */
  const [repoImport, setRepoImport] = createSignal<{
    readonly rev: number;
    readonly result: PayloadOf<'subagents.repoAgents.scan.result'>;
    readonly includeForeign: boolean;
    readonly origin?: Element;
  } | null>(null);
  const [repoScanBusy, setRepoScanBusy] = createSignal(false);
  let repoImportRev = 0;
  const scanRepoAgents = async (includeForeign: boolean, origin?: Element): Promise<void> => {
    if (!subagentDispatchIpc || repoScanBusy()) return;
    setRepoScanBusy(true);
    try {
      const threadId = chatSession.activeThreadId();
      const result = await subagentDispatchIpc.scanRepoAgents({
        ...(threadId ? { threadId } : {}),
        includeForeign,
      });
      repoImportRev += 1;
      setRepoImport({
        rev: repoImportRev,
        result,
        includeForeign,
        origin: origin ?? repoImport()?.origin,
      });
    } catch {
      spawnToast('error', i18n.t('subagents.settings.sync.failed'));
    } finally {
      setRepoScanBusy(false);
    }
  };
  const importRepoAgentProfiles = async (
    profiles: readonly SubagentProfile[],
  ): Promise<boolean> => {
    if (!subagentDispatchIpc) return false;
    try {
      await subagentDispatchIpc.importRepoAgents([...profiles]);
      await subagentSettings.syncFromEngine();
      setRepoImport(null);
      spawnToast('success', i18n.t('subagents.import.done', { count: String(profiles.length) }));
      return true;
    } catch {
      return false;
    }
  };
  const previewTabPort = resolvePreviewTabPort(previewIpc);
  // Both browser panes share one native tab host and one event stream; the ownership registry
  // keeps each session from adopting, resizing or re-showing the other's tabs.
  const previewTabOwnership = createPreviewTabOwnership();
  const previewTabSession = createPreviewTabSession({
    ipc: previewTabPort,
    homepage: browserSettings.homepage,
    ownership: previewTabOwnership,
    onAfterSwitch: () => {
      if (isPanePreviewActive('secondary')) {
        void secondaryPreviewTabSession.resyncVisibility();
      }
    },
  });
  const secondaryPreviewTabSession = createPreviewTabSession({
    ipc: previewTabPort,
    homepage: browserSettings.homepage,
    isolated: true,
    ownership: previewTabOwnership,
    onAfterSwitch: () => {
      if (isPanePreviewActive('primary')) {
        void previewTabSession.resyncVisibility();
      }
    },
  });
  type PreviewTabSessionInstance = typeof previewTabSession;
  // Right pane ids alternate between 'primary' and 'secondary' (see primaryPaneKey); each id owns one
  // browser tab session for its whole life, so lookups are keyed by id, never by column position.
  const previewTabSessionsByPane: ReadonlyMap<'primary' | 'secondary', PreviewTabSessionInstance> =
    new Map([
      ['primary', previewTabSession],
      ['secondary', secondaryPreviewTabSession],
    ]);
  const previewSessionForPane = (paneId: string): PreviewTabSessionInstance => {
    const session = previewTabSessionsByPane.get(paneId as 'primary' | 'secondary');
    if (!session) {
      throw new Error(`No browser tab session for right pane "${paneId}"`);
    }
    return session;
  };
  const [browserTabsLoaded, setBrowserTabsLoaded] = createSignal(false);
  const previewHistory = createPreviewHistory({
    projectId: 'preview',
    storage: browserStorage,
  });
  const [previewFindOpen, setPreviewFindOpen] = createSignal(false);
  let focusPreviewAddress = (): void => undefined;
  // The controller applies the theme synchronously on start (inside this component's owner, where Solid 2.0
  // forbids writing component signals), so its first result seeds `resolved`; later results are written.
  let initialResolved: ResolvedAppearance | null = null;
  let publishResolved: ((next: ResolvedAppearance) => void) | undefined;
  const controller = startThemeController(
    props.themeRoot,
    appearanceSession.state(),
    props.mediaPort,
    (next) => {
      if (publishResolved) publishResolved(next);
      else initialResolved = next;
      syncNativeWindowBackground(props.themeRoot);
      try {
        localStorage.setItem('usagii.theme.mode.v1', next.mode);
      } catch {
        // Ignore storage unavailability in sandboxed/test hosts.
      }
    },
  );
  const [resolved, setResolved] = createSignal<ResolvedAppearance | null>(initialResolved);
  publishResolved = (next) => setResolved(next);
  const layout = createWorkspaceLayout({
    storage: props.layoutStorage ?? createLocalStorageLayoutPort(),
    restoreSplitOpen: props.restoreSidePaneOnLaunch === true,
  });
  createEffect(workspaceSession.activeProjectId, (id) => layout.setActiveWorkspace(id));
  const drawerPanel = (): DrawerPanel =>
    layout.leftPanel() === 'parallel' ? 'threads' : layout.leftPanel();
  const sidebarOpen = layout.leftOpen;
  const [resizing, setResizing] = createSignal(false);
  const [narrowWindow, setNarrowWindow] = createSignal(false);
  const [splitExpanded, setSplitExpanded] = createSignal(false);
  createEffect(
    () => !layout.splitOpen() || narrowWindow(),
    (mustCollapse) => {
      if (mustCollapse) setSplitExpanded(false);
    },
  );
  createEffect(
    () => undefined,
    () => {
      const syncWidth = () => setNarrowWindow(window.innerWidth < SPLIT_OVERLAY_BREAKPOINT_PX);
      syncWidth();
      window.addEventListener('resize', syncWidth);
      return () => window.removeEventListener('resize', syncWidth);
    },
  );
  const leftWidthPx = layout.leftWidthPx;
  const [rightPanesCollapsed, setRightPanesCollapsed] = createSignal(false);
  // True while the right split slides over the context panel; the panel stays mounted underneath until covered.
  const [rightPaneRevealing, setRightPaneRevealing] = createSignal(false);
  const [primaryExtraTabs, setPrimaryExtraTabs] = createSignal<readonly RightPaneTabState[]>([]);
  const [primaryActiveTabId, setPrimaryActiveTabId] = createSignal<string>('primary-root');
  const [extraRightPane, setExtraRightPane] = createSignal<RightPaneColumnState | null>(null);
  // Pane ids follow the pane, not its position: when the first column closes while a second exists, the survivor
  // keeps its id and becomes the first column, so RightSplitHost removes (and animates out) the column that was
  // actually closed. The two ids alternate between 'primary' and 'secondary'.
  const [primaryPaneKey, setPrimaryPaneKey] = createSignal<'primary' | 'secondary'>('primary');
  const isPrimaryPane = (paneId: string): boolean => paneId === primaryPaneKey();
  const secondaryPaneKey = (): 'primary' | 'secondary' =>
    primaryPaneKey() === 'primary' ? 'secondary' : 'primary';
  createEffect(
    () => !layout.splitOpen() && !extraRightPane(),
    (allClosed) => {
      // Once the first column is gone and nothing else is open, start fresh with the canonical ids.
      if (allClosed) setPrimaryPaneKey('primary');
    },
  );
  const [rightSplitDirection, setRightSplitDirection] = createSignal<'horizontal' | 'vertical'>(
    'horizontal',
  );
  const [bottomTabs, setBottomTabs] = createSignal<readonly BottomDrawerTabState[]>([
    { id: 'terminal-main', kind: 'terminal', title: i18n.t('git.terminal.toggle') },
  ]);
  const [bottomActiveTabId, setBottomActiveTabId] = createSignal<string>('terminal-main');
  let nextPaneTabSeq = 0;

  const rightPanes = createMemo<readonly RightPaneColumnState[]>(() => {
    const panes: RightPaneColumnState[] = [];
    if (layout.splitOpen()) {
      const storedTab = layout.splitTab();
      const rootTab: RightPaneTabState = {
        id: 'primary-root',
        kind: storedTab === 'parallel' ? 'git' : storedTab,
        closable: true,
      };
      const tabs = [rootTab, ...primaryExtraTabs()];
      panes.push({
        id: primaryPaneKey(),
        activeTabId: primaryActiveTabId(),
        tabs,
        flexGrow: 1,
      });
    }
    const secondary = extraRightPane();
    if (secondary && secondary.tabs.length > 0) {
      panes.push(secondary);
    }
    return panes.slice(0, MAX_RIGHT_PANES);
  });

  const visibleRightPanes = createMemo<readonly RightPaneColumnState[]>(() =>
    rightPanesCollapsed() ? [] : rightPanes(),
  );

  // The splitter value is the chat share so ArrowRight/drag right move the divider right; the store keeps the split share.
  const isSideBySideSplit = (): boolean => visibleRightPanes().length > 0 && !narrowWindow();
  const isSplitExpanded = (): boolean => isSideBySideSplit() && splitExpanded();
  const toggleSplitExpand = (): void => {
    if (isSideBySideSplit()) setSplitExpanded((prev) => !prev);
  };
  // Expanded is a property of the open split: closing every pane ends it, so reopening never starts focused.
  createEffect(
    () => visibleRightPanes().length,
    (count) => {
      if (count === 0) setSplitExpanded(false);
    },
  );
  const chatShare = (): number => 1 - layout.splitRatio();
  const chatStyle = (): JSX.CSSProperties =>
    isSideBySideSplit() && !isSplitExpanded() ? { 'flex-grow': chatShare() } : {};
  let splitRowRef: HTMLDivElement | undefined;
  const chatShareAt = (clientX: number): number => {
    const rect = splitRowRef?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return chatShare();
    return (clientX - rect.left) / rect.width;
  };
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  const [pendingProviderId, setPendingProviderId] = createSignal<string | null>(null);
  // Unsaved-changes guard for the Settings hub: the host hands us its check, and a pending leave shows the confirm.
  let settingsGuard: IndexLeaveGuardApi | undefined;
  const [pendingLeave, setPendingLeave] = createSignal<{
    readonly proceed: () => void;
    readonly saveAndProceed?: () => Promise<boolean>;
  } | null>(null);
  const [leaveSaving, setLeaveSaving] = createSignal(false);
  const runHarnessCommandInTerminal = (command: string): void => {
    leaveSettings(() => {
      setSettingsOpen(false);
      if (!layout.terminalOpen()) layout.toggleTerminal();
      void (async () => {
        if (!terminalSessions.active()) {
          await terminalSessions.create();
          // Allow newly spawned ConPTY shell prompt to initialize before sending the login command.
          await new Promise((resolve) => setTimeout(resolve, 350));
        }
        terminalSessions.sendInput(`${command}\r`);
      })();
    });
  };
  const openProviderFromHarnesses = (providerId: string): void => {
    setPendingProviderId(providerId);
    setSettingsTab('providers');
  };
  // Stable entries: ModalHost keys its stack by reference, so a fresh object would remount Settings (and drop the
  // very draft the confirm protects) whenever the confirm opens or closes.
  const SETTINGS_MODAL_ENTRY = { instanceId: 'settings', modalId: 'settings-hub' } as const;
  const CONFIRM_LEAVE_ENTRY = { instanceId: 'confirm-leave', modalId: 'confirm-gate' } as const;
  // Rewind overwrites files, so every entry point (Timeline pill, Composer `/rewind`) confirms
  // through ModalHost first; ModalHost also parks native WebView2 panes under the backdrop.
  const CONFIRM_REWIND_ENTRY = { instanceId: 'confirm-rewind', modalId: 'confirm-rewind' } as const;
  // Sync Repo Agents review-before-import preview; blooms from (and returns to) the Sync button.
  const repoImportEntry = () => {
    const state = repoImport();
    return state
      ? {
          instanceId: 'subagents-import',
          modalId: 'subagents-import',
          ...(state.origin ? { origin: state.origin } : {}),
        }
      : null;
  };
  // Shell watchdog restarting a crashed engine: block the UI (non-dismissible) until it is back.
  const ENGINE_RECONNECTING_ENTRY = {
    instanceId: 'engine-reconnecting',
    modalId: 'engine-reconnecting',
  } as const;
  const [engineReconnecting, setEngineReconnecting] = createSignal(false);
  {
    const engineIpc = props.ipc as Partial<EngineIpc>;
    let receivedLiveStatus = false;
    let statusDisposed = false;
    const unsubscribeEngineStatus = engineIpc.subscribeEngineStatus?.((status) => {
      receivedLiveStatus = true;
      setEngineReconnecting(status === 'reconnecting');
    });
    if (engineIpc.getEngineStatus) {
      void engineIpc
        .getEngineStatus()
        .then((status) => {
          if (!statusDisposed && !receivedLiveStatus) {
            setEngineReconnecting(status === 'reconnecting');
          }
        })
        .catch(() => undefined);
    }
    onCleanup(() => {
      statusDisposed = true;
      unsubscribeEngineStatus?.();
    });
  }
  const [pendingRewind, setPendingRewind] = createSignal<{
    readonly turnId: string;
    readonly resolve: (confirmed: boolean) => void;
  } | null>(null);
  const settleRewindConfirm = (confirmed: boolean): void => {
    const req = pendingRewind();
    setPendingRewind(null);
    req?.resolve(confirmed);
  };
  /**
   * Resolves the checkout root and distro that rewinding `threadId` will target, or `null` when
   * the UI cannot prove which checkout the engine has bound to `threadId`. Never reads sidebar
   * `localStorage` metadata (`usagii.threadProjects` / `usagii.threadWorktrees`), which can drift
   * from `thread.worktree.set`.
   */
  const resolveRewindTargetCheckout = (
    threadId: string | null,
  ): { readonly rootPath: string; readonly distro: string | undefined } | null => {
    if (!threadId) return null;
    const confirmed = authoritativeThreadBindings.get(threadId);
    if (confirmed) return confirmed;
    // Without an engine-confirmed `thread.worktree.result` for this thread, only a single-project,
    // single-checkout workspace proves the active root is the rewind target; otherwise keep the
    // confirmation modal so a mismatch can never skip confirmation. A missing (unloaded or failed)
    // git status cannot prove the checkout is the only one, so it also keeps the modal.
    const projects = workspaceSession.projects();
    if (projects.length !== 1) return null;
    const status = workspaceSession.gitStatus();
    if (!status || status.worktrees.length > 1) return null;
    const activeRoot = workspaceSession.activeWorktreePath();
    if (!activeRoot || activeRoot !== projects[0]?.rootPath) return null;
    return { rootPath: activeRoot, distro: projects[0]?.distro ?? undefined };
  };
  /**
   * True only when a fresh `git status` read of the rewind target worktree confirms it is clean.
   * The cached `gitStatus()` / `diffFiles()` may be stale, and a missing, ambiguous, or failed
   * read is unknown, so all of those count as "not clean" and the confirm modal is shown.
   */
  const isWorktreeConfirmedClean = async (): Promise<boolean> => {
    const threadId = chatSession.activeThreadId();
    const target = resolveRewindTargetCheckout(threadId);
    if (!target) return false;
    try {
      const status = await workspaceIpc.getGitStatus(target.rootPath, target.distro);
      if (chatSession.activeThreadId() !== threadId) return false;
      const rechecked = resolveRewindTargetCheckout(threadId);
      if (!rechecked || rechecked.rootPath !== target.rootPath) return false;
      return status.entries.length === 0;
    } catch {
      return false;
    }
  };
  // Rewind request generation. Bumped by every new request and every thread change, so a request
  // whose worktree read was overtaken (a newer request, or switching away, even if back again)
  // resolves as cancelled instead of auto-approving or installing a stale confirm.
  let rewindGeneration = 0;
  const confirmRewind = async (turnId: string): Promise<boolean> => {
    const generation = ++rewindGeneration;
    // A newer request supersedes an unanswered confirm (which resolves as cancelled).
    if (pendingRewind()) settleRewindConfirm(false);
    // Only skip the <ModalHost /> prompt when the worktree is confirmed clean (Issue #4).
    const clean = await isWorktreeConfirmedClean();
    if (generation !== rewindGeneration) return false;
    if (clean) return true;
    return new Promise<boolean>((resolve) => {
      setPendingRewind({ turnId, resolve });
    });
  };
  // The confirm belongs to the thread it was opened from: switching threads cancels it, along
  // with any request still waiting on its worktree read.
  let initializedRewindThread = false;
  createEffect(
    () => chatSession.activeThreadId(),
    () => {
      if (!initializedRewindThread) {
        initializedRewindThread = true;
        return;
      }
      rewindGeneration += 1;
      if (pendingRewind()) settleRewindConfirm(false);
    },
  );
  // Turns with captured pre-edit files: the Timeline offers Rewind only on these. `undefined`
  // (engine without `checkpoint.list`, or a failed read) falls back to offering it on every
  // settled turn. Refreshed when the thread changes or a turn settles (captures happen in turns).
  const [checkpointTurnIds, setCheckpointTurnIds] = createSignal<ReadonlySet<string> | undefined>(
    undefined,
  );
  let checkpointRequest = 0;
  createEffect(
    () =>
      [
        chatSession.activeThreadId(),
        chatSession.activeThread()?.turns.filter((turn) => turn.status !== 'open').length ?? 0,
      ] as const,
    ([threadId]) => {
      const request = ++checkpointRequest;
      if (!threadId || !chatIpc.listCheckpoints) {
        setCheckpointTurnIds(undefined);
        return;
      }
      void chatIpc.listCheckpoints(threadId).then(
        (res) => {
          // Drop replies that a newer request (thread switch, new turn) superseded.
          if (request === checkpointRequest) setCheckpointTurnIds(new Set(res.turnIds));
        },
        () => {
          if (request === checkpointRequest) setCheckpointTurnIds(undefined);
        },
      );
    },
  );
  const leaveSettings = (proceed: () => void): void => {
    if (settingsOpen() && settingsGuard) settingsGuard.requestLeave(proceed);
    else proceed();
  };
  const resolveSettingsTab = (tab: SettingsTab): SettingsTab =>
    tab === 'diagnostics' && !showDiagnostics() ? 'appearance' : tab;
  const openSettingsOn = (tab: SettingsTab): void => {
    const target = resolveSettingsTab(tab);
    // Open: a guarded jump that also leaves a sub-page of the same section (e.g. Add provider from Providers / X).
    if (settingsOpen() && settingsGuard) settingsGuard.goToSection(target);
    else if (settingsOpen()) setSettingsTab(target);
    else {
      setSettingsTab(target);
      setSettingsOpen(true);
    }
  };
  const [settingsTab, setSettingsTab] = createSignal<SettingsTab>('appearance');
  const diagnosticsPressed = (): boolean => settingsOpen() && settingsTab() === 'diagnostics';
  const [envKind, setEnvKind] = createSignal<'local' | 'wsl'>('local');

  const isPanePreviewActive = (paneId: 'primary' | 'secondary'): boolean =>
    visibleRightPanes().some((pane) => {
      if (pane.id !== paneId) return false;
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'preview';
    });

  const isActivePreviewTabVisible = (): boolean =>
    isPanePreviewActive('primary') || isPanePreviewActive('secondary');

  const shouldOpenPrimaryHomepage = createMemo(
    () => browserTabsLoaded() && isPanePreviewActive('primary'),
  );
  createEffect(shouldOpenPrimaryHomepage, (visible) => {
    if (visible && previewIpc.openTab && previewTabSession.tabs().length === 0) {
      void previewTabSession.ensureHomepageTab();
    }
  });

  const shouldOpenSecondaryHomepage = createMemo(
    () => browserTabsLoaded() && isPanePreviewActive('secondary'),
  );
  createEffect(shouldOpenSecondaryHomepage, (visible) => {
    if (visible && previewIpc.openTab && secondaryPreviewTabSession.tabs().length === 0) {
      void secondaryPreviewTabSession.ensureHomepageTab();
    }
  });

  const browserLabeledPanes = createMemo(() =>
    visibleRightPanes().map((pane) => {
      const title = browserTabTitle(
        previewSessionForPane(pane.id).activeTab(),
        i18n.t('shell.view.browser'),
      );
      return {
        ...pane,
        tabs: pane.tabs.map((tab) => (tab.kind === 'preview' ? { ...tab, title } : tab)),
      };
    }),
  );

  const hasSingleEmbeddedPreviewHeaderForPane = (paneId: string): boolean => {
    const paneSession = previewSessionForPane(paneId);
    return (
      paneSession.tabs().length > 0 &&
      visibleRightPanes().some((pane) => {
        if (pane.id !== paneId || pane.tabs.length !== 1) return false;
        const active = pane.tabs[0];
        return active?.kind === 'preview';
      })
    );
  };

  const toggleSidePanes = (): void => {
    if (rightPanes().length > 0) {
      setRightPanesCollapsed((prev) => !prev);
    } else {
      setRightPanesCollapsed(false);
      layout.openSplit('new-tab');
    }
  };

  // Session setters flush synchronously, so they run in the apply phase, never in a tracked callback.
  createEffect(
    () => [isPanePreviewActive('primary'), isPanePreviewActive('secondary')] as const,
    ([primaryActive, secondaryActive]) => {
      if (!primaryActive) {
        previewTabSession.setCovered(true);
      }
      if (!secondaryActive) {
        secondaryPreviewTabSession.setCovered(true);
      }
      if (!primaryActive && !secondaryActive) {
        previewSession.setCoveredByOverlay(true);
      }
    },
  );

  createEffect(
    () => [layout.splitOpen(), layout.splitTab()] as const,
    ([open]) => {
      if (open) {
        setPrimaryActiveTabId('primary-root');
      } else {
        setPrimaryExtraTabs([]);
        setExtraRightPane(null);
        setRightSplitDirection('horizontal');
        setRightPanesCollapsed(false);
      }
    },
  );

  // Chords act on the browser that is showing: the first column (in visual order) whose active tab
  // is a browser, so a lone browser in the second pane is not driven through the first pane's session.
  const shortcutPreviewSession = (): PreviewTabSessionInstance => {
    const pane = visibleRightPanes().find(
      (p) => (p.id === 'primary' || p.id === 'secondary') && isPanePreviewActive(p.id),
    );
    return pane ? previewSessionForPane(pane.id) : previewTabSession;
  };
  const browserShortcuts = createBrowserShortcuts({
    session: shortcutPreviewSession,
    actions: {
      focusAddress: () => focusPreviewAddress(),
      openFind: () => setPreviewFindOpen(true),
      closeFind: () => setPreviewFindOpen(false),
      isFindOpen: previewFindOpen,
    },
    layout: {
      toggleLeft: () => layout.toggleLeft(),
      toggleTerminal: () => layout.toggleTerminal(),
      toggleInspector: toggleSidePanes,
      toggleSplit: () => {
        setRightPanesCollapsed(false);
        layout.toggleSplit();
      },
      toggleSplitExpand,
    },
    // Browser chords typed in the shell act only while the preview pane is showing.
    isBrowserActive: () => visibleRightPanes().length > 0 && isActivePreviewTabVisible(),
    ownsNewTabKey: (target) =>
      target instanceof Element && Boolean(target.closest('[data-split-tab="preview"]')),
  });

  const activeSessionTitle = (): string =>
    chatSession.activeThread()?.title ?? i18n.t('shell.view.chat');

  const openDrawer = (panel: DrawerPanel): void => layout.openLeftPanel(panel);

  const [creatingProjectThread, setCreatingProjectThread] = createSignal(false);
  const handleCreateProjectThread = async (
    projectId: string,
    worktree: boolean,
  ): Promise<{ threadId: string; branch?: string } | null> => {
    if (creatingProjectThread()) return null;
    const project = workspaceSession.projects().find((p) => p.projectId === projectId);
    if (!project) return null;
    setCreatingProjectThread(true);
    try {
      const checkout = worktree ? await workspaceSession.createProjectWorktree(projectId) : null;
      const rootPath = checkout?.worktreePath ?? project.rootPath;
      const threadId = await chatSession.createAndOpenThread(
        i18n.t(worktree ? 'chat.threads.newWorktree' : 'chat.threads.newTitle'),
      );
      if (!threadId) throw new Error('thread_create_failed');
      // Use the new ID even if the user selects another thread while creation is in flight.
      await chatIpc.setThreadWorktree(threadId, rootPath);
      if (chatSession.activeThreadId() === threadId) {
        await workspaceSession.selectProject(projectId, rootPath);
      }
      return { threadId, branch: checkout?.branch };
    } catch (error) {
      const key =
        error instanceof AppearanceIpcError && error.code === 'worktree_requires_commit'
          ? 'chat.threads.worktreeRequiresCommit'
          : worktree
            ? 'chat.threads.worktreeCreateFailed'
            : 'chat.threads.projectThreadCreateFailed';
      spawnToast('error', i18n.t(key));
      return null;
    } finally {
      setCreatingProjectThread(false);
    }
  };

  const shellDrawerRegistry = createDrawerRegistry([
    {
      id: 'threads',
      label: i18n.t('shell.view.chat'),
      order: 1,
      hideHeader: true,
      icon: () => <Home class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => (
        <ThreadSidebar
          session={chatSession}
          workspaceSession={workspaceSession}
          parallelSession={parallelSession}
          onCreateProjectThread={handleCreateProjectThread}
          creatingProjectThread={creatingProjectThread()}
          pickDirectory={props.pickDirectory}
          onOpenGit={() => layout.openSplit('git')}
          envKind={envKind()}
          onToggleEnv={() => setEnvKind((prev) => (prev === 'local' ? 'wsl' : 'local'))}
        />
      ),
    },
    {
      id: 'explorer',
      label: i18n.t('git.tabs.explorer'),
      order: 2,
      icon: () => <FolderOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyFileExplorerPane
            mode="sidebar"
            session={workspaceSession}
            onSelectFile={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('file-explorer');
            }}
            onOpenGit={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
          />
        </Loading>
      ),
    },
    {
      id: 'git',
      label: i18n.t('shell.view.git'),
      order: 3,
      icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyGitWorkspace
            section="changes"
            session={workspaceSession}
            onAskDiffReference={(ref) => {
              chatSession.updateCurrentDraft((prev) => insertTextAt(prev, `${ref} `));
            }}
            onOpenFilePreview={(relPath) => {
              void workspaceSession.openExplorerFile(relPath).then((ok) => {
                if (!ok) {
                  spawnToast('error', i18n.t('git.explorer.previewFailed'));
                  return;
                }
                setRightPanesCollapsed(false);
                layout.openSplit('file-explorer');
                setPrimaryActiveTabId('primary-root');
              });
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
          />
        </Loading>
      ),
    },
    {
      id: 'extensions',
      label: i18n.t('shell.view.extensions'),
      order: 5,
      icon: () => <ShieldCheck class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => <ExtensionsPanel session={extensibilitySession} locale={i18n.locale()} />,
    },
    {
      id: 'automation',
      label: i18n.t('shell.view.automation'),
      order: 6,
      icon: () => <Workflow class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      component: () => <AutomationPanel session={automationSession} locale={i18n.locale()} />,
    },
  ]);

  const previewTabStripLabels = createMemo(() => ({
    tabList: i18n.t('preview.browser.tabList'),
    newTab: i18n.t('preview.browser.newTab'),
    closeTab: (title: string) => i18n.t('preview.browser.closeTab', { title }),
    loading: i18n.t('preview.browser.loading'),
    untitled: i18n.t('shell.view.browser'),
  }));

  const shellRightPaneRegistry = createRightPaneRegistry([
    {
      kind: 'preview',
      get label() {
        return i18n.t('shell.view.browser');
      },
      icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      component: (paneProps) => {
        const paneId = () => paneProps.paneId;
        return (
          <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
            <LazyBrowserPreviewPanel
              session={previewSession}
              locale={i18n.locale()}
              hidden={paneProps.hidden}
              coveredBySheet={isModalOverlayActive() || narrowWindow() || resizing()}
              layoutSyncKey={`${layout.leftOpen()}:${layout.leftWidthPx()}:${layout.splitRatio()}:${visibleRightPanes().length}:${rightSplitDirection()}:${splitExpanded()}`}
              chrome={{
                session: previewSessionForPane(paneId()),
                history: previewHistory,
                get findOpen() {
                  return previewFindOpen();
                },
                get hideTabStrip() {
                  return hasSingleEmbeddedPreviewHeaderForPane(paneId());
                },
                hideNewTabButton: true,
                onOpenFind: () => setPreviewFindOpen(true),
                onCloseFind: () => setPreviewFindOpen(false),
                onReady: (api) => {
                  focusPreviewAddress = api.focusAddress;
                },
              }}
            />
          </Loading>
        );
      },
    },
    {
      kind: 'terminal',
      label: i18n.t('git.terminal.toggle'),
      icon: () => <SquareTerminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      component: (paneProps) => {
        const sideSessions = createTerminalSessions({
          ipc: terminalDemo ? createDemoTerminalIpc() : workspaceIpc,
          available: () =>
            terminalDemo || Boolean(props.workspaceIpc) || 'listProjects' in props.ipc,
          cwd: workspaceSession.activeWorktreePath,
          distro: () =>
            workspaceSession
              .projects()
              .find((p) => p.projectId === workspaceSession.activeProjectId())?.distro ?? undefined,
          openLink: (url) => {
            if (/^https?:\/\//i.test(url)) void previewIpc.openExternal?.(url);
          },
          onEmpty: () => paneProps.onClose(),
          storage: null,
        });
        onCleanup(() => sideSessions.dispose());
        return (
          <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
            <LazyTerminalView
              sessions={sideSessions}
              profiles={terminalProfiles}
              t={terminalT}
              singleSession
              hideKeyRow
              hidden={paneProps.hidden}
            />
          </Loading>
        );
      },
    },
    {
      kind: 'side-chat',
      label: i18n.t('chat.sideChat.title'),
      icon: () => <MessageSquare class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => <SideChatDrawer session={chatSession} embedded />,
    },
    {
      kind: 'subagent-chat',
      get label() {
        const activeRun = subagentSession.getRun(subagentSession.activeSideChatRunId());
        if (activeRun) {
          return activeRun.profileName ?? activeRun.profileId;
        }
        return i18n.t('subagents.sideChat.heading');
      },
      icon: () => <Bot class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <SubagentSideChatPane
          runs={activeSubagentRuns()}
          activeRunId={subagentSession.activeSideChatRunId()}
          profiles={subagentSettings.settings().profiles}
          pendingApprovals={chatSession.pendingApprovals()}
          onSelectRun={(runId) => subagentSession.openSideChat(runId)}
          onRespondApproval={(requestId, decision) => {
            void chatSession.respondToApproval(requestId, decision);
          }}
          onAbort={handleAbortSubagent}
          onRetry={handleRetrySubagent}
          onSendFollowUp={handleSubagentFollowUp}
        />
      ),
    },
    {
      kind: 'diff',
      label: i18n.t('diff.walkthrough.tabLabel'),
      icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => {
        const latestCheckpointTurnId = (): string | null => {
          const turns = chatSession.activeThread()?.turns ?? [];
          const captured = checkpointTurnIds();
          for (let i = turns.length - 1; i >= 0; i -= 1) {
            const turn = turns[i];
            if (!turn) continue;
            if (!captured || captured.has(turn.turnId)) return turn.turnId;
          }
          return null;
        };
        createEffect(
          () => workspaceSession.diffFiles(),
          (summaries) => {
            for (const f of summaries) {
              if (!f.isBinary && f.hunks.length === 0) {
                void workspaceSession.loadFileDiff(f.newPath, f.oldPath);
              }
            }
          },
        );
        const resolvedDiffFiles = () => {
          const details = workspaceSession.diffFileDetails();
          return workspaceSession
            .diffFiles()
            .map((f) => (Object.hasOwn(details, f.newPath) ? (details[f.newPath] ?? f) : f));
        };
        return (
          <DiffWalkthroughPane
            files={resolvedDiffFiles()}
            activeThreadId={chatSession.activeThreadId()}
            checkpointTurnId={latestCheckpointTurnId()}
            onRevertHunk={(filePath, patch) => {
              void workspaceSession.applyHunk('revert_hunk', filePath, patch);
            }}
            onAskFix={(ref) => {
              chatSession.updateCurrentDraft((prev) => insertTextAt(prev, `${ref} `));
            }}
            onRevertSymbol={
              chatIpc.rewindSymbol
                ? async (input) => {
                    const threadId = chatSession.activeThreadId();
                    const turnId = latestCheckpointTurnId();
                    if (!threadId || !turnId || !chatIpc.rewindSymbol) return;
                    // Bind the revert to the worktree whose diff the pane shows; the engine
                    // rejects with `worktree_mismatch` when the thread is bound elsewhere.
                    const worktreePath = workspaceSession.activeWorktreePath();
                    let reverted = false;
                    try {
                      const res = await chatIpc.rewindSymbol({
                        threadId,
                        turnId,
                        filePath: input.filePath,
                        symbolName: input.symbolName,
                        ...(input.kind ? { kind: input.kind } : {}),
                        ...(worktreePath ? { worktreePath } : {}),
                      });
                      reverted = res.reverted;
                    } catch {
                      reverted = false;
                    }
                    if (reverted) {
                      spawnToast(
                        'success',
                        i18n.t('diff.walkthrough.symbolReverted', { symbol: input.symbolName }),
                      );
                      void workspaceSession.refreshGit();
                    } else {
                      spawnToast(
                        'error',
                        i18n.t('diff.walkthrough.symbolRevertFailed', {
                          symbol: input.symbolName,
                        }),
                      );
                    }
                  }
                : undefined
            }
            onSendReviewComments={(batch) => {
              const prompt = formatDiffCommentBatch(batch);
              if (!prompt) return;
              chatSession.updateCurrentDraft((prev) => insertTextAt(prev, `${prompt}\n`));
              spawnToast(
                'success',
                i18n.t('diff.walkthrough.commentsSent', { count: String(batch.length) }),
              );
            }}
          />
        );
      },
    },
    {
      kind: 'git',
      label: i18n.t('git.tabs.changes'),
      icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyGitWorkspace
            section="changes"
            session={workspaceSession}
            onAskDiffReference={(ref) => {
              chatSession.updateCurrentDraft((prev) => insertTextAt(prev, `${ref} `));
            }}
            onOpenFilePreview={(relPath) => {
              void workspaceSession.openExplorerFile(relPath).then((ok) => {
                if (!ok) {
                  spawnToast('error', i18n.t('git.explorer.previewFailed'));
                  return;
                }
                setRightPanesCollapsed(false);
                layout.openSplit('file-explorer');
                setPrimaryActiveTabId('primary-root');
              });
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
          />
        </Loading>
      ),
    },
    {
      kind: 'git-history',
      label: i18n.t('git.tabs.history'),
      icon: () => <History class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyGitWorkspace
            section="history"
            session={workspaceSession}
            onOpenChanges={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
          />
        </Loading>
      ),
    },
    {
      kind: 'file-explorer',
      get label() {
        const rel = workspaceSession.previewFile()?.relPath;
        if (!rel) return i18n.t('git.tabs.explorer');
        const normalized = rel.replaceAll('\\', '/');
        const idx = normalized.lastIndexOf('/');
        return idx === -1 ? normalized : normalized.slice(idx + 1);
      },
      icon: () => <FolderOpen class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyFileExplorerPane
            mode="preview"
            session={workspaceSession}
            onOpenGit={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
          />
        </Loading>
      ),
    },
    {
      kind: 'context-inspector',
      label: i18n.t('chat.inspector.heading'),
      icon: () => <PanelRight class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: false,
      component: () => (
        <div class="h-full overflow-y-auto scrollbar-ura p-3">
          <InspectorContent
            session={chatSession}
            workspaceSession={workspaceSession}
            onOpenGit={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git');
            }}
            onOpenHistory={() => {
              setRightPanesCollapsed(false);
              layout.openSplit('git-history');
            }}
            subagents={sessionSubagents()}
            onFocusSubagent={() => openDrawer('threads')}
            subagentRuns={activeSubagentRuns()}
            subagentProfiles={subagentSettings.settings().profiles}
            activeSubagentSideChatId={activeSubagentSideChatId()}
            onOpenSubagentSideChat={openSubagentSideChat}
            onAbortSubagent={handleAbortSubagent}
            onRetrySubagent={handleRetrySubagent}
          />
        </div>
      ),
    },
    {
      kind: 'new-tab',
      label: i18n.t('shell.split.newTabChip'),
      icon: () => <Columns2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      allowMultiple: true,
      component: () => {
        const targetPaneId = () =>
          rightPanes().find((p) => p.tabs.some((t) => t.kind === 'new-tab'))?.id ??
          secondaryPaneKey();
        return (
          <PaneLauncher
            title={i18n.t('shell.split.newTabTitle')}
            subtitle={i18n.t('shell.split.newTabSubtitle')}
            items={[
              {
                id: 'preview',
                label: i18n.t('shell.split.browserTab'),
                description: i18n.t('shell.split.launcher.browserDesc'),
                icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'preview'),
              },
              {
                id: 'terminal',
                label: i18n.t('git.terminal.toggle'),
                description: i18n.t('shell.split.launcher.terminalDesc'),
                icon: () => (
                  <SquareTerminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                ),
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'terminal'),
              },
              {
                id: 'side-chat',
                label: i18n.t('chat.sideChat.title'),
                description: i18n.t('shell.split.launcher.sideChatDesc'),
                icon: () => (
                  <MessageSquare class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                ),
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'side-chat'),
              },
              {
                id: 'git',
                label: i18n.t('shell.split.launcher.gitChanges'),
                description: i18n.t('shell.split.launcher.gitDesc'),
                icon: () => <GitBranch class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'git'),
              },
              {
                id: 'git-history',
                label: i18n.t('git.tabs.history'),
                description: i18n.t('shell.split.launcher.gitHistoryDesc'),
                icon: () => <History class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
                onSelect: () => handleSpawnRightTab(targetPaneId(), 'git-history'),
              },
            ]}
          />
        );
      },
    },
  ]);

  const shellBottomPaneRegistry = createBottomPaneRegistry([
    {
      kind: 'terminal',
      label: i18n.t('git.terminal.toggle'),
      icon: () => <SquareTerminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      // Sessions live inside the one terminal pane (vertical list), not as extra drawer tabs.
      allowMultiple: false,
      component: (paneProps) => (
        <Loading fallback={<div class="flex-1 min-h-0 bg-bg-surface" />}>
          <LazyTerminalView
            sessions={terminalSessions}
            profiles={terminalProfiles}
            t={terminalT}
            hideKeyRow
            hidden={paneProps.hidden}
          />
        </Loading>
      ),
      headerActions: () => (
        <TerminalHeaderActions
          sessions={terminalSessions}
          profiles={terminalProfiles}
          t={terminalT}
        />
      ),
      floatingAccessory: () => (
        <TerminalKeyRow sessions={terminalSessions} profiles={terminalProfiles} t={terminalT} />
      ),
    },
  ]);
  // Registration order is navigation order; groups appear in first-seen order. Getters keep text locale-reactive.
  const settingsGroups = {
    app: {
      id: 'app',
      get label() {
        return i18n.t('settings.group.app');
      },
    },
    workspace: {
      id: 'workspace',
      get label() {
        return i18n.t('settings.group.workspace');
      },
    },
    ai: {
      id: 'ai',
      get label() {
        return i18n.t('settings.group.ai');
      },
    },
    extensions: {
      id: 'extensions',
      get label() {
        return i18n.t('settings.group.extensions');
      },
    },
    system: {
      id: 'system',
      get label() {
        return i18n.t('settings.group.system');
      },
    },
  } as const;
  const settingsRegistry = createSettingsRegistry<SettingsTab>([
    {
      id: 'appearance',
      get label() {
        return i18n.t('shell.view.appearance');
      },
      get description() {
        return i18n.t('settings.description.appearance');
      },
      icon: () => <Palette class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.app,
      component: () => (
        <Show when={resolved()}>
          {(current) => (
            <AppearancePanel
              session={appearanceSession}
              resolved={current()}
              pickFile={props.pickFile}
            />
          )}
        </Show>
      ),
      get entries() {
        return [
          // Mode, slot pickers and theme files live on the Color Themes sub-page; search lands on the
          // main Theme row, whose Browse Themes button opens it.
          {
            id: 'appearance.theme',
            label: i18n.t('appearance.themeHeading'),
            keywords: [
              'theme',
              i18n.t('appearance.mode.label'),
              i18n.t('appearance.lightSlot.label'),
              i18n.t('appearance.darkSlot.label'),
              i18n.t('appearance.themeFiles'),
              i18n.t('appearance.importFile'),
              i18n.t('appearance.importVscodeTheme'),
              i18n.t('appearance.rescan'),
            ],
          },
          {
            id: 'appearance.interfaceFont',
            label: i18n.t('appearance.interfaceFont.label'),
            keywords: [i18n.t('appearance.density.heading')],
          },
          { id: 'appearance.codeFont', label: i18n.t('appearance.codeFont.label') },
          {
            id: 'appearance.interfaceFontSize',
            label: i18n.t('appearance.interfaceFontSize.label'),
          },
          { id: 'appearance.chatFontSize', label: i18n.t('appearance.chatFontSize.label') },
          {
            id: 'appearance.interfaceFontWeight',
            label: i18n.t('appearance.interfaceFontWeight.label'),
          },
          { id: 'appearance.terminalFontSize', label: i18n.t('appearance.terminalFontSize.label') },
          { id: 'appearance.spacingDensity', label: i18n.t('appearance.spacingDensity.label') },
          {
            id: 'appearance.language',
            label: i18n.t('appearance.language.label'),
            keywords: [i18n.t('appearance.localization.heading')],
          },
          { id: 'appearance.timeFormat', label: i18n.t('appearance.timeFormat.label') },
          {
            id: 'appearance.chatWidth',
            label: i18n.t('appearance.chatWidth.label'),
            keywords: [i18n.t('appearance.reading.heading')],
          },
          { id: 'appearance.followStreaming', label: i18n.t('appearance.followStreaming.label') },
          {
            id: 'appearance.collapseLongUserMessages',
            label: i18n.t('appearance.collapseLongUserMessages.label'),
          },
          { id: 'appearance.stickyUserHeader', label: i18n.t('appearance.stickyUserHeader.label') },
          { id: 'appearance.promptNavigator', label: i18n.t('appearance.promptNavigator.label') },
          {
            id: 'appearance.inlineAssistantActions',
            label: i18n.t('appearance.inlineAssistantActions.label'),
          },
          {
            id: 'appearance.visualResponses',
            label: i18n.t('appearance.visualResponses.label'),
          },
          {
            id: 'appearance.activeTurnSendMode',
            label: i18n.t('appearance.activeTurnSendMode.label'),
          },
          { id: 'appearance.reduceMotion', label: i18n.t('appearance.reduceMotion.label') },
          { id: 'appearance.highContrast', label: i18n.t('appearance.highContrast.label') },
          {
            id: 'appearance.reduceTransparency',
            label: i18n.t('appearance.reduceTransparency.label'),
          },
        ];
      },
    },
    {
      id: 'browser',
      get label() {
        return i18n.t('shell.view.browser');
      },
      get description() {
        return i18n.t('settings.description.browser');
      },
      icon: () => <Globe class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.workspace,
      component: () => (
        <BrowserSettingsPanel
          settings={browserSettings}
          locale={i18n.locale()}
          optionalTools={optionalToolsIpc}
        />
      ),
      get entries() {
        return [
          { id: 'browser.homepage', label: i18n.t('browser.settings.homepage') },
          { id: 'browser.playwright', label: i18n.t('browser.settings.playwrightTitle') },
          { id: 'browser.playwrightEnabled', label: i18n.t('browser.settings.playwrightEnable') },
        ];
      },
    },
    {
      id: 'project',
      get label() {
        return i18n.t('shell.settings.project');
      },
      get description() {
        return i18n.t('settings.description.project');
      },
      icon: () => <ShieldCheck class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.workspace,
      component: () => <AutoVerifySettings store={projectSettings} locale={i18n.locale()} />,
      get entries() {
        return [
          {
            id: 'project.autoVerify',
            label: i18n.t('settings.project.autoVerify.enabled'),
            keywords: [i18n.t('settings.project.autoVerify.heading'), 'verify', 'check', 'test'],
          },
          {
            id: 'project.autoVerify.command',
            label: i18n.t('settings.project.autoVerify.command'),
            keywords: ['tsc', 'bun test', 'lint'],
          },
          {
            id: 'project.autoVerify.maxRetries',
            label: i18n.t('settings.project.autoVerify.maxRetries'),
            keywords: ['retry', 'self-heal'],
          },
          {
            id: 'project.autoVerify.timeout',
            label: i18n.t('settings.project.autoVerify.timeout'),
          },
        ];
      },
    },
    {
      id: 'providers',
      get label() {
        return i18n.t('shell.view.providers');
      },
      get description() {
        return i18n.t('settings.description.providers');
      },
      icon: () => <Plug class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <ProvidersPanel
          session={providerSession}
          locale={i18n.locale()}
          initialProviderId={pendingProviderId()}
          onConsumedInitialProvider={() => setPendingProviderId(null)}
          onRunCommand={runHarnessCommandInTerminal}
          onOpenHarnesses={() => setSettingsTab('harnesses')}
        />
      ),
      get entries() {
        return providerSession.providers().map((provider) => ({
          id: 'providers.roster',
          label: i18n.t('settings.search.providerHit', { name: provider.displayName }),
        }));
      },
    },
    {
      id: 'harnesses',
      get label() {
        return i18n.t('shell.view.harnesses');
      },
      get description() {
        return i18n.t('settings.description.harnesses');
      },
      icon: () => <Terminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <HarnessesPanel
          session={providerSession}
          chat={chatSession}
          locale={i18n.locale()}
          onOpenProvider={openProviderFromHarnesses}
          onRunCommand={runHarnessCommandInTerminal}
          onAddCustomHarness={async (custom) => {
            await chatIpc.upsertCustomHarness(custom);
            await Promise.all([providerSession.probeHarnesses(), chatSession.refreshHarnesses()]);
          }}
        />
      ),
      get entries() {
        return [
          {
            id: 'harnesses.picker',
            label: i18n.t('settings.search.harnessPicker'),
            keywords: [i18n.t('providers.harnessPicker.heading')],
          },
          ...providerSession.harnesses().map((entry) => ({
            id: 'harnesses.roster',
            label: i18n.t('settings.search.harnessHit', { name: entry.manifest.displayName }),
          })),
        ];
      },
    },
    {
      id: 'context',
      get label() {
        return i18n.t('shell.settings.context');
      },
      get description() {
        return i18n.t('settings.description.context');
      },
      icon: () => <Layers class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <ContextCachePanel session={contextSession} providers={() => providerSession.providers()} />
      ),
    },
    {
      id: 'subagents' as const,
      get label() {
        return i18n.t('shell.settings.subagents');
      },
      get description() {
        return i18n.t('settings.description.subagents');
      },
      icon: () => <Bot class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <SubagentsSettingsPanel
          store={subagentSettings}
          locale={i18n.locale()}
          harnesses={chatSession.harnesses()}
          harnessPicker={chatSession.harnessPicker()}
          availableHarnesses={providerSession.harnesses().map((entry) => ({
            id: entry.manifest.harnessId,
            label: entry.manifest.displayName,
          }))}
          registry={providerSession.models()}
          providers={providerSession.providers()}
          onToggleFavorite={(routeId) => {
            void providerSession.toggleFavorite(routeId);
          }}
          onAddProvider={() => openSettingsOn('providers')}
          onOpenHarnesses={() => openSettingsOn('harnesses')}
          onSyncRepoAgents={
            subagentDispatchIpc ? (origin) => void scanRepoAgents(true, origin) : undefined
          }
          syncBusy={repoScanBusy()}
        />
      ),
      get entries() {
        return [
          {
            id: 'subagents.enabled',
            label: i18n.t('subagents.settings.enabled.label'),
            keywords: [
              i18n.t('subagents.settings.enabled.description'),
              'subagent',
              'swarm',
              'parallel',
              'orchestration',
              'enable',
            ],
          },
          {
            id: 'subagents.maxConcurrency',
            label: i18n.t('subagents.settings.maxConcurrency.label'),
            keywords: ['concurrency', 'workers', 'swarm'],
          },
          ...subagentSettings.settings().profiles.map((profile) => ({
            id: `subagents.profile.${profile.id}`,
            label: profile.name,
            keywords: [profile.roleKind ?? profile.id, profile.harnessId, 'profile'],
          })),
        ];
      },
    },
    {
      id: 'usage' as const,
      get label() {
        return i18n.t('shell.settings.usage');
      },
      get description() {
        return i18n.t('settings.description.usage');
      },
      icon: () => <Gauge class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.ai,
      component: () => (
        <UsageSettingsPanel
          store={usageRailSettings}
          sources={() => usageMeterRegistry.list()}
          tokensSaved={() => contextSession.stats().totalTokensSaved}
          locale={i18n.locale()}
        />
      ),
      get entries() {
        return [
          {
            id: 'usage.meters',
            label: i18n.t('settings.usage.meters.label'),
            keywords: [
              i18n.t('settings.usage.meters.heading'),
              'usage',
              'quota',
              'limit',
              'rail',
              'meter',
              'reorder',
            ],
          },
          {
            id: 'usage.cacheSavings',
            label: i18n.t('settings.usage.cache.label'),
            keywords: [i18n.t('settings.usage.cache.heading'), 'cache', 'tokens', 'savings'],
          },
          ...usageMeterRegistry.list().map((source) => ({
            id: `usage.meter.${source.id}`,
            label: source.label,
            keywords: ['usage', source.providerId, source.sourceKind],
          })),
        ];
      },
    },
    {
      id: 'extensions',
      get label() {
        return i18n.t('shell.view.extensions');
      },
      get description() {
        return i18n.t('settings.description.extensions');
      },
      icon: () => <Puzzle class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.extensions,
      component: () => <ExtensionsPanel session={extensibilitySession} locale={i18n.locale()} />,
    },
    {
      id: 'qualification',
      get label() {
        return i18n.t('shell.settings.qualification');
      },
      get description() {
        return i18n.t('settings.description.qualification');
      },
      icon: () => <ShieldCheck class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
      group: settingsGroups.system,
      component: () => <QualificationPanel session={qualificationSession} locale={i18n.locale()} />,
    },
    ...(showDiagnostics()
      ? [
          {
            id: 'diagnostics' as const,
            get label() {
              return i18n.t('shell.view.diagnostics');
            },
            get description() {
              return i18n.t('settings.description.diagnostics');
            },
            icon: () => <Activity class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />,
            group: settingsGroups.system,
            component: () => <Diagnostics ahpStatus={() => ahpClient?.state.status ?? 'idle'} />,
          },
        ]
      : []),
  ]);

  const shellModalRegistry = createModalRegistry([
    {
      id: 'settings-hub',
      get title() {
        return i18n.t('shell.view.settings');
      },
      size: 'xl',
      layout: 'split',
      dismissible: true,
      modal: false,
      component: () => (
        <IndexTabsHost<SettingsTab>
          ariaLabel={i18n.t('shell.view.settings')}
          title={i18n.t('shell.view.settings')}
          navToggleLabel={i18n.t('settings.navToggle')}
          tabs={settingsRegistry.list().map((section) => ({
            id: section.id,
            label: section.label,
            description: section.description,
            icon: section.icon,
            group: section.group,
          }))}
          value={settingsTab()}
          onChange={(id) => setSettingsTab(resolveSettingsTab(id))}
          confirmLeave={(proceed, saveAndProceed) => setPendingLeave({ proceed, saveAndProceed })}
          leaveGuardRef={(api) => {
            settingsGuard = api;
          }}
          search={{
            get label() {
              return i18n.t('settings.search.label');
            },
            get clearLabel() {
              return i18n.t('settings.search.clear');
            },
            get resultsLabel() {
              return i18n.t('settings.search.results');
            },
            get emptyLabel() {
              return i18n.t('settings.search.empty');
            },
            query: (text) => settingsRegistry.search(text),
          }}
        >
          <Dynamic component={settingsRegistry.get(settingsTab())?.component} />
        </IndexTabsHost>
      ),
    },
    {
      id: 'confirm-gate',
      get title() {
        return pendingLeave()?.saveAndProceed
          ? i18n.t('settings.unsaved.providerTitle')
          : i18n.t('settings.unsaved.title');
      },
      get description() {
        return i18n.t('settings.unsaved.description');
      },
      size: 'sm',
      dismissible: true,
      component: (props) => (
        <div class="flex justify-end gap-2 pt-2">
          <Button
            variant="destructive"
            disabled={leaveSaving()}
            onClick={() => {
              const req = pendingLeave();
              setPendingLeave(null);
              req?.proceed();
            }}
          >
            {i18n.t('settings.unsaved.discard')}
          </Button>
          <Button variant="secondary" disabled={leaveSaving()} onClick={() => props.onClose()}>
            {pendingLeave()?.saveAndProceed
              ? i18n.t('settings.unsaved.stay')
              : i18n.t('settings.unsaved.keep')}
          </Button>
          <Show when={pendingLeave()?.saveAndProceed}>
            {(saveAndProceed) => (
              <Button
                variant="primary"
                disabled={leaveSaving()}
                onClick={() => {
                  if (leaveSaving()) return;
                  setLeaveSaving(true);
                  void saveAndProceed()()
                    .then((ok) => {
                      if (ok) setPendingLeave(null);
                      else props.onClose();
                    })
                    .finally(() => setLeaveSaving(false));
                }}
              >
                {i18n.t('settings.unsaved.saveContinue')}
              </Button>
            )}
          </Show>
        </div>
      ),
    },
    {
      id: 'subagents-import',
      get title() {
        return i18n.t('subagents.import.title');
      },
      size: 'md',
      dismissible: true,
      component: (modalProps) => (
        // Not keyed: a rescan updates the props in place, so the user's ticks survive it.
        <Show when={repoImport()}>
          {(state) => (
            <RepoAgentImportPreview
              locale={i18n.locale()}
              candidates={state().result.candidates}
              errors={state().result.errors}
              savedProfileIds={subagentSettings.settings().profiles.map((p) => p.id)}
              includeForeign={state().includeForeign}
              scanning={repoScanBusy()}
              onIncludeForeignChange={(next) => void scanRepoAgents(next)}
              onImport={importRepoAgentProfiles}
              onCancel={() => modalProps.onClose()}
            />
          )}
        </Show>
      ),
    },
    {
      id: 'confirm-rewind',
      get title() {
        return i18n.t('chat.rewind.confirmTitle');
      },
      get description() {
        return i18n.t('chat.rewind.confirmBody');
      },
      size: 'sm',
      dismissible: true,
      component: (props) => (
        <div class="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => props.onClose()}>
            {i18n.t('chat.rewind.cancel')}
          </Button>
          <Button variant="destructive" onClick={() => settleRewindConfirm(true)}>
            {i18n.t('chat.rewind.confirmAction')}
          </Button>
        </div>
      ),
    },
    {
      id: 'engine-reconnecting',
      get title() {
        return i18n.t('shell.engine.reconnectingTitle');
      },
      get description() {
        return i18n.t('shell.engine.reconnectingBody');
      },
      size: 'sm',
      dismissible: false,
      component: () => null,
    },
  ]);

  const handleSelectRightTab = (paneId: string, tabId: string): void => {
    if (isPrimaryPane(paneId)) {
      setPrimaryActiveTabId(tabId);
      return;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId ? { ...prev, activeTabId: tabId } : prev,
    );
  };

  const cleanupPreviewIfNoPaneHasPreview = (): void => {
    let anyHasPreview = false;
    for (const paneId of ['primary', 'secondary'] as const) {
      const hasPreview = rightPanes().some(
        (p) => p.id === paneId && p.tabs.some((t) => t.kind === 'preview'),
      );
      if (hasPreview) {
        anyHasPreview = true;
      } else {
        const paneSession = previewSessionForPane(paneId);
        paneSession.setCovered(true);
        for (const tab of [...paneSession.tabs()]) {
          void paneSession.closeTab(tab.tabId);
        }
      }
    }
    if (!anyHasPreview) {
      previewSession.setCoveredByOverlay(true);
    }
  };

  const closeRightPane = (paneId: string): void => {
    // Keep the split direction while the closing column animates out (a lone column looks the same in
    // either direction); the next split sets it explicitly.
    if (isPrimaryPane(paneId)) {
      const secondary = extraRightPane();
      if (secondary && secondary.tabs.length > 0) {
        const [promoted, ...rest] = secondary.tabs;
        // The survivor keeps its own id so its slot stays put and the closed column is the one removed.
        setPrimaryPaneKey(secondary.id === 'secondary' ? 'secondary' : 'primary');
        setExtraRightPane(null);
        setPrimaryExtraTabs(rest);
        if (promoted) {
          setPrimaryActiveTabId('primary-root');
          layout.openSplit(promoted.kind as 'preview' | 'git' | 'parallel' | 'side-chat');
        }
      } else {
        setPrimaryExtraTabs([]);
        setPrimaryActiveTabId('primary-root');
        layout.closeSplit();
      }

      cleanupPreviewIfNoPaneHasPreview();
      return;
    }
    setExtraRightPane(null);
    cleanupPreviewIfNoPaneHasPreview();
  };

  const handleCloseRightTab = (paneId: string, tabId: string): void => {
    if (isPrimaryPane(paneId)) {
      if (tabId === 'primary-root') {
        const extras = primaryExtraTabs();
        if (extras.length > 0) {
          const [nextRoot, ...rest] = extras;
          setPrimaryExtraTabs(rest);
          if (nextRoot) {
            layout.openSplit(nextRoot.kind as SplitPanelId);
          }
          setPrimaryActiveTabId('primary-root');
          cleanupPreviewIfNoPaneHasPreview();
        } else {
          closeRightPane(primaryPaneKey());
        }
        return;
      }
      const nextExtras = primaryExtraTabs().filter((t) => t.id !== tabId);
      setPrimaryExtraTabs(nextExtras);
      if (primaryActiveTabId() === tabId) {
        setPrimaryActiveTabId('primary-root');
      }
      cleanupPreviewIfNoPaneHasPreview();
      return;
    }
    setExtraRightPane((prev) => {
      if (!prev || prev.id !== paneId) return prev;
      const nextTabs = prev.tabs.filter((t) => t.id !== tabId);
      if (nextTabs.length === 0) {
        return null;
      }
      return {
        ...prev,
        tabs: nextTabs,
        activeTabId: prev.activeTabId === tabId ? (nextTabs[0]?.id ?? null) : prev.activeTabId,
      };
    });
    cleanupPreviewIfNoPaneHasPreview();
  };

  const handleSpawnRightTab = (paneId: string, kind: RightPaneKind): void => {
    setRightPanesCollapsed(false);
    const targetPane = rightPanes().find((p) => p.id === paneId);
    const onlyTab = targetPane?.tabs.length === 1 ? targetPane.tabs[0] : undefined;
    const paneSession = previewSessionForPane(paneId);
    const hasEmptyPreviewOnly = onlyTab?.kind === 'preview' && paneSession.tabs().length === 0;
    const hasNewTabOnly = onlyTab?.kind === 'new-tab';

    if (kind === 'preview') {
      const existingPreview = targetPane?.tabs.find((t) => t.kind === 'preview');
      if (existingPreview) {
        void paneSession.openTab();
        handleSelectRightTab(paneId, existingPreview.id);
        return;
      }
      if (hasNewTabOnly && onlyTab) {
        if (isPrimaryPane(paneId)) {
          layout.openSplit('preview');
          setPrimaryExtraTabs([]);
          setPrimaryActiveTabId('primary-root');
        } else {
          setExtraRightPane((prev) =>
            prev && prev.id === paneId
              ? { ...prev, tabs: [{ ...onlyTab, kind: 'preview' }], activeTabId: onlyTab.id }
              : prev,
          );
        }
        return;
      }
    } else if (onlyTab && (hasNewTabOnly || hasEmptyPreviewOnly)) {
      if (isPrimaryPane(paneId)) {
        layout.openSplit(kind as SplitPanelId);
        setPrimaryExtraTabs([]);
        setPrimaryActiveTabId('primary-root');
        cleanupPreviewIfNoPaneHasPreview();
      } else {
        setExtraRightPane((prev) =>
          prev && prev.id === paneId
            ? { ...prev, tabs: [{ ...onlyTab, kind }], activeTabId: onlyTab.id }
            : prev,
        );
        cleanupPreviewIfNoPaneHasPreview();
      }
      return;
    }
    nextPaneTabSeq += 1;
    const newTab: RightPaneTabState = { id: `split-tab-${nextPaneTabSeq}`, kind };
    if (isPrimaryPane(paneId)) {
      setPrimaryExtraTabs((prev) => [...prev, newTab]);
      setPrimaryActiveTabId(newTab.id);
      return;
    }
    setExtraRightPane((prev) =>
      prev && prev.id === paneId
        ? { ...prev, tabs: [...prev.tabs, newTab], activeTabId: newTab.id }
        : prev,
    );
  };

  const handleSplitRightPane = (
    fromPaneId?: string,
    direction: 'horizontal' | 'vertical' = 'horizontal',
  ): void => {
    if (rightPanes().length >= MAX_RIGHT_PANES) return;
    setRightPanesCollapsed(false);
    setRightSplitDirection(direction);
    const sourceId = fromPaneId ?? primaryPaneKey();
    const sourcePane = rightPanes().find((p) => p.id === sourceId);
    if (sourcePane && sourcePane.tabs.length > 1) {
      const activeTab =
        sourcePane.tabs.find((t) => t.id === sourcePane.activeTabId) ?? sourcePane.tabs.at(-1);
      if (activeTab) {
        handleCloseRightTab(sourceId, activeTab.id);
        setExtraRightPane({
          id: secondaryPaneKey(),
          activeTabId: activeTab.id,
          tabs: [activeTab],
          flexGrow: 1,
        });

        return;
      }
    }
    nextPaneTabSeq += 1;
    const tabId = `split-tab-${nextPaneTabSeq}`;
    setExtraRightPane({
      id: secondaryPaneKey(),
      activeTabId: tabId,
      tabs: [{ id: tabId, kind: 'new-tab' }],
      flexGrow: 1,
    });
  };

  const activeSubagentRuns = (): readonly SubagentRunState[] =>
    subagentSession.runsForThread(chatSession.activeThreadId());

  const activeSubagentSideChatId = (): string | null => {
    const isPaneVisible = visibleRightPanes().some((pane) => {
      const active = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0];
      return active?.kind === 'subagent-chat';
    });
    return isPaneVisible ? subagentSession.activeSideChatRunId() : null;
  };

  const openSubagentSideChat = (runId: string): void => {
    subagentSession.openSideChat(runId);
    setRightPanesCollapsed(false);
    const placement = resolveSubagentSideChatPlacement(rightPanes());
    if (placement.action === 'select') {
      handleSelectRightTab(placement.paneId, placement.tabId);
    } else if (placement.action === 'spawn-tab') {
      handleSpawnRightTab(placement.paneId, 'subagent-chat');
    } else {
      setPrimaryActiveTabId('primary-root');
      layout.openSplit('subagent-chat');
    }
  };

  const handleAbortSubagent = (run: SubagentRunState): void => {
    const tid = run.parentThreadId ?? chatSession.activeThreadId();
    if (!tid) return;
    void subagentSession.abortRun(tid, run.runId).then((aborted) => {
      if (!aborted) spawnToast('error', i18n.t('subagents.sideChat.abortFailed'));
    });
  };

  const subagentPromptPort: SubagentPromptPort = {
    activeThreadId: () => chatSession.activeThreadId(),
    isTurnRunning: () =>
      Boolean(chatSession.activeThread()?.turns.some((turn) => turn.status === 'open')),
    currentDraft: () => chatSession.currentDraft(),
    updateCurrentDraft: (updater) => chatSession.updateCurrentDraft(updater),
    ...(chatSession.updateDraftForThread
      ? { updateDraftForThread: chatSession.updateDraftForThread }
      : {}),
    sendCurrentDraft: () => chatSession.sendCurrentDraft(),
    sendMidStream: (mode, prompt) => chatSession.sendMidStream(mode, prompt),
  };

  const handleRetrySubagent = (run: SubagentRunState): void => {
    const label = run.profileName ?? run.profileId;
    void sendSubagentPrompt(
      subagentPromptPort,
      i18n.t('subagents.sideChat.retryPrompt', { name: label }),
    );
  };

  const handleSubagentFollowUp = (run: SubagentRunState, message: string): void => {
    const label = run.profileName ?? run.profileId;
    void sendSubagentPrompt(subagentPromptPort, `[${label}] ${message}`);
  };

  const sessionSubagents = (): readonly InspectorSubagentItem[] => {
    const items: InspectorSubagentItem[] = [];
    for (const run of parallelSession.runs()) {
      for (const candidate of run.candidates) {
        const mappedStatus: InspectorSubagentItem['status'] =
          candidate.status === 'completed'
            ? 'completed'
            : candidate.status === 'failed'
              ? 'failed'
              : candidate.status === 'running'
                ? 'running'
                : 'waiting';
        items.push({
          id: candidate.candidateId,
          name: candidate.label,
          role: candidate.branchName,
          model: candidate.routeId,
          status: mappedStatus,
        });
      }
    }
    return items;
  };

  let initializedAppearance = false;
  createEffect(appearanceSession.state, (state) => {
    if (!initializedAppearance) {
      initializedAppearance = true;
      return;
    }
    controller.update(state);
  });
  let initializedLocale = false;
  createEffect(
    () => appearanceSession.state().settings.locale,
    (nextLocale, prevLocale) => {
      if (!initializedLocale) {
        initializedLocale = true;
        return;
      }
      if (prevLocale !== undefined && nextLocale !== prevLocale) {
        i18n.setLocale(nextLocale);
      }
    },
  );
  let initializedHandoff = false;
  createEffect(chatSession.lastHandoff, (handoff) => {
    if (!initializedHandoff) {
      initializedHandoff = true;
      return;
    }
    if (handoff) void contextSession.refreshStats();
  });
  createEffect(
    () => undefined,
    () => {
      let cancelPreload: (() => void) | undefined;
      if (import.meta.env?.MODE === 'test' || isInstantMotion()) {
        preloadHeavyPaneModules();
      } else if (typeof requestIdleCallback === 'function') {
        const idleId = requestIdleCallback(() => preloadHeavyPaneModules());
        cancelPreload = () => cancelIdleCallback(idleId);
      } else {
        const timerId = setTimeout(preloadHeavyPaneModules, 250);
        cancelPreload = () => clearTimeout(timerId);
      }
      void previewSession.loadStatus();
      void appearanceSession.load().then(() => {
        if (!appearanceSession.ready()) {
          if (appearanceSession.errorOperation() === 'load') {
            spawnToast('error', i18n.t('shell.error.engineAttach'));
          }
          return;
        }
        if (props.locale === undefined) {
          i18n.setLocale(appearanceSession.state().settings.locale);
        }
        void chatSession.load();
        void workspaceSession.load();
        void parallelSession.load();
        void providerSession.load();
        void extensibilitySession.load();
        void automationSession.load();
        void qualificationSession.load();
        void contextSession.load();
      });
      void secondaryPreviewTabSession.loadTabs();
      void previewTabSession.loadTabs().then(() => setBrowserTabsLoaded(true));

      const onShellKeyDown = (event: KeyboardEvent): void => {
        if (browserShortcuts.handleKeyDown(event)) event.preventDefault();
      };
      document.addEventListener('keydown', onShellKeyDown);
      let disconnectRelay: (() => void) | undefined;
      let relayDisposed = false;
      void connectKeyRelay(previewIpc, browserShortcuts)
        .then((disconnect) => {
          if (relayDisposed) disconnect();
          else disconnectRelay = disconnect;
        })
        .catch(() => undefined);
      return () => {
        cancelPreload?.();
        document.removeEventListener('keydown', onShellKeyDown);
        relayDisposed = true;
        disconnectRelay?.();
      };
    },
  );

  // Leaving the engine attached on unmount is deliberate: only Diagnostics' explicit Quit stops it.
  onCleanup(() => {
    controller.dispose();
    appearanceSession.dispose();
    chatSession.dispose();
    workspaceSession.dispose();
    parallelSession.dispose();
    providerSession.dispose();
    extensibilitySession.dispose();
    automationSession.dispose();
    qualificationSession.dispose();
    subagentSession.dispose();
    browserShortcuts.dispose();
    previewTabSession.dispose();
    secondaryPreviewTabSession.dispose();
  });

  const renderTopRightControls = (): JSX.Element => (
    <div class="flex items-center gap-1 shrink-0">
      <InspectorTitlebarButton
        session={chatSession}
        workspaceSession={workspaceSession}
        subagents={sessionSubagents()}
        onOpenGit={() => {
          setRightPanesCollapsed(false);
          layout.openSplit('git');
        }}
        onFocusSubagent={() => openDrawer('threads')}
        subagentRuns={activeSubagentRuns()}
        subagentProfiles={subagentSettings.settings().profiles}
        activeSubagentSideChatId={activeSubagentSideChatId()}
        onOpenSubagentSideChat={openSubagentSideChat}
        onAbortSubagent={handleAbortSubagent}
        onRetrySubagent={handleRetrySubagent}
      />
      <ChromeIconButton
        variant="toolbar"
        pressed={layout.terminalOpen()}
        ariaLabel={i18n.t('shell.header.terminal')}
        title={i18n.t('shell.shortcutHint.terminal')}
        onPointerEnter={preloadHeavyPaneModules}
        onClick={() => layout.toggleTerminal()}
        icon={() => <Terminal class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
      />
      <ChromeIconButton
        variant="toolbar"
        pressed={visibleRightPanes().length > 0}
        ariaLabel={i18n.t('shell.split.togglePanes')}
        title={i18n.t('shell.shortcutHint.sidePanes')}
        onPointerEnter={preloadHeavyPaneModules}
        onClick={toggleSidePanes}
        icon={() => <PanelRight class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
      />
    </div>
  );

  const renderRightControls = (): JSX.Element => (
    <div class="flex items-center gap-1 shrink-0">
      {renderTopRightControls()}
      <div aria-hidden="true" class="w-0 h-4 mx-1 shrink-0 ura-divider-l" />
      <WindowControls
        labels={{
          minimize: i18n.t('shell.window.minimize'),
          maximize: i18n.t('shell.window.maximize'),
          restore: i18n.t('shell.window.restore'),
          close: i18n.t('shell.window.close'),
        }}
      />
    </div>
  );

  return (
    <PrimitiveI18nProvider i18n={i18n}>
      <WorkspaceShell
        canvasClass="rounded-panel"
        drawerRevealPx={sidebarOpen() ? leftWidthPx() : 0}
        sidebarToggle={
          <ChromeIconButton
            variant="toolbar"
            pressed={sidebarOpen()}
            quietPressed
            ariaLabel={i18n.t('shell.sidebar.toggle')}
            title={i18n.t('shell.shortcutHint.sidebar')}
            onClick={() => layout.setLeftOpen(!sidebarOpen())}
            class="pointer-events-auto"
            icon={() => <PanelLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
          />
        }
        stageRef={(el) => {
          splitRowRef = el;
        }}
        topBar={
          <header
            data-tauri-drag-region
            data-shell-topbar="true"
            class="h-control-height pl-2 pr-2 flex items-center justify-between gap-2 shrink-0 bg-bg-surface"
          >
            <div data-tauri-drag-region class="flex-1 min-w-0 self-stretch" />
            {renderRightControls()}
          </header>
        }
        mainDataChatPane
        splitFocused={isSplitExpanded()}
        mainStyle={chatStyle()}
        rail={
          <ActivityRail
            ariaLabel={i18n.t('shell.navLabel')}
            registry={shellDrawerRegistry}
            activeDrawerId={drawerPanel()}
            drawerOpen={sidebarOpen()}
            onSelectDrawer={(id) => {
              const drawerMap: Partial<Record<string, DrawerPanel>> = {
                threads: 'threads',
                explorer: 'explorer',
                git: 'git',
                extensions: 'extensions',
                automation: 'automation',
              };
              const target = Object.hasOwn(drawerMap, id) ? drawerMap[id] : undefined;
              if (target) {
                openDrawer(target);
              }
            }}
            bottomSlot={
              <>
                <UsageLimitRings
                  meters={railUsageMeters}
                  onCustomize={() => openSettingsOn('usage')}
                />
                <Show when={showDiagnostics()}>
                  <ChromeIconButton
                    variant="nav"
                    pressed={diagnosticsPressed()}
                    ariaLabel={i18n.t('shell.view.diagnostics')}
                    title={i18n.t('shell.view.diagnostics')}
                    onClick={() => openSettingsOn('diagnostics')}
                    icon={() => (
                      <Activity class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                    )}
                  />
                </Show>
                <ChromeIconButton
                  variant="nav"
                  pressed={settingsOpen()}
                  ariaLabel={i18n.t('shell.view.settings')}
                  title={i18n.t('shell.view.settings')}
                  onClick={() => {
                    if (settingsOpen()) leaveSettings(() => setSettingsOpen(false));
                    else openSettingsOn('appearance');
                  }}
                  icon={() => <Settings class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                />
              </>
            }
          />
        }
        drawer={
          <SecondaryDrawerHost
            open={sidebarOpen()}
            activeDrawerId={drawerPanel()}
            registry={shellDrawerRegistry}
            widthPx={leftWidthPx()}
            hideCloseButton
            closeLabel={i18n.t('shell.sidebar.toggle')}
            closeTitle={i18n.t('shell.shortcutHint.sidebar')}
            closeIcon={() => <PanelLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
            resizeLabel={i18n.t('shell.layout.resizeLeft')}
            headerActions={
              <Show when={drawerPanel() === 'git'}>
                <ChromeIconButton
                  variant="toolbar"
                  ariaLabel={i18n.t('shell.split.open')}
                  title={i18n.t('shell.split.open')}
                  onClick={() => {
                    if (drawerPanel() === 'git') {
                      setRightPanesCollapsed(false);
                      layout.promoteLeftToSplit('git');
                    }
                  }}
                  icon={() => <Columns2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
                />
              </Show>
            }
            onClose={() => layout.setLeftOpen(false)}
            onResizeWidth={(next, commit) => layout.setLeftWidthPx(next, commit)}
            onResetWidth={() => layout.resetLeftWidth()}
            onDragStateChange={setResizing}
          />
        }
        main={
          <>
            <div class="flex-1 min-w-0 min-h-0 flex overflow-hidden">
              <ChatWorkspace
                session={chatSession}
                contextSession={contextSession}
                workspaceSession={workspaceSession}
                pickFile={props.pickFile}
                sessionTitle={activeSessionTitle()}
                hideHeader
                inspectorOpen={visibleRightPanes().length === 0 || rightPaneRevealing()}
                activeTurnSendMode={appearanceSession.state().settings.activeTurnSendMode}
                queuedFollowUps={chatSession.queuedItems()}
                onSendMidStream={chatSession.sendMidStream}
                onPromoteQueuedToSteer={chatSession.promoteQueued}
                onCancelQueued={chatSession.cancelQueued}
                onRewindTurn={(turnId, threadId) =>
                  chatSession.rewindTurn(turnId, undefined, threadId)
                }
                confirmRewind={confirmRewind}
                checkpointTurnIds={checkpointTurnIds()}
                followStreaming={appearanceSession.state().settings.followStreaming}
                collapseLongUserMessages={
                  appearanceSession.state().settings.collapseLongUserMessages
                }
                stickyUserHeader={appearanceSession.state().settings.stickyUserHeader}
                promptNavigator={appearanceSession.state().settings.promptNavigator}
                inlineAssistantActions={appearanceSession.state().settings.inlineAssistantActions}
                timeFormat={appearanceSession.state().settings.timeFormat}
                onOpenGit={() => {
                  setRightPanesCollapsed(false);
                  layout.openSplit('git');
                }}
                onOpenFile={(relPath) => {
                  void workspaceSession.openExplorerFile(relPath).then((ok) => {
                    if (!ok) {
                      spawnToast('error', i18n.t('git.explorer.previewFailed'));
                      return;
                    }
                    setRightPanesCollapsed(false);
                    layout.openSplit('file-explorer');
                    setPrimaryActiveTabId('primary-root');
                  });
                }}
                onOpenParallel={() => openDrawer('threads')}
                subagents={sessionSubagents()}
                onFocusSubagent={() => openDrawer('threads')}
                subagentRuns={activeSubagentRuns()}
                subagentProfiles={subagentSettings.settings().profiles}
                activeSubagentSideChatId={activeSubagentSideChatId()}
                onOpenSubagentSideChat={openSubagentSideChat}
                onAbortSubagent={handleAbortSubagent}
                onRetrySubagent={handleRetrySubagent}
                composerModels={{
                  registry: providerSession.models,
                  providers: providerSession.providers,
                  toggleRegistryFavorite: (routeId) => {
                    void providerSession.toggleFavorite(routeId);
                  },
                  onAddProvider: () => openSettingsOn('providers'),
                  onOpenHarnesses: () => openSettingsOn('harnesses'),
                }}
              />
            </div>

            <BottomDrawerHost
              open={layout.terminalOpen()}
              tabs={bottomTabs()}
              activeTabId={bottomActiveTabId()}
              heightPx={layout.terminalHeightPx()}
              minHeightPx={TERMINAL_HEIGHT_MIN_PX}
              maxHeightPx={TERMINAL_HEIGHT_MAX_PX}
              registry={shellBottomPaneRegistry}
              ariaLabel={i18n.t('git.terminal.toggle')}
              resizeLabel={i18n.t('shell.layout.resizeTerminal')}
              closeTabLabel={i18n.t('primitive.close')}
              onSelectTab={setBottomActiveTabId}
              onCloseTab={(tabId) => {
                const remaining = bottomTabs().filter((t) => t.id !== tabId);
                if (remaining.length === 0) {
                  setBottomTabs([
                    {
                      id: 'terminal-main',
                      kind: 'terminal',
                      title: i18n.t('git.terminal.toggle'),
                    },
                  ]);
                  setBottomActiveTabId('terminal-main');
                  layout.setTerminalOpen(false);
                } else {
                  setBottomTabs(remaining);
                  if (bottomActiveTabId() === tabId) {
                    setBottomActiveTabId(remaining[0]?.id ?? 'terminal-main');
                  }
                }
              }}
              onSpawnTab={(kind) => {
                nextPaneTabSeq += 1;
                const id = `bottom-tab-${nextPaneTabSeq}`;
                setBottomTabs((prev) => [...prev, { id, kind }]);
                setBottomActiveTabId(id);
              }}
              onResizeHeight={(next, commit) => layout.setTerminalHeightPx(next, commit)}
              onResetHeight={() => layout.resetTerminalHeight()}
              onDragStateChange={setResizing}
            />
          </>
        }
        rightSplit={
          <RightSplitHost
            panes={browserLabeledPanes()}
            registry={shellRightPaneRegistry}
            contentInert={resizing()}
            overlay={narrowWindow()}
            expanded={splitExpanded()}
            containerFlexGrow={layout.splitRatio()}
            splitDirection={rightSplitDirection()}
            onRevealActiveChange={setRightPaneRevealing}
            paneAriaLabel={i18n.t('shell.split.label')}
            paneClass="rounded-panel border border-solid border-border-subtle bg-bg-canvas"
            hideSingleTabKind={
              previewTabSession.tabs().length > 0 || secondaryPreviewTabSession.tabs().length > 0
                ? 'preview'
                : undefined
            }
            closeTabLabel={i18n.t('primitive.close')}
            moreLabel={i18n.t('shell.split.more')}
            splitBottomLabel={i18n.t('shell.split.splitBottom')}
            closePaneLabel={i18n.t('shell.split.closePane')}
            primarySplitter={{
              ariaLabel: i18n.t('shell.layout.resizeSplit'),
              value: chatShare(),
              min: CHAT_SHARE_MIN,
              max: CHAT_SHARE_MAX,
              step: 0.02,
              shiftStep: 0.1,
              onChange: (next, commit) => layout.setSplitRatio(1 - next, commit),
              onReset: () => layout.resetSplitRatio(),
              resolvePointerValue: (clientX) => chatShareAt(clientX),
            }}
            onSelectTab={handleSelectRightTab}
            onCloseTab={handleCloseRightTab}
            onClosePane={closeRightPane}
            onSpawnTab={handleSpawnRightTab}
            onSplitRight={(fromPaneId) => handleSplitRightPane(fromPaneId, 'horizontal')}
            onSplitBottom={(fromPaneId) => handleSplitRightPane(fromPaneId, 'vertical')}
            resolveSpawnEntries={(_pane, activeTab, defaults) => {
              const visibleDefaults = defaults.filter(
                (entry) =>
                  entry.kind !== 'new-tab' &&
                  entry.kind !== 'file-explorer' &&
                  entry.kind !== 'context-inspector',
              );
              if (activeTab?.kind === 'preview') {
                return visibleDefaults.map((entry) =>
                  entry.kind === 'preview'
                    ? { ...entry, label: i18n.t('shell.split.browserTab'), disabled: false }
                    : entry,
                );
              }
              return visibleDefaults;
            }}
            renderPaneLeading={(pane, activeTab) => {
              const paneSession = previewSessionForPane(pane.id);
              if (
                activeTab?.kind !== 'preview' ||
                pane.tabs.length !== 1 ||
                paneSession.tabs().length === 0
              ) {
                return undefined;
              }
              return (
                <BrowserTabStrip
                  session={paneSession}
                  labels={previewTabStripLabels()}
                  embedded
                  hideNewTabButton
                />
              );
            }}
            onResizePane={(paneId, flexGrow) => {
              setExtraRightPane((prev) =>
                prev && prev.id === paneId ? { ...prev, flexGrow } : prev,
              );
            }}
            onResetPaneSize={(paneId) => {
              setExtraRightPane((prev) =>
                prev && prev.id === paneId ? { ...prev, flexGrow: 1 } : prev,
              );
            }}
            onDragStateChange={setResizing}
            renderPaneTrailing={(pane, activeTab) => {
              const isPrimary = isPrimaryPane(pane.id);
              const activeKind = activeTab?.kind;
              const canDockLeft = isPrimary && activeKind === 'git';
              const canExpand = isPrimary && !narrowWindow();

              return (
                <>
                  <Show when={canDockLeft}>
                    <button
                      type="button"
                      aria-label={i18n.t('shell.split.dockLeft')}
                      title={i18n.t('shell.split.dockLeft')}
                      onClick={() => layout.dockSplitToLeft()}
                      class="ura-pane-bar-btn inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover transition-colors duration-fast cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                    >
                      <PanelLeft class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                    </button>
                  </Show>
                  <Show when={canExpand}>
                    <button
                      type="button"
                      aria-label={
                        splitExpanded()
                          ? i18n.t('shell.split.collapse')
                          : i18n.t('shell.split.expand')
                      }
                      aria-pressed={splitExpanded() ? 'true' : 'false'}
                      title={
                        splitExpanded()
                          ? i18n.t('shell.split.collapse')
                          : i18n.t('shell.split.expand')
                      }
                      data-shortcut="Ctrl+Shift+F"
                      onClick={() => toggleSplitExpand()}
                      class="ura-pane-bar-btn inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-secondary hover:text-fg-primary hover:bg-element-fill-hover aria-pressed:bg-element-fill-selected aria-pressed:text-fg-primary transition-colors duration-fast cursor-pointer shrink-0 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                    >
                      <Show
                        when={splitExpanded()}
                        fallback={
                          <Maximize class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                        }
                      >
                        <Minimize class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                      </Show>
                    </button>
                  </Show>
                </>
              );
            }}
          />
        }
        overlays={
          <>
            <ModalHost
              stack={[
                ...(settingsOpen() ? [SETTINGS_MODAL_ENTRY] : []),
                ...(settingsOpen() && pendingLeave() !== null ? [CONFIRM_LEAVE_ENTRY] : []),
                ...(pendingRewind() !== null ? [CONFIRM_REWIND_ENTRY] : []),
                ...((): { instanceId: string; modalId: string; origin?: Element }[] => {
                  const entry = repoImportEntry();
                  return settingsOpen() && entry ? [entry] : [];
                })(),
                ...(engineReconnecting() ? [ENGINE_RECONNECTING_ENTRY] : []),
              ]}
              registry={shellModalRegistry}
              closeLabel={i18n.t('primitive.close')}
              onClose={(instanceId) => {
                if (instanceId === 'confirm-rewind') settleRewindConfirm(false);
                else if (instanceId === 'subagents-import') setRepoImport(null);
                else if (instanceId === 'confirm-leave') setPendingLeave(null);
                else leaveSettings(() => setSettingsOpen(false));
              }}
            />
            <GlassToastHost />
            <GlobalGlassTooltip />
          </>
        }
      />
    </PrimitiveI18nProvider>
  );
}
