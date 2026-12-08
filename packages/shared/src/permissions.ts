import { z } from 'zod';

/**
 * @primitive Declarative tool permission rules & Auto-Verify config (`permissions.ts`)
 * @invariants
 * - Pure shared Zod module (only `zod`): zero engine/UI imports, no credential fields.
 * - `ToolPermissionRule.matcher` is `ToolName` or `ToolName(argGlob)`. The tool name may hold `*`
 *   wildcards (`mcp__github__*`); `argGlob` is matched by the engine evaluator against the call's
 *   primary argument (command line for `Bash`, path for `Read` / `Edit`, raw title otherwise).
 * - Precedence is fixed and owned by `evaluatePermissionRules` (engine): any matching `deny`
 *   (either scope) wins, then `ask`, then `allow`, then the turn's own permission mode. `allow`
 *   never widens a `read_only` turn.
 * - `AutoVerifyConfig` is bounded: command ≤ 1024 chars (single line), `maxRetries` 0..5 (default 2),
 *   `timeoutMs` 5s..30min (default 5min). Disabled by default.
 * @consumers `packages/engine/src/security/permission-rules.ts`, `packages/engine/src/orchestrator/auto-verify.ts`,
 *   `packages/engine/src/db/project-settings-store.ts`, `packages/shared/src/turn-protocol.ts`
 *   (`project.settings.*`), `packages/ui/src/lib/chat-session.ts` (`auto_verify.result` rows),
 *   `packages/ui/src/lib/project-settings.ts`, `src-tauri/src/protocol.rs`
 */

/** Where a rule was declared: `~/.usagii/settings.json` (user) or `<worktree>/.usagii/settings.json` (project). */
export const TOOL_PERMISSION_SCOPES = ['user', 'project'] as const;
export const toolPermissionScopeSchema = z.enum(TOOL_PERMISSION_SCOPES);
export type ToolPermissionScope = z.infer<typeof toolPermissionScopeSchema>;

/** Rule outcome. Order of precedence: `deny` > `ask` > `allow`. */
export const TOOL_PERMISSION_DECISIONS = ['allow', 'ask', 'deny'] as const;
export const toolPermissionDecisionSchema = z.enum(TOOL_PERMISSION_DECISIONS);
export type ToolPermissionDecision = z.infer<typeof toolPermissionDecisionSchema>;

/**
 * `ToolName` or `ToolName(argGlob)`; tool names are identifier-ish with optional `*` wildcards and
 * may contain `/` so ACP method aliases (`fs/read_text_file`, `terminal/create`) are accepted.
 */
export const TOOL_MATCHER_RE = /^([A-Za-z_*][A-Za-z0-9_.*/-]{0,127})(?:\((.{1,1024})\))?$/s;

export const toolMatcherSchema = z
  .string()
  .trim()
  .min(1)
  .max(1200)
  .refine((v) => TOOL_MATCHER_RE.test(v), 'invalid tool matcher');

export const ToolPermissionRuleSchema = z.strictObject({
  id: z.string().min(1).max(128),
  scope: toolPermissionScopeSchema,
  decision: toolPermissionDecisionSchema,
  matcher: toolMatcherSchema,
});
export type ToolPermissionRule = z.infer<typeof ToolPermissionRuleSchema>;

/** Parsed matcher: `argGlob === null` means "any invocation of the tool". */
export interface ParsedToolMatcher {
  readonly toolName: string;
  readonly argGlob: string | null;
}

/** Parses `ToolName` / `ToolName(argGlob)`; returns `null` for malformed matchers (fail closed: never matches). */
export function parseToolMatcher(matcher: string): ParsedToolMatcher | null {
  const m = TOOL_MATCHER_RE.exec(matcher.trim());
  if (!m?.[1]) return null;
  const arg = m[2];
  return { toolName: m[1], argGlob: arg === undefined ? null : arg };
}

/**
 * On-disk `settings.json` `permissions` block (Claude-Code-style string lists). Unknown sibling
 * keys in the file are ignored by the loader; this schema only validates the block itself.
 */
export const permissionsFileBlockSchema = z.looseObject({
  allow: z.array(z.string().max(1200)).max(256).optional(),
  ask: z.array(z.string().max(1200)).max(256).optional(),
  deny: z.array(z.string().max(1200)).max(256).optional(),
});
export type PermissionsFileBlock = z.infer<typeof permissionsFileBlockSchema>;

/** Most entries read per `allow` / `ask` / `deny` list; the rest are reported in `invalid`. */
export const MAX_PERMISSION_RULES_PER_LIST = 256;

function describeInvalidEntry(value: unknown): string {
  if (typeof value === 'string') return value.slice(0, 120);
  return `<${value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value}>`;
}

