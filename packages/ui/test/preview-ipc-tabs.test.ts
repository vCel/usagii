/*
 * S11.24 API contract: createTauriPreviewIpc(invoke?, listen?) retains PreviewIpcPort.
 * New async calls: listTabs(), openTab(url?: string), closeTab(tabId), switchTab(tabId),
 * setTabBounds(tabId, bounds: PreviewViewportBounds), setTabVisibility(tabId, visible: boolean),
 * back/forward/reload/stop/hardReload/openDevtools(tabId), setZoom(tabId, factor: number),
 * clearData(), find(tabId, text: string, opts: { matchCase: boolean }),
 * setTheme(scheme: 'light' | 'dark' | 'system'), and openExternal(url: string).
 * IDs are strings; listTabs resolves to tab snapshots and the active tab ID.
 * subscribeTabEvents(handler) yields an unsubscribe function (possibly via Promise);
 * listen(channel, handler) uses Tauri payload envelopes on 'preview-tab-event'.
 */
import { describe, expect, test } from 'bun:test';
import {
  createTauriPreviewIpc,
  type PreviewBrokerStatusSnapshot,
  PreviewIpcError,
  type PreviewIpcPort,
  type PreviewViewportBounds,
  type TauriInvokeFn,
} from '../src/lib/preview-ipc';

const tab = {
  tabId: 'preview-1',
  label: 'preview-1',
  url: 'https://example.com/',
  title: 'Example',
  faviconUrl: 'https://example.com/favicon.ico',
  loading: false,
  generation: 2,
  canGoBack: true,
  canGoForward: false,
};
const { tabId, url } = tab;
const bounds = { x: 20, y: 40, width: 800, height: 600 };
const status: PreviewBrokerStatusSnapshot = {
  targetId: 'preview',
  kind: 'isolated_webview2',
  url,
  isolationVerdict: 'proven',
  certificationKind: 'isolated_webview2_brokered',
  isWebView2Certification: true,
  isRealDeviceCertification: false,
  attachedBy: null,
  navigationGeneration: 1,
};

type Unsubscribe = () => void;
type ListenEvent<T> = { event: string; id: number; payload: T };
type ListenFn = <T>(
  channel: string,
  handler: (event: ListenEvent<T>) => void,
) => Promise<Unsubscribe>;
type TabEvent = {
  tabId: string;
  navigationGeneration: number;
  kind: string;
};
type TabIpc = PreviewIpcPort & {
  listTabs(): Promise<{ tabs: ReadonlyArray<typeof tab>; activeTabId: string | null }>;
  openTab(url?: string): Promise<unknown>;
  closeTab(tabId: string): Promise<unknown>;
  switchTab(tabId: string): Promise<unknown>;
  setTabBounds(tabId: string, bounds: PreviewViewportBounds): Promise<unknown>;
  setTabVisibility(tabId: string, visible: boolean): Promise<unknown>;
  back(tabId: string): Promise<unknown>;
  forward(tabId: string): Promise<unknown>;
  reload(tabId: string): Promise<unknown>;
  stop(tabId: string): Promise<unknown>;
  hardReload(tabId: string): Promise<unknown>;
  openDevtools(tabId: string): Promise<unknown>;
  setZoom(tabId: string, factor: number): Promise<unknown>;
  clearData(): Promise<unknown>;
  find(tabId: string, text: string, opts: { matchCase: boolean }): Promise<unknown>;
  setTheme(scheme: 'light' | 'dark' | 'system'): Promise<unknown>;
  openExternal(url: string): Promise<unknown>;
  subscribeTabEvents(handler: (event: TabEvent) => void): Unsubscribe | Promise<Unsubscribe>;
};

// The RED suite pins the additive API without changing the shipping port.
const createTabIpc = createTauriPreviewIpc as (invoke?: TauriInvokeFn, listen?: ListenFn) => TabIpc;

type Args = Record<string, unknown> | undefined;

