import {
  type CdpDeviceMetrics,
  type CdpScreencastConfig,
  type CdpWheelInput,
  type ConsoleFinding,
  cdpDeviceMetricsSchema,
  cdpScreencastConfigSchema,
  cdpWheelInputSchema,
  type NetworkFinding,
} from '@usagii/shared';
import {
  isAllowedPreviewOrigin,
  PreviewRegistryError,
  type PreviewTargetRegistry,
} from '../preview/target-registry';

/** Minimal WebSocket surface satisfied by Bun's built-in `WebSocket` and test doubles. */
export interface CdpSocketLike {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: string | ArrayBuffer | Uint8Array }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface CdpScreencastFrameEvent {
  readonly data: string;
  readonly sessionId: number;
  readonly metadata?: Record<string, unknown>;
}

export interface BrowserCdpClientOptions {
  readonly createSocket?: (url: string) => CdpSocketLike;
  readonly fetchJson?: (url: string, init?: { signal?: AbortSignal }) => Promise<unknown>;
  readonly rpcTimeoutMs?: number;
  readonly maxFindings?: number;
}

export interface CdpConnectOptions {
  readonly wsUrl?: string;
  readonly targetUrl?: string;
  readonly registry?: PreviewTargetRegistry;
  readonly targetId?: string;
  readonly ownerId?: string;
}

const TRUSTED_DEV_SHELL_PORT = 1420;
const DEFAULT_MAX_FINDINGS = 500;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Enforces R10 target scoping: loopback preview port only, never the Tauri shell (`1420` / `tauri.localhost`). */
export function assertIsolatedPreviewCdpPort(cdpPort: number): void {
  if (
    !Number.isInteger(cdpPort) ||
    cdpPort <= 0 ||
    cdpPort > 65_535 ||
    cdpPort === TRUSTED_DEV_SHELL_PORT
  ) {
    throw new PreviewRegistryError(
      'forbidden_target',
      `refusing non-isolated or trusted-shell CDP port: ${String(cdpPort)}`,
    );
  }
}

