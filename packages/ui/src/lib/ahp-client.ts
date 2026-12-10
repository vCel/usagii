import {
  type AhpClientAction,
  AhpClientActionSchema,
  type AhpEnvelope,
  AhpEnvelopeSchema,
  type AhpErrorCode,
  AhpHandshakeResponseSchema,
  type AhpTurnEndReason,
} from '@usagii/shared';
import { createStore, flush } from 'solid-js';

/** Tauri relay channel names (see `src-tauri/src/ahp_relay.rs`). */
export const AHP_FRAMES_EVENT = 'ahp://frames';
export const AHP_STATUS_EVENT = 'ahp://status';
/** One store tick per display frame (60 Hz). */
export const AHP_TICK_MS = 16;
export const AHP_WATCHDOG_MS = 5_000;

export type AhpConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'replaying'
  | 'connected'
  | 'disconnected';

/** Injected Tauri bridge: `invoke` from `@tauri-apps/api/core`, `listen` from `@tauri-apps/api/event`. */
export interface AhpClientPort {
  invoke(cmd: string, args?: Record<string, unknown>): Promise<unknown>;
  listen(event: string, handler: (payload: unknown) => void): Promise<() => void>;
}

export interface AhpTurnView {
  readonly status: 'started' | 'aborted' | 'completed';
  readonly turnId?: string;
  readonly endReason?: AhpTurnEndReason;
}

export interface AhpThreadView {
  readonly turn?: AhpTurnView;
  readonly gates: Readonly<Record<string, 'pending' | 'approved' | 'denied'>>;
  readonly checklist: Readonly<Record<string, boolean>>;
}

export interface AhpClientState {
  readonly status: AhpConnectionStatus;
  readonly lastServerSeq: string;
  readonly connectionId: string | null;
  readonly pendingCount: number;
  readonly threads: Readonly<Record<string, AhpThreadView>>;
}

/** An action without its correlation id; the client assigns `clientActionId`. */
export type AhpActionInput = AhpClientAction extends infer A
  ? A extends AhpClientAction
    ? Omit<A, 'clientActionId'>
    : never
  : never;

export type AhpDispatchResult =
  | { readonly status: 'ok' }
  | { readonly status: 'rejected'; readonly errorCode: AhpErrorCode }
  | { readonly status: 'timeout' }
  | { readonly status: 'not_connected' }
  | { readonly status: 'invalid' };

export interface AhpDispatchHooks {
  /** Optimistic write, applied before the frame is sent. */
  readonly apply?: () => void;
  /** Undo for `apply`, run on rejection, timeout or send failure. */
  readonly rollback?: () => void;
}

export interface AhpClientOptions {
  readonly clientId?: string;
  readonly uuid?: () => string;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly watchdogMs?: number;
  readonly reconnectBaseMs?: number;
  readonly reconnectMaxMs?: number;
}

export interface AhpClientListener {
  /** Called once per store tick with that tick's envelopes, after the store is updated. */
  readonly envelopes?: (envelopes: readonly AhpEnvelope[]) => void;
  /** The host's buffer no longer covers our cursor: reload authoritative state over v1. */
  readonly fullReload?: () => void;
}

export interface AhpClient {
  readonly state: AhpClientState;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isLive(): boolean;
  dispatch(action: AhpActionInput, hooks?: AhpDispatchHooks): Promise<AhpDispatchResult>;
  subscribe(listener: AhpClientListener): () => void;
  dispose(): void;
}

/** Internal mutable shape of the store; exposed read-only as `AhpClientState`. */
interface MutableThreadView {
  turn?: AhpTurnView;
  gates: Record<string, 'pending' | 'approved' | 'denied'>;
  checklist: Record<string, boolean>;
}

interface MutableState {
  status: AhpConnectionStatus;
  lastServerSeq: string;
  connectionId: string | null;
  pendingCount: number;
  threads: Record<string, MutableThreadView>;
}

interface Pending {
  readonly resolve: (result: AhpDispatchResult) => void;
  readonly rollback?: () => void;
  readonly watchdog: unknown;
}

const EMPTY_THREAD: AhpThreadView = { gates: {}, checklist: {} };

function seqGreater(a: string, b: string): boolean {
  return BigInt(a) > BigInt(b);
}

