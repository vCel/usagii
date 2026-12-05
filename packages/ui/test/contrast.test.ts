import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUILTIN_THEMES,
  type BuiltinThemeId,
  COLOR_TOKEN_VARS,
  type ColorTokenVar,
  compositeOver,
  evaluateThemeContrast,
  GLASS_BLURRED_INK_COVERAGE,
  parseCssColor,
  STRUCTURAL_TOKENS,
  type ThemeColorMap,
  wcagContrastRatio,
} from '@usagii/shared';
import { build, type UserConfig } from 'vite';
import { GLASS_EFFECTS } from '../../shared/src/theme-tokens';
import uiViteConfig from '../vite.config';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(TEST_DIR, '..');
const TOKENS_CSS_PATH = join(UI_ROOT, 'src', 'styles', 'tokens.css');
const INDEX_CSS_PATH = join(UI_ROOT, 'src', 'styles', 'index.css');
// Tracked snapshot of the approved values from the local-only docs/design/mocks/tokens.html.
const APPROVED_TOKENS_PATH = join(TEST_DIR, 'fixtures', 'approved-tokens.css');

interface CssRuleNode {
  readonly prelude: string;
  readonly mediaQuery: string | null;
  readonly declarations: ReadonlyMap<string, string>;
  readonly children: readonly CssRuleNode[];
  readonly order: number;
}

interface ParsedStylesheet {
  readonly rules: readonly CssRuleNode[];
  readonly atStatements: readonly string[];
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function normalizeWhitespace(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function normalizeSelector(selector: string): string {
  return normalizeWhitespace(selector).replace(/'/g, '"');
}

function splitSelectors(prelude: string): string[] {
  return prelude
    .split(',')
    .map((part) => normalizeSelector(part))
    .filter((part) => part.length > 0);
}

function parseDeclarations(body: string): Map<string, string> {
  const declarations = new Map<string, string>();
  let current = '';
  let parenDepth = 0;
  let quote: string | null = null;

  const flush = (chunk: string) => {
    const trimmed = chunk.trim();
    if (!trimmed) {
      return;
    }
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) {
      return;
    }
    const prop = trimmed.slice(0, colonIdx).trim();
    const val = normalizeWhitespace(trimmed.slice(colonIdx + 1));
    if (prop && val) {
      declarations.set(prop, val);
    }
  };

  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i] ?? '';
    if (quote !== null) {
      current += ch;
      if (ch === quote && body[i - 1] !== '\\') {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '(') {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
      continue;
    }
    if (ch === ';' && parenDepth === 0) {
      flush(current);
      current = '';
      continue;
    }
    current += ch;
  }
  flush(current);
  return declarations;
}

function parseCssBlock(
  css: string,
  mediaQuery: string | null,
  counter: { value: number },
): ParsedStylesheet {
  const rules: CssRuleNode[] = [];
  const atStatements: string[] = [];
  let i = 0;

  while (i < css.length) {
    while (i < css.length && /\s/.test(css[i] ?? '')) {
      i += 1;
    }
    if (i >= css.length) {
      break;
    }

    const preludeStart = i;
    let quote: string | null = null;
    while (i < css.length) {
      const ch = css[i] ?? '';
      if (quote !== null) {
        if (ch === quote && css[i - 1] !== '\\') {
          quote = null;
        }
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '{' || ch === ';') {
        break;
      }
      i += 1;
    }

    const prelude = normalizeWhitespace(css.slice(preludeStart, i));
    if (i >= css.length) {
      break;
    }

    if (css[i] === ';') {
      if (prelude.startsWith('@')) {
        atStatements.push(prelude);
      }
      i += 1;
      continue;
    }

    // Matching '{' ... '}'
    i += 1;
    const bodyStart = i;
    let depth = 1;
    quote = null;
    while (i < css.length && depth > 0) {
      const ch = css[i] ?? '';
      if (quote !== null) {
        if (ch === quote && css[i - 1] !== '\\') {
          quote = null;
        }
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      i += 1;
    }
    const body = css.slice(bodyStart, i - 1);
    const order = counter.value;
    counter.value += 1;

    if (prelude.startsWith('@media')) {
      const nextMedia = normalizeWhitespace(prelude.slice('@media'.length));
      const nested = parseCssBlock(body, nextMedia, counter);
      rules.push({
        prelude,
        mediaQuery: nextMedia,
        declarations: new Map(),
        children: nested.rules,
        order,
      });
    } else if (
      (prelude.startsWith('@layer') || prelude.startsWith('@supports')) &&
      body.includes('{')
    ) {
      const nested = parseCssBlock(body, mediaQuery, counter);
      rules.push({
        prelude,
        mediaQuery,
        declarations: new Map(),
        children: nested.rules,
        order,
      });
    } else {
      rules.push({
        prelude,
        mediaQuery,
        declarations: parseDeclarations(body),
        children: [],
        order,
      });
    }
  }

  return { rules, atStatements };
}

function parseStylesheet(css: string): ParsedStylesheet {
  return parseCssBlock(stripCssComments(css), null, { value: 0 });
}

function flattenRules(rules: readonly CssRuleNode[]): CssRuleNode[] {
  const result: CssRuleNode[] = [];
  for (const rule of rules) {
    result.push(rule);
    if (rule.children.length > 0) {
      result.push(...flattenRules(rule.children));
    }
  }
  return result;
}

function collectDeclarations(
  parsed: ParsedStylesheet,
  predicate: (rule: CssRuleNode) => boolean,
): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of flattenRules(parsed.rules)) {
    if (predicate(rule)) {
      for (const [prop, val] of rule.declarations) {
        merged.set(prop, val);
      }
    }
  }
  return merged;
}