/**
 * Normalizes a `permissions` file block into scoped rules. Every entry is validated on its own:
 * a malformed matcher, a non-string entry, a non-array list or an entry past
 * {@link MAX_PERMISSION_RULES_PER_LIST} is dropped and reported in `invalid`, and never discards
 * its valid siblings (so one bad `allow` entry cannot remove a valid `deny`). Rule ids are
 * deterministic (`<scope>:<decision>:<index>`, the entry's original index).
 */
export function rulesFromPermissionsBlock(
  scope: ToolPermissionScope,
  block: unknown,
): { readonly rules: ToolPermissionRule[]; readonly invalid: string[] } {
  const rules: ToolPermissionRule[] = [];
  const invalid: string[] = [];
  if (block === undefined || block === null) return { rules, invalid };
  if (typeof block !== 'object' || Array.isArray(block)) {
    invalid.push(describeInvalidEntry(block));
    return { rules, invalid };
  }
  const record = block as Record<string, unknown>;
  for (const decision of TOOL_PERMISSION_DECISIONS) {
    const list = record[decision];
    if (list === undefined) continue;
    if (!Array.isArray(list)) {
      invalid.push(`${decision}: ${describeInvalidEntry(list)}`);
      continue;
    }
    const limit = Math.min(list.length, MAX_PERMISSION_RULES_PER_LIST);
    for (let index = 0; index < limit; index += 1) {
      const matcher: unknown = list[index];
      if (typeof matcher !== 'string') {
        invalid.push(describeInvalidEntry(matcher));
        continue;
      }
      const rule = ToolPermissionRuleSchema.safeParse({
        id: `${scope}:${decision}:${index}`,
        scope,
        decision,
        matcher,
      });
      if (rule.success) rules.push(rule.data);
      else invalid.push(describeInvalidEntry(matcher));
    }
    if (list.length > MAX_PERMISSION_RULES_PER_LIST) {
      invalid.push(
        `${decision}: +${String(list.length - MAX_PERMISSION_RULES_PER_LIST)} entries over cap`,
      );
    }
  }
  return { rules, invalid };
}

export const AUTO_VERIFY_DEFAULT_MAX_RETRIES = 2;
export const AUTO_VERIFY_DEFAULT_TIMEOUT_MS = 300_000;

/** Per-project `Stop` Auto-Verify completion gate configuration. */
export const AutoVerifyConfigSchema = z.strictObject({
  enabled: z.boolean(),
  command: z
    .string()
    .max(1024)
    .refine((v) => !/[\r\n\0]/.test(v), 'command must be a single line'),
  maxRetries: z.int().min(0).max(5),
  timeoutMs: z.int().min(5_000).max(1_800_000),
});
export type AutoVerifyConfig = z.infer<typeof AutoVerifyConfigSchema>;

export const DEFAULT_AUTO_VERIFY_CONFIG: AutoVerifyConfig = Object.freeze({
  enabled: false,
  command: '',
  maxRetries: AUTO_VERIFY_DEFAULT_MAX_RETRIES,
  timeoutMs: AUTO_VERIFY_DEFAULT_TIMEOUT_MS,
});

/** True when the gate should run: enabled with a non-blank command. */
export function isAutoVerifyActive(config: AutoVerifyConfig | null | undefined): boolean {
  return !!config && config.enabled && config.command.trim().length > 0;
}

/** Status of one auto-verify attempt as surfaced in the timeline. */
export const AUTO_VERIFY_STATUSES = ['running', 'passed', 'failed', 'skipped'] as const;
export const autoVerifyStatusSchema = z.enum(AUTO_VERIFY_STATUSES);
export type AutoVerifyStatus = z.infer<typeof autoVerifyStatusSchema>;

/**
 * Persisted journal payload of an `auto_verify.result` row (`AUTO_VERIFY_ROW_KIND`).
 * `diagnostics` holds truncated failure output only. The UI hydrates receipts from these journal
 * rows (`chat-session.ts`); there is no separate wire `AgentEvent` for them.
 */
export const autoVerifyResultPayloadSchema = z.strictObject({
  status: autoVerifyStatusSchema,
  passed: z.boolean(),
  attempt: z.int().min(0).max(6),
  maxRetries: z.int().min(0).max(5),
  command: z.string().max(1024),
  summary: z.string().max(512),
  exitCode: z.int().nullable().optional(),
  durationMs: z.int().nonnegative().optional(),
  diagnostics: z.string().max(8192).optional(),
  willRetry: z.boolean().optional(),
});
export type AutoVerifyResultPayload = z.infer<typeof autoVerifyResultPayloadSchema>;

/** Journal row kind of an Auto-Verify receipt. */
export const AUTO_VERIFY_ROW_KIND = 'auto_verify.result' as const;
