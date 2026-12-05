import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  decodeMessage,
  encodeMessage,
  GENUI_BRIDGE_TOOL_NAMES,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { readEnvWithLegacy } from '../adapters/env-access';
import type { AcpMcpServerEntry } from '../context/mcp-gate';
import { buildGenUiMcpTools } from '../genui/semantic-tool-schemas';
import { ENGINE_VERSION } from '../hello';

declare const USAGII_STANDALONE: boolean;

export const SUBAGENT_BRIDGE_SERVER_NAME = 'usagii-subagents';
export const SUBAGENT_BRIDGE_PIPE_ENV = 'USAGII_SUBAGENT_PIPE';
export const SUBAGENT_BRIDGE_TOKEN_ENV = 'USAGII_SUBAGENT_TOKEN';
/**
 * Per-turn env var listing the tools this bridge instance serves on `tools/list`
 * (comma-separated `BridgeToolName`s). Absent = `spawn_subagent` only (pre-GenUI bridges). It
 * only shapes the listing: the engine re-checks every call against the token session's scope.
 */
export const SUBAGENT_BRIDGE_TOOLS_ENV = 'USAGII_SUBAGENT_TOOLS';

export type GenUiBridgeToolName = (typeof GENUI_BRIDGE_TOOL_NAMES)[number];
export type BridgeToolName = 'spawn_subagent' | GenUiBridgeToolName;
/** The GenUI tools the bridge can serve, in catalog order. */
export const GENUI_BRIDGE_MCP_TOOL_NAMES: readonly GenUiBridgeToolName[] = GENUI_BRIDGE_TOOL_NAMES;
const CANONICAL_BRIDGE_TOOLS: readonly BridgeToolName[] = [
  'spawn_subagent',
  ...GENUI_BRIDGE_TOOL_NAMES,
];
const GENUI_TOOL_SET: ReadonlySet<string> = new Set(GENUI_BRIDGE_TOOL_NAMES);

function isGenUiBridgeTool(name: unknown): name is GenUiBridgeToolName {
  return typeof name === 'string' && GENUI_TOOL_SET.has(name);
}

/**
 * Parses `USAGII_SUBAGENT_TOOLS` into the canonical-ordered, de-duplicated tool set. Unknown names
 * are dropped; an absent value means `spawn_subagent` only.
 */
export function parseBridgeTools(raw: string | undefined): readonly BridgeToolName[] {
  if (raw === undefined) return ['spawn_subagent'];
  const requested = new Set(raw.split(',').map((part) => part.trim()));
  return CANONICAL_BRIDGE_TOOLS.filter((name) => requested.has(name));
}

export interface GenUiBridgeRequest {
  readonly tool: GenUiBridgeToolName;
  readonly arguments: Readonly<Record<string, unknown>>;
}

export interface GenUiBridgeReply {
  readonly ok: boolean;
  readonly status: 'answered' | 'rendered' | 'cancelled' | 'refused' | 'invalid';
  readonly answer?: Readonly<Record<string, unknown>>;
  readonly errorCode?: string;
  readonly summary?: string;
}

/**
 * Forwards one GenUI tool call to the engine. `signal` aborts when the MCP client cancels the
 * request (`notifications/cancelled`) or the bridge's stdin closes; the transport must then drop
 * the engine connection (which cancels the pending card) and never fabricate an answer.
 */
export type GenUiBridgeTransport = (
  request: GenUiBridgeRequest,
  signal: AbortSignal,
) => Promise<GenUiBridgeReply>;

export interface SpawnBridgeRequest {
  readonly profileId: string;
  readonly task: string;
  readonly stepLabels?: readonly string[];
  readonly claimFilePaths?: readonly string[];
}

export interface SpawnBridgeReply {
  readonly ok: boolean;
  readonly runId?: string;
  readonly status: 'completed' | 'failed' | 'cancelled' | 'refused';
  readonly summary: string;
  readonly errorCode?: string;
  readonly returnTokens?: number;
}

export type SpawnBridgeTransport = (request: SpawnBridgeRequest) => Promise<SpawnBridgeReply>;

/** Per-turn env var carrying the live concurrency cap (`1..4`) into the bridge's tool description. */
export const SUBAGENT_BRIDGE_MAX_PARALLEL_ENV = 'USAGII_SUBAGENT_MAX_PARALLEL';
/** Hard ceiling mirrored from `SUBAGENT_MAX_PARALLEL` / `SUBAGENT_MAX_SWARM_CONCURRENCY`. */
const SPAWN_TOOL_MAX_PARALLEL_CEILING = 4;

