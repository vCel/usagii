import { z } from 'zod';
import { UiCapabilityTierSchema } from './generative-ui';

/**
 * @primitive Composer model / effort / permission control contracts (`model-controls.ts`)
 * @invariants
 * - Pure shared Zod module (only `zod` + `generative-ui`): zero engine/UI imports and no credential fields.
 * - `modelIdSchema` is 1..200 printable ASCII chars without spaces; `CLI_SAFE_MODEL_ID_RE` additionally rejects flag injection (a leading `-`) and shell metacharacters (one leading `@` / `~` before an alphanumeric is allowed, e.g. `@preset/x`, `~anthropic/claude-opus-latest`) so `buildHarnessTurnArgs` fails closed to the harness default on an unsafe model id.
 * - `harnessCliArgsSchema` is strict: 1..4 nonblank tokens per list (≤128 chars), `model` must contain the `{model}` placeholder, and unmapped effort levels append nothing.
 * - `openRouterModelSlug` maps two legacy short ids and otherwise returns the id only for a native `provider/model` slug, `undefined` for anything else.
 * @consumers `packages/shared/src/protocol.ts` (enum re-exports), `packages/shared/src/turn-protocol.ts` (`thread.send` fields), `packages/shared/src/subagents.ts`, `packages/shared/src/acp-manifest.ts`, `packages/engine/src/turns/durable-chat.ts`, `packages/engine/src/adapters/openrouter/adapter.ts`, `packages/ui/src/lib/model-catalog.ts`, `<Composer />`, `packages/engine/test/turn-controls.test.ts`
 *
 * Per-turn composer controls (spec: composer-model-effort-permissions R9/Q1-Q3).
 * Shared by the durable wire contract and the ACP harness manifests.
 */

/** Reasoning effort levels, in slider order. `default` = route/harness default. */
export const REASONING_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export const reasoningEffortSchema = z.enum(REASONING_EFFORTS);
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;

/** Permission levels: full = allow, ask = ask on writes, read_only = deny writes (Q3). */
export const PERMISSION_LEVELS = ['full', 'ask', 'read_only'] as const;
export const permissionLevelSchema = z.enum(PERMISSION_LEVELS);
export type PermissionLevel = z.infer<typeof permissionLevelSchema>;

/** Sandbox policies for turn & subagent execution. */
export const SANDBOX_POLICIES = ['read-only', 'workspace', 'full-access'] as const;
export const sandboxPolicySchema = z.enum(SANDBOX_POLICIES);
export type SandboxPolicy = z.infer<typeof sandboxPolicySchema>;

/** Approval policies for tool execution. */
export const APPROVAL_MODES = ['on-request', 'auto'] as const;
export const approvalModeSchema = z.enum(APPROVAL_MODES);
export type ApprovalMode = z.infer<typeof approvalModeSchema>;

/** Mid-stream send handling modes when a turn is already active. */
export const SEND_QUEUE_MODES = ['steer', 'queue'] as const;
export const sendQueueModeSchema = z.enum(SEND_QUEUE_MODES);
export type SendQueueMode = z.infer<typeof sendQueueModeSchema>;

/** Model ids are 1..200 printable ASCII chars without spaces (e.g. `openai/gpt-5:free`). */
export const MODEL_ID_MAX = 200;
export const modelIdSchema = z
  .string()
  .regex(/^[\x21-\x7e]+$/)
  .max(MODEL_ID_MAX);

const OPENROUTER_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:@/-]*$/;

/** Older provider registry seeds use short IDs; discovered routes use native slugs. */
export function openRouterModelSlug(modelId: string): string | undefined {
  if (modelId === 'gpt-4.1-mini') return 'openai/gpt-4.1-mini';
  if (modelId === 'claude-sonnet-4-5') return 'anthropic/claude-sonnet-4.5';
  return OPENROUTER_SLUG_RE.test(modelId) ? modelId : undefined;
}

/** One entry of a built-in harness model catalog (Q1). */
export const harnessModelSchema = z.strictObject({
  modelId: modelIdSchema,
  displayName: z.string().min(1).max(64),
  provider: z.string().min(1).max(64),
  /** Human context size label, e.g. `200K`, `1M`. */
  contextWindow: z.string().min(1).max(16).optional(),
  tag: z.string().min(1).max(32).optional(),
  default: z.boolean().optional(),
  uiTier: UiCapabilityTierSchema.optional(),
});
export type HarnessModel = z.infer<typeof harnessModelSchema>;

/** Placeholder replaced by the chosen model id inside `HarnessCliArgs.model`. */
export const MODEL_ARG_PLACEHOLDER = '{model}';

const cliArgList = z.array(z.string().min(1).max(128)).min(1).max(4);

/**
 * Declarative per-harness CLI args for the composer controls (Q2). Every key is
 * optional; a harness without a key ignores that control and the UI disables it.
 * - `model`: arg tokens appended when a model is chosen; `{model}` is replaced.
 * - `effort`: arg tokens per non-default level; unmapped levels append nothing.
 * - `readOnly`: optional native arg tokens appended for `read_only` turns.
 */
