import { z } from 'zod';
import { approvalModeSchema, sandboxPolicySchema } from './model-controls';

/**
 * @primitive SubagentProfileSchema & SubagentRunStateSchema
 * @invariants
 * - Harness-locked subagent profile (`harnessId`, `providerId`, `modelId`, `reasoningEffort`, `workspaceMode`, `toolPolicies`, `maxTurns`).
 * - Two-tier routing (`roleKind`: `'explore' | 'verify'` -> `'lightweight'`; `'implement' | 'review'` -> `'flagship'`) while preserving static prefix bytes.
 * - Flat execution model with 1/5 -> 5/5 step roadmap and bounded <=300-token (`<=1200` char) return envelope.
 * @consumers SubagentOrchestrator, SubagentCard, Settings Subagents tab
 */

export const subagentWorkspaceModeSchema = z.enum(['inherit', 'worktree', 'read_only']);
export type SubagentWorkspaceMode = z.infer<typeof subagentWorkspaceModeSchema>;

export const subagentRoleKindSchema = z.enum(['explore', 'verify', 'implement', 'review']);
export type SubagentRoleKind = z.infer<typeof subagentRoleKindSchema>;

export const subagentModelTierSchema = z.enum(['lightweight', 'flagship']);
export type SubagentModelTier = z.infer<typeof subagentModelTierSchema>;

export const SUBAGENT_ICON_IDS = [
  'compass',
  'code',
  'pr',
  'checks',
  'bot',
  'shield',
  'sparkles',
  'terminal',
  'bug',
  'database',
  'layers',
  'globe',
] as const;
export const subagentIconSchema = z.enum(SUBAGENT_ICON_IDS);
export type SubagentIconId = z.infer<typeof subagentIconSchema>;

export const SUBAGENT_COLOR_IDS = [
  'honey',
  'sky',
  'emerald',
  'violet',
  'coral',
  'amber',
  'rose',
  'slate',
] as const;
export const subagentColorSchema = z.enum(SUBAGENT_COLOR_IDS);
export type SubagentColorId = z.infer<typeof subagentColorSchema>;

/** `inherit` pins a visible rule that defers to the parent thread's policy (same as unlisted). */
export const SUBAGENT_TOOL_POLICIES = ['inherit', 'allow', 'ask', 'deny'] as const;
export const subagentToolPolicySchema = z.enum(SUBAGENT_TOOL_POLICIES);
export type SubagentToolPolicy = z.infer<typeof subagentToolPolicySchema>;

/**
 * @primitive SUBAGENT_INHERIT_HARNESS_ID
 * @invariants
 * - Sentinel profile `harnessId` meaning "run the worker on the parent chat's harness" (UI label
 *   "Inherit current"). The engine resolves it to the parent turn's harness and passes no profile
 *   model, so the parent harness keeps its own model selection.
 * - Never a real harness id; no harness registry may register `'inherit'`.
 * @consumers `DEFAULT_SUBAGENT_PROFILES` (`explore`), `DurableChatService` subagent spawn,
 *   `SubagentsSettingsPanel`, `subagent-settings.ts` legacy import
 */
export const SUBAGENT_INHERIT_HARNESS_ID = 'inherit';

/**
 * Profile `modelId` meaning "the harness's own default model": the engine passes no model arg to
 * the child (used by repo agent imports that declare no model).
 */
export const SUBAGENT_HARNESS_DEFAULT_MODEL_ID = 'default';

/**
 * Legacy sentinel written before the in-process direct-API worker path was dropped (spec R6). It
 * meant the same thing as {@link SUBAGENT_INHERIT_HARNESS_ID}; accepted on input, never emitted.
 */
export const LEGACY_SUBAGENT_DIRECT_API_HARNESS_ID = 'direct-api';

/** Registry id of Google Antigravity (`OfficialBinaryRoute`, binary `agy`). */
export const ANTIGRAVITY_HARNESS_ID = 'antigravity';
/** Short alias users write for Antigravity (the CLI binary name); read as {@link ANTIGRAVITY_HARNESS_ID}. */
export const AGY_HARNESS_ALIAS = 'agy';

