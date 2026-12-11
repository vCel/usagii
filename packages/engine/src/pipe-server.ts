import net from 'node:net';
import {
  type AppearanceSettings,
  type AppearanceState,
  decodeMessage,
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
  ProtocolError,
  type ThemeSnapshot,
} from '@usagii/shared';
import type { AdapterContract } from './adapters/contract';
import { createFakeAdapter } from './adapters/fake/adapter';
import { CONTEXT_INBOUND_TYPES, type ContextInboundMessage } from './context/service';
import { helloAck } from './hello';
import { secureListeningPipe } from './ipc/pipe-dacl';
import {
  SKILLS_IMPORT_INBOUND_TYPES,
  type SkillsImportInboundMessage,
} from './ipc/skills-import-service';
import { EXTENSIBILITY_INBOUND_TYPES, type ExtensibilityInboundMessage } from './m8/service';
import { AUTOMATION_INBOUND_TYPES, type AutomationInboundMessage } from './m9/service';
import { QUALIFICATION_INBOUND_TYPES, type QualificationInboundMessage } from './m10/service';
import { PARALLEL_INBOUND_TYPES, type ParallelInboundMessage } from './parallel/service';
import {
  BROWSER_TABS_INBOUND_TYPES,
  type BrowserTabsInboundMessage,
} from './preview/browser-tabs-service';
import { PROVIDER_INBOUND_TYPES, type ProviderInboundMessage } from './providers/service';
import { type ThemeImportRequest, toAppearanceWireError } from './theme/appearance-service';
import { OPTIONAL_TOOLS_INBOUND_TYPES, type OptionalToolsInboundMessage } from './tools/service';
import { DURABLE_INBOUND_TYPES, type DurableInboundMessage } from './turns/durable-chat';
import { WORKSPACE_INBOUND_TYPES, type WorkspaceInboundMessage } from './workspace/service';

/** Upper bound for `engine.quit` drain waits; matches the `drainTimeoutMs` schema maximum. */
const MAX_QUIT_DRAIN_MS = 30_000;

/** Injectable appearance port accepted by {@link EnginePipeServer}. */
export interface EnginePipeAppearancePort {
  readonly getState: () => Promise<AppearanceState>;
  readonly updateSettings: (settings: AppearanceSettings) => Promise<AppearanceState>;
  readonly scanThemes: () => Promise<readonly unknown[]>;
  readonly importTheme: (request: ThemeImportRequest) => Promise<ThemeSnapshot>;
  readonly deleteTheme: (themeId: string) => Promise<AppearanceState>;
}

/** Injectable durable chat port accepted by {@link EnginePipeServer}. */
export interface EnginePipeChatPort {
  /**
   * `context.signal` aborts when the sending connection closes (a `--mcp-spawn-bridge`
   * `genui.bridge.call` uses one connection per call, so a drop cancels its pending card).
   */
  readonly handleCommand: (
    msg: DurableInboundMessage,
    context?: { readonly signal?: AbortSignal },
  ) => Promise<Message>;
  readonly abortAll: () => Promise<void>;
  readonly subscribeGenUi?: (listener: (msg: Message) => void) => () => void;
}

/** Injectable M4 workspace/git/explorer/PTY port accepted by {@link EnginePipeServer}. */
export interface EnginePipeWorkspacePort {
  readonly handleCommand: (msg: WorkspaceInboundMessage) => Promise<Message>;
  readonly disposeAll: () => Promise<void>;
}

/** Injectable M6 provider registry and harness roster port accepted by {@link EnginePipeServer}. */
export interface EnginePipeProviderPort {
  readonly handleCommand: (msg: ProviderInboundMessage) => Promise<Message>;
}

/** Injectable M7 parallel worktree, walkthrough, Fusion, and scoped forge port accepted by {@link EnginePipeServer}. */
export interface EnginePipeParallelPort {
  readonly handleCommand: (msg: ParallelInboundMessage) => Promise<Message>;
}

