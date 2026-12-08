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

  const namespaces: ReadonlyArray<readonly [string, Set<string>]> = [
    ['--color-', colors],
    ['--spacing-', spacing],
    ['--radius-', radius],
    ['--shadow-', shadow],
    ['--text-', text],
    // Must precede `--font-`, which is its prefix.
    ['--font-weight-', fontWeight],
    ['--font-', font],
    ['--blur-', blur],
    ['--ease-', ease],
    ['--duration-', duration],
  ];

  const themeBlockRegex = /@theme\s+inline\s*\{([\s\S]*?)\}/g;
  for (const match of raw.matchAll(themeBlockRegex)) {
    const body = match[1] ?? '';
    const declRegex = /(--(?:\\\.|[a-zA-Z0-9-*])+)\s*:\s*([^;]+);/g;
    for (const decl of body.matchAll(declRegex)) {
      const name = (decl[1]?.trim() ?? '').replace(/\\\./g, '.');
      const val = decl[2]?.trim() ?? '';
      if (val === 'initial' || name.endsWith('-*') || !val.includes('var(--ura-')) {
        continue;
      }
      const hit = namespaces.find(([prefix]) => name.startsWith(prefix));
      if (hit) hit[1].add(name.slice(hit[0].length));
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
  };
}
