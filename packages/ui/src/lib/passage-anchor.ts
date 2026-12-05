/**
 * Adapted from OpenChamber (`openchamber/openchamber`, MIT License):
 * `packages/ui/src/lib/chatQuoteAnchor.ts`.
 * See `THIRD_PARTY_NOTICES.md` for full MIT attribution.
 *
 * Anchors are captured against a block-aware text model of a rendered message
 * (`v: 2`). Anchors without `v` (or `v: 1`) were captured against the legacy model,
 * which concatenates every Text descendant without separators (`root.textContent`),
 * and keep resolving against that model.
 */

const CONTEXT_LENGTH = 32;
/** Initial half-width of the window segmented around an offset when snapping. */
const GRAPHEME_WINDOW = 64;
/** Wall-clock budget for the occurrence scan, checked every `SCAN_CHECK_INTERVAL` hits. */
const SCAN_TIME_BUDGET_MS = 50;
const SCAN_CHECK_INTERVAL = 1024;
/** Minimum share of the available context that must match for a fuzzy relocation. */
const MIN_FUZZY_CONTEXT_RATIO = 0.5;

export const PASSAGE_ANCHOR_VERSION = 2;

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export interface PassageAnchorMeta {
  readonly messageId: string;
  readonly revision: number;
  readonly partOrdinal: number;
}

export interface PassageAnchor extends PassageAnchorMeta {
  /** Text-model version. Missing means `1` (legacy concatenation model). */
  readonly v?: 1 | 2;
  readonly utf16Start: number;
  readonly utf16End: number;
  readonly text: string;
  readonly prefix: string;
  readonly suffix: string;
}

export type PassageAnchorStatus = 'exact' | 'relocated' | 'ambiguous' | 'not_found';

export interface PassageAnchorResolution {
  readonly status: PassageAnchorStatus;
  /** 1 for an exact hit, lower for relocations, 0 when unresolved. */
  readonly confidence: number;
  /** Present only for `exact` and `relocated`. */
  readonly start?: number;
  readonly end?: number;
}

/** What the caller currently knows about the message the anchor is resolved against. */
export interface PassageAnchorExpectation {
  readonly messageId?: string;
  readonly revision?: number;
  readonly partOrdinal?: number;
}

// ---------------------------------------------------------------------------
// Grapheme snapping (windowed)
// ---------------------------------------------------------------------------

/** BMP grapheme `Prepend` code points, which glue to whatever follows them. */
const PREPEND_BMP = new Set([
  0x600, 0x601, 0x602, 0x603, 0x604, 0x605, 0x6dd, 0x70f, 0x890, 0x891, 0x8e2, 0xd4e,
]);

/** Code units that never continue a preceding cluster (no Extend/ZWJ/SpacingMark/Hangul). */
function startsFreshCluster(c: number, prev: number): boolean {
  return (
    (c >= 0x20 && c <= 0x7e) ||
    c === 0x09 ||
    (c === 0x0a && prev !== 0x0d) ||
    (c >= 0xc0 && c <= 0x24f) ||
    (c >= 0x400 && c <= 0x482) ||
    (c >= 0x48a && c <= 0x4ff) ||
    (c >= 0x3041 && c <= 0x3096) ||
    (c >= 0x30a1 && c <= 0x30fa) ||
    (c >= 0x3400 && c <= 0x4dbf) ||
    (c >= 0x4e00 && c <= 0x9fff)
  );
}

/**
 * True when `p` is a grapheme boundary regardless of anything before `p - 1`, so a
 * segmentation window may safely start there (no GB11 emoji, GB12/13 flag-parity or
 * GB9c lookback can cross it).
 */
function isSafeWindowStart(text: string, p: number): boolean {
  if (p <= 0 || p >= text.length) return true;
  const prev = text.charCodeAt(p - 1);
  if (PREPEND_BMP.has(prev) || (prev >= 0xdc00 && prev <= 0xdfff)) return false;
  return startsFreshCluster(text.charCodeAt(p), prev);
}

/**
 * Returns the grapheme cluster containing `offset` (0 <= offset < length) by segmenting
 * only a window around it. The window starts at a guaranteed boundary and grows while
 * the cluster touches the artificial window end.
 */