/** Injectable M8 computer use, one-use vault, minimal-env MCP, and plugin block port accepted by {@link EnginePipeServer}. */
export interface EnginePipeExtensibilityPort {
  readonly handleCommand: (msg: ExtensibilityInboundMessage) => Promise<Message>;
  readonly abortAll: (reason?: string) => Promise<void>;
}

/** Injectable M9 paired clients, remote workers, DAG workflows, schedules and bot bridges port accepted by {@link EnginePipeServer}. */
export interface EnginePipeAutomationPort {
  readonly handleCommand: (msg: AutomationInboundMessage) => Promise<Message>;
}

/** Injectable M10 qualification, backup/restore, signed updates, and benchmark port accepted by {@link EnginePipeServer}. */
export interface EnginePipeQualificationPort {
  readonly handleCommand: (msg: QualificationInboundMessage) => Promise<Message>;
}

/** Injectable M11 per-project browser tab persistence port accepted by {@link EnginePipeServer}. */
export interface EnginePipeBrowserTabsPort {
  readonly handleCommand: (msg: BrowserTabsInboundMessage) => Promise<Message>;
}

/** Injectable Zero-Spike Context & Caching port accepted by {@link EnginePipeServer}. */
export interface EnginePipeContextPort {
  readonly handleCommand: (msg: ContextInboundMessage) => Promise<Message>;
}

/**
 * @primitive EnginePipeOptionalToolsPort
 * @invariants
 * - Dispatches `OPTIONAL_TOOLS_INBOUND_TYPES` (`tools.optional.probe`, `tools.optional.install`, `tools.optional.schemas.get`) without probing on server startup.
 * - Fails explicitly with `optional_tools_unavailable` or `worker_failed` without leaking internal exception messages or file paths.
 * @consumers `EnginePipeServer`, `main.ts`, `OptionalToolsService`
 */
export interface EnginePipeOptionalToolsPort {
  readonly handleCommand: (msg: OptionalToolsInboundMessage) => Promise<Message>;
}

/**
 * @primitive EnginePipeSkillsImportPort
 * @invariants
 * - Dispatches `SKILLS_IMPORT_INBOUND_TYPES` (`skills.list`, `projects.importExternal`).
 * - An absent port answers `skills_import_unavailable`; a thrown handler answers `worker_failed` without
 *   leaking exception messages or file paths.
 * @consumers `EnginePipeServer`, `main.ts`, `SkillsImportService`
 */
export interface EnginePipeSkillsImportPort {
  readonly handleCommand: (msg: SkillsImportInboundMessage) => Promise<Message>;
}

/** Configuration options for {@link EnginePipeServer}. */
export interface EnginePipeServerOptions {
  readonly pipeName: string;
  /** Called after engine.quit has drained active streams and closed the server. */
  readonly onQuit?: () => void;
  /** Optional appearance service handling profile theme and settings commands. */
  readonly appearance?: EnginePipeAppearancePort;
  /** Optional durable chat service handling persistent threads, turns, blobs, search and grants. */
  readonly chat?: EnginePipeChatPort;
  /** Optional M4 workspace service handling project import, explorer, Git and PTY terminals. */
  readonly workspace?: EnginePipeWorkspacePort;
  /** Optional M6 provider registry and 29-target harness roster service. */
  readonly providers?: EnginePipeProviderPort;
  /** Optional M7 parallel worktree, walkthrough, Fusion, and scoped forge service. */
  readonly parallel?: EnginePipeParallelPort;
  /** Optional M8 extensibility broker service. */
  readonly extensibility?: EnginePipeExtensibilityPort;
  /** Optional M9 automation, remote, schedule and bridge service. */
  readonly automation?: EnginePipeAutomationPort;
  /** Optional M10 qualification, backup/restore, signed update and benchmark service. */
  readonly qualification?: EnginePipeQualificationPort;
  /** Optional M11 browser tabs persistence service. */
  readonly browserTabs?: EnginePipeBrowserTabsPort;
  /** Optional Zero-Spike Context & Caching service. */
  readonly context?: EnginePipeContextPort;
  /** Optional on-demand tool discovery, install, and schema gating service. */
  readonly optionalTools?: EnginePipeOptionalToolsPort;
  /** Optional shared skills listing and external project import service. */
  readonly skillsImport?: EnginePipeSkillsImportPort;
}

