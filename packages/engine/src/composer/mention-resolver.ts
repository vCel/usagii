import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import {
  COMPOSER_TRIGGER_KINDS,
  type ComposerMentionKind,
  type ComposerTriggerPrefix,
  decodeComposerRefArg,
  type EnvelopePillInput,
  encodeComposerRefArg,
  type ParsedEnvelopeRef,
  parseUserTurnEnvelope,
  RESOLVED_PILL_CONTENT_MAX_CHARS,
  type ResolvedAttachmentPill,
  type SlashCommandDef,
  scanComposerTriggers,
  serializeUserTurnEnvelope,
  threadRef,
  threadSlug,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';
import type { AstWorkingSetLedger } from '../context/ast-ledger';
import type { HandoffCompiler } from '../context/handoff-compiler';
import { TokenCounter } from '../context/tokenizer';
import { maskSecretsWithPlaceholders, redactSensitiveText } from '../preview/trace-redaction';
import type { AggregatedSkill } from '../skills/skill-aggregator';

export { threadRef, threadSlug };

/** One picker row offered for a trigger query. */
export interface ComposerCandidate {
  readonly prefix: ComposerTriggerPrefix;
  readonly kind: ComposerMentionKind;
  /** Canonical token inserted on pick, e.g. `!file:src/a.ts`; ends with `:` for a two-step scope. */
  readonly ref: string;
  readonly label: string;
  readonly detail?: string;
  /** True for a scope row (`!file:`) whose pick opens the second step instead of inserting a pill. */
  readonly scope?: boolean;
  /** Listed but not pickable (no provider bound yet). */
  readonly disabled?: boolean;
}

/**
 * How a source is addressed:
 * - `named`: the query is the item name (`@explore`, `$skill`, `#thread`).
 * - `scoped`: two-step colon picker (`!file:<path>`, `#docs:<name>`, `!commit:<sha>`).
 * - `single`: one fixed item (`!diff`, `!staged`, `!errors`, `!terminal`).
 */
export type ComposerSourceMode = 'named' | 'scoped' | 'single';

/** What a source returns for a ref. `content` is raw: the resolver masks, counts and caps it. */
export interface ComposerSourceResolution {
  readonly label: string;
  readonly content?: string;
}

/** A provider bound to one `(prefix, kind)`; the resolver owns masking, token counts and caps. */
export interface ComposerContextSource {
  readonly prefix: ComposerTriggerPrefix;
  readonly kind: ComposerMentionKind;
  readonly mode: ComposerSourceMode;
  readonly label: string;
  /** Run outbound text through the deterministic `{{API_KEY_<hash>}}` masker. */
  readonly maskSecrets?: boolean;
  /** Per-source token cap applied after masking (e.g. `< 400` for `#thread`). */
  readonly maxTokens?: number;
  search(query: string): Promise<readonly ComposerCandidate[]> | readonly ComposerCandidate[];
  /** `name` is the item name (`named`), the colon argument (`scoped`) or the kind (`single`). */
  resolve(name: string): Promise<ComposerSourceResolution | null> | ComposerSourceResolution | null;
}

/** Kind-level availability for the picker's first step (`!` → `file`, `diff`, …). */
export interface ComposerKindStatus {
  readonly prefix: ComposerTriggerPrefix;
  readonly kind: ComposerMentionKind;
  readonly available: boolean;
  readonly mode?: ComposerSourceMode;
  readonly label?: string;
}

const SEARCH_LIMIT = 50;

/** Kinds whose content is always masked, whoever supplied it (engine source or client pill). */
const ALWAYS_MASKED_KINDS: ReadonlySet<string> = new Set(['file', 'terminal']);

function fuzzyScore(label: string, query: string): number {
  if (!query) return 1;
  const l = label.toLowerCase();
  const q = query.toLowerCase();
  if (l === q) return 4;
  if (l.startsWith(q)) return 3;
  if (l.includes(q)) return 2;
  let i = 0;
  for (const ch of l) if (ch === q[i]) i += 1;
  return i === q.length ? 1 : 0;
}

/** Ranks `items` by a fuzzy match of `labelOf(item)` against `query`. */
export function rankByQuery<T>(
  items: readonly T[],
  query: string,
  labelOf: (item: T) => string,
  limit = SEARCH_LIMIT,
): T[] {
  return items
    .map((item) => ({ item, score: fuzzyScore(labelOf(item), query) }))
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((e) => e.item);
}

/**
 * @primitive ComposerMentionResolver
 * @invariants
 * - Fast in-memory index of pluggable `ComposerContextSource`s keyed by `(prefix, kind)` across the
 *   five trigger prefixes; workspace and runtime context (`file`, `symbol`, `diff`, `terminal`,
 *   `errors`, …) is registered exclusively under `!`, agents and execution targets under `@`.
 * - Every resolution is token-counted with `gpt-tokenizer` (`TokenCounter`), capped at
 *   `RESOLVED_PILL_CONTENT_MAX_CHARS` and the source's `maxTokens`, and, for sources that opt in
 *   (`!file`, `!terminal`), secret-masked with the zero-dependency `{{API_KEY_<hash>}}` masker
 *   before it can leave the engine. Findings land in `secretlintWarnings` (never the secret).
 * - Resolved context is serialized ONLY into the user turn envelope (`expandUserTurnEnvelope`);
 *   the frozen static system prefix is never touched.
 * - Kinds with no bound provider (`#docs`, `#mcp`, `!runtime`, `!browser`, …) are reported as
 *   unavailable so the UI lists them as disabled hints instead of failing on pick.
 * - `!diff` / `!staged` / `!commit` / `!branch` bind through `DiffProvider` and `/rewind` through
 *   `CheckpointProvider`, so both snap onto `CheckpointManager` without composer changes.
 * @consumers `DurableChatService` (future `composer.*` frames), UI `<ComposerTriggerPopover />` via
 *   the IPC bridge, `packages/engine/test/composer-grammar-queue.test.ts`
 */
export class ComposerMentionResolver {
  private readonly sources = new Map<string, ComposerContextSource>();
  private readonly tokenCounter: TokenCounter;
  private commands: readonly SlashCommandDef[] = [];

  constructor(options: { readonly tokenCounter?: TokenCounter } = {}) {
    this.tokenCounter = options.tokenCounter ?? new TokenCounter();
  }

  private key(prefix: ComposerTriggerPrefix, kind: string): string {
    return `${prefix}${kind}`;
  }

  /** Binds a source; re-binding the same `(prefix, kind)` replaces it. Returns a disposer. */
  register(source: ComposerContextSource): () => void {
    const allowed = COMPOSER_TRIGGER_KINDS[source.prefix] as readonly string[];
    if (!allowed.includes(source.kind)) {
      throw new Error(`kind '${source.kind}' is not valid for prefix '${source.prefix}'`);
    }
    const key = this.key(source.prefix, source.kind);
    this.sources.set(key, source);
    return () => {
      if (this.sources.get(key) === source) this.sources.delete(key);
    };
  }

  /** Replaces the `/` command index (built-ins + `loadSlashCommands` + spawn roles). */
  setCommands(commands: readonly SlashCommandDef[]): void {
    this.commands = [...commands];
  }

  listCommands(): readonly SlashCommandDef[] {
    return this.commands;
  }

  /** Looks up a command by token (`review:pr`), for `$ARGUMENTS` expansion. */
  getCommand(name: string): SlashCommandDef | undefined {
    return this.commands.find((c) => c.name === name);
  }

  /** Every kind of every prefix with its availability (drives disabled hints & `⊕` tabs). */
  listKinds(prefix?: ComposerTriggerPrefix): readonly ComposerKindStatus[] {
    const prefixes = prefix
      ? [prefix]
      : (Object.keys(COMPOSER_TRIGGER_KINDS) as ComposerTriggerPrefix[]);
    const out: ComposerKindStatus[] = [];
    for (const p of prefixes) {
      for (const kind of COMPOSER_TRIGGER_KINDS[p]) {
        const source = this.sources.get(this.key(p, kind));
        out.push({
          prefix: p,
          kind: kind as ComposerMentionKind,
          available: Boolean(source) || (p === '/' && this.commands.length > 0),
          ...(source ? { mode: source.mode, label: source.label } : {}),
        });
      }
    }
    return out;
  }

  private sourcesFor(prefix: ComposerTriggerPrefix): ComposerContextSource[] {
    return [...this.sources.values()].filter((s) => s.prefix === prefix);
  }

  /** Picker rows for `prefix` + typed `query` (`fi`, `file:src/`, `explore`). */
  async search(
    prefix: ComposerTriggerPrefix,
    query: string,
    limit = SEARCH_LIMIT,
  ): Promise<readonly ComposerCandidate[]> {
    if (prefix === '/') {
      return rankByQuery(this.commands, query, (c) => c.name, limit).map((c) => ({
        prefix: '/',
        kind: c.source === 'workflow' ? 'workflow' : c.source === 'spawn' ? 'spawn' : 'command',
        ref: `/${c.name}`,
        label: c.name,
        ...(c.description ? { detail: c.description } : {}),
      }));
    }
    const colon = query.indexOf(':');
    if (colon >= 0) {
      // Second step of a scoped picker: `!file:src/a` → file source, argument `src/a`.
      const kind = query.slice(0, colon);
      const source = this.sources.get(this.key(prefix, kind));
      if (!source || source.mode !== 'scoped') return [];
      return (await source.search(query.slice(colon + 1))).slice(0, limit);
    }
    const rows: ComposerCandidate[] = [];
    // Kind rows (step one): `!fi` → `!file:` scope row; `!di` → `!diff` single row.
    for (const status of this.listKinds(prefix)) {
      const source = this.sources.get(this.key(prefix, status.kind));
      if (source?.mode === 'named') continue;
      if (!source && (prefix === '@' || prefix === '$')) continue;
      if (fuzzyScore(status.kind, query) === 0) continue;
      const scoped = source ? source.mode === 'scoped' : ['#', '!'].includes(prefix);
      rows.push({
        prefix,
        kind: status.kind,
        ref: `${prefix}${status.kind}${scoped ? ':' : ''}`,
        label: status.kind,
        ...(source ? { detail: source.label } : {}),
        ...(scoped ? { scope: true } : {}),
        ...(source ? {} : { disabled: true }),
      });
    }
    // Named items (`@explore`, `$skill`, `#thread`) ranked directly by the query.
    const named = await Promise.all(
      this.sourcesFor(prefix)
        .filter((s) => s.mode === 'named')
        .map(async (s) => s.search(query)),
    );
    rows.push(...named.flat());
    return rankByQuery(rows, query, (r) => r.label, limit);
  }

  private findSource(
    prefix: ComposerTriggerPrefix,
    name: string,
    arg: string | undefined,
    kind: string | undefined,
  ): { readonly source: ComposerContextSource; readonly lookup: string }[] {
    const direct = this.sources.get(this.key(prefix, name));
    // `#thread:<id>`: a named source addressed by its kind plus a stable id.
    const viaKind = direct && (direct.mode === 'scoped' || direct.mode === 'named');
    if (viaKind && arg !== undefined && (kind === undefined || kind === direct.kind)) {
      return [{ source: direct, lookup: decodeComposerRefArg(arg) }];
    }
    if (direct?.mode === 'single' && arg === undefined && (kind === undefined || kind === name)) {
      return [{ source: direct, lookup: name }];
    }
    if (arg !== undefined) return [];
    if (kind !== undefined) {
      // A declared kind never falls back to another kind's source (`#billing` the project must
      // not resolve to a `#billing` thread).
      const declared = this.sources.get(this.key(prefix, kind));
      return declared?.mode === 'named' ? [{ source: declared, lookup: name }] : [];
    }
    return this.sourcesFor(prefix)
      .filter((s) => s.mode === 'named')
      .map((source) => ({ source, lookup: name }));
  }

  /**
   * Resolves one raw token (`!file:src/a.ts`, `#thread:<id>`, `@explore`) into a pill with masked,
   * capped content and a `gpt-tokenizer` count. Scoped arguments are percent-decoded
   * (`encodeComposerRefArg`). With `kind`, only that kind's source is consulted. `null` when no
   * source recognizes it.
   */
  async resolve(raw: string, kind?: string): Promise<ResolvedAttachmentPill | null> {
    const match = scanComposerTriggers(raw.trim())[0];
    if (!match || match.start !== 0 || match.prefix === '/') return null;
    for (const { source, lookup } of this.findSource(match.prefix, match.name, match.arg, kind)) {
      const result = await source.resolve(lookup);
      if (!result) continue;
      return this.finalize(source, match.raw, result);
    }
    return null;
  }

  private finalize(
    source: ComposerContextSource,
    ref: string,
    result: ComposerSourceResolution,
  ): ResolvedAttachmentPill {
    let content = result.content;
    let truncated = false;
    let warnings: ResolvedAttachmentPill['secretlintWarnings'] = [];
    if (content !== undefined) {
      if (source.maskSecrets) {
        const masked = maskSecretsWithPlaceholders(content);
        content = masked.text;
        warnings = masked.findings.slice(0, 256);
      }
      if (content.length > RESOLVED_PILL_CONTENT_MAX_CHARS) {
        content = content.slice(0, RESOLVED_PILL_CONTENT_MAX_CHARS - 32);
        truncated = true;
      }
      if (source.maxTokens !== undefined) {
        const capped = this.capTokens(content, source.maxTokens);
        truncated ||= capped !== content;
        content = capped;
      }
      if (truncated) content = `${content}\n[… truncated]`;
      if (source.maxTokens !== undefined && truncated) {
        content = this.capTokens(content, source.maxTokens);
      }
    }
    return {
      id: `${source.prefix}${source.kind}:${ref}`.slice(0, 256),
      prefix: source.prefix,
      kind: source.kind,
      ref,
      label: result.label.slice(0, 256) || ref,
      tokenCount: content ? this.tokenCounter.countTokens(content) : 0,
      secretlintWarnings: warnings,
      ...(content !== undefined ? { content } : {}),
      ...(truncated ? { truncated: true } : {}),
    };
  }

  private capTokens(text: string, maxTokens: number): string {
    if (this.tokenCounter.countTokens(text) <= maxTokens) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (this.tokenCounter.countTokens(text.slice(0, mid)) <= maxTokens) lo = mid;
      else hi = mid - 1;
    }
    return text.slice(0, lo);
  }

  /**
   * Expands bare `<context ref=…/>` entries of a user turn envelope into resolved, masked,
   * token-counted content. Entries that already carry content are kept (masked for masked kinds,
   * capped to the source's `maxTokens`); unresolvable refs, and refs whose source throws, stay bare.
   * With `maxBytes`, attachment content is trimmed so the whole turn fits that UTF-8 budget (the
   * turn store's prompt limit). Returns the rewritten *user turn* text plus the resolved pills.
   */
  async expandUserTurnEnvelope(
    text: string,
    options: { readonly maxBytes?: number } = {},
  ): Promise<{
    readonly text: string;
    readonly pills: readonly ResolvedAttachmentPill[];
  }> {
    const parsed = parseUserTurnEnvelope(text);
    if (parsed.refs.length === 0) return { text, pills: [] };
    const pills: ResolvedAttachmentPill[] = [];
    const inputs: EnvelopePillInput[] = [];
    for (const ref of parsed.refs) {
      const prefix = ref.ref[0] as ComposerTriggerPrefix;
      if (ref.content !== undefined) {
        // Client-supplied content never bypasses the outbound masker for masked kinds, nor the
        // source's token cap (a pre-filled `#thread` entry stays `< 400` tokens).
        const source = this.sources.get(this.key(prefix, ref.kind));
        const mask = ALWAYS_MASKED_KINDS.has(ref.kind) || source?.maskSecrets === true;
        let content = mask ? maskSecretsWithPlaceholders(ref.content).text : ref.content;
        if (
          source?.maxTokens !== undefined &&
          this.tokenCounter.countTokens(content) > source.maxTokens
        ) {
          const capped = `${this.capTokens(content, source.maxTokens)}\n[… truncated]`;
          content = this.capTokens(capped, source.maxTokens);
        }
        inputs.push({
          ...this.inputFromParsed(ref, prefix),
          content,
          tokenCount: this.tokenCounter.countTokens(content),
        });
        continue;
      }
      const resolved = await this.resolve(ref.ref, ref.kind).catch(() => null);
      if (resolved) {
        pills.push(resolved);
        inputs.push({
          prefix: resolved.prefix,
          kind: resolved.kind,
          ref: resolved.ref,
          label: resolved.label,
          tokenCount: resolved.tokenCount,
          ...(resolved.content !== undefined ? { content: resolved.content } : {}),
        });
      } else {
        inputs.push(this.inputFromParsed(ref, prefix));
      }
    }
    const fitted =
      options.maxBytes === undefined
        ? inputs
        : fitEnvelopeToBytes(parsed.prompt, inputs, options.maxBytes, (t) =>
            this.tokenCounter.countTokens(t),
          );
    return { text: serializeUserTurnEnvelope({ prompt: parsed.prompt, pills: fitted }), pills };
  }

  private inputFromParsed(
    ref: ParsedEnvelopeRef,
    prefix: ComposerTriggerPrefix,
  ): EnvelopePillInput {
    return {
      prefix,
      kind: ref.kind as ComposerMentionKind,
      ref: ref.ref,
      ...(ref.label ? { label: ref.label } : {}),
      ...(ref.content !== undefined ? { content: ref.content } : {}),
    };
  }
}

