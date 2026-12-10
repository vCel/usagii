import {
  type AgentHookEvent,
  type AgentHookRule,
  inferSubagentRoleKind,
  type SandboxPolicy,
  type SubagentProfile,
  type SubagentToolPolicy,
} from '@usagii/shared';
import { buildSafeChildEnv, terminateProcessTree } from '../acp/transport/process-tree';
import {
  canonicalizeToolName,
  isGenUiOrUserPromptTool,
  isKnownWriteOrShellTool,
  isSubagentSpawningTool,
  isWriteOrShellTool,
} from './tool-aliases';

/** Captured output of one hook command, capped so a chatty command cannot bloat a run summary. */
export const AGENT_HOOK_MAX_OUTPUT_CHARS = 2000;
/** Upper bound on alternation expansions of one glob (`{a,b}{c,d}` = 4). */
const MAX_GLOB_EXPANSIONS = 16;

export interface HookCommandResult {
  /** Process exit code; `null` when it was killed (timeout or abort). */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** Combined stdout + stderr, truncated to `AGENT_HOOK_MAX_OUTPUT_CHARS`. */
  readonly output: string;
}

export interface HookCommandInput {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  /** Hook-specific variables only (`USAGII_HOOK_*`, `USAGII_SUBAGENT_PROFILE`). */
  readonly env: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/** Runs one hook command; injectable so tests never spawn processes. */
export type HookCommandExecutor = (input: HookCommandInput) => Promise<HookCommandResult>;

export interface HookToolDecision {
  readonly allowed: boolean;
  /** Short, user-facing reason when refused (never file contents). */
  readonly reason?: string;
  /** Index into `profile.hooks` of the refusing rule; absent for built-in refusals. */
  readonly ruleIndex?: number;
  /** True when an explicit `ask` tool policy requires user approval rather than auto-allow. */
  readonly requireApproval?: boolean;
  /**
   * The profile's effective `toolPolicies` entry for the call (strongest over the raw name, title
   * and their canonical ids: `deny` > `ask` > `allow` > `inherit`). `inherit` also covers unlisted
   * tools. Absent on built-in refusals and when built-ins were skipped.
   */
  readonly policy?: SubagentToolPolicy;
}

export interface HookRunRecord {
  readonly event: AgentHookEvent;
  readonly ruleIndex: number;
  readonly action: AgentHookRule['action'];
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
}

export interface HookOutcome {
  readonly ok: boolean;
  /** One line per failed rule, e.g. `onFileMutated rule 1 (command) exited 2: <first output line>`. */
  readonly failures: readonly string[];
  readonly ran: readonly HookRunRecord[];
}

export interface AgentHookRunnerOptions {
  readonly profile: SubagentProfile;
  /** Directory hook commands run in (the run's worktree, or the workspace root). */
  readonly cwd: string;
  /** Resolved sandbox; read-only sandboxes get the built-in write/shell block. */
  readonly sandboxPolicy?: SandboxPolicy;
  readonly executor?: HookCommandExecutor;
  readonly signal?: AbortSignal;
}

/** Where a tool decision is made: an ACP permission request (can deny) or an observed call. */
export type HookToolPhase = 'permission' | 'observed';

type GlobToken =
  | { readonly kind: 'lit'; readonly ch: string }
  | { readonly kind: 'one' }
  | { readonly kind: 'star' }
  | { readonly kind: 'globstar' };

/** Expands `{a,b}` alternations (non-nested) into plain globs, capped at `MAX_GLOB_EXPANSIONS`. */
function expandAlternations(glob: string): string[] {
  const open = glob.indexOf('{');
  const close = open >= 0 ? glob.indexOf('}', open) : -1;
  if (open < 0 || close < 0) return [glob];
  const head = glob.slice(0, open);
  const tail = glob.slice(close + 1);
  const out: string[] = [];
  for (const option of glob.slice(open + 1, close).split(',')) {
    for (const rest of expandAlternations(tail)) {
      if (out.length >= MAX_GLOB_EXPANSIONS) return out;
      out.push(`${head}${option}${rest}`);
    }
  }
  return out;
}

function tokenize(glob: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] ?? '';
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        i += 1;
        if (glob[i + 1] === '/') i += 1; // `**/` also matches zero directories
        // Consecutive globstars collapse into one (no extra matching power, no extra cost).
        if (tokens.at(-1)?.kind !== 'globstar') tokens.push({ kind: 'globstar' });
      } else if (tokens.at(-1)?.kind !== 'star' && tokens.at(-1)?.kind !== 'globstar') {
        tokens.push({ kind: 'star' });
      }
    } else if (ch === '?') {
      tokens.push({ kind: 'one' });
    } else {
      tokens.push({ kind: 'lit', ch: ch.toLowerCase() });
    }
  }
  return tokens;
}

