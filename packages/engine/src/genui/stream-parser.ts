/**
 * @primitive Stateful per-turn Generative UI stream transformer (engine service).
 * @invariants Intercepts both fenced ` ```openui ` (OpenUI Lang parsed incrementally via
 * `@openuidev/lang-core`) and legacy ` ```spec ` JSONL blocks across arbitrary UTF-8/1-char chunk
 * splits with zero fence/DSL/JSONL leakage into prose; uses pinned `@json-render/core` deterministic
 * SpecStream compilation + local `@boundaryml/baml` SAP repair (`baml-sap.ts`, zero network/second LLM);
 * validates every legacy macro through shared `normalizeUiMacro` (stripping unknown props and
 * rejecting micro-primitives); strips raw HTML outside fenced code blocks and sandboxed SEP-1865
 * `ui://` descriptors. Every opened ` ```openui ` or ` ```spec ` block terminates with exactly one
 * `isComplete: true` frame, even when all of its content is unparseable.
 * @consumers DurableChatService, AcpAdapter, OpenRouterAdapter, FakeAdapter, genui tests.
 * @see https://json-render.dev/docs/api/core
 */
import { createSpecStreamCompiler, type SpecStreamLine } from '@json-render/core';
import {
  createStreamingParser,
  type StreamParser as OpenUiStreamParser,
} from '@openuidev/lang-core';
import {
  type JsonPatchOp,
  JsonPatchOpSchema,
  normalizeUiMacro,
  type UiCapabilityTier,
  type UiSpecPatch,
  UiSpecPatchSchema,
} from '@usagii/shared';
import { parseMacroSpec } from './baml-sap';
import { OPENUI_GENUI_JSON_SCHEMA } from './catalog-compiler';
import { normalizeMcpUiToolResult } from './mcp-ui-resource';

export interface GenerativeUiStreamTransformerOptions {
  readonly turnId: string;
  readonly sourceTier: UiCapabilityTier;
  readonly onProse: (text: string) => void;
  readonly onPatch: (patch: UiSpecPatch) => void;
}

const SPEC_FENCE_OPEN_RE = /^\s*```spec\s*$/;
const OPENUI_FENCE_OPEN_RE = /^\s*```(?:openui|openui-lang)\s*$/;
const CODE_FENCE_OPEN_RE = /^\s*```/;
const FENCE_CLOSE_RE = /^\s*```\s*$/;
const ELEMENT_PATH_RE = /^\/elements\/([^/]+)$/;

/** `\s[^<>]*` (not `\s+[^<>]*`): same language, but no overlapping quantifiers to backtrack. */
const RAW_HTML_TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s[^<>]*)?\/?>/g;

/** Full strip passes before the linear fallback. */
const MAX_STRIP_PASSES = 3;
/** Consumes each whole run, including runs that do not precede a tag starter. */
const TAG_OPENER_RUN_RE = /<+([A-Za-z/!?])?/g;

function stripDangerousBlocks(text: string): string {
  const opening = /<(?:script|style|iframe|object|embed)\b/gi;
  const closingByName = new Map<string, RegExp | null>();
  const kept: string[] = [];
  let cursor = 0;
  for (let match = opening.exec(text); match; match = opening.exec(text)) {
    const end = text.indexOf('>', opening.lastIndex);
    if (end === -1) break;

    const name = match[0].slice(1).toLowerCase();
    let closing = closingByName.get(name);
    if (closing === undefined) {
      closing = new RegExp(`</${name}\\s*>`, 'gi');
      closingByName.set(name, closing);
    }
    kept.push(text.slice(cursor, match.index));
    cursor = end + 1;
    if (closing) {
      closing.lastIndex = cursor;
      if (closing.test(text)) {
        // Successful searches consume the inspected range.
        cursor = closing.lastIndex;
      } else {
        // At most one unsuccessful suffix scan per name in this pass.
        closingByName.set(name, null);
      }
    }
    opening.lastIndex = cursor;
  }
  kept.push(text.slice(cursor));
  return kept.join('');
}