const TRIMMED_MARKER = '\n[… trimmed to fit the prompt limit]';

function utf8Bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** Cuts `text` to at most `maxBytes` UTF-8 bytes on a character boundary. */
function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return '';
  if (utf8Bytes(text) <= maxBytes) return text;
  return Buffer.from(text, 'utf8')
    .subarray(0, maxBytes)
    .toString('utf8')
    .replace(/\uFFFD+$/, '');
}

/**
 * Trims attachment content, largest entry first, until the serialized envelope fits `maxBytes`.
 * Entries that cannot keep any content become bare refs; the prompt itself is never cut.
 */
function fitEnvelopeToBytes(
  prompt: string,
  inputs: readonly EnvelopePillInput[],
  maxBytes: number,
  countTokens?: (text: string) => number,
): EnvelopePillInput[] {
  const out = [...inputs];
  const size = (): number => utf8Bytes(serializeUserTurnEnvelope({ prompt, pills: out }));
  for (let guard = 0; guard < out.length * 2 + 2; guard += 1) {
    const overflow = size() - maxBytes;
    if (overflow <= 0) break;
    let largest = -1;
    for (let i = 0; i < out.length; i += 1) {
      const c = out[i]?.content;
      if (c !== undefined && (largest < 0 || c.length > (out[largest]?.content?.length ?? 0))) {
        largest = i;
      }
    }
    const entry = largest >= 0 ? out[largest] : undefined;
    if (!entry || entry.content === undefined) break;
    const keep = utf8Bytes(entry.content) - overflow - utf8Bytes(TRIMMED_MARKER) - 16;
    if (keep <= 0) {
      const { content: _content, tokenCount: _tokens, ...bare } = entry;
      out[largest] = bare;
      continue;
    }
    const content = `${truncateUtf8(entry.content, keep)}${TRIMMED_MARKER}`;
    out[largest] = {
      ...entry,
      content,
      ...(countTokens ? { tokenCount: countTokens(content) } : {}),
    };
  }
  return out;
}

