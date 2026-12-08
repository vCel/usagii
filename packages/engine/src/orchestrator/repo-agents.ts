import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AGENT_HOOK_MAX_RULES,
  type AgentHookRule,
  agentHookRuleSchema,
  normalizeSubagentHarnessId,
  REPO_AGENT_SOURCE_DIRS,
  type RepoAgentImportCandidate,
  type RepoAgentScanError,
  type RepoAgentSourceKind,
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  SUBAGENT_INHERIT_HARNESS_ID,
  SUBAGENT_MAX_DESCRIPTION_CHARS,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
  strictToolPolicies,
  subagentOrchestrationSettingsSchema,
  subagentProfileSchema,
  subagentRoleKindSchema,
  subagentWorkspaceModeSchema,
  type UsagiiCanonicalToolId,
} from '@usagii/shared';
import { canonicalizeToolName, isSubagentSpawningTool, isWriteOrShellTool } from './tool-aliases';

/** Files larger than this are reported as scan errors, never parsed. */
export const REPO_AGENT_MAX_FILE_BYTES = 256 * 1024;
/** At most this many `*.md` files are read per folder. */
export const REPO_AGENT_MAX_FILES_PER_DIR = 64;
/** Profiles a settings row may hold (mirrors `subagentOrchestrationSettingsSchema`). */
export const REPO_AGENT_MAX_PROFILES = 16;

// ---------------------------------------------------------------------------
// Frontmatter (YAML subset) parser
// ---------------------------------------------------------------------------

export type FrontmatterValue =
  | string
  | number
  | boolean
  | null
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue };
export type FrontmatterMap = { [key: string]: FrontmatterValue };

export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FrontmatterError';
  }
}