function clusterAt(text: string, offset: number): { start: number; end: number } {
  const length = text.length;
  let radius = GRAPHEME_WINDOW;
  for (;;) {
    let windowStart = Math.max(0, offset - radius);
    const floor = Math.max(0, windowStart - GRAPHEME_WINDOW);
    while (windowStart > floor && !isSafeWindowStart(text, windowStart)) windowStart--;
    const windowEnd = Math.min(length, offset + radius);
    if (isSafeWindowStart(text, windowStart)) {
      const slice = text.slice(windowStart, windowEnd);
      const local = offset - windowStart;
      for (const seg of graphemeSegmenter.segment(slice)) {
        const segStart = seg.index;
        const segEnd = segStart + seg.segment.length;
        if (segStart <= local && local < segEnd) {
          if (segEnd < slice.length || windowEnd === length) {
            return { start: windowStart + segStart, end: windowStart + segEnd };
          }
          break;
        }
      }
    }
    if (windowStart === 0 && windowEnd === length) {
      // Whole text segmented; unreachable for valid offsets, but stay total.
      return { start: offset, end: Math.min(length, offset + 1) };
    }
    radius *= 2;
  }
}

/** Snaps arbitrary UTF-16 code-unit offsets outward to valid grapheme cluster boundaries. */
export function snapOffsetsToGraphemes(
  sourceText: string,
  start: number,
  end: number,
): { utf16Start: number; utf16End: number } {
  const length = sourceText.length;
  const clampedStart = Math.max(0, Math.min(length, start));
  const clampedEnd = Math.max(0, Math.min(length, end));
  const lo = Math.min(clampedStart, clampedEnd);
  const hi = Math.max(clampedStart, clampedEnd);

  const utf16Start = lo < length ? clusterAt(sourceText, lo).start : lo;
  if (lo === hi) {
    return { utf16Start, utf16End: utf16Start };
  }
  const utf16End = hi > 0 ? clusterAt(sourceText, hi - 1).end : hi;
  return { utf16Start, utf16End };
}

function snapContextStart(sourceText: string, rawStart: number): number {
  if (rawStart <= 0) return 0;
  if (rawStart >= sourceText.length) return sourceText.length;
  return clusterAt(sourceText, rawStart).start;
}

function snapContextEnd(sourceText: string, rawEnd: number): number {
  if (rawEnd >= sourceText.length) return sourceText.length;
  if (rawEnd <= 0) return 0;
  return clusterAt(sourceText, rawEnd - 1).end;
}

// ---------------------------------------------------------------------------
// Anchor creation
// ---------------------------------------------------------------------------

/**
 * Captures a grapheme-safe, context-disambiguated passage anchor for an assistant
 * or user message part. Returns null when the snapped range is empty/whitespace.
 * `sourceText` should come from {@link getPassageText} when anchoring rendered DOM.
 */
export function createPassageAnchor(
  sourceText: string,
  start: number,
  end: number,
  meta: PassageAnchorMeta,
): PassageAnchor | null {
  const { utf16Start, utf16End } = snapOffsetsToGraphemes(sourceText, start, end);
  if (utf16End <= utf16Start) {
    return null;
  }
  const text = sourceText.slice(utf16Start, utf16End);
  if (text.trim().length === 0) {
    return null;
  }
  const prefixStart = snapContextStart(sourceText, Math.max(0, utf16Start - CONTEXT_LENGTH));
  const suffixEnd = snapContextEnd(
    sourceText,
    Math.min(sourceText.length, utf16End + CONTEXT_LENGTH),
  );
  return {
    v: PASSAGE_ANCHOR_VERSION,
    messageId: meta.messageId,
    revision: meta.revision,
    partOrdinal: meta.partOrdinal,
    utf16Start,
    utf16End,
    text,
    prefix: sourceText.slice(prefixStart, utf16Start),
    suffix: sourceText.slice(utf16End, suffixEnd),
  };
}