/**
 * Masks the content of always-masked kinds (`!file`, `!terminal`) in a user turn envelope without
 * resolving anything: the fallback when expansion cannot run, so client-supplied content never
 * reaches persistence or a harness unmasked. Optionally fits `maxBytes` like expansion does.
 */
export function sanitizeUserTurnEnvelope(
  text: string,
  options: { readonly maxBytes?: number } = {},
): string {
  const parsed = parseUserTurnEnvelope(text);
  if (parsed.refs.length === 0) return text;
  const inputs: EnvelopePillInput[] = parsed.refs.map((ref) => {
    const content =
      ref.content !== undefined && ALWAYS_MASKED_KINDS.has(ref.kind)
        ? maskSecretsWithPlaceholders(ref.content).text
        : ref.content;
    return {
      prefix: ref.ref[0] as ComposerTriggerPrefix,
      kind: ref.kind as ComposerMentionKind,
      ref: ref.ref,
      ...(ref.label ? { label: ref.label } : {}),
      ...(content !== undefined ? { content } : {}),
    };
  });
  const fitted =
    options.maxBytes === undefined
      ? inputs
      : fitEnvelopeToBytes(parsed.prompt, inputs, options.maxBytes);
  return serializeUserTurnEnvelope({ prompt: parsed.prompt, pills: fitted });
}

