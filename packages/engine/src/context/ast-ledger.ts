import { readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import goWasmPath from 'tree-sitter-wasms/out/tree-sitter-go.wasm' with { type: 'file' };
import jsWasmPath from 'tree-sitter-wasms/out/tree-sitter-javascript.wasm' with { type: 'file' };
import pyWasmPath from 'tree-sitter-wasms/out/tree-sitter-python.wasm' with { type: 'file' };
import rustWasmPath from 'tree-sitter-wasms/out/tree-sitter-rust.wasm' with { type: 'file' };
import tsxWasmPath from 'tree-sitter-wasms/out/tree-sitter-tsx.wasm' with { type: 'file' };
import tsWasmPath from 'tree-sitter-wasms/out/tree-sitter-typescript.wasm' with { type: 'file' };
import type { Language, Node as SyntaxNode } from 'web-tree-sitter';
import runtimeWasmPath from 'web-tree-sitter/web-tree-sitter.wasm' with { type: 'file' };
import type { HandoffSourceRow } from '../acp/handoff';
import type { LocalCache } from '../cache/local-cache';
import { ToolManager } from '../tools/tool-manager';
import type { TokenCounter } from './tokenizer';

export interface SymbolRange {
  readonly name: string;
  readonly kind: string;
  readonly startLine: number;
  readonly endLine: number;
  /** Exact UTF-16 character offsets in the source string when a reliable node span is known. */
  readonly startIndex?: number;
  readonly endIndex?: number;
  readonly signature?: string;
  /**
   * Brace fallback only: the declaration's end could not be found (its body holds a template
   * interpolation, an ambiguous `/`, an unprovable first `{`, …), so `endLine` covers only the
   * header and the declaration may still enclose any later symbol. Ownership of a symbol at or
   * after its start is then unknown, never "top-level". Absent when the declaration provably
   * ended without a body (`;`, or, for a `const` arrow binding or `type` alias only, a brace-less
   * line followed by another statement). A header continued on the next line (`extends`,
   * `implements`, `where`) is scanned on, never "ended".
   */
  readonly extentUnknown?: true;
}

export interface AstWorkingSetEntry {
  readonly filePath: string;
  readonly symbolName: string;
  readonly kind: string;
  readonly lineStart: number;
  readonly lineEnd: number;
  readonly signature?: string;
}

type GrammarKey = 'typescript' | 'tsx' | 'javascript' | 'rust' | 'python' | 'go';

const GRAMMAR_PATHS: Readonly<Record<GrammarKey, string>> = {
  typescript: tsWasmPath,
  tsx: tsxWasmPath,
  javascript: jsWasmPath,
  rust: rustWasmPath,
  python: pyWasmPath,
  go: goWasmPath,
};

const EXT_TO_GRAMMAR: Readonly<Record<string, GrammarKey>> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'tsx',
  '.rs': 'rust',
  '.py': 'python',
  '.go': 'go',
};

const TARGET_NODE_TYPES = new Set<string>([
  'function_declaration',
  'generator_function_declaration',
  'class_declaration',
  'abstract_class_declaration',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration',
  'method_definition',
  'function_item',
  'struct_item',
  'enum_item',
  'trait_item',
  'impl_item',
  'function_definition',
  'class_definition',
  'method_declaration',
  'type_declaration',
]);

let parserInitPromise: Promise<typeof import('web-tree-sitter') | null> | null = null;
const loadedLanguages = new Map<GrammarKey, Language | null>();

async function ensureTreeSitterReady(): Promise<typeof import('web-tree-sitter') | null> {
  if (!parserInitPromise) {
    parserInitPromise = (async () => {
      try {
        const wasmBytes = await ToolManager.readParserWasm(runtimeWasmPath);
        if (!wasmBytes) return null;
        const runtime = await import('web-tree-sitter');
        await runtime.Parser.init({ wasmBinary: wasmBytes });
        return runtime;
      } catch {
        return null;
      }
    })();
  }
  return parserInitPromise;
}

async function getLanguage(key: GrammarKey): Promise<Language | null> {
  if (loadedLanguages.has(key)) {
    return loadedLanguages.get(key) ?? null;
  }
  const ready = await ensureTreeSitterReady();
  if (!ready) {
    loadedLanguages.set(key, null);
    return null;
  }
  try {
    const bytes = await ToolManager.readParserWasm(GRAMMAR_PATHS[key]);
    if (!bytes) return null;
    const lang = await ready.Language.load(bytes);
    loadedLanguages.set(key, lang);
    return lang;
  } catch {
    loadedLanguages.set(key, null);
    return null;
  }
}

function findSymbolName(node: SyntaxNode): string | null {
  const named = node.childForFieldName('name') ?? node.childForFieldName('type');
  if (named?.text.trim()) {
    return named.text.trim().split(/\s+/)[0] ?? null;
  }
  for (const child of node.namedChildren) {
    if (
      child.type === 'identifier' ||
      child.type === 'type_identifier' ||
      child.type === 'property_identifier' ||
      child.type === 'field_identifier'
    ) {
      return child.text.trim();
    }
    if (child.type === 'type_spec') {
      const inner = child.childForFieldName('name');
      if (inner) return inner.text.trim();
    }
  }
  return null;
}

