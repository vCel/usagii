import { z } from 'zod';
import { type QueuedFollowUpItem, queuedFollowUpItemSchema } from './extensions';

/**
 * @primitive ComposerTriggerGrammar (5-trigger composer input grammar)
 * @invariants
 * - Exactly five independent trigger prefixes: `@` agents & execution targets, `/` commands &
 *   workflows, `$` skills / snippets / rules, `#` sessions / projects / external knowledge, `!` local
 *   session & workspace context. Each prefix owns a disjoint kind set (`COMPOSER_TRIGGER_KINDS`).
 * - Word-boundary rule: a trigger only fires at the start of the text or after whitespace / an
 *   opening bracket or quote, and must be followed by an ASCII letter (or nothing, while typing).
 *   `/` additionally only fires at column 0 or right after a newline (optionally indented).
 * - Suppression rule: never fires inside fenced code blocks (```` ``` ````, an unclosed fence runs to
 *   the end of the text), inline backtick spans (an unclosed span runs to the end of its line),
 *   e-mail addresses (`user@domain.com`), paths (`packages/ui/src`), money (`$100`), template
 *   literals (`${var}`), hex colours (`#11100E`) or non-null assertions (`user!.id`).
 * - Selected mentions serialize ONLY into the user turn envelope (`<attached_context>`,
 *   `<active_skill>`, `<delegation_target>`); nothing here ever touches the frozen static system
 *   prompt prefix.
 * - Pure, deterministic and dependency-free (Zod only): shared verbatim by the engine resolver and
 *   the UI popover controller so both sides agree on what is a trigger.
 * @consumers `ComposerMentionResolver` (engine), `createComposerTriggerController` (UI),
 *   `<ComposerTriggerPopover />`, `<AttachPicker />`, `packages/engine/test/composer-grammar-queue.test.ts`,
 *   `packages/ui/test/composer-triggers.test.tsx`
 */

export const COMPOSER_TRIGGER_PREFIXES = ['@', '/', '$', '#', '!'] as const;
export const composerTriggerPrefixSchema = z.enum(COMPOSER_TRIGGER_PREFIXES);
export type ComposerTriggerPrefix = z.infer<typeof composerTriggerPrefixSchema>;

/** Disjoint kind sets per prefix. Workspace / runtime context lives exclusively under `!`. */
export const COMPOSER_TRIGGER_KINDS = {
  '@': ['agent', 'harness'],
  '/': ['command', 'workflow', 'spawn'],
  $: ['skill', 'snippet', 'rule'],
  '#': ['thread', 'project', 'docs', 'mcp'],
  '!': [
    'file',
    'folder',
    'symbol',
    'diff',
    'staged',
    'commit',
    'branch',
    'errors',
    'terminal',
    'runtime',
    'browser',
    'checklist',
    'pinned',
  ],
} as const satisfies Record<ComposerTriggerPrefix, readonly string[]>;

export const composerMentionKindSchema = z.enum([
  ...COMPOSER_TRIGGER_KINDS['@'],
  ...COMPOSER_TRIGGER_KINDS['/'],
  ...COMPOSER_TRIGGER_KINDS.$,
  ...COMPOSER_TRIGGER_KINDS['#'],
  ...COMPOSER_TRIGGER_KINDS['!'],
  'image',
]);
export type ComposerMentionKind = z.infer<typeof composerMentionKindSchema>;

/** Envelope block a resolved pill serializes into (user turn only). */
export const userTurnEnvelopeSlotSchema = z.enum([
  'attached_context',
  'active_skill',
  'delegation_target',
]);
export type UserTurnEnvelopeSlot = z.infer<typeof userTurnEnvelopeSlotSchema>;

/** Maps a prefix to its envelope slot (`/` commands never become pills). */
export function envelopeSlotForPrefix(prefix: ComposerTriggerPrefix): UserTurnEnvelopeSlot | null {
  switch (prefix) {
    case '@':
      return 'delegation_target';
    case '$':
      return 'active_skill';
    case '#':
    case '!':
      return 'attached_context';
    default:
      return null;
  }
}