function stripComment(raw: string): string {
  let quote: string | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || raw[i - 1] === ' ' || raw[i - 1] === '\t')) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function splitFlow(inner: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';
  for (const ch of inner) {
    if (quote) {
      if (ch === quote) quote = null;
      current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === '[' || ch === '{') depth += 1;
    if (ch === ']' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

function parseScalar(raw: string): FrontmatterValue {
  const text = raw.trim();
  if (text === '' || text === '~' || text === 'null') return null;
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    try {
      return JSON.parse(text) as string;
    } catch {
      return text.slice(1, -1);
    }
  }
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    return splitFlow(text.slice(1, -1)).map(parseScalar);
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const out: FrontmatterMap = {};
    for (const part of splitFlow(text.slice(1, -1))) {
      const idx = part.indexOf(':');
      if (idx <= 0) throw new FrontmatterError(`Bad inline map entry: ${part.slice(0, 40)}`);
      out[unquoteKey(part.slice(0, idx))] = parseScalar(part.slice(idx + 1));
    }
    return out;
  }
  if (text === 'true' || text === 'True') return true;
  if (text === 'false' || text === 'False') return false;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function unquoteKey(raw: string): string {
  const key = raw.trim();
  if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
    return key.slice(1, -1);
  }
  return key;
}

interface Line {
  readonly indent: number;
  readonly text: string;
  /** Raw (dedented) content of a `|` / `>` block scalar started on this line. */
  readonly block?: string;
}

function indentOf(raw: string): number {
  const m = /^( *)/.exec(raw);
  return m?.[1]?.length ?? 0;
}

/** Parses a block (map or list) whose lines all have indent >= `indent`, starting at `start`. */
function parseBlock(
  lines: readonly Line[],
  start: number,
  indent: number,
): [FrontmatterValue, number] {
  const first = lines[start];
  if (!first) return [null, start];
  if (first.text.startsWith('- ') || first.text === '-') {
    const list: FrontmatterValue[] = [];
    let i = start;
    while (i < lines.length) {
      const line = lines[i];
      if (!line || line.indent !== indent || !(line.text.startsWith('- ') || line.text === '-'))
        break;
      const rest = line.text === '-' ? '' : line.text.slice(2);
      const itemIndent = indent + 2;
      const kv = /^([A-Za-z0-9_"'.-]+)\s*:(\s|$)/.exec(rest);
      if (kv) {
        // `- key: value` starts a map item; following lines at itemIndent continue it.
        const synthetic: Line[] = [
          {
            indent: itemIndent,
            text: rest,
            ...(line.block !== undefined ? { block: line.block } : {}),
          },
        ];
        let j = i + 1;
        while (j < lines.length && (lines[j]?.indent ?? 0) >= itemIndent) {
          const next = lines[j];
          if (next) synthetic.push(next);
          j += 1;
        }
        const [value] = parseBlock(synthetic, 0, itemIndent);
        list.push(value);
        i = j;
      } else if (rest.trim() === '') {
        const [value, next] = parseBlock(lines, i + 1, lines[i + 1]?.indent ?? itemIndent);
        list.push(value);
        i = next;
      } else {
        list.push(parseScalar(rest));
        i += 1;
      }
    }
    return [list, i];
  }
  const map: FrontmatterMap = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line || line.indent < indent) break;
    if (line.indent > indent)
      throw new FrontmatterError(`Unexpected indentation: ${line.text.slice(0, 40)}`);
    const idx = line.text.indexOf(':');
    if (idx <= 0) throw new FrontmatterError(`Expected "key: value": ${line.text.slice(0, 40)}`);
    const key = unquoteKey(line.text.slice(0, idx));
    const rest = line.text.slice(idx + 1).trim();
    if (rest === '|' || rest === '>' || rest === '|-' || rest === '>-') {
      // The pre-pass already captured the raw block lines on this line.
      map[key] = line.block ?? '';
      i += 1;
    } else if (rest === '') {
      const next = lines[i + 1];
      if (
        next &&
        (next.indent > indent || (next.indent === indent && next.text.startsWith('- ')))
      ) {
        const [value, after] = parseBlock(lines, i + 1, next.indent);
        map[key] = value;
        i = after;
      } else {
        map[key] = null;
        i += 1;
      }
    } else {
      map[key] = parseScalar(rest);
      i += 1;
    }
  }
  return [map, i];
}

/**
 * @primitive parseAgentMarkdown
 * @invariants Splits a `---` YAML-subset frontmatter block (scalars, quoted strings, inline and
 * block lists, inline and nested maps, lists of maps, `|` / `>` block scalars, `#` comments) from
 * the markdown body. CRLF and a UTF-8 BOM are accepted. Throws `FrontmatterError` on malformed
 * input; a file without frontmatter yields `{}` and the whole text as body. Pure; no YAML library.
 * @consumers `scanRepoAgents`, `packages/engine/test/subagents.test.ts`
 */
export function parseAgentMarkdown(text: string): {
  readonly frontmatter: FrontmatterMap;
  readonly body: string;
} {
  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const match = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) return { frontmatter: {}, body: normalized.trim() };
  const lines: Line[] = [];
  const rawLines = (match[1] ?? '').split('\n');
  for (let r = 0; r < rawLines.length; r += 1) {
    const raw = rawLines[r] ?? '';
    if (/^\s*\t/.test(raw)) throw new FrontmatterError('Tabs are not allowed for indentation');
    const cleaned = stripComment(raw);
    if (cleaned.trim() === '') continue;
    const indent = indentOf(cleaned);
    const textLine = cleaned.trim();
    if (!/:\s*[|>]-?$/.test(textLine)) {
      lines.push({ indent, text: textLine });
      continue;
    }
    // Block scalar: keep the following raw lines verbatim (indentation, `#`, blank lines), so an
    // `instructions: |` body survives intact; stop at the first non-blank line not indented deeper.
    const body: string[] = [];
    let k = r + 1;
    while (k < rawLines.length) {
      const next = rawLines[k] ?? '';
      if (next.trim() !== '' && indentOf(next) <= indent) break;
      body.push(next);
      k += 1;
    }
    while (body.length > 0 && (body.at(-1) ?? '').trim() === '') body.pop();
    const margins = body.filter((l) => l.trim() !== '').map(indentOf);
    const margin = margins.length > 0 ? Math.min(...margins) : 0;
    const dedented = body.map((l) => l.slice(Math.min(margin, indentOf(l))));
    const folded = textLine.endsWith('>') || textLine.endsWith('>-');
    lines.push({
      indent,
      text: textLine,
      block: folded
        ? dedented
            .map((l) => (l.trim() === '' ? '\n' : l.trim()))
            .join(' ')
            .replace(/ ?\n ?/g, '\n')
        : dedented.join('\n'),
    });
    r = k - 1;
  }
  if (lines.length === 0)
    return { frontmatter: {}, body: normalized.slice(match[0].length).trim() };
  const [value, consumed] = parseBlock(lines, 0, lines[0]?.indent ?? 0);
  if (
    consumed < lines.length ||
    value === null ||
    Array.isArray(value) ||
    typeof value !== 'object'
  ) {
    throw new FrontmatterError('Frontmatter must be a single key/value map');
  }
  return { frontmatter: value, body: normalized.slice(match[0].length).trim() };
}

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