export const harnessCliArgsSchema = z.strictObject({
  model: cliArgList
    .refine((tokens) => tokens.some((t) => t.includes(MODEL_ARG_PLACEHOLDER)), {
      message: 'model args must contain the {model} placeholder',
    })
    .optional(),
  effort: z
    .strictObject({
      low: cliArgList.optional(),
      medium: cliArgList.optional(),
      high: cliArgList.optional(),
      xhigh: cliArgList.optional(),
      max: cliArgList.optional(),
    })
    .optional(),
  readOnly: cliArgList.optional(),
});
export type HarnessCliArgs = z.infer<typeof harnessCliArgsSchema>;

/**
 * Model ids substituted into a CLI arg must start alphanumeric, or with one `@`
 * / `~` followed by an alphanumeric (OpenRouter `@preset/...` and
 * `~provider/model-latest` ids), never `-` (no flag injection), and contain no
 * shell metacharacters (`.cmd` shims may run via cmd). 1..200 chars.
 */
export const CLI_SAFE_MODEL_ID_RE = /^(?=[@~]?[A-Za-z0-9])[@~A-Za-z0-9][A-Za-z0-9._:/@+-]{0,199}$/;

/**
 * Builds the extra CLI args for one turn from a manifest's declarative
 * templates. Absent templates or values contribute nothing; a model id that is
 * not CLI-safe is ignored (fail closed to the harness default model).
 */
export function buildHarnessTurnArgs(
  cliArgs: HarnessCliArgs | undefined,
  input: {
    readonly modelId?: string | null;
    readonly effort?: ReasoningEffort | null;
    readonly readOnly?: boolean;
  },
): string[] {
  if (!cliArgs) return [];
  const out: string[] = [];
  if (input.modelId && cliArgs.model && CLI_SAFE_MODEL_ID_RE.test(input.modelId)) {
    const id = input.modelId;
    out.push(...cliArgs.model.map((t) => t.split(MODEL_ARG_PLACEHOLDER).join(id)));
  }
  if (input.effort && input.effort !== 'default') {
    const tokens = cliArgs.effort?.[input.effort];
    if (tokens) out.push(...tokens);
  }
  if (input.readOnly && cliArgs.readOnly) {
    out.push(...cliArgs.readOnly);
  }
  return out;
}

const sessionConfigIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_.-]{0,63}$/i, 'config option ids are 1..64 word characters');
const sessionConfigValueSchema = z.string().min(1).max(64);

/**
 * @primitive harnessSessionConfigSchema & buildHarnessSessionConfig
 * @invariants
 * - For ACP adapters that take the composer controls as ACP session config options
 *   (`session/set_config_option`) instead of CLI flags (`claude-agent-acp`, `codex-acp`).
 * - `model`: the config option id that takes the model id; the id must pass `modelIdSchema`.
 * - `effort`: the config option id and the value sent per non-default level; unmapped levels set nothing.
 * - `readOnly`: the config option id and value that make the session read-only.
 * - `buildHarnessSessionConfig` is pure; entries come out in model, effort, read-only order, so a
 *   model switch never resets an effort sent after it.
 * @consumers `packages/shared/src/acp-manifest.ts`, `withTurnArgs` in `packages/engine/src/turns/durable-chat.ts`,
 *   `AcpAdapter` (applies the entries after `session/new` / `session/load` / `session/resume`)
 */
export const harnessSessionConfigSchema = z.strictObject({
  model: sessionConfigIdSchema.optional(),
  effort: z
    .strictObject({
      configId: sessionConfigIdSchema,
      values: z.strictObject({
        low: sessionConfigValueSchema.optional(),
        medium: sessionConfigValueSchema.optional(),
        high: sessionConfigValueSchema.optional(),
        xhigh: sessionConfigValueSchema.optional(),
        max: sessionConfigValueSchema.optional(),
      }),
    })
    .optional(),
  readOnly: z
    .strictObject({ configId: sessionConfigIdSchema, value: sessionConfigValueSchema })
    .optional(),
});
export type HarnessSessionConfig = z.infer<typeof harnessSessionConfigSchema>;

/** One ACP `session/set_config_option` call: `{ configId, value }`. */
export interface HarnessSessionConfigEntry {
  readonly configId: string;
  readonly value: string;
}

/** The ACP session config entries for one turn's composer controls (see `harnessSessionConfigSchema`). */
export function buildHarnessSessionConfig(
  sessionConfig: HarnessSessionConfig | undefined,
  input: {
    readonly modelId?: string | null;
    readonly effort?: ReasoningEffort | null;
    readonly readOnly?: boolean;
  },
): HarnessSessionConfigEntry[] {
  if (!sessionConfig) return [];
  const out: HarnessSessionConfigEntry[] = [];
  if (input.modelId && sessionConfig.model && modelIdSchema.safeParse(input.modelId).success) {
    out.push({ configId: sessionConfig.model, value: input.modelId });
  }
  if (input.effort && input.effort !== 'default' && sessionConfig.effort) {
    const value = sessionConfig.effort.values[input.effort];
    if (value) out.push({ configId: sessionConfig.effort.configId, value });
  }
  if (input.readOnly && sessionConfig.readOnly) {
    out.push({ configId: sessionConfig.readOnly.configId, value: sessionConfig.readOnly.value });
  }
  return out;
}
