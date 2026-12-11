import { openRouterModelSlug, type ReasoningEffort } from '@usagii/shared';
import type {
  AdapterCapabilities,
  AdapterContract,
  AdapterEvent,
  ContextMessage,
  SettleResult,
  StopStatus,
  TurnInput,
  TurnPolicy,
  UsageReport,
} from '../contract';
import { isThinkingBudgetExhausted, THINKING_EXHAUSTION_NUDGE_PROMPT } from '../thinking-nudge';
import { SseError, SseFrameParser } from './sse';

export const OPENROUTER_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_MODEL = 'openai/gpt-4.1-mini';
export const BUILDER_INSTRUCTIONS =
  'Answer as Builder. Provide practical implementation guidance in chat only.';
export const REVIEWER_INSTRUCTIONS =
  'Answer as Reviewer. Review for defects and risks in chat only.';

export type OpenRouterErrorCode =
  | 'key_required'
  | 'authentication_failed'
  | 'rate_limited'
  | 'redirect_refused'
  | 'request_failed'
  | 'malformed_frame'
  | 'frame_too_large'
  | 'stream_truncated'
  | 'provider_error'
  | 'unsupported_finish'
  | 'tool_limit_exceeded'
  | 'tool_rounds_exceeded'
  | 'already_running'
  | 'timeout'
  | 'cancelled';

/** Fixed, code-only diagnostics. Never carries prompt text, headers or keys. */
export class OpenRouterError extends Error {
  readonly code: OpenRouterErrorCode;

  constructor(code: OpenRouterErrorCode) {
    super(code);
    this.name = 'OpenRouterError';
    this.code = code;
  }
}

export interface OpenRouterFetchResponse {
  ok: boolean;
  status: number;
  headers?: Record<string, string>;
  body?: ReadableStream<Uint8Array> | null;
}

export interface OpenRouterAdapterOptions {
  /** Scoped credential accessor; resolved once per turn, never placed on the wire. */
  apiKey: string | (() => string | undefined);
  fetchImpl: (url: string, init?: Record<string, unknown>) => Promise<OpenRouterFetchResponse>;
  now?: () => number;
  timeoutMs?: number;
  /**
   * Per-turn model chosen in the composer. Only OpenRouter-native `vendor/model`
   * slugs are applied; anything else keeps OPENROUTER_MODEL.
   */
  model?: string | null;
  /** Per-turn reasoning effort; `default`/absent leaves the provider default untouched. */
  effort?: ReasoningEffort | null;
  /** Full chat-completions URL of a custom OpenAI-compatible endpoint (D8); default OpenRouter. */
  endpoint?: string;
  /** Custom endpoint: send `model` verbatim and omit OpenRouter-only fields. */
  verbatimModel?: boolean;
  /** Loopback endpoints may run without a key; then no Authorization header is sent. */
  keyOptional?: boolean;
}

/** Resolves the request model: a native OpenRouter slug, else the fixed default. */
export function resolveOpenRouterModel(model: string | null | undefined): string {
  return (model ? openRouterModelSlug(model) : undefined) ?? OPENROUTER_MODEL;
}

export function openRouterReasoning(
  effort: ReasoningEffort | null | undefined,
): { effort: Exclude<ReasoningEffort, 'default'> } | undefined {
  return !effort || effort === 'default' ? undefined : { effort };
}

export function compatibleReasoningEffort(effort: ReasoningEffort | null | undefined) {
  if (!effort || effort === 'default') return undefined;
  return effort === 'xhigh' || effort === 'max' ? 'high' : effort;
}

const MAX_CONTEXT_BYTES = 32 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const TOTAL_DEADLINE_MS = 5 * 60_000;
const MAX_TOOL_ROUNDS = 4;
/** Per-round stream caps: a custom endpoint controls these, so bound them. */
const MAX_TOOL_CALLS_PER_ROUND = 32;
const MAX_TOOL_CALL_INDEX = 63;
const MAX_TOOL_NAME_CHARS = 128;
const MAX_TOOL_ARGUMENT_CHARS = 256 * 1024;
const MAX_ROUND_TEXT_CHARS = 1024 * 1024;

/**
 * Merges a streamed tool-call name delta. The OpenAI delta spec sends the name once, but some
 * compatible endpoints resend the full (cumulative) name on every chunk: never double it.
 */
