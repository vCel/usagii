import {
  browserSettingsSchema,
  type PreviewTabEvent,
  type PreviewTabSnapshot,
} from '@usagii/shared';
import type { PreviewDeviceMetrics, PreviewIpcPort } from './preview-ipc';
import { validateTargetUrl } from './preview-session';
import { createSyncedSignal } from './sync-signal';

type PreviewTheme = 'system' | 'light' | 'dark';
type PreviewTab = PreviewTabSnapshot & { readonly zoom: number };
type Unsubscribe = () => void;
type PreviewFindOptions = Parameters<NonNullable<PreviewIpcPort['find']>>[2];

interface PreviewTabSessionPort
  extends Pick<
    PreviewIpcPort,
    | 'navigateTab'
    | 'back'
    | 'forward'
    | 'reload'
    | 'stop'
    | 'hardReload'
    | 'openDevtools'
    | 'find'
    | 'clearData'
    | 'openExternal'
    | 'captureTabPreview'
    | 'setTabBounds'
    | 'setTabVisibility'
    | 'setTabSuspended'
    | 'setDeviceMetrics'
  > {
  listTabs(): Promise<{ tabs: readonly PreviewTabSnapshot[]; activeTabId: string | null }>;
  openTab(url: string): Promise<PreviewTabSnapshot>;
  closeTab(tabId: string): Promise<unknown>;
  switchTab(tabId: string): Promise<unknown>;
  setZoom(tabId: string, zoom: number): Promise<unknown>;
  setTheme(scheme: PreviewTheme): Promise<unknown>;
  subscribeTabEvents(
    listener: (event: PreviewTabEvent) => void,
  ): Unsubscribe | Promise<Unsubscribe>;
}

function reduceTabEvent(tab: PreviewTab, event: PreviewTabEvent): PreviewTab {
  const next = { ...tab, generation: event.navigationGeneration };
  switch (event.kind) {
    case 'started':
      return { ...next, loading: true };
    case 'completed':
    case 'failed':
    case 'process_failed':
      return { ...next, loading: false };
    case 'committed':
    case 'url_changed':
      return { ...next, url: event.url };
    case 'title_changed':
      return { ...next, title: event.title };
    case 'favicon_changed':
      return { ...next, faviconUrl: event.faviconUrl };
    case 'history_changed':
      return { ...next, canGoBack: event.canGoBack, canGoForward: event.canGoForward };
    case 'tab_opened':
    case 'tab_closed':
      return tab;
  }
}

type LifecycleEvent = Extract<PreviewTabEvent, { kind: 'tab_opened' | 'tab_closed' }>;

function isLifecycleEvent(event: PreviewTabEvent): event is LifecycleEvent {
  return event.kind === 'tab_opened' || event.kind === 'tab_closed';
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    if (typeof error.code === 'string' && error.code.length > 0) {
      return error.code;
    }
  }
  return 'operation_failed';
}

/**
 * Shared tab-ownership ledger for sibling tab sessions on one native tab host.
 *
 * Every session that holds a tab claims it; siblings ignore events, list entries and bounds for tabs
 * another session claimed. Opens are registered while in flight because native `tab_opened` can arrive
 * before `openTab` resolves with the id: a session that adopts unknown tabs defers them until no sibling
 * open is pending, then drops the ones a sibling claimed.
 */
export interface PreviewTabOwnership {
  ownerOf(tabId: string): object | undefined;
  /** Claims an unowned tab; a tab already owned by another session stays with it. */
  claim(owner: object, tabId: string): boolean;
  release(owner: object, tabId: string): void;
  /** Marks an `openTab` in flight for `owner`; call the returned function once it settles. */
  beginOpen(owner: object): () => void;
  hasOpenInFlightExcept(owner: object): boolean;
  /** Notified whenever an in-flight open settles. */
  subscribe(listener: () => void): () => void;
}

