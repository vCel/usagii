import { readFileSync } from 'node:fs';

/** Token names declared in `index.css`, grouped by `@theme inline` namespace, plus every `@utility`. */
export interface ThemeTokens {
  readonly colors: ReadonlySet<string>;
  readonly spacing: ReadonlySet<string>;
  readonly radius: ReadonlySet<string>;
  readonly shadow: ReadonlySet<string>;
  readonly text: ReadonlySet<string>;
  /** `--font-*` (families) only; weights are in {@link fontWeight}. */
  readonly font: ReadonlySet<string>;
  readonly fontWeight: ReadonlySet<string>;
  readonly blur: ReadonlySet<string>;
  readonly ease: ReadonlySet<string>;
  /** `--duration-*` tokens and `duration-*` utilities. */
  readonly duration: ReadonlySet<string>;
  readonly customUtilities: ReadonlySet<string>;
  /** `@theme inline` keys (alias or literal) whose namespace none of the sets above covers. */
  readonly unclassified: ReadonlySet<string>;
  /**
   * Keys in a known namespace whose value is not a `var(--ura-*)` alias (e.g. `--radius-x: 12px`).
   * They are left out of the token sets above, so callers should expect none.
   */
  readonly literals: ReadonlySet<string>;
}

/**
 * Reads the `@theme inline` token aliases (`--x-name: var(--ura-…)`) and the `@utility` names
 * from a stylesheet. Resets (`initial`) and wildcard keys (`--x-*`) are skipped.
 */
export function readThemeTokens(indexCssPath: string): ThemeTokens {
  const raw = readFileSync(indexCssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const colors = new Set<string>();
  const spacing = new Set<string>();
  const radius = new Set<string>();
  const shadow = new Set<string>();
  const text = new Set<string>();
  const font = new Set<string>();
  const fontWeight = new Set<string>();
  const blur = new Set<string>();
  const ease = new Set<string>();
  const duration = new Set<string>();
  const customUtilities = new Set<string>();
  const unclassified = new Set<string>();
  const literals = new Set<string>();

  // Longest prefix first, so a more specific namespace wins regardless of list order:
  // `--font-weight-` over `--font-`, or a `--text-shadow-` entry added later over `--text-`.
  const namespaces: Array<readonly [string, Set<string>]> = [
    ['--color-', colors],
    ['--spacing-', spacing],
    ['--radius-', radius],
    ['--shadow-', shadow],
    ['--text-', text],
    ['--font-weight-', fontWeight],
    ['--font-', font],
    ['--blur-', blur],
    ['--ease-', ease],
    ['--duration-', duration],
  ];
  namespaces.sort(([a], [b]) => b.length - a.length);

  const themeBlockRegex = /@theme\s+inline\s*\{([\s\S]*?)\}/g;
  for (const match of raw.matchAll(themeBlockRegex)) {
    const body = match[1] ?? '';
    const declRegex = /(--(?:\\\.|[a-zA-Z0-9-*])+)\s*:\s*([^;]+);/g;
    for (const decl of body.matchAll(declRegex)) {
      const name = (decl[1]?.trim() ?? '').replace(/\\\./g, '.');
      const val = decl[2]?.trim() ?? '';
      if (val === 'initial' || name.endsWith('-*')) {
        continue;
      }
      const hit = namespaces.find(([prefix]) => name.startsWith(prefix));
      if (!hit) {
        // Any value, literal or alias: an unknown namespace must surface either way.
        unclassified.add(name);
        continue;
      }
      // Only design-system aliases are approved tokens; literal values stay out of the sets.
      if (!val.includes('var(--ura-')) {
        literals.add(name);
        continue;
      }
      const token = name.slice(hit[0].length);
      // Sub-property keys such as `--text-sm--line-height` belong to `sm`, not a token of their own.
      if (token.includes('--')) continue;
      hit[1].add(token);
    }
  }

  const utilityRegex = /@utility\s+([a-zA-Z0-9_-]+)\s*\{/g;
  for (const match of raw.matchAll(utilityRegex)) {
    const utilityName = match[1]?.trim();
    if (utilityName) {
      customUtilities.add(utilityName);
      if (utilityName.startsWith('duration-')) {
        duration.add(utilityName.slice('duration-'.length));
      }
    }
  }

  return {
    colors,
    spacing,
    radius,
    shadow,
    text,
    font,
    fontWeight,
    blur,
    ease,
    duration,
    customUtilities,
    unclassified,
    literals,
  };
}

/**
 * Every class name that appears in a hand-written selector of the stylesheet (rules outside
 * `@theme` and `@utility` blocks), e.g. `rounded-floating` from `[role='menu'].rounded-floating`.
 */
export function readSelectorClasses(cssPath: string): ReadonlySet<string> {
  return parseSelectorClasses(readFileSync(cssPath, 'utf8'));
}

/** {@link readSelectorClasses} on stylesheet text, including rules nested in at-rules or rules. */
export function parseSelectorClasses(css: string): ReadonlySet<string> {
  const raw = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const classes = new Set<string>();
  // A selector is the text before `{` that follows a block boundary and does not start an
  // at-rule. The boundary is a lookbehind so the `{` that opens `@media`, `@container` or a
  // parent rule stays available to the first nested selector, and the selector must start
  // with a non-space so the match cannot begin on the whitespace before an at-rule.
  for (const match of raw.matchAll(/(?<=^|[{};])\s*([^@{};\s][^{};]*)\{/g)) {
    const selector = match[1] ?? '';
    for (const cls of selector.matchAll(/\.((?:\\.|[a-zA-Z0-9_-])+)/g)) {
      classes.add((cls[1] ?? '').replace(/\\(.)/g, '$1'));
    }
  }
  return classes;
}
