/** Default idle unload threshold: 4 hours (ONE global setting per M11 R11). */
export const DEFAULT_IDLE_UNLOAD_MS = 4 * 60 * 60 * 1000;

let globalIdleUnloadMs = DEFAULT_IDLE_UNLOAD_MS;

export function getGlobalIdleUnloadMs(): number {
  return globalIdleUnloadMs;
}

export function setGlobalIdleUnloadMs(ms: number): number {
  if (!Number.isFinite(ms) || ms <= 0) {
    throw new RangeError('idleUnloadMs must be a positive finite number');
  }
  globalIdleUnloadMs = ms;
  return globalIdleUnloadMs;
}

export function resetGlobalIdleUnloadMs(): void {
  globalIdleUnloadMs = DEFAULT_IDLE_UNLOAD_MS;
}

/**
 * Injected top-frame script that tracks unsaved form edits and `beforeunload`
 * listeners so dirty preview tabs are never unloaded while hidden (M11 A1.7).
 */
export const BEFOREUNLOAD_DIRTY_GUARD_SCRIPT = `(() => {
  if (window.top !== window) return;
  const host = window.chrome && window.chrome.webview;
  if (!host) return;
  let dirty = false;
  const publish = (next) => {
    const flag = Boolean(next);
    if (dirty === flag) return;
    dirty = flag;
    host.postMessage({ kind: 'dirty_state', dirty });
  };
  const markDirty = (event) => {
    if (event && event.isTrusted) publish(true);
  };
  window.addEventListener('input', markDirty, true);
  window.addEventListener('change', markDirty, true);
  window.addEventListener('submit', () => publish(false), true);
  window.addEventListener('beforeunload', (event) => {
    if (dirty || event.defaultPrevented || (typeof event.returnValue === 'string' && event.returnValue.length > 0)) {
      publish(true);
    }
  });
})();`;

export interface DirtyStateMessage {
  readonly kind: 'dirty_state';
  readonly dirty: boolean;
}

export function parseDirtyStateMessage(payload: unknown): DirtyStateMessage | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (Object.keys(record).length !== 2) {
    return null;
  }
  if (record.kind !== 'dirty_state' || typeof record.dirty !== 'boolean') {
    return null;
  }
  return { kind: 'dirty_state', dirty: record.dirty };
}

export const IDLE_UNLOAD_MANUAL_VERIFICATION_ROW = {
  id: 'R11-idle-unload',
  requirement: 'R11',
  status: 'pending' as const,
  description:
    'Verify idle tab unload after the global idle window and dirty-form preservation via beforeunload in the packaged app.',
  steps: [
    'Open at least two preview tabs; keep one tab active and edit a form in the second inactive tab.',
    'Wait past the configured idle window (default 4 hours) and verify the dirty inactive tab is NOT unloaded.',
    'Clear or submit the form in a clean inactive tab, wait past the idle window, verify it unloads, and verify selecting it reloads the URL cleanly.',
  ],
} as const;

export interface PreviewUnloadPort {
  unloadTab(tabId: string): Promise<void>;
  reloadUnloadedTab(url: string, previousTabId: string): Promise<string>;
  switchTab(tabId: string): Promise<void>;
}

export interface UnloadableTabState {
  readonly tabId: string;
  readonly url: string;
  readonly title: string;
  readonly active: boolean;
  readonly hidden: boolean;
  readonly dirty: boolean;
  readonly unloaded: boolean;
  readonly lastActiveAt: number;
}

interface MutableTabState {
  tabId: string;
  url: string;
  title: string;
  active: boolean;
  hidden: boolean;
  dirty: boolean;
  unloaded: boolean;
  lastActiveAt: number;
}

export interface PreviewUnloadManager {
  registerTab(input: {
    readonly tabId: string;
    readonly url: string;
    readonly title: string;
    readonly active: boolean;
  }): void;
  updateTabMeta(tabId: string, meta: { readonly url?: string; readonly title?: string }): void;
  removeTab(tabId: string): void;
  onTabActivated(tabId: string): Promise<string | null>;
  setTabDirty(tabId: string, dirty: boolean): void;
  handleDirtyGuardMessage(tabId: string, payload: unknown): boolean;
  sweepIdleTabs(): Promise<readonly string[]>;
  getTabState(tabId: string): UnloadableTabState | null;
  listStates(): readonly UnloadableTabState[];
  startPolling(intervalMs?: number): void;
  dispose(): void;
}