function hasSelector(rule: CssRuleNode, target: string): boolean {
  const normalizedTarget = normalizeSelector(target);
  return splitSelectors(rule.prelude).includes(normalizedTarget);
}

function parseFontFamilyList(value: string): string[] {
  return value
    .split(',')
    .map((entry) =>
      entry
        .trim()
        .replace(/^(['"])(.*)\1$/, '$2')
        .trim(),
    )
    .filter((entry) => entry.length > 0);
}

function buildThemeColorMap(declarations: ReadonlyMap<string, string>): ThemeColorMap {
  const map = {} as Record<ColorTokenVar, string>;
  for (const tokenVar of COLOR_TOKEN_VARS) {
    const value = declarations.get(tokenVar);
    expect(value, `missing declaration for ${tokenVar}`).toBeDefined();
    map[tokenVar] = value ?? '';
  }
  return map;
}

function resolveColorVar(value: string, scope: ReadonlyMap<string, string>): string {
  const match = /^var\(\s*(--[a-zA-Z0-9-]+)\s*\)$/.exec(value.trim());
  if (!match?.[1]) {
    return value.trim();
  }
  return scope.get(match[1]) ?? value.trim();
}

function readMockStyleBlock(): ParsedStylesheet {
  return parseStylesheet(readFileSync(APPROVED_TOKENS_PATH, 'utf8'));
}

function findFontFiles(rootDir: string): string[] {
  if (!existsSync(rootDir)) {
    return [];
  }
  const fontExtensions = new Set(['.woff', '.woff2', '.ttf', '.otf', '.eot']);
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (fontExtensions.has(extname(entry.name).toLowerCase())) {
        found.push(fullPath);
      }
    }
  };
  walk(rootDir);
  return found;
}

describe('built-in theme token parity and WCAG AA contrast (R3, R5)', () => {
  test('root defaults declare every built-in light color token matching BUILTIN_THEMES', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const rootVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, ':root'),
    );
    const parsedMap = buildThemeColorMap(rootVars);

    for (const tokenVar of COLOR_TOKEN_VARS) {
      expect(parsedMap[tokenVar].toUpperCase()).toBe(
        BUILTIN_THEMES['usagii-warm-light'][tokenVar].toUpperCase(),
      );
    }
    for (const [tokenVar, expected] of Object.entries(GLASS_EFFECTS['usagii-warm-light'])) {
      expect(rootVars.get(tokenVar)?.toLowerCase()).toBe(expected.toLowerCase());
    }
    expect(evaluateThemeContrast(parsedMap)).toEqual([]);
  });

  const modeCases: ReadonlyArray<readonly [mode: 'light' | 'dark' | 'hc', id: BuiltinThemeId]> = [
    ['light', 'usagii-warm-light'],
    ['dark', 'usagii-dark'],
    ['hc', 'high-contrast'],
  ];

  for (const [mode, themeId] of modeCases) {
    test(`[data-mode="${mode}"] matches BUILTIN_THEMES['${themeId}'] and passes WCAG AA`, () => {
      const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
      const modeVars = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      const parsedMap = buildThemeColorMap(modeVars);

      for (const tokenVar of COLOR_TOKEN_VARS) {
        expect(parsedMap[tokenVar].toUpperCase()).toBe(
          BUILTIN_THEMES[themeId][tokenVar].toUpperCase(),
        );
      }
      for (const [tokenVar, expected] of Object.entries(GLASS_EFFECTS[themeId])) {
        expect(modeVars.get(tokenVar)?.toLowerCase()).toBe(expected.toLowerCase());
      }
      expect(evaluateThemeContrast(parsedMap)).toEqual([]);
    });
  }

  test('dark reply actions, passage actions, and tooltip text meet AA on their surfaces', () => {
    const tokens = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const dark = collectDeclarations(
      tokens,
      (rule) => rule.mediaQuery === null && hasSelector(rule, '[data-mode="dark"]'),
    );
    const color = (token: string) => {
      const parsed = parseCssColor(dark.get(`--ura-${token}`) ?? '');
      if (!parsed) throw new Error(`Expected a dark color token for ${token}`);
      return parsed;
    };
    const glass = (opacity: string) => {
      const bg = color('glass-floating-bg');
      return { ...bg, a: (bg.a * Number.parseFloat(dark.get(`--ura-${opacity}`) ?? '')) / 100 };
    };
    // Worst in-app backdrop for dark glass: the canvas with blurred dense text smeared into it.
    const brightBackdrop = compositeOver(
      { ...color('fg-primary'), a: GLASS_BLURRED_INK_COVERAGE },
      color('bg-canvas'),
    );
    const passageBg = compositeOver(glass('glass-floating-opacity'), brightBackdrop);
    const hoverBg = color('quiet-action-hover-bg');
    const hoverFg = color('quiet-action-hover-fg');

    expect(wcagContrastRatio(color('quiet-action-fg'), color('bg-canvas'))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(wcagContrastRatio(hoverFg, hoverBg, color('bg-canvas'))).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio(color('passage-action-fg'), passageBg)).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio(hoverFg, hoverBg, passageBg)).toBeGreaterThanOrEqual(4.5);
    expect(
      // Tooltips mix the elevated surface at --ura-glass-tooltip-opacity (index.css).
      wcagContrastRatio(
        color('fg-primary'),
        {
          ...color('bg-elevated'),
          a: Number.parseFloat(dark.get('--ura-glass-tooltip-opacity') ?? '') / 100,
        },
        brightBackdrop,
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });

  test('safety frosted tints use 85% alpha (D9) and surface frosted uses approved alpha in light/dark and opaque black in HC', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const safetyBgVars: readonly ColorTokenVar[] = [
      '--ura-safety-warning-bg',
      '--ura-safety-error-bg',
      '--ura-safety-elevated-bg',
    ];
    const expectedSurfaceAlpha: Record<'light' | 'dark', { suffix: string; byte: number }> = {
      light: { suffix: 'ED', byte: 0xed },
      dark: { suffix: 'EF', byte: 0xef },
    };

    for (const mode of ['light', 'dark'] as const) {
      const modeVars = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      for (const tokenVar of safetyBgVars) {
        const raw = modeVars.get(tokenVar) ?? '';
        expect(raw.toUpperCase()).toMatch(/^#[0-9A-F]{6}D9$/);
        const rgba = parseCssColor(raw);
        expect(rgba).not.toBeNull();
        expect(rgba?.a ?? 0).toBeCloseTo(0xd9 / 255, 4);
      }
      const frosted = modeVars.get('--ura-surface-frosted-bg') ?? '';
      const { suffix, byte } = expectedSurfaceAlpha[mode];
      expect(frosted.toUpperCase()).toMatch(new RegExp(`^#[0-9A-F]{6}${suffix}$`));
      const frostedRgba = parseCssColor(frosted);
      expect(frostedRgba).not.toBeNull();
      expect(frostedRgba?.a ?? 0).toBeCloseTo(byte / 255, 4);
    }

    const hcVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, '[data-mode="hc"]'),
    );
    for (const tokenVar of [...safetyBgVars, '--ura-surface-frosted-bg' as const]) {
      expect((hcVars.get(tokenVar) ?? '').toUpperCase()).toBe('#000000');
    }
  });

  test('opaque element fallback tokens match approved-tokens.css snapshot and obsolete chrome/control tokens are removed', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const mock = readMockStyleBlock();
    const opaqueVars = [
      '--ura-element-opaque-rest',
      '--ura-element-opaque-hover',
      '--ura-element-opaque-selected',
    ] as const;
    const obsoleteVars = [
      '--ura-glass-chrome-bg',
      '--ura-glass-chrome-blur',
      '--ura-glass-chrome-saturation',
      '--ura-control-fill',
      '--ura-control-fill-hover',
    ] as const;

    const rootVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, ':root'),
    );
    const mockLightVars = collectDeclarations(
      mock,
      (rule) => rule.mediaQuery === null && hasSelector(rule, '[data-mode="light"]'),
    );
    for (const tokenVar of opaqueVars) {
      expect(rootVars.get(tokenVar)?.toUpperCase()).toBe(
        mockLightVars.get(tokenVar)?.toUpperCase(),
      );
    }
    for (const obsoleteVar of obsoleteVars) {
      expect(rootVars.has(obsoleteVar)).toBe(false);
    }

    for (const mode of ['light', 'dark', 'hc'] as const) {
      const modeVars = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      const mockModeVars = collectDeclarations(
        mock,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      for (const tokenVar of opaqueVars) {
        expect(modeVars.get(tokenVar)?.toUpperCase()).toBe(
          mockModeVars.get(tokenVar)?.toUpperCase(),
        );
      }
      for (const obsoleteVar of obsoleteVars) {
        expect(modeVars.has(obsoleteVar)).toBe(false);
      }
    }
  });

  test('global thin rounded arrowless scrollbar rules are backed by tokens', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const topRules = parsed.rules.filter((rule) => rule.mediaQuery === null);
    const flatRules = flattenRules(topRules);

    const starRule = topRules.find((rule) => hasSelector(rule, '*'));
    expect(starRule?.declarations.get('scrollbar-width')).toBe('var(--ura-scrollbar-width)');
    expect(starRule?.declarations.get('scrollbar-color')).toBe(
      'var(--ura-scrollbar-thumb) var(--ura-scrollbar-track)',
    );

    const supportsScrollbar = topRules.find(
      (rule) => rule.prelude === '@supports selector(::-webkit-scrollbar)',
    );
    const supportsStar = supportsScrollbar?.children.find((rule) => hasSelector(rule, '*'));
    expect(supportsStar?.declarations.get('scrollbar-width')).toBe('auto');
    expect(supportsStar?.declarations.get('scrollbar-color')).toBe('auto');

    const webkitBar = flatRules.find((rule) => hasSelector(rule, '::-webkit-scrollbar'));
    expect(webkitBar?.declarations.get('width')).toBe('var(--ura-scrollbar-size)');
    expect(webkitBar?.declarations.get('height')).toBe('var(--ura-scrollbar-size)');

    const webkitTrack = flatRules.find((rule) => hasSelector(rule, '::-webkit-scrollbar-track'));
    expect(webkitTrack?.declarations.get('background-color')).toBe('var(--ura-scrollbar-track)');

    const webkitThumb = flatRules.find((rule) => hasSelector(rule, '::-webkit-scrollbar-thumb'));
    expect(webkitThumb?.declarations.get('background-color')).toBe('var(--ura-scrollbar-thumb)');
    expect(webkitThumb?.declarations.get('border-radius')).toBe('var(--ura-scrollbar-radius)');

    const webkitButton = flatRules.find((rule) => hasSelector(rule, '::-webkit-scrollbar-button'));
    expect(webkitButton?.declarations.get('display')).toBe('none');
  });

  test('root defaults match every STRUCTURAL_TOKENS entry and HC zeroes both blurs', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const rootVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, ':root'),
    );

    for (const [tokenVar, expected] of Object.entries(STRUCTURAL_TOKENS)) {
      expect(rootVars.get(tokenVar)).toBe(expected);
    }

    const hcVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, '[data-mode="hc"]'),
    );
    expect(hcVars.get('--ura-surface-frosted-blur')).toBe('0px');
    expect(hcVars.get('--ura-safety-frosted-blur')).toBe('0px');
  });

  test('spacing, elevation shadows and type scale match the approved-tokens.css snapshot', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const mock = readMockStyleBlock();

    const rootVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, ':root'),
    );
    const mockRootVars = collectDeclarations(
      mock,
      (rule) => rule.mediaQuery === null && hasSelector(rule, ':root'),
    );

    for (const spaceVar of [
      '--ura-space-1',
      '--ura-space-2',
      '--ura-space-3',
      '--ura-space-4',
      '--ura-space-6',
      '--ura-space-8',
    ]) {
      expect(rootVars.get(spaceVar)).toBe(mockRootVars.get(spaceVar));
    }

    for (const mode of ['light', 'dark', 'hc'] as const) {
      const modeVars = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      const mockModeVars = collectDeclarations(
        mock,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      expect(modeVars.has('--ura-elevation-card')).toBe(false);
      expect(mockModeVars.has('--ura-elevation-card')).toBe(false);
      expect(modeVars.get('--ura-elevation-floating')?.toLowerCase()).toBe(
        mockModeVars.get('--ura-elevation-floating')?.toLowerCase(),
      );
    }

    const mockRules = flattenRules(mock.rules);
    const mockFontSize = (selector: string): string | undefined =>
      mockRules.find((rule) => hasSelector(rule, selector))?.declarations.get('font-size');

    expect(rootVars.get('--ura-type-heading')).toBe(mockFontSize('.type-ui-display'));
    expect(rootVars.get('--ura-type-body')).toBe(mockFontSize('.type-ui-body'));
    expect(rootVars.get('--ura-type-code')).toBe(mockFontSize('.type-code'));
    expect(rootVars.get('--ura-type-caption')).toBe(mockFontSize('.type-meta'));
    expect(rootVars.get('--ura-type-cjk')).toBe('15px');
  });
});