export function mergeToolCallName(existing: string, delta: string): string {
  if (existing === '' || delta === existing) return existing === '' ? delta : existing;
  if (delta.startsWith(existing)) return delta;
  return existing + delta;
}

interface ParsedToolCallDelta {
  readonly index: number;
  readonly id?: string;
  readonly name?: string;
  readonly arguments?: string;
}

interface ParsedFrame {
  text: string | null;
  thought: string | null;
  toolCalls: readonly ParsedToolCallDelta[];
  finish: string | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
  } | null;
  done: boolean;
  error: boolean;
}

function extractReasoningDelta(deltaObj: Record<string, unknown>): string | null {
  if (typeof deltaObj.reasoning === 'string' && deltaObj.reasoning.length > 0) {
    return deltaObj.reasoning;
  }
  if (typeof deltaObj.reasoning_content === 'string' && deltaObj.reasoning_content.length > 0) {
    return deltaObj.reasoning_content;
  }
  if (Array.isArray(deltaObj.reasoning_details)) {
    let combined = '';
    for (const item of deltaObj.reasoning_details) {
      if (typeof item === 'object' && item !== null) {
        const entry = item as Record<string, unknown>;
        if (typeof entry.text === 'string' && entry.text.length > 0) {
          combined += entry.text;
        }
      }
    }
    if (combined.length > 0) return combined;
  }
  return null;
}

function parseFrame(frame: string): ParsedFrame {
  if (frame.trim() === '[DONE]') {
    return {
      text: null,
      thought: null,
      toolCalls: [],
      finish: null,
      usage: null,
      done: true,
      error: false,
    };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(frame);
  } catch {
    throw new OpenRouterError('malformed_frame');
  }
  if (typeof payload !== 'object' || payload === null) throw new OpenRouterError('malformed_frame');
  const obj = payload as Record<string, unknown>;
  if ('error' in obj) {
    return {
      text: null,
      thought: null,
      toolCalls: [],
      finish: null,
      usage: null,
      done: false,
      error: true,
    };
  }
  const choices = Array.isArray(obj.choices) ? obj.choices : [];
  const zero = choices[0];
  if (typeof zero !== 'object' || zero === null) throw new OpenRouterError('malformed_frame');
  const choice = zero as Record<string, unknown>;
  const deltaObj =
    typeof choice.delta === 'object' && choice.delta !== null
      ? (choice.delta as Record<string, unknown>)
      : {};
  const text = typeof deltaObj.content === 'string' ? deltaObj.content : null;
  const thought = extractReasoningDelta(deltaObj);
  const toolCalls: ParsedToolCallDelta[] = [];
  if (Array.isArray(deltaObj.tool_calls)) {
    for (const rawTc of deltaObj.tool_calls) {
      if (typeof rawTc !== 'object' || rawTc === null) continue;
      const tc = rawTc as Record<string, unknown>;
      const index = typeof tc.index === 'number' && Number.isInteger(tc.index) ? tc.index : 0;
      const fn =
        typeof tc.function === 'object' && tc.function !== null
          ? (tc.function as Record<string, unknown>)
          : undefined;
      toolCalls.push({
        index,
        ...(typeof tc.id === 'string' ? { id: tc.id } : {}),
        ...(typeof fn?.name === 'string' ? { name: fn.name } : {}),
        ...(typeof fn?.arguments === 'string' ? { arguments: fn.arguments } : {}),
      });
    }
  }
  const finish = typeof choice.finish_reason === 'string' ? choice.finish_reason : null;
  let usage: ParsedFrame['usage'] = null;
  if (typeof obj.usage === 'object' && obj.usage !== null) {
    const u = obj.usage as Record<string, unknown>;
    if (typeof u.prompt_tokens === 'number' && typeof u.completion_tokens === 'number') {
      const details =
        typeof u.prompt_tokens_details === 'object' && u.prompt_tokens_details !== null
          ? (u.prompt_tokens_details as Record<string, unknown>)
          : undefined;
      const cacheRead =
        typeof details?.cached_tokens === 'number'
          ? details.cached_tokens
          : typeof u.cache_read_input_tokens === 'number'
            ? u.cache_read_input_tokens
            : undefined;
      const cacheWrite =
        typeof u.cache_creation_input_tokens === 'number'
          ? u.cache_creation_input_tokens
          : undefined;
      usage = {
        inputTokens: u.prompt_tokens,
        outputTokens: u.completion_tokens,
        ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
        ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
      };
    }
  }
  return { text, thought, toolCalls, finish, usage, done: false, error: false };
}

