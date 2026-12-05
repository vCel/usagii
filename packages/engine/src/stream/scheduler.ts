export interface DisplayDelta {
  readonly streamId: string;
  readonly byteStart: number;
  readonly text: string;
}

export interface DisplayBatch {
  readonly batch: number;
  readonly deltas: readonly DisplayDelta[];
}

/** Injectable timer ports; defaults use the real interval/clearInterval. */
export interface SchedulerTimers {
  setInterval(callback: () => void, ms: number): ReturnType<typeof setInterval>;
  clearInterval(handle: ReturnType<typeof setInterval>): void;
}

export interface DisplayBatchSchedulerOptions {
  /** Batch cadence in ms; blueprint §4 specifies 16 ms. */
  readonly intervalMs?: number;
  /** High-water cap per stream in UTF-8 bytes. */
  readonly maxQueueBytes: number;
  readonly onBatch: (batch: DisplayBatch) => void;
  /** Called when a stream's pending queue exceeds maxQueueBytes and is dropped for reset. */
  readonly onHighWater?: (streamId: string) => void;
  /** Optional timer ports; when omitted the real timers are used (default behavior unchanged). */
  readonly timers?: SchedulerTimers;
}

interface StreamBuffer {
  nextOffset: number;
  pendingStart: number;
  pendingBytes: number;
  chunks: string[];
}

/**
 * 16 ms display batch scheduler with per-stream byte offsets and bounded queues (blueprint §4).
 * Appends text losslessly until flushed; if a slow consumer causes a stream's queue to exceed
 * maxQueueBytes, drops the stale pending display batch and signals onHighWater so the consumer
 * fetches a fresh tail snapshot/reset.
 */
export class DisplayBatchScheduler {
  private readonly intervalMs: number;
  private readonly maxQueueBytes: number;
  private readonly onBatch: (batch: DisplayBatch) => void;
  private readonly onHighWater?: (streamId: string) => void;
  private readonly timers: SchedulerTimers;
  private readonly buffers = new Map<string, StreamBuffer>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private batchSeq = 0;

  constructor(options: DisplayBatchSchedulerOptions) {
    this.intervalMs = options.intervalMs ?? 16;
    this.maxQueueBytes = options.maxQueueBytes;
    this.onBatch = options.onBatch;
    this.onHighWater = options.onHighWater;
    this.timers = options.timers ?? {
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (handle) => clearInterval(handle),
    };
  }

  push(streamId: string, text: string): void {
    const bytes = Buffer.byteLength(text, 'utf8');
    let buf = this.buffers.get(streamId);
    if (!buf) {
      buf = { nextOffset: 0, pendingStart: 0, pendingBytes: 0, chunks: [] };
      this.buffers.set(streamId, buf);
    }
    if (buf.pendingBytes + bytes > this.maxQueueBytes) {
      buf.chunks = [];
      buf.pendingBytes = 0;
      buf.nextOffset += bytes;
      buf.pendingStart = buf.nextOffset;
      this.onHighWater?.(streamId);
      return;
    }
    if (buf.chunks.length === 0) {
      buf.pendingStart = buf.nextOffset;
    }
    buf.chunks.push(text);
    buf.pendingBytes += bytes;
    buf.nextOffset += bytes;
    this.ensureTimer();
  }

  queuedBytes(streamId: string): number {
    return this.buffers.get(streamId)?.pendingBytes ?? 0;
  }

  flush(): void {
    const deltas: DisplayDelta[] = [];
    for (const [streamId, buf] of this.buffers) {
      if (buf.chunks.length === 0) continue;
      deltas.push({
        streamId,
        byteStart: buf.pendingStart,
        text: buf.chunks.join(''),
      });
      buf.chunks = [];
      buf.pendingBytes = 0;
    }
    if (deltas.length > 0) {
      this.batchSeq++;
      this.onBatch({ batch: this.batchSeq, deltas });
    }
  }

  stop(): void {
    if (this.timer !== undefined) {
      this.timers.clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private ensureTimer(): void {
    if (this.timer !== undefined) return;
    this.timer = this.timers.setInterval(() => this.flush(), this.intervalMs);
  }
}