describe('effective accessibility overrides (R7)', () => {
  test('reduced transparency (attribute and media) makes warning, error, elevated and floating surfaces opaque with 0px blur', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));

    const expectedOpaqueSafety: Record<
      'light' | 'dark' | 'hc',
      { warning: string; error: string; elevated: string }
    > = {
      light: { warning: '#FDF1DC', error: '#FDE8E8', elevated: '#F3E8FD' },
      dark: { warning: '#2E2008', error: '#331414', elevated: '#28153B' },
      hc: { warning: '#000000', error: '#000000', elevated: '#000000' },
    };

    const verifyReducedTransparency = (
      mode: 'light' | 'dark' | 'hc',
      overrideVars: ReadonlyMap<string, string>,
    ) => {
      const baseVars = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === null && hasSelector(rule, `[data-mode="${mode}"]`),
      );
      const effective = new Map<string, string>([...baseVars, ...overrideVars]);

      expect(overrideVars.get('--ura-surface-frosted-blur')).toBe('0px');
      expect(overrideVars.get('--ura-safety-frosted-blur')).toBe('0px');
      expect((overrideVars.get('--ura-safety-warning-bg') ?? '').toUpperCase()).toBe(
        expectedOpaqueSafety[mode].warning,
      );
      expect((overrideVars.get('--ura-safety-error-bg') ?? '').toUpperCase()).toBe(
        expectedOpaqueSafety[mode].error,
      );
      expect((overrideVars.get('--ura-safety-elevated-bg') ?? '').toUpperCase()).toBe(
        expectedOpaqueSafety[mode].elevated,
      );

      const rawFloating = overrideVars.get('--ura-surface-frosted-bg');
      expect(rawFloating).toBeDefined();
      const resolvedFloating = resolveColorVar(rawFloating ?? '', effective);
      const floatingColor = parseCssColor(resolvedFloating);
      expect(floatingColor).not.toBeNull();
      expect(floatingColor?.a).toBe(1);

      for (const state of ['rest', 'hover', 'selected'] as const) {
        const rawElement = overrideVars.get(`--ura-element-fill-${state}`);
        expect(rawElement).toBe(`var(--ura-element-opaque-${state})`);
        const resolvedElement = resolveColorVar(rawElement ?? '', effective);
        const elementColor = parseCssColor(resolvedElement);
        expect(elementColor).not.toBeNull();
        expect(elementColor?.a).toBe(1);
      }

      for (const tokenVar of COLOR_TOKEN_VARS) {
        const raw = effective.get(tokenVar);
        if (raw !== undefined) {
          effective.set(tokenVar, resolveColorVar(raw, effective));
        }
      }
      expect(evaluateThemeContrast(buildThemeColorMap(effective))).toEqual([]);
    };

    for (const mode of ['light', 'dark', 'hc'] as const) {
      const attrVars = collectDeclarations(parsed, (rule) => {
        if (rule.mediaQuery !== null) {
          return false;
        }
        const selectors = splitSelectors(rule.prelude);
        if (
          selectors.includes(':where([data-reduced-transparency="true"]) [data-mode]') ||
          selectors.includes('[data-reduced-transparency="true"] [data-mode]')
        ) {
          return true;
        }
        if (mode === 'light') {
          return (
            selectors.includes('[data-reduced-transparency="true"]') ||
            selectors.includes('[data-reduced-transparency="true"][data-mode="light"]') ||
            selectors.includes('[data-reduced-transparency="true"] [data-mode="light"]')
          );
        }
        return (
          selectors.includes(`[data-reduced-transparency="true"][data-mode="${mode}"]`) ||
          selectors.includes(`[data-reduced-transparency="true"] [data-mode="${mode}"]`)
        );
      });
      verifyReducedTransparency(mode, attrVars);

      const mediaVars = collectDeclarations(parsed, (rule) => {
        if (rule.mediaQuery !== '(prefers-reduced-transparency: reduce)') {
          return false;
        }
        const selectors = splitSelectors(rule.prelude);
        if (selectors.includes('[data-mode]')) {
          return true;
        }
        if (mode === 'light') {
          return selectors.includes(':root') || selectors.includes('[data-mode="light"]');
        }
        return selectors.includes(`[data-mode="${mode}"]`);
      });
      verifyReducedTransparency(mode, mediaVars);
    }
  });

  test('reduced transparency makes floating glass and translucent element fills opaque without blur or saturation', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    for (const [media, selector] of [
      [null, '[data-reduced-transparency="true"]'],
      [null, ':where([data-reduced-transparency="true"]) [data-mode]'],
      ['(prefers-reduced-transparency: reduce)', ':root'],
      ['(prefers-reduced-transparency: reduce)', '[data-mode]'],
    ] as const) {
      const overrides = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === media && hasSelector(rule, selector),
      );
      expect(overrides.get('--ura-glass-floating-bg')).toBe('var(--ura-bg-elevated)');
      expect(overrides.get('--ura-glass-floating-opacity')).toBe('100%');
      expect(overrides.get('--ura-glass-tooltip-opacity')).toBe('100%');
      expect(overrides.get('--ura-glass-floating-blur')).toBe('0px');
      expect(overrides.get('--ura-glass-floating-saturation')).toBe('100%');
      expect(overrides.has('--ura-glass-chrome-bg')).toBe(false);
      expect(overrides.has('--ura-glass-chrome-blur')).toBe(false);
      expect(overrides.has('--ura-glass-chrome-saturation')).toBe(false);
      for (const state of ['rest', 'hover', 'selected'] as const) {
        expect(overrides.get(`--ura-element-fill-${state}`)).toBe(
          `var(--ura-element-opaque-${state})`,
        );
      }
    }
  });

  test('reduced motion (attribute and media) zeroes both durations and neutralizes opt-in shimmer and displacement', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));

    const attrMotion = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, '[data-reduced-motion="true"]'),
    );
    expect(attrMotion.get('--ura-motion-fast')).toBe('0ms');
    expect(attrMotion.get('--ura-motion-base')).toBe('0ms');

    const mediaMotion = collectDeclarations(
      parsed,
      (rule) =>
        rule.mediaQuery === '(prefers-reduced-motion: reduce)' && hasSelector(rule, ':root'),
    );
    expect(mediaMotion.get('--ura-motion-fast')).toBe('0ms');
    expect(mediaMotion.get('--ura-motion-base')).toBe('0ms');
    for (const overrides of [attrMotion, mediaMotion]) {
      expect(overrides.get('--ura-motion-spring-duration')).toBe('0ms');
      expect(overrides.get('--ura-press-duration')).toBe('0ms');
      expect(overrides.get('--ura-press-scale')).toBe('1');
    }

    const allRules = flattenRules(parsed.rules);
    const reducedMotionRules = allRules.filter(
      (rule) =>
        rule.mediaQuery === '(prefers-reduced-motion: reduce)' ||
        rule.prelude.includes('[data-reduced-motion="true"]'),
    );

    const hasNoShimmer = reducedMotionRules.some(
      (rule) => rule.declarations.get('animation') === 'none' && /shimmer/i.test(rule.prelude),
    );
    const hasNoDisplacement = reducedMotionRules.some(
      (rule) =>
        rule.declarations.get('transform') === 'none' && /displace|motion/i.test(rule.prelude),
    );
    expect(hasNoShimmer).toBe(true);
    expect(hasNoDisplacement).toBe(true);

    const hasGlobalReset = reducedMotionRules.some(
      (rule) =>
        splitSelectors(rule.prelude).some((sel) => sel === '*' || sel.endsWith(' *')) &&
        (rule.declarations.has('animation') || rule.declarations.has('transform')),
    );
    expect(hasGlobalReset).toBe(false);
  });

  test('forced-colors: active comes last, sets system colors and 0px blur, and preserves normal forced-color adjustment', () => {
    const rawCss = readFileSync(TOKENS_CSS_PATH, 'utf8');
    const parsed = parseStylesheet(rawCss);
    const allRules = flattenRules(parsed.rules);

    const forcedBlock = parsed.rules.find((rule) => rule.mediaQuery === '(forced-colors: active)');
    expect(forcedBlock).toBeDefined();

    const lastNonForcedOrder = Math.max(
      ...parsed.rules
        .filter((rule) => rule.mediaQuery !== '(forced-colors: active)')
        .map((rule) => rule.order),
    );
    expect(forcedBlock?.order ?? -1).toBeGreaterThan(lastNonForcedOrder);

    const forcedVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === '(forced-colors: active)',
    );
    expect(forcedVars.get('--ura-surface-frosted-blur')).toBe('0px');
    expect(forcedVars.get('--ura-safety-frosted-blur')).toBe('0px');
    expect(forcedVars.get('--ura-glass-floating-bg')).toBe('Canvas');
    expect(forcedVars.get('--ura-glass-floating-blur')).toBe('0px');
    expect(forcedVars.get('--ura-glass-floating-saturation')).toBe('100%');
    expect(forcedVars.has('--ura-glass-chrome-bg')).toBe(false);
    expect(forcedVars.has('--ura-control-fill')).toBe(false);
    expect(forcedVars.get('--ura-element-fill-rest')).toBe('ButtonFace');
    expect(forcedVars.get('--ura-element-fill-hover')).toBe('ButtonFace');
    expect(forcedVars.get('--ura-element-fill-selected')).toBe('ButtonFace');

    const forcedValues = [...forcedVars.values()].join(' ');
    expect(forcedValues).toContain('Canvas');
    expect(forcedValues).toContain('CanvasText');
    expect(forcedValues).toContain('Highlight');

    const disablesForcedColors = allRules.some(
      (rule) => rule.declarations.get('forced-color-adjust') === 'none',
    );
    expect(disablesForcedColors).toBe(false);
  });
});