// ---------------------------------------------------------------------------
// Block-aware text model (v2)
// ---------------------------------------------------------------------------

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'ARTICLE',
  'ASIDE',
  'BLOCKQUOTE',
  'CAPTION',
  'DD',
  'DETAILS',
  'DIV',
  'DL',
  'DT',
  'FIELDSET',
  'FIGCAPTION',
  'FIGURE',
  'FOOTER',
  'FORM',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'HEADER',
  'HR',
  'LI',
  'MAIN',
  'NAV',
  'OL',
  'P',
  'PRE',
  'SECTION',
  'SUMMARY',
  'TABLE',
  'TBODY',
  'TFOOT',
  'THEAD',
  'TR',
  'UL',
]);
const CELL_TAGS = new Set(['TD', 'TH']);
const SKIPPED_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'BUTTON', 'SVG']);
/** Rendered chrome that is not message prose (see `lib/markdown.ts` code blocks). */
const SKIPPED_CLASSES = ['sr-only', 'ura-code-header'];
/** Display-block rows inside rendered code blocks (`display: grid` per line). */
const BLOCK_CLASSES = ['ura-code-line'];

const NODE_ELEMENT = 1;
const NODE_TEXT = 3;

type Separator = '' | '\t' | '\n';

interface NodeSpan {
  /** Forward-biased model offset of the node's start (after a pending separator). */
  readonly entry: number;
  /** Model offset right after the node's own content (before trailing separators). */
  exit: number;
  readonly skipped: boolean;
}

export interface PassageTextModel {
  readonly text: string;
  /** Offset map for every visited node (skipped subtrees record only their root). */
  readonly spans: ReadonlyMap<Node, NodeSpan>;
}

function tagOf(element: Element): string {
  return element.tagName.toUpperCase();
}

function hasAnyClass(element: Element, classes: readonly string[]): boolean {
  const list = element.classList;
  if (!list) return false;
  for (const name of classes) if (list.contains(name)) return true;
  return false;
}

function isSkippedElement(element: Element): boolean {
  return (
    SKIPPED_TAGS.has(tagOf(element)) ||
    element.hasAttribute('hidden') ||
    element.getAttribute('aria-hidden') === 'true' ||
    hasAnyClass(element, SKIPPED_CLASSES)
  );
}

function isBlockElement(element: Element): boolean {
  return BLOCK_TAGS.has(tagOf(element)) || hasAnyClass(element, BLOCK_CLASSES);
}

const COLLAPSIBLE_WHITESPACE = /^[ \t\n\r\f]*$/;

function isBlockLevelNode(node: Node | null): boolean {
  if (!node || node.nodeType !== NODE_ELEMENT) return false;
  const element = node as Element;
  return isBlockElement(element) || CELL_TAGS.has(tagOf(element));
}

/** Whitespace-only text that ends a line (before a block, a `<br>`, or a block's end). */
function isLineEndWhitespace(text: Node, parentIsRoot: boolean): boolean {
  const next = text.nextSibling;
  if (!next) return parentIsRoot || isBlockLevelNode(text.parentNode);
  return (
    isBlockLevelNode(next) || (next.nodeType === NODE_ELEMENT && tagOf(next as Element) === 'BR')
  );
}

const PRE_CLASSES = ['whitespace-pre', 'whitespace-pre-wrap'];

