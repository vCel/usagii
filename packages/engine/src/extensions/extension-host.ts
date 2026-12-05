import {
  type BlockEnvelope,
  type ExtensionContextBlock,
  type ExtensionHookDecision,
  type ExtensionInterceptPoint,
  extensionHookDecisionSchema,
  type InlineUiBlock,
  inlineUiBlockSchema,
  type PromptInterceptPayload,
  promptInterceptPayloadSchema,
  type ToolCallInterceptPayload,
  toolCallInterceptPayloadSchema,
} from '@usagii/shared';
import { validateAndNormalizeBlock } from '../m8/plugins';

/**
 * @primitive ExtensionHost
 * @invariants
 * - Executes registered intercept hooks sequentially in deterministic order: `priority` asc (`-1000..1000`), `pluginId` asc, registration order asc.
 * - Enforces per-hook timeout budgets (`5_000ms` default, `60_000ms` ceiling) with `AbortController` cancellation and `runWithModContext` crash attribution. Timeouts are cooperative: a hook that blocks synchronously or ignores `signal` keeps running after its result is discarded (run untrusted hooks in a worker for hard isolation).
 * - At `tool.call`, hooks may rewrite `arguments` only; changing `callId`/`name` is a contract violation. Payload sizes are capped by the shared schemas.
 * - Context-block `sourcePluginId` is always host-assigned to the hook that appended the block.
 * - Wired by `DurableChatService`: `onBeforePrompt` runs on `thread.send`, `turn.retry` and steer notes (block → `prompt_blocked`); `onBeforeToolCall` gates OpenRouter semantic tools (rewrite/block/answer) and ACP permission requests + brokered mutations (block only; ACP tools run inside the harness).
 * - Optional hooks that fail, time out, or violate the contract emit a structured warning and are skipped; `required: true` hooks fail the operation with `ExtensionHookError`.
 * - At `input.receive`, `context` blocks are append-only (earlier plugins' blocks cannot be altered or removed) and `block.answer` is rejected.
 * - Plugin UI enforcement (`validatePluginUiBlock`) strictly allows typed `InlineUiBlock` / `BlockEnvelope` cards and rejects raw HTML, `<script>`, `<iframe`, `<style>`, `<svg>`, `javascript:`, or inline `on*=` handlers.
 * @consumers `DurableChatService`, `packages/engine/test/extension-hooks.test.ts`
 */

export const DEFAULT_HOOK_TIMEOUT_MS = 5_000;
export const MAX_HOOK_TIMEOUT_MS = 60_000;
export const MIN_HOOK_PRIORITY = -1000;
export const MAX_HOOK_PRIORITY = 1000;

/**
 * Active-markup detectors. Tuned so ordinary prose / code (`Array<string>`, `a < b`,
 * `condition = x`) is not rejected, while real tags still are:
 * - closing tags anywhere (`x</b>`),
 * - tags carrying attributes anywhere (`x<img onerror=…>`),
 * - bare open tags not glued to an identifier (`<b>` but not `Array<string>`),
 * - dangerous elements / URL schemes / quoted inline handlers anywhere.
 */