/** Parses a `1..4` cap (number or env string); anything else yields `undefined` ("up to 4"). */
function normalizeMaxParallel(value: unknown): number | undefined {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n)) return undefined;
  if (n < 1 || n > SPAWN_TOOL_MAX_PARALLEL_CEILING) return undefined;
  return n;
}

/**
 * Builds the `spawn_subagent` description, including the fan-out heuristic for the parent model.
 * Over-cap calls are rejected immediately (`max_parallel_exceeded`), never queued.
 */
function buildSpawnSubagentDescription(maxParallel: number | undefined): string {
  const cap =
    maxParallel === undefined
      ? `up to ${String(SPAWN_TOOL_MAX_PARALLEL_CEILING)}`
      : maxParallel === 1
        ? '1 (sequential only)'
        : String(maxParallel);
  return [
    'Delegates a focused subtask to a Usagii subagent worker (depth 1, bounded <=300-token summary). Read-only roles (explore, review, verify) need no file claims; write roles (implement) must declare worktree-relative claimFilePaths.',
    'Prefer doing small tasks yourself. Default to ONE worker at a time.',
    'Issue several spawn_subagent calls in parallel only for independent subtasks with disjoint claimFilePaths and no ordering dependency between them.',
    `Max parallel workers: ${cap}. Calls beyond the cap are rejected immediately (errorCode max_parallel_exceeded), not queued; wait for a running worker to finish before retrying.`,
  ].join(' ');
}

/**
 * @primitive buildSpawnSubagentMcpTool
 * @invariants Returns the frozen JSON Schema descriptor for `spawn_subagent`; `maxParallel` (`1..4`)
 * is stated in the description, an invalid/absent value reads "up to 4". Input schema is fixed.
 * @consumers `createMcpSpawnBridgeHandler` (`tools/list`), `packages/engine/test/mcp-spawn-bridge.test.ts`
 */
export function buildSpawnSubagentMcpTool(maxParallel?: number) {
  return Object.freeze({
    name: 'spawn_subagent' as const,
    description: buildSpawnSubagentDescription(normalizeMaxParallel(maxParallel)),
    inputSchema: SPAWN_SUBAGENT_INPUT_SCHEMA,
  });
}

const SPAWN_SUBAGENT_INPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['profileId', 'task'],
  properties: {
    profileId: {
      type: 'string',
      minLength: 1,
      maxLength: 64,
      description: 'Subagent profile id (e.g. explore, implement, review, verify).',
    },
    task: {
      type: 'string',
      minLength: 1,
      maxLength: 16384,
      description: 'Focused instructions for the child worker.',
    },
    stepLabels: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: { type: 'string', minLength: 1, maxLength: 160 },
      description: 'Optional 1-5 short progress step labels.',
    },
    claimFilePaths: {
      type: 'array',
      maxItems: 64,
      items: { type: 'string', minLength: 1, maxLength: 1024 },
      description: 'Worktree-relative file paths the worker will edit (required for write roles).',
    },
  },
};

/**
 * JSON Schema descriptor for `spawn_subagent` without a known cap (description says "up to 4").
 * The bridge serves `buildSpawnSubagentMcpTool(<per-turn cap>)` on `tools/list` instead.
 */
export const SPAWN_SUBAGENT_MCP_TOOL = buildSpawnSubagentMcpTool();

/**
 * @primitive buildSpawnBridgeMcpEntry
 * @invariants Builds an `AcpMcpServerEntry` that launches the engine binary itself in
 * `--mcp-spawn-bridge` mode (argv only, zero shell) with per-turn `USAGII_SUBAGENT_PIPE` and
 * `USAGII_SUBAGENT_TOKEN` env vars, plus `USAGII_SUBAGENT_MAX_PARALLEL` when a valid `1..4`
 * `maxParallel` is given (stated in the `spawn_subagent` description), plus
 * `USAGII_SUBAGENT_TOOLS` (the served tool list) when `tools` is given. Must be appended after
 * `gateMcpServersForTurn` so the secret env is preserved and survives cross-provider switches.
 * Only built when subagents are enabled for the turn (persisted `enableSubagents` or dev override)
 * or GenUI MCP tools are wanted (`buildTurnMcpServersWithSubagentBridge`).
 * @consumers `buildTurnMcpServersWithSubagentBridge`, `packages/engine/test/mcp-spawn-bridge.test.ts`
 */
