import net from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import { secureListeningPipe } from '../ipc/pipe-dacl';
import { AHP_MAX_INBOUND_FRAME_CHARS, type AhpHost, type AhpTransportSocket } from './host';

/** Independent endpoint suffix next to the v1 pipe: `\\.\pipe\usagii-<SID>-ahp-v1`. */
export const AHP_PIPE_SUFFIX = '-ahp-v1' as const;
/** A client whose unread output exceeds this is dropped; it reconnects with its cursor. */
export const AHP_MAX_PENDING_WRITE_BYTES = 8 * 1024 * 1024;

export interface AhpPipeTransportOptions {
  /** Full pipe path (the v1 pipe name plus `AHP_PIPE_SUFFIX`). */
  readonly pipeName: string;
  readonly host: AhpHost;
}

/**
 * @primitive AhpPipeTransport — newline-delimited JSON named-pipe adapter for `AhpHost`
 * (`packages/engine/src/ahp/pipe-transport.ts`, engine IPC layer).
 * @invariants
 * - Listens on its own endpoint (`<v1 pipe>-ahp-v1`); the v1 pipe, its message list and the Rust
 *   relay are untouched.
 * - Access control is the same as the v1 pipe: the per-user SID-scoped name plus the default
 *   Windows named-pipe DACL that libuv applies (full control: LocalSystem, Administrators, the
 *   creating user; read-only: Everyone/Anonymous). Like v1, there is no extra engine-side SID
 *   check. Because `AhpHost` sends nothing until it receives a handshake, a read-only (other
 *   user) handle can never write one and receives no frames.
 * - Input is decoded with a streaming UTF-8 decoder (multi-byte characters split across chunks
 *   stay intact); each line is one frame. A partial line longer than
 *   `AHP_MAX_INBOUND_FRAME_CHARS` closes the connection.
 * - Output: one JSON frame per line. A client with more than `AHP_MAX_PENDING_WRITE_BYTES`
 *   unread is treated as a failed send and dropped by the host.
 * @consumers `startAhpService` (`packages/engine/src/ahp/service.ts`);
 *   packages/engine/test/ahp/pipe-transport.test.ts.
 */
export class AhpPipeTransport {
  private readonly server: net.Server;
  private readonly sockets = new Set<net.Socket>();
  private counter = 0;
  private closed = false;

  constructor(private readonly options: AhpPipeTransportOptions) {
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  get pipeName(): string {
    return this.options.pipeName;
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off('error', onError);
        try {
          // Owner-only DACL before any frame is served; fail closed.
          secureListeningPipe(this.options.pipeName);
          resolve();
        } catch (error) {
          this.server.close();
          reject(error);
        }
      };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(this.options.pipeName);
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private handleConnection(socket: net.Socket): void {
    if (this.closed) {
      socket.destroy();
      return;
    }
    const { host } = this.options;
    const id = `ahp-${++this.counter}`;
    const port: AhpTransportSocket = {
      id,
      send: (data) => {
        if (socket.destroyed || !socket.writable) throw new Error('ahp socket closed');
        if (socket.writableLength > AHP_MAX_PENDING_WRITE_BYTES) {
          throw new Error('ahp client too slow');
        }
        socket.write(`${data}\n`);
      },
      close: () => {
        socket.destroy();
      },
    };
    this.sockets.add(socket);
    host.handleConnect(port);

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.trim().length > 0) host.handleMessage(id, line);
        if (socket.destroyed) return;
        newline = buffer.indexOf('\n');
      }
      if (buffer.length > AHP_MAX_INBOUND_FRAME_CHARS) socket.destroy();
    });
    socket.on('close', () => {
      this.sockets.delete(socket);
      host.handleDisconnect(id);
    });
    socket.on('error', () => {
      socket.destroy();
    });
  }
}