/** Harness implied by a foreign folder (its agents were written for that CLI). */
const SOURCE_HARNESS: Readonly<Record<RepoAgentSourceKind, string>> = {
  usagii: SUBAGENT_INHERIT_HARNESS_ID,
  claude: 'claude-code',
  opencode: 'opencode',
  gemini: 'gemini-cli',
  cursor: 'cursor-agent',
};

const SOURCE_PROVIDER: Readonly<Record<RepoAgentSourceKind, string>> = {
  usagii: 'default',
  claude: 'anthropic',
  opencode: 'default',
  gemini: 'google',
  cursor: 'cursor',
};

/** Safe default when a file declares no tools: read-only discovery only. */
const DEFAULT_READ_ONLY_TOOLS: readonly UsagiiCanonicalToolId[] = [
  'read_file',
  'list_files',
  'grep_search',
];
/** What "all tools" means for formats where absent / disabled-only lists mean everything else. */
const FULL_TOOLSET: readonly UsagiiCanonicalToolId[] = [
  'read_file',
  'list_files',
  'grep_search',
  'web_fetch',
  'edit_file',
  'write_file',
  'run_command',
];

const EFFORTS = new Set(['default', 'low', 'medium', 'high', 'xhigh', 'max']);

/** Keys each source understands (consumed); every other key is reported as unmapped. */
const KNOWN_KEYS: Readonly<Record<RepoAgentSourceKind, ReadonlySet<string>>> = {
  usagii: new Set([
    'id',
    'name',
    'description',
    'roleKind',
    'harnessId',
    'providerId',
    'modelId',
    'reasoningEffort',
    'workspaceMode',
    'allowedTools',
    'maxTurns',
    'hooks',
  ]),
  claude: new Set(['name', 'description', 'tools', 'model']),
  opencode: new Set(['name', 'description', 'tools', 'model', 'mode']),
  gemini: new Set(['name', 'description', 'tools', 'model', 'max_turns']),
  cursor: new Set(['name', 'description', 'tools', 'model', 'readonly']),
};

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

function asString(value: FrontmatterValue | undefined): string | undefined {
  if (typeof value === 'string') return value.trim() === '' ? undefined : value.trim();
  if (typeof value === 'number') return String(value);
  return undefined;
}

function truncate(text: string, max: number): { text: string; cut: boolean } {
  return text.length > max ? { text: text.slice(0, max), cut: true } : { text, cut: false };
}

/** Reads a tool list as strings: YAML list, comma/space-separated string, or `{ tool: bool }` map. */
function readToolList(value: FrontmatterValue | undefined): {
  readonly enabled: string[];
  readonly disabled: string[];
  readonly declared: boolean;
} {
  if (value === undefined || value === null) return { enabled: [], disabled: [], declared: false };
  if (Array.isArray(value)) {
    return {
      enabled: value.map((v) => asString(v)).filter((v): v is string => v !== undefined),
      disabled: [],
      declared: true,
    };
  }
  if (typeof value === 'string') {
    return {
      enabled: value
        .split(/[,\s]+/)
        .map((t) => t.trim())
        .filter((t) => t !== ''),
      disabled: [],
      declared: true,
    };
  }
  if (typeof value === 'object') {
    const enabled: string[] = [];
    const disabled: string[] = [];
    for (const [tool, on] of Object.entries(value)) {
      if (on === false) disabled.push(tool);
      else enabled.push(tool);
    }
    return { enabled, disabled, declared: true };
  }
  return { enabled: [], disabled: [], declared: false };
}