/** Linear-memory DP glob match: O(tokens × input), never exponential (no regex backtracking). */
function matchTokens(tokens: readonly GlobToken[], input: string): boolean {
  const text = input.toLowerCase();
  const n = text.length;
  // dp[j] = tokens[i..] match text[j..]; iterate tokens from the end.
  let next = new Array<boolean>(n + 1).fill(false);
  next[n] = true;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i];
    const cur = new Array<boolean>(n + 1).fill(false);
    for (let j = n; j >= 0; j -= 1) {
      const ch = text[j];
      switch (token?.kind) {
        case 'lit':
          cur[j] = j < n && ch === token.ch && next[j + 1] === true;
          break;
        case 'one':
          cur[j] = j < n && ch !== '/' && next[j + 1] === true;
          break;
        case 'star':
          cur[j] = next[j] === true || (j < n && ch !== '/' && cur[j + 1] === true);
          break;
        case 'globstar':
          cur[j] = next[j] === true || (j < n && cur[j + 1] === true);
          break;
        default:
          cur[j] = false;
      }
    }
    next = cur;
  }
  return next[0] === true;
}

/**
 * @primitive globMatch
 * @invariants Case-insensitive glob test: `**` spans `/` (and `**\/` matches zero directories),
 * `*` and `?` never cross `/`, `{a,b}` alternations (capped at 16 expansions). Implemented as a
 * dynamic-programming matcher, so a hostile matcher from an imported agent cannot hang the engine.
 * @consumers `matchesPathGlob`, `matchesToolGlob`
 */
export function globMatch(glob: string, input: string): boolean {
  return expandAlternations(glob).some((g) => matchTokens(tokenize(g), input));
}

function normalizePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * @primitive matchesPathGlob
 * @invariants Matches a workspace-relative path against a path glob. A glob without `/` also
 * matches the basename (`*.ts`). A bare file label (no `/`, as ACP tool events report absolute
 * paths) is matched against the glob's last segment, so `src/**\/*.ts` still covers `a.ts`.
 * @consumers `AgentHookRunner` (`onFileMutated`)
 */
export function matchesPathGlob(glob: string, path: string): boolean {
  const normalized = normalizePath(path);
  const pattern = normalizePath(glob);
  if (globMatch(pattern, normalized)) return true;
  const base = normalized.split('/').at(-1) ?? normalized;
  if (!pattern.includes('/')) return globMatch(pattern, base);
  if (!normalized.includes('/')) {
    const lastSegment = pattern.split('/').at(-1) ?? pattern;
    return lastSegment !== '' && lastSegment !== '**' && globMatch(lastSegment, base);
  }
  return false;
}

/**
 * @primitive matchesToolGlob
 * @invariants True when a tool name (raw, MCP-qualified or its canonical id) matches the glob.
 * @consumers `AgentHookRunner` (`onBeforeToolCall`)
 */
export function matchesToolGlob(glob: string, toolName: string): boolean {
  if (globMatch(glob, toolName)) return true;
  const canonical = canonicalizeToolName(toolName);
  return canonical !== null && globMatch(glob, canonical);
}

/**
 * @primitive isReadOnlySubagentProfile
 * @invariants True for profiles that must never write or run shell commands: a `read-only`
 * sandbox, a `read_only` workspace, or an `explore` role (explicit or inferred).
 * @consumers `AgentHookRunner`
 */
export function isReadOnlySubagentProfile(
  profile: SubagentProfile,
  sandboxPolicy?: SandboxPolicy,
): boolean {
  return (
    (sandboxPolicy ?? profile.sandboxPolicy) === 'read-only' ||
    profile.workspaceMode === 'read_only' ||
    inferSubagentRoleKind(profile) === 'explore'
  );
}

function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '';
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

function truncateOutput(text: string): string {
  return text.length > AGENT_HOOK_MAX_OUTPUT_CHARS
    ? `${text.slice(0, AGENT_HOOK_MAX_OUTPUT_CHARS - 3)}...`
    : text;
}

