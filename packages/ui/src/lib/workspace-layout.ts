import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from './sync-signal';

export type LeftPanelId = 'threads' | 'explorer' | 'parallel' | 'git' | 'extensions' | 'automation';
export type SplitPanelId =
  | 'preview'
  | 'terminal'
  | 'git'
  | 'git-history'
  | 'parallel'
  | 'side-chat'
  | 'file-explorer'
  | 'context-inspector'
  | 'subagent-chat'
  | 'new-tab';

export const LEFT_WIDTH_MIN_PX = 220;
export const LEFT_WIDTH_MAX_PX = 420;
export const LEFT_WIDTH_DEFAULT_PX = 260;

export const SPLIT_RATIO_MIN = 0.3;
export const SPLIT_RATIO_MAX = 0.7;
export const SPLIT_RATIO_DEFAULT = 0.5;

export const TERMINAL_HEIGHT_MIN_PX = 140;
export const TERMINAL_HEIGHT_MAX_PX = 480;
export const TERMINAL_HEIGHT_DEFAULT_PX = 220;

export const WORKSPACE_LRU_LIMIT = 50;
export const DEFAULT_LAYOUT_STORAGE_KEY = 'usagii.layout.v1';

const LEFT_PANEL_IDS: ReadonlySet<LeftPanelId> = new Set([
  'threads',
  'explorer',
  'parallel',
  'git',
  'extensions',
  'automation',
]);
const SPLIT_PANEL_IDS: ReadonlySet<SplitPanelId> = new Set([
  'preview',
  'terminal',
  'git',
  'git-history',
  'parallel',
  'side-chat',
  'file-explorer',
  'context-inspector',
  'subagent-chat',
  'new-tab',
]);

function isLeftPanelId(value: unknown): value is LeftPanelId {
  return typeof value === 'string' && LEFT_PANEL_IDS.has(value as LeftPanelId);
}