function buildTextModel(root: Element): PassageTextModel {
  const parts: string[] = [];
  let length = 0;
  let lastChar = '';
  let pending: Separator = '';
  let preDepth = 0;
  const spans = new Map<Node, NodeSpan>();

  const requestSeparator = (sep: Separator): void => {
    if (sep === '\n' || pending === '') pending = sep;
  };
  const pendingWidth = (): number => {
    if (pending === '' || length === 0) return 0;
    return pending === '\n' && lastChar === '\n' ? 0 : 1;
  };
  const emit = (value: string): void => {
    if (value.length === 0) return;
    if (pendingWidth() === 1) {
      parts.push(pending);
      length += 1;
    }
    pending = '';
    parts.push(value);
    length += value.length;
    lastChar = value.charAt(value.length - 1);
  };

  const visit = (node: Node): void => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      const entry = length + pendingWidth();
      if (child.nodeType === NODE_TEXT) {
        const raw = (child as Text).data;
        // Whitespace-only text at a line start or end (e.g. marked's `</p>\n<p>`) collapses.
        const collapses =
          preDepth === 0 &&
          COLLAPSIBLE_WHITESPACE.test(raw) &&
          (length === 0 ||
            pending === '\n' ||
            lastChar === '\n' ||
            isLineEndWhitespace(child, node === root));
        const data = collapses ? '' : raw;
        const span: NodeSpan = { entry: data ? entry : length, exit: 0, skipped: false };
        emit(data);
        span.exit = length;
        spans.set(child, span);
        continue;
      }
      if (child.nodeType !== NODE_ELEMENT) {
        spans.set(child, { entry: length, exit: length, skipped: true });
        continue;
      }
      const element = child as Element;
      if (isSkippedElement(element)) {
        spans.set(child, { entry, exit: length, skipped: true });
        continue;
      }
      const tag = tagOf(element);
      if (tag === 'BR') {
        const span: NodeSpan = { entry, exit: 0, skipped: false };
        // An explicit break always renders, even after a block boundary.
        if (pendingWidth() === 1) {
          parts.push(pending);
          length += 1;
        }
        pending = '';
        parts.push('\n');
        length += 1;
        lastChar = '\n';
        span.exit = length;
        spans.set(child, span);
        continue;
      }
      const block = isBlockElement(element);
      if (block) requestSeparator('\n');
      // A cell boundary replaces any block break left over from the previous cell.
      else if (CELL_TAGS.has(tag) && element.previousElementSibling) pending = '\t';
      const isPre = tag === 'PRE' || hasAnyClass(element, PRE_CLASSES);
      const span: NodeSpan = { entry: length + pendingWidth(), exit: 0, skipped: false };
      if (isPre) preDepth++;
      visit(element);
      if (isPre) preDepth--;
      span.exit = length;
      spans.set(child, span);
      if (block) requestSeparator('\n');
    }
  };

  spans.set(root, { entry: 0, exit: 0, skipped: false });
  visit(root);
  const rootSpan = spans.get(root);
  if (rootSpan) rootSpan.exit = length;
  return { text: parts.join(''), spans };
}

interface CachedModel {
  readonly key: string;
  readonly model: PassageTextModel;
}

const modelCache = new WeakMap<Element, CachedModel>();

/** FNV-1a over UTF-16 code units; cheap relative to rebuilding and segmenting. */
function fnv1aHash(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Content-derived revision for a passage anchor: stable for identical text and
 * changed whenever the text changes (up to a 32-bit hash collision), unlike a
 * hardcoded constant. Hash the same text the anchor resolves against — for
 * `v: 2` anchors that is the block-aware model text from {@link getPassageText} —
 * and pass the result as `revision` both when creating an anchor and when
 * building the expectation for {@link resolvePassageAnchor}, so its
 * changed-revision guard triggers after the message is edited or streamed.
 */
export function passageContentRevision(text: string): number {
  return fnv1aHash(text);
}

function contentKey(root: Element, revision: number | undefined): string {
  const content = root.textContent ?? '';
  return `${revision ?? ''}:${content.length}:${fnv1aHash(content).toString(36)}`;
}

/**
 * Returns the block-aware text model of `root`: `\n` for `<br>` and block boundaries,
 * `\t` between table cells, skipping non-rendered and decorative nodes. Memoized per
 * element and content (plus `revision` when given).
 */
export function getPassageTextModel(root: Element, revision?: number): PassageTextModel {
  const key = contentKey(root, revision);
  const cached = modelCache.get(root);
  if (cached && cached.key === key) return cached.model;
  const model = buildTextModel(root);
  modelCache.set(root, { key, model });
  return model;
}

/** Block-aware visible text of `root`, the model used by `v: 2` anchors. */
export function getPassageText(root: Element, revision?: number): string {
  return getPassageTextModel(root, revision).text;
}

/** Legacy (`v: 1`) model: every Text descendant concatenated without separators. */
export function getLegacyPassageText(root: Element): string {
  return root.textContent ?? '';
}

type Bias = 'start' | 'end';

/**
 * Maps a DOM boundary point to a model offset. Returns `undefined` when the model is
 * stale (the point's nodes are not in it), so the caller can rebuild once.
 */
function modelOffsetOf(
  model: PassageTextModel,
  root: Element,
  container: Node,
  offset: number,
  bias: Bias,
): number | undefined {
  const own = model.spans.get(container);
  if (own && !own.skipped) {
    if (container.nodeType === NODE_TEXT) {
      return Math.min(own.exit, own.entry + Math.max(0, offset));
    }
    const children = container.childNodes;
    if (bias === 'start') {
      const next = children[offset];
      if (!next) return own.exit;
      return model.spans.get(next)?.entry;
    }
    const previous = offset > 0 ? children[offset - 1] : undefined;
    if (!previous) return own.entry;
    return model.spans.get(previous)?.exit;
  }
  // Inside (or at) a skipped subtree: clamp to the subtree root's position.
  for (let node: Node | null = container; node && node !== root; node = node.parentNode) {
    const span = model.spans.get(node);
    if (span) return span.skipped ? (bias === 'start' ? span.entry : span.exit) : undefined;
  }
  return undefined;
}

/** Captures a `v: 2` passage anchor from a DOM Selection inside `root`. */
export function capturePassageAnchorFromSelection(
  root: Element,
  meta: PassageAnchorMeta,
  selection: Selection | null,
): PassageAnchor | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }
  const resolve = (model: PassageTextModel) => ({
    start: modelOffsetOf(model, root, range.startContainer, range.startOffset, 'start'),
    end: modelOffsetOf(model, root, range.endContainer, range.endOffset, 'end'),
  });
  let model = getPassageTextModel(root);
  let { start, end } = resolve(model);
  if (start === undefined || end === undefined) {
    // Same text, different nodes (re-render): rebuild the model once.
    model = buildTextModel(root);
    modelCache.set(root, { key: contentKey(root, undefined), model });
    ({ start, end } = resolve(model));
  }
  if (!model.text || start === undefined || end === undefined || end <= start) {
    return null;
  }
  return createPassageAnchor(model.text, start, end, meta);
}