/**
 * @primitive withLegacyHookEnv
 * @invariants Pure: returns a new object (input not mutated) containing every key of `env` plus,
 * for each `USAGII_<X>` key, its pre-rename `URAURA_<X>` mirror with the same value, so hook
 * commands users saved before the rename (scripts reading `URAURA_HOOK_EVENT`,
 * `URAURA_HOOK_FILES`, ...) keep working. An explicit `URAURA_*` key already in `env` is never
 * overwritten; non-`USAGII_` keys are copied unchanged and never mirrored.
 * @consumers `AgentHookRunner` (hook command env, incl. `USAGII_SUBAGENT_PROFILE`),
 * `packages/engine/test/agent-hook-legacy-env.test.ts`
 */
export function withLegacyHookEnv(env: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...env };
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith('USAGII_')) continue;
    const legacy = `URAURA_${key.slice('USAGII_'.length)}`;
    if (!(legacy in out)) out[legacy] = value;
  }
  return out;
}

/**
 * @primitive defaultHookCommandExecutor
 * @invariants Runs a hook command in the platform shell (`cmd.exe /d /s /c` on Windows,
 * `/bin/sh -c` elsewhere) with a minimal environment (`buildSafeChildEnv`: OS runtime keys such as
 * `PATH`, `TEMP`, `HOME` only — never provider keys, tokens or cookies) plus the hook's own
 * `USAGII_HOOK_*` variables (also mirrored as pre-rename `URAURA_HOOK_*`). The process tree is killed at `timeoutMs` or on abort; an
 * already-aborted signal never spawns. Hook commands come only from profiles the user saved (repo
 * agents pass a review preview that shows every command).
 * @consumers `AgentHookRunner` (default executor)
 */
export const defaultHookCommandExecutor: HookCommandExecutor = async (input) => {
  if (input.signal?.aborted) return { exitCode: null, timedOut: false, output: '' };
  const argv =
    process.platform === 'win32'
      ? ['cmd.exe', '/d', '/s', '/c', input.command]
      : ['/bin/sh', '-c', input.command];
  const proc = Bun.spawn(argv, {
    cwd: input.cwd,
    env: { ...buildSafeChildEnv(process.env, []), ...input.env },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let timedOut = false;
  // Tree kill: the shell's own children (e.g. `bun test` under `cmd /c`) must die with it.
  const kill = (): void => {
    void terminateProcessTree(proc.pid).catch(() => undefined);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    kill();
  }, input.timeoutMs);
  input.signal?.addEventListener('abort', kill, { once: true });
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      exitCode: timedOut || input.signal?.aborted ? null : exitCode,
      timedOut,
      output: truncateOutput(`${stdout}${stderr}`),
    };
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener('abort', kill);
  }
};

/**
 * @primitive AgentHookRunner
 * @invariants
 * - Deterministic: rules of one event run sequentially in declared order; the same profile, tool
 *   name and mutated paths always give the same decision. Every command is bounded by its rule's
 *   `timeoutMs` (a timeout counts as failed).
 * - Built-in engine-boundary rules apply before any profile hook, on both the permission path and
 *   observed tool calls, and cannot be loosened by one: subagent-spawning tools are always refused
 *   (`maxDepth = 1`, MCP-qualified names included); read-only / `explore` profiles are refused
 *   every write or shell tool under any alias (unknown mutation-looking names fail closed). Then
 *   `toolPolicies` (raw and canonical name): `deny` refuses, `ask` requires approval on the
 *   permission path; `allow`, `inherit` and unlisted tools pass. Every allowed decision carries
 *   `policy` (the effective entry, `deny` > `ask` > `allow` > `inherit`; `toolPolicyFor` gives the
 *   same answer synchronously) so a read-only child can tell an explicit `allow` from an inherited
 *   tool; write children treat both as "follow the parent thread's policy".
 * - `onBeforeToolCall`: `block` refuses; `command` refuses on a non-zero exit; `auto-fix` runs and
 *   never refuses; with a `callId` the rule part runs once per call. `onFileMutated` (queued by
 *   `recordFileMutation`, or replaced wholesale by `setMutations` from the authoritative worktree
 *   diff, which also covers files a shell command wrote) and `onTurnCompleted` (matcher filters the
 *   changed files when set): `block` fails on any match, `command` fails on a non-zero exit,
 *   `auto-fix` never fails. `completeTurn()` runs both, once (idempotent).
 * - Never throws for a failing hook; executor errors are reported as failures.
 * @consumers `SubagentOrchestrator.executeRun` (via `SubagentWorkerContext.hooks`),
 *   `DurableChatService` ACP child worker (permission requests, observed tool calls, worktree diff),
 *   `packages/engine/test/subagents.test.ts`
 */