/** One masked secret found in outbound attachment text (`{{API_KEY_<hash>}}` placeholder). */
export const secretMaskFindingSchema = z.strictObject({
  ruleId: z.string().min(1).max(64),
  placeholder: z.string().regex(/^\{\{API_KEY_[0-9a-f]{8}\}\}$/),
  line: z.int().positive().optional(),
});
export type SecretMaskFinding = z.infer<typeof secretMaskFindingSchema>;

export const RESOLVED_PILL_CONTENT_MAX_CHARS = 65_536;

/**
 * A mention resolved to concrete context. `content` is already secret-masked; the warnings list the
 * masked spans (field name kept as `secretlintWarnings` for the composer contract, but produced by
 * the engine's zero-dependency deterministic masker).
 */
export const resolvedAttachmentPillSchema = z.strictObject({
  id: z.string().min(1).max(256),
  prefix: composerTriggerPrefixSchema,
  kind: composerMentionKindSchema,
  /** Canonical raw token, e.g. `!file:src/a.ts`, `@explore`, `#docs:react`. */
  ref: z.string().min(2).max(1024),
  label: z.string().min(1).max(256),
  tokenCount: z.int().nonnegative(),
  secretlintWarnings: z.array(secretMaskFindingSchema).max(256),
  content: z.string().max(RESOLVED_PILL_CONTENT_MAX_CHARS).optional(),
  truncated: z.boolean().optional(),
});
export type ResolvedAttachmentPill = z.infer<typeof resolvedAttachmentPillSchema>;

/** A queued or steering follow-up (single definition shared with the `queue.*` wire frames). */
export const queuedFollowUpSchema = queuedFollowUpItemSchema;
export type QueuedFollowUp = QueuedFollowUpItem;

/** One declared `/command` argument (`$ARGUMENTS` parameter bar field). */
export const slashCommandArgumentSchema = z.strictObject({
  name: z.string().regex(/^[A-Za-z][\w-]{0,63}$/),
  description: z.string().max(400).optional(),
  required: z.boolean().optional(),
  default: z.string().max(2048).optional(),
});
export type SlashCommandArgument = z.infer<typeof slashCommandArgumentSchema>;

export const slashCommandSourceSchema = z.enum(['builtin', 'workflow', 'custom', 'spawn']);
export type SlashCommandSource = z.infer<typeof slashCommandSourceSchema>;

/** A `/` command definition: built-in, saved workflow, custom `.usagii/commands/*.md`, or spawn. */
export const slashCommandDefSchema = z.strictObject({
  /** Token without `/`, namespaced like `spawn:explore`. */
  name: z.string().regex(/^[A-Za-z][\w.-]*(?::[\w.-]+)?$/),
  source: slashCommandSourceSchema,
  description: z.string().max(400).optional(),
  /** Prompt template; `$ARGUMENTS` = all args, `$name` / `{{name}}` = one declared argument. */
  template: z.string().max(65_536).optional(),
  argumentsSchema: z.array(slashCommandArgumentSchema).max(16).optional(),
});
export type SlashCommandDef = z.infer<typeof slashCommandDefSchema>;

/** Built-in `@` execution targets: single-turn harness/model overrides. */
export const COMPOSER_HARNESS_TARGETS = [
  { name: 'codex', detail: 'OpenAI Codex harness' },
  { name: 'claude', detail: 'Claude Code harness' },
  { name: 'gemini', detail: 'Gemini CLI harness' },
] as const;

/**
 * Thread slug used for `#thread-name` (lowercase, dash-separated title, max 64 chars). Always starts
 * with a letter so the trigger grammar accepts it (`2026 Planning` → `t-2026-planning`). Slugs are
 * for search and display only: a picked thread is referenced by {@link threadRef} (its stable id).
 */
export function threadSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!slug) return 'thread';
  return /^[a-z]/.test(slug) ? slug : `t-${slug}`.slice(0, 64).replace(/-+$/, '');
}

/** Canonical ref of a picked thread: `#thread:<threadId>`, unambiguous across equal titles. */
export function threadRef(threadId: string): string {
  return `#thread:${encodeComposerRefArg(threadId)}`;
}

/**
 * Encodes a scoped ref argument (`!file:<path>`, `!folder:<path>`, `!symbol:<path>#<name>`) so the
 * whole value survives {@link scanComposerTriggers}: whitespace, `%` and `#` are percent-escaped,
 * and so is any trailing punctuation the grammar would otherwise strip. Plain paths stay readable
 * (`src/a.ts` → `src/a.ts`; `docs/Release Notes.md` → `docs/Release%20Notes.md`).
 */