/**
 * @primitive normalizeSubagentHarnessId
 * @invariants Maps the legacy subagent sentinel `'direct-api'` to `'inherit'`, the Antigravity
 * binary alias `'agy'` to the registry id `'antigravity'` (a first-class `OfficialBinaryRoute`
 * harness: the vendor CLI owns its own login; usagii never reads its OAuth files or pools accounts),
 * and returns every other id unchanged. `subagentProfileSchema` applies it to `harnessId`, so every
 * parsed profile (IPC frames, SQLite rows, UI settings, localStorage import, repo agent imports)
 * carries `'inherit'` / `'antigravity'`, never `'direct-api'` / `'agy'`.
 * Only for subagent profile harness ids: the chat-routing `'direct-api'` harness of provider routes
 * (`direct-api::<provider>::<model>`) is a different thing and must not be passed through it.
 * @consumers `subagentProfileSchema`, `DurableChatService` subagent spawn, `subagent-settings.ts`,
 *   `scanRepoAgents`
 */
export function normalizeSubagentHarnessId(harnessId: string): string {
  if (harnessId === LEGACY_SUBAGENT_DIRECT_API_HARNESS_ID) return SUBAGENT_INHERIT_HARNESS_ID;
  if (harnessId.trim().toLowerCase() === AGY_HARNESS_ALIAS) return ANTIGRAVITY_HARNESS_ID;
  return harnessId;
}

/** True when a profile harness id means "use the parent chat's harness" (`'inherit'` or legacy `'direct-api'`). */
export function isSubagentInheritHarnessId(harnessId: string): boolean {
  return normalizeSubagentHarnessId(harnessId) === SUBAGENT_INHERIT_HARNESS_ID;
}

/**
 * @primitive USAGII_CANONICAL_TOOL_IDS
 * @invariants
 * - The canonical usagii tool ids a subagent profile's `toolPolicies` speak. Repo agent imports
 *   map foreign aliases (`Read`, `Grep`, `Edit`, `Bash`, `run_shell_command`, ...) onto these.
 * - `SUBAGENT_WRITE_TOOL_IDS` mutate files and `SUBAGENT_SHELL_TOOL_IDS` run arbitrary commands:
 *   both are hard-blocked at the engine boundary for read-only / `explore` profiles regardless of
 *   the profile's own hooks. `run_tests` / `typecheck` are fixed verification commands, not shell.
 * @consumers `AgentHookRunner`, `scanRepoAgents`, `strictToolPolicies`, `SubagentsSettingsPanel` tool rule editor
 */
export const USAGII_CANONICAL_TOOL_IDS = [
  'read_file',
  'list_files',
  'grep_search',
  'ast_outline',
  'git_diff',
  'git_log',
  'web_fetch',
  'write_file',
  'edit_file',
  'run_command',
  'run_tests',
  'typecheck',
] as const;
export type UsagiiCanonicalToolId = (typeof USAGII_CANONICAL_TOOL_IDS)[number];
export const SUBAGENT_WRITE_TOOL_IDS: readonly UsagiiCanonicalToolId[] = [
  'write_file',
  'edit_file',
];
export const SUBAGENT_SHELL_TOOL_IDS: readonly UsagiiCanonicalToolId[] = ['run_command'];

/**
 * Foreign (harness-native) tool names -> canonical usagii tool ids, keyed by a compact lowercase
 * form (`[^a-z0-9]` removed) so `MultiEdit`, `multi_edit` and `multiedit` all match.
 * Sources: Claude Code (`Read`, `Grep`, `Glob`, `LS`, `Edit`, `MultiEdit`, `Write`, `Bash`,
 * `WebFetch`), OpenCode (`read`, `grep`, `glob`, `list`, `edit`, `write`, `patch`, `bash`,
 * `webfetch`), Gemini CLI (`read_file`, `read_many_files`, `search_file_content`, `glob`,
 * `list_directory`, `replace`, `write_file`, `run_shell_command`, `web_fetch`), Cursor and ACP
 * tool kinds (`read`, `search`, `edit`, `execute`, `fetch`).
 */