const RAW_HTML_OR_SCRIPT_PATTERNS: readonly RegExp[] = [
  /<\s*\/\s*[a-z][a-z0-9-]*\s*>/i,
  /<[a-z][a-z0-9-]*\s[^<>]*=/i,
  /(?<![\w$])<[a-z][a-z0-9-]*\s*\/?>/i,
  /<\s*\/?\s*(?:script|iframe|style|svg|object|embed|link|meta|base|form)\b/i,
  /(?:java|vb)script\s*:/i,
  /data\s*:\s*text\/html/i,
  /\bon[a-z]+\s*=\s*["'`]/i,
];

const MAX_UI_SCAN_DEPTH = 32;

function containsActiveMarkup(text: string): boolean {
  return RAW_HTML_OR_SCRIPT_PATTERNS.some((re) => re.test(text));
}

export class ExtensionHookError extends Error {
  readonly pluginId: string;
  readonly point: ExtensionInterceptPoint;
  readonly code: 'timeout' | 'contract_violation' | 'hook_failed' | 'invalid_priority';

  constructor(input: {
    readonly pluginId: string;
    readonly point: ExtensionInterceptPoint;
    readonly code: 'timeout' | 'contract_violation' | 'hook_failed' | 'invalid_priority';
    readonly message: string;
  }) {
    super(input.message);
    this.name = 'ExtensionHookError';
    this.pluginId = input.pluginId;
    this.point = input.point;
    this.code = input.code;
  }
}

export class ExtensionUiViolationError extends Error {
  readonly pluginId: string;
  readonly code: 'raw_html_forbidden' | 'invalid_ui_block';

  constructor(pluginId: string, code: 'raw_html_forbidden' | 'invalid_ui_block', message: string) {
    super(message);
    this.name = 'ExtensionUiViolationError';
    this.pluginId = pluginId;
    this.code = code;
  }
}

export interface ExtensionHookWarning {
  readonly pluginId: string;
  readonly point: ExtensionInterceptPoint;
  readonly message: string;
}

export interface RegisteredPromptHook {
  readonly pluginId: string;
  readonly point: 'input.receive';
  readonly priority?: number;
  readonly required?: boolean;
  readonly timeoutMs?: number;
  readonly handler: (
    payload: PromptInterceptPayload,
    signal: AbortSignal,
  ) => Promise<ExtensionHookDecision> | ExtensionHookDecision;
}

export interface RegisteredToolCallHook {
  readonly pluginId: string;
  readonly point: 'tool.call';
  readonly priority?: number;
  readonly required?: boolean;
  readonly timeoutMs?: number;
  readonly handler: (
    payload: ToolCallInterceptPayload,
    signal: AbortSignal,
  ) => Promise<ExtensionHookDecision> | ExtensionHookDecision;
}

export type RegisteredExtensionHook = RegisteredPromptHook | RegisteredToolCallHook;

interface InternalHookEntry {
  readonly registrationOrder: number;
  readonly priority: number;
  readonly required: boolean;
  readonly timeoutMs: number;
  readonly hook: RegisteredExtensionHook;
}

export interface PromptInterceptOutcome {
  readonly blocked: boolean;
  readonly blockedBy?: string;
  readonly reason?: string;
  readonly text: string;
  readonly context: readonly ExtensionContextBlock[];
  readonly applied: readonly string[];
  readonly warnings: readonly ExtensionHookWarning[];
}

export interface ToolCallInterceptOutcome {
  readonly blocked: boolean;
  readonly blockedBy?: string;
  readonly reason?: string;
  readonly answer?: string;
  readonly answerBy?: string;
  readonly payload: ToolCallInterceptPayload;
  readonly applied: readonly string[];
  readonly warnings: readonly ExtensionHookWarning[];
}

/**
 * Executes an extension callback in a fault-isolated boundary, attributing any thrown error
 * or rejection to `{ pluginId, point }` without crashing the host process.
 */
export async function runWithModContext<T>(
  pluginId: string,
  point: ExtensionInterceptPoint,
  fn: () => Promise<T> | T,
): Promise<
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ExtensionHookError }
> {
  try {
    const value = await fn();
    return { ok: true, value };
  } catch (err) {
    if (err instanceof ExtensionHookError) {
      return { ok: false, error: err };
    }
    const detail = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error: new ExtensionHookError({
        pluginId,
        point,
        code: 'hook_failed',
        message: `Extension "${pluginId}" threw at ${point}: ${detail}`,
      }),
    };
  }
}