/**
 * Removes dangerous blocks and raw tags in bounded, linear work. A single pass is bypassable:
 * removing an inner tag can join its neighbours into a new one (`<scr<b>ipt>` -> `<script>`).
 * Up to `MAX_STRIP_PASSES` passes remove well-formed nesting (text that stabilises within them
 * gets exactly the fixpoint result); if it is still changing after the last pass, every remaining
 * run of `<` that precedes a tag-start character is dropped. Removing only `<` characters cannot create a
 * new `<`, and dropping the whole run means no surviving `<` precedes a tag-start character, so
 * the result never contains a tag opener however deeply the input nests, without rescanning the
 * text once per removed tag.
 */
function stripHtmlFromPlainSegment(segment: string): string {
  let current = segment;
  for (let pass = 0; pass < MAX_STRIP_PASSES; pass += 1) {
    const next = stripDangerousBlocks(current).replace(RAW_HTML_TAG_RE, '');
    // Stable: no complete tag remains, and plain prose such as `a<b` is left untouched.
    if (next === current) return next;
    current = next;
  }
  // Nesting deeper than the pass budget: drop tag-opening `<` runs so no tag can survive.
  return current.replace(TAG_OPENER_RUN_RE, (run, starter: string | undefined) => starter ?? run);
}

/** Strips raw HTML tags outside inline backtick code spans while preserving prose and code. */
function stripRawHtmlOutsideInlineCode(text: string): string {
  if (!text.includes('<')) return text;
  let out = '';
  let idx = 0;
  while (idx < text.length) {
    const tick = text.indexOf('`', idx);
    if (tick === -1) {
      out += stripHtmlFromPlainSegment(text.slice(idx));
      break;
    }
    if (tick > idx) {
      out += stripHtmlFromPlainSegment(text.slice(idx, tick));
    }
    let ticks = 1;
    while (text[tick + ticks] === '`') ticks += 1;
    const delim = '`'.repeat(ticks);
    const close = text.indexOf(delim, tick + ticks);
    if (close === -1) {
      out += text.slice(tick);
      break;
    }
    out += text.slice(tick, close + ticks);
    idx = close + ticks;
  }
  return out;
}

function sanitizePatchOp(raw: unknown): JsonPatchOp | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const candidate = raw as Record<string, unknown>;
  const op = candidate.op;
  const path = candidate.path;
  if (typeof op !== 'string' || typeof path !== 'string') return null;

  if (op === 'add' || op === 'replace') {
    if (ELEMENT_PATH_RE.test(path)) {
      try {
        const normalized = normalizeUiMacro(candidate.value);
        const parsed = JsonPatchOpSchema.safeParse({ op, path, value: normalized });
        return parsed.success ? parsed.data : null;
      } catch {
        return null;
      }
    }
    if (path === '/elements') {
      if (
        typeof candidate.value !== 'object' ||
        candidate.value === null ||
        Array.isArray(candidate.value)
      ) {
        return null;
      }
      const cleaned: Record<string, unknown> = {};
      for (const [key, val] of Object.entries(candidate.value as Record<string, unknown>)) {
        try {
          cleaned[key] = normalizeUiMacro(val);
        } catch {
          // Reject micro-primitives or malformed elements cleanly.
        }
      }
      if (Object.keys(cleaned).length === 0) return null;
      const parsed = JsonPatchOpSchema.safeParse({ op, path, value: cleaned });
      return parsed.success ? parsed.data : null;
    }
    if (path === '/root') {
      if (typeof candidate.value !== 'string' || candidate.value.trim().length === 0) {
        return null;
      }
      const parsed = JsonPatchOpSchema.safeParse({ op, path, value: candidate.value });
      return parsed.success ? parsed.data : null;
    }
    if (path.startsWith('/state/')) {
      const parsed = JsonPatchOpSchema.safeParse({ op, path, value: candidate.value });
      return parsed.success ? parsed.data : null;
    }
    // Reject arbitrary unknown paths or direct sub-prop bypasses that skip macro validation.
    return null;
  }

  const parsed = JsonPatchOpSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function toSpecStreamLine(op: JsonPatchOp): SpecStreamLine {
  if (op.op === 'add' || op.op === 'replace' || op.op === 'test') {
    return { op: op.op, path: op.path, value: op.value };
  }
  if (op.op === 'move' || op.op === 'copy') {
    return { op: op.op, path: op.path, from: op.from };
  }
  return { op: 'remove', path: op.path };
}