describe('typography, CJK locale stacks and zero bundled fonts (R8)', () => {
  test('UI, code and CJK font stacks declare the required family order', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const rootVars = collectDeclarations(
      parsed,
      (rule) => rule.mediaQuery === null && hasSelector(rule, ':root'),
    );

    expect(parseFontFamilyList(rootVars.get('--ura-font-ui') ?? '')).toEqual([
      'Inter',
      'Segoe UI Variable',
      'system-ui',
      'sans-serif',
    ]);
    expect(parseFontFamilyList(rootVars.get('--ura-font-code') ?? '')).toEqual([
      'JetBrains Mono',
      'Cascadia Code',
      'Consolas',
      'monospace',
    ]);
    expect(parseFontFamilyList(rootVars.get('--ura-font-zh-hans') ?? '')).toEqual([
      'Inter',
      'Microsoft YaHei UI',
      'sans-serif',
    ]);
    expect(parseFontFamilyList(rootVars.get('--ura-font-zh-hant') ?? '')).toEqual([
      'Inter',
      'Microsoft JhengHei UI',
      'sans-serif',
    ]);
    expect(parseFontFamilyList(rootVars.get('--ura-font-ja') ?? '')).toEqual([
      'Inter',
      'Yu Gothic UI',
      'sans-serif',
    ]);
  });

  test(':lang(zh-Hans), :lang(zh-Hant) and :lang(ja) selectors bind their CJK font stack', () => {
    const parsed = parseStylesheet(readFileSync(TOKENS_CSS_PATH, 'utf8'));
    const localeBindings: ReadonlyArray<readonly [selector: string, expectedVar: string]> = [
      [':lang(zh-Hans)', 'var(--ura-font-zh-hans)'],
      [':lang(zh-Hant)', 'var(--ura-font-zh-hant)'],
      [':lang(ja)', 'var(--ura-font-ja)'],
    ];

    for (const [selector, expectedVar] of localeBindings) {
      const decls = collectDeclarations(
        parsed,
        (rule) => rule.mediaQuery === null && hasSelector(rule, selector),
      );
      const bound = decls.get('--ura-font-ui') ?? decls.get('font-family');
      expect(bound, `missing locale font binding for ${selector}`).toBe(expectedVar);
    }
  });

  test('no @font-face declarations, font URLs or packaged font files exist in UI src/public', () => {
    const tokensCss = readFileSync(TOKENS_CSS_PATH, 'utf8');
    const indexCss = readFileSync(INDEX_CSS_PATH, 'utf8');
    const combined = `${tokensCss}\n${indexCss}`;

    expect(combined).not.toMatch(/@font-face\b/i);
    expect(combined).not.toMatch(/url\s*\([^)]*(?:\.woff2?|\.ttf|\.otf|\.eot|fonts\.)/i);
    expect(combined).not.toMatch(/https?:\/\//i);

    expect(findFontFiles(join(UI_ROOT, 'src'))).toEqual([]);
    expect(findFontFiles(join(UI_ROOT, 'public'))).toEqual([]);
  });
});