const BINDING_DECLARATION_TYPES = new Set<string>(['lexical_declaration', 'variable_declaration']);
const FUNCTION_VALUE_TYPES = new Set<string>([
  'arrow_function',
  'function_expression',
  'function',
  'class',
]);

/** `const Foo = () => …`, `const Bar = memo(function () { … })`: the bound name, else null. */
function findFunctionBindingName(node: SyntaxNode): string | null {
  if (!BINDING_DECLARATION_TYPES.has(node.type)) return null;
  const declarators = node.namedChildren.filter((c) => c.type === 'variable_declarator');
  if (declarators.length !== 1) return null;
  const declarator = declarators[0];
  const name = declarator?.childForFieldName('name');
  const value = declarator?.childForFieldName('value');
  if (name?.type !== 'identifier' || !value) return null;
  if (FUNCTION_VALUE_TYPES.has(value.type)) return name.text.trim();
  if (value.type === 'call_expression') {
    const args = value.childForFieldName('arguments');
    if (args?.namedChildren.some((a) => FUNCTION_VALUE_TYPES.has(a.type))) return name.text.trim();
  }
  return null;
}

function walkTreeSymbols(
  node: SyntaxNode,
  out: SymbolRange[],
  depth = 0,
  includeBindings = false,
): void {
  const binding = includeBindings ? findFunctionBindingName(node) : null;
  if (binding) {
    out.push({
      name: binding,
      kind: 'function_binding',
      startLine: node.startPosition.row + 1,
      endLine: Math.max(node.startPosition.row + 1, node.endPosition.row + 1),
      startIndex: node.startIndex,
      endIndex: node.endIndex,
      signature: node.text.split('\n', 1)[0]?.split('{', 1)[0]?.trim().slice(0, 160),
    });
  } else if (TARGET_NODE_TYPES.has(node.type)) {
    const name = findSymbolName(node);
    if (name) {
      out.push({
        name,
        kind: node.type.replace(/_(declaration|definition|item)$/, ''),
        startLine: node.startPosition.row + 1,
        endLine: Math.max(node.startPosition.row + 1, node.endPosition.row + 1),
        startIndex: node.startIndex,
        endIndex: node.endIndex,
        signature: node.text.split('\n', 1)[0]?.split('{', 1)[0]?.trim().slice(0, 160),
      });
    }
  }
  if (depth >= 4) return;
  for (const child of node.namedChildren) {
    walkTreeSymbols(child, out, depth + 1, includeBindings);
  }
}

/** A line that continues a declaration header (`extends` / `implements` / Rust `where`). */
const HEADER_CONTINUATION_RE = /^(?:extends|implements|where)\b/;

/**
 * Deterministic fallback outline extractor when a grammar WASM is absent or ABI-incompatible.
 */
