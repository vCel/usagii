import { describe, expect, test } from 'bun:test';
import type { SubagentRunState } from '@usagii/shared';
import { createRoot, createSignal } from 'solid-js';
import {
  createSubagentSession,
  type SubagentSessionIpcPort,
  type SubagentUpdatePayload,
} from '../src/lib/subagent-session';

function makeRun(overrides: Partial<SubagentRunState> = {}): SubagentRunState {
  return {
    runId: 'run-1',
    profileId: 'explore',
    profileName: 'Explore',
    roleKind: 'explore',
    status: 'running',
    currentStep: 1,
    totalSteps: 3,
    steps: [
      { index: 1, label: 'Search workspace', status: 'running' },
      { index: 2, label: 'Trace call sites', status: 'pending' },
      { index: 3, label: 'Return summary', status: 'pending' },
    ],
    startedAt: 1000,
    ...overrides,
  };
}

describe('createSubagentSession', () => {
  test('upserts live subagent.update frames, orders by startedAt, and unsubscribes on dispose', () => {
    let listener: ((payload: SubagentUpdatePayload) => void) | null = null;
    let unsubscribed = false;

    const ipc: SubagentSessionIpcPort = {
      listSubagents: async (threadId) => ({ threadId, runs: [] }),
      abortSubagent: async (threadId, runId) => ({ threadId, runId, aborted: true }),
      subscribeSubagent: (cb) => {
        listener = cb;
        return () => {
          unsubscribed = true;
          listener = null;
        };
      },
    };

    createRoot((dispose) => {
      const session = createSubagentSession(ipc);
      expect(session.runsForThread('t-1')).toEqual([]);

      listener?.({
        threadId: 't-1',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-b', startedAt: 2000 }),
      });
      listener?.({
        threadId: 't-1',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-a', startedAt: 1000 }),
      });

      expect(session.runsForThread('t-1').map((r) => r.runId)).toEqual(['run-a', 'run-b']);
      expect(session.getRun('run-b')?.parentThreadId).toBe('t-1');

      listener?.({
        threadId: 't-1',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-a', startedAt: 1000, status: 'completed', currentStep: 3 }),
      });

      expect(session.getRun('run-a')?.status).toBe('completed');
      session.openSideChat('run-a');
      expect(session.activeSideChatRunId()).toBe('run-a');
      session.closeSideChat();
      expect(session.activeSideChatRunId()).toBeNull();

      session.dispose();
      expect(unsubscribed).toBe(true);
      dispose();
    });
  });

  test('loadThread merges persisted runs without clobbering newer live pushes in flight', async () => {
    let listener: ((payload: SubagentUpdatePayload) => void) | null = null;
    let resolveList: ((runs: readonly SubagentRunState[]) => void) | null = null;
    const aborted: Array<{ threadId: string; runId: string }> = [];

    const ipc: SubagentSessionIpcPort = {
      listSubagents: (threadId) =>
        new Promise((resolve) => {
          resolveList = (runs) => resolve({ threadId, runs });
        }),
      abortSubagent: async (threadId, runId) => {
        aborted.push({ threadId, runId });
        return { threadId, runId, aborted: true };
      },
      subscribeSubagent: (cb) => {
        listener = cb;
        return () => {
          listener = null;
        };
      },
    };

    await createRoot(async (dispose) => {
      const session = createSubagentSession(ipc);
      const loadPromise = session.loadThread('t-merge');

      // Live update arrives while listSubagents is still in flight
      listener?.({
        threadId: 't-merge',
        turnId: 'turn-2',
        run: makeRun({ runId: 'run-live', status: 'completed', currentStep: 3, startedAt: 2000 }),
      });

      resolveList?.([
        makeRun({ runId: 'run-old', status: 'completed', startedAt: 1000 }),
        makeRun({ runId: 'run-live', status: 'running', currentStep: 1, startedAt: 2000 }),
      ]);
      await loadPromise;

      const runs = session.runsForThread('t-merge');
      expect(runs.map((r) => r.runId)).toEqual(['run-old', 'run-live']);
      expect(runs.find((r) => r.runId === 'run-live')?.status).toBe('completed');

      const didAbort = await session.abortRun('t-merge', 'run-live');
      expect(didAbort).toBe(true);
      expect(aborted).toEqual([{ threadId: 't-merge', runId: 'run-live' }]);

      session.dispose();
      dispose();
    });
  });

  function makeListenerIpc(listSubagents: SubagentSessionIpcPort['listSubagents']) {
    const ref: { listener: ((payload: SubagentUpdatePayload) => void) | null } = {
      listener: null,
    };
    const ipc: SubagentSessionIpcPort = {
      listSubagents,
      abortSubagent: async (threadId, runId) => ({ threadId, runId, aborted: true }),
      subscribeSubagent: (cb) => {
        ref.listener = cb;
        return () => {
          ref.listener = null;
        };
      },
    };
    return { ipc, push: (payload: SubagentUpdatePayload) => ref.listener?.(payload) };
  }

  test('duplicate identical frames are no-ops and keep the same run object', () => {
    const { ipc, push } = makeListenerIpc(async (threadId) => ({ threadId, runs: [] }));
    createRoot((dispose) => {
      const session = createSubagentSession(ipc);
      const payload = { threadId: 't-dup', turnId: 'turn-1', run: makeRun({ runId: 'run-dup' }) };
      push(payload);
      const firstList = session.runsForThread('t-dup');
      const firstRun = session.getRun('run-dup');
      push({ ...payload, run: { ...payload.run } });
      expect(session.runsForThread('t-dup')).toBe(firstList);
      expect(session.getRun('run-dup')).toBe(firstRun);
      expect(session.runsForThread('t-dup')).toHaveLength(1);
      session.dispose();
      dispose();
    });
  });

  test('ignores updates that would move a settled run back to running', () => {
    const { ipc, push } = makeListenerIpc(async (threadId) => ({ threadId, runs: [] }));
    createRoot((dispose) => {
      const session = createSubagentSession(ipc);
      for (const status of ['completed', 'failed', 'cancelled'] as const) {
        const runId = `run-${status}`;
        push({ threadId: 't-term', turnId: 'turn-1', run: makeRun({ runId, status }) });
        push({ threadId: 't-term', turnId: 'turn-1', run: makeRun({ runId, status: 'running' }) });
        expect(session.getRun(runId)?.status).toBe(status);
      }
      // Settled -> settled still applies (e.g. a late finishedAt stamp).
      push({
        threadId: 't-term',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-completed', status: 'completed', finishedAt: 9000 }),
      });
      expect(session.getRun('run-completed')?.finishedAt).toBe(9000);
      session.dispose();
      dispose();
    });
  });

  test('loadThread failure is non-fatal: logs, sets lastError, and keeps live runs', async () => {
    const { ipc, push } = makeListenerIpc(async () => {
      throw new Error('engine gone');
    });
    const originalDebug = console.debug;
    const debugCalls: unknown[][] = [];
    console.debug = (...args: unknown[]) => {
      debugCalls.push(args);
    };
    try {
      await createRoot(async (dispose) => {
        const session = createSubagentSession(ipc);
        push({ threadId: 't-err', turnId: 'turn-1', run: makeRun({ runId: 'run-live' }) });
        await session.loadThread('t-err');
        expect(session.lastError()).toEqual({
          operation: 'list',
          threadId: 't-err',
          message: 'engine gone',
        });
        expect(session.runsForThread('t-err').map((r) => r.runId)).toEqual(['run-live']);
        expect(debugCalls.length).toBe(1);
        session.dispose();
        dispose();
      });
    } finally {
      console.debug = originalDebug;
    }
  });

  test('loadThread drops runs the engine no longer lists and only keeps local state for runs pushed in flight', async () => {
    let resolveList: ((runs: readonly SubagentRunState[]) => void) | null = null;
    const { ipc, push } = makeListenerIpc(
      (threadId) =>
        new Promise((resolve) => {
          resolveList = (runs) => resolve({ threadId, runs });
        }),
    );
    await createRoot(async (dispose) => {
      const session = createSubagentSession(ipc);
      // Pushed before the load starts: stale local state the engine has since moved past.
      push({
        threadId: 't-auth',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-stale', status: 'running', startedAt: 1000 }),
      });
      push({
        threadId: 't-auth',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-gone', status: 'running', startedAt: 1500 }),
      });

      const loading = session.loadThread('t-auth');
      // Pushed while the list is in flight: a run that started after the snapshot.
      push({
        threadId: 't-auth',
        turnId: 'turn-2',
        run: makeRun({ runId: 'run-new', status: 'running', startedAt: 3000 }),
      });
      resolveList?.([
        makeRun({ runId: 'run-stale', status: 'completed', currentStep: 2, startedAt: 1000 }),
      ]);
      await loading;

      const runs = session.runsForThread('t-auth');
      expect(runs.map((r) => r.runId)).toEqual(['run-stale', 'run-new']);
      expect(session.getRun('run-stale')?.status).toBe('completed');
      expect(session.getRun('run-gone')).toBeUndefined();
      expect(session.lastError()).toBeNull();
      session.dispose();
      dispose();
    });
  });

  test('engine reconnect reloads loaded threads and the engine list replaces stale running runs', async () => {
    let reconnect: (() => void) | null = null;
    let reconnectUnsubscribed = false;
    const engineRuns = new Map<string, readonly SubagentRunState[]>([
      ['t-a', [makeRun({ runId: 'run-a', status: 'running' })]],
      ['t-b', []],
    ]);
    const listCalls: string[] = [];
    const ipc: SubagentSessionIpcPort = {
      listSubagents: async (threadId) => {
        listCalls.push(threadId);
        return { threadId, runs: engineRuns.get(threadId) ?? [] };
      },
      abortSubagent: async (threadId, runId) => ({ threadId, runId, aborted: true }),
      subscribeSubagent: () => () => {},
      onEngineReconnected: (cb) => {
        reconnect = cb;
        return () => {
          reconnectUnsubscribed = true;
          reconnect = null;
        };
      },
    };

    await createRoot(async (dispose) => {
      const session = createSubagentSession(ipc);
      await session.loadThread('t-a');
      await session.loadThread('t-b');
      // A live push for a thread never loaded, left running when the engine went away.
      session.applyLiveUpdate({
        threadId: 't-c',
        turnId: 'turn-1',
        run: makeRun({ runId: 'run-c', status: 'running' }),
      });
      expect(session.getRun('run-a')?.status).toBe('running');

      // While disconnected the engine settled run-a, dropped run-c, and started run-b.
      engineRuns.set('t-a', [makeRun({ runId: 'run-a', status: 'completed', currentStep: 3 })]);
      engineRuns.set('t-b', [makeRun({ runId: 'run-b', status: 'running', startedAt: 5000 })]);
      engineRuns.set('t-c', []);
      listCalls.length = 0;

      reconnect?.();
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect([...listCalls].sort()).toEqual(['t-a', 't-b', 't-c']);
      expect(session.getRun('run-a')?.status).toBe('completed');
      expect(session.runsForThread('t-b').map((r) => r.runId)).toEqual(['run-b']);
      expect(session.getRun('run-c')).toBeUndefined();

      session.dispose();
      expect(reconnectUnsubscribed).toBe(true);
      expect(reconnect).toBeNull();
      dispose();
    });
  });

  test('bindActiveThread clears the side chat on thread switch and keeps it for the same thread', async () => {
    const listCalls: string[] = [];
    const ipc: SubagentSessionIpcPort = {
      listSubagents: async (threadId) => {
        listCalls.push(threadId);
        return {
          threadId,
          runs: threadId === 't-2' ? [makeRun({ runId: 'run-t2', parentThreadId: 't-2' })] : [],
        };
      },
      abortSubagent: async (threadId, runId) => ({ threadId, runId, aborted: true }),
    };

    await createRoot(async (dispose) => {
      const [threadId, setThreadId] = createSignal<string | null>('t-1');
      const session = createSubagentSession(ipc);
      session.bindActiveThread(threadId);
      await Promise.resolve();
      expect(listCalls).toEqual(['t-1']);

      session.openSideChat('run-t1');
      setThreadId('t-1');
      await Promise.resolve();
      expect(session.activeSideChatRunId()).toBe('run-t1');
      expect(listCalls).toEqual(['t-1']);

      // A run selected from the new thread is still cleared by the switch itself.
      session.openSideChat('run-t2');
      setThreadId('t-2');
      await Promise.resolve();
      expect(session.activeSideChatRunId()).toBeNull();
      expect(listCalls).toEqual(['t-1', 't-2']);

      session.openSideChat('run-t2');
      setThreadId(null);
      await Promise.resolve();
      expect(session.activeSideChatRunId()).toBeNull();
      expect(listCalls).toEqual(['t-1', 't-2']);

      session.dispose();
      dispose();
    });
  });

  test('abortRun failure returns false and records lastError', async () => {
    const ipc: SubagentSessionIpcPort = {
      listSubagents: async (threadId) => ({ threadId, runs: [] }),
      abortSubagent: async () => {
        throw new Error('nope');
      },
    };
    const originalDebug = console.debug;
    console.debug = () => {};
    try {
      await createRoot(async (dispose) => {
        const session = createSubagentSession(ipc);
        expect(await session.abortRun('t-1', 'run-1')).toBe(false);
        expect(session.lastError()).toEqual({
          operation: 'abort',
          threadId: 't-1',
          runId: 'run-1',
          message: 'nope',
        });
        dispose();
      });
    } finally {
      console.debug = originalDebug;
    }
  });

  test('ignores non-monotonic currentStep regressions on active runs and clears lastError on abortRun success', async () => {
    let failAbort = true;
    const ipc: SubagentSessionIpcPort = {
      listSubagents: async (threadId) => ({ threadId, runs: [] }),
      abortSubagent: async (threadId, runId) => {
        if (failAbort) throw new Error('temp');
        return { threadId, runId, aborted: true };
      },
    };
    const originalDebug = console.debug;
    console.debug = () => {};
    try {
      await createRoot(async (dispose) => {
        const session = createSubagentSession(ipc);
        session.applyLiveUpdate({
          threadId: 't-1',
          turnId: 'turn-1',
          run: makeRun({ runId: 'run-1', status: 'running', currentStep: 3, totalSteps: 5 }),
        });
        session.applyLiveUpdate({
          threadId: 't-1',
          turnId: 'turn-1',
          run: makeRun({ runId: 'run-1', status: 'running', currentStep: 1, totalSteps: 5 }),
        });
        expect(session.getRun('run-1')?.currentStep).toBe(3);

        expect(await session.abortRun('t-1', 'run-1')).toBe(false);
        expect(session.lastError()?.operation).toBe('abort');
        failAbort = false;
        expect(await session.abortRun('t-1', 'run-1')).toBe(true);
        expect(session.lastError()).toBeNull();
        dispose();
      });
    } finally {
      console.debug = originalDebug;
    }
  });
});