// ---------------------------------------------------------------------------------------------
// Provider ports (bound by `CheckpointManager` / workspace services on merge)
// ---------------------------------------------------------------------------------------------

/** Git context provider: `!diff`, `!staged`, `!commit:<sha>`, `!branch:<name>`. */
export interface DiffProvider {
  workingDiff(): Promise<string>;
  stagedDiff(): Promise<string>;
  commit?(sha: string): Promise<string | null>;
  branchDiff?(name: string): Promise<string | null>;
  listCommits?(query: string): Promise<readonly { sha: string; subject: string }[]>;
  listBranches?(query: string): Promise<readonly string[]>;
}

/** `/rewind` binding: implemented by `CheckpointManager` (today `TurnCheckpointStore`). */
export interface CheckpointProvider {
  listRewindableTurns(threadId: string): Promise<readonly string[]>;
  rewind(threadId: string, turnId: string): Promise<{ readonly rewound: boolean }>;
}

// ---------------------------------------------------------------------------------------------
// Built-in sources
// ---------------------------------------------------------------------------------------------

/** `$skill-name` from `SkillAggregator` (`~/.usagii/skills` + repo skill dirs). */
export function createSkillSource(skills: () => readonly AggregatedSkill[]): ComposerContextSource {
  return {
    prefix: '$',
    kind: 'skill',
    mode: 'named',
    label: 'Skills',
    search: (query) =>
      rankByQuery(skills(), query, (s) => s.name).map((s) => ({
        prefix: '$',
        kind: 'skill',
        ref: `$${s.name}`,
        label: s.name,
        detail: s.description,
      })),
    resolve: (name) => {
      const skill = skills().find((s) => s.name === name);
      return skill ? { label: skill.name, content: skill.content } : null;
    },
  };
}