export function buildSpawnBridgeMcpEntry(input: {
  readonly pipeName: string;
  readonly token: string;
  /** Live concurrency cap (`1..4`) surfaced in the tool description; omitted when invalid. */
  readonly maxParallel?: number;
  /** Tools to list on `tools/list`; omitted = `spawn_subagent` only (no env var written). */
  readonly tools?: readonly BridgeToolName[];
  readonly standalone?: boolean;
  readonly execPath?: string;
  readonly mainEntryPath?: string;
}): AcpMcpServerEntry {
  const isStandalone =
    input.standalone ?? (typeof USAGII_STANDALONE !== 'undefined' && USAGII_STANDALONE);
  const command = input.execPath ?? process.execPath;
  const args = isStandalone
    ? ['--mcp-spawn-bridge']
    : [input.mainEntryPath ?? resolve(import.meta.dir, '../main.ts'), '--mcp-spawn-bridge'];
  const maxParallel = normalizeMaxParallel(input.maxParallel);
  return {
    name: SUBAGENT_BRIDGE_SERVER_NAME,
    command,
    args,
    env: {
      [SUBAGENT_BRIDGE_PIPE_ENV]: input.pipeName,
      [SUBAGENT_BRIDGE_TOKEN_ENV]: input.token,
      ...(maxParallel !== undefined
        ? { [SUBAGENT_BRIDGE_MAX_PARALLEL_ENV]: String(maxParallel) }
        : {}),
      ...(input.tools !== undefined
        ? { [SUBAGENT_BRIDGE_TOOLS_ENV]: parseBridgeTools(input.tools.join(',')).join(',') }
        : {}),
    },
  };
}

/**
 * Sends one authenticated frame over a fresh engine pipe connection and resolves with the first
 * reply whose id matches (`accept` maps it; `undefined` keeps waiting), ignoring unsolicited
 * broadcasts (`subagent.update`, `ui_spec_patch`, `queue.updated`, ...). The connection is
 * destroyed on settle; `signal` destroys it early (the engine sees the close and cancels).
 */
function requestEnginePipe<T>(input: {
  readonly pipeName: string;
  readonly message: Message;
  readonly accept: (msg: Message) => T | undefined;
  readonly timeoutMs?: number;
  readonly timeoutMessage?: string;
  readonly closedMessage: string;
  readonly signal?: AbortSignal;
  readonly onAbort?: () => T;
}): Promise<T> {
  const wire = `${encodeMessage(input.message)}\n`;
  return new Promise<T>((resolveReply, rejectReply) => {
    let settled = false;
    let buffer: Buffer = Buffer.alloc(0);
    const socket = net.createConnection(input.pipeName);
    const timer =
      input.timeoutMs !== undefined
        ? setTimeout(() => {
            finishError(new Error(input.timeoutMessage ?? 'engine pipe request timed out'));
          }, input.timeoutMs)
        : undefined;

    const onSignal = (): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (input.onAbort) resolveReply(input.onAbort());
      else rejectReply(new Error('engine pipe request aborted'));
    };

    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      input.signal?.removeEventListener('abort', onSignal);
      socket.removeAllListeners();
      socket.destroy();
    };

    const finishOk = (reply: T): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveReply(reply);
    };

    const finishError = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectReply(err);
    };

    if (input.signal?.aborted) {
      onSignal();
      return;
    }
    input.signal?.addEventListener('abort', onSignal, { once: true });

    socket.on('connect', () => {
      socket.write(wire);
    });

    socket.on('data', (chunk) => {
      const bytes = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      buffer = buffer.length === 0 ? bytes : Buffer.concat([buffer, bytes]);
      let nl = buffer.indexOf(0x0a);
      while (nl !== -1) {
        const line = buffer.subarray(0, nl).toString('utf8').trim();
        buffer = buffer.subarray(nl + 1);
        if (line.length > 0) {
          let msg: Message | undefined;
          try {
            msg = decodeMessage(line);
          } catch {
            msg = undefined;
          }
          if (msg !== undefined && msg.id === input.message.id) {
            const mapped = input.accept(msg);
            if (mapped !== undefined) {
              finishOk(mapped);
              return;
            }
          }
        }
        nl = buffer.indexOf(0x0a);
      }
    });

    socket.on('error', (err) => finishError(err));
    socket.on('close', () => {
      if (!settled) finishError(new Error(input.closedMessage));
    });
  });
}

/**
 * Sends a single authenticated `subagent.spawn` RPC over the engine's named pipe and waits for
 * its matching `subagent.spawn.result` (or `error`), ignoring any unsolicited push broadcasts
 * emitted while the worker runs.
 */
