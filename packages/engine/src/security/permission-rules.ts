import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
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
 * - Shell wrappers (`cmd.exe /c`, `bash -c`, `pwsh -Command`, `wsl.exe --`) are unwrapped up to 4
 *   levels: `deny`/`ask` are checked against the wrapper and its payload, `allow` must cover the
 *   payload's segments. A wrapper whose payload cannot be read (`-EncodedCommand`, a script file)
 *   is never allowed by a scoped rule and resolves to `ask` while any argument-scoped
 *   `deny`/`ask` rule exists for the tool.
 * - Path arguments are normalized (`.`/`..` resolved) before matching, so
 *   `public/../secrets/k` hits a `secrets/` + `**` Edit rule.
 * - Globs are matched by NFA simulation in O(input × pattern): no regex backtracking.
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
  /** Optional multi-path subjects for ACP calls affecting multiple locations (every path is evaluated). */
  readonly arguments?: readonly string[];
  /** True when the reported argument set was truncated or incomplete (prevents silent allow/bypass). */
  readonly opaque?: boolean;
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
  const key = trimmed.toLowerCase();
  return Object.hasOwn(ALIASES, key) ? (ALIASES[key] as string) : trimmed;
}

/** True when the canonical tool may change the workspace (everything but reads/search/fetch). */
export function isMutatingPermissionTool(rawToolName: string): boolean {
  return !NON_MUTATING_TOOLS.has(canonicalPermissionToolName(rawToolName));
}

/** One compiled glob element. `star` repeats zero or more times; `eps` is an epsilon entry with a `skip` jump. */
interface GlobToken {
  readonly kind: 'lit' | 'one' | 'star' | 'eps';
  readonly ch?: string;
  /** `*` and `?` stop at `/` (path globs). */
  readonly noSlash?: boolean;
  /** Optional group: may jump straight to this token index without consuming input. */
  readonly skip?: number;
}

/**
 * A compiled glob. Matching simulates the glob's NFA over the input one character at a time, so
 * it runs in O(input × pattern) whatever the pattern (no regex backtracking, no ReDoS).
 */
interface GlobMatcher {
  test(input: string): boolean;
}

function globMatcher(tokens: readonly GlobToken[], caseInsensitive: boolean): GlobMatcher {
  const m = tokens.length;
  const closure = (states: Uint8Array): void => {
    for (let i = 0; i < m; i += 1) {
      if (!states[i]) continue;
      const tok = tokens[i] as GlobToken;
      if (tok.kind === 'star' || tok.kind === 'eps') states[i + 1] = 1;
      if (tok.skip !== undefined) states[tok.skip] = 1;
    }
  };
  return {
    test(input: string): boolean {
      let states = new Uint8Array(m + 1);
      states[0] = 1;
      closure(states);
      for (const raw of caseInsensitive ? input.toLowerCase() : input) {
        const next = new Uint8Array(m + 1);
        let any = false;
        for (let i = 0; i < m; i += 1) {
          if (!states[i]) continue;
          const tok = tokens[i] as GlobToken;
          if (tok.kind === 'eps') continue;
          if (tok.kind === 'lit') {
            if (tok.ch === raw) {
              next[i + 1] = 1;
              any = true;
            }
          } else if (!(tok.noSlash && raw === '/')) {
            next[tok.kind === 'star' ? i : i + 1] = 1;
            any = true;
          }
        }
        if (!any) return false;
        closure(next);
        states = next;
      }
      return states[m] === 1;
    },
  };
}

/** Compiles a path glob: `*` within a segment, `**` across segments, `**` + `/` zero or more dirs. */
function compilePathGlob(glob: string, caseInsensitive: boolean): GlobMatcher {
  const chars = Array.from(caseInsensitive ? glob.toLowerCase() : glob);
  const tokens: GlobToken[] = [];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] as string;
    if (ch === '*') {
      if (chars[i + 1] === '*') {
        if (chars[i + 2] === '/') {
          // `(?:.*/)?`: jump over both tokens from the entry epsilon only, never from inside `*`.
          tokens.push(
            { kind: 'eps', skip: tokens.length + 3 },
            { kind: 'star' },
            { kind: 'lit', ch: '/' },
          );
          i += 2;
        } else {
          tokens.push({ kind: 'star' });
          i += 1;
        }
      } else {
        tokens.push({ kind: 'star', noSlash: true });
      }
    } else if (ch === '?') {
      tokens.push({ kind: 'one', noSlash: true });
    } else {
      tokens.push({ kind: 'lit', ch });
    }
  }
  return globMatcher(tokens, caseInsensitive);
}