interface ActiveStream {
  readonly adapter: AdapterContract;
  done: Promise<void>;
  aborted: boolean;
}

/**
 * @primitive EnginePipeServer (engine IPC server)
 * @invariants Validated NDJSON named-pipe server for the Usagii per-user engine (R2, R3, R4).
 * Every inbound line is validated through `@usagii/shared` `decodeMessage` before dispatch, so
 * schema rules (for example worktree-relative paths) are enforced here. `engine.quit` replies
 * `engine.status { state: 'draining' }`, aborts every active stream, then waits for them for at
 * most `drainTimeoutMs`, clamped to `MAX_QUIT_DRAIN_MS` (30,000 ms) where the timer is armed
 * and cleared once the wait settles; that bound covers only the drain wait, not `abortAll()` or
 * `close()`, after which `onQuit` runs.
 * @consumers `main.ts` (engine entry), `src-tauri/src/supervisor.rs` (pipe client),
 * `pipe-server.test.ts`, `m10-qualification.test.ts`
 */
export class EnginePipeServer {
  private readonly pipeName: string;
  private readonly onQuit?: () => void;
  private readonly appearance?: EnginePipeAppearancePort;
  private readonly chat?: EnginePipeChatPort;
  private readonly workspace?: EnginePipeWorkspacePort;
  private readonly providers?: EnginePipeProviderPort;
  private readonly parallel?: EnginePipeParallelPort;
  private readonly extensibility?: EnginePipeExtensibilityPort;
  private readonly automation?: EnginePipeAutomationPort;
  private readonly qualification?: EnginePipeQualificationPort;
  private readonly browserTabs?: EnginePipeBrowserTabsPort;
  private readonly context?: EnginePipeContextPort;
  private readonly optionalTools?: EnginePipeOptionalToolsPort;
  private readonly skillsImport?: EnginePipeSkillsImportPort;
  private readonly server: net.Server;
  private readonly sockets = new Set<net.Socket>();
  /** Per-connection close signal (aborted on `close`/`error`); weakly held, no cleanup needed. */
  private readonly connectionSignals = new WeakMap<net.Socket, AbortSignal>();
  private readonly streams = new Map<string, ActiveStream>();
  private state: 'running' | 'draining' = 'running';
  private closed = false;
  private seqCounter = 0;
  private unsubscribeGenUi?: () => void;

  constructor(options: EnginePipeServerOptions) {
    this.pipeName = options.pipeName;
    this.onQuit = options.onQuit;
    this.appearance = options.appearance;
    this.chat = options.chat;
    this.workspace = options.workspace;
    this.providers = options.providers;
    this.parallel = options.parallel;
    this.extensibility = options.extensibility;
    this.automation = options.automation;
    this.qualification = options.qualification;
    this.browserTabs = options.browserTabs;
    this.context = options.context;
    this.optionalTools = options.optionalTools;
    this.skillsImport = options.skillsImport;
    this.server = net.createServer((socket) => this.handleConnection(socket));
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const onErr = (err: Error) => {
        this.server.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        this.server.off('error', onErr);
        try {
          // Owner-only DACL before any frame is served; fail closed.
          secureListeningPipe(this.pipeName);
          this.unsubscribeGenUi = this.chat?.subscribeGenUi?.((msg) => this.broadcast(msg));
          resolve();
        } catch (error) {
          this.server.close();
          reject(error);
        }
      };
      this.server.once('error', onErr);
      this.server.once('listening', onListen);
      this.server.listen(this.pipeName);
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeGenUi?.();
    this.unsubscribeGenUi = undefined;
    await this.abortAll();
    for (const sock of this.sockets) {
      sock.end();
      sock.destroy();
    }
    this.sockets.clear();
    await new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
  }

  private nextId(prefix: string): string {
    this.seqCounter++;
    return `${prefix}-${this.seqCounter}`;
  }

  private send(socket: net.Socket, msg: Message): void {
    if (socket.destroyed || !socket.writable) return;
    socket.write(`${encodeMessage(msg)}\n`);
  }