export function extractOutlineFallback(filePath: string, content: string): SymbolRange[] {
  const lines = content.split(/\r?\n/);
  const ext = extname(filePath).toLowerCase();
  const symbols: SymbolRange[] = [];

  // `braceless`: the declaration may legally end without a `{…}` body (TS `const` arrow, `type`).
  const patterns: readonly {
    readonly kind: string;
    readonly re: RegExp;
    readonly braceless?: true;
  }[] =
    ext === '.py'
      ? [
          { kind: 'class', re: /^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)/ },
          { kind: 'function', re: /^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)/ },
        ]
      : ext === '.rs'
        ? [
            {
              kind: 'function',
              re: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/,
            },
            {
              kind: 'struct',
              re: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)/,
            },
            { kind: 'enum', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_][A-Za-z0-9_]*)/ },
            { kind: 'trait', re: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_][A-Za-z0-9_]*)/ },
            {
              kind: 'impl',
              re: /^\s*impl(?:<[^>]*>)?\s+(?:[A-Za-z_][A-Za-z0-9_:]*\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/,
            },
          ]
        : ext === '.go'
          ? [
              { kind: 'function', re: /^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_][A-Za-z0-9_]*)/ },
              { kind: 'type', re: /^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(?:struct|interface)\b/ },
            ]
          : [
              {
                kind: 'class',
                re: /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/,
              },
              { kind: 'interface', re: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
              {
                kind: 'type',
                re: /^\s*(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/,
                braceless: true,
              },
              { kind: 'enum', re: /^\s*(?:export\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/ },
              {
                kind: 'function',
                re: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/,
              },
              {
                kind: 'function',
                re: /^\s*(?:export\s+)?const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s*)?\([^)]*\)\s*(?::[^=]+)?=>/,
                braceless: true,
              },
              {
                kind: 'method',
                re: /^\s{2,4}(?:public|private|protected|async|static|readonly|\s)*([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^;]*\)\s*(?::[^{]+)?\{/,
              },
            ];

  const lineStarts: number[] = [];
  const lineEnds: number[] = [];
  {
    let offset = 0;
    for (let i = 0; i < lines.length; i += 1) {
      lineStarts.push(offset);
      const len = (lines[i] ?? '').length;
      const end = offset + len;
      lineEnds.push(end);
      if (content[end] === '\r' && content[end + 1] === '\n') {
        offset = end + 2;
      } else if (content[end] === '\n') {
        offset = end + 1;
      } else {
        offset = end;
      }
    }
  }

  const lineNumberForOffset = (off: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if ((lineStarts[mid] ?? 0) <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  /**
   * Finds the exact closing `}` offset of a brace-delimited symbol starting at `startOffset`,
   * skipping string literals and comments. Returns `null` if no balanced brace block is found, or
   * when the first `{` cannot be proven to open the body: it sits inside the parameter list /
   * brackets / generics (`f(x = { a: 1 }) {`, `Promise<{ a: 1 }>`) or directly follows a type or
   * assignment operator (`): { a: 1 } {`, `type T = {`). Callers then omit offsets, so symbol
   * rollback refuses with `unsupported_span` instead of splicing a partial declaration. Returns
   * `'ended'` instead when the declaration provably ended before any body (`;`, or a brace-less
   * line followed by another statement, only when `mayBeBraceless`: a `const` arrow binding or a
   * `type` alias): it then encloses nothing after it, whereas after `null` its extent is unknown.
   * A header left on `function` or `class` is never `'ended'`: an unfinished expression header has
   * an unknown extent, and so has a line that opens with a continuing operator (`%`, `^`, `!=`, a
   * call / index / tagged template, `in`, `instanceof`). For a brace-less-capable declaration, a
   * `{` on a later line opens the body only while the scanner still waits for one (right after
   * `=>`); after an arrow's expression body it returns `null`, so a standalone block is never
   * spliced into the arrow's span.
   */
  const findBraceSpan = (
    startIdx: number,
    startOffset: number,
    mayBeBraceless: boolean,
  ): { readonly endLine: number; readonly endIndex: number } | 'ended' | null => {
    const REGEX_PREFIX_KEYWORDS = new Set([
      'return',
      'case',
      'throw',
      'in',
      'typeof',
      'void',
      'delete',
      'new',
      'yield',
      'await',
      'else',
      'do',
      'instanceof',
    ]);
    const isEcmascript =
      ext === '.js' ||
      ext === '.jsx' ||
      ext === '.mjs' ||
      ext === '.cjs' ||
      ext === '.ts' ||
      ext === '.tsx' ||
      ext === '.mts' ||
      ext === '.cts';
    const isLineTerminator = (c: string): boolean =>
      c === '\n' || (isEcmascript && (c === '\r' || c === '\u2028' || c === '\u2029'));
    let depth = 0;
    let sawOpen = false;
    let quote: string | null = null;
    let inLineComment = false;
    let inBlockComment = false;
    let parenDepth = 0;
    let angleDepth = 0;
    let prevSignificant = '';
    let prevWasIncDec = false;
    let prevWasRegexLiteral = false;
    let prevWasPostfixBang = false;
    let prevWasAmbiguousBang = false;
    let sawNewlineSinceToken = false;
    let prevWord = '';
    let prevWordAfterDot = false;
    let currentWord = '';
    let currentWordAfterDot = false;
    // Just after a top-level `=>`: the next token is either the arrow's block body (`{`) or the
    // start of its expression body.
    let awaitingArrowBody = false;
    // The latest top-level arrow already has an expression body, so a later `{` on a new line is
    // not that arrow's body (a standalone block, or a class / function expression body whose
    // owner this scanner cannot tell apart).
    let arrowExprBody = false;
    const firstLineEnd = lineEnds[startIdx] ?? content.length;

    for (let j = startOffset; j < content.length; j += 1) {
      const ch = content[j] as string;
      const next = content[j + 1];
      if (inLineComment) {
        if (isLineTerminator(ch)) {
          inLineComment = false;
          sawNewlineSinceToken = true;
        }
        continue;
      }
      if (inBlockComment) {
        if (isLineTerminator(ch)) sawNewlineSinceToken = true;
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          j += 1;
        }
        continue;
      }
      if (quote !== null) {
        if (ch === '\\') {
          j += 1;
          continue;
        }
        // A template interpolation can hold nested templates and braces whose boundaries this
        // scanner does not track: omit exact offsets rather than publish a partial span.
        if (quote === '`' && ch === '$' && next === '{') return null;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && next === '/') {
        inLineComment = true;
        j += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        inBlockComment = true;
        j += 1;
        continue;
      }
      if (mayBeBraceless && !sawOpen && parenDepth === 0 && angleDepth === 0 && !/\s/.test(ch)) {
        // A next-line `{` opens the body only while the scanner still waits for one (right after
        // `=>`, or a function / class header); after an arrow's expression body the boundary is
        // unknown, so no offsets.
        if (ch === '{' && sawNewlineSinceToken && arrowExprBody && !awaitingArrowBody) return null;
        if (awaitingArrowBody) {
          awaitingArrowBody = false;
          arrowExprBody = ch !== '{';
        }
        if (ch === '>' && prevSignificant === '=') {
          awaitingArrowBody = true;
          arrowExprBody = false;
        }
      }
      // Before the body opens, a new line that neither continues an expression (the previous
      // token or this one is an operator / separator) nor opens the body (`{`, Allman style) means
      // the declaration ended without a brace (`const f = () => 1` then `function g() {…}`): the
      // next `{` belongs to another declaration, so no offsets. Only the first non-whitespace
      // character after the line break decides (indentation and blank lines are skipped). A header
      // continuation keyword (`class A` / `extends Base {`) keeps scanning; a declaration that
      // always has a body (class, function, …) is never "ended" here: its extent is unknown.
      if (
        !sawOpen &&
        sawNewlineSinceToken &&
        !/\s/.test(ch) &&
        parenDepth === 0 &&
        angleDepth === 0 &&
        ch !== '{' &&
        !/[.,?:|&+\-*/=<>)\]]/.test(ch) &&
        !/[,([{=>:|&<?.+\-*/!~^%]/.test(prevSignificant) &&
        !HEADER_CONTINUATION_RE.test(content.slice(j, j + 12))
      ) {
        // A header that ends on a bare `function` or `class` keyword (including `async function`)
        // is an unfinished expression header (`const f = () => function`): extent unknown. After a
        // dot it is a property name (`handlers.function`), so the declaration did end.
        const unfinishedHeader =
          (prevWord === 'function' || prevWord === 'class') && !prevWordAfterDot;
        // A line that opens with a tagged template, a call/index, a binary operator this branch
        // still sees (`%`, `^`, `!=` / `!==`) or a keyword operator continues the expression (no
        // ASI here): the extent is unknown, never "ended".
        const continuesExpression =
          ch === '`' ||
          ch === '(' ||
          ch === '[' ||
          ch === '%' ||
          ch === '^' ||
          (ch === '!' && next === '=') ||
          /^(?:in|instanceof)(?![\w$])/.test(content.slice(j, j + 11));
        if (mayBeBraceless && !unfinishedHeader && !continuesExpression) return 'ended';
        return null;
      }
      if (ch === '/') {
        const lastWord = currentWord || prevWord;
        const lastWordAfterDot = currentWord ? currentWordAfterDot : prevWordAfterDot;
        const canStartRegex =
          !prevWasIncDec &&
          !prevWasPostfixBang &&
          !prevWasAmbiguousBang &&
          (prevSignificant === '' ||
            /[({[,;:!?=+\-*&|^~<>]/.test(prevSignificant) ||
            (!lastWordAfterDot && REGEX_PREFIX_KEYWORDS.has(lastWord)));
        if (canStartRegex) {
          // Scan regex literal (`[...]` character class protects `/` and `}`); fail closed if unclosed on line.
          let inClass = false;
          let closed = false;
          for (let k = j + 1; k < content.length; k += 1) {
            const rc = content[k] as string;
            if (isLineTerminator(rc)) break;
            if (rc === '\\') {
              k += 1;
              continue;
            }
            if (rc === '[') {
              inClass = true;
              continue;
            }
            if (rc === ']' && inClass) {
              inClass = false;
              continue;
            }
            if (rc === '/' && !inClass) {
              j = k;
              closed = true;
              break;
            }
          }
          if (!closed) return null;
          prevSignificant = '/';
          prevWasIncDec = false;
          prevWasRegexLiteral = true;
          prevWasPostfixBang = false;
          prevWasAmbiguousBang = false;
          sawNewlineSinceToken = false;
          prevWord = '';
          prevWordAfterDot = false;
          currentWord = '';
          currentWordAfterDot = false;
          continue;
        }
        // After `)` (e.g. `if (x) /[}]/`), `)!` (`if (x) !/[}]/` vs `fn()! / 2`), `++`/`--`
        // (postfix `x++ / 2`), or contextual `of` (`return of / 2` vs `for (x of /re/)`), `/` is
        // ambiguous without a full parser. Fail closed when the same line contains another `/`.
        if (
          prevWasIncDec ||
          prevWasAmbiguousBang ||
          prevSignificant === ')' ||
          (!lastWordAfterDot && lastWord === 'of')
        ) {
          const nl = content.indexOf('\n', j + 1);
          const lineRest = content.slice(j + 1, nl === -1 ? content.length : nl);
          if (lineRest.includes('/')) return null;
        }
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        prevSignificant = ch;
        prevWasIncDec = false;
        prevWasRegexLiteral = false;
        prevWasPostfixBang = false;
        prevWasAmbiguousBang = false;
        sawNewlineSinceToken = false;
        prevWord = '';
        prevWordAfterDot = false;
        currentWord = '';
        currentWordAfterDot = false;
        quote = ch;
        continue;
      }
      if (!sawOpen) {
        if (ch === '(' || ch === '[') parenDepth += 1;
        else if (ch === ')' || ch === ']') parenDepth = Math.max(0, parenDepth - 1);
        else if (parenDepth === 0 && ch === '<') angleDepth += 1;
        else if (
          parenDepth === 0 &&
          ch === '>' &&
          prevSignificant !== '=' &&
          prevSignificant !== '-'
        )
          angleDepth = Math.max(0, angleDepth - 1);
        if (ch === '{' && (parenDepth > 0 || angleDepth > 0 || /[:|&,<(=[?]/.test(prevSignificant)))
          return null;
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        if (!currentWord) currentWordAfterDot = prevSignificant === '.';
        currentWord += ch;
        prevSignificant = ch;
        prevWasIncDec = false;
        prevWasRegexLiteral = false;
        prevWasPostfixBang = false;
        prevWasAmbiguousBang = false;
        sawNewlineSinceToken = false;
      } else if (!/\s/.test(ch)) {
        const lastWord = currentWord || prevWord;
        const lastWordAfterDot = currentWord ? currentWordAfterDot : prevWordAfterDot;
        const nextWasPostfixBang: boolean =
          ch === '!' &&
          !sawNewlineSinceToken &&
          (prevWasPostfixBang ||
            prevWasRegexLiteral ||
            prevSignificant === ']' ||
            prevSignificant === "'" ||
            prevSignificant === '"' ||
            prevSignificant === '`' ||
            (/[A-Za-z0-9_$]/.test(prevSignificant) &&
              (lastWordAfterDot || !REGEX_PREFIX_KEYWORDS.has(lastWord))));
        const nextWasAmbiguousBang: boolean =
          ch === '!' && !sawNewlineSinceToken && (prevSignificant === ')' || prevWasAmbiguousBang);
        if (currentWord) {
          prevWord = currentWord;
          prevWordAfterDot = currentWordAfterDot;
          currentWord = '';
          currentWordAfterDot = false;
        } else {
          prevWord = '';
          prevWordAfterDot = false;
        }
        prevWasIncDec =
          !prevWasIncDec &&
          ((ch === '+' && prevSignificant === '+') || (ch === '-' && prevSignificant === '-'));
        prevWasRegexLiteral = false;
        prevWasPostfixBang = nextWasPostfixBang;
        prevWasAmbiguousBang = nextWasAmbiguousBang;
        prevSignificant = ch;
        sawNewlineSinceToken = false;
      } else {
        if (isLineTerminator(ch)) sawNewlineSinceToken = true;
        if (currentWord) {
          prevWord = currentWord;
          prevWordAfterDot = currentWordAfterDot;
          currentWord = '';
          currentWordAfterDot = false;
        }
      }
      if (ch === '{') {
        depth += 1;
        sawOpen = true;
      } else if (ch === '}') {
        depth -= 1;
        if (sawOpen && depth <= 0) {
          return { endLine: lineNumberForOffset(j), endIndex: j + 1 };
        }
      } else if (!sawOpen && j > firstLineEnd && ch === '\n') {
        // Multi-line signatures can place `{` on a later line; stop only if we hit `;` before `{`.
      } else if (!sawOpen && ch === ';' && parenDepth === 0 && angleDepth === 0) {
        return 'ended';
      } else if (!sawOpen && ch === ';') {
        return null;
      }
    }
    return null;
  };

  const findIndentBlockEnd = (startIdx: number): number => {
    const first = lines[startIdx] ?? '';
    const baseIndent = first.length - first.trimStart().length;
    let lastNonEmpty = startIdx + 1;
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      const line = lines[i] ?? '';
      if (!line.trim()) continue;
      const indent = line.length - line.trimStart().length;
      if (indent <= baseIndent) break;
      lastNonEmpty = i + 1;
    }
    return lastNonEmpty;
  };

  /**
   * True only when indentation alone provably bounds the Python block `startIdx..endLine`: a
   * single-line header ending in `:` (no `;`, no decorator above it), an indented body, no
   * triple-quoted string or `\` continuation inside (either can hold lines at any indent), and a
   * block that ends at real code (not a comment or a closing bracket, which may sit at a lower
   * indent inside the declaration). Anything else gets no offsets (`unsupported_span`).
   */
  const isReliableIndentSpan = (startIdx: number, endLine: number): boolean => {
    const header = (lines[startIdx] ?? '').replace(/\s+#.*$/, '').trimEnd();
    if (header.includes(';') || !header.endsWith(':')) return false;
    if (endLine <= startIdx + 1) return false;
    for (let k = startIdx - 1; k >= 0; k -= 1) {
      const prev = (lines[k] ?? '').trim();
      if (!prev || prev.startsWith('#')) continue;
      if (prev.startsWith('@')) return false;
      break;
    }
    for (let k = startIdx; k < endLine; k += 1) {
      const body = lines[k] ?? '';
      if (body.includes('"""') || body.includes("'''") || /\\\s*$/.test(body)) return false;
    }
    const first = lines[startIdx] ?? '';
    const baseIndent = first.length - first.trimStart().length;
    for (let k = endLine; k < lines.length; k += 1) {
      const raw = lines[k] ?? '';
      const next = raw.trim();
      if (!next) continue;
      if (/^[)\]}]/.test(next)) return false;
      // A dedented comment ends the scan early: the block continues if indented code follows.
      if (next.startsWith('#')) continue;
      return raw.length - raw.trimStart().length <= baseIndent;
    }
    return true;
  };

  /**
   * True when indentation provably bounds where the Python block `startIdx..endLine` ends, so it
   * can stand as the owner range of declarations inside it (start offsets are not needed here):
   * the header opens no bracket it does not close and ends without a `\` continuation (a
   * multi-line base list or parameter list ends the indent scan at its dedented `):`), the scan
   * did not stop inside a triple-quoted string (a string line at any indent ends it early) or
   * after a `\` continuation, and the next code line does not start with a closing bracket.
   * Otherwise the symbol is `extentUnknown`: rewinds refuse anything at or after its start.
   */
  const isIndentExtentKnown = (startIdx: number, endLine: number): boolean => {
    const header = (lines[startIdx] ?? '').replace(/\s+#.*$/, '').trimEnd();
    let open = 0;
    for (const c of header) {
      if (c === '(' || c === '[' || c === '{') open += 1;
      else if (c === ')' || c === ']' || c === '}') open -= 1;
    }
    if (open > 0 || header.endsWith('\\')) return false;
    let inDouble = false;
    let inSingle = false;
    for (let k = startIdx; k < Math.max(endLine, startIdx + 1); k += 1) {
      const body = lines[k] ?? '';
      if ((body.split('"""').length - 1) % 2 === 1) inDouble = !inDouble;
      if ((body.split("'''").length - 1) % 2 === 1) inSingle = !inSingle;
    }
    if (inDouble || inSingle) return false;
    if (/\\\s*$/.test(lines[Math.max(endLine, startIdx + 1) - 1] ?? '')) return false;
    for (let k = Math.max(endLine, startIdx + 1); k < lines.length; k += 1) {
      const next = (lines[k] ?? '').trim();
      if (!next || next.startsWith('#')) continue;
      return !/^[)\]}]/.test(next);
    }
    return true;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    for (const pat of patterns) {
      const m = line.match(pat.re);
      if (m?.[1]) {
        const name = m[1];
        if (
          name === 'if' ||
          name === 'for' ||
          name === 'while' ||
          name === 'switch' ||
          name === 'catch'
        ) {
          continue;
        }
        const leadingWs = line.length - line.trimStart().length;
        const startOffset = (lineStarts[i] ?? 0) + leadingWs;
        if (ext === '.py') {
          const endLine = findIndentBlockEnd(i);
          // The line range always feeds the working set; offsets only when provably complete.
          const hasReliableSpan = isReliableIndentSpan(i, endLine);
          symbols.push({
            name,
            kind: pat.kind,
            startLine: i + 1,
            endLine: Math.max(i + 1, endLine),
            ...(hasReliableSpan
              ? { startIndex: startOffset, endIndex: lineEnds[endLine - 1] ?? content.length }
              : {}),
            // Without a provable end its owner range is unknown: declarations after its start may
            // sit inside it even when the indent scan stopped early (`class A(\n  Base,\n):`).
            ...(!hasReliableSpan && !isIndentExtentKnown(i, endLine)
              ? { extentUnknown: true as const }
              : {}),
            signature: line.split('{', 1)[0]?.trim().slice(0, 160),
          });
        } else {
          const found = findBraceSpan(i, startOffset, pat.braceless === true);
          const span = found === 'ended' ? null : found;
          const endLine = span ? span.endLine : Math.min(lines.length, i + 1);
          symbols.push({
            name,
            kind: pat.kind,
            startLine: i + 1,
            endLine: Math.max(i + 1, endLine),
            ...(span ? { startIndex: startOffset, endIndex: span.endIndex } : {}),
            ...(found === null ? { extentUnknown: true as const } : {}),
            signature: line.split('{', 1)[0]?.trim().slice(0, 160),
          });
        }
        break;
      }
    }
  }
  return symbols;
}

/**
 * Tree-sitter outline of `content` (regex/line fallback when the grammar is missing).
 * `includeFunctionBindings` also reports `const Foo = () => …` style bindings (kind
 * `function_binding`), used by AST-scoped symbol rollback for components; off by default so the
 * working-set outline is unchanged.
 */
export async function extractFileOutline(
  filePath: string,
  content: string,
  options: { readonly includeFunctionBindings?: boolean } = {},
): Promise<SymbolRange[]> {
  const ext = extname(filePath).toLowerCase();
  const grammar = EXT_TO_GRAMMAR[ext];
  if (!grammar) {
    return extractOutlineFallback(filePath, content);
  }
  try {
    const lang = await getLanguage(grammar);
    const runtime = await ensureTreeSitterReady();
    if (!lang || !runtime) {
      return extractOutlineFallback(filePath, content);
    }
    const parser = new runtime.Parser();
    try {
      parser.setLanguage(lang);
      const tree = parser.parse(content);
      if (!tree) {
        return extractOutlineFallback(filePath, content);
      }
      try {
        const out: SymbolRange[] = [];
        walkTreeSymbols(tree.rootNode, out, 0, options.includeFunctionBindings === true);
        return out.length > 0 ? out : extractOutlineFallback(filePath, content);
      } finally {
        tree.delete();
      }
    } finally {
      parser.delete();
    }
  } catch {
    return extractOutlineFallback(filePath, content);
  }
}

const FILE_EXT_PATH_RE =
  /(?:[A-Za-z]:\\|\/)?(?:[A-Za-z0-9_.-]+[\\/])*[A-Za-z0-9_.-]+\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|rs|py|go|json|md|sql|css)\b/g;

function extractCandidatePaths(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(FILE_EXT_PATH_RE)) {
    const raw = m[0]?.trim();
    if (raw) found.add(raw);
  }
  return [...found];
}

async function locateTouchedPath(root: string, path: string): Promise<string> {
  if (!/^[\w.-]+$/.test(path) || (await Bun.file(resolve(root, path)).exists())) return path;
  const rg = ToolManager.resolveRipgrep();
  if (!rg) return path;
  try {
    const process = Bun.spawn([rg, '--no-config', '--files', '--sort', 'path', '--glob', path], {
      cwd: root,
      stdout: 'pipe',
      stderr: 'ignore',
      signal: AbortSignal.timeout(350),
    });
    const result = (await new Response(process.stdout).text()).trim().split(/\r?\n/);
    return (await process.exited) === 0 && result.length === 1 && result[0] ? result[0] : path;
  } catch {
    return path;
  }
}

function resolveInsideWorktree(
  worktreeRoot: string,
  rawPath: string,
): { abs: string; rel: string } | null {
  const resolvedRoot = resolve(worktreeRoot);
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(resolvedRoot, rawPath);
  const rel = relative(resolvedRoot, abs);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return null;
  }
  return { abs, rel: rel.replaceAll('\\', '/') };
}

function extractToolPayloadPaths(payload: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ['path', 'filePath', 'file_path', 'targetPath']) {
    const val = payload[key];
    if (typeof val === 'string' && val.trim()) out.push(val.trim());
  }
  for (const arrKey of ['paths', 'files', 'matchedFiles']) {
    const arr = payload[arrKey];
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (typeof entry === 'string' && entry.trim()) out.push(entry.trim());
      }
    }
  }
  if (Array.isArray(payload.matches)) {
    for (const entry of payload.matches) {
      if (typeof entry === 'object' && entry !== null) {
        const rec = entry as Record<string, unknown>;
        const p = rec.path ?? rec.filePath ?? rec.file;
        if (typeof p === 'string' && p.trim()) out.push(p.trim());
      }
    }
  }
  const textFields = [
    typeof payload.toolName === 'string' ? payload.toolName : '',
    typeof payload.title === 'string' ? payload.title : '',
    typeof payload.summary === 'string' ? payload.summary : '',
    typeof payload.patch === 'string' ? payload.patch : '',
  ].join(' ');
  out.push(...extractCandidatePaths(textFields));
  return [...new Set(out)];
}