/** Compiles a command/name glob: `*` spans any characters (spaces and slashes included). */
function compileLooseGlob(glob: string, caseInsensitive = false): GlobMatcher {
  const tokens: GlobToken[] = [];
  for (const ch of caseInsensitive ? glob.toLowerCase() : glob) {
    if (ch === '*') {
      if (tokens.at(-1)?.kind !== 'star') tokens.push({ kind: 'star' });
    } else if (ch === '?') tokens.push({ kind: 'one' });
    else tokens.push({ kind: 'lit', ch });
  }
  return globMatcher(tokens, caseInsensitive);
}

const WIN_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

function normalizeSlashes(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/{2,}/g, '/');
}

/**
 * Resolves `.` and `..` segments (`public/../secrets/k` → `secrets/k`), keeping a leading `/` or
 * drive prefix. `..` above the root of an absolute path is dropped; leading `..` segments of a
 * relative path are kept, so a path outside the worktree never collapses onto one inside it.
 */
function normalizeDotSegments(p: string): string {
  const prefix = /^[A-Za-z]:\//.exec(p)?.[0] ?? (p.startsWith('/') ? '/' : '');
  const out: string[] = [];
  for (const seg of p.slice(prefix.length).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length > 0 && out.at(-1) !== '..') out.pop();
      else if (!prefix) out.push('..');
      continue;
    }
    out.push(seg);
  }
  return prefix + out.join('/');
}

function pathCandidates(argument: string, worktreeRoot: string | null | undefined): string[] {
  const arg = normalizeDotSegments(normalizeSlashes(argument.trim()));
  const isAbsolute = arg.startsWith('/') || /^[A-Za-z]:\//.test(arg);
  const out = new Set<string>([arg]);
  if (worktreeRoot) {
    const root = normalizeDotSegments(normalizeSlashes(worktreeRoot.trim())).replace(/\/$/, '');
    const insensitive = WIN_PATH_RE.test(worktreeRoot);
    const absolute = isAbsolute ? arg : normalizeDotSegments(`${root}/${arg}`);
    out.add(absolute);
    const a = insensitive ? absolute.toLowerCase() : absolute;
    const r = insensitive ? root.toLowerCase() : root;
    if (a.startsWith(`${r}/`)) out.add(absolute.slice(root.length + 1));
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

function stripOuterQuotes(text: string): string {
  const t = text.trim();
  if (t.length >= 2 && (t[0] === '"' || t[0] === "'") && t.at(-1) === t[0]) {
    return t.slice(1, -1).trim();
  }
  return t;
}

const EXE_PREFIX = String.raw`^(?:"?(?:[^\s"]*[\\/])?)`;
const CMD_WRAPPER_RE = new RegExp(
  `${EXE_PREFIX}cmd(?:\\.exe)?"?((?:\\s+/[a-z](?::\\S*)?)*?)\\s+/[ck](?:\\s+|(?="))(.*)$`,
  'is',
);
const CMD_BARE_RE = new RegExp(`${EXE_PREFIX}cmd(?:\\.exe)?"?(?:\\s|$)`, 'i');
const POSIX_SHELL_WRAPPER_RE = new RegExp(
  `${EXE_PREFIX}(?:ba|z|da|k|fi|a)?sh(?:\\.exe)?"?(?:\\s+-[a-z]+)*?\\s+-[a-z]*c[a-z]*\\s+(.*)$`,
  'is',
);
const POSIX_SHELL_BARE_RE = new RegExp(
  `${EXE_PREFIX}(?:ba|z|da|k|fi|a)?sh(?:\\.exe)?"?(?:\\s|$)`,
  'i',
);
const POWERSHELL_WRAPPER_RE = new RegExp(
  `${EXE_PREFIX}(?:powershell|pwsh)(?:\\.exe)?"?((?:\\s+-(?!c\\b|command\\b)[a-z]+(?:\\s+(?!-)[^\\s-]\\S*)?)*?)\\s+-(?:c|command)\\s+(.*)$`,
  'is',
);
const POWERSHELL_BARE_RE = new RegExp(
  `${EXE_PREFIX}(?:powershell|pwsh)(?:\\.exe)?"?(?:\\s|$)`,
  'i',
);
const WSL_RE = new RegExp(`${EXE_PREFIX}wsl(?:\\.exe)?"?(?:\\s+(.*))?$`, 'is');
const WSL_VALUE_OPTIONS = new Set(['-d', '--distribution', '-u', '--user', '--cd']);

type ShellUnwrap =
  | { readonly kind: 'none' }
  | { readonly kind: 'inner'; readonly inner: string }
  | { readonly kind: 'opaque' };

/** Payload of a `wsl.exe [options] [--|-e|--exec] <command>` line. */
function unwrapWsl(rest: string): ShellUnwrap {
  const tokens = rest.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i] as string;
    const lower = tok.toLowerCase();
    if (lower === '--' || lower === '-e' || lower === '--exec') {
      const inner = tokens.slice(i + 1).join(' ');
      return inner ? { kind: 'inner', inner } : { kind: 'none' };
    }
    if (WSL_VALUE_OPTIONS.has(lower)) {
      i += 1;
      continue;
    }
    if (lower.startsWith('-')) return { kind: 'opaque' };
    return { kind: 'inner', inner: tokens.slice(i).join(' ') };
  }
  return { kind: 'none' };
}