/** Generic `named` source over a static or live list (agents, harness overrides, snippets, rules, projects). */
export function createListSource<T>(input: {
  readonly prefix: ComposerTriggerPrefix;
  readonly kind: ComposerMentionKind;
  readonly label: string;
  readonly items: () => readonly T[];
  readonly nameOf: (item: T) => string;
  readonly detailOf?: (item: T) => string | undefined;
  readonly contentOf?: (item: T) => string | undefined;
}): ComposerContextSource {
  return {
    prefix: input.prefix,
    kind: input.kind,
    mode: 'named',
    label: input.label,
    search: (query) =>
      rankByQuery(input.items(), query, input.nameOf).map((item) => {
        const detail = input.detailOf?.(item);
        return {
          prefix: input.prefix,
          kind: input.kind,
          ref: `${input.prefix}${input.nameOf(item)}`,
          label: input.nameOf(item),
          ...(detail ? { detail } : {}),
        };
      }),
    resolve: (name) => {
      const item = input.items().find((i) => input.nameOf(i) === name);
      if (item === undefined) return null;
      const content = input.contentOf?.(item);
      return { label: name, ...(content !== undefined ? { content } : {}) };
    },
  };
}

/** `#thread-name` cross-thread teleport: a `< 400`-token `HandoffCompiler` slice from `bun:sqlite`. */
export function createThreadSource(input: {
  readonly listThreads: () => readonly { readonly threadId: string; readonly title: string }[];
  readonly readThreadRows: (threadId: string) => Promise<readonly HandoffSourceRow[]>;
  readonly handoffCompiler: Pick<HandoffCompiler, 'compileThreadSlice'>;
}): ComposerContextSource {
  const slugOf = (t: { threadId: string; title: string }) => threadSlug(t.title);
  return {
    prefix: '#',
    kind: 'thread',
    mode: 'named',
    label: 'Threads',
    maxTokens: 399,
    search: (query) =>
      rankByQuery(input.listThreads(), query, slugOf).map((t) => ({
        prefix: '#',
        kind: 'thread',
        // The stable id disambiguates equal slugs ("Build Notes" / "Build notes").
        ref: threadRef(t.threadId),
        label: slugOf(t),
        detail: t.title,
      })),
    resolve: async (name) => {
      const threads = input.listThreads();
      // An exact id (`#thread:<id>`) wins; a typed `#slug` takes the first matching title.
      const thread =
        threads.find((t) => t.threadId === name) ?? threads.find((t) => slugOf(t) === name);
      if (!thread) return null;
      const rows = await input.readThreadRows(thread.threadId);
      const slice = input.handoffCompiler.compileThreadSlice({
        threadId: thread.threadId,
        title: thread.title,
        rows,
      });
      return { label: redactSensitiveText(thread.title), content: slice.text };
    },
  };
}

