import net from 'node:net';
import { secureListeningPipe } from './pipe-dacl';
import {
  MAX_FRAME_BYTES,
  MAX_PROVIDER_FRAME_BYTES,
  PROVIDER_VERSION_BYTE,
  type ProviderKeyFrame,
  parsePrivateFrame,
  parseProviderKeyFrame,
  providerFrameLength,
  STATUS_ACCEPTED,
  STATUS_REJECTED,
} from './private-key';
import { PRIVATE_SUFFIX } from './win32-pipe';

const MAX_WIRE_BYTES = Math.max(3 + MAX_FRAME_BYTES, MAX_PROVIDER_FRAME_BYTES);
const SOCKET_READ_DEADLINE_MS = 5_000;

export interface PrivateKeyPipeServerOptions {
  readonly pipeName: string;
  /** Legacy v1 frame: the OpenRouter key. */
  readonly onKey: (keyBytes: Uint8Array) => boolean;
  /** v2 frame: set or remove the key of one provider. Key bytes are owned by the callee. */
  readonly onProviderKey?: (frame: ProviderKeyFrame) => boolean;
}

/**
 * Memory-only single-frame private credential receiver over `${pipeName}-private-v1`.
 * Decodes one validated binary frame, hands the copied bytes into engine memory only,
 * responds with one status byte (`0` or `1`), and closes immediately.
 */
export class PrivateKeyPipeServer {
  private readonly privatePipeName: string;
  private readonly onKey: (keyBytes: Uint8Array) => boolean;
  private readonly onProviderKey: ((frame: ProviderKeyFrame) => boolean) | undefined;
  private readonly server: net.Server;
  private closed = false;

  constructor(options: PrivateKeyPipeServerOptions) {
    this.privatePipeName = `${options.pipeName}${PRIVATE_SUFFIX}`;
    this.onKey = options.onKey;
    this.onProviderKey = options.onProviderKey;
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  get pipeName(): string {
    return this.privatePipeName;
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onErr = (err: Error) => {
        this.server.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        this.server.off('error', onErr);
        try {
          // Owner-only DACL before any secret can arrive; fail closed.
          secureListeningPipe(this.privatePipeName);
          resolve();
        } catch (error) {
          this.server.close();
          reject(error);
        }
      };
      this.server.once('error', onErr);
      this.server.once('listening', onListen);
      this.server.listen(this.privatePipeName);
    });
  }

  close(): Promise<void> {
    if (this.closed) {
      return Promise.resolve();
    }
    this.closed = true;
    return new Promise((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private handleConnection(socket: net.Socket): void {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;
    const deadline = setTimeout(() => {
      finish(false);
    }, SOCKET_READ_DEADLINE_MS);
    deadline.unref?.();

    const finish = (accepted: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      for (const c of chunks) {
        c.fill(0);
      }
      chunks.length = 0;
      const status = Buffer.from([accepted ? STATUS_ACCEPTED : STATUS_REJECTED]);
      if (!socket.destroyed && socket.writable) {
        socket.end(status);
      } else {
        socket.destroy();
      }
    };

    const tryProcess = (): void => {
      if (settled) return;
      const buf = Buffer.concat(chunks, total);
      try {
        if (buf.length < 3) {
          return;
        }
        if (buf[0] === PROVIDER_VERSION_BYTE) {
          const expected = providerFrameLength(buf);
          if (expected === null) {
            return;
          }
          if (expected < 0 || buf.length > expected) {
            finish(false);
            return;
          }
          if (buf.length < expected) {
            return;
          }
          const parsed = parseProviderKeyFrame(buf);
          if (!parsed || !this.onProviderKey) {
            finish(false);
            return;
          }
          const accepted = this.onProviderKey(parsed);
          // The callee copies what it keeps; zero our copy on every path.
          parsed.key?.fill(0);
          finish(accepted);
          return;
        }
        const declared = (buf[1] ?? 0) | ((buf[2] ?? 0) << 8);
        if (declared < 1 || declared > MAX_FRAME_BYTES) {
          finish(false);
          return;
        }
        if (buf.length < 3 + declared) {
          return;
        }
        if (buf.length !== 3 + declared) {
          finish(false);
          return;
        }
        const keyBytes = parsePrivateFrame(buf);
        if (!keyBytes) {
          finish(false);
          return;
        }
        const accepted = this.onKey(keyBytes);
        finish(accepted);
      } finally {
        buf.fill(0);
      }
    };

    socket.on('data', (chunk: Buffer) => {
      if (settled) {
        chunk.fill(0);
        return;
      }
      total += chunk.length;
      if (total > MAX_WIRE_BYTES) {
        chunk.fill(0);
        finish(false);
        return;
      }
      chunks.push(new Uint8Array(chunk));
      chunk.fill(0);
      tryProcess();
    });

    socket.on('end', () => {
      if (!settled) {
        tryProcess();
        if (!settled) finish(false);
      }
    });

    socket.on('error', () => {
      finish(false);
    });
  }
}
