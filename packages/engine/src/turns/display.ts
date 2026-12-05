/**
 * Bounded display batching (S2.21). Display is transient and never authoritative;
 * committed text lives in the store, never in this queue.
 */

export interface DisplayDelta {
  readonly streamId: string;
  readonly byteStart: number;
  readonly text: string;
}
export interface DisplayBatch {
  readonly batch: number;
  readonly deltas: readonly DisplayDelta[];
}

export interface DisplayControllerOptions {
  readonly intervalMs?: number;
  readonly maxQueueBytes?: number;
  readonly onBatch: (batch: DisplayBatch) => void;
}

const DEFAULT_INTERVAL = 16;
const DEFAULT_MAX_QUEUE = 16 * 1024;

export class DisplayController {
  private readonly intervalMs: number;
  private readonly maxQueueBytes: number;
  private readonly onBatch: (batch: DisplayBatch) => void;
  private readonly pending = new Map<string, { start: number; chunks: string[]; bytes: number }>();
  private nextByte = new Map<string, number>();
  private batchSeq = 0;
  private lastTick = 0;

  constructor(options: DisplayControllerOptions) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL;
    this.maxQueueBytes = options.maxQueueBytes ?? DEFAULT_MAX_QUEUE;
    this.onBatch = options.onBatch;
  }

  push(streamId: string, text: string): void {
    const bytes = new TextEncoder().encode(text).length;
    const start = this.nextByte.get(streamId) ?? 0;
    const buf = this.pending.get(streamId) ?? { start, chunks: [], bytes: 0 };
    if (buf.bytes + bytes > this.maxQueueBytes) {
      // Backpressure: drop stale display, keep the committed byte cursor.
      buf.chunks = [];
      buf.bytes = 0;
      buf.start = start + bytes;
      this.onBatch({ batch: ++this.batchSeq, deltas: [] });
    } else {
      if (buf.chunks.length === 0) buf.start = start;
      buf.chunks.push(text);
      buf.bytes += bytes;
    }
    this.nextByte.set(streamId, start + bytes);
    this.pending.set(streamId, buf);
  }

  /** Called by the injected clock; emits at most one bounded batch per interval. */
  tick(now: number): void {
    if (now - this.lastTick < this.intervalMs) return;
    this.lastTick = now;
    const deltas: DisplayDelta[] = [];
    for (const [streamId, buf] of this.pending) {
      if (buf.chunks.length === 0) continue;
      deltas.push({ streamId, byteStart: buf.start, text: buf.chunks.join('') });
      buf.chunks = [];
      buf.bytes = 0;
    }
    if (deltas.length > 0) {
      this.onBatch({ batch: ++this.batchSeq, deltas });
    }
  }

  reset(streamId: string): void {
    this.pending.delete(streamId);
  }
}
