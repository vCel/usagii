import net from 'node:net';
import {
  decodePreviewBrokerMessage,
  encodePreviewBrokerMessage,
  PREVIEW_BROKER_VERSION,
  type PreviewBrokerErrorCode,
  type PreviewBrokerMessage,
} from '@usagii/shared';

export class BrokerClientError extends Error {
  readonly code: PreviewBrokerErrorCode;

  constructor(code: PreviewBrokerErrorCode, message: string) {
    super(message);
    this.name = 'BrokerClientError';
    this.code = code;
  }
}

export interface BrokerLineTransport {
  connect(): Promise<void>;
  sendLine(line: string): Promise<void>;
  onLine(handler: (line: string) => void): () => void;
  onClose(handler: () => void): () => void;
  close(): Promise<void>;
}

/** Creates an NDJSON Windows named-pipe transport to the Rust preview CDP broker. */
export function createNamedPipeBrokerTransport(pipeName: string): BrokerLineTransport {
  let socket: net.Socket | null = null;
  let buffer = '';
  const lineHandlers = new Set<(line: string) => void>();
  const closeHandlers = new Set<() => void>();

  const emitClose = (): void => {
    for (const handler of [...closeHandlers]) {
      handler();
    }
  };

  return {
    connect(): Promise<void> {
      if (socket && !socket.destroyed) {
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const client = net.createConnection(pipeName);
        const onError = (err: Error): void => {
          client.off('connect', onConnect);
          reject(new BrokerClientError('disconnected', err.message));
        };
        const onConnect = (): void => {
          client.off('error', onError);
          socket = client;
          client.on('data', (chunk) => {
            buffer += chunk.toString('utf8');
            let idx = buffer.indexOf('\n');
            while (idx !== -1) {
              const line = buffer.slice(0, idx).trim();
              buffer = buffer.slice(idx + 1);
              if (line.length > 0) {
                for (const handler of [...lineHandlers]) {
                  handler(line);
                }
              }
              idx = buffer.indexOf('\n');
            }
          });
          client.on('close', () => {
            socket = null;
            emitClose();
          });
          client.on('error', () => {
            socket = null;
            emitClose();
          });
          resolve();
        };
        client.once('error', onError);
        client.once('connect', onConnect);
      });
    },
    async sendLine(line: string): Promise<void> {
      if (!socket || socket.destroyed || !socket.writable) {
        throw new BrokerClientError('disconnected', 'broker named pipe is not connected');
      }
      await new Promise<void>((resolve, reject) => {
        socket?.write(`${line}\n`, (err) => {
          if (err) {
            reject(new BrokerClientError('disconnected', err.message));
          } else {
            resolve();
          }
        });
      });
    },
    onLine(handler) {
      lineHandlers.add(handler);
      return () => lineHandlers.delete(handler);
    },
    onClose(handler) {
      closeHandlers.add(handler);
      return () => closeHandlers.delete(handler);
    },
    async close(): Promise<void> {
      const active = socket;
      socket = null;
      if (active && !active.destroyed) {
        active.end();
        active.destroy();
      }
    },
  };
}

export interface BrokerClientOptions {
  readonly transport: BrokerLineTransport;
  readonly targetId: string;
  readonly sessionHandle: string;
  readonly attachNonce: string;
  readonly requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (msg: PreviewBrokerMessage) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Authenticated NDJSON client talking exclusively to Rust's isolated WebView2 CDP broker.
 */
export class BrokerClient {
  private readonly transport: BrokerLineTransport;
  private readonly targetId: string;
  private readonly sessionHandle: string;
  private readonly attachNonce: string;
  private readonly requestTimeoutMs: number;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly eventListeners = new Set<
    (event: { method: string; params: Record<string, unknown> }) => void
  >();
  private attached = false;
  private reqCounter = 0;
  private subscribed = false;

  constructor(options: BrokerClientOptions) {
    this.transport = options.transport;
    this.targetId = options.targetId;
    this.sessionHandle = options.sessionHandle;
    this.attachNonce = options.attachNonce;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
  }