/**
 * @primitive createAhpClient — SolidJS AHP client driver (`packages/ui/src/lib/ahp-client.ts`,
 * UI data layer; no rendering).
 * @invariants
 * - Talks to the engine only through the Tauri relay (`ahp_connect`/`ahp_send`/`ahp_disconnect`,
 *   events `ahp://frames`, `ahp://status`); every connection starts fresh with one bare handshake
 *   carrying `lastServerSeq`, so a reconnect replays exactly the missed frames.
 * - Inbound frames are schema-validated (`AhpEnvelopeSchema`, `AhpHandshakeResponseSchema`),
 *   queued, and applied to one `createStore` inside `batch()` at most once per 16 ms tick;
 *   `lastServerSeq` only moves forward. `needsFullReload` notifies `fullReload` subscribers.
 * - `dispatch` assigns a UUID `clientActionId`, validates the action, applies the optimistic
 *   write, and settles on the matching ACK: `ok`, or `rejected` (rollback). No ACK within the
 *   watchdog (5 s) or a failed send also rolls back. When not live it returns `not_connected`
 *   without side effects so callers can fall back to v1.
 * - Disconnects reconnect with exponential backoff until `disconnect`/`dispose`.
 * @consumers `createChatSession` (AHP-first actions, v1 refresh on frames); `AppShell`
 *   (development Diagnostics engine-link status); packages/ui/test/ahp-client.test.ts.
 */