const FOREIGN_TOOL_ALIASES: Readonly<Record<string, UsagiiCanonicalToolId>> = {
  read: 'read_file',
  readfile: 'read_file',
  readmanyfiles: 'read_file',
  view: 'read_file',
  notebookread: 'read_file',
  grep: 'grep_search',
  grepsearch: 'grep_search',
  search: 'grep_search',
  searchfilecontent: 'grep_search',
  codebasesearch: 'grep_search',
  glob: 'list_files',
  ls: 'list_files',
  list: 'list_files',
  listfiles: 'list_files',
  listdirectory: 'list_files',
  listdir: 'list_files',
  astoutline: 'ast_outline',
  gitdiff: 'git_diff',
  gitlog: 'git_log',
  webfetch: 'web_fetch',
  fetch: 'web_fetch',
  edit: 'edit_file',
  editfile: 'edit_file',
  multiedit: 'edit_file',
  replace: 'edit_file',
  patch: 'edit_file',
  applypatch: 'edit_file',
  notebookedit: 'edit_file',
  strreplace: 'edit_file',
  write: 'write_file',
  writefile: 'write_file',
  create: 'write_file',
  bash: 'run_command',
  shell: 'run_command',
  execute: 'run_command',
  runcommand: 'run_command',
  runshellcommand: 'run_command',
  runterminalcmd: 'run_command',
  terminal: 'run_command',
  runtests: 'run_tests',
  typecheck: 'typecheck',
};

const CANONICAL_TOOL_ID_SET: ReadonlySet<string> = new Set(USAGII_CANONICAL_TOOL_IDS);

/**
 * @primitive canonicalizeSubagentToolName
 * @invariants Maps a canonical, foreign (`Read`, `MultiEdit`, `run_shell_command`, ...) or
 *   MCP-qualified (`mcp__server__tool`) tool name to its canonical usagii tool id, or `null` when it
 *   has no equivalent. Pure; the single alias table the engine runner and the profile migration
 *   share, so a migrated allowlist means what the legacy runner enforced.
 * @consumers `canonicalizeToolName` (engine `tool-aliases.ts`), `strictToolPolicies`
 */
export function canonicalizeSubagentToolName(name: string): UsagiiCanonicalToolId | null {
  const trimmed = name.trim();
  if (CANONICAL_TOOL_ID_SET.has(trimmed)) return trimmed as UsagiiCanonicalToolId;
  const base = trimmed.includes('__') ? (trimmed.split('__').at(-1) ?? trimmed) : trimmed;
  if (CANONICAL_TOOL_ID_SET.has(base)) return base as UsagiiCanonicalToolId;
  return FOREIGN_TOOL_ALIASES[base.toLowerCase().replace(/[^a-z0-9]/g, '')] ?? null;
}

export const agentHookEventSchema = z.enum([
  'onBeforeToolCall',
  'onFileMutated',
  'onTurnCompleted',
]);
export type AgentHookEvent = z.infer<typeof agentHookEventSchema>;
export const agentHookActionSchema = z.enum(['block', 'auto-fix', 'command']);
export type AgentHookAction = z.infer<typeof agentHookActionSchema>;

export const AGENT_HOOK_MIN_TIMEOUT_MS = 100;
export const AGENT_HOOK_MAX_TIMEOUT_MS = 600_000;
export const AGENT_HOOK_DEFAULT_TIMEOUT_MS = 30_000;
export const AGENT_HOOK_MAX_RULES = 16;
export const SUBAGENT_MAX_INSTRUCTIONS_CHARS = 8000;

/**
 * @primitive AgentHookRuleSchema
 * @invariants
 * - `event`: `onBeforeToolCall` (matcher = tool-name glob, canonical or harness-native),
 *   `onFileMutated` (matcher = workspace-relative path glob), `onTurnCompleted` (matcher unused).
 *   No matcher = every tool / every file.
 * - `action`: `block` refuses the tool call (or fails the step for a matched mutation / a turn);
 *   `command` runs `command` and fails on a non-zero exit or timeout; `auto-fix` runs `command`
 *   and never fails (its exit is recorded). `command` and `auto-fix` require `command`.
 * - `timeoutMs` is bounded `100..600000` (default `30000`); a timed-out command counts as failed.
 * - Rules run sequentially in declared order, deterministically, by `AgentHookRunner`.
 * @consumers `subagentProfileSchema.hooks`, `AgentHookRunner`, `scanRepoAgents`, Settings profile editor
 */
export const agentHookRuleSchema = z
  .strictObject({
    event: agentHookEventSchema,
    matcher: z.string().min(1).max(256).optional(),
    action: agentHookActionSchema,
    command: z.string().min(1).max(1024).optional(),
    timeoutMs: z
      .int()
      .min(AGENT_HOOK_MIN_TIMEOUT_MS)
      .max(AGENT_HOOK_MAX_TIMEOUT_MS)
      .default(AGENT_HOOK_DEFAULT_TIMEOUT_MS),
  })
  .superRefine((rule, ctx) => {
    if (rule.action !== 'block' && (rule.command === undefined || rule.command.trim() === '')) {
      ctx.addIssue({
        code: 'custom',
        message: `Hook action '${rule.action}' needs a command`,
        path: ['command'],
      });
    }
  });
