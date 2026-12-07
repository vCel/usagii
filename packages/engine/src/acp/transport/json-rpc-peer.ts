/**
 * Adapted from Stably AI Orca (`stablyai/orca`, MIT License):
 * `src/main/acp/transport/acp-json-rpc-peer.ts`, `acp-incoming-requests.ts`,
 * `acp-write-queue.ts`, `acp-peer-reply.ts`, and `acp-oversized-lines.ts`.
 */

import type { Readable, Writable } from 'node:stream';
import { z } from 'zod';
import {
  AcpAgentError,
  AcpConnectionClosedError,
  AcpFrameTooLargeError,
  AcpInvalidResponseError,
  AcpRpcError,
  AcpTimeoutError,
} from './errors';
import {
  ACP_MAX_AGGREGATE_BYTES,
  type AcpJsonRpcMessage,
  acpRpcEnvelopeSchema,
  classifyJsonRpcPrefix,
  createIncrementalNdjsonFramer,
  encodeNdjson,
  type NdjsonFramer,
  resolveMaxLineBytes,
} from './ndjson-framer';

export interface AcpPeerOptions {
  /** Per-line NDJSON cap (default 8 MiB, clamped to 31 MiB); usually the dialect's `maxLineBytes`. */
  readonly maxLineBytes?: number;
  readonly maxAggregateBytes?: number;
  readonly maxQueuedWriteBytes?: number;
  readonly maxPendingRequests?: number;
  readonly maxIncomingRequests?: number;
  readonly requestTimeoutMs?: number | null;
  readonly closeOnInputEnd?: boolean;
}

export interface AcpRequestContext {
  readonly id: string | number | null;
  readonly signal: AbortSignal;
}

export interface AcpRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number | null;
  /**
   * Inactivity timeout, reset only for this request: by `touchRequest(id)` or by
   * `touchIdleKey(key)` for the request's `idleKey`.
   */
  readonly idleTimeoutMs?: number | null;
  /**
   * Groups the request for `touchIdleKey`. Defaults to `params.sessionId` when it is a string, so a
   * `session/update` for session S keeps only S's in-flight requests alive.
   */
  readonly idleKey?: string;
}

function defaultIdleKey(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null) return undefined;
  const sessionId = (params as Record<string, unknown>).sessionId;
  return typeof sessionId === 'string' && sessionId.length > 0 ? sessionId : undefined;
}

export interface AcpPeerHandlers {
  readonly onRequest?: (method: string, params: unknown, context: AcpRequestContext) => unknown;
  readonly onNotification?: (method: string, params: unknown) => void;
  readonly onDiagnostic?: (message: string) => void;
  readonly onOtherLine?: (line: string, cut?: boolean) => void;
  readonly onClose?: (error: Error) => void;
}

interface PendingCall {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly idleTimeoutMs?: number;
  readonly idleKey?: string;
  timer?: ReturnType<typeof setTimeout>;
  idleTimer?: ReturnType<typeof setTimeout>;
  cleanupSignal?: () => void;
}

interface OpenIncoming {
  readonly controller: AbortController;
  closed: boolean;
  cancelled: boolean;
}

const errorBodySchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});

const cancelSchema = z.looseObject({
  requestId: z.union([z.string(), z.number()]),
});

const unreadableReplyIdSchema = z.object({
  id: z.number(),
  method: z.undefined().optional(),
});

/**
 * @primitive AcpJsonRpcPeer
 * @invariants
 * - Every pending request owns its own `timeoutMs` and `idleTimeoutMs` timers; idle touches are
 *   keyed by request id or `idleKey` (default `params.sessionId`), never by method.
 * - Per-line cap from `resolveMaxLineBytes` (default 8 MiB); oversized replies reject only their
 *   request, oversized notifications are dropped with a diagnostic.
 * - Never echoes raw frames in errors; close rejects every pending request exactly once.
 * @consumers `AcpAdapter`, `acp-transport.test.ts`, `acp-transport.integration.test.ts`, `acp-transport-hardening.test.ts`
 */
export class AcpJsonRpcPeer {
  private readonly maxLineBytes: number;
  private readonly maxAggregateBytes: number;
  private readonly maxQueuedWriteBytes: number;
  private readonly maxPendingRequests: number;
  private readonly maxIncomingRequests: number;
  private readonly defaultTimeoutMs: number | null;
  private readonly closeOnInputEnd: boolean;