export function encodeComposerRefArg(value: string): string {
  // Interior `.`, `,`, `:` … are left alone; only the run at the very end needs escaping.
  const tail = /[.,;:!?)\]}'"]+$/.exec(value)?.[0] ?? '';
  const body = value.slice(0, value.length - tail.length);
  const hex = (ch: string): string => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`;
  return body.replace(/[%\s#]/g, (ch) => encodeURIComponent(ch)) + tail.replace(/./g, hex);
}

/** Inverse of {@link encodeComposerRefArg}; a malformed escape leaves the raw value unchanged. */
export function decodeComposerRefArg(value: string): string {
  if (!value.includes('%')) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// ---------------------------------------------------------------------------------------------
// Code-region masking
// ---------------------------------------------------------------------------------------------

/**
 * End of the fenced block opened by a run of `ticks` backticks at `from`: the end of the first
 * later line that holds only a run of at least `ticks` backticks (CommonMark closing fence), or the
 * end of the text when the fence is never closed.
 */
function fenceEnd(text: string, from: number, ticks: number): number {
  const closeRe = new RegExp(`^[ \\t]{0,3}\`{${ticks},}[ \\t]*$`);
  let lineStart = text.indexOf('\n', from);
  while (lineStart >= 0) {
    lineStart += 1;
    const nl = text.indexOf('\n', lineStart);
    const lineEnd = nl < 0 ? text.length : nl;
    if (closeRe.test(text.slice(lineStart, lineEnd))) return lineEnd;
    lineStart = nl;
  }
  return text.length;
}

/**
 * Returns `[start, end)` ranges of `text` that are code: fenced blocks (closed only by a fence line
 * at least as long as the opener; an unclosed fence runs to the end) and inline backtick spans (an
 * unclosed span runs to the end of its line).
 */
export function codeRanges(text: string): ReadonlyArray<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    if (text.startsWith('```', i)) {
      let ticks = 3;
      while (text[i + ticks] === '`') ticks += 1;
      const end = fenceEnd(text, i + ticks, ticks);
      ranges.push([i, end]);
      i = end;
      continue;
    }
    if (text[i] === '`') {
      let ticks = 1;
      while (text[i + ticks] === '`') ticks += 1;
      const marker = '`'.repeat(ticks);
      const lineEnd = text.indexOf('\n', i);
      const limit = lineEnd < 0 ? n : lineEnd;
      const close = text.indexOf(marker, i + ticks);
      const end = close >= 0 && close < limit ? close + ticks : limit;
      ranges.push([i, end]);
      i = end;
      continue;
    }
    i += 1;
  }
  return ranges;
}

/** True when `index` falls inside a fenced block or inline backtick span. */
export function isInsideCode(text: string, index: number): boolean {
  return codeRanges(text).some(([s, e]) => index >= s && index < e);
}

// ---------------------------------------------------------------------------------------------
// Trigger scanning
// ---------------------------------------------------------------------------------------------

/** A complete trigger token found in text. */
export interface ComposerTriggerMatch {
  readonly prefix: ComposerTriggerPrefix;
  readonly start: number;
  /** Exclusive end. */
  readonly end: number;
  /** Raw token including prefix, e.g. `!commit:abc123`. */
  readonly raw: string;
  /** Name part after the prefix, e.g. `commit`. */
  readonly name: string;
  /** Colon-scoped argument, e.g. `abc123`. */
  readonly arg?: string;
}