export type AgentHookRule = z.infer<typeof agentHookRuleSchema>;

/** Max fallback models per profile (tried in order when the primary model cannot start). */
export const SUBAGENT_MAX_FALLBACK_MODELS = 4;
/** Max length of a profile's description (`role`). */
export const SUBAGENT_MAX_DESCRIPTION_CHARS = 280;

/**
 * @primitive subagentModelRefSchema
 * @invariants One harness + model (+ optional effort) choice, the same shape the composer picker
 * produces: `harnessId` normalized like a profile's (`agy` -> `antigravity`, `'inherit'` = parent
 * harness), `modelId: 'default'` = the harness's own default.
 * @consumers `subagentProfileSchema.fallbackModels`, `DurableChatService.runSubagentForParent`,
 *   Settings › Subagents model field
 */
export const subagentModelRefSchema = z.strictObject({
  harnessId: z.string().min(1).max(64).transform(normalizeSubagentHarnessId),
  providerId: z.string().min(1).max(64),
  modelId: z.string().min(1).max(128),
  reasoningEffort: z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
});
export type SubagentModelRef = z.infer<typeof subagentModelRefSchema>;

/**
 * Converts a pre-`toolPolicies` profile carrying `allowedTools: string[]` into `toolPolicies` via
 * {@link strictToolPolicies} so upgraded SQLite / localStorage profiles keep their restrictions
 * instead of being skipped as corrupt. Explicit `toolPolicies` wins; malformed `allowedTools` is
 * left untouched so `strictObject` rejects it.
 */
function migrateLegacySubagentProfile(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  if (!Object.hasOwn(input, 'allowedTools')) return input;
  const { allowedTools, ...rest } = input as Record<string, unknown>;
  if (Object.hasOwn(rest, 'toolPolicies')) return rest;
  if (
    !Array.isArray(allowedTools) ||
    allowedTools.length > 128 ||
    !allowedTools.every(
      (t): t is string => typeof t === 'string' && t.length >= 1 && t.length <= 128,
    )
  ) {
    return input;
  }
  return { ...rest, toolPolicies: strictToolPolicies(allowedTools) };
}

const subagentProfileObjectSchema = z.strictObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  /** Description shown to the parent model (when to use this role). */
  role: z.string().min(1).max(SUBAGENT_MAX_DESCRIPTION_CHARS),
  roleKind: subagentRoleKindSchema.optional(),
  modelTier: subagentModelTierSchema.optional(),
  sandboxPolicy: sandboxPolicySchema.optional(),
  approvalMode: approvalModeSchema.optional(),
  /** Harness to run the worker on; `'inherit'` = the parent chat's harness (legacy `'direct-api'` is read as `'inherit'`). */
  harnessId: z.string().min(1).max(64).transform(normalizeSubagentHarnessId),
  providerId: z.string().min(1).max(64),
  modelId: z.string().min(1).max(128),
  reasoningEffort: z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']),
  workspaceMode: subagentWorkspaceModeSchema,
  maxTurns: z.int().min(1).max(100),
  /** Deterministic lifecycle hooks enforced by `AgentHookRunner` (on top of the built-in read-only block). */
  hooks: z.array(agentHookRuleSchema).max(AGENT_HOOK_MAX_RULES).optional(),
  /** Role instructions (the markdown body of an imported `.usagii/agents/*.md`), prepended to the task. */
  instructions: z.string().max(SUBAGENT_MAX_INSTRUCTIONS_CHARS).optional(),
  /** Workspace-relative file the profile was imported from (`Sync Repo Agents`); provenance only. */
  sourcePath: z.string().min(1).max(512).optional(),
  /** Tried in order when the primary harness/model cannot start (unavailable or fails to launch). */
  fallbackModels: z.array(subagentModelRefSchema).max(SUBAGENT_MAX_FALLBACK_MODELS).optional(),
  /**
   * Per-profile switch; absent means on. `false` keeps the profile saved and editable but the
   * engine refuses to spawn it (`profile_disabled`) and the UI hides its `/spawn:<role>` command.
   * Read it through {@link isSubagentProfileEnabled}.
   */
  enabled: z.boolean().optional(),
  /** User-selected role icon (falls back to `roleKind` / `id` default). */
  icon: subagentIconSchema.optional(),
  /** User-selected semantic accent tint (falls back to neutral/role default). */
  color: subagentColorSchema.optional(),
  /**
   * Per-tool permission overrides (`inherit` | `allow` | `ask` | `deny`); unlisted tools and
   * `inherit` entries follow the parent thread's policy.
   */
  toolPolicies: z
    .record(z.string().min(1).max(128), subagentToolPolicySchema)
    .refine((map) => Object.keys(map).length <= 128, {
      message: 'At most 128 tool policy overrides are allowed',
    })
    .optional(),
});

