import type { SubagentRunState } from '@usagii/shared';
import { type Accessor, createEffect } from 'solid-js';
import { createSyncedSignal } from './sync-signal';

export interface SubagentUpdatePayload {
  readonly threadId: string;
  readonly turnId: string;
  readonly run: SubagentRunState;
}

export interface SubagentSessionIpcPort {
  readonly listSubagents: (
    threadId: string,
    turnId?: string,
  ) => Promise<{ readonly threadId: string; readonly runs: readonly SubagentRunState[] }>;
  readonly abortSubagent: (
    threadId: string,
    runId: string,
  ) => Promise<{ readonly threadId: string; readonly runId: string; readonly aborted: boolean }>;
  readonly subscribeSubagent?: (listener: (payload: SubagentUpdatePayload) => void) => () => void;
  /** Fires when the engine connection is re-established after a loss/restart (not first attach). */
  readonly onEngineReconnected?: (listener: () => void) => () => void;
}

/** Last non-fatal IPC failure, for diagnostics and toasts; cleared by the next success. */
export interface SubagentSessionError {
  readonly operation: 'list' | 'abort';
  readonly threadId: string;
  readonly runId?: string;
  readonly message: string;
}

export interface SubagentSession {
  readonly runsForThread: (threadId: string | null) => readonly SubagentRunState[];
  readonly getRun: (runId: string | null) => SubagentRunState | undefined;
  readonly activeSideChatRunId: () => string | null;
  readonly openSideChat: (runId: string) => void;
  readonly closeSideChat: () => void;
  readonly loadThread: (threadId: string) => Promise<void>;
  /**
   * Follows the active thread (call inside a reactive owner): on every change of `threadId` it
   * closes the side chat and loads the new thread; an unchanged value keeps the side chat.
   */
  readonly bindActiveThread: (threadId: Accessor<string | null>) => void;
  readonly abortRun: (threadId: string, runId: string) => Promise<boolean>;
  readonly applyLiveUpdate: (payload: SubagentUpdatePayload) => void;
  readonly lastError: Accessor<SubagentSessionError | null>;
  readonly dispose: () => void;
}

const TERMINAL_STATUSES: ReadonlySet<SubagentRunState['status']> = new Set([
  'completed',
  'failed',
  'cancelled',
]);

/** True once a run has settled; settled runs never move back to `pending`/`running`. */
export function isTerminalSubagentStatus(status: SubagentRunState['status']): boolean {
  return TERMINAL_STATUSES.has(status);
}

const byStartedAt = (a: SubagentRunState, b: SubagentRunState): number =>
  (a.startedAt ?? 0) - (b.startedAt ?? 0);

/** Live update for `prev` is a stale regression when it would reopen a settled run or move backwards. */
function isStaleRunRegression(prev: SubagentRunState | undefined, next: SubagentRunState): boolean {
  if (!prev) return false;
  if (isTerminalSubagentStatus(prev.status) && !isTerminalSubagentStatus(next.status)) {
    return true;
  }
  if (!isTerminalSubagentStatus(prev.status) && !isTerminalSubagentStatus(next.status)) {
    if (prev.status === 'running' && next.status === 'pending') return true;
    if (next.currentStep < prev.currentStep) return true;
  }
  return false;
}

function sameRun(a: SubagentRunState, b: SubagentRunState): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * @primitive createSubagentSession
 * @invariants
 * - Subscribes to unsolicited `subagent.update` frames (already deduped by envelope id in
 *   `engine-ipc.ts` `subscribeSubagent`) and upserts them per `threadId`, ordered by `startedAt`.
 *   Identical repeats are no-ops (no signal churn), and an update that would move a settled run
 *   (`completed` / `failed` / `cancelled`) back to `pending` / `running` is ignored.
 * - `loadThread` treats the engine's `subagent.list` as authoritative: runs it no longer lists are
 *   dropped, and local state wins only for run ids pushed live while that list was in flight.
 * - IPC failures never throw to callers: they log via `console.debug` and set `lastError`.
 * - Tracks `activeSideChatRunId` for the Right Split Side Chat Pane (`rightPaneRegistry` `'subagent-chat'`).
 *   `bindActiveThread` clears it whenever the active thread id changes (even if the selected run
 *   belongs to the new thread) and loads the new thread; the same id never clears it.
 * - On `onEngineReconnected` (Rust `usagii:engine-reconnected`) every thread previously passed to
 *   `loadThread`, plus any thread holding a `pending`/`running` run, is reloaded so the engine list
 *   replaces state that went stale while disconnected (e.g. runs stuck `running`).
 * - `dispose()` unsubscribes cleanly from IPC events (live updates and reconnects).
 * @consumers `AppShell.tsx`, `InspectorContent.tsx`, `SubagentSideChatPane.tsx`, `packages/ui/test/subagent-session.test.ts`
 */
