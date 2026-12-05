import { describe, expect, mock, test } from 'bun:test';
import {
  connectKeyRelay,
  createTauriPreviewIpc,
  type RelayedKey,
  type TauriListenFn,
} from '../src/lib/preview-ipc';

type Handler = (event: { event: string; id: number; payload: unknown }) => void;

function fakeListen() {
  const handlers = new Map<string, Handler>();
  const channels: string[] = [];
  const listen: TauriListenFn = async (channel, handler) => {
    channels.push(channel);
    handlers.set(channel, handler as Handler);
    return () => {
      handlers.delete(channel);
    };
  };
  const send = (channel: string, payload: unknown) =>
    handlers.get(channel)?.({ event: channel, id: 1, payload });
  return { listen, send, channels };
}

const valid: RelayedKey = {
  key: 't',
  ctrlKey: true,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false,
};

describe('preview key relay IPC', () => {
  test('parses the relay payload and delivers exactly its fields until unsubscribed', async () => {
    const { listen, send, channels } = fakeListen();
    const ipc = createTauriPreviewIpc(async () => undefined as never, listen);
    const handleRelayedKey = mock((_key: RelayedKey) => true);

    const unsubscribe = await connectKeyRelay(ipc, { handleRelayedKey });
    expect(channels).toEqual(['preview-key-relay']);

    send('preview-key-relay', valid);
    expect(handleRelayedKey).toHaveBeenCalledTimes(1);
    expect(handleRelayedKey.mock.calls[0]?.[0]).toEqual(valid);
    expect(Object.keys(handleRelayedKey.mock.calls[0]?.[0] ?? {}).sort()).toEqual([
      'altKey',
      'ctrlKey',
      'isComposing',
      'key',
      'metaKey',
      'shiftKey',
    ]);

    unsubscribe();
    send('preview-key-relay', valid);
    expect(handleRelayedKey).toHaveBeenCalledTimes(1);
  });

  test('drops malformed payloads without throwing', async () => {
    const { listen, send } = fakeListen();
    const ipc = createTauriPreviewIpc(async () => undefined as never, listen);
    const handler = mock((_key: RelayedKey) => undefined);
    await ipc.subscribeKeyRelay?.(handler);

    const { isComposing, ...withoutComposing } = valid;
    expect(isComposing).toBe(false);
    for (const payload of [
      null,
      undefined,
      'Ctrl+T',
      [],
      withoutComposing,
      { ...valid, key: 1 },
      { ...valid, key: '' },
      { ...valid, ctrlKey: 'true' },
      { ...valid, metaKey: 0 },
      { ...valid, text: 'secret' },
      { ...valid, token: 'a'.repeat(64) },
    ]) {
      expect(() => send('preview-key-relay', payload)).not.toThrow();
    }
    expect(handler).not.toHaveBeenCalled();

    send('preview-tab-event', valid);
    expect(handler).not.toHaveBeenCalled();
  });

  test('a failed subscription surfaces a code-only error', async () => {
    const listen: TauriListenFn = async () => {
      throw new Error('C:\\Users\\secret');
    };
    const ipc = createTauriPreviewIpc(async () => undefined as never, listen);
    await expect(ipc.subscribeKeyRelay?.(() => undefined)).rejects.toMatchObject({
      code: 'operation_failed',
    });
  });
});
