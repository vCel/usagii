import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';

export interface TokenViolation {
  file: string;
  line: number;
  rule: string;
  message: string;
}

const HARDCODED_COLOR_RE =
  /(?<![\w&#-])#[0-9a-fA-F]{3,8}\b|(?<![.\w-])(?:rgba?|hsla?|oklch|oklab)\s*\(/i;
const ARBITRARY_TW_RE =
  /(?<![\w-])(?:bg|text|border|ring|fill|stroke|outline|from|via|to)-\[#|(?<![\w-])(?:p|px|py|pt|pr|pb|pl|ps|pe|m|mx|my|mt|mr|mb|ml|ms|me|w|min-w|max-w|h|min-h|max-h|size|gap|gap-x|gap-y|space-x|space-y|rounded(?:-[trblse]{1,2})?)-\[/;
const RAW_INTERACTIVE_TAG_RE = /<(?:button|input|select|textarea|dialog)(?=[\s/>]|$)/;
const LAYOUT_CHROME_RE = /\bposition\s*:\s*['"]?fixed\b|\bresize\s*:|::-webkit-scrollbar/i;
const ADHOC_MOTION_RE = /(?<![\w-])(?:transition|animate)-[a-z0-9-]+|@keyframes\b/;
const RAW_PX_RE = /\b\d+(?:\.\d+)?px\b/i;
const PRIMITIVE_CLASSLIST_RE = /\bclassList\s*=/;
const FORBIDDEN_FEATURE_IMPORT_RE =
  /\b(?:import|export)\s+(?:type\s+)?[\s\S]*?\bfrom\s*['"](@kobalte\/core(?:\/[^'"]+)?|motion(?:\/[^'"]+)?)['"]|\bimport\s*\(\s*['"](@kobalte\/core(?:\/[^'"]+)?|motion(?:\/[^'"]+)?)['"]\s*\)/g;

const FORBIDDEN_PRIMITIVE_PATH_RE =
  /(?:^|\/)(?:features|adapters|schemas|protocol|subagents|acp-manifest|generative-ui|browser-settings|ahp|m[46789]-protocol|m10-protocol|durable-protocol|turn-protocol|context-protocol|preview-protocol|preview-tabs)(?:\/|\.[cm]?tsx?$|$)/;
const DOMAIN_SCHEMA_SYMBOL_RE =
  /\b(?:BrowserState|GitDiff|SubagentStep|AgentEvent|[A-Z]\w*Schema)\b/;
const ALLOWED_SHARED_THEME_SYMBOLS = new Set([
  'BUILTIN_THEMES',
  'COLOR_TOKEN_VARS',
  'GLASS_EFFECTS',
  'LOCKED_SAFETY_TOKENS',
  'STRUCTURAL_TOKENS',
  'BuiltinThemeId',
  'ColorTokenVar',
  'ThemeColorMap',
  'ThemeSlotKind',
]);

function stripCommentsPreserveLines(source: string, isCss: boolean): string {
  let out = '';
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'" || (!isCss && ch === '`')) {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    if (!isCss && ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2);
      const stop = nl === -1 ? source.length : nl;
      out += ' '.repeat(stop - i);
      i = stop;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

function checkInlinePxStyles(filePath: string, stripped: string): TokenViolation[] {
  const violations: TokenViolation[] = [];
  const startRe = /\bstyle\s*=\s*\{\{/g;
  for (let match = startRe.exec(stripped); match !== null; match = startRe.exec(stripped)) {
    let depth = 2;
    let cursor = match.index + match[0].length;
    while (cursor < stripped.length && depth > 0) {
      const ch = stripped[cursor];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      cursor += 1;
    }
    const block = stripped.slice(match.index, cursor);
    const baseLine = lineNumberAt(stripped, match.index);
    const blockLines = block.split('\n');
    for (let offset = 0; offset < blockLines.length; offset += 1) {
      const blockLine = blockLines[offset] ?? '';
      if (RAW_PX_RE.test(blockLine)) {
        violations.push({
          file: filePath,
          line: baseLine + offset,
          rule: 'no-inline-px-style',
          message:
            'Inline style={{ ... }} contains raw px literal; use --ura-* tokens or CSS classes.',
        });
      }
    }
  }
  return violations;
}

export function checkFeatureFile(filePath: string, content: string): TokenViolation[] {
  const isCss = filePath.endsWith('.css');
  const stripped = stripCommentsPreserveLines(content, isCss);
  const violations: TokenViolation[] = [];
  const lines = stripped.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const lineText = lines[i] ?? '';
    const line = i + 1;
    if (HARDCODED_COLOR_RE.test(lineText)) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-hardcoded-color',
        message: 'Hardcoded hex/RGB/HSL color is forbidden; use --ura-* semantic tokens.',
      });
    }
    if (ARBITRARY_TW_RE.test(lineText)) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-arbitrary-tailwind',
        message: 'Arbitrary Tailwind bracket literal is forbidden; use semantic --ura-* utilities.',
      });
    }
    if (!isCss && RAW_INTERACTIVE_TAG_RE.test(lineText)) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-raw-interactive-tag',
        message: 'Raw interactive/overlay HTML tag is forbidden; use packages/ui/src/primitives/*.',
      });
    }
    if (LAYOUT_CHROME_RE.test(lineText)) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-feature-layout-chrome',
        message:
          'Layout chrome (position: fixed, resize, custom scrollbar) belongs in primitives/*.',
      });
    }
    if (ADHOC_MOTION_RE.test(lineText)) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-adhoc-motion',
        message:
          'Ad-hoc motion (transition-*, animate-*, @keyframes) belongs in primitives/motion/*.',
      });
    }
  }

  if (!isCss) {
    violations.push(...checkInlinePxStyles(filePath, stripped));
    FORBIDDEN_FEATURE_IMPORT_RE.lastIndex = 0;
    for (
      let match = FORBIDDEN_FEATURE_IMPORT_RE.exec(stripped);
      match !== null;
      match = FORBIDDEN_FEATURE_IMPORT_RE.exec(stripped)
    ) {
      const specifier = match[1] ?? match[2] ?? '';
      violations.push({
        file: filePath,
        line: lineNumberAt(stripped, match.index),
        rule: 'no-feature-restricted-import',
        message: `Direct "${specifier}" import is forbidden in features/; use packages/ui/src/primitives/* instead.`,
      });
    }
  }
  return violations;
}

function importsOnlyAllowedThemeTokens(clause: string): boolean {
  const braceMatch = /\{([\s\S]*?)\}/.exec(clause);
  if (!braceMatch?.[1]) return false;
  const specifiers = braceMatch[1]
    .split(',')
    .map((part) => part.replace(/\btype\b/g, '').trim())
    .filter((part) => part.length > 0)
    .map((part) => part.split(/\s+as\s+/)[0]?.trim() ?? '');
  return (
    specifiers.length > 0 && specifiers.every((name) => ALLOWED_SHARED_THEME_SYMBOLS.has(name))
  );
}

export function checkPrimitiveFile(filePath: string, content: string): TokenViolation[] {
  const stripped = stripCommentsPreserveLines(content, false);
  const violations: TokenViolation[] = [];
  const importRe =
    /\b(?:import|export)\s+(?:type\s+)?([\s\S]*?)\bfrom\s*['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"]([^'"]+)['"]\s*\)?/g;

  for (let match = importRe.exec(stripped); match !== null; match = importRe.exec(stripped)) {
    const clause = match[1] ?? '';
    const specifier = match[2] ?? match[3] ?? '';
    const line = lineNumberAt(stripped, match.index);
    const isForbiddenPath = FORBIDDEN_PRIMITIVE_PATH_RE.test(specifier);
    const isSharedDomain =
      (specifier === '@usagii/shared' || specifier.startsWith('@usagii/shared/')) &&
      !specifier.endsWith('/theme-tokens') &&
      !specifier.endsWith('/contrast') &&
      !importsOnlyAllowedThemeTokens(clause);
    const hasDomainSymbol = DOMAIN_SCHEMA_SYMBOL_RE.test(clause);

    if (isForbiddenPath || isSharedDomain || hasDomainSymbol) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-primitive-boundary-import',
        message: `Primitive must not import from features/, adapters/, or domain schemas ("${specifier}").`,
      });
    }
  }

  const lines = stripped.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (PRIMITIVE_CLASSLIST_RE.test(lines[i] ?? '')) {
      violations.push({
        file: filePath,
        line: i + 1,
        rule: 'no-primitive-classlist',
        message:
          'JSX classList={{ ... }} is forbidden in primitives; merge classes exclusively via cn() from packages/ui/src/lib/cn.ts.',
      });
    }
  }
  return violations;
}

function collectFiles(dir: string, extensions: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, extensions));
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function toPosixRelative(rootDir: string, filePath: string): string {
  return relative(rootDir, filePath).split(sep).join('/');
}

const CANONICAL_RADIUS_TOKENS: Readonly<Record<string, string>> = {
  '--ura-radius-row': '8px',
  '--ura-radius-control': '12px',
  '--ura-radius-floating': '14px',
  '--ura-radius-panel': '16px',
  '--ura-radius-pill': '9999px',
};

const FORBIDDEN_RADIUS_VALUES = new Set(['20px', '22px', '24px']);
const RADIUS_DECL_RE = /(--ura-radius-[a-z0-9-]+)\s*:\s*([^;]+);/g;
const FLOATING_ROLE_BLOCK_RE =
  /(\[(?:role|data-popover-surface|data-global-tooltip)="[^"]+"\]\.rounded-floating[^{]*)\{([^}]*)\}/g;

export function checkRadiusTokensFile(filePath: string, content: string): TokenViolation[] {
  const violations: TokenViolation[] = [];
  const stripped = stripCommentsPreserveLines(content, true);
  const found = new Map<string, { value: string; line: number }>();

  for (const match of stripped.matchAll(RADIUS_DECL_RE)) {
    const name = match[1] ?? '';
    const value = (match[2] ?? '').trim();
    const line = lineNumberAt(stripped, match.index ?? 0);
    found.set(name, { value, line });

    if (!(name in CANONICAL_RADIUS_TOKENS)) {
      violations.push({
        file: filePath,
        line,
        rule: 'no-deprecated-radius-token',
        message: `Deprecated or non-canonical radius token "${name}: ${value}". Use the 4-step (+ pill) scale: row (8px), control (12px), floating (14px), panel (16px), pill (9999px).`,
      });
    } else if (FORBIDDEN_RADIUS_VALUES.has(value) || value !== CANONICAL_RADIUS_TOKENS[name]) {
      violations.push({
        file: filePath,
        line,
        rule: 'invalid-radius-scale-value',
        message: `Radius token "${name}" must be "${CANONICAL_RADIUS_TOKENS[name]}" (found "${value}").`,
      });
    }
  }

  for (const [name, expected] of Object.entries(CANONICAL_RADIUS_TOKENS)) {
    if (!found.has(name)) {
      violations.push({
        file: filePath,
        line: 1,
        rule: 'missing-canonical-radius-token',
        message: `Missing required canonical radius token "${name}: ${expected}".`,
      });
    }
  }

  return violations;
}

export function checkRadiusOverridesFile(filePath: string, content: string): TokenViolation[] {
  const violations: TokenViolation[] = [];
  const stripped = stripCommentsPreserveLines(content, true);

  for (const match of stripped.matchAll(FLOATING_ROLE_BLOCK_RE)) {
    const body = match[2] ?? '';
    if (/\bborder-radius\s*:/.test(body)) {
      violations.push({
        file: filePath,
        line: lineNumberAt(stripped, match.index ?? 0),
        rule: 'no-floating-radius-override',
        message:
          'Role-based .rounded-floating border-radius overrides are forbidden; use rounded-floating (14px) or rounded-row (8px) directly.',
      });
    }
  }

  return violations;
}

export function runUiTokenChecks(rootDir: string): TokenViolation[] {
  const resolvedRoot = resolve(rootDir);
  const violations: TokenViolation[] = [];
  const featuresDir = join(resolvedRoot, 'packages/ui/src/features');
  const primitiveDirs = [
    join(resolvedRoot, 'packages/ui/src/primitives'),
    join(resolvedRoot, 'packages/ui/src/components/primitives'),
  ];

  for (const filePath of collectFiles(featuresDir, ['.ts', '.tsx', '.css'])) {
    const rel = toPosixRelative(resolvedRoot, filePath);
    violations.push(...checkFeatureFile(rel, readFileSync(filePath, 'utf8')));
  }
  for (const primitivesDir of primitiveDirs) {
    for (const filePath of collectFiles(primitivesDir, ['.ts', '.tsx'])) {
      const rel = toPosixRelative(resolvedRoot, filePath);
      violations.push(...checkPrimitiveFile(rel, readFileSync(filePath, 'utf8')));
    }
  }

  const tokensCssPath = join(resolvedRoot, 'packages/ui/src/styles/tokens.css');
  if (existsSync(tokensCssPath)) {
    violations.push(
      ...checkRadiusTokensFile(
        toPosixRelative(resolvedRoot, tokensCssPath),
        readFileSync(tokensCssPath, 'utf8'),
      ),
    );
  }
  const indexCssPath = join(resolvedRoot, 'packages/ui/src/styles/index.css');
  if (existsSync(indexCssPath)) {
    violations.push(
      ...checkRadiusOverridesFile(
        toPosixRelative(resolvedRoot, indexCssPath),
        readFileSync(indexCssPath, 'utf8'),
      ),
    );
  }
  return violations;
}

export function formatViolation(v: TokenViolation): string {
  return `${v.file}:${v.line} [${v.rule}] ${v.message}`;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const rootFlagIndex = args.indexOf('--root');
  const rootDir =
    rootFlagIndex !== -1 && args[rootFlagIndex + 1]
      ? (args[rootFlagIndex + 1] as string)
      : process.cwd();
  const violations = runUiTokenChecks(rootDir);
  if (violations.length > 0) {
    for (const violation of violations) {
      console.error(formatViolation(violation));
    }
    process.exit(1);
  }
}