export async function callEngineSpawnPipe(input: {
  readonly pipeName: string;
  readonly token: string;
  readonly request: SpawnBridgeRequest;
  readonly timeoutMs?: number;
}): Promise<SpawnBridgeReply> {
  return requestEnginePipe<SpawnBridgeReply>({
    pipeName: input.pipeName,
    message: {
      v: PROTOCOL_VERSION,
      id: `sb-${randomUUID().slice(0, 24)}`,
      type: 'subagent.spawn',
      payload: {
        token: input.token,
        profileId: input.request.profileId,
        task: input.request.task,
        ...(input.request.stepLabels ? { stepLabels: [...input.request.stepLabels] } : {}),
        ...(input.request.claimFilePaths
          ? { claimFilePaths: [...input.request.claimFilePaths] }
          : {}),
      },
    },
    accept: (msg) => {
      if (msg.type === 'subagent.spawn.result') return msg.payload;
      if (msg.type === 'error') {
        return {
          ok: false,
          status: 'refused',
          summary: msg.payload.message,
          errorCode: msg.payload.code,
        };
      }
      return undefined;
    },
    timeoutMs: input.timeoutMs ?? 15 * 60_000,
    timeoutMessage: 'subagent spawn timed out',
    closedMessage: 'engine pipe closed before subagent.spawn reply',
  });
}

/**
 * @primitive callEngineGenUiPipe
 * @invariants Sends one authenticated `genui.bridge.call` over its own engine pipe connection and
 * resolves with the matching `genui.bridge.result`. No bridge-side timeout (the user may take
 * long; the MCP client's own timeout arrives as `notifications/cancelled`). When `signal` aborts
 * the connection is destroyed, so the engine cancels the pending card, and the call resolves
 * `{ status: 'cancelled', errorCode: 'client_cancelled' }`; an engine `error` frame resolves
 * `refused`. Never fabricates an answer.
 * @consumers `runMcpSpawnBridge` GenUI transport, `packages/engine/test/genui-harness-bridge.test.ts`
 */
export async function callEngineGenUiPipe(input: {
  readonly pipeName: string;
  readonly token: string;
  readonly request: GenUiBridgeRequest;
  readonly signal?: AbortSignal;
}): Promise<GenUiBridgeReply> {
  return requestEnginePipe<GenUiBridgeReply>({
    pipeName: input.pipeName,
    message: {
      v: PROTOCOL_VERSION,
      id: `gb-${randomUUID().slice(0, 24)}`,
      type: 'genui.bridge.call',
      payload: {
        token: input.token,
        tool: input.request.tool,
        arguments: { ...input.request.arguments },
      },
    },
    accept: (msg) => {
      if (msg.type === 'genui.bridge.result') return msg.payload;
      if (msg.type === 'error') {
        return {
          ok: false,
          status: 'refused',
          errorCode: msg.payload.code,
          summary: msg.payload.message.slice(0, 1200),
        };
      }
      return undefined;
    },
    closedMessage: 'engine pipe closed before genui.bridge.result',
    ...(input.signal ? { signal: input.signal } : {}),
    onAbort: () => ({
      ok: false,
      status: 'cancelled',
      errorCode: 'client_cancelled',
      summary: 'The tool call was cancelled before the user answered.',
    }),
  });
}

interface JsonRpcRequest {
  readonly jsonrpc?: unknown;
  readonly id?: string | number | null;
  readonly method?: unknown;
  readonly params?: unknown;
}

function parseSpawnArgs(raw: unknown): SpawnBridgeRequest | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const allowedKeys = new Set(['profileId', 'task', 'stepLabels', 'claimFilePaths']);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) return null;
  }
  if (typeof obj.profileId !== 'string' || !obj.profileId.trim()) return null;
  if (typeof obj.task !== 'string' || !obj.task.trim()) return null;
  let stepLabels: string[] | undefined;
  if (obj.stepLabels !== undefined) {
    if (
      !Array.isArray(obj.stepLabels) ||
      obj.stepLabels.length === 0 ||
      obj.stepLabels.length > 5 ||
      !obj.stepLabels.every((s): s is string => typeof s === 'string' && s.trim().length > 0)
    ) {
      return null;
    }
    stepLabels = obj.stepLabels;
  }
  let claimFilePaths: string[] | undefined;
  if (obj.claimFilePaths !== undefined) {
    if (
      !Array.isArray(obj.claimFilePaths) ||
      obj.claimFilePaths.length > 64 ||
      !obj.claimFilePaths.every((s): s is string => typeof s === 'string' && s.trim().length > 0)
    ) {
      return null;
    }
    claimFilePaths = obj.claimFilePaths;
  }
  return {
    profileId: obj.profileId.trim(),
    task: obj.task,
    ...(stepLabels ? { stepLabels } : {}),
    ...(claimFilePaths ? { claimFilePaths } : {}),
  };
}

/** Interval of MCP `notifications/progress` sent while a blocking GenUI call waits (Claude Code resets its idle timeout on progress). */
export const MCP_BRIDGE_PROGRESS_INTERVAL_MS = 30_000;