/**
 * Recognizes a shell wrapper (`cmd.exe /c …`, `bash -lc …`, `pwsh -Command …`, `wsl.exe -- …`)
 * and returns its inline payload. A wrapper whose payload cannot be read statically
 * (`-EncodedCommand`, a script file, an unrecognized option) is `opaque`.
 */
function unwrapShell(segment: string): ShellUnwrap {
  const cmd = CMD_WRAPPER_RE.exec(segment);
  if (cmd) return { kind: 'inner', inner: cmd[2] ?? '' };
  if (CMD_BARE_RE.test(segment)) return { kind: 'opaque' };
  const posix = POSIX_SHELL_WRAPPER_RE.exec(segment);
  if (posix) return { kind: 'inner', inner: posix[1] ?? '' };
  if (POSIX_SHELL_BARE_RE.test(segment)) return { kind: 'opaque' };
  const ps = POWERSHELL_WRAPPER_RE.exec(segment);
  if (ps) return { kind: 'inner', inner: ps[2] ?? '' };
  if (POWERSHELL_BARE_RE.test(segment)) return { kind: 'opaque' };
  const wsl = WSL_RE.exec(segment);
  if (wsl) return unwrapWsl(wsl[1] ?? '');
  return { kind: 'none' };
}

interface ExpandedShellLine {
  /** Every segment, wrappers and their payloads alike: what `deny` / `ask` are checked against. */
  readonly checks: string[];
  /** Leaf segments (a wrapper replaced by its payload's segments): what `allow` must cover. */
  readonly leaves: string[];
  /** A wrapper payload could not be read, so the line cannot be fully checked. */
  opaque: boolean;
}

const MAX_SHELL_UNWRAP_DEPTH = 4;

function expandShellLine(command: string, out: ExpandedShellLine, depth: number): void {
  // Normalised once: re-normalising the whole line per segment made long lists quadratic.
  const normalized = normalizeCommand(command);
  const whole = unwrapShell(normalized);
  const segments = whole.kind === 'none' ? splitShellSegments(command) : [normalized];
  for (const segment of segments) {
    out.checks.push(segment);
    const unwrapped = segment === normalized ? whole : unwrapShell(segment);
    if (unwrapped.kind === 'none') {
      out.leaves.push(segment);
    } else if (unwrapped.kind === 'opaque' || depth >= MAX_SHELL_UNWRAP_DEPTH) {
      out.opaque = true;
    } else {
      const inner = stripOuterQuotes(unwrapped.inner);
      if (inner) expandShellLine(inner, out, depth + 1);
    }
  }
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
  readonly paths: readonly string[];
  readonly root: string | null;
  readonly isPath: boolean;
  /** Shell lines: every segment and wrapper payload (deny / ask). */
  readonly segments: readonly string[];
  /** Shell lines: leaf segments that an allow must all cover. */
  readonly leaves: readonly string[];
  readonly unanalyzable: boolean;
  /** Shell lines: a wrapper payload could not be read. */
  readonly opaque: boolean;
}

function prepare(call: PermissionToolCall): PreparedCall {
  const tool = canonicalPermissionToolName(call.toolName);
  const argument = call.argument?.trim() ? call.argument : null;
  const isPath = PATH_TOOLS.has(tool);
  const paths: string[] = [];
  if (isPath) {
    const rawList =
      call.arguments && call.arguments.length > 0 ? call.arguments : argument ? [argument] : [];
    for (const p of rawList) {
      if (p.trim()) paths.push(p);
    }
  }
  const isShell = tool === 'Bash';
  const expanded: ExpandedShellLine = { checks: [], leaves: [], opaque: false };
  if (isShell && argument) expandShellLine(argument, expanded, 0);
  return {
    tool,
    raw: call.toolName,
    argument,
    paths,
    root: call.worktreeRoot ?? null,
    isPath,
    segments: expanded.checks,
    leaves: expanded.leaves,
    unanalyzable: isShell && argument !== null && UNANALYZABLE_SHELL_RE.test(argument),
    opaque: expanded.opaque || call.opaque === true,
  };
}