/** Holds enough trailing characters to catch a credential split across deltas. */
class CredentialMask {
  private pending = '';
  constructor(private readonly secret: string) {}

  feed(text: string): string {
    const combined = this.pending + text;
    const redacted = this.secret.length > 0 ? combined.split(this.secret).join('') : combined;
    const keep = Math.min(this.secret.length - 1, redacted.length);
    this.pending = keep > 0 ? redacted.slice(redacted.length - keep) : '';
    return keep > 0 ? redacted.slice(0, redacted.length - keep) : redacted;
  }

  drain(): string {
    const out = this.pending;
    this.pending = '';
    return out;
  }

  drainAtToolBoundary(): string {
    const out = this.drain();
    // A credential prefix cannot be resolved against a delta from a different round.
    for (let length = out.length; length > 0; length -= 1) {
      if (this.secret.startsWith(out.slice(-length))) return out.slice(0, -length);
    }
    return out;
  }
}

function boundedContext(context: readonly ContextMessage[] | undefined): ContextMessage[] {
  if (!context || context.length === 0) return [];
  const selected: ContextMessage[] = [];
  let bytes = 0;
  let budgetExhausted = false;
  for (let i = context.length - 1; i >= 0; i--) {
    const message = context[i];
    if (!message) continue;
    const size = new TextEncoder().encode(JSON.stringify(message)).length;
    if (!message.pinned && (budgetExhausted || bytes + size + 256 > MAX_CONTEXT_BYTES)) {
      budgetExhausted = true;
      continue;
    }
    selected.unshift(message);
    bytes += size;
  }
  return selected;
}

/**
 * @primitive Direct-key OpenRouter streaming adapter.
 * @invariants Drains masked reasoning before semantic tools run at a validated round boundary.
 * @consumers DurableChatService, including OpenAI-compatible direct endpoints.
 */