function toSnapshot(state: MutableTabState): UnloadableTabState {
  return { ...state };
}

/**
 * Tracks per-tab idle timestamps, hidden state, and `beforeunload` dirty flags,
 * unloading idle clean background tabs past the global window and reloading them
 * when selected.
 */
export function createPreviewUnloadManager(options: {
  readonly port: PreviewUnloadPort;
  readonly now?: () => number;
  readonly getIdleUnloadMs?: () => number;
}): PreviewUnloadManager {
  const now = options.now ?? Date.now;
  const getIdleMs = options.getIdleUnloadMs ?? getGlobalIdleUnloadMs;
  const tabs = new Map<string, MutableTabState>();
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let disposed = false;

  function markActive(targetId: string, timestamp: number): void {
    for (const entry of tabs.values()) {
      if (entry.tabId === targetId) {
        entry.active = true;
        entry.hidden = false;
        entry.lastActiveAt = timestamp;
      } else {
        if (entry.active) {
          entry.lastActiveAt = timestamp;
        }
        entry.active = false;
        entry.hidden = true;
      }
    }
  }

  return {
    registerTab(input) {
      if (disposed) return;
      const timestamp = now();
      if (input.active) {
        for (const entry of tabs.values()) {
          if (entry.active) entry.lastActiveAt = timestamp;
          entry.active = false;
          entry.hidden = true;
        }
      }
      tabs.set(input.tabId, {
        tabId: input.tabId,
        url: input.url,
        title: input.title,
        active: input.active,
        hidden: !input.active,
        dirty: false,
        unloaded: false,
        lastActiveAt: timestamp,
      });
    },

    updateTabMeta(tabId, meta) {
      const entry = tabs.get(tabId);
      if (!entry) return;
      if (meta.url !== undefined) entry.url = meta.url;
      if (meta.title !== undefined) entry.title = meta.title;
    },

    removeTab(tabId) {
      tabs.delete(tabId);
    },

    async onTabActivated(tabId) {
      if (disposed) return null;
      const entry = tabs.get(tabId);
      if (!entry) return null;
      const timestamp = now();

      if (entry.unloaded) {
        const nextTabId = await options.port.reloadUnloadedTab(entry.url, entry.tabId);
        if (disposed) return null;
        if (nextTabId !== entry.tabId) {
          tabs.delete(entry.tabId);
          entry.tabId = nextTabId;
          tabs.set(nextTabId, entry);
        }
        entry.unloaded = false;
        entry.dirty = false;
        markActive(entry.tabId, timestamp);
        return entry.tabId;
      }

      await options.port.switchTab(entry.tabId);
      if (disposed) return null;
      markActive(entry.tabId, timestamp);
      return entry.tabId;
    },

    setTabDirty(tabId, dirty) {
      const entry = tabs.get(tabId);
      if (entry) {
        entry.dirty = dirty;
      }
    },

    handleDirtyGuardMessage(tabId, payload) {
      const parsed = parseDirtyStateMessage(payload);
      if (!parsed) return false;
      const entry = tabs.get(tabId);
      if (!entry) return false;
      entry.dirty = parsed.dirty;
      return true;
    },

    async sweepIdleTabs() {
      if (disposed) return [];
      const timestamp = now();
      const windowMs = getIdleMs();
      const evicted: string[] = [];
      for (const entry of tabs.values()) {
        if (entry.active || !entry.hidden || entry.unloaded || entry.dirty) {
          continue;
        }
        if (timestamp - entry.lastActiveAt > windowMs) {
          await options.port.unloadTab(entry.tabId);
          if (disposed) break;
          entry.unloaded = true;
          evicted.push(entry.tabId);
        }
      }
      return evicted;
    },

    getTabState(tabId) {
      const entry = tabs.get(tabId);
      return entry ? toSnapshot(entry) : null;
    },

    listStates() {
      return [...tabs.values()].map(toSnapshot);
    },

    startPolling(intervalMs = 60_000) {
      if (disposed || pollTimer !== undefined) return;
      pollTimer = setInterval(() => {
        void this.sweepIdleTabs();
      }, intervalMs);
    },

    dispose() {
      disposed = true;
      if (pollTimer !== undefined) {
        clearInterval(pollTimer);
        pollTimer = undefined;
      }
      tabs.clear();
    },
  };
}
