import { describe, expect, test } from 'bun:test';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CN_THEME_EXTENSION, cn } from '../src/lib/cn';
import { readThemeTokens } from './support/theme-tokens';

const INDEX_CSS_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'styles',
  'index.css',
);
const tokens = readThemeTokens(INDEX_CSS_PATH);
const { theme, classGroups } = CN_THEME_EXTENSION.extend;

/** `@utility` classes with no same-property sibling to conflict with, so `cn()` needs no group. */
const UNGROUPED_UTILITIES: Readonly<Record<string, string>> = {
  'ura-seam': 'only styles ::before, never conflicts with a class on the element itself',
};

/** Flattens a class-group definition into the full class names it matches. */
function groupClassNames(defs: ReadonlyArray<unknown>): string[] {
  return defs.flatMap((def) =>
    typeof def === 'string'
      ? [def]
      : Object.entries(def as Record<string, readonly string[]>).flatMap(([prefix, values]) =>
          values.map((value) => `${prefix}-${value}`),
        ),
  );
}

const groupedUtilities = new Map<string, string>(
  Object.entries(classGroups).flatMap(([groupId, defs]) =>
    groupClassNames(defs).map((name) => [name, groupId] as const),
  ),
);

/** A colour from the theme, to pair with a same-prefix non-colour token. */
const COLOR = 'fg-primary';

describe('cn() theme config stays in sync with index.css', () => {
  const scales: ReadonlyArray<readonly [string, ReadonlySet<string>, readonly string[]]> = [
    ['spacing', tokens.spacing, theme.spacing],
    ['radius', tokens.radius, theme.radius],
    ['shadow', tokens.shadow, theme.shadow],
    ['text', tokens.text, theme.text],
    ['font', tokens.font, theme.font],
    ['font-weight', tokens.fontWeight, theme['font-weight']],
    ['blur', tokens.blur, theme.blur],
    ['ease', tokens.ease, theme.ease],
  ];

  for (const [key, fromCss, configured] of scales) {
    test(`theme.${key} lists exactly the named --${key}-* tokens`, () => {
      expect(fromCss.size).toBeGreaterThan(0);
      // Numeric keys (`--spacing-4`) already match the default scale's number validator.
      const named = [...fromCss].filter((name) => !/^\d+(\.\d+)?$/.test(name));
      expect([...configured].sort()).toEqual(named.sort());
    });
  }

  test('every @utility is in a class group or explicitly ungrouped', () => {
    expect(tokens.customUtilities.size).toBeGreaterThan(0);
    const unaccounted = [...tokens.customUtilities].filter(
      (name) => !groupedUtilities.has(name) && !(name in UNGROUPED_UTILITIES),
    );
    expect(unaccounted).toEqual([]);
  });

  test('every grouped class is a real @utility', () => {
    const stale = [...groupedUtilities.keys()].filter((name) => !tokens.customUtilities.has(name));
    expect(stale).toEqual([]);
  });
});

describe('cn() merges design tokens by what they set', () => {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ...[...tokens.text].map((name) => [`text-${name}`, `text-${COLOR}`] as const),
    ...[...tokens.shadow].map((name) => [`shadow-${name}`, `shadow-${COLOR}`] as const),
    ...[...tokens.font].flatMap((family) =>
      [...tokens.fontWeight].map((weight) => [`font-${family}`, `font-${weight}`] as const),
    ),
    ['border-glass-hairline', `border-${COLOR}`],
    ['outline-focus-width', `outline-${COLOR}`],
    ['outline-focus-offset', `outline-${COLOR}`],
    ['outline-focus-width', 'outline-focus-offset'],
    ['stroke-icon', `stroke-${COLOR}`],
    ['font-heading-accent', 'font-ui'],
  ];

  for (const [a, b] of pairs) {
    test(`${a} and ${b} both survive`, () => {
      expect(cn(a, b).split(' ')).toEqual([a, b]);
    });
  }

  for (const [name, groupId] of groupedUtilities) {
    test(`${name} is recognised as ${groupId}`, () => {
      // A class the merger understands is deduplicated against itself; unknown ones are not.
      expect(cn(name, name)).toBe(name);
    });
  }

  for (const [key, values] of Object.entries(theme)) {
    const prefix =
      key === 'font-weight' ? 'font' : key === 'spacing' ? 'p' : key === 'radius' ? 'rounded' : key;
    const className = (value: string): string =>
      key === 'blur' ? `backdrop-blur-${value}` : `${prefix}-${value}`;
    test(`theme.${key} tokens conflict within their own group`, () => {
      const [first, ...rest] = values;
      if (first === undefined) return;
      for (const other of rest) {
        expect(cn(className(first), className(other))).toBe(className(other));
      }
    });
  }

  test('custom utilities still conflict with the built-in values of their group', () => {
    expect(cn('border-glass-hairline', 'border-2')).toBe('border-2');
    expect(cn('scrollbar-ura', 'scrollbar-none')).toBe('scrollbar-none');
    expect(cn('ura-autogrow', 'field-sizing-fixed')).toBe('field-sizing-fixed');
    expect(cn('duration-fast', 'duration-150')).toBe('duration-150');
  });

  test('the extension does not clobber the default config', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('font-bold', 'font-medium')).toBe('font-medium');
    expect(cn('rounded-md', 'rounded-full')).toBe('rounded-full');
    expect(cn('bg-red-500', 'bg-blue-500')).toBe('bg-blue-500');
  });
});
