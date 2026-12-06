import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  parseToolMatcher,
  rulesFromPermissionsBlock,
  type ToolPermissionDecision,
  type ToolPermissionRule,
  type ToolPermissionScope,
} from '@usagii/shared';

/**
 * @primitive evaluatePermissionRules & declarative tool permission rules
 * @invariants
 * - Pure and deterministic: same `(rules, call)` → same verdict; no I/O, no clock.
 * - Precedence: any matching `deny` (user OR project scope) wins, then `ask`, then `allow`; no
 *   match → `null` (caller falls back to the turn's permission mode). Scope never reorders this.
 * - Tool names are canonicalized on both sides (`fs_read`/`read_file`/`View` → `Read`;
 *   `Write`/`fs_write`/`apply_patch`/`MultiEdit` → `Edit`; `terminal_exec`/`Shell`/`execute` → `Bash`),
 *   so a `Write(...)` rule also covers `Edit` calls. Rule tool names may use `*` (`mcp__github__*`).
 * - Path tools (`Read`, `Edit`) match path globs (`*` within a segment, `**` across segments,
 *   `?` one char) against both the worktree-relative and the absolute path (backslashes folded to
 *   `/`); a pattern without `/` matches at any depth. Windows-style paths match case-insensitively.
 * - Command tools (`Bash`, …) match `*` across any character. Compound shell commands are split
 *   on `&&`, `||`, `;`, `|`, `&` and newlines: `deny`/`ask` hit if the whole line OR any segment
 *   matches; `allow` applies only when EVERY segment matches an allow rule, and never to a line
 *   with command substitution (`$(`, backticks) or redirection — so `Bash(bun test*)` cannot
 *   smuggle `bun test && rm -rf ~`.
 * - A malformed matcher never matches (fail closed for `allow`).
 * @consumers `ApprovalPolicyEngine` (rule gate), `AcpAdapter` (`session/request_permission`),
 *   `WorktreeBroker` (`authorizeMutation`, `authorizeRead`), `DurableChatService`,
 *   `packages/engine/test/permission-rules.test.ts`
 */

/** One tool invocation as seen by the rule evaluator. */
export interface PermissionToolCall {
  /** Raw tool name (`Bash`, `fs/read_text_file`, `mcp__github__create_issue`, ACP kind, …). */
  readonly toolName: string;
  /** Primary argument: the command line, the file path, the URL, or the raw title. */
  readonly argument?: string | null;
  /** Worktree root, used to relativize absolute paths. */
  readonly worktreeRoot?: string | null;
}

export interface PermissionRuleVerdict {
  readonly decision: ToolPermissionDecision | null;
  readonly rule: ToolPermissionRule | null;
}

const ALIASES: Readonly<Record<string, string>> = {
  read: 'Read',
  fs_read: 'Read',
  'fs/read_text_file': 'Read',
  read_file: 'Read',
  readfile: 'Read',
  view: 'Read',
  cat: 'Read',
  edit: 'Edit',
  write: 'Edit',
  multiedit: 'Edit',
  fs_write: 'Edit',
  'fs/write_text_file': 'Edit',
  write_file: 'Edit',
  edit_file: 'Edit',
  apply_patch: 'Edit',
  patch: 'Edit',
  delete: 'Edit',
  move: 'Edit',
  notebookedit: 'Edit',
  bash: 'Bash',
  shell: 'Bash',
  execute: 'Bash',
  terminal_exec: 'Bash',
  'terminal/create': 'Bash',
  run_command: 'Bash',
  run_shell_command: 'Bash',
  powershell: 'Bash',
  fetch: 'WebFetch',
  webfetch: 'WebFetch',
  web_fetch: 'WebFetch',
  search: 'Search',
  grep: 'Search',
  glob: 'Search',
  rg_search: 'Search',
};

/** Tools whose argument is a filesystem path. */
const PATH_TOOLS = new Set(['Read', 'Edit']);
/** Canonical tools that never mutate the workspace. */
const NON_MUTATING_TOOLS = new Set(['Read', 'Search', 'WebFetch', 'Think']);

/** Canonical tool name for a raw name; unknown names are returned trimmed (case preserved). */
export function canonicalPermissionToolName(raw: string): string {
  const trimmed = raw.trim();
  return ALIASES[trimmed.toLowerCase()] ?? trimmed;
}

