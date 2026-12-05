import {
  createTauriPreviewIpc,
  type TauriInvokeFn,
  type TauriListenFn,
} from '../../src/lib/preview-ipc';

interface PreviewIpcCall {
  readonly cmd: string;
  readonly args: Record<string, unknown> | undefined;
}

export function createRecordingPreviewTabIpc(
  respond: (call: PreviewIpcCall) => unknown = ({ cmd }) =>
    cmd === 'tab_list' ? { tabs: [], activeTabId: null } : undefined,
) {
  const calls: PreviewIpcCall[] = [];
  const subscriptions = new Set<(payload: unknown) => void>();
  const invoke: TauriInvokeFn = async <T>(cmd: string, args?: Record<string, unknown>) => {
    const call = { cmd, args };
    calls.push(call);
    return (await respond(call)) as T;
  };
  const listen: TauriListenFn = async <T>(
    channel: string,
    handler: (event: { event: string; id: number; payload: T }) => void,
  ) => {
    const listener = (payload: unknown) =>
      handler({ event: channel, id: 1, payload: payload as T });
    subscriptions.add(listener);
    return () => {
      subscriptions.delete(listener);
    };
  };

  return {
    port: createTauriPreviewIpc(invoke, listen),
    calls,
    emit(payload: unknown) {
      for (const listener of subscriptions) listener(payload);
    },
  };
}
