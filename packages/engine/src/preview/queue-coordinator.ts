export type QueueLane = 'shell' | 'preview_user' | 'automation';

export class CrossTalkError extends Error {
  readonly code = 'cross_talk_rejected' as const;

  constructor(message: string) {
    super(message);
    this.name = 'CrossTalkError';
  }
}

/**
 * Strictly separates shell, user preview scrolling/interaction, and automation queues per target.
 */
export class PreviewQueueCoordinator {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly userScrollY = new Map<string, number>();

  /** Runs `fn` sequentially inside `(lane, targetId)` without blocking or cross-talking other lanes. */
  async enqueue<T>(lane: QueueLane, targetId: string, fn: () => Promise<T>): Promise<T> {
    const key = `${lane}:${targetId}`;
    const prev = this.tails.get(key) ?? Promise.resolve();
    const run = prev.then(fn);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, settled);
    try {
      return await run;
    } finally {
      if (this.tails.get(key) === settled) {
        this.tails.delete(key);
      }
    }
  }

  assertSameLane(expected: QueueLane, actual: QueueLane): void {
    if (expected !== actual) {
      throw new CrossTalkError(`queue cross-talk rejected: expected ${expected}, got ${actual}`);
    }
  }

  recordUserScroll(targetId: string, scrollY: number): void {
    this.userScrollY.set(targetId, scrollY);
  }

  getUserScroll(targetId: string): number {
    return this.userScrollY.get(targetId) ?? 0;
  }
}
