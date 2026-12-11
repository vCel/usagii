import {
  type AnnotationSendPreview,
  type AnnotationShape,
  type CssSpaceRect,
  type FrozenFrameMetadata,
  type PreviewTabEvent,
  PreviewTabEventSchema,
  type PreviewTabSnapshot,
} from '@usagii/shared';

export type PreviewErrorCode =
  | 'isolation_blocked'
  | 'already_attached'
  | 'forbidden_target'
  | 'unauthorized_peer'
  | 'stale_navigation'
  | 'port_collision'
  | 'unpinned_baseline'
  | 'unredacted_export_forbidden'
  | 'invalid_url'
  | 'not_frozen'
  | 'find_unsupported'
  | 'favicon_unsupported'
  | 'theme_unsupported'
  | 'unknown_target'
  | 'user_action_required'
  | 'invalid_color_scheme'
  | 'unsupported'
  | 'operation_failed';

const KNOWN_CODES = new Set<PreviewErrorCode>([
  'isolation_blocked',
  'already_attached',
  'forbidden_target',
  'unauthorized_peer',
  'stale_navigation',
  'port_collision',
  'unpinned_baseline',
  'unredacted_export_forbidden',
  'invalid_url',
  'not_frozen',
  'find_unsupported',
  'favicon_unsupported',
  'theme_unsupported',
  'unknown_target',
  'user_action_required',
  'invalid_color_scheme',
  'unsupported',
]);

export type PreviewFeatureAvailability = 'supported' | 'unsupported';

export interface PreviewRuntimeCapabilities {
  readonly favicon: PreviewFeatureAvailability;
  readonly theme: PreviewFeatureAvailability;
  readonly find: PreviewFeatureAvailability;
}

const PREVIEW_TAB_ID_RE = /^preview-\d+$/;

/** Safe code-only error raised across the UI preview IPC boundary. */
export class PreviewIpcError extends Error {
  readonly code: PreviewErrorCode;

  constructor(code: string, message?: string) {
    const safeCode = KNOWN_CODES.has(code as PreviewErrorCode)
      ? (code as PreviewErrorCode)
      : 'operation_failed';
    super(message ?? safeCode);
    this.name = 'PreviewIpcError';
    this.code = safeCode;
  }
}

export interface PreviewBrokerStatusSnapshot {
  readonly targetId: string;
  readonly kind: 'isolated_webview2' | 'pinned_chromium_independent';
  readonly url: string;
  readonly isolationVerdict: 'proven' | 'blocked';
  readonly certificationKind: 'isolated_webview2_brokered' | 'independent_chromium_fidelity';
  readonly isWebView2Certification: boolean;
  readonly isRealDeviceCertification: boolean;
  readonly attachedBy: string | null;
  readonly navigationGeneration: number;
  readonly blockedReasonCode?: string;
  readonly pipeName?: string;
  readonly attachNonce?: string;
}

export interface PreviewViewportBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly physicalX?: number;
  readonly physicalY?: number;
  readonly physicalWidth?: number;
  readonly physicalHeight?: number;
  readonly bottomLeftRadius?: number;
  readonly bottomRightRadius?: number;
}

export interface PreviewDeviceMetrics {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly deviceScaleFactor: number;
  readonly mobile: boolean;
  readonly touch: boolean;
  readonly landscape: boolean;
  readonly screenWidth?: number;
  readonly screenHeight?: number;
  readonly positionX?: number;
  readonly positionY?: number;
}

export interface PreviewTabList {
  readonly tabs: readonly PreviewTabSnapshot[];
  readonly activeTabId: string | null;
}