export function createSubagentSession(ipc?: SubagentSessionIpcPort): SubagentSession {
  const [runsByThread, setRunsByThread] = createSyncedSignal<
    ReadonlyMap<string, readonly SubagentRunState[]>
  >(new Map());
  const [activeSideChatRunId, setActiveSideChatRunId] = createSyncedSignal<string | null>(null);
  const [lastError, setLastError] = createSyncedSignal<SubagentSessionError | null>(null);
  /** Run ids pushed live per thread while a `loadThread` for that thread is in flight. */
  const inFlightPushes = new Map<string, Set<Set<string>>>();

  const upsertRun = (threadId: string, run: SubagentRunState): void => {
    const current = runsByThread().get(threadId) ?? [];
    const idx = current.findIndex((r) => r.runId === run.runId);
    const prev = idx >= 0 ? current[idx] : undefined;
    if (isStaleRunRegression(prev, run)) return;
    if (prev && sameRun(prev, run)) return;
    setRunsByThread((prevMap) => {
      const next = new Map(prevMap);
      const list = [...(next.get(threadId) ?? [])];
      const at = list.findIndex((r) => r.runId === run.runId);
      if (at >= 0) {
        list[at] = run;
      } else {
        list.push(run);
      }
      list.sort(byStartedAt);
      next.set(threadId, list);
      return next;
    });
  };

  const applyLiveUpdate = (payload: SubagentUpdatePayload): void => {
    for (const tracker of inFlightPushes.get(payload.threadId) ?? []) {
      tracker.add(payload.run.runId);
    }
    upsertRun(payload.threadId, {
      ...payload.run,
      parentThreadId: payload.run.parentThreadId ?? payload.threadId,
      parentTurnId: payload.run.parentTurnId ?? payload.turnId,
    });
  };

  const unsubscribe = ipc?.subscribeSubagent?.(applyLiveUpdate) ?? (() => {});

  /** Thread ids ever passed to `loadThread`; reloaded after an engine reconnect. */
  const loadedThreads = new Set<string>();

  const loadThread = async (threadId: string): Promise<void> => {
    if (!ipc || !threadId) return;
    loadedThreads.add(threadId);
    const pushed = new Set<string>();
    const trackers = inFlightPushes.get(threadId) ?? new Set<Set<string>>();
    trackers.add(pushed);
    inFlightPushes.set(threadId, trackers);
    try {
      const res = await ipc.listSubagents(threadId);
      setRunsByThread((prev) => {
        const next = new Map(prev);
        const local = new Map((next.get(threadId) ?? []).map((run) => [run.runId, run]));
        const merged = new Map<string, SubagentRunState>();
        for (const run of res.runs) {
          const live = pushed.has(run.runId) ? local.get(run.runId) : undefined;
          // A live push from the in-flight window is newer, unless it would reopen a run the
          // engine already lists as settled.
          merged.set(run.runId, live && !isStaleRunRegression(run, live) ? live : run);
        }
        // Runs that started after the list snapshot exist only as live pushes; keep them.
        for (const runId of pushed) {
          const live = local.get(runId);
          if (live && !merged.has(runId)) merged.set(runId, live);
        }
        next.set(threadId, [...merged.values()].sort(byStartedAt));
        return next;
      });
      setLastError(null);
    } catch (err) {
      const message = errorMessage(err);
      console.debug('[subagent-session] subagent.list failed', { threadId, message });
      setLastError({ operation: 'list', threadId, message });
    } finally {
      trackers.delete(pushed);
      if (trackers.size === 0) inFlightPushes.delete(threadId);
    }
  };

  const reloadAfterReconnect = (): void => {
    const threads = new Set(loadedThreads);
    for (const [threadId, runs] of runsByThread()) {
      if (runs.some((run) => !isTerminalSubagentStatus(run.status))) threads.add(threadId);
    }
    for (const threadId of threads) void loadThread(threadId);
  };

  const unsubscribeReconnect = ipc?.onEngineReconnected?.(reloadAfterReconnect) ?? (() => {});

  const bindActiveThread = (threadId: Accessor<string | null>): void => {
    createEffect(threadId, (tid, prevTid) => {
      if (tid === prevTid) return;
      // The side chat follows the active thread: a run from the previous thread never lingers.
      setActiveSideChatRunId(null);
      if (tid) void loadThread(tid);
    });
  };

  const abortRun = async (threadId: string, runId: string): Promise<boolean> => {
    if (!ipc) return false;
    try {
      const res = await ipc.abortSubagent(threadId, runId);
      setLastError(null);
      return res.aborted;
    } catch (err) {
      const message = errorMessage(err);
      console.debug('[subagent-session] subagent.abort failed', { threadId, runId, message });
      setLastError({ operation: 'abort', threadId, runId, message });
      return false;
    }
  };

  return {
    runsForThread(threadId) {
      if (!threadId) return [];
      return runsByThread().get(threadId) ?? [];
    },
    getRun(runId) {
      if (!runId) return undefined;
      for (const list of runsByThread().values()) {
        const found = list.find((r) => r.runId === runId);
        if (found) return found;
      }
      return undefined;
    },
    activeSideChatRunId,
    openSideChat(runId) {
      setActiveSideChatRunId(runId);
    },
    closeSideChat() {
      setActiveSideChatRunId(null);
    },
    loadThread,
    bindActiveThread,
    abortRun,
    applyLiveUpdate,
    lastError,
    dispose() {
      unsubscribe();
      unsubscribeReconnect();
      loadedThreads.clear();
    },
  };
}