// ---------------------------------------------------------------------------
// Relocation
// ---------------------------------------------------------------------------

/** Length of the common suffix of `expected` and `sourceText[..index]`. */
function prefixMatchLength(sourceText: string, index: number, expected: string): number {
  const max = Math.min(expected.length, index);
  let n = 0;
  while (
    n < max &&
    sourceText.charCodeAt(index - 1 - n) === expected.charCodeAt(expected.length - 1 - n)
  ) {
    n++;
  }
  return n;
}

/** Length of the common prefix of `expected` and `sourceText[end..]`. */
function suffixMatchLength(sourceText: string, end: number, expected: string): number {
  const max = Math.min(expected.length, sourceText.length - end);
  let n = 0;
  while (n < max && sourceText.charCodeAt(end + n) === expected.charCodeAt(n)) {
    n++;
  }
  return n;
}

interface ContextScore {
  readonly matched: number;
  readonly available: number;
  readonly exact: boolean;
}

function scoreContext(sourceText: string, anchor: PassageAnchor, index: number): ContextScore {
  const end = index + anchor.text.length;
  const availablePrefix = Math.min(anchor.prefix.length, index);
  const availableSuffix = Math.min(anchor.suffix.length, sourceText.length - end);
  const prefix = prefixMatchLength(sourceText, index, anchor.prefix);
  const suffix = suffixMatchLength(sourceText, end, anchor.suffix);
  return {
    matched: prefix + suffix,
    available: availablePrefix + availableSuffix,
    exact: prefix === availablePrefix && suffix === availableSuffix,
  };
}

const NOT_FOUND: PassageAnchorResolution = { status: 'not_found', confidence: 0 };
const AMBIGUOUS: PassageAnchorResolution = { status: 'ambiguous', confidence: 0 };

function found(
  status: 'exact' | 'relocated',
  confidence: number,
  start: number,
  anchor: PassageAnchor,
): PassageAnchorResolution {
  return { status, confidence, start, end: start + anchor.text.length };
}

/**
 * Resolves a passage anchor against source text. Verifies the original offsets first,
 * then scans every occurrence (bounded by time, not count), scoring context similarity
 * and distance from the original offset. With `expected`, a different messageId or
 * partOrdinal never resolves, and a changed revision requires a context match.
 */