describe('Tailwind v4 @theme inline alias bijection and compiled utilities (R4)', () => {
  test('index.css imports theme + utilities without preflight and defines 1:1 @theme inline aliases', () => {
    const parsed = parseStylesheet(readFileSync(INDEX_CSS_PATH, 'utf8'));

    const imports = parsed.atStatements.filter((stmt) => stmt.startsWith('@import'));
    expect(imports.some((stmt) => /tailwindcss\/theme(?:\.css)?/.test(stmt))).toBe(true);
    expect(imports.some((stmt) => /tailwindcss\/utilities(?:\.css)?/.test(stmt))).toBe(true);
    expect(imports.some((stmt) => /tailwindcss\/preflight/.test(stmt))).toBe(false);
    expect(imports.some((stmt) => /@import\s+['"]tailwindcss['"]/.test(stmt))).toBe(false);

    const themeRules = parsed.rules.filter((rule) => /^@theme\s+inline\b/.test(rule.prelude));
    expect(themeRules.length).toBeGreaterThan(0);

    const themeDecls = new Map<string, string>();
    for (const rule of themeRules) {
      for (const [prop, val] of rule.declarations) {
        themeDecls.set(prop, val);
      }
    }

    expect(themeDecls.get('--color-*')).toBe('initial');

    const colorAliases = [...themeDecls.entries()].filter(
      ([prop]) => prop.startsWith('--color-') && prop !== '--color-*',
    );
    expect(colorAliases.length).toBe(COLOR_TOKEN_VARS.length);

    for (const tokenVar of COLOR_TOKEN_VARS) {
      const suffix = tokenVar.replace(/^--ura-/, '');
      expect(themeDecls.get(`--color-${suffix}`)).toBe(`var(${tokenVar})`);
    }

    const expectedNonColorAliases: Readonly<Record<string, string>> = {
      '--spacing-1': 'var(--ura-space-1)',
      '--spacing-2': 'var(--ura-space-2)',
      '--spacing-3': 'var(--ura-space-3)',
      '--spacing-4': 'var(--ura-space-4)',
      '--spacing-6': 'var(--ura-space-6)',
      '--spacing-8': 'var(--ura-space-8)',
      '--spacing-control-height': 'var(--ura-control-height)',
      '--spacing-control-padding-block': 'var(--ura-control-padding-block)',
      '--spacing-control-padding-inline': 'var(--ura-control-padding-inline)',
      '--spacing-scrollbar-size': 'var(--ura-scrollbar-size)',
      '--radius-control': 'var(--ura-radius-control)',
      '--radius-pill': 'var(--ura-radius-pill)',
      '--radius-field': 'var(--ura-radius-field)',
      '--radius-app': 'var(--ura-radius-app)',
      '--radius-panel': 'var(--ura-radius-panel)',
      '--radius-card': 'var(--ura-radius-card)',
      '--radius-composer': 'var(--ura-radius-composer)',
      '--radius-floating': 'var(--ura-radius-floating)',
      '--radius-scrollbar': 'var(--ura-scrollbar-radius)',
      '--shadow-floating': 'var(--ura-elevation-floating)',
      '--text-display': 'var(--ura-display-size)',
      '--text-heading-size': 'var(--ura-heading-size)',
      '--text-heading': 'var(--ura-type-heading)',
      '--text-body': 'var(--ura-type-body)',
      '--text-code': 'var(--ura-type-code)',
      '--text-caption': 'var(--ura-type-caption)',
      '--text-cjk': 'var(--ura-type-cjk)',
      '--font-ui': 'var(--ura-font-ui)',
      '--font-code': 'var(--ura-font-code)',
      '--font-zh-hans': 'var(--ura-font-zh-hans)',
      '--font-zh-hant': 'var(--ura-font-zh-hant)',
      '--font-ja': 'var(--ura-font-ja)',
      '--font-weight-label': 'var(--ura-label-weight)',
      '--font-weight-display': 'var(--ura-display-weight)',
      '--font-weight-heading': 'var(--ura-heading-weight)',
      '--blur-surface': 'var(--ura-surface-frosted-blur)',
      '--blur-safety': 'var(--ura-safety-frosted-blur)',
      '--blur-glass-floating': 'var(--ura-glass-floating-blur)',
      '--ease-motion': 'var(--ura-motion-ease)',
      '--ease-spring': 'var(--ura-motion-spring)',
      '--ease-press': 'var(--ura-press-ease)',
    };

    for (const [alias, expectedValue] of Object.entries(expectedNonColorAliases)) {
      expect(themeDecls.get(alias)).toBe(expectedValue);
    }
    expect(themeDecls.has('--shadow-card')).toBe(false);
    expect(themeDecls.has('--blur-glass-chrome')).toBe(false);
    expect(themeDecls.has('--color-glass-chrome-bg')).toBe(false);
    expect(themeDecls.has('--color-control-fill')).toBe(false);
    expect(themeDecls.has('--color-control-fill-hover')).toBe(false);

    const utilityRules = parsed.rules.filter((rule) => rule.prelude.startsWith('@utility '));
    expect(
      utilityRules.some((rule) => rule.prelude === '@utility backdrop-saturate-glass-chrome'),
    ).toBe(false);
    expect(utilityRules.some((rule) => rule.prelude === '@utility font-heading-accent')).toBe(true);
    expect(utilityRules.some((rule) => rule.prelude === '@utility scrollbar-ura')).toBe(true);
    const allUtilityDeclValues = [
      ...themeDecls.values(),
      ...utilityRules.flatMap((rule) => [...rule.declarations.values()]),
    ];

    expect(allUtilityDeclValues.some((v) => v.includes('var(--ura-motion-fast)'))).toBe(true);
    expect(allUtilityDeclValues.some((v) => v.includes('var(--ura-motion-base)'))).toBe(true);
    expect(allUtilityDeclValues.some((v) => v.includes('var(--ura-focus-ring-width)'))).toBe(true);
    expect(allUtilityDeclValues.some((v) => v.includes('var(--ura-focus-ring-offset)'))).toBe(true);
    for (const tokenVar of [
      ...COLOR_TOKEN_VARS,
      ...Object.keys(STRUCTURAL_TOKENS),
      ...Object.keys(GLASS_EFFECTS['usagii-warm-light']),
    ]) {
      expect(
        allUtilityDeclValues.filter((value) => value.includes(`var(${tokenVar})`)),
        tokenVar,
      ).toHaveLength(1);
    }

    for (const value of allUtilityDeclValues) {
      expect(value).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(value).not.toMatch(/\b\d+(?:\.\d+)?(?:px|rem|em|ms)\b/);
    }
  });

  test('private Vite build emits var-backed selectors and declarations for real utility candidates', async () => {
    const fixtureDir = mkdtempSync(join(tmpdir(), 'usagii-css-fixture-'));
    try {
      const candidatesHtml =
        '<div class="bg-accent-solid text-fg-primary rounded-control p-4 font-code shadow-floating rounded-pill rounded-app rounded-panel rounded-card bg-element-fill-rest bg-element-fill-hover bg-element-fill-selected h-control-height font-label text-display font-display text-heading-size font-heading font-heading-accent scrollbar-ura rounded-scrollbar w-scrollbar-size ease-spring duration-spring scale-press stroke-icon backdrop-blur-glass-floating backdrop-saturate-glass-floating"></div>\n';
      const normalizedIndexCss = INDEX_CSS_PATH.replace(/\\/g, '/');
      const fixtureCss = `@import "${normalizedIndexCss}";\n@source "./candidates.html";\n`;
      const entryTs = "import './fixture.css';\n";

      writeFileSync(join(fixtureDir, 'candidates.html'), candidatesHtml, 'utf8');
      writeFileSync(join(fixtureDir, 'fixture.css'), fixtureCss, 'utf8');
      writeFileSync(join(fixtureDir, 'entry.ts'), entryTs, 'utf8');

      const resolvedBase: UserConfig = uiViteConfig;

      const output = await build({
        ...resolvedBase,
        configFile: false,
        root: fixtureDir,
        logLevel: 'silent',
        build: {
          ...resolvedBase.build,
          write: false,
          cssMinify: false,
          rollupOptions: {
            input: join(fixtureDir, 'entry.ts'),
          },
        },
      });

      const outputs = Array.isArray(output) ? output : [output];
      const cssAssets: string[] = [];
      for (const item of outputs) {
        if ('output' in item) {
          for (const chunk of item.output) {
            if (chunk.type === 'asset' && chunk.fileName.endsWith('.css')) {
              cssAssets.push(
                typeof chunk.source === 'string'
                  ? chunk.source
                  : new TextDecoder().decode(chunk.source),
              );
            }
          }
        }
      }

      expect(cssAssets.length).toBeGreaterThan(0);
      const emittedCss = cssAssets.join('\n');
      const emittedParsed = parseStylesheet(emittedCss);
      const emittedRules = flattenRules(emittedParsed.rules);

      const findUtilityRule = (selector: string): CssRuleNode | undefined =>
        emittedRules.find((rule) => hasSelector(rule, selector));

      const bgAccent = findUtilityRule('.bg-accent-solid');
      expect(bgAccent).toBeDefined();
      expect(bgAccent?.declarations.get('background-color')).toContain('var(--ura-accent-solid)');

      const textPrimary = findUtilityRule('.text-fg-primary');
      expect(textPrimary).toBeDefined();
      expect(textPrimary?.declarations.get('color')).toContain('var(--ura-fg-primary)');

      const roundedControl = findUtilityRule('.rounded-control');
      expect(roundedControl).toBeDefined();
      expect(roundedControl?.declarations.get('border-radius')).toContain(
        'var(--ura-radius-control)',
      );

      const pad4 = findUtilityRule('.p-4');
      expect(pad4).toBeDefined();
      expect(pad4?.declarations.get('padding')).toContain('var(--ura-space-4)');

      const fontCode = findUtilityRule('.font-code');
      expect(fontCode).toBeDefined();
      expect(fontCode?.declarations.get('font-family')).toContain('var(--ura-font-code)');

      const shadowFloating = findUtilityRule('.shadow-floating');
      expect(shadowFloating).toBeDefined();
      const shadowValues = [...(shadowFloating?.declarations.values() ?? [])].join(' ');
      expect(shadowValues).toContain('var(--ura-elevation-floating)');
      expect(shadowFloating?.declarations.has('box-shadow')).toBe(true);

      for (const [selector, property, variable] of [
        ['.rounded-pill', 'border-radius', '--ura-radius-pill'],
        ['.rounded-app', 'border-radius', '--ura-radius-app'],
        ['.rounded-panel', 'border-radius', '--ura-radius-panel'],
        ['.rounded-card', 'border-radius', '--ura-radius-card'],
        ['.rounded-scrollbar', 'border-radius', '--ura-scrollbar-radius'],
        ['.bg-element-fill-rest', 'background-color', '--ura-element-fill-rest'],
        ['.bg-element-fill-hover', 'background-color', '--ura-element-fill-hover'],
        ['.bg-element-fill-selected', 'background-color', '--ura-element-fill-selected'],
        ['.h-control-height', 'height', '--ura-control-height'],
        ['.w-scrollbar-size', 'width', '--ura-scrollbar-size'],
        ['.font-label', 'font-weight', '--ura-label-weight'],
        ['.text-display', 'font-size', '--ura-display-size'],
        ['.font-display', 'font-weight', '--ura-display-weight'],
        ['.text-heading-size', 'font-size', '--ura-heading-size'],
        ['.font-heading', 'font-weight', '--ura-heading-weight'],
        ['.font-heading-accent', 'font-style', '--ura-heading-accent-style'],
        ['.scrollbar-ura', 'scrollbar-width', '--ura-scrollbar-width'],
        ['.scrollbar-ura', 'scrollbar-color', '--ura-scrollbar-thumb'],
        ['.scrollbar-ura', 'scrollbar-color', '--ura-scrollbar-track'],
        ['.ease-spring', 'transition-timing-function', '--ura-motion-spring'],
        ['.duration-spring', 'transition-duration', '--ura-motion-spring-duration'],
        ['.scale-press', 'scale', '--ura-press-scale'],
        ['.stroke-icon', 'stroke-width', '--ura-icon-stroke'],
        ['.backdrop-blur-glass-floating', '--tw-backdrop-blur', '--ura-glass-floating-blur'],
        [
          '.backdrop-saturate-glass-floating',
          '--tw-backdrop-saturate',
          '--ura-glass-floating-saturation',
        ],
      ] as const) {
        expect(findUtilityRule(selector)?.declarations.get(property)).toContain(`var(${variable})`);
      }
    } finally {
      rmSync(fixtureDir, { recursive: true, force: true });
    }
  });
});