export interface AstWorkingSetLedgerOptions {
  readonly cache?: LocalCache;
  readonly tokenCounter: TokenCounter;
}

/** @primitive AstWorkingSetLedger
 * @invariants Worktree-contained reads are bounded; parser assets are probed only on a touch
 * (`fs_read`, `rg_search`, `fs_write`, `apply_patch`), falling back deterministically if WASMs are absent.
 * @consumers DurableChatService, SemanticSnapshotBuilder, BackgroundCompactor
 */
export class AstWorkingSetLedger {
  private readonly cache?: LocalCache;
  private readonly tokenCounter: TokenCounter;
  private readonly threadFiles = new Map<string, Map<string, SymbolRange[]>>();
  private readonly latestScope = new Map<string, string>();

  constructor(options: AstWorkingSetLedgerOptions) {
    this.cache = options.cache;
    this.tokenCounter = options.tokenCounter;
  }

  private scope(threadId: string, root?: string): string {
    return root
      ? JSON.stringify([threadId, resolve(root)])
      : (this.latestScope.get(threadId) ?? threadId);
  }

  getFileCount(threadId: string, root?: string): number {
    return this.threadFiles.get(this.scope(threadId, root))?.size ?? 0;
  }

  getSymbols(threadId: string, filePath: string, root?: string): readonly SymbolRange[] {
    const normalized = filePath.replaceAll('\\', '/');
    return this.threadFiles.get(this.scope(threadId, root))?.get(normalized) ?? [];
  }

