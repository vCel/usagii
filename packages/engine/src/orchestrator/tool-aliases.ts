import {
  canonicalizeSubagentToolName,
  SUBAGENT_SHELL_TOOL_IDS,
  SUBAGENT_WRITE_TOOL_IDS,
  type UsagiiCanonicalToolId,
} from '@usagii/shared';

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
 * tool id, or `null` when it has no equivalent. Uses the shared alias table
 * (`canonicalizeSubagentToolName`), so profile migration and the runner agree.
 */
export function canonicalizeToolName(name: string): UsagiiCanonicalToolId | null {
  return canonicalizeSubagentToolName(name);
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