export interface PreviewIpcPort {
  getStatus(): Promise<PreviewBrokerStatusSnapshot>;
  openPreview(url: string, bounds?: PreviewViewportBounds): Promise<PreviewBrokerStatusSnapshot>;
  navigate(url: string, bounds?: PreviewViewportBounds): Promise<PreviewBrokerStatusSnapshot>;
  setBounds?(bounds: PreviewViewportBounds): Promise<void>;
  setVisibility(visible: boolean): Promise<void>;
  focusPreview(): Promise<void>;
  captureFrozenFrame?(): Promise<FrozenFrameMetadata>;
  sendAnnotation?(payload: {
    preview: AnnotationSendPreview;
    shapes: readonly AnnotationShape[];
    cssMapping: readonly CssSpaceRect[];
  }): Promise<{ annotationId: string }>;
  listTabs?(): Promise<PreviewTabList>;
  openTab?(url?: string): Promise<PreviewTabSnapshot>;
  closeTab?(tabId: string): Promise<void>;
  switchTab?(tabId: string): Promise<void>;
  navigateTab?(tabId: string, url: string): Promise<void>;
  setTabBounds?(tabId: string, bounds: PreviewViewportBounds): Promise<void>;
  setTabVisibility?(tabId: string, visible: boolean): Promise<void>;
  setTabSuspended?(tabId: string, suspended: boolean): Promise<void>;
  back?(tabId: string): Promise<void>;
  forward?(tabId: string): Promise<void>;
  reload?(tabId: string): Promise<void>;
  stop?(tabId: string): Promise<void>;
  hardReload?(tabId: string): Promise<void>;
  openDevtools?(tabId: string): Promise<void>;
  setZoom?(tabId: string, factor: number): Promise<void>;
  clearData?(): Promise<void>;
  find?(
    tabId: string,
    text: string,
    opts: { matchCase: boolean; backwards?: boolean },
  ): Promise<string>;
  setTheme?(scheme: 'light' | 'dark' | 'system'): Promise<void>;
  setDeviceMetrics?(tabId: string, metrics: PreviewDeviceMetrics | null): Promise<void>;
  openExternal?(url: string): Promise<void>;
  captureTabPreview?(tabId?: string): Promise<string>;
  getTabCapabilities?(tabId: string): Promise<PreviewRuntimeCapabilities>;
  subscribeTabEvents?(
    handler: (event: PreviewTabEvent) => void,
  ): (() => void) | Promise<() => void>;
  subscribeKeyRelay?(handler: (key: RelayedKey) => void): (() => void) | Promise<() => void>;
}

/** A shortcut key the native preview relayed while it had focus. */
export interface RelayedKey {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly isComposing: boolean;
}

const RELAYED_FLAGS = ['ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'isComposing'] as const;

function parseRelayedKey(payload: unknown): RelayedKey | null {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (Object.keys(record).length !== RELAYED_FLAGS.length + 1) {
    return null;
  }
  const { key } = record;
  if (typeof key !== 'string' || key.length === 0 || key.length > 32) {
    return null;
  }
  if (!RELAYED_FLAGS.every((flag) => typeof record[flag] === 'boolean')) {
    return null;
  }
  return {
    key,
    ctrlKey: record.ctrlKey as boolean,
    shiftKey: record.shiftKey as boolean,
    altKey: record.altKey as boolean,
    metaKey: record.metaKey as boolean,
    isComposing: record.isComposing as boolean,
  };
}

/** Feeds keys relayed from the native preview into the shell's shortcut dispatcher. */
export async function connectKeyRelay(
  ipc: Pick<PreviewIpcPort, 'subscribeKeyRelay'>,
  shortcuts: { handleRelayedKey(key: RelayedKey): unknown },
): Promise<() => void> {
  if (!ipc.subscribeKeyRelay) {
    return () => undefined;
  }
  return await ipc.subscribeKeyRelay((key) => {
    shortcuts.handleRelayedKey(key);
  });
}

export type TauriInvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
export type TauriListenFn = <T>(
  channel: string,
  handler: (event: { event: string; id: number; payload: T }) => void,
) => Promise<() => void>;

function normalizeRawCode(raw: string): PreviewErrorCode | null {
  const mapped = raw === 'automation_blocked' ? 'isolation_blocked' : raw;
  return KNOWN_CODES.has(mapped as PreviewErrorCode) ? (mapped as PreviewErrorCode) : null;
}

function extractErrorCode(error: unknown): PreviewErrorCode {
  if (typeof error === 'string') {
    return normalizeRawCode(error) ?? 'operation_failed';
  }
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const raw = (error as { code?: unknown }).code;
    if (typeof raw === 'string') {
      return normalizeRawCode(raw) ?? 'operation_failed';
    }
  }
  return 'operation_failed';
}

async function defaultInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const core = (await import('@tauri-apps/api/core')) as {
    invoke: <R>(command: string, payload?: Record<string, unknown>) => Promise<R>;
  };
  return await core.invoke<T>(cmd, args);
}

