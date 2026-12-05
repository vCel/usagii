import { describe, expect, test } from 'bun:test';
import { MAX_PENDING_PER_THREAD, TurnQueue } from '../src/orchestrator/turn-queue';

describe('TurnQueue mid-stream steering vs. queued follow-ups', () => {
  test('drains steer notes FIFO at tool-call boundary without disturbing queued follow-ups', () => {
    const queue = new TurnQueue();
    const threadId = '11111111-1111-4111-8111-111111111111';

    expect(
      queue.enqueue({
        id: 'm1',
        threadId,
        prompt: 'Keep tests green',
        mode: 'steer',
        createdAt: 1,
      }),
    ).toEqual({ accepted: true, position: 0, mode: 'steer' });
    expect(
      queue.enqueue({
        id: 'm2',
        threadId,
        prompt: 'Then update docs',
        mode: 'queue',
        createdAt: 2,
      }),
    ).toEqual({ accepted: true, position: 0, mode: 'queue' });
    expect(
      queue.enqueue({
        id: 'm3',
        threadId,
        prompt: 'Skip formatting unrelated files',
        mode: 'steer',
        createdAt: 3,
      }),
    ).toEqual({ accepted: true, position: 1, mode: 'steer' });

    expect(queue.hasSteerNotes(threadId)).toBe(true);
    const drained = queue.drainSteerNotes(threadId);
    expect(drained.map((n) => n.id)).toEqual(['m1', 'm3']);
    expect(queue.hasSteerNotes(threadId)).toBe(false);
    expect(queue.formatSteerBoundaryInjection(drained)).toBe(
      '[Mid-stream steer 1]: Keep tests green\n[Mid-stream steer 2]: Skip formatting unrelated files',
    );

    // Queued follow-up remains intact until active turn completes.
    expect(queue.list(threadId).queue.map((q) => q.id)).toEqual(['m2']);
    expect(queue.shiftQueuedTurn(threadId)?.id).toBe('m2');
    expect(queue.shiftQueuedTurn(threadId)).toBeUndefined();
  });

  test('enforces bounded per-thread cap and clear()', () => {
    const queue = new TurnQueue();
    const threadId = '22222222-2222-4222-8222-222222222222';
    for (let i = 0; i < MAX_PENDING_PER_THREAD; i += 1) {
      expect(
        queue.enqueue({
          id: `item-${i}`,
          threadId,
          prompt: `msg ${i}`,
          mode: i % 2 === 0 ? 'steer' : 'queue',
          createdAt: i,
        }).accepted,
      ).toBe(true);
    }
    expect(
      queue.enqueue({
        id: 'overflow',
        threadId,
        prompt: 'too many',
        mode: 'queue',
        createdAt: 999,
      }),
    ).toEqual({ accepted: false, position: -1, mode: 'queue' });

    queue.clear(threadId);
    expect(queue.list(threadId)).toEqual({ steer: [], queue: [] });
  });

  test('supports promoteToSteer() and cancel() on buffered items', () => {
    const queue = new TurnQueue();
    const threadId = '33333333-3333-4333-8333-333333333333';

    queue.enqueue({
      id: 'q1',
      threadId,
      prompt: 'First follow-up',
      mode: 'queue',
      createdAt: 1,
    });
    queue.enqueue({
      id: 'q2',
      threadId,
      prompt: 'Second follow-up',
      mode: 'queue',
      createdAt: 2,
    });

    expect(queue.promoteToSteer(threadId, 'q1')).toBe(true);
    expect(queue.promoteToSteer(threadId, 'missing')).toBe(false);
    expect(queue.list(threadId).steer.map((i) => i.id)).toEqual(['q1']);
    expect(queue.list(threadId).queue.map((i) => i.id)).toEqual(['q2']);

    expect(queue.cancel(threadId, 'q2')).toBe(true);
    expect(queue.cancel(threadId, 'q2')).toBe(false);
    expect(queue.list(threadId).queue).toEqual([]);
  });
});