function recordingInvoke(respond: (cmd: string) => unknown = () => undefined) {
  const calls: Array<{ cmd: string; args: Args }> = [];
  const invoke: TauriInvokeFn = async <T>(cmd: string, args?: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return respond(cmd) as T;
  };
  return { calls, invoke };
}

const commandCases: Array<[string, Args, (ipc: TabIpc) => Promise<unknown>]> = [
  ['tab_open', { url }, (ipc) => ipc.openTab(url)],
  ['tab_open', undefined, (ipc) => ipc.openTab()],
  ['tab_close', { tabId }, (ipc) => ipc.closeTab(tabId)],
  ['tab_switch', { tabId }, (ipc) => ipc.switchTab(tabId)],
  ['tab_set_bounds', { tabId, bounds }, (ipc) => ipc.setTabBounds(tabId, bounds)],
  ['tab_set_visibility', { tabId, visible: false }, (ipc) => ipc.setTabVisibility(tabId, false)],
  ['tab_back', { tabId }, (ipc) => ipc.back(tabId)],
  ['tab_forward', { tabId }, (ipc) => ipc.forward(tabId)],
  ['tab_reload', { tabId }, (ipc) => ipc.reload(tabId)],
  ['tab_stop', { tabId }, (ipc) => ipc.stop(tabId)],
  ['tab_hard_reload', { tabId }, (ipc) => ipc.hardReload(tabId)],
  ['tab_open_devtools', { tabId }, (ipc) => ipc.openDevtools(tabId)],
  ['tab_set_zoom', { tabId, factor: 1.25 }, (ipc) => ipc.setZoom(tabId, 1.25)],
  ['tab_clear_data', undefined, (ipc) => ipc.clearData()],
  [
    'tab_find',
    { tabId, text: 'Example', opts: { matchCase: true } },
    (ipc) => ipc.find(tabId, 'Example', { matchCase: true }),
  ],
  ['tab_set_color_scheme', { scheme: 'light' }, (ipc) => ipc.setTheme('light')],
  ['tab_set_color_scheme', { scheme: 'dark' }, (ipc) => ipc.setTheme('dark')],
  ['tab_set_color_scheme', { scheme: 'system' }, (ipc) => ipc.setTheme('system')],
  ['open_external', { url }, (ipc) => ipc.openExternal(url)],
];