export function createOpenRouterAdapter(options: OpenRouterAdapterOptions): AdapterContract {
  const resolveKey = (): string | undefined =>
    typeof options.apiKey === 'function' ? options.apiKey() : options.apiKey;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  let running = false;
  let stopRequested = false;
  let outcome: 'completed' | 'stopped' = 'stopped';
  let usage: UsageReport = { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' };
  let settled = false;
  let settleResult: SettleResult | undefined;
  let controller: AbortController | undefined;

  function cancelActive(): void {
    controller?.abort();
  }

  return {
    async probe(): Promise<AdapterCapabilities> {
      return {
        routeKind: 'directKey',
        observableTurnEnd: true,
        toolIntents: false,
        enforceableReadOnly: true,
        modelSelection: false,
        systemPrefixControl: true,
        images: false,
        usage: true,
        nativeApprovals: false,
      };
    },

    start(turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
      const key = resolveKey();
      if (!key && !options.keyOptional) throw new OpenRouterError('key_required');
      const mask = new CredentialMask(key ?? '');
      const thoughtMask = new CredentialMask(key ?? '');

      const messages: Array<Record<string, unknown>> = [
        {
          role: 'system',
          content:
            policy.instructions ??
            (policy.mode === 'review' ? REVIEWER_INSTRUCTIONS : BUILDER_INSTRUCTIONS),
        },
        ...(policy.handoffPrefix ? [{ role: 'user', content: policy.handoffPrefix }] : []),
        ...boundedContext(policy.context).map((m) => ({
          role: m.role === 'assistant' ? 'assistant' : 'user',
          content: m.content,
        })),
        ...(policy.uiAnswerDelta ?? []).map((content) => ({ role: 'user', content })),
        { role: 'user', content: turnInput.prompt },
      ];

      const buildRequestBody = (effortOverride?: ReasoningEffort): string => {
        const effectiveEffort = effortOverride ?? options.effort;
        return JSON.stringify({
          model:
            options.verbatimModel && options.model
              ? options.model
              : resolveOpenRouterModel(options.model),
          messages,
          stream: true,
          stream_options: { include_usage: true },
          max_tokens: policy.maxTokens,
          ...(policy.genUiTools && policy.genUiTools.length > 0
            ? { tools: policy.genUiTools }
            : {}),
          ...(options.verbatimModel
            ? { reasoning_effort: compatibleReasoningEffort(effectiveEffort) }
            : { reasoning: openRouterReasoning(effectiveEffort) }),
        });
      };

      // One adapter instance = one turn at a time: `controller`/`usage`/`outcome` are per instance,
      // so a second start() while a turn is iterating would clobber it.
      if (running) throw new OpenRouterError('already_running');
      controller = new AbortController();
      const active = controller;
      running = true;
      stopRequested = false;
      outcome = 'stopped';
      usage = { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' };
      settled = false;
      settleResult = undefined;

      const idleTimer = { handle: undefined as ReturnType<typeof setTimeout> | undefined };
      let timedOut = false;
      const onTimeout = (): void => {
        timedOut = true;
        cancelActive();
      };
      // Timers start on first consumption (inside the generator), so an iterable that is never
      // iterated leaks no timers; its `finally` always clears them once iteration began.
      let totalTimer: ReturnType<typeof setTimeout> | undefined;
      const clearIdle = (): void => {
        if (idleTimer.handle) {
          clearTimeout(idleTimer.handle);
          idleTimer.handle = undefined;
        }
      };
      const armIdle = (): void => {
        clearIdle();
        idleTimer.handle = setTimeout(onTimeout, timeoutMs);
      };

      async function* generate(): AsyncGenerator<AdapterEvent> {
        totalTimer = setTimeout(onTimeout, TOTAL_DEADLINE_MS);
        let tokenIndex = 1;
        let thoughtOrdinal = 0;
        let emittedLeading = false;
        let nudgeAttempted = false;
        let nextEffortOverride: ReasoningEffort | undefined;
        try {
          for (let round = 0; round < MAX_TOOL_ROUNDS + (nudgeAttempted ? 1 : 0); round += 1) {
            const roundEffort = nextEffortOverride;
            nextEffortOverride = undefined;
            armIdle();
            const response = await options.fetchImpl(options.endpoint ?? OPENROUTER_ENDPOINT, {
              method: 'POST',
              headers: {
                ...(key ? { Authorization: `Bearer ${key}` } : {}),
                'Content-Type': 'application/json',
              },
              body: buildRequestBody(roundEffort),
              signal: active.signal,
              redirect: 'error',
            });
            clearIdle();
            if (stopRequested) return;
            if (!response.ok || response.status >= 300) {
              if (response.status === 401 || response.status === 403) {
                throw new OpenRouterError('authentication_failed');
              }
              if (response.status === 429) throw new OpenRouterError('rate_limited');
              if (response.status >= 300 && response.status < 400) {
                throw new OpenRouterError('redirect_refused');
              }
              throw new OpenRouterError('request_failed');
            }

            const stream = response.body;
            if (!stream) throw new OpenRouterError('stream_truncated');
            const parser = new SseFrameParser();
            const reader = stream.getReader();
            let finishReason: string | null = null;
            let doneMarker = false;
            let roundText = '';
            let roundThought = '';
            const toolCallAccum = new Map<
              number,
              { id: string; name: string; arguments: string }
            >();

            // One abort promise per round (removed in `finally`) instead of one listener per read.
            let rejectOnAbort: (err: unknown) => void = () => {};
            const abortPromise = new Promise<never>((_resolve, reject) => {
              rejectOnAbort = reject;
            });
            abortPromise.catch(() => undefined);
            const onAbort = (): void =>
              rejectOnAbort(new OpenRouterError(stopRequested ? 'cancelled' : 'timeout'));
            if (active.signal.aborted) onAbort();
            else active.signal.addEventListener('abort', onAbort, { once: true });

            try {
              if (!emittedLeading) {
                emittedLeading = true;
                // Leading text frame gives cancellation a deterministic boundary;
                // no completion is inferred from EOF or from an empty stream.
                yield { kind: 'text', text: '', tokenIndex: 0 };
                if (stopRequested) {
                  await reader.cancel().catch(() => undefined);
                  return;
                }
              }

              while (!stopRequested) {
                // The idle budget measures provider silence only: armed while awaiting the
                // network, cleared while the consumer handles yielded events (backpressure).
                armIdle();
                const read = await Promise.race([reader.read(), abortPromise]);
                clearIdle();
                if (read.done) break;
                if (read.value) {
                  for (const frame of parser.push(read.value)) {
                    const parsed = parseFrame(frame);
                    if (parsed.error) throw new OpenRouterError('provider_error');
                    if (parsed.usage) {
                      const prevInput = usage.provenance === 'reported' ? usage.inputTokens : 0;
                      const prevOutput = usage.provenance === 'reported' ? usage.outputTokens : 0;
                      const prevCacheRead = usage.cacheReadTokens ?? 0;
                      const prevCacheWrite = usage.cacheWriteTokens ?? 0;
                      usage = {
                        inputTokens: prevInput + parsed.usage.inputTokens,
                        outputTokens: prevOutput + parsed.usage.outputTokens,
                        ...(parsed.usage.cacheReadTokens !== undefined || prevCacheRead > 0
                          ? { cacheReadTokens: prevCacheRead + (parsed.usage.cacheReadTokens ?? 0) }
                          : {}),
                        ...(parsed.usage.cacheWriteTokens !== undefined || prevCacheWrite > 0
                          ? {
                              cacheWriteTokens:
                                prevCacheWrite + (parsed.usage.cacheWriteTokens ?? 0),
                            }
                          : {}),
                        provenance: 'reported',
                      };
                    }
                    if (parsed.thought !== null) {
                      const safeThought = thoughtMask.feed(parsed.thought);
                      if (safeThought.length > 0) {
                        roundThought += safeThought;
                        yield { kind: 'thought', text: safeThought, ordinal: thoughtOrdinal++ };
                      }
                    }
                    if (parsed.text !== null) {
                      const drainedThought = thoughtMask.drain();
                      if (drainedThought.length > 0) {
                        roundThought += drainedThought;
                        yield { kind: 'thought', text: drainedThought, ordinal: thoughtOrdinal++ };
                      }
                      const safe = mask.feed(parsed.text);
                      if (safe.length > 0) {
                        if (roundText.length + safe.length > MAX_ROUND_TEXT_CHARS) {
                          throw new OpenRouterError('frame_too_large');
                        }
                        roundText += safe;
                        yield { kind: 'text', text: safe, tokenIndex: tokenIndex++ };
                      }
                    }
                    for (const tc of parsed.toolCalls) {
                      if (
                        !Number.isInteger(tc.index) ||
                        tc.index < 0 ||
                        tc.index > MAX_TOOL_CALL_INDEX
                      ) {
                        throw new OpenRouterError('tool_limit_exceeded');
                      }
                      let existing = toolCallAccum.get(tc.index);
                      if (!existing) {
                        if (toolCallAccum.size >= MAX_TOOL_CALLS_PER_ROUND) {
                          throw new OpenRouterError('tool_limit_exceeded');
                        }
                        existing = {
                          id: tc.id ?? `call_${round}_${tc.index}`,
                          name: '',
                          arguments: '',
                        };
                        toolCallAccum.set(tc.index, existing);
                      }
                      if (tc.id) existing.id = tc.id.slice(0, 128);
                      if (tc.name) existing.name = mergeToolCallName(existing.name, tc.name);
                      if (tc.arguments) existing.arguments += tc.arguments;
                      if (
                        existing.name.length > MAX_TOOL_NAME_CHARS ||
                        existing.arguments.length > MAX_TOOL_ARGUMENT_CHARS
                      ) {
                        throw new OpenRouterError('tool_limit_exceeded');
                      }
                    }
                    if (parsed.finish !== null) {
                      const isSemanticToolFinish =
                        (parsed.finish === 'tool_calls' || parsed.finish === 'function_call') &&
                        Boolean(policy.executeSemanticTool);
                      if (
                        parsed.finish !== 'stop' &&
                        parsed.finish !== 'length' &&
                        !isSemanticToolFinish
                      ) {
                        throw new OpenRouterError('unsupported_finish');
                      }
                      finishReason = parsed.finish;
                    }
                    if (parsed.done) doneMarker = true;
                  }
                }
              }
              if (stopRequested) return;
              if (timedOut) throw new OpenRouterError('timeout');
              if (!finishReason || !doneMarker) throw new OpenRouterError('stream_truncated');

              if (
                (finishReason === 'tool_calls' || finishReason === 'function_call') &&
                policy.executeSemanticTool &&
                toolCallAccum.size > 0
              ) {
                const thoughtTail = thoughtMask.drainAtToolBoundary();
                if (thoughtTail.length > 0) {
                  roundThought += thoughtTail;
                  yield { kind: 'thought', text: thoughtTail, ordinal: thoughtOrdinal++ };
                }
                const orderedCalls = [...toolCallAccum.entries()]
                  .sort((a, b) => a[0] - b[0])
                  .map(([, v]) => v);
                messages.push({
                  role: 'assistant',
                  content: roundText.length > 0 ? roundText : null,
                  tool_calls: orderedCalls.map((tc) => ({
                    id: tc.id,
                    type: 'function',
                    function: { name: tc.name, arguments: tc.arguments },
                  })),
                });
                clearIdle();
                for (const tc of orderedCalls) {
                  if (stopRequested || active.signal.aborted) return;
                  const result = await policy.executeSemanticTool({
                    callId: tc.id,
                    toolName: tc.name,
                    rawArguments: tc.arguments,
                    signal: active.signal,
                  });
                  if (stopRequested || active.signal.aborted) return;
                  messages.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify(result),
                  });
                }
                const steerNote = policy.drainSteerNotes?.();
                if (steerNote && steerNote.trim().length > 0) {
                  messages.push({ role: 'user', content: steerNote });
                }
                continue;
              }

              const thoughtTail = thoughtMask.drain();
              if (thoughtTail.length > 0) {
                roundThought += thoughtTail;
                yield { kind: 'thought', text: thoughtTail, ordinal: thoughtOrdinal++ };
              }
              const tail = mask.drain();
              if (tail.length > 0) {
                roundText += tail;
                yield { kind: 'text', text: tail, tokenIndex: tokenIndex++ };
              }

              if (
                !nudgeAttempted &&
                isThinkingBudgetExhausted({
                  finishReason,
                  visibleText: roundText,
                  thoughtText: roundThought,
                  toolCallCount: toolCallAccum.size,
                })
              ) {
                nudgeAttempted = true;
                nextEffortOverride = 'low';
                messages.push({ role: 'user', content: THINKING_EXHAUSTION_NUDGE_PROMPT });
                continue;
              }

              outcome = 'completed';
              yield { kind: 'done', reason: 'completed' };
              return;
            } finally {
              active.signal.removeEventListener('abort', onAbort);
              if (stopRequested || active.signal.aborted) {
                await reader.cancel().catch(() => undefined);
              } else {
                reader.releaseLock();
              }
            }
          }
          // Exceeded MAX_TOOL_ROUNDS: the last tool results never got a model answer, so this
          // is not a completed turn. Flush visible text, then fail explicitly.
          const tail = mask.drain();
          if (tail.length > 0) yield { kind: 'text', text: tail, tokenIndex: tokenIndex++ };
          throw new OpenRouterError('tool_rounds_exceeded');
        } catch (error) {
          if (timedOut) throw new OpenRouterError('timeout');
          if (stopRequested) return;
          if (error instanceof OpenRouterError || error instanceof SseError) {
            throw error instanceof SseError
              ? new OpenRouterError(error.code as OpenRouterErrorCode)
              : error;
          }
          throw new OpenRouterError('request_failed');
        } finally {
          clearIdle();
          if (totalTimer !== undefined) clearTimeout(totalTimer);
          running = false;
          cancelActive();
        }
      }

      return generate();
    },

    async requestStop(): Promise<StopStatus> {
      if (!running) return { stopped: false, reason: 'already_done' };
      stopRequested = true;
      cancelActive();
      return { stopped: true, reason: 'requested' };
    },

    async settle(): Promise<SettleResult> {
      if (settled && settleResult) return settleResult;
      settleResult = {
        outcome,
        observedEffects: [],
        usage,
      };
      settled = true;
      return settleResult;
    },
  };
}
