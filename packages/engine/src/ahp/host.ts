import {
  AHP_ERROR_CODES,
  AHP_ERROR_REASONS,
  type AhpClientAction,
  AhpClientActionSchema,
  type AhpEnvelope,
  type AhpErrorCode,
  AhpHandshakeRequestSchema,
  type AhpHandshakeResponse,
} from '@usagii/shared';
import type { AhpEventDraft, SequenceLedger } from './ledger';

/** Transport-neutral connection (named pipe, local socket or WebSocket adapter). */
export interface AhpTransportSocket {
  readonly id: string;
  send(data: string): void;
  close(): void;
}

/** What an action handler (the Phase 4 arbitrator) decided. */
export type AhpActionOutcome =
  | { status: 'ok'; events: readonly AhpEventDraft[] }
  | { status: 'rejected'; errorCode: AhpErrorCode };

export interface AhpActionContext {
  connectionId: string;
}

/**
 * Decides an action. A synchronous result is applied in the same call (the urgent abort path);
 * a Promise is applied when it settles. Claims (mutexes) must be taken synchronously.
 */
export interface AhpActionHandler {
  handle(
    action: AhpClientAction,
    context: AhpActionContext,
  ): AhpActionOutcome | Promise<AhpActionOutcome>;
}

export interface AhpHostScheduler {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface AhpHostOptions {
  scheduler?: AhpHostScheduler;
  /** Live broadcast batch window; default 16 ms. */
  batchMs?: number;
}

export interface AhpBroadcastOptions {
  /** Flush synchronously, bypassing the batch window (aborts, control frames). */
  urgent?: boolean;
}

export const AHP_MAX_INBOUND_FRAME_CHARS = 262_144;
const MAX_SOCKET_ID_LENGTH = 64;
const URGENT_ACTIONS: ReadonlySet<AhpClientAction['type']> = new Set(['abort_turn']);

const defaultScheduler: AhpHostScheduler = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface Connection {
  socket: AhpTransportSocket;
  ready: boolean;
  /** Highest sequence this connection has been sent (replay or live). */
  delivered: bigint;
}

interface PendingFrame {
  seq: bigint;
  envelope: AhpEnvelope;
}

function reasonFor(code: AhpErrorCode): (typeof AHP_ERROR_REASONS)[number] {
  return AHP_ERROR_REASONS[AHP_ERROR_CODES.indexOf(code)] as (typeof AHP_ERROR_REASONS)[number];
}

function isValidOutcome(outcome: unknown): outcome is AhpActionOutcome {
  if (typeof outcome !== 'object' || outcome === null) return false;
  const o = outcome as { status?: unknown; events?: unknown; errorCode?: unknown };
  if (o.status === 'rejected') {
    return AHP_ERROR_CODES.includes(o.errorCode as AhpErrorCode);
  }
  if (o.status !== 'ok' || !Array.isArray(o.events)) return false;
  // The host owns ACK attachment; handlers may not forge acknowledgments.
  return o.events.every((e) => typeof e === 'object' && e !== null && !('ack' in e));
}

/**
 * @primitive AhpHost — upstream AHP connection manager (`packages/engine/src/ahp/host.ts`,
 * engine service layer), one instance per host session, bound to that session's
 * `SequenceLedger`.
 * @invariants
 * - Transport neutral: speaks only through `AhpTransportSocket` (`id`, `send`, `close`).
 * - The first inbound frame must be a bare `AhpHandshakeRequest`; later frames must be
 *   `AhpClientAction`s. Malformed, oversize, out-of-order or unknown frames close the
 *   connection; nothing is echoed back.
 * - Handshake replies with a bare `AhpHandshakeResponse`, then sends the missed-event replay
 *   as one array frame, then joins live broadcast in the same synchronous step. Each
 *   connection tracks its delivered sequence, so replay and live frames never drop or repeat.
 *   Too-old cursors get `needsFullReload: true` and then follow live frames.
 * - Every outbound event is durably recorded in the ledger before it is sent. Live frames are
 *   batched into one JSON array per connection every `batchMs` (16 ms); urgent frames
 *   (`abort_turn`, `broadcast(..., { urgent: true })`) flush synchronously, after any pending
 *   frames, preserving order.
 * - The host attaches ACKs: an accepted action's `ok` ACK rides its last event (or a bare
 *   `action.result` when it emits none); rejections, invalid handler outcomes and handler
 *   exceptions become sequenced `action.result` frames with a rejected ACK carrying only the
 *   closed error code and its fixed reason. ACKs are broadcast to every connection.
 * - A connection whose `send` throws, whose handshake replay fails, or whose action outcome
 *   cannot be recorded is dropped without disconnecting other clients. Failed action reporting
 *   is not retried or replaced with a rejection, since handler side effects may already exist.
 * - Handlers may answer synchronously (applied in the same call — the urgent abort path) or with
 *   a Promise (applied when it settles; rejections become `INTERNAL_ERROR`). After `dispose`,
 *   late decisions and broadcasts are ignored.
 * @consumers Phase 4 `ActionArbitrator` (as `AhpActionHandler`); future named-pipe and
 *   WebSocket transport adapters; packages/engine/test/ahp/host.test.ts.
 */
export class AhpHost {
  private readonly connections = new Map<string, Connection>();
  private readonly scheduler: AhpHostScheduler;
  private readonly batchMs: number;
  private pending: PendingFrame[] = [];
  private timer: unknown = null;
  private inflight = 0;
  private disposed = false;

  constructor(
    private readonly ledger: SequenceLedger,
    private readonly handler: AhpActionHandler,
    options: AhpHostOptions = {},
  ) {
    this.scheduler = options.scheduler ?? defaultScheduler;
    this.batchMs = options.batchMs ?? 16;
  }