/** Realpath containment: `rel` must stay inside `root` (no `..`, no symlink escape). */
function containedPath(root: string, rel: string): string | null {
  if (!rel || rel.includes('\0')) return null;
  try {
    const realRoot = realpathSync(root);
    const real = realpathSync(join(realRoot, rel));
    return real === realRoot || real.startsWith(realRoot + sep) ? real : null;
  } catch {
    return null;
  }
}

const DEFAULT_FILE_MAX_BYTES = 256 * 1024;

/** Lists repo files with ripgrep (`rg --files`, honours `.gitignore`); falls back to a bounded walk. */
export async function listWorkspaceFiles(root: string, limit = 5_000): Promise<string[]> {
  const rg = Bun.which('rg');
  if (rg) {
    try {
      const proc = Bun.spawn([rg, '--no-config', '--files', '--sort', 'path'], {
        cwd: root,
        stdout: 'pipe',
        stderr: 'ignore',
      });
      const text = await new Response(proc.stdout).text();
      await proc.exited;
      return text.split('\n').filter(Boolean).slice(0, limit);
    } catch {
      // fall through to the walk
    }
  }
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || out.length >= limit) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries.sort()) {
      if (name.startsWith('.') || name === 'node_modules') continue;
      const full = join(dir, name);
      try {
        // lstat: never follow a symlink out of the worktree (directory or file).
        const st = lstatSync(full);
        if (st.isDirectory()) walk(full, depth + 1);
        else if (st.isFile()) out.push(relative(root, full).split(sep).join('/'));
      } catch {
        // unreadable entry
      }
      if (out.length >= limit) return;
    }
  };
  walk(root, 0);
  return out;
}