  /** Lists tracked `(filePath, symbolName, lineStart, lineEnd)` entries sorted deterministically by file path. */
  listEntries(threadId: string, root?: string): readonly AstWorkingSetEntry[] {
    const files = this.threadFiles.get(this.scope(threadId, root));
    if (!files || files.size === 0) return [];
    const entries: AstWorkingSetEntry[] = [];
    for (const [filePath, symbols] of [...files.entries()].sort(([a], [b]) =>
      a < b ? -1 : a === b ? 0 : 1,
    )) {
      for (const sym of symbols) {
        entries.push({
          filePath,
          symbolName: sym.name,
          kind: sym.kind,
          lineStart: sym.startLine,
          lineEnd: sym.endLine,
          ...(sym.signature ? { signature: sym.signature } : {}),
        });
      }
    }
    return entries;
  }

  async recordFileTouch(input: {
    readonly threadId: string;
    readonly filePath: string;
    readonly worktreeRoot?: string;
    readonly content?: string;
  }): Promise<readonly SymbolRange[]> {
    let absPath = input.filePath;
    let displayPath = input.filePath.replaceAll('\\', '/');
    if (input.worktreeRoot) {
      const bounded = resolveInsideWorktree(input.worktreeRoot, input.filePath);
      if (!bounded) return [];
      absPath = bounded.abs;
      displayPath = bounded.rel;
    }

    const scope = this.scope(input.threadId, input.worktreeRoot);
    this.latestScope.set(input.threadId, scope);
    let symbols: SymbolRange[] = [];
    try {
      let text = input.content;
      let cacheKey: string | null = null;
      if (text === undefined) {
        if (input.worktreeRoot) {
          const [root, resolvedPath] = await Promise.all([
            realpath(input.worktreeRoot),
            realpath(absPath),
          ]);
          if (!resolveInsideWorktree(root, resolvedPath)) return [];
          absPath = resolvedPath;
        }
        const st = await stat(absPath);
        if (!st.isFile() || st.size > 512 * 1024) return [];
        cacheKey = `ast:${absPath}:${Math.floor(st.mtimeMs)}:${st.size}`;
        if (this.cache) {
          const hit = await this.cache.get<SymbolRange[]>(cacheKey);
          if (hit) {
            this.setThreadSymbols(scope, displayPath, hit);
            return hit;
          }
        }
        text = await readFile(absPath, 'utf8');
      } else {
        const digest = new Bun.CryptoHasher('sha256').update(text).digest('hex').slice(0, 16);
        cacheKey = `ast:${displayPath}:mem:${digest}:${text.length}`;
      }

      symbols = await extractFileOutline(absPath, text);
      if (this.cache && cacheKey) {
        const fullTokens = this.tokenCounter.countTokens(text);
        const outlineText = this.formatSingleFile(displayPath, symbols);
        const outlineTokens = this.tokenCounter.countTokens(outlineText);
        const saved = Math.max(0, fullTokens - outlineTokens);
        await this.cache.set(cacheKey, 'ast_outline', symbols, {
          ttlMs: 24 * 60 * 60 * 1000,
          tokensSaved: saved,
        });
      }
    } catch {
      return [];
    }

    this.setThreadSymbols(scope, displayPath, symbols);
    return symbols;
  }