export interface McpSpawnBridgeHandlerOptions {
  readonly maxParallel?: number;
  /** Tools served on `tools/list` and accepted on `tools/call`; default `['spawn_subagent']`. */
  readonly tools?: readonly BridgeToolName[];
  /** Transport for the GenUI tools; without it they answer `isError` (never listed as working). */
  readonly genUiTransport?: GenUiBridgeTransport;
  /** Out-of-band line writer for `notifications/progress` (serialized by `runMcpSpawnBridge`). */
  readonly notify?: (line: string) => void;
  /** Aborts every in-flight GenUI call (bridge stdin closed). */
  readonly signal?: AbortSignal;
  /** Test seam for the progress cadence (default {@link MCP_BRIDGE_PROGRESS_INTERVAL_MS}). */
  readonly progressIntervalMs?: number;
}

function jsonRpcResult(id: unknown, result: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: '2.0', id, result });
}

function toolTextResult(id: unknown, isError: boolean, text: string, structured?: unknown): string {
  return jsonRpcResult(id, {
    isError,
    content: [{ type: 'text', text }],
    ...(structured !== undefined ? { structuredContent: structured } : {}),
  });
}

function genUiReplyToToolResult(id: unknown, reply: GenUiBridgeReply): string {
  switch (reply.status) {
    case 'answered': {
      const answer = reply.answer ?? {};
      return toolTextResult(id, false, JSON.stringify(answer), answer);
    }
    case 'rendered':
      return toolTextResult(id, false, JSON.stringify({ rendered: true }), { rendered: true });
    case 'cancelled':
      return toolTextResult(
        id,
        true,
        JSON.stringify({ cancelled: true, reason: reply.errorCode ?? 'cancelled' }),
      );
    default:
      return toolTextResult(
        id,
        true,
        reply.summary ?? `GenUI tool call ${reply.status} (${reply.errorCode ?? 'unknown'}).`,
      );
  }
}

/** Stable map key for a JSON-RPC id (`1` and `"1"` stay distinct). */
function idKey(id: unknown): string {
  return JSON.stringify(id ?? null);
}

/**
 * @primitive createMcpSpawnBridgeHandler
 * @invariants Pure JSON-RPC 2.0 MCP handler for the `usagii-subagents` server. Lists and accepts
 * exactly `options.tools` (default `spawn_subagent` only): `spawn_subagent` via `transport`, and
 * the GenUI tools (`ask_user_choice`, `request_user_form`, `render_diagram`, schemas shared with
 * `catalog-compiler.ts` through `buildGenUiMcpTools`) via `genUiTransport`. No other engine tools,
 * resources or prompts; unknown methods/tools are rejected without echoing input. GenUI results
 * are text content holding the answer JSON (`structuredContent` mirrors it); cancelled/refused
 * calls are `isError` and never carry a fabricated answer. `notifications/cancelled` aborts the
 * matching in-flight GenUI call (its engine connection drops, cancelling the card) and suppresses
 * its response per MCP. While a blocking GenUI call waits and the request carried
 * `_meta.progressToken`, `notifications/progress` is sent every `progressIntervalMs` (30 s).
 * `tools/list` serves `buildSpawnSubagentMcpTool(options.maxParallel)` for spawn ("up to 4"
 * when absent).
 * @consumers `runMcpSpawnBridge`, `packages/engine/test/mcp-spawn-bridge.test.ts`,
 * `packages/engine/test/genui-harness-bridge.test.ts`
 */