/** Reads at most `max` bytes of a regular file (never the whole file); `null` if not a file. */
function readFileHead(
  path: string,
  max: number,
): { readonly text: string; readonly size: number } | null {
  const fd = openSync(path, 'r');
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return null;
    const buf = Buffer.alloc(Math.min(max, st.size));
    let read = 0;
    while (read < buf.length) {
      const n = readSync(fd, buf, read, buf.length - read, read);
      if (n <= 0) break;
      read += n;
    }
    return { text: buf.subarray(0, read).toString('utf8'), size: st.size };
  } finally {
    closeSync(fd);
  }
}

/** `!file:<path>`: ripgrep-indexed, realpath-contained, size-bounded, secret-masked. */
export function createFileSource(input: {
  readonly root: string;
  readonly listFiles?: (root: string) => Promise<readonly string[]>;
  readonly maxFileBytes?: number;
}): ComposerContextSource {
  let cache: { at: number; files: readonly string[] } | null = null;
  const files = async (): Promise<readonly string[]> => {
    if (cache && Date.now() - cache.at < 5_000) return cache.files;
    const list = await (input.listFiles ?? listWorkspaceFiles)(input.root);
    cache = { at: Date.now(), files: list };
    return list;
  };
  return {
    prefix: '!',
    kind: 'file',
    mode: 'scoped',
    label: 'Files',
    maskSecrets: true,
    search: async (query) =>
      rankByQuery(await files(), query, (f) => f).map((f) => ({
        prefix: '!',
        kind: 'file',
        ref: `!file:${encodeComposerRefArg(f)}`,
        label: f,
      })),
    resolve: (rel) => {
      const real = containedPath(input.root, rel);
      if (!real) return null;
      try {
        const max = input.maxFileBytes ?? DEFAULT_FILE_MAX_BYTES;
        const read = readFileHead(real, max);
        if (!read) return null;
        const { text, size } = read;
        if (text.includes('\0')) return { label: rel, content: '[binary file omitted]' };
        return {
          label: rel,
          content: size > max ? `${text}\n[… ${size - max} bytes omitted]` : text,
        };
      } catch {
        return null;
      }
    },
  };
}

/** `!folder:<path>`: a bounded name-only tree listing of a contained directory. */
export function createFolderSource(input: {
  readonly root: string;
  readonly listFiles?: (root: string) => Promise<readonly string[]>;
}): ComposerContextSource {
  const folders = async (): Promise<string[]> => {
    const list = await (input.listFiles ?? listWorkspaceFiles)(input.root);
    const set = new Set<string>();
    for (const f of list) {
      const parts = f.split('/');
      for (let i = 1; i < parts.length; i += 1) set.add(parts.slice(0, i).join('/'));
    }
    return [...set].sort();
  };
  return {
    prefix: '!',
    kind: 'folder',
    mode: 'scoped',
    label: 'Folders',
    search: async (query) =>
      rankByQuery(await folders(), query, (f) => f).map((f) => ({
        prefix: '!',
        kind: 'folder',
        ref: `!folder:${encodeComposerRefArg(f)}`,
        label: `${f}/`,
      })),
    resolve: async (rel) => {
      if (!containedPath(input.root, rel)) return null;
      const list = await (input.listFiles ?? listWorkspaceFiles)(input.root);
      const prefix = `${rel.replace(/\/+$/, '')}/`;
      const inside = list.filter((f) => f.startsWith(prefix)).slice(0, 400);
      return { label: `${rel}/`, content: inside.join('\n') };
    },
  };
}