/** Does `rule` hit the call as a whole or (for shell lines) any one segment? */
function hitsAny(rule: ToolPermissionRule, call: PreparedCall): boolean {
  const parsed = parseToolMatcher(rule.matcher);
  if (!parsed || !toolNameMatches(parsed.toolName, call.tool, call.raw)) return false;
  if (parsed.argGlob === null) return true;
  if (call.argument === null) return false;
  if (call.isPath) {
    if (call.paths.length === 0) return false;
    return call.paths.some((p) => matchesPath(parsed.argGlob as string, p, call.root));
  }
  if (matchesCommand(parsed.argGlob, call.argument)) return true;
  return call.segments.some((seg) => matchesCommand(parsed.argGlob as string, seg));
}

/** A `deny` / `ask` rule with an argument glob that applies to this tool. */
function restrictsArguments(rule: ToolPermissionRule, call: PreparedCall): boolean {
  if (rule.decision === 'allow') return false;
  const parsed = parseToolMatcher(rule.matcher);
  return (
    parsed !== null &&
    parsed.argGlob !== null &&
    toolNameMatches(parsed.toolName, call.tool, call.raw)
  );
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
    if (call.isPath) {
      const unrestricted = allowRules.find((rule) => {
        const parsed = parseToolMatcher(rule.matcher);
        return (
          parsed !== null &&
          parsed.argGlob === null &&
          toolNameMatches(parsed.toolName, call.tool, call.raw)
        );
      });
      if (unrestricted) return unrestricted;
      if (call.opaque || call.paths.length === 0) return null;
      let first: ToolPermissionRule | null = null;
      for (const pathSubject of call.paths) {
        const hit = allowRules.find((rule) => {
          const parsed = parseToolMatcher(rule.matcher);
          return (
            parsed !== null &&
            parsed.argGlob !== null &&
            toolNameMatches(parsed.toolName, call.tool, call.raw) &&
            matchesPath(parsed.argGlob, pathSubject, call.root)
          );
        });
        if (!hit) return null;
        first ??= hit;
      }
      return first;
    }
    for (const rule of allowRules) {
      const parsed = parseToolMatcher(rule.matcher);
      if (!parsed || !toolNameMatches(parsed.toolName, call.tool, call.raw)) continue;
      if (parsed.argGlob === null) return rule;
      if (call.argument === null) continue;
      if (matchesCommand(parsed.argGlob, call.argument)) {
        return rule;
      }
    }
    return null;
  }
  // Shell: an unrestricted `Bash` allow covers anything; otherwise every leaf segment must be
  // covered and the line must be statically analyzable (no opaque wrapper payload).
  const unrestricted = allowRules.find((rule) => {
    const parsed = parseToolMatcher(rule.matcher);
    return (
      parsed !== null &&
      parsed.argGlob === null &&
      toolNameMatches(parsed.toolName, call.tool, call.raw)
    );
  });
  if (unrestricted) return unrestricted;
  if (call.unanalyzable || call.opaque || call.leaves.length === 0) return null;
  let first: ToolPermissionRule | null = null;
  for (const segment of call.leaves) {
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
  // A shell wrapper whose payload cannot be read might run a denied command: never let the mode
  // fallback (or an allow) authorise it silently while argument-restricting rules exist.
  if (prepared.opaque) {
    const restrictive = rules.find((r) => restrictsArguments(r, prepared));
    if (restrictive) return { decision: 'ask', rule: restrictive };
  }
  const allow = allowCovers(
    rules.filter((r) => r.decision === 'allow'),
    prepared,
  );
  if (allow) return { decision: 'allow', rule: allow };
  return { decision: null, rule: null };
}

/** Maximum settings.json file size read synchronously on the engine thread (256 KiB). */
const MAX_SETTINGS_FILE_BYTES = 256 * 1024;