const defaultListen: TauriListenFn = async (channel, handler) => {
  const { listen } = await import('@tauri-apps/api/event');
  return listen(channel, handler);
};

/** Creates a Tauri IPC bridge mapping UI preview requests to Rust shell commands safely by code. */
export function createTauriPreviewIpc(
  invokeFn?: TauriInvokeFn,
  listenFn?: TauriListenFn,
): PreviewIpcPort {
  const invoke = invokeFn ?? defaultInvoke;
  const listen = listenFn ?? defaultListen;

  async function run<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    try {
      return await invoke<T>(cmd, args);
    } catch (error) {
      const code = extractErrorCode(error);
      throw new PreviewIpcError(code);
    }
  }

  return {
    getStatus: () => run<PreviewBrokerStatusSnapshot>('preview_broker_status'),
    openPreview: (url, bounds) =>
      run<PreviewBrokerStatusSnapshot>('preview_open', bounds ? { url, bounds } : { url }),
    navigate: (url, bounds) =>
      run<PreviewBrokerStatusSnapshot>('preview_navigate', bounds ? { url, bounds } : { url }),
    setBounds: (bounds) => run<void>('preview_set_bounds', { bounds }),
    setVisibility: (visible) => run<void>('preview_set_visibility', { visible }),
    focusPreview: () => run<void>('preview_focus', { target: 'preview' }),
    listTabs: () => run<PreviewTabList>('tab_list'),
    openTab: (url) => run<PreviewTabSnapshot>('tab_open', url === undefined ? undefined : { url }),
    closeTab: (tabId) => run<void>('tab_close', { tabId }),
    switchTab: (tabId) => run<void>('tab_switch', { tabId }),
    navigateTab: (tabId, url) => run<void>('tab_navigate', { tabId, url }),
    setTabBounds: (tabId, bounds) => run<void>('tab_set_bounds', { tabId, bounds }),
    setTabVisibility: (tabId, visible) => run<void>('tab_set_visibility', { tabId, visible }),
    setTabSuspended: (tabId, suspended) => run<void>('tab_set_suspended', { tabId, suspended }),
    back: (tabId) => run<void>('tab_back', { tabId }),
    forward: (tabId) => run<void>('tab_forward', { tabId }),
    reload: (tabId) => run<void>('tab_reload', { tabId }),
    stop: (tabId) => run<void>('tab_stop', { tabId }),
    hardReload: (tabId) => run<void>('tab_hard_reload', { tabId }),
    openDevtools: (tabId) => {
      if (!PREVIEW_TAB_ID_RE.test(tabId)) {
        return Promise.reject(new PreviewIpcError('forbidden_target'));
      }
      return run<void>('tab_open_devtools', { tabId });
    },
    setZoom: (tabId, factor) => run<void>('tab_set_zoom', { tabId, factor }),
    clearData: () => run<void>('tab_clear_data'),
    find: (tabId, text, opts) => run<string>('tab_find', { tabId, text, opts }),
    setTheme: (scheme) => run<void>('tab_set_color_scheme', { scheme }),
    setDeviceMetrics: (tabId, metrics) => run<void>('tab_set_device_metrics', { tabId, metrics }),
    openExternal: (url) => run<void>('open_external', { url }),
    captureTabPreview: (tabId) => run<string>('tab_capture_preview', tabId ? { tabId } : undefined),
    getTabCapabilities: (tabId) => {
      if (!PREVIEW_TAB_ID_RE.test(tabId)) {
        return Promise.reject(new PreviewIpcError('forbidden_target'));
      }
      return run<PreviewRuntimeCapabilities>('tab_runtime_capabilities', { tabId });
    },
    async subscribeTabEvents(handler) {
      try {
        return await listen<unknown>('preview-tab-event', ({ payload }) => {
          const result = PreviewTabEventSchema.safeParse(payload);
          if (result.success) handler(result.data);
        });
      } catch (error) {
        throw new PreviewIpcError(extractErrorCode(error));
      }
    },
    async subscribeKeyRelay(handler) {
      try {
        return await listen<unknown>('preview-key-relay', ({ payload }) => {
          const key = parseRelayedKey(payload);
          if (key) handler(key);
        });
      } catch (error) {
        throw new PreviewIpcError(extractErrorCode(error));
      }
    },
  };
}