  isAttached(): boolean {
    return this.attached;
  }

  onEvent(
    handler: (event: { method: string; params: Record<string, unknown> }) => void,
  ): () => void {
    this.eventListeners.add(handler);
    return () => this.eventListeners.delete(handler);
  }

  async attach(): Promise<{ targetId: string; sessionHandle: string; isolationVerdict: 'proven' }> {
    this.ensureSubscribed();
    await this.transport.connect();
    const reply = await this.sendAndWait({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('att'),
      type: 'broker.attach',
      payload: {
        targetId: this.targetId,
        sessionHandle: this.sessionHandle,
        attachNonce: this.attachNonce,
      },
    });
    if (reply.type !== 'broker.attach.ack') {
      throw new BrokerClientError('malformed', 'unexpected attach reply type');
    }
    this.attached = true;
    return reply.payload;
  }

  async callCdp<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    if (!this.attached) {
      throw new BrokerClientError('disconnected', 'broker client is not attached');
    }
    const reply = await this.sendAndWait({
      v: PREVIEW_BROKER_VERSION,
      id: this.nextId('cdp'),
      type: 'broker.cdp.call',
      payload: {
        targetId: this.targetId,
        sessionHandle: this.sessionHandle,
        method,
        paramsJson: JSON.stringify(params),
      },
    });
    if (reply.type !== 'broker.cdp.result') {
      throw new BrokerClientError('malformed', 'unexpected cdp reply type');
    }
    return JSON.parse(reply.payload.resultJson) as T;
  }

  async detach(): Promise<void> {
    if (!this.attached) {
      return;
    }
    try {
      await this.sendAndWait({
        v: PREVIEW_BROKER_VERSION,
        id: this.nextId('det'),
        type: 'broker.detach',
        payload: {
          targetId: this.targetId,
          sessionHandle: this.sessionHandle,
        },
      });
    } finally {
      this.attached = false;
    }
  }

  async close(): Promise<void> {
    this.failAllPending(new BrokerClientError('disconnected', 'broker client closed'));
    this.attached = false;
    await this.transport.close();
  }

  private ensureSubscribed(): void {
    if (this.subscribed) {
      return;
    }
    this.subscribed = true;
    this.transport.onLine((line) => this.handleIncomingLine(line));
    this.transport.onClose(() => {
      this.attached = false;
      this.failAllPending(new BrokerClientError('disconnected', 'broker connection closed'));
    });
  }

  private handleIncomingLine(line: string): void {
    let msg: PreviewBrokerMessage;
    try {
      msg = decodePreviewBrokerMessage(line);
    } catch {
      return;
    }
    if (msg.type === 'broker.cdp.event') {
      const params = JSON.parse(msg.payload.paramsJson) as Record<string, unknown>;
      for (const listener of [...this.eventListeners]) {
        listener({ method: msg.payload.method, params });
      }
      return;
    }
    const waiter = this.pending.get(msg.id);
    if (!waiter) {
      return;
    }
    this.pending.delete(msg.id);
    clearTimeout(waiter.timer);
    if (msg.type === 'broker.error') {
      waiter.reject(new BrokerClientError(msg.payload.code, msg.payload.message));
      return;
    }
    waiter.resolve(msg);
  }

  private sendAndWait(msg: PreviewBrokerMessage): Promise<PreviewBrokerMessage> {
    const encoded = encodePreviewBrokerMessage(msg);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(msg.id);
        reject(new BrokerClientError('disconnected', 'broker request timed out'));
      }, this.requestTimeoutMs);
      this.pending.set(msg.id, { resolve, reject, timer });
      void this.transport.sendLine(encoded).catch((err) => {
        const entry = this.pending.get(msg.id);
        if (entry) {
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          entry.reject(
            err instanceof BrokerClientError
              ? err
              : new BrokerClientError('disconnected', 'send failed'),
          );
        }
      });
    });
  }

  private failAllPending(err: BrokerClientError): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private nextId(prefix: string): string {
    this.reqCounter += 1;
    return `${prefix}-${this.reqCounter}`;
  }
}