export class AgentHookRunner {
  private readonly profile: SubagentProfile;
  private readonly cwd: string;
  private readonly readOnly: boolean;
  private readonly executor: HookCommandExecutor;
  private readonly signal?: AbortSignal;
  private readonly denied: ReadonlySet<string>;
  private readonly askTools: ReadonlySet<string>;
  private readonly allowTools: ReadonlySet<string>;
  private readonly pending: string[] = [];
  private readonly pendingSet = new Set<string>();
  private readonly allChanged = new Set<string>();
  private turnOutcome: HookOutcome | undefined;
  /** Per-run cache (the runner lives for one run): rule outcomes keyed by call id + tool name. */
  private readonly toolRuleCache = new Map<string, Promise<HookToolDecision>>();

  constructor(options: AgentHookRunnerOptions) {
    this.profile = options.profile;
    this.cwd = options.cwd;
    this.readOnly = isReadOnlySubagentProfile(options.profile, options.sandboxPolicy);
    this.executor = options.executor ?? defaultHookCommandExecutor;
    this.signal = options.signal;

    const denied = new Set<string>();
    const ask = new Set<string>();
    const allow = new Set<string>();
    const policies = options.profile.toolPolicies;
    if (policies) {
      for (const [rawName, policy] of Object.entries(policies)) {
        const target =
          policy === 'deny' ? denied : policy === 'ask' ? ask : policy === 'allow' ? allow : null;
        if (!target) continue;
        target.add(rawName.toLowerCase());
        const canonical = canonicalizeToolName(rawName);
        if (canonical) target.add(canonical);
      }
    }
    this.denied = denied;
    this.askTools = ask;
    this.allowTools = allow;
  }

  /**
   * The profile's effective `toolPolicies` entry over every candidate name (raw, lowercased and
   * canonical id): `deny` > `ask` > `allow` > `inherit` (`inherit` also for unlisted). Sync, pure,
   * and free of built-in rules, so callers that cannot await the gate (the declarative-rule path of
   * a read-only child) see the same explicit-vs-inherited answer as `beforeToolCall`.
   */
  toolPolicyFor(names: readonly string[]): SubagentToolPolicy {
    const has = (set: ReadonlySet<string>): boolean =>
      names.some((name) => {
        const canonical = canonicalizeToolName(name);
        return set.has(name.toLowerCase()) || (canonical !== null && set.has(canonical));
      });
    if (has(this.denied)) return 'deny';
    if (has(this.askTools)) return 'ask';
    if (has(this.allowTools)) return 'allow';
    return 'inherit';
  }

  /** True when the built-in read-only block applies to this profile. */
  get isReadOnly(): boolean {
    return this.readOnly;
  }

  private rules(event: AgentHookEvent): Array<{ rule: AgentHookRule; index: number }> {
    return (this.profile.hooks ?? [])
      .map((rule, index) => ({ rule, index }))
      .filter((entry) => entry.rule.event === event);
  }