function isSplitPanelId(value: unknown): value is SplitPanelId {
  return typeof value === 'string' && SPLIT_PANEL_IDS.has(value as SplitPanelId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface WorkspaceLayoutOverride {
  readonly leftPanel?: LeftPanelId;
  readonly splitOpen?: boolean;
  readonly splitTab?: SplitPanelId;
  readonly splitRatio?: number;
  readonly updatedAt: number;
}

export interface WorkspaceLayoutSnapshot {
  readonly version: 1;
  readonly leftOpen: boolean;
  readonly leftPanel: LeftPanelId;
  readonly leftWidthPx: number;
  readonly splitOpen: boolean;
  readonly splitTab: SplitPanelId;
  readonly splitRatio: number;
  readonly inspectorOpen: boolean;
  readonly terminalOpen: boolean;
  readonly terminalHeightPx: number;
  readonly byWorkspace: Readonly<Record<string, WorkspaceLayoutOverride>>;
}

export interface LayoutStoragePort {
  load(): unknown;
  save(snapshot: WorkspaceLayoutSnapshot): void;
}

export function clampLeftWidth(px: number): number {
  if (!Number.isFinite(px)) return LEFT_WIDTH_DEFAULT_PX;
  return Math.round(Math.min(LEFT_WIDTH_MAX_PX, Math.max(LEFT_WIDTH_MIN_PX, px)));
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return SPLIT_RATIO_DEFAULT;
  const clamped = Math.min(SPLIT_RATIO_MAX, Math.max(SPLIT_RATIO_MIN, ratio));
  return Math.round(clamped * 1000) / 1000;
}

export function clampTerminalHeight(px: number): number {
  if (!Number.isFinite(px)) return TERMINAL_HEIGHT_DEFAULT_PX;
  return Math.round(Math.min(TERMINAL_HEIGHT_MAX_PX, Math.max(TERMINAL_HEIGHT_MIN_PX, px)));
}

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayoutSnapshot = {
  version: 1,
  leftOpen: true,
  leftPanel: 'threads',
  leftWidthPx: LEFT_WIDTH_DEFAULT_PX,
  splitOpen: false,
  splitTab: 'preview',
  splitRatio: SPLIT_RATIO_DEFAULT,
  inspectorOpen: true,
  terminalOpen: false,
  terminalHeightPx: TERMINAL_HEIGHT_DEFAULT_PX,
  byWorkspace: {},
};

function pruneWorkspaceMap(
  entries: Readonly<Record<string, WorkspaceLayoutOverride>>,
): Readonly<Record<string, WorkspaceLayoutOverride>> {
  const keys = Object.keys(entries);
  if (keys.length <= WORKSPACE_LRU_LIMIT) {
    return entries;
  }
  const sorted = keys
    .map((key) => ({ key, entry: entries[key] as WorkspaceLayoutOverride }))
    .sort((a, b) => b.entry.updatedAt - a.entry.updatedAt)
    .slice(0, WORKSPACE_LRU_LIMIT);
  const next: Record<string, WorkspaceLayoutOverride> = {};
  for (const item of sorted) {
    next[item.key] = item.entry;
  }
  return next;
}

export function parseWorkspaceLayoutSnapshot(raw: unknown): WorkspaceLayoutSnapshot {
  const candidate =
    typeof raw === 'string'
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return null;
          }
        })()
      : raw;

  if (!isRecord(candidate) || candidate.version !== 1) {
    return DEFAULT_WORKSPACE_LAYOUT;
  }

  if (
    (candidate.leftOpen !== undefined && typeof candidate.leftOpen !== 'boolean') ||
    (candidate.leftPanel !== undefined && !isLeftPanelId(candidate.leftPanel)) ||
    (candidate.leftWidthPx !== undefined && typeof candidate.leftWidthPx !== 'number') ||
    (candidate.splitOpen !== undefined && typeof candidate.splitOpen !== 'boolean') ||
    (candidate.splitTab !== undefined && !isSplitPanelId(candidate.splitTab)) ||
    (candidate.splitRatio !== undefined && typeof candidate.splitRatio !== 'number') ||
    (candidate.inspectorOpen !== undefined && typeof candidate.inspectorOpen !== 'boolean') ||
    (candidate.terminalOpen !== undefined && typeof candidate.terminalOpen !== 'boolean') ||
    (candidate.terminalHeightPx !== undefined && typeof candidate.terminalHeightPx !== 'number') ||
    (candidate.byWorkspace !== undefined && !isRecord(candidate.byWorkspace))
  ) {
    return DEFAULT_WORKSPACE_LAYOUT;
  }

  const rawWorkspaces = isRecord(candidate.byWorkspace) ? candidate.byWorkspace : {};
  const normalizedWorkspaces: Record<string, WorkspaceLayoutOverride> = Object.create(null);
  for (const [wsId, entry] of Object.entries(rawWorkspaces)) {
    if (!wsId.trim() || !isRecord(entry)) continue;
    normalizedWorkspaces[wsId] = {
      ...(isLeftPanelId(entry.leftPanel) && { leftPanel: entry.leftPanel }),
      ...(typeof entry.splitOpen === 'boolean' && { splitOpen: entry.splitOpen }),
      ...(isSplitPanelId(entry.splitTab) && { splitTab: entry.splitTab }),
      ...(typeof entry.splitRatio === 'number' && {
        splitRatio: clampSplitRatio(entry.splitRatio),
      }),
      updatedAt:
        typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
          ? entry.updatedAt
          : 0,
    };
  }

  return {
    version: 1,
    leftOpen:
      typeof candidate.leftOpen === 'boolean'
        ? candidate.leftOpen
        : DEFAULT_WORKSPACE_LAYOUT.leftOpen,
    leftPanel: isLeftPanelId(candidate.leftPanel)
      ? candidate.leftPanel
      : DEFAULT_WORKSPACE_LAYOUT.leftPanel,
    leftWidthPx: clampLeftWidth(
      typeof candidate.leftWidthPx === 'number'
        ? candidate.leftWidthPx
        : DEFAULT_WORKSPACE_LAYOUT.leftWidthPx,
    ),
    splitOpen:
      typeof candidate.splitOpen === 'boolean'
        ? candidate.splitOpen
        : DEFAULT_WORKSPACE_LAYOUT.splitOpen,
    splitTab: isSplitPanelId(candidate.splitTab)
      ? candidate.splitTab
      : DEFAULT_WORKSPACE_LAYOUT.splitTab,
    splitRatio: clampSplitRatio(
      typeof candidate.splitRatio === 'number'
        ? candidate.splitRatio
        : DEFAULT_WORKSPACE_LAYOUT.splitRatio,
    ),
    inspectorOpen:
      typeof candidate.inspectorOpen === 'boolean'
        ? candidate.inspectorOpen
        : DEFAULT_WORKSPACE_LAYOUT.inspectorOpen,
    terminalOpen:
      typeof candidate.terminalOpen === 'boolean'
        ? candidate.terminalOpen
        : DEFAULT_WORKSPACE_LAYOUT.terminalOpen,
    terminalHeightPx: clampTerminalHeight(
      typeof candidate.terminalHeightPx === 'number'
        ? candidate.terminalHeightPx
        : DEFAULT_WORKSPACE_LAYOUT.terminalHeightPx,
    ),
    byWorkspace: pruneWorkspaceMap(normalizedWorkspaces),
  };
}

