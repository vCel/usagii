import {
  type ContextSettings,
  type ContextStats,
  DEFAULT_CONTEXT_SETTINGS,
  type SwitchPreflight,
  type SwitchReplayMode,
} from '@usagii/shared';
import { type Accessor, createSignal } from 'solid-js';
import type { ContextSessionIpc, PayloadOf } from './engine-ipc';

export interface ContextSession {
  readonly settings: Accessor<ContextSettings>;
  readonly stats: Accessor<ContextStats>;
  readonly preflight: Accessor<SwitchPreflight | null>;
  readonly lastCompaction: Accessor<PayloadOf<'context.compact.result'> | null>;
  readonly busy: Accessor<boolean>;
  readonly compacting: Accessor<boolean>;
  readonly errorCode: Accessor<string | null>;
  readonly load: () => Promise<void>;
  readonly refreshStats: () => Promise<void>;
  readonly updateSettings: (patch: Partial<ContextSettings>) => Promise<void>;
  readonly clearCache: (namespace?: string) => Promise<void>;
  readonly computePreflight: (input: {
    readonly threadId: string;
    readonly targetRoute: 'fake' | 'openrouter' | 'acp';
    readonly targetHarnessId: string | null;
    readonly targetModelId?: string;
    readonly targetProviderId?: string;
    readonly replayMode?: SwitchReplayMode;
  }) => Promise<SwitchPreflight | null>;
  readonly clearPreflight: () => void;
  readonly compactThread: (threadId: string) => Promise<PayloadOf<'context.compact.result'> | null>;
  readonly dispose: () => void;
}

const EMPTY_STATS: ContextStats = {
  totalEntries: 0,
  totalTokensSaved: 0,
  compactionCheckpoints: 0,
  byNamespace: [],
};

export function createContextSession(ipc: ContextSessionIpc): ContextSession {
  const [settings, setSettings] = createSignal<ContextSettings>({ ...DEFAULT_CONTEXT_SETTINGS });
  const [stats, setStats] = createSignal<ContextStats>(EMPTY_STATS);
  const [preflight, setPreflight] = createSignal<SwitchPreflight | null>(null);
  const [lastCompaction, setLastCompaction] =
    createSignal<PayloadOf<'context.compact.result'> | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [compacting, setCompacting] = createSignal(false);
  const [errorCode, setErrorCode] = createSignal<string | null>(null);
  let disposed = false;
  let preflightSeq = 0;

  const codeOf = (err: unknown): string => {
    const code = (err as { code?: unknown } | null)?.code;
    return typeof code === 'string' && code.length > 0 ? code : 'context_failed';
  };

  const refreshStats = async (): Promise<void> => {
    if (disposed) return;
    try {
      const next = await ipc.getContextStats();
      if (!disposed) setStats(next);
    } catch (err) {
      if (!disposed) setErrorCode(codeOf(err));
    }
  };

  const load = async (): Promise<void> => {
    if (disposed) return;
    setBusy(true);
    setErrorCode(null);
    try {
      const [s, st] = await Promise.all([ipc.getContextSettings(), ipc.getContextStats()]);
      if (!disposed) {
        setSettings(s.settings);
        setStats(st);
      }
    } catch (err) {
      if (!disposed) setErrorCode(codeOf(err));
    } finally {
      if (!disposed) setBusy(false);
    }
  };

  const updateSettings = async (patch: Partial<ContextSettings>): Promise<void> => {
    if (disposed) return;
    setBusy(true);
    setErrorCode(null);
    try {
      const merged: ContextSettings = { ...settings(), ...patch };
      const res = await ipc.updateContextSettings(merged);
      if (!disposed) setSettings(res.settings);
    } catch (err) {
      if (!disposed) setErrorCode(codeOf(err));
    } finally {
      if (!disposed) setBusy(false);
    }
  };

  const clearCache = async (namespace?: string): Promise<void> => {
    if (disposed) return;
    setBusy(true);
    setErrorCode(null);
    try {
      const next = await ipc.clearContextCache(namespace);
      if (!disposed) setStats(next);
    } catch (err) {
      if (!disposed) setErrorCode(codeOf(err));
    } finally {
      if (!disposed) setBusy(false);
    }
  };

  const computePreflight = async (input: {
    readonly threadId: string;
    readonly targetRoute: 'fake' | 'openrouter' | 'acp';
    readonly targetHarnessId: string | null;
    readonly targetModelId?: string;
    readonly targetProviderId?: string;
    readonly replayMode?: SwitchReplayMode;
  }): Promise<SwitchPreflight | null> => {
    if (disposed) return null;
    const seq = ++preflightSeq;
    try {
      const next = await ipc.preflightSwitch(input);
      if (!disposed && seq === preflightSeq) {
        setPreflight(next);
      }
      return next;
    } catch {
      return null;
    }
  };

  const clearPreflight = (): void => {
    preflightSeq += 1;
    setPreflight(null);
  };

  const compactThread = async (
    threadId: string,
  ): Promise<PayloadOf<'context.compact.result'> | null> => {
    if (disposed || compacting()) return null;
    setCompacting(true);
    setErrorCode(null);
    try {
      const result = await ipc.runCompaction(threadId);
      if (!disposed) {
        setLastCompaction(result);
      }
      await refreshStats();
      return result;
    } catch (err) {
      if (!disposed) setErrorCode(codeOf(err));
      return null;
    } finally {
      if (!disposed) setCompacting(false);
    }
  };

  return {
    settings,
    stats,
    preflight,
    lastCompaction,
    busy,
    compacting,
    errorCode,
    load,
    refreshStats,
    updateSettings,
    clearCache,
    computePreflight,
    clearPreflight,
    compactThread,
    dispose: () => {
      disposed = true;
    },
  };
}
