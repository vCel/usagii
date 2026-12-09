import {
  SUBAGENT_SHELL_TOOL_IDS,
  SUBAGENT_WRITE_TOOL_IDS,
  USAGII_CANONICAL_TOOL_IDS,
  type UsagiiCanonicalToolId,
} from '@usagii/shared';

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

const CANONICAL = new Set<string>(USAGII_CANONICAL_TOOL_IDS);

function compact(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

const SPAWNING_EXACT: ReadonlySet<string> = new Set([
  'task',
  'agent',
  'delegate',
  'delegatetask',
  'subagent',
  'runsubagent',
]);

/**
 * True for any tool that spawns another agent (`spawn_subagent`, `mcp__*__spawn_subagent`,
 * Claude `Task` / `Agent`, `delegate`), which a child may never hold (`maxDepth = 1`).
 */
export function isSubagentSpawningTool(name: string): boolean {
  const c = compact(name);
  if (c.includes('spawnsubagent') || c.includes('spawnagent') || c.includes('subagentspawn')) {
    return true;
  }
  // Exact-name aliases also count when MCP-qualified (`mcp__claude__Task`, `mcp.server.agent`).
  const base = compact(
    name
      .trim()
      .split(/__|[./:]/)
      .at(-1) ?? name,
  );
  return SPAWNING_EXACT.has(c) || SPAWNING_EXACT.has(base);
}

const GENUI_AND_USER_PROMPT_EXACT = new Set<string>([
  'askuserchoice',
  'requestuserform',
  'renderdiagram',
  'askuserquestion',
  'askquestion',
  'requestuserinput',
  'elicitation',
]);

/**
 * True for any GenUI or direct user-prompt tool (`ask_user_choice`, `request_user_form`,
 * `render_diagram`, `AskUserQuestion`, `elicitation`, bare or MCP-qualified). Subagents may
 * never emit GenUI or prompt the user directly — they must ask the parent agent instead.
 */
export function isGenUiOrUserPromptTool(name: string): boolean {
  const c = compact(name);
  const base = compact(
    name
      .trim()
      .split(/__|[./:]/)
      .at(-1) ?? name,
  );
  return GENUI_AND_USER_PROMPT_EXACT.has(c) || GENUI_AND_USER_PROMPT_EXACT.has(base);
}

/**
 * Maps a canonical, foreign or MCP-qualified (`mcp__server__tool`) tool name to a canonical usagii
 * tool id, or `null` when it has no equivalent.
 */
export function canonicalizeToolName(name: string): UsagiiCanonicalToolId | null {
  const trimmed = name.trim();
  if (CANONICAL.has(trimmed)) return trimmed as UsagiiCanonicalToolId;
  const base = trimmed.includes('__') ? (trimmed.split('__').at(-1) ?? trimmed) : trimmed;
  if (CANONICAL.has(base)) return base as UsagiiCanonicalToolId;
  return FOREIGN_TOOL_ALIASES[compact(base)] ?? null;
}

const WRITE_TOOLS = new Set<string>(SUBAGENT_WRITE_TOOL_IDS);
const SHELL_TOOLS = new Set<string>(SUBAGENT_SHELL_TOOL_IDS);

/** True when the tool (any alias) writes or edits files (not shell). */
export function isFileWriteTool(name: string): boolean {
  const canonical = canonicalizeToolName(name);
  return canonical !== null && WRITE_TOOLS.has(canonical);
}

/**
 * Name used for hook decisions on an ACP tool call: its `kind` (`read`, `edit`, `execute`, ...)
 * unless that is missing or `other`, in which case the call's title.
 */
export function subagentToolLabel(toolKind: string | undefined, title: string): string {
  return toolKind && toolKind !== 'other' ? toolKind : title;
}

/** True when the tool is a recognised write or shell alias (no unknown-name substring heuristic). */
export function isKnownWriteOrShellTool(name: string): boolean {
  const canonical = canonicalizeToolName(name);
  return canonical !== null && (WRITE_TOOLS.has(canonical) || SHELL_TOOLS.has(canonical));
}

/** True when the tool (any alias) writes files or runs arbitrary shell commands. */
export function isWriteOrShellTool(name: string): boolean {
  const canonical = canonicalizeToolName(name);
  if (canonical !== null) return WRITE_TOOLS.has(canonical) || SHELL_TOOLS.has(canonical);
  // Unknown names that look like mutation or execution are treated as such (fail closed).
  const c = compact(name);
  return /(write|edit|patch|delete|remove|rename|move|bash|shell|exec|command|terminal)/.test(c);
}