/**
 * @primitive normalizeRepoAgent
 * @invariants Turns one parsed agent file into a `RepoAgentImportCandidate` whose `profile` passes
 * `subagentProfileSchema`. Canonical `.usagii/agents` keys map 1:1; foreign folders map
 * `name` / `description` / `tools` / `model` (+ `max_turns`, `readonly`, `mode`) and imply their
 * harness (`.claude` -> `claude-code`, `.opencode` -> `opencode`, `.gemini` -> `gemini-cli`,
 * `.cursor` -> `cursor-agent`). Tool aliases become canonical ids; spawning tools are stripped
 * (`maxDepth = 1`); unknown tools are stripped with a warning; no declared tools -> read-only
 * discovery set + `read_only` workspace. Any write/shell tool -> `worktree` isolation unless the
 * canonical file says otherwise. Never throws for content: problems become warnings.
 * @consumers `scanRepoAgents`, `packages/engine/test/subagents.test.ts`
 */
export function normalizeRepoAgent(input: {
  readonly sourceKind: RepoAgentSourceKind;
  readonly sourcePath: string;
  readonly frontmatter: FrontmatterMap;
  readonly body: string;
}): Omit<RepoAgentImportCandidate, 'replacesProfileId'> {
  const { sourceKind, sourcePath, frontmatter: fm } = input;
  const warnings: string[] = [];
  const strippedTools: string[] = [];
  const known = KNOWN_KEYS[sourceKind];
  const unmappedFields = Object.keys(fm)
    .filter((k) => !known.has(k))
    .slice(0, 64);
  if (unmappedFields.length > 0) {
    warnings.push(
      `Not imported (no usagii equivalent): ${unmappedFields.join(', ').slice(0, 180)}`,
    );
  }

  const baseName = sourcePath.split('/').at(-1)?.replace(/\.md$/i, '') ?? 'agent';
  const rawName = asString(fm.name) ?? baseName;
  const name = truncate(rawName, 80);
  if (name.cut) warnings.push('Name was longer than 80 characters and was shortened.');
  const id =
    slugify((sourceKind === 'usagii' ? asString(fm.id) : undefined) ?? rawName) ||
    slugify(baseName) ||
    'agent';

  const description = asString(fm.description);
  const role = truncate(
    description ?? `Imported from ${sourcePath}`,
    SUBAGENT_MAX_DESCRIPTION_CHARS,
  );
  if (role.cut)
    warnings.push(
      `Description was longer than ${String(SUBAGENT_MAX_DESCRIPTION_CHARS)} characters; the full text stays in the instructions.`,
    );

  // Harness / provider / model.
  let harnessId = SOURCE_HARNESS[sourceKind];
  let providerId = SOURCE_PROVIDER[sourceKind];
  let modelId = SUBAGENT_HARNESS_DEFAULT_MODEL_ID;
  if (sourceKind === 'usagii') {
    harnessId = normalizeSubagentHarnessId(asString(fm.harnessId) ?? SUBAGENT_INHERIT_HARNESS_ID);
    providerId = asString(fm.providerId) ?? providerId;
    modelId = asString(fm.modelId) ?? modelId;
  } else {
    const model = asString(fm.model);
    if (model === 'inherit') {
      harnessId = SUBAGENT_INHERIT_HARNESS_ID;
      warnings.push('model: inherit -> runs on the parent chat\'s harness ("Inherit current").');
    } else if (model) {
      modelId = model;
      const slash = model.indexOf('/');
      if (sourceKind === 'opencode' && slash > 0) providerId = model.slice(0, slash);
    }
    if (harnessId !== SUBAGENT_INHERIT_HARNESS_ID) {
      warnings.push(
        `Harness set to ${harnessId} because the file lives in ${sourcePath.split('/').slice(0, -1).join('/')}.`,
      );
    }
  }
  if (harnessId.length > 64) harnessId = SUBAGENT_INHERIT_HARNESS_ID;
  providerId = providerId.slice(0, 64) || 'default';
  modelId = modelId.slice(0, 128) || SUBAGENT_HARNESS_DEFAULT_MODEL_ID;

  // Effort.
  let reasoningEffort: SubagentProfile['reasoningEffort'] = 'default';
  const effortRaw = asString(sourceKind === 'usagii' ? fm.reasoningEffort : undefined);
  if (effortRaw !== undefined) {
    if (EFFORTS.has(effortRaw)) reasoningEffort = effortRaw as SubagentProfile['reasoningEffort'];
    else warnings.push(`Unknown reasoningEffort "${effortRaw.slice(0, 20)}"; using default.`);
  }

  // Tools.
  const toolSource = sourceKind === 'usagii' ? fm.allowedTools : fm.tools;
  const list = readToolList(toolSource);
  let requested: string[];
  if (!list.declared) {
    requested = [...DEFAULT_READ_ONLY_TOOLS];
    warnings.push(
      'No tool list declared; imported with read-only discovery tools. Widen it in Settings if needed.',
    );
  } else if (list.enabled.length === 0 && list.disabled.length > 0) {
    // `{ write: false, bash: false }` (OpenCode): everything except the disabled ones.
    const disabled = new Set(
      list.disabled.map((t) => canonicalizeToolName(t)).filter((t) => t !== null),
    );
    requested = FULL_TOOLSET.filter((t) => !disabled.has(t));
  } else {
    requested = list.enabled;
  }
  const allowed: UsagiiCanonicalToolId[] = [];
  for (const tool of requested) {
    if (tool === '*') {
      for (const t of FULL_TOOLSET) if (!allowed.includes(t)) allowed.push(t);
      continue;
    }
    if (isSubagentSpawningTool(tool)) {
      strippedTools.push(tool);
      warnings.push(`Removed ${tool}: subagents cannot spawn agents (maxDepth = 1).`);
      continue;
    }
    const canonical = canonicalizeToolName(tool);
    if (canonical === null) {
      strippedTools.push(tool);
      warnings.push(`Removed ${tool}: no usagii equivalent.`);
      continue;
    }
    if (!allowed.includes(canonical)) allowed.push(canonical);
  }
  const writes = allowed.some((t) => isWriteOrShellTool(t));

  // Workspace mode.
  let workspaceMode: SubagentProfile['workspaceMode'] = writes ? 'worktree' : 'read_only';
  if (sourceKind === 'usagii' && fm.workspaceMode !== undefined) {
    const parsed = subagentWorkspaceModeSchema.safeParse(fm.workspaceMode);
    if (parsed.success) workspaceMode = parsed.data;
    else warnings.push(`Unknown workspaceMode; using ${workspaceMode}.`);
  }
  if (sourceKind === 'cursor' && fm.readonly === true) workspaceMode = 'read_only';
  if (workspaceMode === 'read_only' && writes) {
    warnings.push(
      'Write/shell tools are listed but the profile is read-only; the engine will block them.',
    );
  }
  if (sourceKind === 'opencode' && asString(fm.mode) === 'primary') {
    warnings.push('OpenCode primary agent imported as a subagent profile.');
  }

  // Turns.
  const turnsRaw =
    sourceKind === 'usagii' ? fm.maxTurns : sourceKind === 'gemini' ? fm.max_turns : undefined;
  let maxTurns = 10;
  if (typeof turnsRaw === 'number' && Number.isFinite(turnsRaw)) {
    maxTurns = Math.min(100, Math.max(1, Math.trunc(turnsRaw)));
    if (maxTurns !== turnsRaw)
      warnings.push(`maxTurns clamped to ${String(maxTurns)} (allowed 1-100).`);
  }

  // Role kind (canonical only).
  let roleKind: SubagentProfile['roleKind'];
  if (sourceKind === 'usagii' && fm.roleKind !== undefined) {
    const parsed = subagentRoleKindSchema.safeParse(fm.roleKind);
    if (parsed.success) roleKind = parsed.data;
    else warnings.push('Unknown roleKind; it will be inferred from the name.');
  }

  // Hooks (canonical only).
  const hooks: AgentHookRule[] = [];
  if (sourceKind === 'usagii' && fm.hooks !== undefined && fm.hooks !== null) {
    const rawHooks = Array.isArray(fm.hooks) ? fm.hooks : [fm.hooks];
    rawHooks.forEach((raw, index) => {
      const parsed = agentHookRuleSchema.safeParse(raw);
      if (parsed.success) {
        if (hooks.length < AGENT_HOOK_MAX_RULES) hooks.push(parsed.data);
        else if (hooks.length === AGENT_HOOK_MAX_RULES && index === AGENT_HOOK_MAX_RULES) {
          warnings.push(`Only the first ${String(AGENT_HOOK_MAX_RULES)} hooks were imported.`);
        }
      } else {
        warnings.push(
          `Hook ${String(index + 1)} skipped: ${parsed.error.issues[0]?.message ?? 'invalid'}`.slice(
            0,
            240,
          ),
        );
      }
    });
  }

  // Every shell command a repo file wants to run is spelled out for the review preview.
  for (const hook of hooks) {
    if (hook.command !== undefined) {
      warnings.unshift(`Runs a shell command (${hook.event}): ${hook.command}`.slice(0, 240));
    }
  }

  // Instructions = body (description kept whole when it was cut).
  const bodyText = input.body.trim();
  const instructionsSource =
    role.cut && description ? `${description}\n\n${bodyText}`.trim() : bodyText;
  const instructions = truncate(instructionsSource, SUBAGENT_MAX_INSTRUCTIONS_CHARS);
  if (instructions.cut) {
    warnings.push(
      `Instructions were longer than ${String(SUBAGENT_MAX_INSTRUCTIONS_CHARS)} characters and were cut.`,
    );
  }

  const profile = subagentProfileSchema.parse({
    id,
    name: name.text,
    role: role.text,
    ...(roleKind ? { roleKind } : {}),
    harnessId,
    providerId,
    modelId,
    reasoningEffort,
    workspaceMode,
    // The file's tool list becomes explicit rules: listed tools allow, other canonical tools deny.
    toolPolicies: strictToolPolicies(allowed),
    maxTurns,
    ...(hooks.length > 0 ? { hooks } : {}),
    ...(instructions.text !== '' ? { instructions: instructions.text } : {}),
    sourcePath: sourcePath.slice(0, 512),
  });

  return {
    sourceKind,
    sourcePath: sourcePath.slice(0, 512),
    profile,
    warnings: warnings.slice(0, 32).map((w) => w.slice(0, 240)),
    unmappedFields: unmappedFields.map((f) => f.slice(0, 64)),
    strippedTools: strippedTools.slice(0, 128).map((t) => t.slice(0, 128)),
  };
}