  async recordToolEvent(input: {
    readonly threadId: string;
    readonly toolName?: string;
    readonly title?: string;
    readonly summary?: string;
    readonly worktreeRoot?: string;
    readonly paths?: readonly string[];
    readonly payload?: Record<string, unknown>;
  }): Promise<void> {
    if (!input.worktreeRoot) return;
    const candidates = [
      ...(input.paths ?? []),
      ...(input.payload ? extractToolPayloadPaths(input.payload) : []),
      ...extractCandidatePaths(input.title ?? ''),
      ...extractCandidatePaths(input.summary ?? ''),
    ];
    for (const candidate of [...new Set(candidates)].slice(0, 16)) {
      await this.recordFileTouch({
        threadId: input.threadId,
        filePath: await locateTouchedPath(input.worktreeRoot, candidate),
        worktreeRoot: input.worktreeRoot,
      });
    }
  }

  async rehydrateFromRows(input: {
    readonly threadId: string;
    readonly rows: readonly HandoffSourceRow[];
    readonly worktreeRoot?: string;
  }): Promise<void> {
    if (!input.worktreeRoot) return;
    const seen = new Set<string>();
    for (const row of input.rows.slice(-256)) {
      if (
        row.kind !== 'tool.call' &&
        row.kind !== 'tool.update' &&
        row.kind !== 'tool_call' &&
        row.kind !== 'tool_result' &&
        row.kind !== 'file_diff'
      ) {
        continue;
      }
      let payload: Record<string, unknown> = {};
      try {
        payload = JSON.parse(row.payloadJson) as Record<string, unknown>;
      } catch {
        continue;
      }
      for (const path of extractToolPayloadPaths(payload)) {
        if (seen.has(path)) continue;
        seen.add(path);
        if (seen.size > 24) return;
        if (
          this.threadFiles
            .get(this.scope(input.threadId, input.worktreeRoot))
            ?.has(path.replaceAll('\\', '/'))
        )
          continue;
        await this.recordFileTouch({
          threadId: input.threadId,
          filePath: path,
          worktreeRoot: input.worktreeRoot,
        });
      }
    }
  }