export const subagentProfileSchema = z.preprocess(
  migrateLegacySubagentProfile,
  subagentProfileObjectSchema,
);

export type SubagentProfile = z.infer<typeof subagentProfileSchema>;

/**
 * @primitive isSubagentProfileEnabled
 * @invariants The one reading of `SubagentProfile.enabled`: only an explicit `false` disables a
 * profile; an absent flag (built-in defaults, older saved rows, repo imports) means enabled.
 * @consumers `DurableChatService.runSubagentForParent`, `DurableChatService.handleSubagentDispatch`,
 *   `DurableChatService.disabledProfileSummary`, `resolveSubagentsEnabled` (subagent-gate),
 *   `bindSpawnSlashCommands`, `runSpawnSlashCommand`, `SubagentsSettingsPanel`
 */
export function isSubagentProfileEnabled(profile: Pick<SubagentProfile, 'enabled'>): boolean {
  return profile.enabled !== false;
}

/**
 * The one role-kind fallback for profiles without an explicit `roleKind`, shared by routing and
 * storage so they can never disagree. Keyword precedence is implement > review > verify, so a
 * name like "Implement and test X" stays a write worker instead of silently becoming read-only.
 */
export function inferSubagentRoleKind(
  profile: Pick<SubagentProfile, 'roleKind' | 'name' | 'role' | 'workspaceMode'>,
): SubagentRoleKind {
  if (profile.roleKind) return profile.roleKind;
  if (profile.workspaceMode === 'read_only') {
    const readOnlyText = `${profile.name} ${profile.role}`.toLowerCase();
    if (readOnlyText.includes('review') || readOnlyText.includes('audit')) return 'review';
    if (readOnlyText.includes('verify') || readOnlyText.includes('test')) return 'verify';
    return 'explore';
  }
  const text = `${profile.name} ${profile.role}`.toLowerCase();
  if (text.includes('implement') || text.includes('build') || text.includes('edit')) {
    return 'implement';
  }
  if (text.includes('review') || text.includes('audit')) return 'review';
  if (text.includes('verify') || text.includes('test')) return 'verify';
  return 'implement';
}

export const subagentStepStatusSchema = z.enum([
  'pending',
  'running',
  'completed',
  'failed',
  'skipped',
]);
export type SubagentStepStatus = z.infer<typeof subagentStepStatusSchema>;

export const subagentStepSchema = z.strictObject({
  index: z.int().min(1).max(5),
  label: z.string().min(1).max(160),
  status: subagentStepStatusSchema,
  summary: z.string().max(400).optional(),
});

export type SubagentStep = z.infer<typeof subagentStepSchema>;

export const subagentExecutionModeSchema = z.enum(['in_process', 'acp_subprocess']);
export type SubagentExecutionMode = z.infer<typeof subagentExecutionModeSchema>;

export const subagentRunStateSchema = z.strictObject({
  runId: z.string().min(1).max(128),
  profileId: z.string().min(1).max(64),
  profileName: z.string().min(1).max(80).optional(),
  roleKind: subagentRoleKindSchema.optional(),
  parentThreadId: z.string().min(1).max(128).optional(),
  parentTurnId: z.string().min(1).max(128).optional(),
  executionMode: subagentExecutionModeSchema.optional(),
  status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled']),
  currentStep: z.int().min(1).max(5),
  totalSteps: z.int().min(1).max(5).default(5),
  steps: z.array(subagentStepSchema).min(1).max(5),
  activeToolActivity: z.string().max(160).optional(),
  nextStepLabel: z.string().max(160).optional(),
  returnEnvelope: z.string().max(1200).optional(),
  startedAt: z.number().int().nonnegative().optional(),
  finishedAt: z.number().int().nonnegative().optional(),
});

export type SubagentRunState = z.infer<typeof subagentRunStateSchema>;