export function createMemoryLayoutStorage(
  initial?: WorkspaceLayoutSnapshot | unknown,
): LayoutStoragePort & { readonly saveCount: () => number } {
  let current: unknown = initial ?? null;
  let writes = 0;
  return {
    load: () => current,
    save: (snapshot) => {
      writes += 1;
      current = snapshot;
    },
    saveCount: () => writes,
  };
}

export function createLocalStorageLayoutPort(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
  key = DEFAULT_LAYOUT_STORAGE_KEY,
): LayoutStoragePort {
  const resolveStorage = (): Pick<Storage, 'getItem' | 'setItem'> | null => {
    if (storage) return storage;
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    return null;
  };

  return {
    load() {
      try {
        const target = resolveStorage();
        return target ? target.getItem(key) : null;
      } catch {
        return null;
      }
    },
    save(snapshot) {
      try {
        const target = resolveStorage();
        target?.setItem(key, JSON.stringify(snapshot));
      } catch {
        // Ignore storage quota or private-mode errors.
      }
    },
  };
}

export interface CreateWorkspaceLayoutOptions {
  readonly storage?: LayoutStoragePort;
  /** Reopen the side pane at launch if it was open last time. Default true; the app passes false. */
  readonly restoreSplitOpen?: boolean;
}

export interface WorkspaceLayoutStore {
  readonly leftOpen: () => boolean;
  readonly leftPanel: () => LeftPanelId;
  readonly leftWidthPx: () => number;
  readonly splitOpen: () => boolean;
  readonly splitTab: () => SplitPanelId;
  readonly activeSplitTab: () => SplitPanelId | null;
  readonly splitRatio: () => number;
  readonly inspectorOpen: () => boolean;
  readonly effectiveInspectorOpen: () => boolean;
  readonly terminalOpen: () => boolean;
  readonly terminalHeightPx: () => number;
  readonly activeWorkspaceId: () => string | null;
  readonly snapshot: () => WorkspaceLayoutSnapshot;
  setLeftOpen(open: boolean): void;
  toggleLeft(): void;
  openLeftPanel(panel: LeftPanelId): void;
  setLeftPanel(panel: LeftPanelId): void;
  setLeftWidthPx(px: number, commit?: boolean): void;
  resetLeftWidth(): void;
  openSplit(tab?: SplitPanelId): void;
  closeSplit(): void;
  toggleSplit(tab?: SplitPanelId): void;
  setSplitRatio(ratio: number, commit?: boolean): void;
  resetSplitRatio(): void;
  promoteLeftToSplit(panel: 'git' | 'parallel'): void;
  dockSplitToLeft(panel?: 'git' | 'parallel'): void;
  setInspectorOpen(open: boolean): void;
  toggleInspector(): void;
  setTerminalOpen(open: boolean): void;
  toggleTerminal(): void;
  setTerminalHeightPx(px: number, commit?: boolean): void;
  resetTerminalHeight(): void;
  setActiveWorkspace(workspaceId: string | null): void;
}