  annotateHunkSymbol(
    threadId: string,
    filePath: string,
    startLine: number,
    root?: string,
  ): string | null {
    const symbols = this.getSymbols(threadId, filePath, root);
    let best: SymbolRange | null = null;
    for (const sym of symbols) {
      if (startLine >= sym.startLine && startLine <= sym.endLine) {
        if (!best || sym.endLine - sym.startLine < best.endLine - best.startLine) {
          best = sym;
        }
      }
    }
    return best ? `${best.name} [L${best.startLine}-${best.endLine}]` : null;
  }

  formatWorkingSet(threadId: string, maxTokens = 300, root?: string): string {
    const files = this.threadFiles.get(this.scope(threadId, root));
    if (!files || files.size === 0) return '';
    const lines: string[] = [];
    let usedTokens = 0;
    for (const [path, symbols] of [...files.entries()].sort(([a], [b]) =>
      a < b ? -1 : a === b ? 0 : 1,
    )) {
      const line = this.formatSingleFile(path, symbols);
      const cost = this.tokenCounter.countTokens(line) + 1;
      if (usedTokens + cost > maxTokens) continue;
      lines.push(line);
      usedTokens += cost;
    }
    return lines.join('\n');
  }

  private setThreadSymbols(threadId: string, displayPath: string, symbols: SymbolRange[]): void {
    let map = this.threadFiles.get(threadId);
    if (!map) {
      map = new Map();
      this.threadFiles.set(threadId, map);
    }
    map.delete(displayPath);
    map.set(displayPath, symbols);
    if (map.size > 128) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }

  private formatSingleFile(displayPath: string, symbols: readonly SymbolRange[]): string {
    if (symbols.length === 0) return `- ${displayPath}`;
    const preview = symbols
      .slice(0, 8)
      .map((s) => `${s.signature || s.name} [L${s.startLine}-${s.endLine}]`)
      .join(', ');
    const more = symbols.length > 8 ? ` (+${symbols.length - 8})` : '';
    return `- ${displayPath}: ${preview}${more}`;
  }
}