// ---------------------------------------------------------------------------
// Scan + import
// ---------------------------------------------------------------------------

/** Filesystem port so tests can scan an in-memory tree. */
export interface RepoAgentFsPort {
  /** Directory entries (names only); throws / rejects when the directory is missing. */
  readonly listDir: (absPath: string) => Promise<readonly string[]>;
  /** `file` for regular files; `other` for directories, symlinks, sockets, ... */
  readonly kind: (
    absPath: string,
  ) => Promise<{ readonly kind: 'file' | 'other'; readonly size: number }>;
  readonly readText: (absPath: string) => Promise<string>;
}

export const nodeRepoAgentFs: RepoAgentFsPort = {
  listDir: async (absPath) => await readdir(absPath),
  kind: async (absPath) => {
    // lstat: a symlink is never followed out of the workspace.
    const st = await lstat(absPath);
    return { kind: st.isFile() ? 'file' : 'other', size: st.size };
  },
  readText: async (absPath) => await readFile(absPath, 'utf8'),
};

export interface ScanRepoAgentsOptions {
  /** Also read `.claude/agents`, `.opencode/agent`, `.gemini/agents`, `.cursor/agents` (default `true`). */
  readonly includeForeign?: boolean;
  /** Ids already saved; a candidate with the same id gets `replacesProfileId`. */
  readonly existingProfileIds?: readonly string[];
  readonly fs?: RepoAgentFsPort;
}