export function createAhpClient(port: AhpClientPort, options: AhpClientOptions = {}): AhpClient {
  const setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const uuid = options.uuid ?? (() => crypto.randomUUID());
  const clientId = options.clientId ?? 'window-primary';
  const watchdogMs = options.watchdogMs ?? AHP_WATCHDOG_MS;
  const reconnectBaseMs = options.reconnectBaseMs ?? 500;
  const reconnectMaxMs = options.reconnectMaxMs ?? 8_000;

  const [state, rawSetState] = createStore<MutableState>({
    status: 'idle',
    lastServerSeq: '0',
    connectionId: null,
    pendingCount: 0,
    threads: {},
  });
  const setState = (fn: (draft: MutableState) => void): void => {
    flush(() => {
      rawSetState(fn);
    });
  };

  const pending = new Map<string, Pending>();
  const listeners = new Set<AhpClientListener>();
  const notify = (fn: (listener: AhpClientListener) => void): void => {
    for (const listener of [...listeners]) {
      try {
        fn(listener);
      } catch {
        // A failing listener never breaks frame processing.
      }
    }
  };
  let queue: AhpEnvelope[] = [];
  let tickHandle: unknown = null;
  let reconnectHandle: unknown = null;
  let attempts = 0;
  let wanted = false;
  let disposed = false;
  let unlisten: Array<() => void> = [];
  let listening: Promise<void> | null = null;

  const settle = (clientActionId: string, result: AhpDispatchResult): void => {
    const entry = pending.get(clientActionId);
    if (!entry) return;
    pending.delete(clientActionId);
    clearTimer(entry.watchdog);
    if (result.status !== 'ok') entry.rollback?.();
    setState((draft) => {
      draft.pendingCount = pending.size;
    });
    entry.resolve(result);
  };

  const applyEnvelope = (envelope: AhpEnvelope): void => {
    const { threadId, payload } = envelope;
    setState((draft) => {
      if (seqGreater(envelope.serverSeq, draft.lastServerSeq)) {
        draft.lastServerSeq = envelope.serverSeq;
      }
      if (!draft.threads[threadId]) draft.threads[threadId] = { gates: {}, checklist: {} };
      const view = draft.threads[threadId] as MutableThreadView;
      if (payload.kind === 'turn.status') {
        view.turn = {
          status: payload.status,
          ...(payload.turnId ? { turnId: payload.turnId } : {}),
          ...(payload.endReason ? { endReason: payload.endReason } : {}),
        };
      } else if (payload.kind === 'gate.status') {
        view.gates[payload.gateId] = payload.status;
      } else if (payload.kind === 'checklist.status') {
        view.checklist[payload.checklistItemId] = payload.completed;
      }
    });
    if (envelope.ack) {
      const ack = envelope.ack;
      settle(
        ack.clientActionId,
        ack.status === 'ok' ? { status: 'ok' } : { status: 'rejected', errorCode: ack.errorCode },
      );
    }
  };

  const tick = (): void => {
    tickHandle = null;
    if (queue.length === 0) return;
    const envelopes = queue;
    queue = [];
    for (const envelope of envelopes) applyEnvelope(envelope);

    notify((l) => l.envelopes?.(envelopes));
  };

  const onFrame = (payload: unknown): void => {
    if (disposed || typeof payload !== 'string') return;
    let frame: unknown;
    try {
      frame = JSON.parse(payload);
    } catch {
      return;
    }
    if (Array.isArray(frame)) {
      for (const raw of frame) {
        const parsed = AhpEnvelopeSchema.safeParse(raw);
        if (parsed.success) queue.push(parsed.data as AhpEnvelope);
      }
      if (queue.length > 0 && tickHandle === null) tickHandle = setTimer(tick, AHP_TICK_MS);
      return;
    }
    const handshake = AhpHandshakeResponseSchema.safeParse(frame);
    if (!handshake.success) return;
    attempts = 0;
    setState((draft) => {
      draft.connectionId = handshake.data.connectionId;
      draft.status = 'connected';
      if (handshake.data.needsFullReload) {
        draft.lastServerSeq = handshake.data.currentServerSeq;
      }
    });

    if (handshake.data.needsFullReload) notify((l) => l.fullReload?.());
  };

  const scheduleReconnect = (): void => {
    if (!wanted || disposed || reconnectHandle !== null) return;
    const delay = Math.min(reconnectMaxMs, reconnectBaseMs * 2 ** attempts);
    attempts += 1;
    reconnectHandle = setTimer(() => {
      reconnectHandle = null;
      void open();
    }, delay);
  };

  const onStatus = (payload: unknown): void => {
    if (disposed || payload !== false) return;
    setState((draft) => {
      draft.status = 'disconnected';
    });
    scheduleReconnect();
  };

  const ensureListening = (): Promise<void> => {
    listening ??= Promise.all([
      port.listen(AHP_FRAMES_EVENT, onFrame),
      port.listen(AHP_STATUS_EVENT, onStatus),
    ]).then((handles) => {
      unlisten = handles;
    });
    return listening;
  };

  const open = async (): Promise<void> => {
    if (!wanted || disposed) return;
    setState((draft) => {
      draft.status = 'connecting';
    });
    try {
      await ensureListening();
      // A fresh connection per attempt: the host accepts exactly one handshake per connection.
      await port.invoke('ahp_disconnect');
      await port.invoke('ahp_connect');
      setState((draft) => {
        draft.status = 'replaying';
      });
      await port.invoke('ahp_send', {
        line: JSON.stringify({
          clientType: 'tauri-desktop',
          clientId,
          lastServerSeq: state.lastServerSeq,
        }),
      });
    } catch {
      if (disposed) return;
      setState((draft) => {
        draft.status = 'disconnected';
      });
      scheduleReconnect();
    }
  };

  const isLive = (): boolean => state.status === 'connected';

  return {
    state,
    isLive,
    async connect() {
      wanted = true;
      attempts = 0;
      await open();
    },
    async disconnect() {
      wanted = false;
      if (reconnectHandle !== null) clearTimer(reconnectHandle);
      reconnectHandle = null;
      setState((draft) => {
        draft.status = 'idle';
      });
      await port.invoke('ahp_disconnect').catch(() => undefined);
    },
    async dispatch(input, hooks = {}) {
      if (!isLive()) return { status: 'not_connected' };
      const clientActionId = uuid();
      const parsed = AhpClientActionSchema.safeParse({ ...input, clientActionId });
      if (!parsed.success) return { status: 'invalid' };
      hooks.apply?.();
      const result = new Promise<AhpDispatchResult>((resolve) => {
        const watchdog = setTimer(() => settle(clientActionId, { status: 'timeout' }), watchdogMs);
        pending.set(clientActionId, { resolve, rollback: hooks.rollback, watchdog });
        setState((draft) => {
          draft.pendingCount = pending.size;
        });
      });
      try {
        await port.invoke('ahp_send', { line: JSON.stringify(parsed.data) });
      } catch {
        settle(clientActionId, { status: 'not_connected' });
      }
      return result;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      listeners.clear();
      wanted = false;
      if (tickHandle !== null) clearTimer(tickHandle);
      if (reconnectHandle !== null) clearTimer(reconnectHandle);
      for (const stop of unlisten) stop();
      for (const id of [...pending.keys()]) settle(id, { status: 'not_connected' });
    },
  };
}

/** The view for one thread, or an empty one. */
export function ahpThreadView(state: AhpClientState, threadId: string | null): AhpThreadView {
  return (threadId && state.threads[threadId]) || EMPTY_THREAD;
}
