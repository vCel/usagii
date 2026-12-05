import { describe, expect, test } from 'bun:test';
import { encodeMessage, PROTOCOL_VERSION, ProtocolError } from '@usagii/shared';
import { shouldShowDiagnostics } from '../src/lib/diagnostics-gate';
import { createEngineIpc, type InvokeFn } from '../src/lib/engine-ipc';

describe('shouldShowDiagnostics (R12 gating)', () => {
  test('shows in DEV mode even without the build flag', () => {
    expect(shouldShowDiagnostics({ DEV: true })).toBe(true);
  });

  test('ignores the legacy flag in packaged builds', () => {
    expect(shouldShowDiagnostics({ DEV: false, VITE_USAGII_DIAGNOSTICS: '1' })).toBe(false);
  });

  test('hidden by default in packaged builds', () => {
    expect(shouldShowDiagnostics({ DEV: false })).toBe(false);
    expect(shouldShowDiagnostics({ DEV: false, VITE_USAGII_DIAGNOSTICS: '0' })).toBe(false);
    expect(shouldShowDiagnostics({})).toBe(false);
  });
});

describe('createEngineIpc (R4 UI-side decode validation)', () => {
  test('encodes outbound status request and decodes valid engine.status reply', async () => {
    const sent: Array<{ cmd: string; args: Record<string, unknown> | undefined }> = [];
    const invoke: InvokeFn = async (cmd, args) => {
      sent.push({ cmd, args });
      if (cmd === 'engine_send') {
        return encodeMessage({
          v: PROTOCOL_VERSION,
          id: 'st-1',
          type: 'engine.status',
          payload: { state: 'running', activeStreams: 0 },
        });
      }
      return undefined;
    };

    const ipc = createEngineIpc(invoke);
    const status = await ipc.getStatus('st-1');
    expect(status.type).toBe('engine.status');
    expect(sent[0]?.cmd).toBe('engine_send');
  });

  test('rejects unknown protocol version from backend with ProtocolError (R4)', async () => {
    const invoke: InvokeFn = async () =>
      JSON.stringify({ v: 99, id: 'bad', type: 'engine.status', payload: {} });
    const ipc = createEngineIpc(invoke);
    await expect(ipc.getStatus('bad')).rejects.toThrow(ProtocolError);
  });

  test('rejects malformed JSON from backend with ProtocolError (R4)', async () => {
    const invoke: InvokeFn = async () => '{not-json';
    const ipc = createEngineIpc(invoke);
    await expect(ipc.getStatus('bad')).rejects.toThrow(ProtocolError);
  });

  test('calls engine_attach, engine_stream and engine_quit', async () => {
    const calls: string[] = [];
    const invoke: InvokeFn = async (cmd) => {
      calls.push(cmd);
      if (cmd === 'engine_attach') {
        return { pid: 1234, engineVersion: '0.1.0', reattached: true, pipeName: '\\\\.\\pipe\\x' };
      }
      if (cmd === 'engine_stream') {
        return [
          encodeMessage({
            v: PROTOCOL_VERSION,
            id: 't1',
            type: 'stream.token',
            payload: { streamId: 's1', seq: 0, text: 'alpha ' },
          }),
          encodeMessage({
            v: PROTOCOL_VERSION,
            id: 't2',
            type: 'stream.settled',
            payload: { streamId: 's1', reason: 'completed', usage: { outputTokens: 1 } },
          }),
        ];
      }
      return undefined;
    };

    const ipc = createEngineIpc(invoke);
    const attached = await ipc.attach();
    expect(attached.reattached).toBe(true);
    const frames = await ipc.runFakeStream('s1', 42, 100, 1);
    expect(frames.length).toBe(2);
    await ipc.quit(1500);
    expect(calls).toEqual(['engine_attach', 'engine_stream', 'engine_quit']);
  });
});