/**
 * Parses a single JSONL line inside a ```` ```spec ```` block into zero or more validated RFC 6902
 * patch operations. Falls back deterministically to local BAML SAP (`baml-sap.ts`) when raw JSON
 * has broken quotes, trailing commas, or unclosed braces.
 */
function parseAndSanitizeSpecLine(
  line: string,
  nextElementIndex: () => number,
): readonly JsonPatchOp[] {
  const trimmed = line.trim();
  if (!trimmed) return [];

  let parsedRaw: unknown;
  let jsonOk = false;
  try {
    parsedRaw = JSON.parse(trimmed);
    jsonOk = true;
  } catch {
    jsonOk = false;
  }

  if (jsonOk && typeof parsedRaw === 'object' && parsedRaw !== null && !Array.isArray(parsedRaw)) {
    const obj = parsedRaw as Record<string, unknown>;
    if (typeof obj.op === 'string') {
      const sanitized = sanitizePatchOp(obj);
      return sanitized ? [sanitized] : [];
    }
    if (typeof obj.type === 'string') {
      try {
        const macro = normalizeUiMacro(obj);
        const idx = nextElementIndex();
        const elementId = idx === 0 ? 'main' : `el-${idx}`;
        return [
          JsonPatchOpSchema.parse({ op: 'add', path: '/root', value: elementId }),
          JsonPatchOpSchema.parse({ op: 'add', path: `/elements/${elementId}`, value: macro }),
        ];
      } catch {
        return [];
      }
    }
    return [];
  }

  // Malformed JSONL line: deterministically repair via local BAML SAP (<10ms, zero network).
  try {
    const repaired = parseMacroSpec(trimmed);
    const macro = normalizeUiMacro(repaired);
    const idx = nextElementIndex();
    const elementId = idx === 0 ? 'main' : `el-${idx}`;
    return [
      JsonPatchOpSchema.parse({ op: 'add', path: '/root', value: elementId }),
      JsonPatchOpSchema.parse({ op: 'add', path: `/elements/${elementId}`, value: macro }),
    ];
  } catch {
    return [];
  }
}

export class GenerativeUiStreamTransformer {
  private readonly turnId: string;
  private readonly sourceTier: UiCapabilityTier;
  private readonly onProse: (text: string) => void;
  private readonly onPatch: (patch: UiSpecPatch) => void;

  private mode: 'prose' | 'code-fence' | 'spec-fence' | 'openui-fence' = 'prose';
  private lineBuffer = '';
  private blockCounter = 0;
  private activeBlockId: string | null = null;
  private activeElementCounter = 0;
  private activeCompiler = createSpecStreamCompiler<Record<string, unknown>>();
  private activeOpenUiParser: OpenUiStreamParser | null = null;
  private activeOpenUiSource = '';
  private activeOpenUiEmitted = false;
  private activeOpenUiOverflow = false;
  private hiddenHtmlTag: string | null = null;

  constructor(options: GenerativeUiStreamTransformerOptions) {
    this.turnId = options.turnId;
    this.sourceTier = options.sourceTier;
    this.onProse = options.onProse;
    this.onPatch = options.onPatch;
  }

