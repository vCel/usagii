import { describe, expect, test } from 'bun:test';
import { decodeMessage, type Message } from '@usagii/shared';
import { createEngineIpc } from '../src/lib/engine-ipc';

const THREAD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

/** Captures every outbound durable frame; replies are irrelevant (the call may reject). */
function captureInvoke(): {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  frames: Message[];
} {
  const frames: Message[] = [];
  return {
    frames,
    invoke: async (cmd, args) => {
      if (cmd === 'engine_send' && typeof args?.rawJson === 'string') {
        frames.push(decodeMessage(args.rawJson));
      }
      throw new Error('no engine in test');
    },
  };
}

describe('engine-ipc mid-stream queue wire format', () => {
  test('sendTurn forwards queueMode on thread.send (and omits it when unset)', async () => {
    const { invoke, frames } = captureInvoke();
    const ipc = createEngineIpc(invoke);
    const base = {
      threadId: THREAD,
      prompt: 'follow up',
      presetId: 'builder',
      route: 'fake',
    } as const;
    await ipc.sendTurn({ ...base, queueMode: 'queue' }).catch(() => undefined);
    await ipc.sendTurn({ ...base, queueMode: 'steer' }).catch(() => undefined);
    await ipc.sendTurn(base).catch(() => undefined);

    const sends = frames.filter((f) => f.type === 'thread.send');
    expect(sends).toHaveLength(3);
    const modes = sends.map((f) => (f.payload as { queueMode?: string }).queueMode);
    expect(modes).toEqual(['queue', 'steer', undefined]);
    expect(Object.hasOwn(sends[2]?.payload ?? {}, 'queueMode')).toBe(false);
  });

  test('rewind and queue RPCs emit the strict request frames', async () => {
    const { invoke, frames } = captureInvoke();
    const ipc = createEngineIpc(invoke);
    const turnId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await ipc.rewindTurn?.({ threadId: THREAD, turnId }).catch(() => undefined);
    await ipc.listCheckpoints?.(THREAD).catch(() => undefined);
    await ipc.listQueue?.(THREAD).catch(() => undefined);
    await ipc.cancelQueued?.(THREAD, 'q-1').catch(() => undefined);
    await ipc.promoteQueued?.(THREAD, 'q-2').catch(() => undefined);
    expect(frames.map((f): [string, unknown] => [f.type, f.payload])).toEqual([
      ['turn.rewind', { threadId: THREAD, turnId }],
      ['checkpoint.list', { threadId: THREAD }],
      ['queue.list', { threadId: THREAD }],
      ['queue.cancel', { threadId: THREAD, itemId: 'q-1' }],
      ['queue.promote', { threadId: THREAD, itemId: 'q-2' }],
    ]);
  });
});