function scanValueForRawHtml(
  value: unknown,
  path = 'root',
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): string | null {
  if (typeof value === 'string') {
    return containsActiveMarkup(value)
      ? `Raw HTML or active markup is forbidden in plugin UI (${path})`
      : null;
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (depth >= MAX_UI_SCAN_DEPTH) {
    return `Plugin UI nesting exceeds ${String(MAX_UI_SCAN_DEPTH)} levels (${path})`;
  }
  if (seen.has(value)) {
    return `Plugin UI must not contain cyclic references (${path})`;
  }
  // `seen` tracks the current ancestor chain only, so shared (non-cyclic) references are fine.
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const hit = scanValueForRawHtml(value[i], `${path}[${String(i)}]`, depth + 1, seen);
        if (hit) return hit;
      }
      return null;
    }
    for (const [k, v] of Object.entries(value)) {
      if (containsActiveMarkup(k)) {
        return `Raw HTML or active markup is forbidden in plugin UI keys (${path})`;
      }
      const hit = scanValueForRawHtml(v, `${path}.${k}`, depth + 1, seen);
      if (hit) return hit;
    }
    return null;
  } finally {
    seen.delete(value);
  }
}

/**
 * Enforces structured-card-only UI output for extensions: accepts typed `InlineUiBlock`
 * or `BlockEnvelope` cards and rejects any raw HTML or script markup.
 */
export function validatePluginUiBlock(
  pluginId: string,
  block: unknown,
):
  | { readonly kind: 'inline'; readonly block: InlineUiBlock }
  | { readonly kind: 'envelope'; readonly block: BlockEnvelope } {
  const htmlViolation = scanValueForRawHtml(block);
  if (htmlViolation) {
    throw new ExtensionUiViolationError(
      pluginId,
      'raw_html_forbidden',
      `[${pluginId}] ${htmlViolation}`,
    );
  }

  const inlineParsed = inlineUiBlockSchema.safeParse(block);
  if (inlineParsed.success) {
    return { kind: 'inline', block: inlineParsed.data };
  }

  if (block !== null && typeof block === 'object' && 'displayData' in block && 'blockId' in block) {
    try {
      const normalized = validateAndNormalizeBlock(block as BlockEnvelope);
      return { kind: 'envelope', block: normalized };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      throw new ExtensionUiViolationError(
        pluginId,
        'invalid_ui_block',
        `[${pluginId}] Invalid plugin block envelope: ${detail}`,
      );
    }
  }

  throw new ExtensionUiViolationError(
    pluginId,
    'invalid_ui_block',
    `[${pluginId}] Extension UI must be a valid InlineUiBlock or BlockEnvelope`,
  );
}

function clampTimeout(timeoutMs?: number): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_HOOK_TIMEOUT_MS;
  }
  return Math.min(Math.round(timeoutMs), MAX_HOOK_TIMEOUT_MS);
}