export function createMcpSpawnBridgeHandler(
  transport: SpawnBridgeTransport,
  options?: McpSpawnBridgeHandlerOptions,
): (rawLine: string) => Promise<string | null> {
  const enabled = parseBridgeTools((options?.tools ?? ['spawn_subagent']).join(','));
  const enabledSet: ReadonlySet<string> = new Set(enabled);
  const spawnTool = buildSpawnSubagentMcpTool(options?.maxParallel);
  const listedTools = [
    ...(enabledSet.has('spawn_subagent') ? [spawnTool] : []),
    ...buildGenUiMcpTools(enabled.filter(isGenUiBridgeTool)),
  ];
  const unknownToolMessage =
    enabled.length === 0
      ? 'Unknown tool: no tools are exposed'
      : `Unknown tool: only ${enabled.join(', ')} ${enabled.length === 1 ? 'is' : 'are'} exposed`;
  const progressIntervalMs = options?.progressIntervalMs ?? MCP_BRIDGE_PROGRESS_INTERVAL_MS;
  /** In-flight GenUI calls by JSON-RPC id, for `notifications/cancelled`. */
  const inFlight = new Map<string, AbortController>();
  /** Ids the client cancelled: their responses are suppressed. */
  const clientCancelled = new Set<string>();

  const runGenUiCall = async (
    id: unknown,
    tool: GenUiBridgeToolName,
    rawArguments: unknown,
    progressToken: unknown,
  ): Promise<string | null> => {
    const genUiTransport = options?.genUiTransport;
    if (!genUiTransport) {
      return toolTextResult(id, true, `${tool} is unavailable on this bridge.`);
    }
    if (
      rawArguments !== undefined &&
      (typeof rawArguments !== 'object' || rawArguments === null || Array.isArray(rawArguments))
    ) {
      return toolTextResult(id, true, `Invalid arguments for ${tool}.`);
    }
    const key = idKey(id);
    const controller = new AbortController();
    inFlight.set(key, controller);
    const onLifetimeAbort = (): void => controller.abort();
    if (options?.signal?.aborted) controller.abort();
    else options?.signal?.addEventListener('abort', onLifetimeAbort, { once: true });

    let progress = 0;
    const blocking = tool !== 'render_diagram';
    const canProgress =
      blocking &&
      options?.notify !== undefined &&
      (typeof progressToken === 'string' || typeof progressToken === 'number');
    const progressTimer = canProgress
      ? setInterval(() => {
          progress += 1;
          options?.notify?.(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'notifications/progress',
              params: { progressToken, progress, message: 'Waiting for the user' },
            }),
          );
        }, progressIntervalMs)
      : undefined;
    progressTimer?.unref?.();

    try {
      const reply = await genUiTransport(
        { tool, arguments: (rawArguments ?? {}) as Record<string, unknown> },
        controller.signal,
      );
      if (clientCancelled.has(key)) return null;
      return genUiReplyToToolResult(id, reply);
    } catch (err) {
      if (clientCancelled.has(key)) return null;
      const message = err instanceof Error ? err.message : `${tool} transport error`;
      return toolTextResult(id, true, message);
    } finally {
      if (progressTimer) clearInterval(progressTimer);
      options?.signal?.removeEventListener('abort', onLifetimeAbort);
      inFlight.delete(key);
      clientCancelled.delete(key);
    }
  };

  return async (rawLine: string): Promise<string | null> => {
    let req: JsonRpcRequest;
    try {
      req = JSON.parse(rawLine) as JsonRpcRequest;
    } catch {
      return JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32700, message: 'Parse error' },
      });
    }
    if (!req || typeof req !== 'object' || typeof req.method !== 'string') {
      return JSON.stringify({
        jsonrpc: '2.0',
        id: req?.id ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      });
    }
    const hasId = req.id !== undefined;
    if (!hasId) {
      if (req.method === 'notifications/cancelled') {
        const requestId =
          req.params && typeof req.params === 'object'
            ? (req.params as { readonly requestId?: unknown }).requestId
            : undefined;
        const key = idKey(requestId);
        const controller = inFlight.get(key);
        if (controller) {
          clientCancelled.add(key);
          controller.abort();
        }
      }
      // JSON-RPC notifications (e.g. `notifications/initialized`) never receive a response.
      return null;
    }
    const id = req.id;

    switch (req.method) {
      case 'initialize':
        return JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: {
              name: SUBAGENT_BRIDGE_SERVER_NAME,
              version: ENGINE_VERSION,
            },
          },
        });
      case 'ping':
        return JSON.stringify({ jsonrpc: '2.0', id, result: {} });
      case 'tools/list':
        return JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: { tools: listedTools },
        });
      case 'tools/call': {
        const params =
          req.params && typeof req.params === 'object'
            ? (req.params as {
                readonly name?: unknown;
                readonly arguments?: unknown;
                readonly _meta?: unknown;
              })
            : undefined;
        const name = params?.name;
        if (typeof name !== 'string' || !enabledSet.has(name)) {
          return JSON.stringify({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: unknownToolMessage },
          });
        }
        if (isGenUiBridgeTool(name)) {
          const meta =
            params?._meta && typeof params._meta === 'object'
              ? (params._meta as { readonly progressToken?: unknown })
              : undefined;
          return runGenUiCall(id, name, params?.arguments, meta?.progressToken);
        }
        const parsed = parseSpawnArgs(params?.arguments);
        if (!parsed) {
          return toolTextResult(id, true, 'Invalid arguments for spawn_subagent.');
        }
        try {
          const reply = await transport(parsed);
          return toolTextResult(id, !reply.ok, reply.summary, reply);
        } catch (err) {
          const message = err instanceof Error ? err.message : 'spawn_subagent transport error';
          return toolTextResult(id, true, message);
        }
      }
      default:
        return JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        });
    }
  };
}