/** Reads `<dir>/settings.json` → its `permissions` block as scoped rules; unreadable → `null`. */
function readRulesFile(path: string, scope: ToolPermissionScope): ToolPermissionRule[] | null {
  let fd: number;
  try {
    fd = openSync(path, 'r');
  } catch {
    return null;
  }
  let text: string;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return [];
    if (stat.size > MAX_SETTINGS_FILE_BYTES) {
      console.warn(
        `permission rules: ${scope} settings.json exceeds ${MAX_SETTINGS_FILE_BYTES} bytes; ignoring it`,
      );
      return [];
    }
    const buf = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const n = readSync(fd, buf, offset, stat.size - offset, offset);
      if (n <= 0) break;
      offset += n;
    }
    text = buf.subarray(0, offset).toString('utf8');
  } catch {
    return null;
  } finally {
    try {
      closeSync(fd);
    } catch {
      // ignore close errors
    }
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
 * `<worktreeRoot>/.usagii/settings.json`, `permissions.{allow,ask,deny}` string lists. Project files
 * may only restrict: their `allow` entries are dropped (count-only warning), because any repository
 * contributor or the agent itself can write them; `allow` is honoured from the user file only. Missing or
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
  const projectAll = input.worktreeRoot
    ? (readRulesFile(join(input.worktreeRoot, '.usagii', 'settings.json'), 'project') ?? [])
    : [];
  // A repository's own settings file can be written by any contributor (or by the agent), so it
  // may only restrict: project-scope `allow` rules never replace an approval prompt.
  const project = projectAll.filter((rule) => rule.decision !== 'allow');
  if (project.length < projectAll.length) {
    console.warn(
      `permission rules: ignored ${projectAll.length - project.length} project allow rule(s); allow rules are honoured only from ~/.usagii/settings.json`,
    );
  }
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

/** Upper bound on distinct paths extracted from a single ACP toolCall for rule evaluation. */
export const MAX_ACP_TOOL_CALL_PATHS = 256;

export interface ExtractedAcpPaths {
  readonly paths: readonly string[];
  /** True when the request named more distinct paths than `maxPaths` (or contained unreadable array entries). */
  readonly truncated: boolean;
}

const ACP_RAW_INPUT_PATH_KEYS = [
  'file_path',
  'filePath',
  'path',
  'absolute_path',
  'notebook_path',
  'paths',
] as const;

/**
 * Shared affected-path extractor for ACP `session/request_permission` `toolCall` payloads, used by
 * both permission evaluation (`permissionCallFromAcpToolCall`) and checkpoint preparation
 * (`inspectContainedPermissionPaths`). Reads `locations` and `rawInput.{file_path,filePath,path,
 * absolute_path,notebook_path,paths}` without spreading untrusted arrays.
 */
export function extractAcpToolCallPaths(
  toolCall: unknown,
  maxPaths = MAX_ACP_TOOL_CALL_PATHS,
): ExtractedAcpPaths {
  if (typeof toolCall !== 'object' || toolCall === null) {
    return { paths: [], truncated: false };
  }
  const call = toolCall as Record<string, unknown>;
  const out = new Set<string>();
  let truncated = false;
  const pushCandidate = (candidate: unknown): void => {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) return;
    if (out.has(candidate)) return;
    if (out.size >= maxPaths) {
      truncated = true;
      return;
    }
    out.add(candidate);
  };
  if (Array.isArray(call.locations)) {
    for (const loc of call.locations) {
      const candidate =
        typeof loc === 'object' && loc !== null ? (loc as { path?: unknown }).path : loc;
      pushCandidate(candidate);
      if (truncated) break;
    }
  }
  if (!truncated && typeof call.rawInput === 'object' && call.rawInput !== null) {
    const input = call.rawInput as Record<string, unknown>;
    for (const key of ACP_RAW_INPUT_PATH_KEYS) {
      const value = input[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          pushCandidate(item);
          if (truncated) break;
        }
      } else {
        pushCandidate(value);
      }
      if (truncated) break;
    }
  }
  return { paths: [...out], truncated };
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
  const extracted = extractAcpToolCallPaths(toolCall);
  const affectedPaths = extracted.paths;
  const pathArg = affectedPaths[0] ?? null;
  switch (kind) {
    case 'read':
      return {
        toolName: 'Read',
        argument: pathArg ?? title,
        ...(affectedPaths.length > 1 ? { arguments: affectedPaths } : {}),
        ...(extracted.truncated ? { opaque: true } : {}),
        worktreeRoot,
      };
    case 'edit':
    case 'delete':
    case 'move':
      return {
        toolName: 'Edit',
        argument: pathArg ?? title,
        ...(affectedPaths.length > 1 ? { arguments: affectedPaths } : {}),
        ...(extracted.truncated ? { opaque: true } : {}),
        worktreeRoot,
      };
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