  handleConnect(socket: AhpTransportSocket): void {
    const id = socket.id;
    if (
      typeof id !== 'string' ||
      id.trim().length === 0 ||
      id.length > MAX_SOCKET_ID_LENGTH ||
      this.connections.has(id)
    ) {
      throw new Error('invalid or duplicate AHP socket id');
    }
    this.connections.set(id, { socket, ready: false, delivered: 0n });
  }

  handleDisconnect(socketId: string): void {
    this.connections.delete(socketId);
  }

  /** Feeds one inbound text frame from a transport. Never throws for client mistakes. */
  handleMessage(socketId: string, data: string): void {
    const connection = this.connections.get(socketId);
    if (!connection) return;
    if (typeof data !== 'string' || data.length > AHP_MAX_INBOUND_FRAME_CHARS) {
      this.drop(connection);
      return;
    }
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch {
      this.drop(connection);
      return;
    }
    if (!connection.ready) {
      this.handshake(connection, frame);
      return;
    }
    const parsed = AhpClientActionSchema.safeParse(frame);
    if (!parsed.success) {
      this.drop(connection);
      return;
    }
    this.dispatch(connection, parsed.data);
  }

  /** Records engine-originated events and schedules (or, if urgent, performs) delivery. */
  broadcast(drafts: readonly AhpEventDraft[], options: AhpBroadcastOptions = {}): AhpEnvelope[] {
    if (this.disposed) return [];
    const frames = this.ledger.recordBatch(drafts);
    for (const envelope of frames) {
      this.pending.push({ seq: BigInt(envelope.serverSeq), envelope });
    }
    if (options.urgent) this.flush();
    else if (frames.length > 0 && this.timer === null) {
      this.timer = this.scheduler.set(() => {
        this.timer = null;
        this.flush();
      }, this.batchMs);
    }
    return frames;
  }

  /** Delivers pending frames, stops the batch timer and closes every connection. */
  dispose(): void {
    this.disposed = true;
    this.flush();
    for (const connection of [...this.connections.values()]) this.drop(connection);
  }

  private handshake(connection: Connection, frame: unknown): void {
    const parsed = AhpHandshakeRequestSchema.safeParse(frame);
    if (!parsed.success) {
      this.drop(connection);
      return;
    }
    try {
      const replay = this.ledger.getMissedEvents(parsed.data.lastServerSeq ?? '0');
      const response: AhpHandshakeResponse = {
        connectionId: connection.socket.id,
        currentServerSeq: replay.currentServerSeq,
        oldestRetainedSeq: replay.oldestRetainedSeq,
        needsFullReload: replay.needsFullReload,
      };
      connection.socket.send(JSON.stringify(response));
      if (!replay.needsFullReload && replay.events.length > 0) {
        connection.socket.send(JSON.stringify(replay.events));
      }
      connection.delivered = BigInt(replay.currentServerSeq);
      connection.ready = true;
    } catch {
      this.drop(connection);
    }
  }

  private dispatch(connection: Connection, action: AhpClientAction): void {
    const urgent = URGENT_ACTIONS.has(action.type);
    let outcome: unknown;
    try {
      outcome = this.handler.handle(action, { connectionId: connection.socket.id });
    } catch {
      outcome = { status: 'rejected', errorCode: 'INTERNAL_ERROR' };
    }
    if (outcome instanceof Promise) {
      this.inflight++;
      outcome
        .then(
          (settled) => this.complete(connection, action, settled, urgent),
          () =>
            this.complete(
              connection,
              action,
              { status: 'rejected', errorCode: 'INTERNAL_ERROR' },
              urgent,
            ),
        )
        .finally(() => {
          this.inflight--;
        });
      return;
    }
    this.complete(connection, action, outcome, urgent);
  }

  /** Number of actions whose asynchronous decision has not settled yet. */
  get pendingActions(): number {
    return this.inflight;
  }

  private complete(
    connection: Connection,
    action: AhpClientAction,
    outcome: unknown,
    urgent: boolean,
  ): void {
    if (this.disposed) return;
    try {
      const decided: AhpActionOutcome = isValidOutcome(outcome)
        ? outcome
        : { status: 'rejected', errorCode: 'INTERNAL_ERROR' };
      const ack =
        decided.status === 'ok'
          ? { status: 'ok' as const, clientActionId: action.clientActionId }
          : {
              status: 'rejected' as const,
              clientActionId: action.clientActionId,
              errorCode: decided.errorCode,
              errorReason: reasonFor(decided.errorCode),
            };
      const events = decided.status === 'ok' ? [...decided.events] : [];
      if (events.length === 0) {
        events.push({ threadId: action.threadId, payload: { kind: 'action.result' }, ack });
      } else {
        events[events.length - 1] = { ...(events.at(-1) as AhpEventDraft), ack };
      }
      this.broadcast(events, { urgent });
    } catch {
      this.drop(connection);
    }
  }

  private flush(): void {
    if (this.timer !== null) {
      this.scheduler.clear(this.timer);
      this.timer = null;
    }
    if (this.pending.length === 0) return;
    const frames = this.pending;
    this.pending = [];
    for (const connection of [...this.connections.values()]) {
      if (!connection.ready) continue;
      const fresh = frames.filter((f) => f.seq > connection.delivered);
      if (fresh.length === 0) continue;
      try {
        connection.socket.send(JSON.stringify(fresh.map((f) => f.envelope)));
        connection.delivered = (fresh.at(-1) as PendingFrame).seq;
      } catch {
        this.drop(connection);
      }
    }
  }

  private drop(connection: Connection): void {
    if (this.connections.get(connection.socket.id) !== connection) return;
    this.connections.delete(connection.socket.id);
    try {
      connection.socket.close();
    } catch {
      // Already gone; nothing else to release.
    }
  }
}