export const subagentFileClaimSchema = z.strictObject({
  claimId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  parentThreadId: z.string().min(1).max(128),
  filePath: z.string().min(1).max(512),
  acquiredAt: z.number().int().nonnegative(),
});

export type SubagentFileClaim = z.infer<typeof subagentFileClaimSchema>;

export const subagentAdvanceStepInputSchema = z.strictObject({
  stepIndex: z.int().min(1).max(5).optional(),
  summary: z.string().max(400).optional(),
  nextLabel: z.string().min(1).max(160).optional(),
});

export type SubagentAdvanceStepInput = z.infer<typeof subagentAdvanceStepInputSchema>;

/** Lower bound of `maxConcurrency` (`1` = strictly sequential subagent runs). */
export const SUBAGENT_MIN_SWARM_CONCURRENCY = 1;
/** Upper bound (and default) of `maxConcurrency`; equals the orchestrator's `SUBAGENT_MAX_PARALLEL`. */
export const SUBAGENT_MAX_SWARM_CONCURRENCY = 4;

/**
 * @primitive subagentOrchestrationSettingsSchema
 * @invariants
 * - `enableSubagents` (default `true`) is the single persisted master switch: when `false` the engine
 *   offers no `spawn_subagent` MCP tool (zero schema tokens, zero child processes) and refuses
 *   `subagent.spawn` / `subagent.dispatch` (the `USAGII_SUBAGENTS=1` engine env var is a silent
 *   dev-only force-on override). The pre-rename key `enabled` is accepted on input (legacy SQLite
 *   rows, old UI builds, localStorage import) and read as `enableSubagents`; it is never emitted.
 * - `maxConcurrency` is bounded to `SUBAGENT_MIN_SWARM_CONCURRENCY..SUBAGENT_MAX_SWARM_CONCURRENCY`
 *   (`1..4`, default `4`); the parent model decides sequential vs fan-out within that cap.
 *   `profiles` holds 1–16 entries. There is no `allowSwarm` field (removed; strictObject rejects it).
 * - Profile `id`s are unique: a duplicate is rejected at `profiles.<index>.id` (the SQLite store keys
 *   `subagent_profiles` by id, so a duplicate would otherwise be silently collapsed to the last one).
 * - Each profile may be switched off individually (`profile.enabled === false`, see
 *   `isSubagentProfileEnabled`); absent means on. A disabled profile stays stored and editable.
 * - Mirrored by `validate_subagents_settings_set` in `src-tauri/src/protocol.rs`.
 * @consumers `subagents.settings.set` / `subagents.settings.result` frames, `SubagentStore.saveSettings`,
 *   `createSubagentSettings` (UI), `SubagentOrchestrator`
 */
/** Reads the pre-rename `enabled` key as `enableSubagents` (an explicit `enableSubagents` wins). */
function migrateLegacySubagentSettings(input: unknown): unknown {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return input;
  if (!Object.hasOwn(input, 'enabled')) return input;
  const { enabled, ...rest } = input as Record<string, unknown>;
  return Object.hasOwn(rest, 'enableSubagents') ? rest : { ...rest, enableSubagents: enabled };
}

const subagentOrchestrationSettingsObjectSchema = z
  .strictObject({
    enableSubagents: z.boolean().default(true),
    maxConcurrency: z
      .int()
      .min(SUBAGENT_MIN_SWARM_CONCURRENCY)
      .max(SUBAGENT_MAX_SWARM_CONCURRENCY)
      .default(SUBAGENT_MAX_SWARM_CONCURRENCY),
    profiles: z.array(subagentProfileSchema).min(1).max(16),
  })
  .superRefine((settings, ctx) => {
    const seen = new Set<string>();
    settings.profiles.forEach((profile, index) => {
      if (seen.has(profile.id)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Duplicate subagent profile id',
          path: ['profiles', index, 'id'],
        });
      }
      seen.add(profile.id);
    });
  });

export const subagentOrchestrationSettingsSchema = z.preprocess(
  migrateLegacySubagentSettings,
  subagentOrchestrationSettingsObjectSchema,
);

export type SubagentOrchestrationSettings = z.infer<typeof subagentOrchestrationSettingsSchema>;