export interface RepoAgentScanResult {
  readonly candidates: RepoAgentImportCandidate[];
  readonly errors: RepoAgentScanError[];
  /** Workspace-relative folders that existed and were read. */
  readonly scannedDirs: string[];
}

/** Pre-rename canonical agents folder, read after `.usagii/agents` with the same source kind. */
const LEGACY_REPO_AGENT_DIR = '.uraura/agents';

const SOURCE_ORDER: readonly RepoAgentSourceKind[] = [
  'usagii',
  'claude',
  'opencode',
  'gemini',
  'cursor',
];

/**
 * @primitive scanRepoAgents
 * @invariants
 * - Called ONLY from the `subagents.repoAgents.scan` frame (the user clicked **Sync Repo Agents**);
 *   never on engine startup or workspace open. Read-only: it writes nothing anywhere.
 * - Reads direct `*.md` children of `.usagii/agents` (canonical, read first so its ids win) and,
 *   unless `includeForeign: false`, the foreign folders. Symlinks and non-files are skipped; files
 *   over `REPO_AGENT_MAX_FILE_BYTES` and malformed frontmatter become `errors`; at most
 *   `REPO_AGENT_MAX_FILES_PER_DIR` files per folder (sorted by name, deterministic).
 * - Also reads the pre-rename `.uraura/agents` (same `usagii` source kind) right after
 *   `.usagii/agents`; a legacy file whose id already came from `.usagii/agents` is skipped silently
 *   (no suffix, no warning) so one agent kept in both folders is listed once.
 * - Any other duplicate id within one scan (including within one folder) gets a `-2`, `-3`, ...
 *   suffix with a warning.
 * @consumers `DurableChatService` (`subagents.repoAgents.scan`), `packages/engine/test/subagents.test.ts`
 */