/** True when the canonical tool may change the workspace (everything but reads/search/fetch). */
export function isMutatingPermissionTool(rawToolName: string): boolean {
  return !NON_MUTATING_TOOLS.has(canonicalPermissionToolName(rawToolName));
}

function escapeRegex(ch: string): string {
  return /[\\^$.|?*+()[\]{}/-]/.test(ch) ? `\\${ch}` : ch;
}

/** Compiles a path glob (`**`, `*`, `?`) to an anchored RegExp. */
function compilePathGlob(glob: string, caseInsensitive: boolean): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i] as string;
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        // `**/` = zero or more directories; bare `**` = anything.
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += escapeRegex(ch);
    }
  }
  return new RegExp(`^${out}$`, caseInsensitive ? 'is' : 's');
}

/** Compiles a command/name glob: `*` spans any characters (spaces and slashes included). */
function compileLooseGlob(glob: string, caseInsensitive = false): RegExp {
  let out = '';
  for (const ch of glob) {
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else out += escapeRegex(ch);
  }
  return new RegExp(`^${out}$`, caseInsensitive ? 'is' : 's');
}

const WIN_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

function pathCandidates(argument: string, worktreeRoot: string | null | undefined): string[] {
  const arg = normalizeSlashes(argument.trim());
  const out = new Set<string>([arg.replace(/^\.\//, '')]);
  if (worktreeRoot) {
    const root = normalizeSlashes(worktreeRoot).replace(/\/$/, '');
    const insensitive = WIN_PATH_RE.test(worktreeRoot);
    const a = insensitive ? arg.toLowerCase() : arg;
    const r = insensitive ? root.toLowerCase() : root;
    if (a.startsWith(`${r}/`)) {
      out.add(arg.slice(root.length + 1));
    } else if (!arg.startsWith('/') && !/^[A-Za-z]:\//.test(arg)) {
      out.add(`${root}/${arg.replace(/^\.\//, '')}`);
    }
  }
  return [...out];
}

function matchesPath(
  glob: string,
  argument: string,
  worktreeRoot: string | null | undefined,
): boolean {
  let pattern = normalizeSlashes(glob.trim()).replace(/^\.\//, '');
  if (!pattern.includes('/')) pattern = `**/${pattern}`;
  const insensitive = WIN_PATH_RE.test(argument) || WIN_PATH_RE.test(worktreeRoot ?? '');
  const re = compilePathGlob(pattern, insensitive);
  return pathCandidates(argument, worktreeRoot).some((c) => re.test(c));
}

/** Legacy `prefix:*` suffix (Claude-Code style) means `prefix*`. */
function normalizeCommandGlob(glob: string): string {
  return glob.trim().replace(/:\*$/, '*').replace(/\s+/g, ' ');
}

function normalizeCommand(cmd: string): string {
  return cmd.trim().replace(/\s+/g, ' ');
}

/** Lines that a static prefix match cannot reason about. */
const UNANALYZABLE_SHELL_RE = /\$\(|`|<\(|>\(|[<>]/;

/** Splits a shell line into simple-command segments on control operators. */
export function splitShellSegments(command: string): string[] {
  return command
    .split(/&&|\|\||[;|&\n\r]/)
    .map((s) => normalizeCommand(s))
    .filter((s) => s.length > 0);
}

function matchesCommand(glob: string, command: string): boolean {
  return compileLooseGlob(normalizeCommandGlob(glob)).test(normalizeCommand(command));
}

function toolNameMatches(ruleTool: string, callTool: string, rawCallTool: string): boolean {
  const canonicalRule = canonicalPermissionToolName(ruleTool);
  if (canonicalRule.includes('*')) {
    const re = compileLooseGlob(canonicalRule, true);
    return re.test(callTool) || re.test(rawCallTool.trim());
  }
  return canonicalRule.toLowerCase() === callTool.toLowerCase();
}

interface PreparedCall {
  readonly tool: string;
  readonly raw: string;
  readonly argument: string | null;
  readonly root: string | null;
  readonly isPath: boolean;
  readonly segments: readonly string[];
  readonly unanalyzable: boolean;
}

function prepare(call: PermissionToolCall): PreparedCall {
  const tool = canonicalPermissionToolName(call.toolName);
  const argument = call.argument?.trim() ? call.argument : null;
  const isPath = PATH_TOOLS.has(tool);
  const isShell = tool === 'Bash';
  return {
    tool,
    raw: call.toolName,
    argument,
    root: call.worktreeRoot ?? null,
    isPath,
    segments: isShell && argument ? splitShellSegments(argument) : [],
    unanalyzable: isShell && argument !== null && UNANALYZABLE_SHELL_RE.test(argument),
  };
}

/** Does `rule` hit the call as a whole or (for shell lines) any one segment? */
function hitsAny(rule: ToolPermissionRule, call: PreparedCall): boolean {
  const parsed = parseToolMatcher(rule.matcher);
  if (!parsed || !toolNameMatches(parsed.toolName, call.tool, call.raw)) return false;
  if (parsed.argGlob === null) return true;
  if (call.argument === null) return false;
  if (call.isPath) return matchesPath(parsed.argGlob, call.argument, call.root);
  if (matchesCommand(parsed.argGlob, call.argument)) return true;
  return call.segments.some((seg) => matchesCommand(parsed.argGlob as string, seg));
}

/** Does `rule` cover one shell segment (or the whole non-shell call)? */
function coversSegment(rule: ToolPermissionRule, call: PreparedCall, segment: string): boolean {
  const parsed = parseToolMatcher(rule.matcher);
  if (!parsed || !toolNameMatches(parsed.toolName, call.tool, call.raw)) return false;
  if (parsed.argGlob === null) return true;
  return matchesCommand(parsed.argGlob, segment);
}

function allowCovers(
  allowRules: readonly ToolPermissionRule[],
  call: PreparedCall,
): ToolPermissionRule | null {
  if (call.tool !== 'Bash' || call.argument === null) {
    for (const rule of allowRules) {
      const parsed = parseToolMatcher(rule.matcher);
      if (!parsed || !toolNameMatches(parsed.toolName, call.tool, call.raw)) continue;
      if (parsed.argGlob === null) return rule;
      if (call.argument === null) continue;
      if (
        call.isPath
          ? matchesPath(parsed.argGlob, call.argument, call.root)
          : matchesCommand(parsed.argGlob, call.argument)
      ) {
        return rule;
      }
    }
    return null;
  }
  // Shell: an unrestricted `Bash` allow covers anything; otherwise every segment must be covered
  // and the line must be statically analyzable.
  const unrestricted = allowRules.find((rule) => {
    const parsed = parseToolMatcher(rule.matcher);
    return (
      parsed !== null &&
      parsed.argGlob === null &&
      toolNameMatches(parsed.toolName, call.tool, call.raw)
    );
  });
  if (unrestricted) return unrestricted;
  if (call.unanalyzable || call.segments.length === 0) return null;
  let first: ToolPermissionRule | null = null;
  for (const segment of call.segments) {
    const hit = allowRules.find((rule) => coversSegment(rule, call, segment));
    if (!hit) return null;
    first ??= hit;
  }
  return first;
}

/** Evaluates declarative rules for one call. `decision: null` → no rule applies. */
export function evaluatePermissionRules(
  rules: readonly ToolPermissionRule[],
  call: PermissionToolCall,
): PermissionRuleVerdict {
  if (rules.length === 0) return { decision: null, rule: null };
  const prepared = prepare(call);
  const deny = rules.find((r) => r.decision === 'deny' && hitsAny(r, prepared));
  if (deny) return { decision: 'deny', rule: deny };
  const ask = rules.find((r) => r.decision === 'ask' && hitsAny(r, prepared));
  if (ask) return { decision: 'ask', rule: ask };
  const allow = allowCovers(
    rules.filter((r) => r.decision === 'allow'),
    prepared,
  );
  if (allow) return { decision: 'allow', rule: allow };
  return { decision: null, rule: null };
}

/** Reads `<dir>/settings.json` → its `permissions` block as scoped rules; unreadable → `[]`. */
function readRulesFile(path: string, scope: ToolPermissionScope): ToolPermissionRule[] | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  try {
    const json = JSON.parse(text) as { permissions?: unknown } | null;
    const { rules, invalid } = rulesFromPermissionsBlock(scope, json?.permissions);
    if (invalid.length > 0) {
      console.warn(`permission rules: ignored ${invalid.length} malformed ${scope} matcher(s)`);
    }
    return rules;
  } catch {
    console.warn(`permission rules: ${scope} settings.json is not valid JSON; ignoring it`);
    return [];
  }
}

/**
 * @primitive loadPermissionRules
 * @invariants Reads user rules from `~/.usagii/settings.json` (legacy fallback
 * `~/.uraura/settings.json` only when the former is absent) and project rules from
 * `<worktreeRoot>/.usagii/settings.json`, `permissions.{allow,ask,deny}` string lists. Missing or
 * unreadable files contribute no rules; malformed matchers are dropped with a count-only warning
 * (never the file content). Read fresh per turn so edits apply on the next turn.
 * @consumers `DurableChatService` (per-turn `ApprovalPolicyEngine` rules)
 */
export function loadPermissionRules(input: {
  readonly worktreeRoot?: string | null;
  readonly home?: string;
}): ToolPermissionRule[] {
  const home = input.home ?? homedir();
  const user =
    readRulesFile(join(home, '.usagii', 'settings.json'), 'user') ??
    readRulesFile(join(home, '.uraura', 'settings.json'), 'user') ??
    [];
  const project = input.worktreeRoot
    ? (readRulesFile(join(input.worktreeRoot, '.usagii', 'settings.json'), 'project') ?? [])
    : [];
  return [...project, ...user];
}

interface AcpPermissionToolCallShape {
  readonly title?: string | undefined;
  readonly kind?: string | undefined;
  readonly rawInput?: unknown;
  readonly locations?: unknown;
}

function stringField(obj: unknown, keys: readonly string[]): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  for (const key of keys) {
    const v = rec[key];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string')) {
      return (v as string[]).join(' ');
    }
  }
  return null;
}

function firstLocationPath(locations: unknown): string | null {
  if (!Array.isArray(locations)) return null;
  for (const loc of locations) {
    const p = stringField(loc, ['path']);
    if (p) return p;
  }
  return null;
}

const MCP_TOOL_RE = /^(mcp__[A-Za-z0-9_.-]+)/;
const IDENT_TOOL_RE = /^([A-Za-z_][A-Za-z0-9_.-]{0,127})(?:\s|\(|:|$)/;

/**
 * Maps an ACP `session/request_permission` `toolCall` (title, kind, optional `rawInput` /
 * `locations`) to a {@link PermissionToolCall}. MCP tools keep their `mcp__server__tool` name.
 */
export function permissionCallFromAcpToolCall(
  toolCall: AcpPermissionToolCallShape | undefined,
  worktreeRoot: string | null,
): PermissionToolCall {
  const title = toolCall?.title?.trim() ?? '';
  const kind = toolCall?.kind?.trim() || 'other';
  const raw = toolCall?.rawInput;
  const mcp =
    MCP_TOOL_RE.exec(title) ??
    MCP_TOOL_RE.exec(stringField(raw, ['tool', 'toolName', 'name']) ?? '');
  if (mcp?.[1]) {
    return { toolName: mcp[1], argument: title, worktreeRoot };
  }
  const pathArg =
    firstLocationPath(toolCall?.locations) ??
    stringField(raw, ['file_path', 'filePath', 'path', 'absolute_path', 'notebook_path']);
  switch (kind) {
    case 'read':
      return { toolName: 'Read', argument: pathArg ?? title, worktreeRoot };
    case 'edit':
    case 'delete':
    case 'move':
      return { toolName: 'Edit', argument: pathArg ?? title, worktreeRoot };
    case 'execute':
      return {
        toolName: 'Bash',
        argument: stringField(raw, ['command', 'cmd', 'commandLine']) ?? title,
        worktreeRoot,
      };
    case 'fetch':
      return { toolName: 'WebFetch', argument: stringField(raw, ['url']) ?? title, worktreeRoot };
    case 'search':
      return {
        toolName: 'Search',
        argument: stringField(raw, ['pattern', 'query']) ?? title,
        worktreeRoot,
      };
    case 'think':
      return { toolName: 'Think', argument: title, worktreeRoot };
    default: {
      const ident = IDENT_TOOL_RE.exec(title);
      return { toolName: ident?.[1] ?? 'Other', argument: title, worktreeRoot };
    }
  }
}