/**
 * @primitive strictToolPolicies
 * @invariants Turns a tool list into explicit `toolPolicies`: every listed tool is `allow`, and so
 *   is the canonical id it resolves to through `canonicalizeSubagentToolName` (legacy
 *   `allowedTools: ['Read']` allows `read_file`, as the legacy runner did); every other canonical
 *   tool is `deny`; non-canonical names in `allowed` are kept as `allow`. Tools outside the
 *   canonical set that are not listed stay unlisted, so they inherit the parent thread's policy
 *   (unlike the legacy allowlist runner, which refused unrecognised permission-path tools once the
 *   list named a recognised one; a migrated profile does not carry that default-deny).
 * @consumers `DEFAULT_SUBAGENT_PROFILES`, `scanRepoAgents` (agent file `tools` / `allowedTools`
 *   frontmatter), legacy `allowedTools` profile migration
 */
export function strictToolPolicies(allowed: readonly string[]): Record<string, SubagentToolPolicy> {
  const policies: Record<string, SubagentToolPolicy> = {};
  const allowedCanonical = new Set<string>();
  for (const tool of allowed) {
    const canonical = canonicalizeSubagentToolName(tool);
    if (canonical) allowedCanonical.add(canonical);
  }
  for (const tool of USAGII_CANONICAL_TOOL_IDS) {
    policies[tool] = allowedCanonical.has(tool) ? 'allow' : 'deny';
  }
  for (const tool of allowed) {
    policies[tool] = 'allow';
  }
  return policies;
}

const EXPLORE_TOOLS = ['read_file', 'grep_search', 'list_files', 'ast_outline'];
const IMPLEMENT_TOOLS = ['read_file', 'write_file', 'edit_file', 'run_command', 'grep_search'];
const REVIEW_TOOLS = ['read_file', 'grep_search', 'git_diff', 'git_log'];
const VERIFY_TOOLS = ['read_file', 'run_tests', 'typecheck', 'grep_search'];

/** Built-in harness-locked role profiles (`explore`, `implement`, `review`, `verify`). */
export const DEFAULT_SUBAGENT_PROFILES: readonly SubagentProfile[] = [
  {
    id: 'explore',
    name: 'Explore',
    role: 'Read-only codebase exploration and context gathering',
    roleKind: 'explore',
    modelTier: 'lightweight',
    sandboxPolicy: 'read-only',
    approvalMode: 'auto',
    harnessId: SUBAGENT_INHERIT_HARNESS_ID,
    providerId: 'openrouter',
    modelId: 'google/gemini-2.5-flash',
    reasoningEffort: 'low',
    workspaceMode: 'read_only',
    toolPolicies: strictToolPolicies(EXPLORE_TOOLS),
    maxTurns: 8,
  },
  {
    id: 'implement',
    name: 'Implement',
    role: 'Isolated worktree code implementation and refactoring',
    roleKind: 'implement',
    modelTier: 'flagship',
    sandboxPolicy: 'workspace',
    approvalMode: 'on-request',
    harnessId: 'claude-code',
    providerId: 'anthropic',
    modelId: 'claude-sonnet-4-5',
    reasoningEffort: 'high',
    workspaceMode: 'worktree',
    toolPolicies: strictToolPolicies(IMPLEMENT_TOOLS),
    maxTurns: 16,
  },
  {
    id: 'review',
    name: 'Review',
    role: 'Read-only architectural, security, and diff review',
    roleKind: 'review',
    modelTier: 'flagship',
    sandboxPolicy: 'read-only',
    approvalMode: 'auto',
    harnessId: 'codex',
    providerId: 'openai',
    modelId: 'gpt-5',
    reasoningEffort: 'high',
    workspaceMode: 'read_only',
    toolPolicies: strictToolPolicies(REVIEW_TOOLS),
    maxTurns: 8,
  },
  {
    id: 'verify',
    name: 'Verify',
    role: 'Fast test execution, typechecking, and verification',
    roleKind: 'verify',
    modelTier: 'lightweight',
    sandboxPolicy: 'read-only',
    approvalMode: 'auto',
    harnessId: 'opencode',
    providerId: 'openai',
    modelId: 'gpt-4.1-mini',
    reasoningEffort: 'medium',
    workspaceMode: 'read_only',
    toolPolicies: strictToolPolicies(VERIFY_TOOLS),
    maxTurns: 10,
  },
];

export const DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS: SubagentOrchestrationSettings = {
  enableSubagents: true,
  maxConcurrency: SUBAGENT_MAX_SWARM_CONCURRENCY,
  profiles: [...DEFAULT_SUBAGENT_PROFILES],
};