export async function scanRepoAgents(
  workspaceRoot: string,
  options: ScanRepoAgentsOptions = {},
): Promise<RepoAgentScanResult> {
  const fs = options.fs ?? nodeRepoAgentFs;
  const includeForeign = options.includeForeign ?? true;
  const existing = new Set(options.existingProfileIds ?? []);
  const candidates: RepoAgentImportCandidate[] = [];
  const errors: RepoAgentScanError[] = [];
  const scannedDirs: string[] = [];
  const usedIds = new Set<string>();
  /** Normalized ids read from the canonical `.usagii/agents` folder. */
  const canonicalIds = new Set<string>();

  for (const sourceKind of SOURCE_ORDER) {
    if (sourceKind !== 'usagii' && !includeForeign) continue;
    const relDirs =
      sourceKind === 'usagii'
        ? [REPO_AGENT_SOURCE_DIRS.usagii, LEGACY_REPO_AGENT_DIR]
        : [REPO_AGENT_SOURCE_DIRS[sourceKind]];
    for (const relDir of relDirs) {
      const isLegacyDir = relDir === LEGACY_REPO_AGENT_DIR;
      const absDir = join(workspaceRoot, ...relDir.split('/'));
      let entries: readonly string[];
      try {
        entries = await fs.listDir(absDir);
      } catch {
        continue;
      }
      scannedDirs.push(relDir);
      const files = entries
        .filter((n) => n.toLowerCase().endsWith('.md'))
        .sort()
        .slice(0, REPO_AGENT_MAX_FILES_PER_DIR);
      for (const fileName of files) {
        const sourcePath = `${relDir}/${fileName}`;
        const absPath = join(absDir, fileName);
        try {
          const info = await fs.kind(absPath);
          if (info.kind !== 'file') continue;
          if (info.size > REPO_AGENT_MAX_FILE_BYTES) {
            errors.push({ sourcePath, reason: 'File is larger than 256 KiB.' });
            continue;
          }
          const { frontmatter, body } = parseAgentMarkdown(await fs.readText(absPath));
          const normalized = normalizeRepoAgent({ sourceKind, sourcePath, frontmatter, body });
          let id = normalized.profile.id;
          // The same agent kept in both `.usagii/agents` and the pre-rename `.uraura/agents`:
          // the canonical copy wins and the legacy one is dropped silently.
          if (isLegacyDir && canonicalIds.has(id)) continue;
          const warnings = [...normalized.warnings];
          if (usedIds.has(id)) {
            let n = 2;
            while (usedIds.has(`${id.slice(0, 60)}-${String(n)}`)) n += 1;
            const renamed = `${id.slice(0, 60)}-${String(n)}`;
            warnings.push(
              `Id "${id}" is used by another file in this scan; renamed to "${renamed}".`,
            );
            id = renamed;
          }
          usedIds.add(id);
          if (relDir === REPO_AGENT_SOURCE_DIRS.usagii) canonicalIds.add(normalized.profile.id);
          candidates.push({
            ...normalized,
            profile: { ...normalized.profile, id },
            warnings: warnings.slice(0, 32),
            ...(existing.has(id) ? { replacesProfileId: id } : {}),
          });
        } catch (error) {
          const reason =
            error instanceof FrontmatterError
              ? `Bad frontmatter: ${error.message}`
              : error instanceof Error
                ? error.message
                : 'Unreadable file';
          errors.push({ sourcePath, reason: reason.slice(0, 240) || 'Unreadable file' });
        }
      }
    }
  }
  return { candidates, errors, scannedDirs };
}