export function createWorkspaceLayout(
  options: CreateWorkspaceLayoutOptions = {},
): WorkspaceLayoutStore {
  const storage = options.storage ?? createMemoryLayoutStorage();
  const initial = parseWorkspaceLayoutSnapshot(storage.load());

  const [leftOpen, setLeftOpenSignal] = createSignal(initial.leftOpen, EXTERNAL_STORE_SIGNAL);
  const [leftPanel, setLeftPanelSignal] = createSignal<LeftPanelId>(
    initial.leftPanel,
    EXTERNAL_STORE_SIGNAL,
  );
  const [leftWidthPx, setLeftWidthSignal] = createSignal(
    initial.leftWidthPx,
    EXTERNAL_STORE_SIGNAL,
  );
  // With `restoreSplitOpen: false` the side pane never reopens by itself at launch: it starts closed, and the
  // first workspace hydration keeps it that way. Its tab and ratio are still remembered, and switching
  // workspaces later restores each one's.
  const restoreSplit = options.restoreSplitOpen !== false;
  const [splitOpen, setSplitOpenSignal] = createSignal(
    restoreSplit && initial.splitOpen,
    EXTERNAL_STORE_SIGNAL,
  );
  let hydratedSinceLaunch = false;
  const [splitTab, setSplitTabSignal] = createSignal<SplitPanelId>(
    initial.splitTab,
    EXTERNAL_STORE_SIGNAL,
  );
  const [splitRatio, setSplitRatioSignal] = createSignal(initial.splitRatio, EXTERNAL_STORE_SIGNAL);
  const [inspectorOpen, setInspectorOpenSignal] = createSignal(
    initial.inspectorOpen,
    EXTERNAL_STORE_SIGNAL,
  );
  const [terminalOpen, setTerminalOpenSignal] = createSignal(
    initial.terminalOpen,
    EXTERNAL_STORE_SIGNAL,
  );
  const [terminalHeightPx, setTerminalHeightSignal] = createSignal(
    initial.terminalHeightPx,
    EXTERNAL_STORE_SIGNAL,
  );
  const [byWorkspace, setByWorkspaceSignal] = createSignal<
    Readonly<Record<string, WorkspaceLayoutOverride>>
  >(initial.byWorkspace, EXTERNAL_STORE_SIGNAL);
  const [activeWorkspaceId, setActiveWorkspaceIdSignal] = createSignal<string | null>(
    null,
    EXTERNAL_STORE_SIGNAL,
  );
  let clockCounter = Math.max(
    Date.now(),
    ...Object.values(initial.byWorkspace).map((entry) => entry.updatedAt),
  );
  let dirtyBeforeWorkspaceHydration = false;
  let globalLayout = {
    leftPanel: initial.leftPanel,
    splitOpen: restoreSplit && initial.splitOpen,
    splitTab: initial.splitTab,
    splitRatio: initial.splitRatio,
  };

  const nextTimestamp = (): number => {
    clockCounter += 1;
    return clockCounter;
  };

  const workspaceFields = () => ({
    leftPanel: leftPanel(),
    splitOpen: splitOpen(),
    splitTab: splitTab(),
    splitRatio: splitRatio(),
  });

  const buildSnapshot = (): WorkspaceLayoutSnapshot => ({
    version: 1,
    leftOpen: leftOpen(),
    leftWidthPx: leftWidthPx(),
    ...globalLayout,
    inspectorOpen: inspectorOpen(),
    terminalOpen: terminalOpen(),
    terminalHeightPx: terminalHeightPx(),
    byWorkspace: byWorkspace(),
  });

  const recordWorkspaceOverride = (
    wsId: string,
    fields: Omit<WorkspaceLayoutOverride, 'updatedAt'>,
  ): void => {
    const nextMap = pruneWorkspaceMap({
      ...byWorkspace(),
      [wsId]: { ...fields, updatedAt: nextTimestamp() },
    });
    setByWorkspaceSignal(nextMap);
  };

  const persist = (fields?: Omit<WorkspaceLayoutOverride, 'updatedAt'>): void => {
    syncFlush();
    if (fields) {
      const id = activeWorkspaceId();
      if (id === null) {
        dirtyBeforeWorkspaceHydration = true;
        globalLayout = { ...globalLayout, ...fields };
      } else {
        const overrides = byWorkspace();
        const previous = Object.hasOwn(overrides, id) ? overrides[id] : undefined;
        recordWorkspaceOverride(id, { ...(previous ?? workspaceFields()), ...fields });
        syncFlush();
      }
    }
    storage.save(buildSnapshot());
  };

  return {
    leftOpen,
    leftPanel,
    leftWidthPx,
    splitOpen,
    splitTab,
    activeSplitTab: () => (splitOpen() ? splitTab() : null),
    splitRatio,
    inspectorOpen,
    effectiveInspectorOpen: () => inspectorOpen() && !splitOpen(),
    terminalOpen,
    terminalHeightPx,
    activeWorkspaceId,
    snapshot: buildSnapshot,

    setLeftOpen(open) {
      setLeftOpenSignal(open);
      persist();
    },

    toggleLeft() {
      setLeftOpenSignal((prev) => !prev);
      persist();
    },

    openLeftPanel(panel) {
      if (leftOpen() && leftPanel() === panel) {
        setLeftOpenSignal(false);
      } else {
        setLeftPanelSignal(panel);
        setLeftOpenSignal(true);
      }
      syncFlush();
      persist({ leftPanel: leftPanel() });
    },

    setLeftPanel(panel) {
      setLeftPanelSignal(panel);
      persist({ leftPanel: panel });
    },

    setLeftWidthPx(px, commit = true) {
      setLeftWidthSignal(clampLeftWidth(px));
      if (commit) {
        persist();
      } else {
        syncFlush();
      }
    },

    resetLeftWidth() {
      setLeftWidthSignal(LEFT_WIDTH_DEFAULT_PX);
      persist();
    },

    openSplit(tab) {
      if (tab) {
        setSplitTabSignal(tab);
      }
      setSplitOpenSignal(true);
      persist({ splitOpen: true, ...(tab && { splitTab: tab }) });
    },

    closeSplit() {
      setSplitOpenSignal(false);
      persist({ splitOpen: false });
    },

    toggleSplit(tab) {
      if (tab !== undefined) {
        if (splitOpen() && splitTab() === tab) {
          setSplitOpenSignal(false);
        } else {
          setSplitTabSignal(tab);
          setSplitOpenSignal(true);
        }
      } else {
        setSplitOpenSignal((prev) => !prev);
      }
      syncFlush();
      persist({ splitOpen: splitOpen(), ...(tab && { splitTab: splitTab() }) });
    },

    setSplitRatio(ratio, commit = true) {
      const clamped = clampSplitRatio(ratio);
      setSplitRatioSignal(clamped);
      if (commit) {
        persist({ splitRatio: clamped });
      } else {
        syncFlush();
      }
    },

    resetSplitRatio() {
      setSplitRatioSignal(SPLIT_RATIO_DEFAULT);
      persist({ splitRatio: SPLIT_RATIO_DEFAULT });
    },

    promoteLeftToSplit(panel) {
      setSplitTabSignal(panel);
      setSplitOpenSignal(true);
      setLeftPanelSignal('threads');
      persist({ splitOpen: true, splitTab: panel, leftPanel: 'threads' });
    },

    dockSplitToLeft(panel) {
      const target = panel ?? splitTab();
      if (target !== 'git' && target !== 'parallel') return;
      setLeftPanelSignal(target);
      setLeftOpenSignal(true);
      setSplitOpenSignal(false);
      persist({ splitOpen: false, leftPanel: target });
    },

    setInspectorOpen(open) {
      setInspectorOpenSignal(open);
      persist();
    },

    toggleInspector() {
      setInspectorOpenSignal((prev) => !prev);
      persist();
    },

    setTerminalOpen(open) {
      setTerminalOpenSignal(open);
      persist();
    },

    toggleTerminal() {
      setTerminalOpenSignal((prev) => !prev);
      persist();
    },

    setTerminalHeightPx(px, commit = true) {
      setTerminalHeightSignal(clampTerminalHeight(px));
      if (commit) {
        persist();
      } else {
        syncFlush();
      }
    },

    resetTerminalHeight() {
      setTerminalHeightSignal(TERMINAL_HEIGHT_DEFAULT_PX);
      persist();
    },

    setActiveWorkspace(workspaceId) {
      const cleanId = workspaceId?.trim() ? workspaceId.trim() : null;
      const prevId = activeWorkspaceId();
      if (cleanId === prevId) return;
      const overrides = byWorkspace();
      const existing =
        cleanId && Object.hasOwn(overrides, cleanId) ? overrides[cleanId] : undefined;
      const fields = dirtyBeforeWorkspaceHydration ? workspaceFields() : existing;
      const next = { ...globalLayout, ...fields };
      const firstHydration = !hydratedSinceLaunch;
      hydratedSinceLaunch = true;
      syncFlush(() => {
        setActiveWorkspaceIdSignal(cleanId);
        setLeftPanelSignal(next.leftPanel);
        // At launch, keep whatever the user has now (closed unless they opened it before hydration).
        setSplitOpenSignal(firstHydration && !restoreSplit ? splitOpen() : next.splitOpen);
        setSplitTabSignal(next.splitTab);
        setSplitRatioSignal(next.splitRatio);
      });

      if (cleanId && fields) {
        syncFlush(() => recordWorkspaceOverride(cleanId, fields));
        storage.save(buildSnapshot());
      }
      if (cleanId) {
        dirtyBeforeWorkspaceHydration = false;
      }
    },
  };
}