/** Maximum bytes of a single newline-delimited JSON-RPC line accepted by the spawn bridge. */
export const MCP_SPAWN_BRIDGE_MAX_LINE_BYTES = 1024 * 1024;
/** Maximum concurrent `tools/call` requests the spawn bridge forwards to the engine. */
export const MCP_SPAWN_BRIDGE_MAX_IN_FLIGHT_CALLS = 8;

const NEWLINE = 0x0a;

function peekRequest(line: string): { readonly id: unknown; readonly method: unknown } | null {
  try {
    const parsed = JSON.parse(line) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    return { id: obj.id, method: obj.method };
  } catch {
    return null;
  }
}

function jsonRpcIdOrNull(id: unknown): string | number | null {
  return typeof id === 'string' || typeof id === 'number' ? id : null;
}

/**
 * @primitive runMcpSpawnBridge
 * @invariants Runs the stdio JSON-RPC 2.0 MCP bridge (`usagii-subagents`) for `spawn_subagent`
 * and, when listed in `USAGII_SUBAGENT_TOOLS`, the GenUI tools, authenticating every request to
 * the local engine named pipe with the per-session env token (`USAGII_SUBAGENT_TOKEN`).
 * Every line is handled independently and concurrently (parallel `tools/call` for swarms); only
 * stdout writes (responses and `notifications/progress`) are serialized, one whole line each,
 * never interleaved. A handler failure becomes a JSON-RPC `-32603` error for that id (stderr log
 * for notifications) and never stops later lines. A line over `MCP_SPAWN_BRIDGE_MAX_LINE_BYTES`
 * (1 MiB) gets a `-32600` error with id null and is discarded without buffering past the cap; more
 * than `MCP_SPAWN_BRIDGE_MAX_IN_FLIGHT_CALLS` (8) concurrent `tools/call` get an `isError` result
 * immediately. On stdin EOF every in-flight GenUI call is aborted (its card is cancelled engine
 * side, nobody is left to read the answer); spawn calls still drain. Resolves only after every
 * in-flight response has been written, without touching the engine single-instance lock.
 * @consumers `main.ts` (`--mcp-spawn-bridge`), `packages/engine/test/mcp-spawn-bridge.test.ts`,
 * `packages/engine/test/genui-harness-bridge.test.ts`
 */