  private broadcast(msg: Message): void {
    const wire = `${encodeMessage(msg)}\n`;
    for (const sock of this.sockets) {
      if (!sock.destroyed && sock.writable) {
        sock.write(wire);
      }
    }
  }

  private handleConnection(socket: net.Socket): void {
    this.sockets.add(socket);
    const connectionClosed = new AbortController();
    this.connectionSignals.set(socket, connectionClosed.signal);
    let buffer = '';

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx = buffer.indexOf('\n');
      while (idx !== -1) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (line.length > 0) {
          void this.handleLine(socket, line);
        }
        idx = buffer.indexOf('\n');
      }
    });

    socket.on('close', () => {
      this.sockets.delete(socket);
      connectionClosed.abort();
    });
    socket.on('error', () => {
      this.sockets.delete(socket);
      connectionClosed.abort();
    });
  }

  private async handleLine(socket: net.Socket, line: string): Promise<void> {
    let msg: Message;
    try {
      msg = decodeMessage(line);
    } catch (error) {
      const code = error instanceof ProtocolError ? error.code : 'malformed';
      const message = error instanceof Error ? error.message.slice(0, 1000) : 'invalid frame';
      this.send(socket, {
        v: PROTOCOL_VERSION,
        id: this.nextId('err'),
        type: 'error',
        payload: { code, message },
      });
      return;
    }

    switch (msg.type) {
      case 'hello':
        this.send(socket, helloAck(msg.id, process.pid));
        return;

      case 'engine.status.get':
        this.send(socket, {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'engine.status',
          payload: { state: this.state, activeStreams: this.streams.size },
        });
        return;

      case 'stream.start': {
        if (this.state === 'draining') {
          this.send(socket, {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'error',
            payload: { code: 'draining', message: 'engine is draining' },
          });
          return;
        }
        const { streamId, seed, tokensPerSecond, maxTokens } = msg.payload;
        if (this.streams.has(streamId)) {
          this.send(socket, {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'error',
            payload: { code: 'stream_exists', message: `stream "${streamId}" already active` },
          });
          return;
        }
        this.startFakeStream(streamId, seed, tokensPerSecond, maxTokens);
        return;
      }

      case 'stream.stop': {
        const active = this.streams.get(msg.payload.streamId);
        if (active) {
          await active.adapter.requestStop();
        }
        return;
      }

      case 'abort.all':
        await this.abortAll();
        return;

      case 'engine.quit':
        await this.handleQuit(socket, msg.id, msg.payload.drainTimeoutMs);
        return;

      case 'appearance.state.get':
      case 'appearance.settings.update':
      case 'theme.scan':
      case 'theme.import.file':
      case 'theme.delete':
        await this.handleAppearanceCommand(socket, msg);
        return;

      default:
        if (DURABLE_INBOUND_TYPES.has(msg.type)) {
          if (this.chat === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'chat_unavailable',
                message: 'Durable chat service is unavailable.',
              },
            });
            return;
          }
          if (this.state === 'draining' && msg.type === 'thread.send') {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'draining', message: 'engine is draining' },
            });
            return;
          }
          try {
            const signal = this.connectionSignals.get(socket);
            const reply = await this.chat.handleCommand(
              msg as DurableInboundMessage,
              signal ? { signal } : undefined,
            );
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'chat operation failed' },
            });
          }
          return;
        }
        if (WORKSPACE_INBOUND_TYPES.has(msg.type)) {
          if (this.workspace === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'workspace_unavailable',
                message: 'Workspace service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.workspace.handleCommand(msg as WorkspaceInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'workspace operation failed' },
            });
          }
          return;
        }
        if (PROVIDER_INBOUND_TYPES.has(msg.type)) {
          if (this.providers === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'providers_unavailable',
                message: 'Provider registry service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.providers.handleCommand(msg as ProviderInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'provider operation failed' },
            });
          }
          return;
        }
        if (PARALLEL_INBOUND_TYPES.has(msg.type)) {
          if (this.parallel === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'parallel_unavailable',
                message: 'Parallel & Fusion service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.parallel.handleCommand(msg as ParallelInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'parallel operation failed' },
            });
          }
          return;
        }
        if (EXTENSIBILITY_INBOUND_TYPES.has(msg.type)) {
          if (this.extensibility === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'extensibility_unavailable',
                message: 'Extensibility broker service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.extensibility.handleCommand(
              msg as ExtensibilityInboundMessage,
            );
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'extensibility operation failed' },
            });
          }
          return;
        }
        if (AUTOMATION_INBOUND_TYPES.has(msg.type)) {
          if (this.automation === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'automation_unavailable',
                message: 'Automation service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.automation.handleCommand(msg as AutomationInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'automation operation failed' },
            });
          }
          return;
        }
        if (SKILLS_IMPORT_INBOUND_TYPES.has(msg.type)) {
          if (this.skillsImport === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'skills_import_unavailable',
                message: 'Skills and project import service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.skillsImport.handleCommand(msg as SkillsImportInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'skills or import operation failed' },
            });
          }
          return;
        }
        if (QUALIFICATION_INBOUND_TYPES.has(msg.type)) {
          if (this.qualification === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'qualification_unavailable',
                message: 'Qualification service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.qualification.handleCommand(
              msg as QualificationInboundMessage,
            );
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'qualification operation failed' },
            });
          }
          return;
        }
        if (BROWSER_TABS_INBOUND_TYPES.has(msg.type)) {
          if (this.browserTabs === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'browser_tabs_unavailable',
                message: 'Browser tabs service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.browserTabs.handleCommand(msg as BrowserTabsInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'browser tabs operation failed' },
            });
          }
          return;
        }
        if (CONTEXT_INBOUND_TYPES.has(msg.type)) {
          if (this.context === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'context_unavailable',
                message: 'Context & cache service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.context.handleCommand(msg as ContextInboundMessage);
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'context operation failed' },
            });
          }
          return;
        }
        if (OPTIONAL_TOOLS_INBOUND_TYPES.has(msg.type)) {
          if (this.optionalTools === undefined) {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: {
                code: 'optional_tools_unavailable',
                message: 'Optional tools service is unavailable.',
              },
            });
            return;
          }
          try {
            const reply = await this.optionalTools.handleCommand(
              msg as OptionalToolsInboundMessage,
            );
            this.send(socket, reply);
          } catch {
            this.send(socket, {
              v: PROTOCOL_VERSION,
              id: msg.id,
              type: 'error',
              payload: { code: 'worker_failed', message: 'optional tools operation failed' },
            });
          }
          return;
        }
        this.send(socket, {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'error',
          payload: { code: 'unsupported_inbound', message: `engine does not accept "${msg.type}"` },
        });
    }
  }

  private async handleAppearanceCommand(
    socket: net.Socket,
    msg: Extract<
      Message,
      {
        readonly type:
          | 'appearance.state.get'
          | 'appearance.settings.update'
          | 'theme.scan'
          | 'theme.import.file'
          | 'theme.delete';
      }
    >,
  ): Promise<void> {
    if (this.appearance === undefined) {
      this.send(socket, {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: {
          code: 'appearance_unavailable',
          message: 'Appearance service is unavailable.',
        },
      });
      return;
    }

    try {
      switch (msg.type) {
        case 'appearance.state.get': {
          const state = await this.appearance.getState();
          this.send(socket, {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'appearance.state',
            payload: state,
          });
          return;
        }
        case 'appearance.settings.update': {
          const state = await this.appearance.updateSettings(msg.payload.settings);
          this.send(socket, {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'appearance.state',
            payload: state,
          });
          return;
        }
        case 'theme.scan': {
          const entries = await this.appearance.scanThemes();
          const reply = decodeMessage({
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'theme.scan.result',
            payload: { entries },
          });
          this.send(socket, reply);
          return;
        }
        case 'theme.import.file': {
          const theme = await this.appearance.importTheme(msg.payload);
          this.send(socket, {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'theme.import.result',
            payload: { theme },
          });
          return;
        }
        case 'theme.delete': {
          const state = await this.appearance.deleteTheme(msg.payload.themeId);
          this.send(socket, {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'appearance.state',
            payload: state,
          });
          return;
        }
      }
    } catch (error) {
      const wireError = toAppearanceWireError(error);
      this.send(socket, {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: wireError,
      });
    }
  }

  private startFakeStream(
    streamId: string,
    seed: number,
    tokensPerSecond: number,
    maxTokens: number,
  ): void {
    const adapter = createFakeAdapter({
      seed,
      tokenCount: maxTokens,
      tokensPerSec: tokensPerSecond,
    });
    const entry: ActiveStream = {
      adapter,
      aborted: false,
      done: Promise.resolve(),
    };
    const done = (async () => {
      try {
        for await (const ev of adapter.start(
          { turnId: streamId, prompt: 'fake' },
          { mode: 'ask' },
        )) {
          if (ev.kind === 'text') {
            this.broadcast({
              v: PROTOCOL_VERSION,
              id: this.nextId('tok'),
              type: 'stream.token',
              payload: { streamId, seq: ev.tokenIndex, text: ev.text },
            });
          }
        }
        const settled = await adapter.settle();
        const reason = entry.aborted ? 'aborted' : settled.outcome;
        this.broadcast({
          v: PROTOCOL_VERSION,
          id: this.nextId('set'),
          type: 'stream.settled',
          payload: {
            streamId,
            reason,
            usage: { outputTokens: settled.usage.outputTokens },
          },
        });
      } finally {
        this.streams.delete(streamId);
      }
    })();
    entry.done = done;
    this.streams.set(streamId, entry);
  }

  private async abortAll(): Promise<void> {
    const entries = [...this.streams.values()];
    for (const entry of entries) {
      entry.aborted = true;
    }
    await Promise.all([
      ...entries.map((e) => e.adapter.requestStop()),
      this.chat ? this.chat.abortAll() : Promise.resolve(),
      this.extensibility ? this.extensibility.abortAll('global_abort') : Promise.resolve(),
    ]);
  }

  private async handleQuit(
    socket: net.Socket,
    reqId: string,
    drainTimeoutMs: number,
  ): Promise<void> {
    this.state = 'draining';
    const wire = `${encodeMessage({
      v: PROTOCOL_VERSION,
      id: reqId,
      type: 'engine.status',
      payload: { state: 'draining', activeStreams: this.streams.size },
    })}\n`;
    if (!socket.destroyed && socket.writable) {
      await new Promise<void>((resolve) => {
        socket.write(wire, () => resolve());
      });
    }
    const activeDone = Promise.all([...this.streams.values()].map((e) => e.done));
    await this.abortAll();
    // The schema already bounds this; clamp again and drain in fixed-size ticks so no
    // caller-controlled duration is ever passed to `setTimeout`.
    const drainMs = Math.min(Math.max(0, Math.trunc(drainTimeoutMs) || 0), MAX_QUIT_DRAIN_MS);
    if (drainMs > 0) {
      const QUIT_DRAIN_TICK_MS = 10;
      let settled = false;
      let tickTimer: ReturnType<typeof setTimeout> | undefined;
      let wakeTick: (() => void) | undefined;
      void activeDone.finally(() => {
        settled = true;
        if (tickTimer !== undefined) {
          clearTimeout(tickTimer);
          tickTimer = undefined;
        }
        wakeTick?.();
      });
      const deadline = Date.now() + drainMs;
      const maxTicks = Math.ceil(MAX_QUIT_DRAIN_MS / QUIT_DRAIN_TICK_MS);
      for (let tick = 0; tick < maxTicks && !settled && Date.now() < deadline; tick += 1) {
        await new Promise<void>((resolve) => {
          wakeTick = resolve;
          tickTimer = setTimeout(() => {
            tickTimer = undefined;
            wakeTick = undefined;
            resolve();
          }, QUIT_DRAIN_TICK_MS);
        });
      }
    }
    await new Promise((r) => setTimeout(r, 20));
    await this.close();
    this.onQuit?.();
  }
}