  private async exec(rule: AgentHookRule, env: Record<string, string>): Promise<HookCommandResult> {
    try {
      return await this.executor({
        command: rule.command ?? '',
        cwd: this.cwd,
        timeoutMs: rule.timeoutMs,
        env: withLegacyHookEnv({ USAGII_SUBAGENT_PROFILE: this.profile.id, ...env }),
        signal: this.signal,
      });
    } catch (error) {
      return {
        exitCode: null,
        timedOut: false,
        output: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Decides whether the child may run `toolName`: built-in rules first (unless `builtins: false`),
   * then `onBeforeToolCall` hooks. With a `callId`, the hook-rule part runs once per tool call (an
   * ACP harness reports a call and may then ask permission for it; commands never run twice).
   */
  async beforeToolCall(
    toolName: string,
    options: {
      readonly callId?: string;
      readonly builtins?: boolean;
      readonly phase?: HookToolPhase;
      /** Original ACP tool title when `toolName` was derived from `toolKind` (e.g. `edit` for `write_file`). */
      readonly toolTitle?: string;
    } = {},
  ): Promise<HookToolDecision> {
    let requireApproval = false;
    let policy: SubagentToolPolicy | undefined;
    if (options.builtins !== false) {
      const builtin = this.checkBuiltins(
        toolName,
        options.phase ?? 'permission',
        options.toolTitle,
      );
      if (!builtin.allowed) return builtin;
      requireApproval = builtin.requireApproval === true;
      policy = builtin.policy;
    }
    const ruleDecision =
      options.callId === undefined
        ? await this.runToolRules(toolName)
        : await (() => {
            const key = `${options.callId}\u0000${toolName}`;
            let pending = this.toolRuleCache.get(key);
            if (!pending) {
              pending = this.runToolRules(toolName);
              this.toolRuleCache.set(key, pending);
            }
            return pending;
          })();
    if (!ruleDecision.allowed) return ruleDecision;
    return {
      ...ruleDecision,
      ...(requireApproval ? { requireApproval: true } : {}),
      ...(policy ? { policy } : {}),
    };
  }

  /** Built-in engine-boundary refusals (spawning tools, read-only write/shell) then `toolPolicies`. Sync, pure. */
  checkBuiltins(
    toolName: string,
    phase: HookToolPhase = 'permission',
    toolTitle?: string,
  ): HookToolDecision {
    const trimmedTitle = toolTitle?.trim();
    const titleToken =
      trimmedTitle && trimmedTitle !== toolName
        ? (/^([A-Za-z_][A-Za-z0-9_.:-]{0,127})(?:\s|\(|:|$)/.exec(trimmedTitle)?.[1] ?? null)
        : null;
    const candidates =
      trimmedTitle && trimmedTitle.length > 0 && trimmedTitle !== toolName
        ? [toolName, trimmedTitle]
        : [toolName];
    const spawnCandidates =
      titleToken && titleToken !== toolName ? [toolName, titleToken] : [toolName];
    for (const candidate of spawnCandidates) {
      if (isSubagentSpawningTool(candidate)) {
        return {
          allowed: false,
          reason: `${candidate} spawns agents; subagents are limited to maxDepth = 1`,
        };
      }
      if (isGenUiOrUserPromptTool(candidate)) {
        return {
          allowed: false,
          reason: `${candidate} emits Generative UI or prompts the user directly; subagents must ask the parent agent instead`,
        };
      }
    }
    if (this.readOnly) {
      const knownKind = canonicalizeToolName(toolName);
      if (knownKind !== null) {
        // Structured kind is known: trust it, plus block if the title itself is a known write/shell alias.
        if (isKnownWriteOrShellTool(toolName)) {
          return {
            allowed: false,
            reason: `${toolName} writes files or runs commands; profile ${this.profile.id} is read-only`,
          };
        }
        if (trimmedTitle && isKnownWriteOrShellTool(trimmedTitle)) {
          return {
            allowed: false,
            reason: `${trimmedTitle} writes files or runs commands; profile ${this.profile.id} is read-only`,
          };
        }
      } else {
        if (isWriteOrShellTool(toolName)) {
          return {
            allowed: false,
            reason: `${toolName} writes files or runs commands; profile ${this.profile.id} is read-only`,
          };
        }
        // For unknown kinds, inspect only a separately identified tool name (never filenames in a display title).
        const titleTool =
          trimmedTitle && isKnownWriteOrShellTool(trimmedTitle)
            ? trimmedTitle
            : titleToken && isWriteOrShellTool(titleToken)
              ? titleToken
              : null;
        if (titleTool) {
          return {
            allowed: false,
            reason: `${titleTool} writes files or runs commands; profile ${this.profile.id} is read-only`,
          };
        }
      }
    }
    for (const candidate of candidates) {
      if (this.toolPolicyFor([candidate]) === 'deny') {
        return {
          allowed: false,
          reason: `${candidate} is denied by profile ${this.profile.id}'s tool policy`,
          policy: 'deny',
        };
      }
    }
    const policy = this.toolPolicyFor(candidates);
    if (policy === 'ask') {
      return phase === 'permission'
        ? { allowed: true, requireApproval: true, policy }
        : { allowed: true, policy };
    }
    // `allow`, `inherit` and unlisted tools follow the parent thread's policy for write children;
    // `policy` lets a read-only child tell an explicit `allow` from an inherited one.
    return { allowed: true, policy };
  }

  private async runToolRules(toolName: string): Promise<HookToolDecision> {
    for (const { rule, index } of this.rules('onBeforeToolCall')) {
      if (rule.matcher !== undefined && !matchesToolGlob(rule.matcher, toolName)) continue;
      if (rule.action === 'block') {
        return { allowed: false, reason: `Blocked by hook rule ${index + 1}`, ruleIndex: index };
      }
      const result = await this.exec(rule, {
        USAGII_HOOK_EVENT: 'onBeforeToolCall',
        USAGII_HOOK_TOOL: toolName,
      });
      if (rule.action === 'command' && result.exitCode !== 0) {
        const why = result.timedOut ? 'timed out' : `exited ${String(result.exitCode)}`;
        return {
          allowed: false,
          reason: `Hook rule ${index + 1} ${why}${result.output ? `: ${firstLine(result.output)}` : ''}`,
          ruleIndex: index,
        };
      }
    }
    return { allowed: true };
  }

  /** Queues files the child changed; `onFileMutated` rules run on the next `flushFileMutations`. */
  recordFileMutation(paths: readonly string[]): void {
    for (const raw of paths) {
      const path = normalizePath(raw.trim());
      if (path === '' || this.pendingSet.has(path)) continue;
      this.allChanged.add(path);
      this.pendingSet.add(path);
      this.pending.push(path);
    }
  }

  /**
   * Replaces everything queued with the authoritative changed-file set (e.g. the worktree diff,
   * which also covers files written by shell commands and full workspace-relative paths).
   */
  setMutations(paths: readonly string[]): void {
    this.pending.splice(0);
    this.pendingSet.clear();
    this.allChanged.clear();
    this.recordFileMutation(paths);
  }

  /** Files queued since the last flush, in first-seen order. */
  pendingMutations(): readonly string[] {
    return [...this.pending];
  }

  private async runOutcomeRules(
    event: 'onFileMutated' | 'onTurnCompleted',
    paths: readonly string[],
  ): Promise<HookOutcome> {
    const failures: string[] = [];
    const ran: HookRunRecord[] = [];
    for (const { rule, index } of this.rules(event)) {
      const matched =
        rule.matcher === undefined
          ? [...paths]
          : paths.filter((p) => matchesPathGlob(rule.matcher ?? '', p));
      // File rules need a matching file; turn rules with a matcher need one too.
      if ((event === 'onFileMutated' || rule.matcher !== undefined) && matched.length === 0)
        continue;
      if (rule.action === 'block') {
        failures.push(
          event === 'onFileMutated'
            ? `${event} rule ${index + 1} (block) matched ${String(matched.length)} changed file(s)`
            : `${event} rule ${index + 1} (block)`,
        );
        ran.push({
          event,
          ruleIndex: index,
          action: rule.action,
          ok: false,
          exitCode: null,
          timedOut: false,
        });
        continue;
      }
      const result = await this.exec(rule, {
        USAGII_HOOK_EVENT: event,
        USAGII_HOOK_FILES: matched.join('\n'),
      });
      const ok = rule.action === 'auto-fix' || result.exitCode === 0;
      ran.push({
        event,
        ruleIndex: index,
        action: rule.action,
        ok,
        exitCode: result.exitCode,
        timedOut: result.timedOut,
      });
      if (!ok) {
        const why = result.timedOut ? 'timed out' : `exited ${String(result.exitCode)}`;
        failures.push(
          `${event} rule ${index + 1} (${rule.action}) ${why}${result.output ? `: ${firstLine(result.output)}` : ''}`,
        );
      }
    }
    return { ok: failures.length === 0, failures, ran };
  }

  /** Runs `onFileMutated` rules for the queued files and clears the queue (no-op when empty). */
  async flushFileMutations(): Promise<HookOutcome> {
    if (this.pending.length === 0) return { ok: true, failures: [], ran: [] };
    const paths = this.pending.splice(0);
    this.pendingSet.clear();
    return await this.runOutcomeRules('onFileMutated', paths);
  }

  /**
   * End-of-turn gate: runs `onFileMutated` for still-queued files, then (only if they passed)
   * `onTurnCompleted` with every file changed during the run. Idempotent: later calls return the
   * first outcome, so a worker may gate its own merge-back and the orchestrator still re-checks.
   */
  async completeTurn(): Promise<HookOutcome> {
    if (this.turnOutcome) return this.turnOutcome;
    const mutated = await this.flushFileMutations();
    this.turnOutcome = mutated.ok
      ? await this.runOutcomeRules('onTurnCompleted', [...this.allChanged])
      : mutated;
    return this.turnOutcome;
  }
}
