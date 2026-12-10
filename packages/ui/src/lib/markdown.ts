/**
 * Safe GFM Markdown renderer built on `marked` (MIT) with XSS escaping, strict URL
 * scheme allowlisting, Windows absolute path preservation, a stateful multi-line
 * code highlighter, and a bounded highlight cache for finished code blocks.
 */

import { Marked, type Tokens } from 'marked';
import { render as renderPele } from 'pele';
import { type InlineBadgeSpec, matchInlineBadgeAtStart } from './inline-badges';

const ALLOWED_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/][^\s<>"'|?*\])]+/;
const WINDOWS_UNC_PATH = /^\\\\[^\s<>"'|?*\])\\]+(?:[\\/][^\s<>"'|?*\])\\]+)+/;
const FRAGMENT_HREF_PATTERN = /^#[A-Za-z0-9\-_.:]+$/;
const SAFE_LANG_PATTERN = /^[a-zA-Z0-9_+-]{1,32}$/;
const HASH_COMMENT_LANGS = new Set(['py', 'python', 'sh', 'bash', 'zsh', 'yaml', 'yml', 'toml']);
const SHELL_LANGS = new Set(['sh', 'bash', 'zsh']);
const PYTHON_LIKE_LANGS = new Set(['py', 'python', 'toml']);
const TEMPLATE_INTERP_LANGS = new Set([
  'js',
  'javascript',
  'ts',
  'typescript',
  'jsx',
  'tsx',
  'mjs',
  'cjs',
]);
const HIGHLIGHT_CACHE_MAX_ENTRIES = 500;

const CODE_KEYWORDS = new Set([
  'async',
  'await',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'defer',
  'def',
  'delete',
  'do',
  'elif',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'fn',
  'for',
  'from',
  'func',
  'function',
  'if',
  'impl',
  'import',
  'in',
  'interface',
  'is',
  'let',
  'loop',
  'match',
  'mod',
  'mut',
  'new',
  'nil',
  'None',
  'not',
  'null',
  'or',
  'package',
  'private',
  'protected',
  'pub',
  'public',
  'raise',
  'readonly',
  'return',
  'self',
  'static',
  'struct',
  'super',
  'switch',
  'this',
  'throw',
  'trait',
  'true',
  'True',
  'False',
  'try',
  'type',
  'typeof',
  'undefined',
  'use',
  'var',
  'void',
  'where',
  'while',
  'with',
  'yield',
  'select',
  'from',
  'where',
  'insert',
  'into',
  'update',
  'set',
  'values',
  'create',
  'table',
  'order',
  'by',
  'limit',
  'and',
]);

function tok(cls: string, raw: string): string {
  return `<span class="ura-tok-${cls}">${escapeHtml(raw)}</span>`;
}

type HighlightTokenClass =
  | 'comment'
  | 'string'
  | 'tag'
  | 'attr'
  | 'keyword'
  | 'number'
  | 'type'
  | 'fn'
  | 'prop';

interface HighlightToken {
  readonly cls: HighlightTokenClass | null;
  text: string;
}

function pushToken(tokens: HighlightToken[], cls: HighlightTokenClass | null, text: string): void {
  if (!text) return;
  const last = tokens[tokens.length - 1];
  if (last && last.cls === cls) {
    last.text += text;
  } else {
    tokens.push({ cls, text });
  }
}

function isDigitChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return code >= 48 && code <= 57;
}

function isLetterChar(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

type GenericFrame = { readonly kind: 'template' } | { kind: 'interp'; braceDepth: number };

/**
 * Stateful generic-language tokenizer. A small frame stack carries template
 * literals (with `${}` nesting for JS/TS-like languages) across lines, while
 * block comments, Python/TOML triple-quoted strings, multiline shell quotes,
 * and shell heredocs are consumed as single tokens spanning newlines. The
 * token stream is later split back into physical lines for rendering.
 */
function tokenizeGeneric(text: string, lang: string): HighlightToken[] {
  const lower = lang.toLowerCase();
  const isHashComment = HASH_COMMENT_LANGS.has(lower);
  const isShell = SHELL_LANGS.has(lower);
  const isPythonLike = PYTHON_LIKE_LANGS.has(lower);
  const templateInterp = TEMPLATE_INTERP_LANGS.has(lower);
  const doubleQuoteMultiline = isShell || !isHashComment;
  const singleQuoteMultiline = isShell;
  const tokens: HighlightToken[] = [];
  const stack: GenericFrame[] = [];
  const pendingHeredocs: string[] = [];
  let heredocDelimiter: string | null = null;
  let i = 0;

  const identRe = isHashComment ? /[A-Za-z_][A-Za-z0-9_]*/y : /[A-Za-z_$][A-Za-z0-9_$]*/y;
  const numberRe = /\d+(?:\.\d+)?/y;
  const heredocRe = /<<(-)?(['"]?)([A-Za-z_][A-Za-z0-9_]*)\2/y;

  function scanDelimited(
    start: number,
    quote: string,
    multiline: boolean,
    allowEscape: boolean,
  ): number {
    let j = start + 1;
    while (j < text.length) {
      const char = text[j] ?? '';
      if (allowEscape && char === '\\') {
        j += 2;
        continue;
      }
      if (char === quote) return j + 1;
      if (!multiline && char === '\n') return -1;
      j++;
    }
    return multiline ? text.length : -1;
  }

  function scanTriple(start: number, delimiter: string): number {
    let j = start + delimiter.length;
    while (j < text.length) {
      if (text[j] === '\\') {
        j += 2;
        continue;
      }
      if (text.startsWith(delimiter, j)) return j + delimiter.length;
      j++;
    }
    return text.length;
  }

  while (i < text.length) {
    if (heredocDelimiter !== null) {
      const lineEnd = text.indexOf('\n', i);
      const stop = lineEnd === -1 ? text.length : lineEnd;
      const line = text.slice(i, stop);
      pushToken(tokens, 'string', line);
      i = stop;
      if (i < text.length) {
        pushToken(tokens, null, '\n');
        i++;
      }
      if (line.trim() === heredocDelimiter) {
        heredocDelimiter = pendingHeredocs.shift() ?? null;
      }
      continue;
    }

    const top = stack[stack.length - 1];
    const current = text[i] ?? '';

    if (top?.kind === 'template') {
      if (templateInterp && current === '\\') {
        pushToken(tokens, 'string', text.slice(i, i + 2));
        i += 2;
        continue;
      }
      if (current === '`') {
        pushToken(tokens, 'string', '`');
        i++;
        stack.pop();
        continue;
      }
      if (templateInterp && text.startsWith('${', i)) {
        pushToken(tokens, 'string', '${');
        i += 2;
        stack.push({ kind: 'interp', braceDepth: 0 });
        continue;
      }
      let j = i + 1;
      while (j < text.length) {
        const char = text[j] ?? '';
        if (char === '`') break;
        if (templateInterp && char === '\\') break;
        if (templateInterp && text.startsWith('${', j)) break;
        j++;
      }
      pushToken(tokens, 'string', text.slice(i, j));
      i = j;
      continue;
    }

    if (current === '\n') {
      pushToken(tokens, null, '\n');
      i++;
      if (isShell && heredocDelimiter === null && pendingHeredocs.length > 0) {
        heredocDelimiter = pendingHeredocs.shift() ?? null;
      }
      continue;
    }

    if (top?.kind === 'interp' && current === '}' && top.braceDepth === 0) {
      pushToken(tokens, 'string', '}');
      i++;
      stack.pop();
      continue;
    }

    if (isHashComment && current === '#') {
      const lineEnd = text.indexOf('\n', i);
      const stop = lineEnd === -1 ? text.length : lineEnd;
      pushToken(tokens, 'comment', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (!isHashComment && text.startsWith('//', i)) {
      const lineEnd = text.indexOf('\n', i);
      const stop = lineEnd === -1 ? text.length : lineEnd;
      pushToken(tokens, 'comment', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (!isHashComment && text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      pushToken(tokens, 'comment', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (isPythonLike && (text.startsWith('"""', i) || text.startsWith("'''", i))) {
      const delimiter = text.slice(i, i + 3);
      const stop = scanTriple(i, delimiter);
      pushToken(tokens, 'string', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (isShell && text.startsWith('<<', i) && text[i + 2] !== '<') {
      heredocRe.lastIndex = i;
      const match = heredocRe.exec(text);
      const delimiter = match?.[3];
      if (match && delimiter) {
        pushToken(tokens, null, match[0]);
        pendingHeredocs.push(delimiter);
        i += match[0].length;
        continue;
      }
    }

    if (current === '"' || current === "'") {
      const multiline = current === '"' ? doubleQuoteMultiline : singleQuoteMultiline;
      const allowEscape =
        current === '"'
          ? true
          : !(isShell || lower === 'yaml' || lower === 'yml' || lower === 'toml');
      const stop = scanDelimited(i, current, multiline, allowEscape);
      if (stop === -1) {
        pushToken(tokens, null, current);
        i++;
        continue;
      }
      const raw = text.slice(i, stop);
      let cls: HighlightTokenClass = 'string';
      if (lower === 'json' && current === '"' && /^\s*:/.test(text.slice(stop))) {
        cls = 'prop';
      }
      pushToken(tokens, cls, raw);
      i = stop;
      continue;
    }

    if (!isHashComment && current === '`') {
      pushToken(tokens, 'string', '`');
      i++;
      stack.push({ kind: 'template' });
      continue;
    }

    if (isDigitChar(current)) {
      numberRe.lastIndex = i;
      const match = numberRe.exec(text);
      if (match) {
        pushToken(tokens, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (isLetterChar(current) || current === '_' || current === '$') {
      identRe.lastIndex = i;
      const match = identRe.exec(text);
      if (match) {
        const word = match[0];
        let cls: HighlightTokenClass | null = null;
        if (CODE_KEYWORDS.has(word)) {
          cls = 'keyword';
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word)) {
          cls = 'type';
        } else if (text[i + word.length] === '(') {
          cls = 'fn';
        }
        pushToken(tokens, cls, word);
        i += word.length;
        continue;
      }
    }

    if (top?.kind === 'interp' && (current === '{' || current === '}')) {
      if (current === '{') top.braceDepth++;
      else top.braceDepth--;
      pushToken(tokens, null, current);
      i++;
      continue;
    }

    pushToken(tokens, null, current);
    i++;
  }

  return tokens;
}

/** Stateful CSS tokenizer: block comments and strings are consumed as whole tokens. */
function tokenizeCss(text: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const atKeywordRe = /@[a-zA-Z-]+/y;
  const hexRe = /#[0-9a-fA-F]{3,8}(?![0-9a-fA-F])/y;
  const numberRe = /\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|ms|s|deg)?/y;
  const classRe = /\.[a-zA-Z_-][a-zA-Z0-9_-]*/y;
  const propRe = /[a-zA-Z-]+/y;
  let i = 0;

  while (i < text.length) {
    const current = text[i] ?? '';

    if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      pushToken(tokens, 'comment', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (current === '"' || current === "'") {
      let j = i + 1;
      let stop = -1;
      while (j < text.length) {
        const char = text[j] ?? '';
        if (char === '\\') {
          j += 2;
          continue;
        }
        if (char === current) {
          stop = j + 1;
          break;
        }
        if (char === '\n') break;
        j++;
      }
      if (stop === -1) {
        pushToken(tokens, null, current);
        i++;
      } else {
        pushToken(tokens, 'string', text.slice(i, stop));
        i = stop;
      }
      continue;
    }

    if (current === '@') {
      atKeywordRe.lastIndex = i;
      const match = atKeywordRe.exec(text);
      if (match) {
        pushToken(tokens, 'keyword', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (current === '#') {
      hexRe.lastIndex = i;
      const match = hexRe.exec(text);
      if (match) {
        pushToken(tokens, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (isDigitChar(current)) {
      numberRe.lastIndex = i;
      const match = numberRe.exec(text);
      if (match) {
        pushToken(tokens, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (current === '.') {
      classRe.lastIndex = i;
      const match = classRe.exec(text);
      if (match) {
        pushToken(tokens, 'attr', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (isLetterChar(current) || current === '-') {
      propRe.lastIndex = i;
      const match = propRe.exec(text);
      if (match) {
        const word = match[0];
        let j = i + word.length;
        while (j < text.length && /\s/.test(text[j] ?? '')) j++;
        if (text[j] === ':') {
          pushToken(tokens, 'prop', word);
          i += word.length;
          continue;
        }
      }
    }

    pushToken(tokens, null, current);
    i++;
  }

  return tokens;
}

/** Stateful HTML tokenizer with `<style>`/`<script>` segment embedding. */
function tokenizeHtml(text: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  const tagNameRe = /<\/?[A-Za-z][A-Za-z0-9:-]*/y;
  const attrRe = /\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?==)/y;
  let i = 0;

  function consumeAttrIfAny(): boolean {
    attrRe.lastIndex = i;
    const match = attrRe.exec(text);
    if (!match) return false;
    const matched = match[0];
    const lead = matched.match(/^\s+/)?.[0] ?? '';
    pushToken(tokens, null, lead);
    pushToken(tokens, 'attr', matched.slice(lead.length));
    i += matched.length;
    return true;
  }

  function consumeQuotedIfAny(): boolean {
    const quote = text[i];
    if (quote !== '"' && quote !== "'") return false;
    const close = text.indexOf(quote, i + 1);
    if (close === -1) {
      pushToken(tokens, null, quote);
      i++;
      return true;
    }
    pushToken(tokens, 'string', text.slice(i, close + 1));
    i = close + 1;
    return true;
  }

  function consumeTagRest(): 'open' | 'self' | 'eof' {
    while (i < text.length) {
      if (text.startsWith('/>', i)) {
        pushToken(tokens, 'tag', '/>');
        i += 2;
        return 'self';
      }
      if (text[i] === '>') {
        pushToken(tokens, 'tag', '>');
        i++;
        return 'open';
      }
      if (consumeQuotedIfAny()) continue;
      if (consumeAttrIfAny()) continue;
      pushToken(tokens, null, text[i] ?? '');
      i++;
    }
    return 'eof';
  }

  while (i < text.length) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      const stop = end === -1 ? text.length : end + 3;
      pushToken(tokens, 'comment', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (text.startsWith('<!DOCTYPE', i)) {
      const end = text.indexOf('>', i);
      const stop = end === -1 ? text.length : end + 1;
      pushToken(tokens, 'tag', text.slice(i, stop));
      i = stop;
      continue;
    }

    if (text[i] === '<') {
      tagNameRe.lastIndex = i;
      const match = tagNameRe.exec(text);
      if (match) {
        const rawTag = match[0];
        pushToken(tokens, 'tag', rawTag);
        i += rawTag.length;
        const isClosing = rawTag.startsWith('</');
        const tagName = rawTag.replace(/^<\/?/, '').toLowerCase();
        if (!isClosing && (tagName === 'style' || tagName === 'script')) {
          const restKind = consumeTagRest();
          if (restKind === 'open') {
            const closeRe = tagName === 'style' ? /<\/style\b/gi : /<\/script\b/gi;
            closeRe.lastIndex = i;
            const closeMatch = closeRe.exec(text);
            const segEnd = closeMatch ? closeMatch.index : text.length;
            const segment = text.slice(i, segEnd);
            const segmentTokens =
              tagName === 'style' ? tokenizeCss(segment) : tokenizeGeneric(segment, 'js');
            for (const token of segmentTokens) {
              pushToken(tokens, token.cls, token.text);
            }
            i = segEnd;
          }
        }
        continue;
      }
    }

    if (consumeQuotedIfAny()) continue;
    if (consumeAttrIfAny()) continue;

    if (text.startsWith('/>', i)) {
      pushToken(tokens, 'tag', '/>');
      i += 2;
      continue;
    }
    if (text[i] === '>') {
      pushToken(tokens, 'tag', '>');
      i++;
      continue;
    }

    pushToken(tokens, null, text[i] ?? '');
    i++;
  }

  return tokens;
}

function codeLineMarkup(index: number, content: string): string {
  return `<span class="ura-code-line"><span class="ura-code-ln" aria-hidden="true">${index + 1}</span><span class="ura-code-lc">${content}</span></span>`;
}

function renderHighlightedCodeLines(tokens: HighlightToken[]): string {
  const lines: HighlightToken[][] = [[]];
  for (const token of tokens) {
    const parts = token.text.split('\n');
    parts.forEach((part, partIndex) => {
      if (partIndex > 0) lines.push([]);
      if (part) {
        const currentLine = lines[lines.length - 1];
        if (currentLine) currentLine.push({ cls: token.cls, text: part });
      }
    });
  }
  return lines
    .map((pieces, index) => {
      const content =
        pieces
          .map((piece) => (piece.cls ? tok(piece.cls, piece.text) : escapeHtml(piece.text)))
          .join('') || ' ';
      return codeLineMarkup(index, content);
    })
    .join('');
}

function renderPlainCodeLines(body: string): string {
  return body
    .split('\n')
    .map((line, index) => codeLineMarkup(index, escapeHtml(line) || ' '))
    .join('');
}

function tokenizeCode(text: string, lang: string): HighlightToken[] {
  const lower = lang.toLowerCase();
  if (lower === 'html' || lower === 'xml' || lower === 'svg') return tokenizeHtml(text);
  if (lower === 'css' || lower === 'scss') return tokenizeCss(text);
  return tokenizeGeneric(text, lower);
}

/**
 * Highlights a code block into per-line markup. With `highlight: false` the
 * lines are escaped plain text in the exact same markup (used for the
 * still-open trailing block while streaming, so nothing jumps when the block
 * later closes and is highlighted).
 */
function highlightCodeLines(text: string, lang: string, highlight = true): string {
  let body = text.replace(/\r\n/g, '\n');
  if (body.endsWith('\n')) body = body.slice(0, -1);
  if (!highlight) return renderPlainCodeLines(body);
  return renderHighlightedCodeLines(tokenizeCode(body, lang));
}

// Bounded LRU of highlighted output for finished code blocks, keyed by
// language + content hash so streaming re-renders reuse closed blocks.
const highlightCache = new Map<string, string>();
let highlightRuns = 0;
let highlightCacheHits = 0;
let streamingProbeRuns = 0;

function hashCodeBlockText(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2, 33) ^ code;
  }
  return `${text.length.toString(36)}.${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}

function highlightCacheGet(key: string): string | undefined {
  const cached = highlightCache.get(key);
  if (cached === undefined) return undefined;
  highlightCacheHits++;
  highlightCache.delete(key);
  highlightCache.set(key, cached);
  return cached;
}

function highlightCacheSet(key: string, value: string): void {
  highlightCache.delete(key);
  highlightCache.set(key, value);
  while (highlightCache.size > HIGHLIGHT_CACHE_MAX_ENTRIES) {
    const oldest = highlightCache.keys().next().value;
    if (oldest === undefined) break;
    highlightCache.delete(oldest);
  }
}

function getCachedHighlight(text: string, lang: string): string {
  const key = `lines:${lang}:${hashCodeBlockText(text)}`;
  const cached = highlightCacheGet(key);
  if (cached !== undefined) return cached;
  highlightRuns++;
  const highlighted = highlightCodeLines(text, lang, true);
  highlightCacheSet(key, highlighted);
  return highlighted;
}

export interface MarkdownHighlightStats {
  readonly runs: number;
  readonly cacheHits: number;
  readonly cacheEntries: number;
}

/** Test/observability hook: how often the code highlighter actually ran. */
export function getMarkdownHighlightStats(): MarkdownHighlightStats {
  return { runs: highlightRuns, cacheHits: highlightCacheHits, cacheEntries: highlightCache.size };
}

/** Test/observability hook: how often the streaming probe lexer ran. */
export function getMarkdownStreamingProbeRuns(): number {
  return streamingProbeRuns;
}

/** Test hook: clears the highlight cache and counters for an isolated assertion. */
export function resetMarkdownHighlightCacheForTests(): void {
  highlightCache.clear();
  highlightRuns = 0;
  highlightCacheHits = 0;
  streamingProbeRuns = 0;
}

const WRAP_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="3" y1="6" x2="21" y2="6"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><polyline points="16 16 14 18 16 20"/><line x1="3" y1="18" x2="10" y2="18"/></svg>';
const COPY_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';

export function escapeHtml(raw: string): string {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function decodeNumericEntities(value: string): string {
  return value
    .replace(/&#(\d+);?/g, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    });
}

function stripControlAndWhitespace(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 0 && code <= 0x20) || (code >= 0x7f && code <= 0x9f)) {
      continue;
    }
    out += value.charAt(i);
  }
  return out;
}

function hasControlOrAngle(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x3c || code === 0x3e) {
      return true;
    }
  }
  return false;
}

/**
 * Validates an href strictly against http:, https:, mailto:, and same-document
 * `#fragment` hrefs (fragment characters limited to `[A-Za-z0-9\-_.:]`).
 * Relative paths, protocol-relative URLs, and every other scheme are rejected.
 */
export function sanitizeExternalHref(rawHref: string | null | undefined): string | null {
  if (!rawHref) {
    return null;
  }
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('//')) {
    return null;
  }
  if (trimmed.startsWith('#')) {
    return FRAGMENT_HREF_PATTERN.test(trimmed) ? trimmed : null;
  }
  // Inspect decoded/stripped scheme to defeat control-char and entity obfuscation.
  const normalized = stripControlAndWhitespace(decodeNumericEntities(trimmed)).toLowerCase();
  const schemeMatch = /^([a-z][a-z0-9+.-]*:)/.exec(normalized);
  const scheme = schemeMatch?.[1];
  if (!scheme) {
    return null;
  }
  if (!ALLOWED_LINK_SCHEMES.has(scheme)) {
    return null;
  }
  if (hasControlOrAngle(trimmed)) {
    return null;
  }
  return trimmed;
}

function isLocalWindowsPath(href: string): boolean {
  const value = href.trim();
  return WINDOWS_DRIVE_PATH.test(value) || WINDOWS_UNC_PATH.test(value);
}

interface FenceSegment {
  readonly text: string;
  readonly fenced: boolean;
}

const FENCE_LINE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Splits source into fenced-code and non-fenced segments using top-level
 * fence lines. An unterminated trailing fence keeps its segment fenced to
 * EOF, which is how a still-streaming reply is detected.
 */
function scanFenceSegments(source: string): { segments: FenceSegment[]; openAtEof: boolean } {
  const segments: FenceSegment[] = [];
  let inFence: { readonly char: string; readonly len: number } | null = null;
  let segmentStart = 0;
  let pos = 0;
  while (pos < source.length) {
    const lineEnd = source.indexOf('\n', pos);
    const lineStop = lineEnd === -1 ? source.length : lineEnd;
    const line = source.slice(pos, lineStop);
    const nextPos = lineEnd === -1 ? source.length : lineEnd + 1;
    const fenceMatch = FENCE_LINE_RE.exec(line);
    const fenceRun = fenceMatch?.[1];
    const fenceRest = fenceMatch?.[2] ?? '';
    if (!inFence && fenceRun && !(fenceRun[0] === '`' && fenceRest.includes('`'))) {
      if (pos > segmentStart) {
        segments.push({ text: source.slice(segmentStart, pos), fenced: false });
      }
      segmentStart = pos;
      inFence = { char: fenceRun[0] ?? '', len: fenceRun.length };
    } else if (
      inFence &&
      fenceRun &&
      fenceRun[0] === inFence.char &&
      fenceRun.length >= inFence.len &&
      fenceRest.trim() === ''
    ) {
      segments.push({ text: source.slice(segmentStart, nextPos), fenced: true });
      segmentStart = nextPos;
      inFence = null;
    }
    if (lineEnd === -1) break;
    pos = nextPos;
  }
  if (segmentStart < source.length) {
    segments.push({ text: source.slice(segmentStart), fenced: inFence !== null });
  }
  return { segments, openAtEof: inFence !== null };
}

function hasUnterminatedTrailingFence(source: string): boolean {
  return scanFenceSegments(source).openAtEof;
}

function collectCodeTokenRaws(value: unknown, out: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectCodeTokenRaws(item, out);
    return;
  }
  if (!value || typeof value !== 'object') return;
  const token = value as { type?: unknown; raw?: unknown; tokens?: unknown; items?: unknown };
  if (token.type === 'code' && typeof token.raw === 'string') {
    out.push(token.raw);
  }
  if (Array.isArray(token.tokens)) collectCodeTokenRaws(token.tokens, out);
  if (Array.isArray(token.items)) collectCodeTokenRaws(token.items, out);
}

function isUnclosedFenceRaw(raw: string): boolean {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const firstLine = (lines[0] ?? '').replace(/^\s*(?:>\s*)?(?:[-*+]\s+)?/, '');
  const open = /^(`{3,}|~{3,})/.exec(firstLine);
  const openRun = open?.[1];
  if (!openRun) return false;
  const fenceChar = openRun[0] ?? '';
  for (const line of lines.slice(1)) {
    const cleaned = line.replace(/^\s*(?:>\s*)?(?:[-*+]\s+)?/, '');
    const close = /^(`{3,}|~{3,})\s*$/.exec(cleaned);
    const closeRun = close?.[1];
    if (closeRun && closeRun[0] === fenceChar && closeRun.length >= openRun.length) {
      return false;
    }
  }
  return true;
}

// Probe lexer (no renderers) used only to locate the last code token when a
// trailing fence may still be open during streaming.
const markedLexer = new Marked({ gfm: true, breaks: false });

function findOpenTrailingCodeBlockIndex(source: string, streaming: boolean | undefined): number {
  if (streaming === false) return -1;
  // No fence run anywhere: no code block can be open, so skip the fence scan
  // and the probe lex entirely. This keeps forced-streaming ticks cheap when
  // the reply so far contains no fences; auto-detect is unchanged because the
  // heuristic below could only return -1 for fence-free source as well.
  if (!source.includes('```') && !source.includes('~~~')) return -1;
  const heuristicOpen = hasUnterminatedTrailingFence(source);
  if (!heuristicOpen && streaming !== true) return -1;
  const codeRaws: string[] = [];
  streamingProbeRuns++;
  try {
    collectCodeTokenRaws(markedLexer.lexer(source), codeRaws);
  } catch {
    return -1;
  }
  const lastIndex = codeRaws.length - 1;
  if (lastIndex < 0) return -1;
  const lastRaw = codeRaws[lastIndex] ?? '';
  return isUnclosedFenceRaw(lastRaw) ? lastIndex : -1;
}

const LOCAL_PATH_SOURCE_RE =
  /(?<![A-Za-z0-9_])([A-Za-z]:[\\/][^\s<>"'`|?*()[\]]+|\\\\[^\s<>"'`|?*()[\]\\]+(?:\\[^\s<>"'`|?*()[\]\\]+)+)/g;

/**
 * Doubles backslashes in Windows paths outside inline code spans. A code
 * span opens with a run of N backticks and closes with a run of exactly N
 * backticks on the same line, so spans containing shorter backtick runs
 * (e.g. ``code ` with C:\path``) stay protected instead of leaking their
 * trailing path text into the plain-text path doubling.
 */
function preserveWindowsPathsOutsideCodeSpans(text: string): string {
  const doublePaths = (chunk: string): string =>
    chunk.replace(LOCAL_PATH_SOURCE_RE, (match) => match.replaceAll('\\', '\\\\'));
  let result = '';
  let plainStart = 0;
  let pos = 0;
  while (pos < text.length) {
    if (text[pos] !== '`') {
      pos++;
      continue;
    }
    let openEnd = pos + 1;
    while (openEnd < text.length && text[openEnd] === '`') openEnd++;
    const runLength = openEnd - pos;
    let scan = openEnd;
    let closeEnd = -1;
    while (scan < text.length && text[scan] !== '\n') {
      if (text[scan] !== '`') {
        scan++;
        continue;
      }
      let runEnd = scan + 1;
      while (runEnd < text.length && text[runEnd] === '`') runEnd++;
      if (runEnd - scan === runLength) {
        closeEnd = runEnd;
        break;
      }
      scan = runEnd;
    }
    if (closeEnd === -1) {
      // No closing run on this line: the backticks are literal text.
      pos = openEnd;
      continue;
    }
    result += doublePaths(text.slice(plainStart, pos));
    result += text.slice(pos, closeEnd);
    pos = closeEnd;
    plainStart = pos;
  }
  result += doublePaths(text.slice(plainStart));
  return result;
}

/**
 * Protects bare Windows drive and UNC paths outside inline/fenced code spans
 * so CommonMark backslash-punctuation escaping (`\_`, `\*`) does not strip
 * `\` separators. Only path-like spans are doubled; ordinary markdown
 * escapes elsewhere in the text are left untouched.
 */
function preserveWindowsPathBackslashes(source: string): string {
  const { segments } = scanFenceSegments(source);
  return segments
    .map((segment) =>
      segment.fenced ? segment.text : preserveWindowsPathsOutsideCodeSpans(segment.text),
    )
    .join('');
}

function escapeRawTextFallback(text: string): string {
  return text.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

interface SafeMarkedRenderContext {
  nextCodeIndex: number;
  readonly openCodeIndex: number;
}

function createSafeMarked(renderContext: SafeMarkedRenderContext): Marked {
  const instance = new Marked({
    gfm: true,
    breaks: false,
  });

  instance.use({
    extensions: [
      {
        name: 'inlineBadge',
        level: 'inline',
        start(src: string): number | undefined {
          const idx = src.indexOf(':badge[');
          return idx === -1 ? undefined : idx;
        },
        tokenizer(src: string) {
          const matched = matchInlineBadgeAtStart(src);
          if (!matched) return undefined;
          return {
            type: 'inlineBadge',
            raw: matched.raw,
            badge: matched.badge,
          };
        },
        renderer(token: Tokens.Generic): string {
          const badge = token.badge as InlineBadgeSpec | undefined;
          if (!badge) return '';
          return `<span class="ura-inline-badge" data-tone="${badge.tone}" data-variant="${badge.variant}" data-shape="${badge.shape}">${escapeHtml(badge.label)}</span>`;
        },
      },
    ],
    renderer: {
      html({ text }: Tokens.HTML | Tokens.Tag): string {
        return escapeHtml(text);
      },
      code({ text, lang }: Tokens.Code): string {
        const codeIndex = renderContext.nextCodeIndex++;
        const isOpenTrailingBlock = codeIndex === renderContext.openCodeIndex;
        const cleanLang = (lang ?? '').trim().split(/\s+/)[0] ?? '';
        const langAttr = SAFE_LANG_PATTERN.test(cleanLang) ? cleanLang : '';
        if (
          !isOpenTrailingBlock &&
          langAttr.toLowerCase() === 'mermaid' &&
          text.trim().length > 0
        ) {
          const mermaidKey = `mermaid:${hashCodeBlockText(text)}`;
          const cachedMermaid = highlightCacheGet(mermaidKey);
          if (cachedMermaid !== undefined) return cachedMermaid;
          try {
            const { svg } = renderPele(text.trim(), { images: false, links: false });
            const mermaidHtml =
              `<div class="ura-code-block ura-mermaid-block">` +
              `<div class="ura-code-header">` +
              `<span class="ura-code-lang">mermaid</span>` +
              `<div class="ura-code-actions">` +
              `<button type="button" class="ura-code-btn" data-code-action="copy" aria-label="Copy code" data-tooltip="Copy code">${COPY_ICON_SVG}</button>` +
              `</div>` +
              `</div>` +
              `<div class="ura-genui-pele-host">${svg}</div>` +
              `<pre data-lang="mermaid" class="sr-only"><code class="language-mermaid">${escapeHtml(text)}</code></pre>` +
              `</div>\n`;
            highlightCacheSet(mermaidKey, mermaidHtml);
            return mermaidHtml;
          } catch {
            // Fall through to normal code block while streaming or on invalid Mermaid syntax.
          }
        }
        const classAttr = langAttr ? ` class="language-${langAttr}"` : '';
        const dataAttr = langAttr ? ` data-lang="${langAttr}"` : '';
        const label = langAttr || 'code';
        const highlighted = isOpenTrailingBlock
          ? highlightCodeLines(text, langAttr, false)
          : getCachedHighlight(text, langAttr);
        return (
          `<div class="ura-code-block" data-wrapped="false">` +
          `<div class="ura-code-header">` +
          `<span class="ura-code-lang">${escapeHtml(label)}</span>` +
          `<div class="ura-code-actions">` +
          `<button type="button" class="ura-code-btn" data-code-action="wrap" aria-pressed="false" aria-label="Toggle word wrap" data-tooltip="Toggle word wrap">${WRAP_ICON_SVG}</button>` +
          `<button type="button" class="ura-code-btn" data-code-action="copy" aria-label="Copy code" data-tooltip="Copy code">${COPY_ICON_SVG}</button>` +
          `</div>` +
          `</div>` +
          `<pre${dataAttr}><code${classAttr}>${highlighted}</code></pre>` +
          `</div>\n`
        );
      },
      codespan({ text }: Tokens.Codespan): string {
        return `<code>${escapeHtml(text)}</code>`;
      },
      link(token: Tokens.Link): string {
        const inner = this.parser.parseInline(token.tokens);
        if (isLocalWindowsPath(token.href)) {
          const safePath = escapeHtml(token.href.trim());
          return `<code data-local-path="true" title="${safePath}">${inner}</code>`;
        }
        const safeHref = sanitizeExternalHref(token.href);
        if (!safeHref) {
          return inner || escapeHtml(token.text);
        }
        const titleAttr = token.title ? ` title="${escapeHtml(token.title)}"` : '';
        if (safeHref.startsWith('#')) {
          return `<a href="${escapeHtml(safeHref)}"${titleAttr}>${inner}</a>`;
        }
        return `<a href="${escapeHtml(safeHref)}"${titleAttr} target="_blank" rel="noopener noreferrer">${inner}</a>`;
      },
      image({ text, href }: Tokens.Image): string {
        const label = text.trim() || href.trim() || 'image';
        return `<span data-blocked-image="true">[image: ${escapeHtml(label)}]</span>`;
      },
      text(token: Tokens.Text | Tokens.Escape): string {
        if ('tokens' in token && token.tokens) {
          return this.parser.parseInline(token.tokens);
        }
        return escapeRawTextFallback(token.text);
      },
    },
  });

  return instance;
}

export interface RenderSafeMarkdownOptions {
  /**
   * `true`: the source may still grow (the last code block with an unclosed
   * fence renders unhighlighted until it closes). `false`: finished content
   * — highlight everything. `undefined` (default): auto-detect an
   * unterminated trailing fence in the source.
   */
  readonly streaming?: boolean;
}

/**
 * Renders GFM Markdown into sanitized HTML without allowing script execution,
 * raw HTML injection, `javascript:`/`data:` links, or external image beacons.
 * Finished code blocks are highlighted once and reused from a bounded LRU
 * cache across re-renders; a still-open trailing block renders plain.
 */
export function renderSafeMarkdown(
  source: string,
  options: RenderSafeMarkdownOptions = {},
): string {
  if (!source) {
    return '';
  }
  const normalizedSource = preserveWindowsPathBackslashes(source);
  const openCodeIndex = findOpenTrailingCodeBlockIndex(normalizedSource, options.streaming);
  const marked = createSafeMarked({ nextCodeIndex: 0, openCodeIndex });
  const rendered = marked.parse(normalizedSource, { async: false });
  return typeof rendered === 'string' ? rendered : '';
}