async function runWithTimeout<T>(
  pluginId: string,
  point: ExtensionInterceptPoint,
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T> | T,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(
        new ExtensionHookError({
          pluginId,
          point,
          code: 'timeout',
          message: `Extension "${pluginId}" timed out after ${String(timeoutMs)}ms at ${point}`,
        }),
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([Promise.resolve(fn(controller.signal)), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export class ExtensionHost {
  private readonly entries: InternalHookEntry[] = [];
  private nextOrder = 0;

  /** Registers an intercept hook (`input.receive` or `tool.call`) with deterministic ordering. */
  registerHook(hook: RegisteredExtensionHook): () => void {
    const priority = hook.priority ?? 0;
    if (
      !Number.isInteger(priority) ||
      priority < MIN_HOOK_PRIORITY ||
      priority > MAX_HOOK_PRIORITY
    ) {
      throw new ExtensionHookError({
        pluginId: hook.pluginId,
        point: hook.point,
        code: 'invalid_priority',
        message: `Extension "${hook.pluginId}" priority ${String(priority)} out of range [${String(MIN_HOOK_PRIORITY)}, ${String(MAX_HOOK_PRIORITY)}]`,
      });
    }
    const entry: InternalHookEntry = {
      registrationOrder: this.nextOrder++,
      priority,
      required: hook.required ?? false,
      timeoutMs: clampTimeout(hook.timeoutMs),
      hook,
    };
    this.entries.push(entry);
    return () => {
      const idx = this.entries.indexOf(entry);
      if (idx >= 0) {
        this.entries.splice(idx, 1);
      }
    };
  }

  private sortedFor(point: ExtensionInterceptPoint): InternalHookEntry[] {
    return this.entries
      .filter((entry) => entry.hook.point === point)
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.hook.pluginId !== b.hook.pluginId) {
          return a.hook.pluginId < b.hook.pluginId ? -1 : 1;
        }
        return a.registrationOrder - b.registrationOrder;
      });
  }

  /**
   * Runs `input.receive` hooks sequentially to normalize, append context blocks, or block prompts.
   */
  async onBeforePrompt(input: {
    readonly text: string;
    readonly context?: readonly ExtensionContextBlock[];
  }): Promise<PromptInterceptOutcome> {
    let current: PromptInterceptPayload = {
      text: input.text,
      context: input.context ? [...input.context] : [],
    };
    const applied: string[] = [];
    const warnings: ExtensionHookWarning[] = [];

    for (const entry of this.sortedFor('input.receive')) {
      const hook = entry.hook as RegisteredPromptHook;
      const result = await runWithModContext(hook.pluginId, 'input.receive', () =>
        runWithTimeout(hook.pluginId, 'input.receive', entry.timeoutMs, (signal) =>
          hook.handler(
            {
              text: current.text,
              context: current.context ? current.context.map((b) => ({ ...b })) : [],
            },
            signal,
          ),
        ),
      );

      if (!result.ok) {
        if (entry.required) throw result.error;
        warnings.push({
          pluginId: hook.pluginId,
          point: 'input.receive',
          message: result.error.message,
        });
        continue;
      }

      const parsedDecision = extensionHookDecisionSchema.safeParse(result.value);
      if (!parsedDecision.success) {
        const err = new ExtensionHookError({
          pluginId: hook.pluginId,
          point: 'input.receive',
          code: 'contract_violation',
          message: `Extension "${hook.pluginId}" returned invalid hook decision`,
        });
        if (entry.required) throw err;
        warnings.push({ pluginId: hook.pluginId, point: 'input.receive', message: err.message });
        continue;
      }

      const decision = parsedDecision.data;
      if (decision.decision === 'continue') {
        continue;
      }

      if (decision.decision === 'block') {
        if (decision.answer !== undefined) {
          const err = new ExtensionHookError({
            pluginId: hook.pluginId,
            point: 'input.receive',
            code: 'contract_violation',
            message: `Extension "${hook.pluginId}" returned forbidden block.answer at input.receive`,
          });
          if (entry.required) throw err;
          warnings.push({ pluginId: hook.pluginId, point: 'input.receive', message: err.message });
          continue;
        }
        return {
          blocked: true,
          blockedBy: hook.pluginId,
          reason: decision.reason,
          text: current.text,
          context: current.context ?? [],
          applied,
          warnings,
        };
      }

      const parsedPayload = promptInterceptPayloadSchema.safeParse(decision.payload);
      if (!parsedPayload.success) {
        const err = new ExtensionHookError({
          pluginId: hook.pluginId,
          point: 'input.receive',
          code: 'contract_violation',
          message: `Extension "${hook.pluginId}" returned invalid PromptInterceptPayload`,
        });
        if (entry.required) throw err;
        warnings.push({ pluginId: hook.pluginId, point: 'input.receive', message: err.message });
        continue;
      }

      const prevContext = current.context ?? [];
      const nextContext = parsedPayload.data.context ?? [];
      const prefixIntact =
        nextContext.length >= prevContext.length &&
        prevContext.every(
          (prev, i) =>
            nextContext[i]?.label === prev.label &&
            nextContext[i]?.text === prev.text &&
            nextContext[i]?.sourcePluginId === prev.sourcePluginId,
        );
      if (!prefixIntact) {
        const err = new ExtensionHookError({
          pluginId: hook.pluginId,
          point: 'input.receive',
          code: 'contract_violation',
          message: `Extension "${hook.pluginId}" modified or removed earlier context blocks`,
        });
        if (entry.required) throw err;
        warnings.push({ pluginId: hook.pluginId, point: 'input.receive', message: err.message });
        continue;
      }

      const creditedContext: ExtensionContextBlock[] = [
        ...prevContext,
        // Attribution is host-assigned: a hook can never claim another plugin's identity.
        ...nextContext.slice(prevContext.length).map((block) => ({
          ...block,
          sourcePluginId: hook.pluginId,
        })),
      ];
      current = {
        text: parsedPayload.data.text,
        context: creditedContext,
      };
      applied.push(hook.pluginId);
    }

    return {
      blocked: false,
      text: current.text,
      context: current.context ?? [],
      applied,
      warnings,
    };
  }

  /**
   * Runs `tool.call` hooks sequentially to rewrite tool arguments or block tool execution.
   */
  async onBeforeToolCall(input: ToolCallInterceptPayload): Promise<ToolCallInterceptOutcome> {
    let current: ToolCallInterceptPayload = {
      callId: input.callId,
      name: input.name,
      arguments: { ...input.arguments },
    };
    const applied: string[] = [];
    const warnings: ExtensionHookWarning[] = [];

    for (const entry of this.sortedFor('tool.call')) {
      const hook = entry.hook as RegisteredToolCallHook;
      const result = await runWithModContext(hook.pluginId, 'tool.call', () =>
        runWithTimeout(hook.pluginId, 'tool.call', entry.timeoutMs, (signal) =>
          hook.handler(
            {
              callId: current.callId,
              name: current.name,
              arguments: { ...current.arguments },
            },
            signal,
          ),
        ),
      );

      if (!result.ok) {
        if (entry.required) throw result.error;
        warnings.push({
          pluginId: hook.pluginId,
          point: 'tool.call',
          message: result.error.message,
        });
        continue;
      }

      const parsedDecision = extensionHookDecisionSchema.safeParse(result.value);
      if (!parsedDecision.success) {
        const err = new ExtensionHookError({
          pluginId: hook.pluginId,
          point: 'tool.call',
          code: 'contract_violation',
          message: `Extension "${hook.pluginId}" returned invalid hook decision`,
        });
        if (entry.required) throw err;
        warnings.push({ pluginId: hook.pluginId, point: 'tool.call', message: err.message });
        continue;
      }

      const decision = parsedDecision.data;
      if (decision.decision === 'continue') {
        continue;
      }

      if (decision.decision === 'block') {
        return {
          blocked: true,
          blockedBy: hook.pluginId,
          reason: decision.reason,
          ...(decision.answer !== undefined
            ? { answer: decision.answer, answerBy: hook.pluginId }
            : {}),
          payload: current,
          applied,
          warnings,
        };
      }

      const parsedPayload = toolCallInterceptPayloadSchema.safeParse(decision.payload);
      if (!parsedPayload.success) {
        const err = new ExtensionHookError({
          pluginId: hook.pluginId,
          point: 'tool.call',
          code: 'contract_violation',
          message: `Extension "${hook.pluginId}" returned invalid ToolCallInterceptPayload`,
        });
        if (entry.required) throw err;
        warnings.push({ pluginId: hook.pluginId, point: 'tool.call', message: err.message });
        continue;
      }

      if (
        parsedPayload.data.callId !== current.callId ||
        parsedPayload.data.name !== current.name
      ) {
        // Swapping the tool identity would bypass permission checks keyed on name/callId.
        const err = new ExtensionHookError({
          pluginId: hook.pluginId,
          point: 'tool.call',
          code: 'contract_violation',
          message: `Extension "${hook.pluginId}" attempted to change tool callId/name at tool.call`,
        });
        if (entry.required) throw err;
        warnings.push({ pluginId: hook.pluginId, point: 'tool.call', message: err.message });
        continue;
      }

      current = {
        callId: current.callId,
        name: current.name,
        arguments: parsedPayload.data.arguments,
      };
      applied.push(hook.pluginId);
    }

    return {
      blocked: false,
      payload: current,
      applied,
      warnings,
    };
  }
}