  /** Feeds an arbitrary UTF-8 text chunk (including 1-char splits) through the state machine. */
  push(chunk: string): void {
    if (!chunk) return;
    this.lineBuffer += chunk;
    let nl = this.lineBuffer.indexOf('\n');
    while (nl !== -1) {
      const line = this.lineBuffer.slice(0, nl);
      this.lineBuffer = this.lineBuffer.slice(nl + 1);
      this.processLine(line, true);
      nl = this.lineBuffer.indexOf('\n');
    }
  }

  /** Flushes any buffered trailing prose or unterminated spec/openui block at turn end. */
  flush(): void {
    if (this.lineBuffer.length > 0) {
      const tail = this.lineBuffer;
      this.lineBuffer = '';
      this.processLine(tail, false);
    }
    if (this.mode === 'spec-fence') {
      this.closeSpecBlock();
    } else if (this.mode === 'openui-fence') {
      this.closeOpenUiBlock();
    }
    this.hiddenHtmlTag = null;
  }

  /**
   * Normalizes a `SEP-1865` MCP tool result carrying `_meta.ui.resourceUri` (`ui://...`) into a
   * sandboxed `ui_spec_patch` event routed through the same `onPatch` callback.
   */
  handleMcpToolResult(toolResult: unknown, blockId?: string): UiSpecPatch | null {
    const resolvedBlockId = blockId ?? `mcp-${this.turnId}-${++this.blockCounter}`;
    const event = normalizeMcpUiToolResult({
      turnId: this.turnId,
      blockId: resolvedBlockId,
      sourceTier: this.sourceTier,
      toolResult,
    });
    if (event) {
      this.onPatch(event);
    }
    return event;
  }

  private processLine(rawLine: string, hadNewline: boolean): void {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const suffix = hadNewline ? '\n' : '';

    if (this.mode === 'prose') {
      if (OPENUI_FENCE_OPEN_RE.test(line)) {
        this.openOpenUiBlock();
        return;
      }
      if (SPEC_FENCE_OPEN_RE.test(line)) {
        this.openSpecBlock();
        return;
      }
      if (CODE_FENCE_OPEN_RE.test(line)) {
        this.mode = 'code-fence';
        this.onProse(`${line}${suffix}`);
        return;
      }
      const cleaned = this.stripProseHtml(line);
      if (cleaned.length > 0 || suffix.length > 0) {
        this.onProse(`${cleaned}${suffix}`);
      }
      return;
    }

    if (this.mode === 'code-fence') {
      if (FENCE_CLOSE_RE.test(line)) {
        this.mode = 'prose';
      }
      this.onProse(`${line}${suffix}`);
      return;
    }

    if (this.mode === 'openui-fence') {
      if (FENCE_CLOSE_RE.test(line)) {
        this.closeOpenUiBlock();
        return;
      }
      if (!this.activeBlockId || this.activeOpenUiOverflow) return;
      if (this.activeOpenUiSource.length === 0 && line.trim().length === 0) return;

      const nextSource =
        this.activeOpenUiSource.length === 0 ? line : `${this.activeOpenUiSource}\n${line}`;
      const patchOpParsed = JsonPatchOpSchema.safeParse({
        op: this.activeOpenUiEmitted ? 'replace' : 'add',
        path: '/state/openuiSource',
        value: nextSource,
      });
      if (!patchOpParsed.success) {
        this.activeOpenUiOverflow = true;
        return;
      }
      const eventParsed = UiSpecPatchSchema.safeParse({
        type: 'ui_spec_patch',
        turnId: this.turnId,
        blockId: this.activeBlockId,
        sourceTier: this.sourceTier,
        patches: [patchOpParsed.data],
        isComplete: false,
      });
      if (!eventParsed.success) {
        this.activeOpenUiOverflow = true;
        return;
      }
      this.activeOpenUiSource = nextSource;
      this.activeOpenUiParser?.set(nextSource, false);
      this.activeOpenUiEmitted = true;
      this.onPatch(eventParsed.data);
      return;
    }

    // Inside ` ```spec ` fence.
    if (FENCE_CLOSE_RE.test(line)) {
      this.closeSpecBlock();
      return;
    }

    const ops = parseAndSanitizeSpecLine(line, () => {
      const current = this.activeElementCounter;
      this.activeElementCounter += 1;
      return current;
    });
    if (ops.length === 0 || !this.activeBlockId) return;

    for (const op of ops) {
      this.activeCompiler.push(`${JSON.stringify(toSpecStreamLine(op))}\n`);
    }
    const event = UiSpecPatchSchema.parse({
      type: 'ui_spec_patch',
      turnId: this.turnId,
      blockId: this.activeBlockId,
      sourceTier: this.sourceTier,
      patches: [...ops],
      isComplete: false,
    });
    this.onPatch(event);
  }