/** Folders `Sync Repo Agents` reads (only on an explicit click; never on startup or workspace open). */
export const repoAgentSourceKindSchema = z.enum([
  'usagii',
  'claude',
  'opencode',
  'gemini',
  'cursor',
]);
export type RepoAgentSourceKind = z.infer<typeof repoAgentSourceKindSchema>;

/** Workspace-relative folder per source; `.usagii/agents` is the canonical repo-native format. */
export const REPO_AGENT_SOURCE_DIRS: Readonly<Record<RepoAgentSourceKind, string>> = {
  usagii: '.usagii/agents',
  claude: '.claude/agents',
  opencode: '.opencode/agent',
  gemini: '.gemini/agents',
  cursor: '.cursor/agents',
};

/**
 * @primitive RepoAgentImportCandidateSchema
 * @invariants
 * - One normalized agent file found by a manual `Sync Repo Agents` scan, shown in the review
 *   preview before anything is saved. `profile` is already a valid `subagentProfileSchema` value:
 *   foreign tool names mapped to `USAGII_CANONICAL_TOOL_IDS`, subagent-spawning tools stripped
 *   (`maxDepth = 1`), harness aliases normalized (`agy` -> `antigravity`).
 * - `warnings` explain every lossy step; `unmappedFields` lists frontmatter keys with no usagii
 *   equivalent; `strippedTools` lists tools dropped (spawning or unknown).
 * - `replacesProfileId` is set when a saved profile already uses the same id (import replaces it).
 * @consumers `subagents.repoAgents.scan` / `subagents.repoAgents.import` frames, `scanRepoAgents`,
 *   `importRepoAgents`, Settings import preview
 */
export const repoAgentImportCandidateSchema = z.strictObject({
  sourceKind: repoAgentSourceKindSchema,
  sourcePath: z.string().min(1).max(512),
  profile: subagentProfileSchema,
  warnings: z.array(z.string().min(1).max(240)).max(32),
  unmappedFields: z.array(z.string().min(1).max(64)).max(64),
  strippedTools: z.array(z.string().min(1).max(128)).max(128),
  replacesProfileId: z.string().min(1).max(64).optional(),
});
export type RepoAgentImportCandidate = z.infer<typeof repoAgentImportCandidateSchema>;

/** A file the scan found but could not turn into a profile (bad frontmatter, too large, ...). */
export const repoAgentScanErrorSchema = z.strictObject({
  sourcePath: z.string().min(1).max(512),
  reason: z.string().min(1).max(240),
});
export type RepoAgentScanError = z.infer<typeof repoAgentScanErrorSchema>;

/** `/spawn:` namespace prefix in the composer `/` command menu. */
export const SPAWN_SLASH_NAMESPACE = 'spawn';

export type SpawnSlashCommandParse =
  | { readonly kind: 'ok'; readonly roleId: string; readonly prompt: string }
  | { readonly kind: 'error'; readonly reason: 'missing_role' | 'invalid_role' | 'missing_prompt' };

const SPAWN_ROLE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * @primitive parseSpawnSlashCommand
 * @invariants Parses `/spawn:<role> <prompt>` (leading whitespace allowed; role id lowercased,
 * `[a-z0-9][a-z0-9_-]{0,63}`; prompt trimmed, may span lines). Returns `null` for any text that is
 * not a `/spawn:` command, so top-level `/` commands and `@` mentions never reach it. Pure.
 * @consumers Composer `/` command dispatch (`subagent.dispatch`), `packages/engine/test/subagents.test.ts`
 */
export function parseSpawnSlashCommand(text: string): SpawnSlashCommandParse | null {
  const trimmed = text.trimStart();
  const prefix = `/${SPAWN_SLASH_NAMESPACE}:`;
  if (!trimmed.toLowerCase().startsWith(prefix)) return null;
  const rest = trimmed.slice(prefix.length);
  const match = /^(\S*)([\s\S]*)$/.exec(rest);
  const rawRole = match?.[1] ?? '';
  const prompt = (match?.[2] ?? '').trim();
  if (rawRole === '') return { kind: 'error', reason: 'missing_role' };
  const roleId = rawRole.toLowerCase();
  if (!SPAWN_ROLE_ID_PATTERN.test(roleId)) return { kind: 'error', reason: 'invalid_role' };
  if (prompt === '') return { kind: 'error', reason: 'missing_prompt' };
  return { kind: 'ok', roleId, prompt };
}