describe('S11.20 preview tab IPC', () => {
  test('lists tab snapshots through tab_list without arguments', async () => {
    const result = { tabs: [tab], activeTabId: tabId };
    const { calls, invoke } = recordingInvoke((cmd) => (cmd === 'tab_list' ? result : undefined));
    const ipc = createTabIpc(invoke);

    expect(await ipc.listTabs()).toStrictEqual(result);
    expect(calls).toStrictEqual([{ cmd: 'tab_list', args: undefined }]);
  });

  for (const [cmd, args, call] of commandCases) {
    test(`invokes ${cmd} with ${JSON.stringify(args) ?? 'no arguments'}`, async () => {
      const { calls, invoke } = recordingInvoke((command) =>
        command === 'tab_open' ? tab : undefined,
      );

      await call(createTabIpc(invoke));

      expect(calls).toStrictEqual([{ cmd, args }]);
    });
  }

  test('delivers only schema-valid payloads and detaches the listener on unsubscribe', async () => {
    const channel = 'preview-tab-event';
    const channels: string[] = [];
    const listeners = new Set<(event: ListenEvent<unknown>) => void>();
    let unlistenCalls = 0;
    const listen: ListenFn = async <T>(
      eventName: string,
      handler: (event: ListenEvent<T>) => void,
    ) => {
      channels.push(eventName);
      const listener = (event: ListenEvent<unknown>) => handler(event as ListenEvent<T>);
      listeners.add(listener);
      return () => {
        unlistenCalls += 1;
        listeners.delete(listener);
      };
    };
    const emit = (payload: unknown) => {
      for (const listener of listeners) listener({ event: channel, id: 1, payload });
    };
    const { calls, invoke } = recordingInvoke();
    const ipc = createTabIpc(invoke, listen);
    const received: TabEvent[] = [];
    const unsubscribe = await ipc.subscribeTabEvents((event) => received.push(event));

    expect(channels).toStrictEqual([channel]);
    expect(typeof unsubscribe).toBe('function');

    const titleEvent = { tabId, navigationGeneration: 2, kind: 'title_changed', title: 'Example' };
    const historyEvent = {
      tabId,
      navigationGeneration: 2,
      kind: 'history_changed',
      canGoBack: true,
      canGoForward: false,
    };
    emit(null);
    emit({ kind: 'title_changed', title: 'Missing envelope fields' });
    emit({ ...titleEvent, navigationGeneration: '2' });
    emit({ ...titleEvent, tabId: 7 });
    emit({ ...titleEvent, kind: 'unknown' });
    emit(titleEvent);
    emit({ ...titleEvent, title: 7 });
    emit({ ...historyEvent, canGoBack: 'yes' });
    emit(historyEvent);
    expect(received).toStrictEqual([titleEvent, historyEvent]);

    unsubscribe();
    emit({ ...titleEvent, title: 'After unsubscribe' });
    expect(unlistenCalls).toBe(1);
    expect(received).toStrictEqual([titleEvent, historyEvent]);
    expect(calls).toStrictEqual([]);
  });

  const rawDetail = 'private backend failure detail';
  const errorCases = [
    [{ code: 'forbidden_target', message: rawDetail }, 'forbidden_target'],
    ['automation_blocked', 'isolation_blocked'],
    [{ code: 'new_backend_code', message: rawDetail }, 'operation_failed'],
    [rawDetail, 'operation_failed'],
    [new Error(rawDetail), 'operation_failed'],
  ] as const;

  for (const [rejection, code] of errorCases) {
    test(`normalizes invoke rejection ${String(rejection)} to ${code}`, async () => {
      const { calls, invoke } = recordingInvoke(() => {
        throw rejection;
      });
      const ipc = createTabIpc(invoke);

      const error: unknown = await ipc.reload(tabId).catch((cause: unknown) => cause);

      expect(error).toBeInstanceOf(PreviewIpcError);
      expect(error).toMatchObject({ code, message: code });
      expect(calls).toStrictEqual([{ cmd: 'tab_reload', args: { tabId } }]);
    });
  }

  test('retains the pre-tab IPC commands, argument shapes, and results', async () => {
    const { calls, invoke } = recordingInvoke((cmd) =>
      ['preview_broker_status', 'preview_open', 'preview_navigate'].includes(cmd)
        ? status
        : undefined,
    );
    const ipc = createTauriPreviewIpc(invoke);

    expect(await ipc.getStatus()).toStrictEqual(status);
    expect(await ipc.openPreview(url)).toStrictEqual(status);
    expect(await ipc.openPreview(url, bounds)).toStrictEqual(status);
    expect(await ipc.navigate(url)).toStrictEqual(status);
    expect(await ipc.navigate(url, bounds)).toStrictEqual(status);
    expect(ipc.setBounds).toBeFunction();
    expect(await ipc.setBounds?.(bounds)).toBeUndefined();
    expect(await ipc.setVisibility(false)).toBeUndefined();
    expect(await ipc.focusPreview()).toBeUndefined();
    expect(ipc.captureFrozenFrame).toBeUndefined();
    expect(ipc.sendAnnotation).toBeUndefined();
    expect(calls).toStrictEqual([
      { cmd: 'preview_broker_status', args: undefined },
      { cmd: 'preview_open', args: { url } },
      { cmd: 'preview_open', args: { url, bounds } },
      { cmd: 'preview_navigate', args: { url } },
      { cmd: 'preview_navigate', args: { url, bounds } },
      { cmd: 'preview_set_bounds', args: { bounds } },
      { cmd: 'preview_set_visibility', args: { visible: false } },
      { cmd: 'preview_focus', args: { target: 'preview' } },
    ]);
  });
});