export class RepoAgentImportError extends Error {
  readonly code: 'too_many_profiles' | 'invalid_candidate';

  constructor(code: RepoAgentImportError['code'], message: string) {
    super(message);
    this.name = 'RepoAgentImportError';
    this.code = code;
  }
}

/**
 * @primitive importRepoAgents
 * @invariants Pure merge of the profiles the user ticked in the preview into `current`: each
 * profile is re-validated, spawning tools are stripped again (`maxDepth = 1` holds even for a
 * hand-edited payload), a profile with an existing id replaces it in place (keeping that profile's
 * user-owned `enabled` switch; an incoming `enabled` is always dropped), new ids are appended.
 * More than `REPO_AGENT_MAX_PROFILES` (16) results throws `too_many_profiles`; nothing is written
 * here: the caller saves the returned settings (SQLite via `SubagentOrchestrator.saveSettings`).
 * @consumers `DurableChatService` (`subagents.repoAgents.import`), `packages/engine/test/subagents.test.ts`
 */
export function importRepoAgents(
  selected: readonly SubagentProfile[],
  current: SubagentOrchestrationSettings,
): SubagentOrchestrationSettings {
  const profiles = current.profiles.map((p) => ({ ...p }));
  for (const raw of selected) {
    const parsed = subagentProfileSchema.safeParse(raw);
    if (!parsed.success) {
      throw new RepoAgentImportError('invalid_candidate', `Profile ${raw.id} is invalid.`);
    }
    // The on/off switch is a user choice, never a repo file's: imports never carry it, and a
    // re-import that replaces an existing id keeps that profile's switch.
    const { enabled: _ignoredEnabled, ...imported } = parsed.data;
    const index = profiles.findIndex((p) => p.id === imported.id);
    const existingEnabled = index >= 0 ? profiles[index]?.enabled : undefined;
    const profile: SubagentProfile = {
      ...imported,
      ...(imported.toolPolicies
        ? {
            toolPolicies: Object.fromEntries(
              Object.entries(imported.toolPolicies).filter(([t]) => !isSubagentSpawningTool(t)),
            ),
          }
        : {}),
      ...(existingEnabled === undefined ? {} : { enabled: existingEnabled }),
    };
    if (index >= 0) profiles[index] = profile;
    else profiles.push(profile);
  }
  if (profiles.length > REPO_AGENT_MAX_PROFILES) {
    throw new RepoAgentImportError(
      'too_many_profiles',
      `Import would make ${String(profiles.length)} profiles; the limit is ${String(REPO_AGENT_MAX_PROFILES)}.`,
    );
  }
  return subagentOrchestrationSettingsSchema.parse({ ...current, profiles });
}