  private readonly pending = new Map<number, PendingCall>();
  /** idleKey (normally an ACP sessionId) -> ids of pending requests that carry an idle timer. */
  private readonly idleKeyIndex = new Map<string, Set<number>>();
  private readonly openIncoming = new Map<string | number | null, OpenIncoming>();
  private readonly framer: NdjsonFramer;
  private nextId = 1;
  private queuedWriteBytes = 0;
  private terminalError: Error | undefined;
  private drainingNotifications = false;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly handlers: AcpPeerHandlers = {},
    options: AcpPeerOptions = {},
  ) {
    this.maxLineBytes = resolveMaxLineBytes(options.maxLineBytes);
    this.maxAggregateBytes = options.maxAggregateBytes ?? ACP_MAX_AGGREGATE_BYTES;
    this.maxQueuedWriteBytes = options.maxQueuedWriteBytes ?? 2 * this.maxLineBytes;
    this.maxPendingRequests = options.maxPendingRequests ?? 128;
    this.maxIncomingRequests = options.maxIncomingRequests ?? 128;
    this.defaultTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.closeOnInputEnd = options.closeOnInputEnd ?? true;

    this.framer = createIncrementalNdjsonFramer(
      (record) => this.dispatch(record),
      (rejected) => {
        if (rejected.kind === 'line-too-long') {
          this.handlers.onOtherLine?.(rejected.prefix, true);
          this.handleOversizedLine(rejected.observedBytes, rejected.maxLineBytes, rejected.prefix);
        } else if (rejected.kind === 'aggregate-overflow') {
          this.close(
            new AcpFrameTooLargeError(null, rejected.observedBytes, rejected.maxAggregateBytes),
          );
        } else {
          this.diagnose('Ignored ACP line: invalid-json');
        }
      },
      { maxLineBytes: this.maxLineBytes, maxAggregateBytes: this.maxAggregateBytes },
    );

    this.input.on('data', this.onData);
    this.input.on('end', this.onInputEnd);
    this.input.on('close', this.onInputEnd);
    this.input.on('error', this.onStreamError);
    this.output.on('error', this.onStreamError);
  }

  request<T = unknown>(
    method: string,
    params?: unknown,
    options: AcpRequestOptions = {},
  ): Promise<T> {
    if (this.terminalError) {
      return Promise.reject(this.terminalError);
    }
    if (this.pending.size >= this.maxPendingRequests) {
      return Promise.reject(new AcpRpcError(-32603, 'ACP pending request capacity exceeded'));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new AcpConnectionClosedError('ACP request aborted'));
    }

    const id = this.nextId;
    this.nextId += 1;

    return new Promise<T>((resolve, reject) => {
      const idleTimeoutMs =
        options.idleTimeoutMs !== undefined &&
        options.idleTimeoutMs !== null &&
        options.idleTimeoutMs > 0
          ? options.idleTimeoutMs
          : undefined;
      const idleKey =
        idleTimeoutMs !== undefined ? (options.idleKey ?? defaultIdleKey(params)) : undefined;
      const entry: PendingCall = {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        ...(idleTimeoutMs !== undefined ? { idleTimeoutMs } : {}),
        ...(idleKey !== undefined ? { idleKey } : {}),
      };
      const timeoutMs = options.timeoutMs === undefined ? this.defaultTimeoutMs : options.timeoutMs;
      if (timeoutMs !== null && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.rejectPending(id, () => new AcpTimeoutError(method, timeoutMs));
        }, timeoutMs);
      }
      if (idleTimeoutMs !== undefined) {
        entry.idleTimer = setTimeout(() => {
          this.rejectPending(id, () => new AcpTimeoutError(method, idleTimeoutMs));
        }, idleTimeoutMs);
      }
      if (options.signal) {
        const onAbort = (): void => {
          this.rejectPending(id, () => new AcpConnectionClosedError('ACP request aborted'));
        };
        options.signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanupSignal = () => options.signal?.removeEventListener('abort', onAbort);
      }

      this.pending.set(id, entry);
      if (idleKey !== undefined) {
        let ids = this.idleKeyIndex.get(idleKey);
        if (!ids) {
          ids = new Set();
          this.idleKeyIndex.set(idleKey, ids);
        }
        ids.add(id);
      }
      this.send({ jsonrpc: '2.0', id, method, params }).catch((err: unknown) => {
        this.rejectPending(id, () =>
          err instanceof Error ? err : new AcpConnectionClosedError('ACP write failed'),
        );
      });
    });
  }

  notify(method: string, params?: unknown): Promise<void> {
    return this.send({ jsonrpc: '2.0', method, params });
  }

  /**
   * Resets the idle timer of one pending request. Returns false when the id is unknown, already
   * settled, or has no idle timeout. The overall `timeoutMs` deadline is never extended.
   */
  touchRequest(id: number): boolean {
    const entry = this.pending.get(id);
    if (!entry || entry.idleTimeoutMs === undefined) return false;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    const idleMs = entry.idleTimeoutMs;
    const method = entry.method;
    entry.idleTimer = setTimeout(() => {
      this.rejectPending(id, () => new AcpTimeoutError(method, idleMs));
    }, idleMs);
    return true;
  }

  /**
   * Resets idle timers only for pending requests registered under `key` (by default the request's
   * `params.sessionId`). Returns how many requests were touched; unrelated calls are left alone.
   */
  touchIdleKey(key: string): number {
    const ids = this.idleKeyIndex.get(key);
    if (!ids) return 0;
    let touched = 0;
    for (const id of [...ids]) {
      if (this.touchRequest(id)) touched += 1;
    }
    return touched;
  }

  /** Clears timers and the idle-key index entry for a request leaving `pending`. */
  private retire(id: number, entry: PendingCall): void {
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.cleanupSignal?.();
    if (entry.idleKey !== undefined) {
      const ids = this.idleKeyIndex.get(entry.idleKey);
      ids?.delete(id);
      if (ids && ids.size === 0) this.idleKeyIndex.delete(entry.idleKey);
    }
  }

  cancelIncomingRequests(): void {
    for (const req of this.openIncoming.values()) {
      req.cancelled = true;
      req.closed = true;
      req.controller.abort(new AcpConnectionClosedError('ACP incoming requests cancelled'));
    }
  }

  drainNotifications(error: Error = new AcpConnectionClosedError()): void {
    this.shutdown(error, true);
  }

  close(error: Error = new AcpConnectionClosedError()): void {
    this.shutdown(error, false);
  }

  private shutdown(error: Error, drainNotifications: boolean): void {
    if (this.terminalError && (!this.drainingNotifications || drainNotifications)) {
      return;
    }
    this.drainingNotifications = drainNotifications;
    if (!drainNotifications) {
      this.input.removeListener('data', this.onData);
      this.input.removeListener('end', this.onInputEnd);
      this.input.removeListener('close', this.onInputEnd);
      this.input.removeListener('error', this.onStreamError);
      this.output.removeListener('error', this.onStreamError);
      this.framer.reset();
    }
    if (this.terminalError) {
      return;
    }
    this.terminalError = error;

    for (const [id, call] of [...this.pending]) {
      this.retire(id, call);
      call.reject(error);
    }
    this.pending.clear();
    this.idleKeyIndex.clear();

    for (const req of this.openIncoming.values()) {
      req.closed = true;
      req.controller.abort(error);
    }
    this.openIncoming.clear();

    try {
      this.handlers.onClose?.(error);
    } catch {
      this.diagnose('ACP onClose handler failed');
    }
  }

  private readonly onData = (chunk: Buffer | Uint8Array | string): void => {
    try {
      this.framer.feed(chunk);
    } catch (err) {
      this.close(err instanceof Error ? err : new AcpConnectionClosedError());
    }
  };

  private readonly onInputEnd = (): void => {
    const tail = this.framer.takeTail();
    if (tail.trim().length > 0) {
      this.handlers.onOtherLine?.(tail);
    }
    if (this.closeOnInputEnd) {
      this.close(new AcpConnectionClosedError());
    }
  };

  private readonly onStreamError = (err: Error): void => {
    this.close(err);
  };

  private send(message: AcpJsonRpcMessage): Promise<void> {
    if (this.terminalError) {
      return Promise.reject(this.terminalError);
    }
    const line = encodeNdjson(message, this.maxLineBytes);
    const bytes = Buffer.byteLength(line, 'utf8');
    if (this.queuedWriteBytes + bytes > this.maxQueuedWriteBytes) {
      const err = new AcpFrameTooLargeError(
        'write-queue',
        this.queuedWriteBytes + bytes,
        this.maxQueuedWriteBytes,
      );
      this.close(err);
      return Promise.reject(err);
    }
    if (!this.output.writable) {
      const err = new AcpConnectionClosedError('ACP output is not writable');
      this.close(err);
      return Promise.reject(err);
    }

    this.queuedWriteBytes += bytes;
    return new Promise<void>((resolve, reject) => {
      const written = this.output.write(line, 'utf8', (err) => {
        this.queuedWriteBytes = Math.max(0, this.queuedWriteBytes - bytes);
        if (err) {
          this.close(err);
          reject(err);
        } else {
          resolve();
        }
      });
      if (!written && !this.output.writable) {
        this.queuedWriteBytes = Math.max(0, this.queuedWriteBytes - bytes);
        reject(new AcpConnectionClosedError('ACP output closed during write'));
      }
    });
  }

  private rejectPending(id: number, buildError: (method: string) => Error): void {
    const entry = this.pending.get(id);
    if (!entry) return;
    this.retire(id, entry);
    entry.reject(buildError(entry.method));
  }

  private handleOversizedLine(observedBytes: number, maxLineBytes: number, prefix: string): void {
    const cls = classifyJsonRpcPrefix(prefix);
    this.diagnose(`Ignored ACP line: line-too-long (${cls.kind})`);
    if (cls.kind === 'server-request') {
      void this.send({
        jsonrpc: '2.0',
        id: cls.id,
        error: {
          code: -32600,
          message: `ACP request exceeds ${maxLineBytes} byte limit`,
        },
      }).catch(() => undefined);
    } else if (cls.kind === 'response') {
      this.rejectPending(
        cls.id,
        (method) => new AcpFrameTooLargeError(method, observedBytes, maxLineBytes),
      );
    } else if (cls.kind === 'response-unknown') {
      this.close(new AcpFrameTooLargeError(null, observedBytes, maxLineBytes));
    }
  }

  private dispatch(record: unknown): void {
    if (this.terminalError && !this.drainingNotifications) {
      return;
    }
    const parsed = acpRpcEnvelopeSchema.safeParse(record);
    if (!parsed.success) {
      this.diagnose('Ignored invalid ACP JSON-RPC envelope');
      const replyId = unreadableReplyIdSchema.safeParse(record);
      if (replyId.success) {
        this.rejectPending(replyId.data.id, () => new AcpInvalidResponseError());
      }
      return;
    }

    const frame = parsed.data;
    if (this.drainingNotifications && (frame.id !== undefined || frame.method === undefined)) {
      return;
    }

    if (frame.method !== undefined) {
      if ('result' in frame || 'error' in frame) {
        this.diagnose('Ignored invalid ACP request');
        return;
      }
      if (frame.id !== undefined) {
        this.handleIncomingRequest(frame.id, frame.method, frame.params);
        return;
      }
      if (frame.method === '$/cancel_request') {
        const parsedCancel = cancelSchema.safeParse(frame.params);
        if (parsedCancel.success) {
          const req = this.openIncoming.get(parsedCancel.data.requestId);
          if (req) {
            req.cancelled = true;
            req.controller.abort(new AcpRpcError(-32800, 'Request cancelled'));
          }
        }
        return;
      }
      try {
        this.handlers.onNotification?.(frame.method, frame.params);
      } catch {
        this.diagnose('ACP notification handler failed');
      }
      return;
    }

    const hasResult = 'result' in frame;
    const hasError = 'error' in frame;
    if (hasResult === hasError) {
      this.diagnose('Ignored invalid ACP response');
      if (typeof frame.id === 'number') {
        this.rejectPending(frame.id, () => new AcpInvalidResponseError());
      }
      return;
    }
    if (typeof frame.id !== 'number') {
      return;
    }
    const entry = this.pending.get(frame.id);
    if (!entry) {
      this.diagnose('Ignored unsolicited ACP response');
      return;
    }
    this.retire(frame.id, entry);

    if (hasError) {
      const parsedErr = errorBodySchema.safeParse(frame.error);
      if (!parsedErr.success) {
        entry.reject(new AcpInvalidResponseError('Invalid ACP error response'));
      } else {
        entry.reject(
          new AcpAgentError(parsedErr.data.code, parsedErr.data.message, parsedErr.data.data),
        );
      }
    } else {
      entry.resolve(frame.result);
    }
  }

  private handleIncomingRequest(id: string | number | null, method: string, params: unknown): void {
    if (this.openIncoming.has(id)) {
      this.diagnose('Ignored duplicate ACP incoming request id');
      return;
    }
    if (this.openIncoming.size >= this.maxIncomingRequests) {
      void this.send({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: 'ACP incoming request capacity exceeded' },
      }).catch(() => undefined);
      return;
    }

    const controller = new AbortController();
    const open: OpenIncoming = { controller, closed: false, cancelled: false };
    this.openIncoming.set(id, open);

    const retire = (): void => {
      if (this.openIncoming.get(id) === open) {
        this.openIncoming.delete(id);
      }
    };

    Promise.resolve()
      .then(() => {
        if (!this.handlers.onRequest) {
          throw new AcpRpcError(-32601, `Unknown ACP client method: ${method}`);
        }
        return this.handlers.onRequest(method, params, { id, signal: controller.signal });
      })
      .then(async (result) => {
        if (open.closed) return;
        retire();
        await this.send({ jsonrpc: '2.0', id, result: result ?? null });
      })
      .catch(async (err: unknown) => {
        if (open.closed) return;
        retire();
        const rpcErr = open.cancelled
          ? new AcpRpcError(-32800, 'Request cancelled')
          : err instanceof AcpRpcError
            ? err
            : new AcpRpcError(-32603, 'ACP client handler failed');
        await this.send({
          jsonrpc: '2.0',
          id,
          error: { code: rpcErr.code, message: rpcErr.message },
        }).catch(() => undefined);
      })
      .finally(() => {
        retire();
      });
  }

  private diagnose(message: string): void {
    try {
      this.handlers.onDiagnostic?.(message);
    } catch {
      // Diagnostic sinks must not break transport framing.
    }
  }
}
