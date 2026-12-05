import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { decodeMessage, encodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import { EnginePipeServer } from '../pipe-server';

export interface AbortLoadConfig {
  readonly streamCount: number;
  readonly tokensPerSecond: number;
  readonly floodBytesPerSec: number;
  readonly warmupMs: number;
}

export interface AbortTrialResult {
  readonly abortMs: number;
  readonly settledStreams: number;
  readonly floodBytesObserved: number;
}

export interface LatencyStats {
  readonly count: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
}

export function computeStats(samples: readonly number[]): LatencyStats {
  if (samples.length === 0) {
    throw new Error('samples must not be empty');
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (q: number): number => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return sorted[idx] ?? 0;
  };
  return {
    count: sorted.length,
    minMs: sorted[0] ?? 0,
    p50Ms: pick(0.5),
    p95Ms: pick(0.95),
    maxMs: sorted[sorted.length - 1] ?? 0,
  };
}

const FLOOD_CHILD_SCRIPT = [
  'const bps = Number(process.argv[1] || 1048576);',
  'const chunk = "X".repeat(16384);',
  'const intervalMs = Math.max(1, Math.round((chunk.length / bps) * 1000));',
  'setInterval(() => { process.stdout.write(chunk); }, intervalMs);',
].join(' ');

/**
 * Runs one R11 abort trial:
 * 1. Starts an EnginePipeServer with `streamCount` concurrent fake streams at `tokensPerSecond`.
 * 2. Starts a ConPTY child flooding `floodBytesPerSec` (~1 MiB/s).
 * 3. After `warmupMs`, issues `abort.all` over the named pipe AND kills the ConPTY flood child,
 *    measuring wall-clock ms until all streams emit `stream.settled` and the flood child exits.
 */
export async function runAbortLoadTrial(config: AbortLoadConfig): Promise<AbortTrialResult> {
  const pipeName = `\\\\.\\pipe\\usagii-abort-${randomUUID()}`;
  const server = new EnginePipeServer({ pipeName });
  await server.listen();

  let floodBytesObserved = 0;
  const floodProc = Bun.spawn(
    [process.execPath, '-e', FLOOD_CHILD_SCRIPT, String(config.floodBytesPerSec)],
    {
      terminal: {
        cols: 80,
        rows: 24,
        data(_term, data) {
          floodBytesObserved +=
            typeof data === 'string' ? Buffer.byteLength(data) : data.byteLength;
        },
      },
    },
  );

  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection(pipeName);
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });

  const settled = new Set<string>();
  let onAllSettled: (() => void) | undefined;
  let buffer = '';

  socket.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line.length > 0) {
        const msg: Message = decodeMessage(line);
        if (msg.type === 'stream.settled') {
          settled.add(msg.payload.streamId);
          if (settled.size >= config.streamCount) {
            onAllSettled?.();
          }
        }
      }
      idx = buffer.indexOf('\n');
    }
  });

  try {
    for (let i = 0; i < config.streamCount; i++) {
      const startMsg = encodeMessage({
        v: PROTOCOL_VERSION,
        id: `st-${i}`,
        type: 'stream.start',
        payload: {
          streamId: `s-${i}`,
          seed: 100 + i,
          tokensPerSecond: config.tokensPerSecond,
          maxTokens: 10_000,
        },
      });
      socket.write(`${startMsg}\n`);
    }

    await new Promise((r) => setTimeout(r, config.warmupMs));

    const allSettledPromise = new Promise<void>((resolve, reject) => {
      if (settled.size >= config.streamCount) {
        resolve();
        return;
      }
      const timer = setTimeout(
        () => reject(new Error('abort timed out waiting for streams')),
        5_000,
      );
      onAllSettled = () => {
        clearTimeout(timer);
        resolve();
      };
    });

    const t0 = performance.now();
    const abortMsg = encodeMessage({
      v: PROTOCOL_VERSION,
      id: 'ab-1',
      type: 'abort.all',
      payload: {},
    });
    socket.write(`${abortMsg}\n`);
    floodProc.kill();
    await Promise.all([allSettledPromise, floodProc.exited]);
    const abortMs = performance.now() - t0;

    floodProc.terminal?.close();
    return { abortMs, settledStreams: settled.size, floodBytesObserved };
  } finally {
    if (!socket.destroyed) socket.destroy();
    floodProc.kill();
    await floodProc.exited.catch(() => undefined);
    floodProc.terminal?.close();
    await server.close();
  }
}