export async function runMcpSpawnBridge(options?: {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly pipeName?: string;
  readonly token?: string;
  readonly transport?: SpawnBridgeTransport;
  readonly genUiTransport?: GenUiBridgeTransport;
  /** Served tools; default from `USAGII_SUBAGENT_TOOLS` (absent = `spawn_subagent` only). */
  readonly tools?: readonly BridgeToolName[];
  /** Test seam: overrides the per-line JSON-RPC handler built from `transport`. */
  readonly handler?: (rawLine: string) => Promise<string | null>;
  readonly maxLineBytes?: number;
  readonly maxInFlightCalls?: number;
  readonly progressIntervalMs?: number;
}): Promise<void> {
  const input = options?.input ?? process.stdin;
  const output = options?.output ?? process.stdout;
  const resolvePipeAuth = (): { readonly pipeName: string; readonly token: string } => {
    const pipeName = options?.pipeName ?? readEnvWithLegacy(SUBAGENT_BRIDGE_PIPE_ENV);
    const token = options?.token ?? readEnvWithLegacy(SUBAGENT_BRIDGE_TOKEN_ENV);
    if (!pipeName || !token) {
      throw new Error(
        `Missing ${SUBAGENT_BRIDGE_PIPE_ENV} or ${SUBAGENT_BRIDGE_TOKEN_ENV} for --mcp-spawn-bridge`,
      );
    }
    return { pipeName, token };
  };
  const transport: SpawnBridgeTransport =
    options?.transport ??
    (() => {
      const { pipeName, token } = resolvePipeAuth();
      return (request) => callEngineSpawnPipe({ pipeName, token, request });
    })();
  const tools = options?.tools ?? parseBridgeTools(readEnvWithLegacy(SUBAGENT_BRIDGE_TOOLS_ENV));
  const genUiTransport: GenUiBridgeTransport | undefined =
    options?.genUiTransport ??
    (tools.some(isGenUiBridgeTool)
      ? (() => {
          const { pipeName, token } = resolvePipeAuth();
          return (request, signal) => callEngineGenUiPipe({ pipeName, token, request, signal });
        })()
      : undefined);
  /** Aborted on stdin EOF: cancels every in-flight GenUI call. */
  const lifetime = new AbortController();

  // Serialize only stdout writes so concurrent responses never interleave mid-line.
  let writeChain: Promise<void> = Promise.resolve();
  const writeLine = (payload: string): void => {
    writeChain = writeChain.then(
      () =>
        new Promise<void>((resolveWrite) => {
          try {
            output.write(`${payload}\n`, () => resolveWrite());
          } catch {
            resolveWrite();
          }
        }),
    );
  };

  const maxParallelEnv = readEnvWithLegacy(SUBAGENT_BRIDGE_MAX_PARALLEL_ENV);
  const handleLine =
    options?.handler ??
    createMcpSpawnBridgeHandler(transport, {
      maxParallel: normalizeMaxParallel(maxParallelEnv),
      tools,
      ...(genUiTransport ? { genUiTransport } : {}),
      notify: writeLine,
      signal: lifetime.signal,
      ...(options?.progressIntervalMs !== undefined
        ? { progressIntervalMs: options.progressIntervalMs }
        : {}),
    });
  const maxLineBytes = options?.maxLineBytes ?? MCP_SPAWN_BRIDGE_MAX_LINE_BYTES;
  const maxInFlightCalls = options?.maxInFlightCalls ?? MCP_SPAWN_BRIDGE_MAX_IN_FLIGHT_CALLS;

  const tasks = new Set<Promise<void>>();
  let toolCallsInFlight = 0;

  const dispatch = (line: string): void => {
    const peek = peekRequest(line);
    const isRequest = peek !== null && peek.id !== undefined;
    const isToolCall = isRequest && peek.method === 'tools/call';
    if (isToolCall && toolCallsInFlight >= maxInFlightCalls) {
      writeLine(
        JSON.stringify({
          jsonrpc: '2.0',
          id: jsonRpcIdOrNull(peek.id),
          result: {
            isError: true,
            content: [
              {
                type: 'text',
                text: `Too many concurrent tool calls (max ${maxInFlightCalls}); retry after one completes.`,
              },
            ],
          },
        }),
      );
      return;
    }
    if (isToolCall) toolCallsInFlight += 1;
    const task = (async () => {
      try {
        const response = await handleLine(line);
        if (response !== null) writeLine(response);
      } catch (err) {
        if (peek !== null && peek.id === undefined) {
          const message = err instanceof Error ? err.message : String(err);
          process.stderr.write(`[mcp-spawn-bridge] notification handler failed: ${message}\n`);
        } else {
          writeLine(
            JSON.stringify({
              jsonrpc: '2.0',
              id: jsonRpcIdOrNull(peek?.id),
              error: { code: -32603, message: 'Internal error' },
            }),
          );
        }
      } finally {
        if (isToolCall) toolCallsInFlight -= 1;
      }
    })();
    tasks.add(task);
    void task.finally(() => tasks.delete(task));
  };

  const rejectOversize = (): void => {
    writeLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32600,
          message: `Invalid Request: line exceeds ${maxLineBytes} bytes`,
        },
      }),
    );
  };

  // Byte-level line framing: decode only whole lines (multibyte-safe) and never hold more than
  // `maxLineBytes` of a single line; the rest of an oversize line is dropped until its newline.
  let parts: Buffer[] = [];
  let bufferedBytes = 0;
  let discarding = false;

  const emitLine = (bytes: Buffer): void => {
    const line = bytes.toString('utf8').trim();
    if (line.length > 0) dispatch(line);
  };

  const onChunk = (raw: Buffer | string): void => {
    let chunk = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    while (chunk.length > 0) {
      const nl = chunk.indexOf(NEWLINE);
      const piece = nl === -1 ? chunk : chunk.subarray(0, nl);
      if (discarding) {
        // Still inside an oversize line: drop bytes.
      } else if (bufferedBytes + piece.length > maxLineBytes) {
        rejectOversize();
        parts = [];
        bufferedBytes = 0;
        discarding = true;
      } else if (nl !== -1) {
        emitLine(parts.length === 0 ? piece : Buffer.concat([...parts, piece]));
        parts = [];
        bufferedBytes = 0;
      } else {
        parts.push(Buffer.from(piece));
        bufferedBytes += piece.length;
      }
      if (nl === -1) break;
      discarding = false;
      chunk = chunk.subarray(nl + 1);
    }
  };

  await new Promise<void>((resolveDone, rejectDone) => {
    input.on('data', onChunk);
    input.on('end', () => {
      if (!discarding && parts.length > 0) emitLine(Buffer.concat(parts));
      parts = [];
      bufferedBytes = 0;
      // The MCP client is gone: blocking GenUI calls are cancelled (never answered on its behalf).
      lifetime.abort();
      void (async () => {
        // Responses enqueue their writes before their task settles, so draining tasks then the
        // write chain guarantees every response is flushed before resolving.
        while (tasks.size > 0) await Promise.allSettled([...tasks]);
        await writeChain;
      })().then(() => resolveDone(), rejectDone);
    });
    input.on('error', rejectDone);
  });
}