  private openOpenUiBlock(): void {
    this.mode = 'openui-fence';
    this.blockCounter += 1;
    this.activeBlockId = `genui-${this.turnId}-${this.blockCounter}`;
    this.activeOpenUiSource = '';
    this.activeOpenUiEmitted = false;
    this.activeOpenUiOverflow = false;
    this.activeOpenUiParser = createStreamingParser(structuredClone(OPENUI_GENUI_JSON_SCHEMA));
  }

  private closeOpenUiBlock(): void {
    this.activeOpenUiParser?.getResult(true);
    if (this.activeBlockId) {
      const event = UiSpecPatchSchema.parse({
        type: 'ui_spec_patch',
        turnId: this.turnId,
        blockId: this.activeBlockId,
        sourceTier: this.sourceTier,
        patches: [],
        isComplete: true,
      });
      this.onPatch(event);
    }
    this.mode = 'prose';
    this.activeBlockId = null;
    this.activeOpenUiSource = '';
    this.activeOpenUiEmitted = false;
    this.activeOpenUiOverflow = false;
    this.activeOpenUiParser = null;
  }

  private openSpecBlock(): void {
    this.mode = 'spec-fence';
    this.blockCounter += 1;
    this.activeBlockId = `genui-${this.turnId}-${this.blockCounter}`;
    this.activeElementCounter = 0;
    this.activeCompiler = createSpecStreamCompiler<Record<string, unknown>>();
  }

  private closeSpecBlock(): void {
    // Every opened block terminates with exactly one `isComplete: true` frame, even when the
    // model emitted unparseable content: clients that mount a block on the first patch must never
    // wait forever for a terminal signal, and a zero-patch block resolves as an empty block.
    if (this.activeBlockId) {
      const event = UiSpecPatchSchema.parse({
        type: 'ui_spec_patch',
        turnId: this.turnId,
        blockId: this.activeBlockId,
        sourceTier: this.sourceTier,
        patches: [],
        isComplete: true,
      });
      this.onPatch(event);
    }
    this.mode = 'prose';
    this.activeBlockId = null;
  }

  private stripProseHtml(line: string): string {
    let working = line;
    if (this.hiddenHtmlTag) {
      const closeRe = new RegExp(`</${this.hiddenHtmlTag}\\s*>`, 'i');
      const match = closeRe.exec(working);
      if (!match) return '';
      working = working.slice(match.index + match[0].length);
      this.hiddenHtmlTag = null;
    }
    // Check if an unclosed <script>/<style>/<iframe> starts on this line.
    const openMatch = /<(script|style|iframe)\b/i.exec(working);
    if (openMatch?.[1] && working.indexOf('>', openMatch.index + openMatch[0].length) !== -1) {
      const tag = openMatch[1].toLowerCase();
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      if (!closeRe.test(working.slice(openMatch.index))) {
        this.hiddenHtmlTag = tag;
        working = working.slice(0, openMatch.index);
      }
    }
    return stripRawHtmlOutsideInlineCode(working);
  }
}