export function createPreviewTabOwnership(): PreviewTabOwnership {
  const owners = new Map<string, object>();
  const inFlight = new Map<object, number>();
  const listeners = new Set<() => void>();
  return {
    ownerOf: (tabId) => owners.get(tabId),
    claim(owner, tabId) {
      const current = owners.get(tabId);
      if (current !== undefined && current !== owner) return false;
      owners.set(tabId, owner);
      return true;
    },
    release(owner, tabId) {
      if (owners.get(tabId) === owner) owners.delete(tabId);
    },
    beginOpen(owner) {
      inFlight.set(owner, (inFlight.get(owner) ?? 0) + 1);
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        const left = (inFlight.get(owner) ?? 1) - 1;
        if (left > 0) inFlight.set(owner, left);
        else inFlight.delete(owner);
        for (const listener of [...listeners]) listener();
      };
    },
    hasOpenInFlightExcept(owner) {
      for (const [key, count] of inFlight) {
        if (key !== owner && count > 0) return true;
      }
      return false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function createPreviewTabSession({
  ipc,
  homepage = () => browserSettingsSchema.parse({}).homepage,
  isolated = false,
  ownership,
  onAfterSwitch,
}: {
  readonly ipc: PreviewTabSessionPort;
  readonly homepage?: () => string;
  /** When true, this session owns only tabs it opens itself (for independent split browser panes). */
  readonly isolated?: boolean;
  /** Shared with sibling sessions on the same port so none adopts or moves another's tabs. */
  readonly ownership?: PreviewTabOwnership;
  /** Invoked after `ipc.switchTab` so sibling browser panes can re-assert their own active tab visibility. */
  readonly onAfterSwitch?: (tabId: string) => void;
}) {
  const owner = {};
  // tab_opened events (plus their follow-up events) for unknown tabs that may still turn out to be a
  // sibling's in-flight open; replayed or dropped once no sibling open is pending.
  const deferred = new Map<string, PreviewTabEvent[]>();
  // Last visibility this session sent (or knows native set) per tab, for diffing plain tab switches.
  const sentVisibility = new Map<string, boolean>();
  const isForeign = (tabId: string): boolean => {
    const current = ownership?.ownerOf(tabId);
    return current !== undefined && current !== owner;
  };
  const siblingOpenPending = (): boolean => ownership?.hasOpenInFlightExcept(owner) ?? false;
  const claim = (tabId: string): void => {
    ownership?.claim(owner, tabId);
  };
  const release = (tabId: string): void => {
    ownership?.release(owner, tabId);
    sentVisibility.delete(tabId);
  };
  const unsubscribeOwnership = ownership?.subscribe(() => flushDeferred());
  const [tabs, setTabs] = createSyncedSignal<readonly PreviewTab[]>([]);
  const [activeTabId, setActiveTabId] = createSyncedSignal<string | null>(null);
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  const [theme, setProfileTheme] = createSyncedSignal<PreviewTheme>('system');
  const [snapshotUrl, setSnapshotUrl] = createSyncedSignal<string | null>(null);
  const closedUrls: string[] = [];
  let unsubscribe: Unsubscribe | undefined;
  let disposed = false;
  let pending: PreviewTabEvent[] | undefined;
  let commands = Promise.resolve();
  let covered = true;
  let visibility = Promise.resolve();
  let boundsSync = Promise.resolve();
  let bounds: Parameters<NonNullable<PreviewIpcPort['setTabBounds']>>[1] | undefined;
  const metricsByTab = new Map<string, PreviewDeviceMetrics | null>();
  const desiredMetricsByTab = new Map<string, PreviewDeviceMetrics | null>();
  const failedMetricsTabs = new Set<string>();
  let pendingMetrics: { tabId: string; metrics: PreviewDeviceMetrics | null } | undefined;
  let applyingMetrics = false;
  const [deviceMetricsError, setDeviceMetricsError] = createSyncedSignal(false);

  function activeTab(): PreviewTab | null {
    const id = activeTabId();
    return tabs().find((tab) => tab.tabId === id) ?? null;
  }

  // Native tab_switch/tab_open already move webview visibility; the shell re-asserts the
  // covered/uncovered rule when coverage flips, on adoption, when the tab set changes and when a
  // sibling pane's native switch/open may have hidden this pane's view (`force`, the default).
  // A plain tab switch passes `force: false` and only sends tabs whose visibility differs from what
  // native already holds after that switch.
  function syncVisibility(force = true): Promise<void> {
    const ids = tabs().map((tab) => tab.tabId);
    const visibleId = covered ? null : activeTabId();
    visibility = visibility.then(async () => {
      // Read the bounds when this runs, not when it was queued: while a pane is still sliding in, newer bounds
      // arrive in between, and re-sending the queued (stale) rectangle after them leaves the native view displaced.
      const currentBounds = bounds;
      if (visibleId && currentBounds) {
        await ipc.setTabBounds?.(visibleId, currentBounds).catch(() => undefined);
      }
      const changed = ids.filter((id) => force || sentVisibility.get(id) !== (id === visibleId));
      for (const id of changed) sentVisibility.set(id, id === visibleId);
      await Promise.allSettled(
        changed.map(async (id) => ipc.setTabVisibility?.(id, id === visibleId)),
      );
      if (visibleId) {
        const desired = desiredMetricsByTab.get(visibleId);
        if (desired !== undefined && (!pendingMetrics || pendingMetrics.tabId !== visibleId)) {
          metricsByTab.delete(visibleId);
          setDeviceMetrics(visibleId, desired);
        }
      }
    });
    return visibility;
  }

  async function captureSnapshot(tabId?: string): Promise<string | null> {
    if (disposed || !ipc.captureTabPreview) return null;
    const target = tabId ?? activeTabId();
    if (!target) return null;
    try {
      const dataUrl = await ipc.captureTabPreview(target);
      if (!disposed && dataUrl && activeTabId() === target) {
        setSnapshotUrl(dataUrl);
        return dataUrl;
      }
      return dataUrl || null;
    } catch {
      return null;
    }
  }

  function setCovered(next: boolean): void {
    if (disposed || covered === next) return;
    if (next) {
      // Refresh the visual underlay snapshot while the native child webview is still visible,
      // before hiding it beneath overlapping glass popovers or modals.
      void captureSnapshot();
    }
    covered = next;
    void syncVisibility();
  }

  function setBounds(next: NonNullable<typeof bounds>): void {
    if (disposed) return;
    if (
      bounds &&
      bounds.x === next.x &&
      bounds.y === next.y &&
      bounds.width === next.width &&
      bounds.height === next.height &&
      bounds.physicalX === next.physicalX &&
      bounds.physicalY === next.physicalY &&
      bounds.physicalWidth === next.physicalWidth &&
      bounds.physicalHeight === next.physicalHeight &&
      bounds.bottomLeftRadius === next.bottomLeftRadius &&
      bounds.bottomRightRadius === next.bottomRightRadius
    ) {
      return;
    }
    bounds = next;
    const pendingBounds = Promise.allSettled(
      tabs().map(async (tab) => ipc.setTabBounds?.(tab.tabId, next)),
    ).then(() => undefined);
    boundsSync = boundsSync.then(() => pendingBounds);
  }

  function applyLifecycleEvent(event: LifecycleEvent): void {
    const index = tabs().findIndex((entry) => entry.tabId === event.tabId);
    if (event.kind === 'tab_opened') {
      if (index >= 0 || event.tab.tabId !== event.tabId || isForeign(event.tabId)) {
        return;
      }
      const opener = event.openerTabId;
      const openerOwned = opener !== undefined && tabs().some((entry) => entry.tabId === opener);
      // Popups follow their opener's pane; otherwise only the shared (non-isolated) session adopts.
      if (isolated ? !openerOwned : opener !== undefined && isForeign(opener)) {
        return;
      }
      if (!openerOwned && siblingOpenPending()) {
        // Possibly a sibling's open whose id is not known yet: decide once that open settles.
        deferred.set(event.tabId, [event]);
        return;
      }
      claim(event.tabId);
      setTabs((current) => [...current, { ...event.tab, zoom: 1 }]);
      return;
    }
    const closed = tabs()[index];
    if (!closed) {
      deferred.delete(event.tabId);
      return;
    }
    release(closed.tabId);
    closedUrls.push(closed.url);
    metricsByTab.delete(closed.tabId);
    desiredMetricsByTab.delete(closed.tabId);
    failedMetricsTabs.delete(closed.tabId);
    const remaining = tabs().filter((entry) => entry !== closed);
    setTabs(remaining);
    if (activeTabId() === closed.tabId) {
      // The native side already owns the visible webview, so only the shell
      // selection follows; no switch command is sent back.
      setActiveTabId((remaining[index] ?? remaining[index - 1])?.tabId ?? null);
    }
  }

  // WebView2 COREWEBVIEW2_PROCESS_FAILED_KIND values:
  // 0 = BrowserProcessExited (controller closed — must recreate WebView2)
  // 1 = RenderProcessExited, 2 = RenderProcessUnresponsive, 3 = FrameRenderProcessExited (reloadable)
  // 4 = Utility, 5 = SandboxHelper, 6 = Gpu (WebView2 auto-recovers — do not reload)
  const PROCESS_FAILED_BROWSER_EXITED = 0;
  const PROCESS_FAILED_RELOADABLE_KINDS = new Set([1, 2, 3]);
  const BROWSER_CRASH_LOOP = 'browser_crash_loop';

  const autoReloadedTabs = new Set<string>();
  const pendingReloadTabs = new Set<string>();
  const recreatingTabs = new Set<string>();
  const browserRecoveredTabs = new Set<string>();
  // Recreated tabs whose browser process exited again before a first load; recovery stops here.
  const crashLoopedTabs = new Set<string>();

  function syncCrashLoopError(tabId: string | null): void {
    if (tabId && crashLoopedTabs.has(tabId)) {
      setErrorCode(BROWSER_CRASH_LOOP);
    } else if (errorCode() === BROWSER_CRASH_LOOP) {
      setErrorCode(null);
    }
  }

  function markCrashLoop(tabId: string): void {
    crashLoopedTabs.add(tabId);
    if (tabId === activeTabId()) setErrorCode(BROWSER_CRASH_LOOP);
  }

  // A failed auto-reload must never leave the tab in `autoReloadedTabs`: that set only clears on
  // `completed`, so a stuck entry would block every later crash recovery for this tab. An inactive
  // tab is re-queued for its next activation; an active one is retried by the next process_failed.
  function autoReload(tabId: string): void {
    pendingReloadTabs.delete(tabId);
    autoReloadedTabs.add(tabId);
    const rollback = (): void => {
      if (disposed) return;
      autoReloadedTabs.delete(tabId);
      if (activeTabId() !== tabId) pendingReloadTabs.add(tabId);
    };
    try {
      void ipc.reload?.(tabId)?.catch(rollback);
    } catch {
      rollback();
    }
  }

  function triggerPendingReloadIfEligible(tabId: string): void {
    if (!pendingReloadTabs.has(tabId) || autoReloadedTabs.has(tabId)) {
      return;
    }
    autoReload(tabId);
  }

  // Suspension is best effort: a failed TrySuspend/Resume must not fail the user's tab command.
  async function setSuspended(tabId: string, suspended: boolean): Promise<void> {
    try {
      await ipc.setTabSuspended?.(tabId, suspended);
    } catch {
      // ignored on purpose
    }
  }

  function recreateCrashedTab(deadTabId: string, savedUrl: string, savedZoom: number): void {
    if (recreatingTabs.has(deadTabId) || browserRecoveredTabs.has(deadTabId)) {
      return;
    }
    recreatingTabs.add(deadTabId);
    void runCommand(async () => {
      try {
        // Re-check when the queued command actually starts: the tab may be gone already, or may
        // have been tagged as a crash replacement while this command waited in the queue.
        if (!tabs().some((entry) => entry.tabId === deadTabId)) {
          return false;
        }
        if (browserRecoveredTabs.has(deadTabId)) {
          markCrashLoop(deadTabId);
          return false;
        }
        const prevActiveId = activeTabId();
        const wasActive = prevActiveId === deadTabId;
        await ipc.closeTab(deadTabId).catch(() => undefined);
        if (disposed) {
          return false;
        }
        release(deadTabId);
        metricsByTab.delete(deadTabId);
        desiredMetricsByTab.delete(deadTabId);
        failedMetricsTabs.delete(deadTabId);
        autoReloadedTabs.delete(deadTabId);
        pendingReloadTabs.delete(deadTabId);
        setTabs((current) => current.filter((entry) => entry.tabId !== deadTabId));
        if (wasActive) {
          setSnapshotUrl(null);
          setActiveTabId(null);
        }
        const replacement: { id: string | null } = { id: null };
        // Tag the replacement before its buffered events replay, so an exit that arrives during
        // adoption already counts as a crash loop instead of queueing another recreation. Skip
        // suspending the currently selected tab during background recovery so it is never muted.
        const ok = await adoptNewTab(savedUrl || homepage(), {
          beforeReplay: (tabId) => {
            replacement.id = tabId;
            browserRecoveredTabs.add(tabId);
          },
          suspendPrevious: wasActive,
        });
        if (!ok || disposed) {
          return false;
        }
        const recreatedId = replacement.id;
        if (recreatedId) {
          if (savedZoom !== 1) {
            await ipc.setZoom(recreatedId, savedZoom).catch(() => undefined);
            if (!disposed) {
              setTabs((current) =>
                current.map((entry) =>
                  entry.tabId === recreatedId ? { ...entry, zoom: savedZoom } : entry,
                ),
              );
            }
          }
          if (!wasActive && prevActiveId && tabs().some((entry) => entry.tabId === prevActiveId)) {
            // Re-select the previously active tab (left unsuspended during background adoption)
            // and suspend the recreated background replacement instead.
            await ipc.switchTab(prevActiveId).catch(() => undefined);
            if (!disposed) {
              setActiveTabId(prevActiveId);
              syncCrashLoopError(prevActiveId);
              await syncVisibility(false);
              void setSuspended(recreatedId, true);
            }
          }
        }
        return true;
      } finally {
        recreatingTabs.delete(deadTabId);
      }
    });
  }

  function applyEvent(event: PreviewTabEvent): void {
    if (isForeign(event.tabId)) {
      return;
    }
    const held = deferred.get(event.tabId);
    if (held) {
      if (event.kind === 'tab_closed') deferred.delete(event.tabId);
      else held.push(event);
      return;
    }
    if (isLifecycleEvent(event)) {
      if (event.kind === 'tab_closed') {
        autoReloadedTabs.delete(event.tabId);
        pendingReloadTabs.delete(event.tabId);
        browserRecoveredTabs.delete(event.tabId);
        recreatingTabs.delete(event.tabId);
        crashLoopedTabs.delete(event.tabId);
      }
      applyLifecycleEvent(event);
      return;
    }
    const tab = tabs().find((entry) => entry.tabId === event.tabId);
    if (!tab || event.navigationGeneration < tab.generation) {
      return;
    }
    setTabs((current) =>
      current.map((entry) => (entry === tab ? reduceTabEvent(tab, event) : entry)),
    );
    if (event.kind === 'failed' && event.tabId === activeTabId()) {
      setErrorCode(event.errorCode);
    }

    if (event.kind === 'process_failed') {
      if (event.failureKind === PROCESS_FAILED_BROWSER_EXITED) {
        if (browserRecoveredTabs.has(event.tabId)) {
          // The recreated tab died again before its first load: stop the crash loop and say so
          // instead of silently doing nothing.
          markCrashLoop(event.tabId);
        } else {
          recreateCrashedTab(event.tabId, tab.url, tab.zoom);
        }
      } else if (
        PROCESS_FAILED_RELOADABLE_KINDS.has(event.failureKind) &&
        !autoReloadedTabs.has(event.tabId)
      ) {
        if (event.tabId === activeTabId()) {
          autoReload(event.tabId);
        } else {
          pendingReloadTabs.add(event.tabId);
        }
      }
    }

    if (event.kind === 'completed') {
      autoReloadedTabs.delete(event.tabId);
      pendingReloadTabs.delete(event.tabId);
      browserRecoveredTabs.delete(event.tabId);
      if (crashLoopedTabs.delete(event.tabId) && event.tabId === activeTabId()) {
        setErrorCode(null);
      }
      if (event.tabId === activeTabId() && !covered) {
        void captureSnapshot(event.tabId);
      }
    }
  }

  function onTabEvent(event: PreviewTabEvent): void {
    if (disposed) {
      return;
    }
    if (isForeign(event.tabId) || deferred.has(event.tabId)) {
      applyEvent(event);
      // A sibling's native open/close can hide this pane's view: re-assert ours, never touch theirs.
      if (isLifecycleEvent(event) && !deferred.has(event.tabId)) void syncVisibility();
      return;
    }
    if (pending && !tabs().some((tab) => tab.tabId === event.tabId)) {
      pending.push(event);
    } else {
      applyEvent(event);
      if (isLifecycleEvent(event)) {
        const held = tabs().some((tab) => tab.tabId === event.tabId);
        if (event.kind === 'tab_opened' && bounds && held) {
          void ipc.setTabBounds?.(event.tabId, bounds);
        }
        void syncVisibility();
      }
    }
  }

  function flushDeferred(): void {
    if (disposed || deferred.size === 0 || siblingOpenPending()) {
      return;
    }
    const entries = [...deferred];
    deferred.clear();
    for (const [tabId, events] of entries) {
      if (isForeign(tabId)) {
        // The sibling's open settled with this id; its native open may have hidden our view.
        void syncVisibility();
        continue;
      }
      for (const event of events) onTabEvent(event);
    }
  }

  function runCommand(action: () => Promise<boolean>): Promise<boolean> {
    const result = commands.then(async () => {
      if (disposed) {
        return false;
      }
      setErrorCode(null);
      try {
        const ok = await action();
        if (!disposed && errorCode() === null) {
          syncCrashLoopError(activeTabId());
        }
        return ok;
      } catch (error) {
        if (!disposed) {
          setErrorCode(errorCodeOf(error));
        }
        return false;
      }
    });
    commands = result.then(() => undefined);
    return result;
  }

  async function loadTabs(): Promise<void> {
    await runCommand(async () => {
      if (unsubscribe) {
        return true;
      }
      if (isolated) {
        const removeListener = await ipc.subscribeTabEvents(onTabEvent);
        if (disposed) {
          removeListener();
          return false;
        }
        unsubscribe = removeListener;
        return true;
      }
      const events: PreviewTabEvent[] = [];
      pending = events;
      try {
        const removeListener = await ipc.subscribeTabEvents(onTabEvent);
        if (disposed) {
          removeListener();
          return false;
        }
        unsubscribe = removeListener;
        const snapshot = await ipc.listTabs();
        if (disposed) {
          return false;
        }
        // Skip tabs a sibling session holds; an unclaimed tab listed while a sibling open is in flight
        // may be that open, so it waits in `deferred` like a racing tab_opened would.
        const ownTabs: PreviewTabSnapshot[] = [];
        for (const tab of snapshot.tabs) {
          if (isForeign(tab.tabId)) continue;
          if (ownership?.ownerOf(tab.tabId) === undefined && siblingOpenPending()) {
            deferred.set(tab.tabId, [
              { kind: 'tab_opened', tabId: tab.tabId, navigationGeneration: tab.generation, tab },
            ]);
            continue;
          }
          claim(tab.tabId);
          ownTabs.push(tab);
        }
        const activeId =
          snapshot.activeTabId === null || ownTabs.some((tab) => tab.tabId === snapshot.activeTabId)
            ? snapshot.activeTabId
            : (ownTabs[0]?.tabId ?? null);
        setTabs(ownTabs.map((tab) => ({ ...tab, zoom: 1 })));
        setActiveTabId(activeId);
        events.forEach(applyEvent);

        if (bounds) setBounds(bounds);
        await syncVisibility();
        return true;
      } catch (error) {
        unsubscribe?.();
        unsubscribe = undefined;
        throw error;
      } finally {
        pending = undefined;
      }
    });
  }

  // `beforeReplay` runs once the new tab id is known, before its buffered events replay, so a
  // caller can tag the tab (e.g. as a crash replacement) before those events are judged.
  async function adoptNewTab(
    url: string,
    options?: { beforeReplay?: (tabId: string) => void; suspendPrevious?: boolean },
  ): Promise<boolean> {
    const events: PreviewTabEvent[] = [];
    pending = events;
    const endOpen = ownership?.beginOpen(owner);
    try {
      const tab = await ipc.openTab(url);
      if (disposed) {
        return false;
      }
      // Claimed before the open settles, so siblings deferring its tab_opened drop it.
      claim(tab.tabId);
      endOpen?.();
      const previousActiveId = activeTabId();
      setTabs((current) => [...current, { ...tab, zoom: 1 }]);
      setActiveTabId(tab.tabId);
      options?.beforeReplay?.(tab.tabId);
      for (const event of events) {
        if (event.tabId === tab.tabId || isLifecycleEvent(event)) {
          applyEvent(event);
        }
      }

      if (bounds) void ipc.setTabBounds?.(tab.tabId, bounds);
      await syncVisibility();
      // Native tab_open hid the previously selected tab; suspend it like switchTab does, unless
      // the caller is recreating a background tab and will immediately re-select it.
      if (
        (options?.suspendPrevious ?? true) &&
        !disposed &&
        previousActiveId &&
        previousActiveId !== tab.tabId &&
        tabs().some((entry) => entry.tabId === previousActiveId)
      ) {
        void setSuspended(previousActiveId, true);
      }
      return true;
    } finally {
      pending = undefined;
      endOpen?.();
    }
  }

  function openTab(url = homepage()): Promise<boolean> {
    return runCommand(() => adoptNewTab(url));
  }

  function ensureHomepageTab(): Promise<boolean> {
    return runCommand(() =>
      tabs().length === 0 ? adoptNewTab(homepage()) : Promise.resolve(true),
    );
  }

  function switchTab(tabId: string): Promise<boolean> {
    return runCommand(async () => {
      if (!tabs().some((tab) => tab.tabId === tabId)) {
        return false;
      }
      const previousActiveId = activeTabId();
      await setSuspended(tabId, false);
      if (disposed) {
        return false;
      }
      await ipc.switchTab(tabId);
      if (disposed) {
        return false;
      }
      // Native tab_switch showed `tabId` and hid the rest; record that so the diff below only
      // corrects what native got wrong for this pane (e.g. hiding it again while covered).
      for (const tab of tabs()) sentVisibility.set(tab.tabId, tab.tabId === tabId);
      setSnapshotUrl(null);
      setActiveTabId(tabId);
      await syncVisibility(false);
      if (previousActiveId && previousActiveId !== tabId) {
        void setSuspended(previousActiveId, true);
      }
      triggerPendingReloadIfEligible(tabId);
      syncCrashLoopError(tabId);
      onAfterSwitch?.(tabId);
      return true;
    });
  }

  function closeTab(tabId: string): Promise<boolean> {
    return runCommand(async () => {
      const index = tabs().findIndex((tab) => tab.tabId === tabId);
      if (index < 0) {
        return false;
      }
      await ipc.closeTab(tabId);
      if (disposed) {
        return false;
      }
      const closed = tabs()[index];
      if (closed) {
        closedUrls.push(closed.url);
      }
      const wasActive = activeTabId() === tabId;
      release(tabId);
      metricsByTab.delete(tabId);
      desiredMetricsByTab.delete(tabId);
      failedMetricsTabs.delete(tabId);
      autoReloadedTabs.delete(tabId);
      pendingReloadTabs.delete(tabId);
      browserRecoveredTabs.delete(tabId);
      recreatingTabs.delete(tabId);
      crashLoopedTabs.delete(tabId);
      const remaining = tabs().filter((tab) => tab.tabId !== tabId);
      setTabs(remaining);
      if (wasActive) {
        setSnapshotUrl(null);
        setActiveTabId(null);
      }

      const neighbour = remaining[index] ?? remaining[index - 1];
      if (wasActive && neighbour && !disposed) {
        await setSuspended(neighbour.tabId, false);
        if (disposed) {
          return false;
        }
        await ipc.switchTab(neighbour.tabId);
        if (disposed) {
          return false;
        }
        setActiveTabId(neighbour.tabId);
        triggerPendingReloadIfEligible(neighbour.tabId);
        syncCrashLoopError(neighbour.tabId);
        onAfterSwitch?.(neighbour.tabId);
      }
      await syncVisibility();
      return !disposed;
    });
  }

  function reopenClosedTab(): Promise<boolean> {
    return runCommand(async () => {
      const url = closedUrls.at(-1);
      if (url === undefined || !(await adoptNewTab(url))) {
        return false;
      }
      closedUrls.pop();
      return true;
    });
  }

  function setZoom(tabId: string, zoom: number): Promise<boolean> {
    return runCommand(async () => {
      if (!tabs().some((tab) => tab.tabId === tabId)) {
        return false;
      }
      await ipc.setZoom(tabId, zoom);
      if (disposed) {
        return false;
      }
      setTabs((current) => current.map((tab) => (tab.tabId === tabId ? { ...tab, zoom } : tab)));
      return true;
    });
  }

  function setTheme(scheme: PreviewTheme): Promise<boolean> {
    return runCommand(async () => {
      await ipc.setTheme(scheme);
      if (disposed) {
        return false;
      }
      setProfileTheme(scheme);
      return true;
    });
  }

  function setDeviceMetrics(tabId: string, metrics: PreviewDeviceMetrics | null): void {
    if (!ipc.setDeviceMetrics || disposed) return;
    setDeviceMetricsError(failedMetricsTabs.has(tabId));
    desiredMetricsByTab.set(tabId, metrics);
    // Resize animations can report bounds every frame. Keep only the latest intent
    // while WebView2 applies the last one, without delaying tab or navigation commands.
    pendingMetrics = { tabId, metrics };
    if (applyingMetrics) return;
    applyingMetrics = true;
    void (async () => {
      while (pendingMetrics && !disposed) {
        const next = pendingMetrics;
        pendingMetrics = undefined;
        const previous = metricsByTab.get(next.tabId) ?? null;
        if (!tabs().some((tab) => tab.tabId === next.tabId)) continue;
        if (
          !failedMetricsTabs.has(next.tabId) &&
          JSON.stringify(previous) === JSON.stringify(next.metrics)
        )
          continue;
        try {
          await boundsSync;
          await ipc.setDeviceMetrics?.(next.tabId, next.metrics);
          if (disposed || !tabs().some((tab) => tab.tabId === next.tabId)) continue;
          if (next.metrics) metricsByTab.set(next.tabId, next.metrics);
          else metricsByTab.delete(next.tabId);
          failedMetricsTabs.delete(next.tabId);
          if (activeTabId() === next.tabId) {
            setDeviceMetricsError(false);
            if (!covered) {
              void captureSnapshot(next.tabId);
            }
          }
        } catch {
          if (disposed || !tabs().some((tab) => tab.tabId === next.tabId)) continue;
          // Retrying also covers partly applied overrides.
          failedMetricsTabs.add(next.tabId);
          if (activeTabId() === next.tabId) setDeviceMetricsError(true);
        }
      }
      applyingMetrics = false;
    })();
  }

  function runPortAction(action: () => Promise<void> | undefined): Promise<boolean> {
    return runCommand(async () => {
      const request = action();
      if (request === undefined) {
        return false;
      }
      await request;
      return !disposed;
    });
  }

  function runTabAction(
    id: string | undefined,
    action: (tab: PreviewTab) => Promise<void> | undefined,
  ): Promise<boolean> {
    return runPortAction(() => {
      const tab = id === undefined ? activeTab() : tabs().find((entry) => entry.tabId === id);
      return tab ? action(tab) : undefined;
    });
  }

  function back(id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => (tab.canGoBack ? ipc.back?.(tab.tabId) : undefined));
  }

  function navigate(url: string, id?: string): Promise<boolean> {
    return runCommand(async () => {
      const tab = id === undefined ? activeTab() : tabs().find((entry) => entry.tabId === id);
      if (!tab) {
        // The browser starts tabless, so an untargeted navigation opens the first tab.
        return id === undefined && adoptNewTab(validateTargetUrl(url));
      }
      const request = ipc.navigateTab?.(tab.tabId, validateTargetUrl(url));
      if (request === undefined) {
        return false;
      }
      await request;
      return !disposed;
    });
  }

  function forward(id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => (tab.canGoForward ? ipc.forward?.(tab.tabId) : undefined));
  }

  function reload(id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => ipc.reload?.(tab.tabId));
  }

  function stop(id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => ipc.stop?.(tab.tabId));
  }

  function hardReload(id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => ipc.hardReload?.(tab.tabId));
  }

  function openDevtools(id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => ipc.openDevtools?.(tab.tabId));
  }

  function find(text: string, opts: PreviewFindOptions, id?: string): Promise<boolean> {
    return runTabAction(id, (tab) => ipc.find?.(tab.tabId, text, opts).then(() => undefined));
  }

  function clearData(): Promise<boolean> {
    return runPortAction(() => ipc.clearData?.());
  }

  function openExternal(url: string): Promise<boolean> {
    return runPortAction(() => {
      let protocol: string;
      try {
        protocol = new URL(url).protocol;
      } catch {
        return undefined;
      }
      return protocol === 'http:' || protocol === 'https:' ? ipc.openExternal?.(url) : undefined;
    });
  }

  function dispose(): void {
    setCovered(true);
    disposed = true;
    unsubscribe?.();
    unsubscribe = undefined;
    unsubscribeOwnership?.();
    for (const tab of tabs()) release(tab.tabId);
    deferred.clear();
    sentVisibility.clear();
    pending = undefined;
    pendingMetrics = undefined;
    metricsByTab.clear();
    desiredMetricsByTab.clear();
    failedMetricsTabs.clear();
    closedUrls.length = 0;
    setTabs([]);
    setSnapshotUrl(null);
    setActiveTabId(null);
    setErrorCode(null);
    setProfileTheme('system');
  }

  return {
    tabs,
    activeTabId,
    activeTab,
    errorCode,
    theme,
    snapshotUrl,
    captureSnapshot,
    setCovered,
    setBounds,
    resyncVisibility: (): Promise<void> => syncVisibility(true),
    loadTabs,
    openTab,
    ensureHomepageTab,
    closeTab,
    switchTab,
    reopenClosedTab,
    setZoom,
    setTheme,
    setDeviceMetrics,
    deviceMetricsError,
    navigate,
    back,
    forward,
    reload,
    stop,
    hardReload,
    openDevtools,
    find,
    clearData,
    openExternal,
    dispose,
  };
}