const PREFIX_SET: ReadonlySet<string> = new Set(COMPOSER_TRIGGER_PREFIXES);
const BOUNDARY_BEFORE = /[\s([{"'“‘]/;
const NAME_RE = /^[A-Za-z][\w.-]*/;
const ARG_RE = /^:[^\s]*/;
const TRAILING_PUNCT = /[.,;:!?)\]}'"]+$/;
const HEX_COLOR_RE = /^[0-9a-fA-F]{3,8}$/;

function hasBoundaryBefore(text: string, index: number, prefix: ComposerTriggerPrefix): boolean {
  if (prefix === '/') {
    // Column 0, or after a newline with optional indentation.
    let j = index - 1;
    while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j -= 1;
    return j < 0 || text[j] === '\n';
  }
  if (index === 0) return true;
  return BOUNDARY_BEFORE.test(text[index - 1] ?? '');
}

/** Hex colour guard: `#11100E`, `#fff0` (at least one digit, 3/4/6/8 hex chars). */
function looksLikeHexColor(prefix: ComposerTriggerPrefix, body: string): boolean {
  if (prefix !== '#') return false;
  return HEX_COLOR_RE.test(body) && [3, 4, 6, 8].includes(body.length) && /\d/.test(body);
}

function parseTokenAt(text: string, index: number): ComposerTriggerMatch | null {
  const prefix = text[index] as ComposerTriggerPrefix;
  const rest = text.slice(index + 1);
  const nameMatch = NAME_RE.exec(rest);
  if (!nameMatch) return null;
  let name = nameMatch[0];
  let consumed = name.length;
  let arg: string | undefined;
  const argMatch = ARG_RE.exec(rest.slice(consumed));
  if (argMatch && argMatch[0].length > 1) {
    const rawArg = argMatch[0].slice(1);
    const trimmed = rawArg.replace(TRAILING_PUNCT, '');
    if (trimmed.length > 0) {
      arg = trimmed;
      consumed += 1 + trimmed.length;
    }
  }
  // Names never end with `.` / `-` (sentence punctuation, e.g. "ask @explore.").
  if (arg === undefined) {
    const trimmedName = name.replace(/[.-]+$/, '');
    consumed -= name.length - trimmedName.length;
    name = trimmedName;
  }
  if (!name) return null;
  if (looksLikeHexColor(prefix, name)) return null;
  const end = index + 1 + consumed;
  // The token must end at a word boundary (no `user!.id`-style continuation).
  const after = text[end];
  if (after !== undefined && /[\w@$#!/]/.test(after)) return null;
  return {
    prefix,
    start: index,
    end,
    raw: text.slice(index, end),
    name,
    ...(arg !== undefined ? { arg } : {}),
  };
}

/** Finds every complete trigger token in `text`, honouring boundary and code suppression rules. */
export function scanComposerTriggers(text: string): readonly ComposerTriggerMatch[] {
  const code = codeRanges(text);
  const inCode = (i: number): boolean => code.some(([s, e]) => i >= s && i < e);
  const out: ComposerTriggerMatch[] = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i] ?? '';
    if (PREFIX_SET.has(ch) && !inCode(i)) {
      const prefix = ch as ComposerTriggerPrefix;
      if (hasBoundaryBefore(text, i, prefix)) {
        const match = parseTokenAt(text, i);
        if (match) {
          out.push(match);
          i = match.end;
          continue;
        }
      }
    }
    i += 1;
  }
  return out;
}

/** The trigger the caret is currently typing (popover query), or `null`. */
export interface ActiveComposerTrigger {
  readonly prefix: ComposerTriggerPrefix;
  /** Index of the prefix character. */
  readonly start: number;
  /** Text typed after the prefix up to the caret (may be empty, may contain `:`). */
  readonly query: string;
}

const PARTIAL_QUERY_RE = /^(?:[A-Za-z][\w.-]*(?::\S*)?)?$/;

/**
 * Resolves the trigger being typed at `caret`: walks back over non-whitespace to the token start
 * and validates boundary, code suppression and the partial grammar (`@`, `!fi`, `!commit:ab`).
 */
export function findActiveTrigger(text: string, caret: number): ActiveComposerTrigger | null {
  const end = Math.max(0, Math.min(caret, text.length));
  let start = end;
  while (start > 0 && !/\s/.test(text[start - 1] ?? '')) start -= 1;
  // The trigger may sit after an opening bracket/quote inside the same whitespace-free run.
  while (start < end && /[([{"'“‘]/.test(text[start] ?? '')) start += 1;
  const ch = text[start];
  if (ch === undefined || !PREFIX_SET.has(ch) || start >= end) return null;
  const prefix = ch as ComposerTriggerPrefix;
  if (!hasBoundaryBefore(text, start, prefix)) return null;
  if (isInsideCode(text, start)) return null;
  const query = text.slice(start + 1, end);
  if (!PARTIAL_QUERY_RE.test(query)) return null;
  if (looksLikeHexColor(prefix, query)) return null;
  return { prefix, start, query };
}

// ---------------------------------------------------------------------------------------------
// Templates: `$ARGUMENTS` and `{{variable}}` tab-stops
// ---------------------------------------------------------------------------------------------

const VARIABLE_RE = /\{\{\s*([A-Za-z][\w-]*)\s*\}\}/g;

/** Distinct `{{variable}}` tab-stop names in a snippet / command template, in first-seen order. */
export function listTemplateVariables(template: string): readonly string[] {
  const seen: string[] = [];
  for (const m of template.matchAll(VARIABLE_RE)) {
    const name = m[1];
    if (name && !seen.includes(name)) seen.push(name);
  }
  return seen;
}

/** `{{variable}}` tab-stop ranges, in order (for Tab navigation in the composer). */
export function templateTabStops(
  text: string,
): ReadonlyArray<{ readonly name: string; readonly start: number; readonly end: number }> {
  const out: Array<{ name: string; start: number; end: number }> = [];
  for (const m of text.matchAll(VARIABLE_RE)) {
    if (m.index === undefined || !m[1]) continue;
    out.push({ name: m[1], start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/**
 * Expands a `/command` template. `$ARGUMENTS` receives the full argument string; each declared
 * argument fills `$name` and `{{name}}` (falling back to its `default`, else left as a tab-stop).
 */
export function expandSlashCommandTemplate(
  def: Pick<SlashCommandDef, 'template' | 'argumentsSchema'>,
  input: { readonly args?: string; readonly values?: Readonly<Record<string, string>> },
): string {
  const template = def.template ?? '';
  const values = input.values ?? {};
  const declared = def.argumentsSchema ?? [];
  const positional = (input.args ?? '').trim().split(/\s+/).filter(Boolean);
  const resolved = new Map<string, string>();
  declared.forEach((arg, idx) => {
    // A cleared field falls back to the declared default rather than sending an empty value.
    const filled = values[arg.name];
    const value = (filled?.trim() ? filled : undefined) ?? positional[idx] ?? arg.default;
    if (value !== undefined) resolved.set(arg.name, value);
  });
  const allArgs =
    input.args?.trim() ??
    declared
      .map((a) => resolved.get(a.name))
      .filter(Boolean)
      .join(' ');
  // One pass over the original template: exact names only (`$file` never eats `$file-name`),
  // values inserted literally (no `$&` patterns) and never re-scanned for placeholders.
  return template.replace(
    /\$ARGUMENTS\b|\{\{\s*([A-Za-z][\w-]*)\s*\}\}|\$([A-Za-z][\w-]*)/g,
    (match: string, braced: string | undefined, dollar: string | undefined) => {
      if (match === '$ARGUMENTS') return allArgs;
      const value = resolved.get((braced ?? dollar) as string);
      return value ?? match;
    },
  );
}

/** Declared arguments the user has not filled (required and without default). */
export function missingRequiredArguments(
  def: Pick<SlashCommandDef, 'argumentsSchema'>,
  values: Readonly<Record<string, string>>,
): readonly string[] {
  return (def.argumentsSchema ?? [])
    .filter((a) => a.required && !values[a.name]?.trim() && !a.default?.trim())
    .map((a) => a.name);
}

// ---------------------------------------------------------------------------------------------
// User turn envelope
// ---------------------------------------------------------------------------------------------

/** A pill reference as the UI knows it (content optional; the engine expands bare refs). */
export interface EnvelopePillInput {
  readonly prefix: ComposerTriggerPrefix;
  readonly kind: ComposerMentionKind;
  readonly ref: string;
  readonly label?: string;
  readonly tokenCount?: number;
  readonly content?: string;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function unescapeAttr(value: string): string {
  return value
    .replaceAll('&gt;', '>')
    .replaceAll('&lt;', '<')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

/** Neutralizes envelope closing tags inside attached content so it cannot break out. */
function fenceContent(content: string): string {
  return content.replace(
    /<\/(attached_context|active_skill|delegation_target|context)>/gi,
    '<\\/$1>',
  );
}

const ENVELOPE_TAG: Record<UserTurnEnvelopeSlot, string> = {
  delegation_target: 'delegation_target',
  active_skill: 'active_skill',
  attached_context: 'attached_context',
};

function renderPill(pill: EnvelopePillInput): string {
  const attrs = [
    `ref="${escapeAttr(pill.ref)}"`,
    `kind="${pill.kind}"`,
    ...(pill.label ? [`label="${escapeAttr(pill.label)}"`] : []),
    ...(pill.tokenCount !== undefined ? [`tokens="${pill.tokenCount}"`] : []),
  ].join(' ');
  return pill.content === undefined
    ? `<context ${attrs}/>`
    : `<context ${attrs}>\n${fenceContent(pill.content)}\n</context>`;
}

/**
 * Serializes pills into the user turn: `<delegation_target>`, `<active_skill>` and
 * `<attached_context>` blocks (in that order) followed by the prompt. Never a system message.
 * Pills are deduplicated by `ref`; `/` command pills are ignored.
 */
export function serializeUserTurnEnvelope(input: {
  readonly prompt: string;
  readonly pills: readonly EnvelopePillInput[];
}): string {
  const bySlot = new Map<UserTurnEnvelopeSlot, EnvelopePillInput[]>();
  const seen = new Set<string>();
  for (const pill of input.pills) {
    const slot = envelopeSlotForPrefix(pill.prefix);
    if (!slot || seen.has(pill.ref)) continue;
    seen.add(pill.ref);
    const list = bySlot.get(slot) ?? [];
    list.push(pill);
    bySlot.set(slot, list);
  }
  const blocks: string[] = [];
  for (const slot of ['delegation_target', 'active_skill', 'attached_context'] as const) {
    const pills = bySlot.get(slot);
    if (!pills?.length) continue;
    const tag = ENVELOPE_TAG[slot];
    blocks.push(`<${tag}>\n${pills.map(renderPill).join('\n')}\n</${tag}>`);
  }
  if (blocks.length === 0) return input.prompt;
  return `${blocks.join('\n')}\n\n${input.prompt}`;
}

/** A `<context>` entry parsed back out of an envelope. */
export interface ParsedEnvelopeRef {
  readonly slot: UserTurnEnvelopeSlot;
  readonly ref: string;
  readonly kind: string;
  readonly label?: string;
  /** Present when the entry already carries content; absent for bare refs awaiting expansion. */
  readonly content?: string;
}

const BLOCK_RE = /<(attached_context|active_skill|delegation_target)>\n([\s\S]*?)\n<\/\1>/g;
const ENTRY_RE = /<context ([^>]*?)(?:\/>|>\n([\s\S]*?)\n<\/context>)/g;
const ATTR_RE = /([a-z]+)="([^"]*)"/g;

/** Parses envelope blocks at the head of a user turn back into refs plus the bare prompt. */
export function parseUserTurnEnvelope(text: string): {
  readonly refs: readonly ParsedEnvelopeRef[];
  readonly prompt: string;
} {
  const refs: ParsedEnvelopeRef[] = [];
  let lastEnd = 0;
  BLOCK_RE.lastIndex = 0;
  for (let m = BLOCK_RE.exec(text); m; m = BLOCK_RE.exec(text)) {
    // Envelope blocks are contiguous at the head of the turn, joined by exactly one newline; the
    // blank line `serializeUserTurnEnvelope` writes before the prompt ends the envelope, so a
    // literal `<attached_context>` example at the start of the prompt stays prompt text.
    const gap = text.slice(lastEnd, m.index);
    if (lastEnd === 0 ? gap.trim() !== '' : gap !== '\n') break;
    const slot = m[1] as UserTurnEnvelopeSlot;
    for (const entry of (m[2] ?? '').matchAll(ENTRY_RE)) {
      const attrs: Record<string, string> = {};
      for (const a of (entry[1] ?? '').matchAll(ATTR_RE)) {
        if (a[1]) attrs[a[1]] = unescapeAttr(a[2] ?? '');
      }
      if (!attrs.ref || !attrs.kind) continue;
      refs.push({
        slot,
        ref: attrs.ref,
        kind: attrs.kind,
        ...(attrs.label ? { label: attrs.label } : {}),
        ...(entry[2] !== undefined ? { content: entry[2] } : {}),
      });
    }
    lastEnd = m.index + m[0].length;
  }
  const prompt = refs.length > 0 ? text.slice(lastEnd).replace(/^\n+/, '') : text;
  return { refs, prompt };
}