/** `!symbol:<name>` from the `web-tree-sitter`-backed `AstWorkingSetLedger` working set. */
export function createSymbolSource(input: {
  readonly ledger: Pick<AstWorkingSetLedger, 'listEntries'>;
  readonly threadId: () => string | null;
  readonly root: string;
}): ComposerContextSource {
  const symbols = () => {
    const tid = input.threadId();
    if (!tid) return [];
    return input.ledger.listEntries(tid, input.root);
  };
  return {
    prefix: '!',
    kind: 'symbol',
    mode: 'scoped',
    label: 'Symbols',
    search: (query) =>
      rankByQuery(symbols(), query, (s) => s.symbolName).map((s) => ({
        prefix: '!',
        kind: 'symbol',
        // File-qualified identity: two `parse` rows from different files stay distinct.
        ref: `!symbol:${encodeComposerRefArg(s.filePath)}#${encodeComposerRefArg(s.symbolName)}`,
        label: s.symbolName,
        detail: `${s.filePath}:${s.lineStart}`,
      })),
    resolve: (lookup) => {
      // `<path>#<name>` (decoded by the resolver; `#` inside a path arrives as a literal only
      // after decoding, so split on the last one). A bare `<name>` still resolves by name.
      const hash = lookup.lastIndexOf('#');
      const filePath = hash >= 0 ? lookup.slice(0, hash) : undefined;
      const name = hash >= 0 ? lookup.slice(hash + 1) : lookup;
      const sym = symbols().find(
        (s) => s.symbolName === name && (filePath === undefined || s.filePath === filePath),
      );
      if (!sym) return null;
      // Ledger paths are relative to the worktree root, not the engine's working directory.
      const abs = isAbsolute(sym.filePath) ? sym.filePath : join(input.root, sym.filePath);
      const real = containedPath(input.root, relative(input.root, abs));
      if (!real) return sym.signature ? { label: name, content: sym.signature } : null;
      try {
        const lines = readFileSync(real, 'utf8').split('\n');
        const body = lines.slice(Math.max(0, sym.lineStart - 1), sym.lineEnd).join('\n');
        return { label: name, content: `// ${sym.filePath}:${sym.lineStart}\n${body}` };
      } catch {
        return sym.signature ? { label: name, content: sym.signature } : null;
      }
    },
  };
}

/** Binds `!diff`, `!staged`, `!commit:<sha>` and `!branch:<name>` to a `DiffProvider`. */
export function createDiffSources(provider: DiffProvider): ComposerContextSource[] {
  const sources: ComposerContextSource[] = [
    createSingleSource({
      kind: 'diff',
      label: 'Working tree diff',
      read: () => provider.workingDiff(),
    }),
    createSingleSource({ kind: 'staged', label: 'Staged diff', read: () => provider.stagedDiff() }),
  ];
  const { commit, branchDiff } = provider;
  if (commit) {
    sources.push({
      prefix: '!',
      kind: 'commit',
      mode: 'scoped',
      label: 'Commits',
      search: async (query) =>
        ((await provider.listCommits?.(query)) ?? []).map((c) => ({
          prefix: '!',
          kind: 'commit',
          ref: `!commit:${c.sha}`,
          label: c.sha.slice(0, 12),
          detail: c.subject,
        })),
      resolve: async (sha) => {
        if (!/^[0-9a-f]{4,64}$/i.test(sha)) return null;
        const text = await commit.call(provider, sha);
        return text === null ? null : { label: sha.slice(0, 12), content: text };
      },
    });
  }
  if (branchDiff) {
    sources.push({
      prefix: '!',
      kind: 'branch',
      mode: 'scoped',
      label: 'Branches',
      search: async (query) =>
        ((await provider.listBranches?.(query)) ?? []).map((b) => ({
          prefix: '!',
          kind: 'branch',
          ref: `!branch:${b}`,
          label: b,
        })),
      resolve: async (name) => {
        if (!/^[\w./-]{1,200}$/.test(name) || name.includes('..')) return null;
        const text = await branchDiff.call(provider, name);
        return text === null ? null : { label: name, content: text };
      },
    });
  }
  return sources;
}

/** A fixed `!kind` item (`!errors`, `!terminal`, `!runtime`, `!checklist`, `!pinned`, …). */
export function createSingleSource(input: {
  readonly kind: ComposerMentionKind;
  readonly label: string;
  readonly read: () => Promise<string | null> | string | null;
  readonly maskSecrets?: boolean;
  readonly maxTokens?: number;
}): ComposerContextSource {
  return {
    prefix: '!',
    kind: input.kind,
    mode: 'single',
    label: input.label,
    ...(input.maskSecrets ? { maskSecrets: true } : {}),
    ...(input.maxTokens !== undefined ? { maxTokens: input.maxTokens } : {}),
    search: () => [
      {
        prefix: '!',
        kind: input.kind,
        ref: `!${input.kind}`,
        label: input.kind,
        detail: input.label,
      },
    ],
    resolve: async () => {
      const content = await input.read();
      return content === null ? null : { label: input.label, content };
    },
  };
}

/** `!terminal`: recent scrollback of the active terminal session, always secret-masked. */
export function createTerminalSource(read: () => Promise<string | null> | string | null) {
  return createSingleSource({
    kind: 'terminal',
    label: 'Terminal output',
    read,
    maskSecrets: true,
    maxTokens: 4_000,
  });
}
