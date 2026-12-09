import { describe, expect, test } from 'bun:test';
import {
  MAX_PENDING_PER_THREAD,
  type QueuedTurnInput,
  TurnQueue,
} from '../src/orchestrator/turn-queue';

const item = (id: string, mode: 'queue' | 'steer' = 'queue'): QueuedTurnInput => ({
  id,
  threadId: 't',
  prompt: id,
  mode,
  createdAt: 1,
});

describe('TurnQueue: a repeated id never replaces an active reservation', () => {
  test('restore skips an id that is in flight, so it cannot be shifted a second time', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');

    // A durable replay of the same id while its first delivery is still in flight.
    queue.restore([item('a')]);
    expect(queue.list('t').queue).toEqual([]);
    expect(queue.shiftQueuedTurn('t')).toBeUndefined();

    // The first delivery still holds its own reservation and can return on thread_busy.
    expect(queue.unshiftQueuedTurn(first)).toBe(true);
    expect(queue.list('t').queue.map((q) => q.id)).toEqual(['a']);
  });

  test('restore skips an id buffered as a steer note', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('s', 'steer'));
    queue.restore([item('s')]);
    expect(queue.list('t')).toEqual({ steer: [item('s', 'steer')], queue: [] });
  });

  test('a replayed enqueue of an in-flight id reuses the acceptance and adds no slot', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');
    expect(queue.enqueue(item('a'))).toEqual({ accepted: true, position: 0, mode: 'queue' });
    expect(queue.list('t').queue).toEqual([]);
    // Settling by the delivery releases exactly one slot; a second settle finds none.
    expect(queue.settleQueuedTurn('t', first)).toBe(true);
    expect(queue.settleQueuedTurn('t', first)).toBe(false);
  });

  test('a steer replay of an in-flight id reports the retained queue delivery', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    const first = queue.shiftQueuedTurn('t');
    if (!first) throw new Error('expected an item');
    expect(queue.enqueue(item('a', 'steer'))).toEqual({
      accepted: true,
      position: 0,
      mode: 'queue',
    });
    expect(queue.hasSteerNotes('t')).toBe(false);
  });

  test('every in-flight delivery counts against the cap until it settles', () => {
    const queue = new TurnQueue();
    for (let i = 0; i < MAX_PENDING_PER_THREAD; i += 1) {
      expect(queue.enqueue(item(`q${i}`)).accepted).toBe(true);
    }
    const shifted: QueuedTurnInput[] = [];
    for (let i = 0; i < 2; i += 1) {
      const s = queue.shiftQueuedTurn('t');
      if (!s) throw new Error('expected an item');
      shifted.push(s);
    }
    expect(queue.enqueue(item('over')).accepted).toBe(false);
    queue.restore([item('restored')]);
    expect(queue.list('t').queue.some((q) => q.id === 'restored')).toBe(false);

    expect(queue.settleQueuedTurn('t', shifted[0] as QueuedTurnInput)).toBe(true);
    expect(queue.enqueue(item('over')).accepted).toBe(true);
    // The other delivery still holds its own slot and can be requeued.
    expect(queue.unshiftQueuedTurn(shifted[1] as QueuedTurnInput)).toBe(true);
    expect(queue.list('t').queue[0]?.id).toBe('q1');
  });
});

describe('TurnQueue: an in-flight replay reuses the original acceptance', () => {
  test('a steer replay of an in-flight queued id reports the retained delivery mode', () => {
    const queue = new TurnQueue();
    queue.enqueue(item('a'));
    expect(queue.shiftQueuedTurn('t')?.id).toBe('a');
    const replay = queue.enqueue(item('a', 'steer'));
    expect(replay).toEqual({ accepted: true, position: 0, mode: 'queue' });
    // No steer note was added for the replay.
    expect(queue.list('t').steer).toEqual([]);
    expect(queue.hasSteerNotes('t')).toBe(false);
  });
});