/** Validates an explicit CDP WebSocket debugger URL against R10 loopback & preview-origin rules. */
export function assertIsolatedPreviewCdpTarget(
  cdpPort: number,
  wsUrl: string,
  targetUrl?: string,
): void {
  assertIsolatedPreviewCdpPort(cdpPort);
  let parsed: URL;
  try {
    parsed = new URL(wsUrl);
  } catch {
    throw new PreviewRegistryError('forbidden_target', `invalid CDP WebSocket URL: ${wsUrl}`);
  }
  const host = parsed.hostname.toLowerCase();
  const portNum = parsed.port ? Number(parsed.port) : -1;
  if (
    (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') ||
    !LOOPBACK_HOSTS.has(host) ||
    portNum !== cdpPort ||
    portNum === TRUSTED_DEV_SHELL_PORT
  ) {
    throw new PreviewRegistryError(
      'forbidden_target',
      `non-isolated CDP endpoint rejected: ${wsUrl}`,
    );
  }
  if (targetUrl && targetUrl !== 'about:blank' && !isAllowedPreviewOrigin(targetUrl)) {
    throw new PreviewRegistryError(
      'forbidden_target',
      `refusing trusted-shell target URL: ${targetUrl}`,
    );
  }
}

function formatRemoteArg(arg: { value?: unknown; description?: string }): string {
  if (arg.value !== undefined) {
    if (
      typeof arg.value === 'string' ||
      typeof arg.value === 'number' ||
      typeof arg.value === 'boolean'
    ) {
      return String(arg.value);
    }
    try {
      return JSON.stringify(arg.value);
    } catch {
      return arg.description ?? '[object]';
    }
  }
  return arg.description ?? '';
}

function pushBounded<T>(list: T[], item: T, cap: number): void {
  if (list.length >= cap) {
    list.splice(0, list.length - cap + 1);
  }
  list.push(item);
}

/**
 * @primitive BrowserCdpClient
 * @invariants
 * - Zero external dependencies; speaks JSON-RPC over Bun's native `WebSocket` strictly to the isolated preview WebView2 loopback port (enforcing R10 shell isolation and optional `PreviewTargetRegistry.attachExclusive` ownership).
 * - Handles IDE UI plumbing (`Emulation.setDeviceMetricsOverride`, `Page.startScreencast` with immediate `Page.screencastFrameAck`, `Input.dispatchMouseEvent` wheel forwarding) and passive `Runtime.consoleAPICalled` + `Network.requestWillBeSent`/`Network.responseReceived`/`Network.loadingFailed` capture (bounded to `500` entries).
 * - Preserves external radar subscriptions across socket reconnects and re-wires internal CDP handlers cleanly.
 * @consumers `<BrowserPreviewPanel />`, Browser Console & Network Radar, `<WebView2Surface />`
 */
export class BrowserCdpClient {
  private readonly createSocket: (url: string) => CdpSocketLike;
  private readonly fetchJson: (url: string, init?: { signal?: AbortSignal }) => Promise<unknown>;
  private readonly rpcTimeoutMs: number;
  private readonly maxFindings: number;
  private socket: CdpSocketLike | null = null;
  private nextId = 1;
  private readonly pending = new Map<
    number,
    {
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private readonly eventListeners = new Map<
    string,
    Set<(params: Record<string, unknown>) => void>
  >();
  private readonly inflightRequests = new Map<string, { method: string; startMs: number }>();
  private readonly consoleFindings: ConsoleFinding[] = [];
  private readonly networkFindings: NetworkFinding[] = [];
  private readonly consoleListeners = new Set<(finding: ConsoleFinding) => void>();
  private readonly networkListeners = new Set<(finding: NetworkFinding) => void>();
  private screencastUnsub: (() => void) | null = null;
  private passiveRadarWired = false;
  private attachedRegistry: {
    registry: PreviewTargetRegistry;
    targetId: string;
    ownerId: string;
  } | null = null;

  constructor(options: BrowserCdpClientOptions = {}) {
    this.createSocket =
      options.createSocket ?? ((url) => new WebSocket(url) as unknown as CdpSocketLike);
    this.fetchJson =
      options.fetchJson ??
      (async (url, init) => {
        const res = await fetch(url, {
          signal: init?.signal ?? AbortSignal.timeout(this.rpcTimeoutMs),
          redirect: 'error',
        });
        if (!res.ok) throw new Error(`CDP target discovery failed (${res.status})`);
        return res.json();
      });
    this.rpcTimeoutMs = options.rpcTimeoutMs ?? 5000;
    this.maxFindings = options.maxFindings ?? DEFAULT_MAX_FINDINGS;
  }

  async connect(cdpPort: number, options?: CdpConnectOptions): Promise<void> {
    assertIsolatedPreviewCdpPort(cdpPort);
    if (options?.registry && options.targetId) {
      const target = options.registry.getTarget(options.targetId);
      if (target?.isolationVerdict !== 'proven') {
        throw new PreviewRegistryError(
          'automation_blocked',
          'preview target isolation is blocked or unknown',
        );
      }
      if (!isAllowedPreviewOrigin(target.url)) {
        throw new PreviewRegistryError(
          'forbidden_target',
          `refusing trusted-shell target: ${target.url}`,
        );
      }
      const ownerId = options.ownerId ?? 'browser-cdp-client';
      options.registry.attachExclusive(options.targetId, ownerId);
      this.attachedRegistry = { registry: options.registry, targetId: options.targetId, ownerId };
    }

    await this.closeConnectionOnly();

    try {
      let wsUrl = options?.wsUrl;
      let targetUrl = options?.targetUrl;
      if (!wsUrl) {
        const targets = (await this.fetchJson(`http://127.0.0.1:${cdpPort}/json/list`, {
          signal: AbortSignal.timeout(this.rpcTimeoutMs),
        })) as Array<{
          type?: string;
          url?: string;
          webSocketDebuggerUrl?: string;
        }>;
        const page = Array.isArray(targets)
          ? targets.find(
              (t) =>
                t.type === 'page' &&
                Boolean(t.webSocketDebuggerUrl) &&
                (!t.url || t.url === 'about:blank' || isAllowedPreviewOrigin(t.url)),
            )
          : undefined;
        if (!page?.webSocketDebuggerUrl) {
          throw new PreviewRegistryError(
            'unknown_target',
            `no isolated preview target found on port ${cdpPort}`,
          );
        }
        wsUrl = page.webSocketDebuggerUrl;
        targetUrl = page.url;
      }

      assertIsolatedPreviewCdpTarget(cdpPort, wsUrl, targetUrl);
      const socket = this.createSocket(wsUrl);
      this.socket = socket;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const failConnect = (err: Error): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.socket === socket) {
            this.socket = null;
          }
          socket.onopen = null;
          socket.onmessage = null;
          socket.onerror = null;
          socket.onclose = null;
          try {
            socket.close(1000, 'connect_failed');
          } catch {
            // Ignore close errors during failed connect.
          }
          reject(err);
        };
        const timer = setTimeout(() => {
          failConnect(new Error(`CDP WebSocket connect timed out for port ${cdpPort}`));
        }, this.rpcTimeoutMs);

        socket.onopen = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve();
          }
        };
        socket.onerror = () => {
          failConnect(new Error(`CDP WebSocket error on port ${cdpPort}`));
        };
        socket.onclose = () => {
          if (!settled) {
            failConnect(new Error(`CDP WebSocket closed before open on port ${cdpPort}`));
          } else {
            this.rejectAllPending(new Error('CDP socket closed'));
          }
        };
        socket.onmessage = (event) => this.handleMessage(event.data);
      });
    } catch (err) {
      this.detachRegistryAttachment();
      throw err;
    }
  }

  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
  ): Promise<T> {
    const socket = this.socket;
    if (socket?.readyState !== 1) {
      return Promise.reject(new Error('CDP client is not connected'));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP call ${method} timed out`));
      }, this.rpcTimeoutMs);
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  onEvent(method: string, listener: (params: Record<string, unknown>) => void): () => void {
    let set = this.eventListeners.get(method);
    if (!set) {
      set = new Set();
      this.eventListeners.set(method, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  async setDeviceMetricsOverride(input: CdpDeviceMetrics): Promise<void> {
    const metrics = cdpDeviceMetricsSchema.parse(input);
    await this.send('Emulation.setDeviceMetricsOverride', metrics);
  }

  async startScreencast(
    input: CdpScreencastConfig,
    onFrame: (frame: CdpScreencastFrameEvent) => void,
  ): Promise<void> {
    const config = cdpScreencastConfigSchema.parse(input);
    this.screencastUnsub?.();
    this.screencastUnsub = this.onEvent('Page.screencastFrame', (params) => {
      const sessionId = Number(params.sessionId ?? 0);
      if (Number.isFinite(sessionId) && sessionId > 0) {
        void this.send('Page.screencastFrameAck', { sessionId }).catch(() => undefined);
      }
      const data = typeof params.data === 'string' ? params.data : '';
      if (data.length > 0) {
        onFrame({
          data,
          sessionId,
          metadata: (params.metadata ?? undefined) as Record<string, unknown> | undefined,
        });
      }
    });
    await this.send('Page.startScreencast', config);
  }

  async stopScreencast(): Promise<void> {
    this.screencastUnsub?.();
    this.screencastUnsub = null;
    await this.send('Page.stopScreencast', {});
  }

  async dispatchWheel(input: CdpWheelInput): Promise<void> {
    const wheel = cdpWheelInputSchema.parse(input);
    await this.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: wheel.x,
      y: wheel.y,
      deltaX: wheel.deltaX,
      deltaY: wheel.deltaY,
    });
  }

  async enablePassiveRadar(): Promise<void> {
    if (!this.passiveRadarWired) {
      this.passiveRadarWired = true;
      this.onEvent('Runtime.consoleAPICalled', (params) => {
        const rawType = String(params.type ?? 'log');
        const level: ConsoleFinding['level'] =
          rawType === 'warning'
            ? 'warn'
            : rawType === 'error' || rawType === 'info'
              ? rawType
              : 'log';
        const args = Array.isArray(params.args)
          ? (params.args as Array<{ value?: unknown; description?: string }>)
              .map(formatRemoteArg)
              .filter(Boolean)
              .join(' ')
          : '';
        const finding: ConsoleFinding = {
          level,
          text: args || rawType,
          timestampMs: Date.now(),
        };
        pushBounded(this.consoleFindings, finding, this.maxFindings);
        for (const cb of this.consoleListeners) {
          try {
            cb(finding);
          } catch {
            // Isolate subscriber failures from the CDP receive loop.
          }
        }
      });
      this.onEvent('Network.requestWillBeSent', (params) => {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        if (!requestId) return;
        const req = (params.request ?? {}) as { method?: string };
        const tsSec = typeof params.timestamp === 'number' ? params.timestamp : Date.now() / 1000;
        if (this.inflightRequests.size >= this.maxFindings * 2) {
          const firstKey = this.inflightRequests.keys().next().value;
          if (firstKey !== undefined) this.inflightRequests.delete(firstKey);
        }
        this.inflightRequests.set(requestId, {
          method: String(req.method ?? 'GET'),
          startMs: tsSec * 1000,
        });
      });
      this.onEvent('Network.responseReceived', (params) => {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const meta = requestId ? this.inflightRequests.get(requestId) : undefined;
        if (requestId) this.inflightRequests.delete(requestId);
        const resp = (params.response ?? {}) as { url?: string; status?: number };
        const req = (params.request ?? {}) as { method?: string };
        const status = Number(resp.status ?? 0);
        const tsSec = typeof params.timestamp === 'number' ? params.timestamp : undefined;
        const durationMs =
          meta && tsSec !== undefined ? Math.max(0, Math.round(tsSec * 1000 - meta.startMs)) : 0;
        const finding: NetworkFinding = {
          url: String(resp.url ?? ''),
          method: meta?.method ?? String(req.method ?? 'GET'),
          status,
          failed: status >= 400,
          durationMs,
        };
        pushBounded(this.networkFindings, finding, this.maxFindings);
        for (const cb of this.networkListeners) {
          try {
            cb(finding);
          } catch {
            // Isolate subscriber failures from the CDP receive loop.
          }
        }
      });
      this.onEvent('Network.loadingFailed', (params) => {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const meta = requestId ? this.inflightRequests.get(requestId) : undefined;
        if (requestId) this.inflightRequests.delete(requestId);
        const tsSec = typeof params.timestamp === 'number' ? params.timestamp : undefined;
        const durationMs =
          meta && tsSec !== undefined ? Math.max(0, Math.round(tsSec * 1000 - meta.startMs)) : 0;
        const finding: NetworkFinding = {
          url: typeof params.url === 'string' ? params.url : '',
          method: meta?.method ?? 'GET',
          status: 0,
          failed: true,
          durationMs,
        };
        pushBounded(this.networkFindings, finding, this.maxFindings);
        for (const cb of this.networkListeners) {
          try {
            cb(finding);
          } catch {
            // Isolate subscriber failures.
          }
        }
      });
    }
    await this.send('Runtime.enable', {});
    await this.send('Network.enable', {});
  }

  onConsole(listener: (finding: ConsoleFinding) => void): () => void {
    this.consoleListeners.add(listener);
    return () => this.consoleListeners.delete(listener);
  }

  onNetwork(listener: (finding: NetworkFinding) => void): () => void {
    this.networkListeners.add(listener);
    return () => this.networkListeners.delete(listener);
  }

  drainFindings(): { console: ConsoleFinding[]; network: NetworkFinding[] } {
    return {
      console: this.consoleFindings.splice(0),
      network: this.networkFindings.splice(0),
    };
  }

  async dispose(): Promise<void> {
    await this.closeConnectionOnly();
    this.consoleListeners.clear();
    this.networkListeners.clear();
    this.detachRegistryAttachment();
  }

  private async closeConnectionOnly(): Promise<void> {
    this.screencastUnsub?.();
    this.screencastUnsub = null;
    this.passiveRadarWired = false;
    this.rejectAllPending(new Error('CDP client connection reset'));
    this.eventListeners.clear();
    this.inflightRequests.clear();
    const sock = this.socket;
    this.socket = null;
    if (sock) {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, 'disposed');
      } catch {
        // Ignore already-closed sockets.
      }
    }
  }

  private detachRegistryAttachment(): void {
    if (!this.attachedRegistry) return;
    const { registry, targetId, ownerId } = this.attachedRegistry;
    this.attachedRegistry = null;
    try {
      registry.detach(targetId, ownerId);
    } catch {
      // Ignore if target was already unregistered.
    }
  }

  private rejectAllPending(err: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this.pending.clear();
  }

  private handleMessage(raw: string | ArrayBuffer | Uint8Array): void {
    const text =
      typeof raw === 'string'
        ? raw
        : new TextDecoder().decode(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw);
    let msg: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: unknown;
      error?: { message?: string };
    };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(new Error(msg.error.message ?? 'CDP RPC error'));
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }
    if (typeof msg.method === 'string') {
      const listeners = this.eventListeners.get(msg.method);
      if (!listeners) return;
      const params = msg.params ?? {};
      for (const listener of listeners) {
        try {
          listener(params);
        } catch {
          // Never let a single listener break the WebSocket message loop.
        }
      }
    }
  }
}