export function resolvePassageAnchor(
  sourceText: string,
  anchor: PassageAnchor,
  expected?: PassageAnchorExpectation,
): PassageAnchorResolution {
  if (!anchor.text) return NOT_FOUND;
  if (expected?.messageId !== undefined && expected.messageId !== anchor.messageId) {
    return NOT_FOUND;
  }
  if (expected?.partOrdinal !== undefined && expected.partOrdinal !== anchor.partOrdinal) {
    return NOT_FOUND;
  }
  const revisionChanged = expected?.revision !== undefined && expected.revision !== anchor.revision;
  const hasContext = anchor.prefix.length > 0 || anchor.suffix.length > 0;
  const textLength = anchor.text.length;

  if (
    anchor.utf16Start >= 0 &&
    anchor.utf16End <= sourceText.length &&
    anchor.utf16End - anchor.utf16Start === textLength &&
    sourceText.startsWith(anchor.text, anchor.utf16Start) &&
    scoreContext(sourceText, anchor, anchor.utf16Start).exact
  ) {
    return found('exact', 1, anchor.utf16Start, anchor);
  }

  const origin = anchor.utf16Start;
  const deadline = now() + SCAN_TIME_BUDGET_MS;
  let count = 0;
  let firstIndex = -1;
  let bestExact = -1;
  let bestFuzzy = -1;
  let bestFuzzyScore = -1;
  let bestFuzzyRatio = 0;
  let fuzzyTie = false;
  let timedOut = false;

  for (
    let index = sourceText.indexOf(anchor.text);
    index !== -1;
    index = sourceText.indexOf(anchor.text, index + 1)
  ) {
    count++;
    if (firstIndex === -1) firstIndex = index;
    if (hasContext) {
      const score = scoreContext(sourceText, anchor, index);
      if (score.exact && score.available > 0) {
        if (bestExact === -1 || Math.abs(index - origin) < Math.abs(bestExact - origin)) {
          bestExact = index;
        }
        // Occurrences ascend, so nothing later can be closer.
        if (index >= origin) break;
      } else if (bestExact === -1) {
        if (score.matched > bestFuzzyScore) {
          bestFuzzy = index;
          bestFuzzyScore = score.matched;
          bestFuzzyRatio = score.available > 0 ? score.matched / score.available : 0;
          fuzzyTie = false;
        } else if (score.matched === bestFuzzyScore) {
          fuzzyTie = true;
          if (Math.abs(index - origin) < Math.abs(bestFuzzy - origin)) bestFuzzy = index;
        }
      }
      if (bestExact !== -1 && index - origin > Math.abs(bestExact - origin)) break;
    } else if (count > 1) {
      break;
    }
    if (count % SCAN_CHECK_INTERVAL === 0 && now() > deadline) {
      timedOut = true;
      break;
    }
  }

  if (count === 0) return NOT_FOUND;
  if (bestExact !== -1) return found('relocated', 0.9, bestExact, anchor);
  if (count === 1 && !revisionChanged && !timedOut) {
    // Legacy behaviour: a lone occurrence is accepted when the revision is unchanged.
    return found('relocated', hasContext ? 0.6 : 0.5, firstIndex, anchor);
  }
  if (
    hasContext &&
    !timedOut &&
    !fuzzyTie &&
    bestFuzzy !== -1 &&
    bestFuzzyRatio >= MIN_FUZZY_CONTEXT_RATIO
  ) {
    return found('relocated', 0.8 * bestFuzzyRatio, bestFuzzy, anchor);
  }
  return AMBIGUOUS;
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Backward-compatible locate: returns the range for `exact`/`relocated` resolutions
 * and null for `ambiguous`/`not_found`.
 */
export function locatePassageAnchor(
  sourceText: string,
  anchor: PassageAnchor,
  expected?: PassageAnchorExpectation,
): { readonly start: number; readonly end: number } | null {
  const result = resolvePassageAnchor(sourceText, anchor, expected);
  if (result.start === undefined || result.end === undefined) return null;
  return { start: result.start, end: result.end };
}

/**
 * Resolves an anchor inside rendered message DOM, picking the text model that matches
 * the anchor's version (`v: 2` block-aware, otherwise legacy concatenation).
 */
export function resolvePassageAnchorInElement(
  root: Element,
  anchor: PassageAnchor,
  expected?: PassageAnchorExpectation,
): PassageAnchorResolution {
  const text =
    anchor.v === PASSAGE_ANCHOR_VERSION ? getPassageText(root) : getLegacyPassageText(root);
  return resolvePassageAnchor(text, anchor, expected);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

/** Formats an anchored quote block suitable for composer/side-chat insertion. */
export function formatAnchoredPassageQuote(anchor: PassageAnchor): string {
  const cleanLines = anchor.text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `${cleanLines}\n\n`;
}
