import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const UI_ROOT = resolve(TEST_DIR, '..');
const UI_SRC_DIR = join(UI_ROOT, 'src');
const INDEX_CSS_PATH = join(UI_SRC_DIR, 'styles', 'index.css');

interface ApprovedUtilityRegistry {
  readonly colors: ReadonlySet<string>;
  readonly spacing: ReadonlySet<string>;
  readonly radius: ReadonlySet<string>;
  readonly shadow: ReadonlySet<string>;
  readonly text: ReadonlySet<string>;
  readonly font: ReadonlySet<string>;
  readonly blur: ReadonlySet<string>;
  readonly ease: ReadonlySet<string>;
  readonly duration: ReadonlySet<string>;
  readonly customUtilities: ReadonlySet<string>;
}

interface RawLiteralViolation {
  readonly filePath: string;
  readonly kind:
    | 'raw-hex'
    | 'raw-color-fn'
    | 'raw-named-color'
    | 'raw-length'
    | 'numeric-inline-dimension'
    | 'arbitrary-utility'
    | 'unapproved-utility';
  readonly snippet: string;
}

const CSS_NAMED_COLORS = new Set([
  'aliceblue',
  'antiquewhite',
  'aqua',
  'aquamarine',
  'azure',
  'beige',
  'bisque',
  'black',
  'blanchedalmond',
  'blue',
  'blueviolet',
  'brown',
  'burlywood',
  'cadetblue',
  'chartreuse',
  'chocolate',
  'coral',
  'cornflowerblue',
  'cornsilk',
  'crimson',
  'cyan',
  'darkblue',
  'darkcyan',
  'darkgoldenrod',
  'darkgray',
  'darkgreen',
  'darkgrey',
  'darkkhaki',
  'darkmagenta',
  'darkolivegreen',
  'darkorange',
  'darkorchid',
  'darkred',
  'darksalmon',
  'darkseagreen',
  'darkslateblue',
  'darkslategray',
  'darkslategrey',
  'darkturquoise',
  'darkviolet',
  'deeppink',
  'deepskyblue',
  'dimgray',
  'dimgrey',
  'dodgerblue',
  'firebrick',
  'floralwhite',
  'forestgreen',
  'fuchsia',
  'gainsboro',
  'ghostwhite',
  'gold',
  'goldenrod',
  'gray',
  'green',
  'greenyellow',
  'grey',
  'honeydew',
  'hotpink',
  'indianred',
  'indigo',
  'ivory',
  'khaki',
  'lavender',
  'lavenderblush',
  'lawngreen',
  'lemonchiffon',
  'lightblue',
  'lightcoral',
  'lightcyan',
  'lightgoldenrodyellow',
  'lightgray',
  'lightgreen',
  'lightgrey',
  'lightpink',
  'lightsalmon',
  'lightseagreen',
  'lightskyblue',
  'lightslategray',
  'lightslategrey',
  'lightsteelblue',
  'lightyellow',
  'lime',
  'limegreen',
  'linen',
  'magenta',
  'maroon',
  'mediumaquamarine',
  'mediumblue',
  'mediumorchid',
  'mediumpurple',
  'mediumseagreen',
  'mediumslateblue',
  'mediumspringgreen',
  'mediumturquoise',
  'mediumvioletred',
  'midnightblue',
  'mintcream',
  'mistyrose',
  'moccasin',
  'navajowhite',
  'navy',
  'oldlace',
  'olive',
  'olivedrab',
  'orange',
  'orangered',
  'orchid',
  'palegoldenrod',
  'palegreen',
  'paleturquoise',
  'palevioletred',
  'papayawhip',
  'peachpuff',
  'peru',
  'pink',
  'plum',
  'powderblue',
  'purple',
  'rebeccapurple',
  'red',
  'rosybrown',
  'royalblue',
  'saddlebrown',
  'salmon',
  'sandybrown',
  'seagreen',
  'seashell',
  'sienna',
  'silver',
  'skyblue',
  'slateblue',
  'slategray',
  'slategrey',
  'snow',
  'springgreen',
  'steelblue',
  'tan',
  'teal',
  'thistle',
  'tomato',
  'turquoise',
  'violet',
  'wheat',
  'white',
  'whitesmoke',
  'yellow',
  'yellowgreen',
]);

const COLOR_PROPERTIES = new Set([
  'color',
  'background',
  'background-color',
  'border',
  'border-color',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'outline',
  'outline-color',
  'fill',
  'stroke',
  'caret-color',
  'accent-color',
  'text-decoration-color',
  'box-shadow',
]);

const DIMENSIONAL_PROPERTIES = new Set([
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'padding-inline',
  'padding-block',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'margin-inline',
  'margin-block',
  'gap',
  'row-gap',
  'column-gap',
  'top',
  'right',
  'bottom',
  'left',
  'inset',
  'border-radius',
  'border-width',
  'font-size',
  'line-height',
  'outline-width',
  'outline-offset',
  'transition-duration',
  'animation-duration',
  'backdrop-filter',
  'box-shadow',
]);

const REGISTERED_VARIANT_PATTERNS: readonly RegExp[] = [
  /^(?:sm|md|lg|xl|2xl)$/,
  /^(?:hover|focus|focus-visible|focus-within|active|disabled|checked|selected|open)$/,
  /^(?:group-hover|group-focus|group-focus-visible|peer-focus|peer-checked|peer-disabled)$/,
  /^(?:motion-reduce|motion-safe|forced-colors|contrast-more|contrast-less|dark|rtl|ltr)$/,
  /^(?:first|last|odd|even|before|after|placeholder|selection)$/,
  /^aria-[a-z-]+$/,
  /^data-\[[^\]]+\]$/,
];

const COLOR_UTILITY_PREFIXES = [
  'bg-',
  'text-',
  'border-t-',
  'border-r-',
  'border-b-',
  'border-l-',
  'border-x-',
  'border-y-',
  'border-',
  'outline-',
  'ring-',
  'fill-',
  'stroke-',
  'caret-',
  'accent-',
  'decoration-',
  'divide-',
  'placeholder-',
] as const;

const SPACING_UTILITY_PREFIXES = [
  'min-w-',
  'max-w-',
  'min-h-',
  'max-h-',
  'gap-x-',
  'gap-y-',
  'space-x-',
  'space-y-',
  'inset-x-',
  'inset-y-',
  'inset-',
  'size-',
  'px-',
  'py-',
  'pt-',
  'pr-',
  'pb-',
  'pl-',
  'ps-',
  'pe-',
  'mx-',
  'my-',
  'mt-',
  'mr-',
  'mb-',
  'ml-',
  'ms-',
  'me-',
  'p-',
  'm-',
  'gap-',
  'w-',
  'h-',
  'top-',
  'right-',
  'bottom-',
  'left-',
] as const;

const STRUCTURAL_COLOR_KEYWORDS = new Set(['transparent', 'current', 'inherit', 'none']);

const STRUCTURAL_TEXT_KEYWORDS = new Set([
  'left',
  'center',
  'right',
  'justify',
  'start',
  'end',
  'wrap',
  'nowrap',
  'balance',
  'pretty',
  'ellipsis',
  'clip',
]);

const STRUCTURAL_BORDER_KEYWORDS = new Set([
  'solid',
  'dashed',
  'dotted',
  'double',
  'hidden',
  'none',
  'collapse',
  'separate',
  '0',
  '2',
]);

const STRUCTURAL_OUTLINE_KEYWORDS = new Set(['none', 'solid', 'dashed', 'dotted', 'double', '0']);

const STRUCTURAL_SPACING_KEYWORDS = new Set(['0', 'full', 'auto', 'screen', 'fit', 'min', 'max']);

const STRUCTURAL_FONT_KEYWORDS = new Set([
  'thin',
  'extralight',
  'light',
  'normal',
  'medium',
  'semibold',
  'bold',
  'extrabold',
  'black',
]);

const STRUCTURAL_RADIUS_KEYWORDS = new Set(['none', 'full']);
const STRUCTURAL_SHADOW_KEYWORDS = new Set(['none']);
const STRUCTURAL_BLUR_KEYWORDS = new Set(['none']);

function toKebabCase(prop: string): string {
  return prop.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`).toLowerCase();
}

function loadApprovedUtilities(indexCssPath: string): ApprovedUtilityRegistry {
  const raw = readFileSync(indexCssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const colors = new Set<string>();
  const spacing = new Set<string>();
  const radius = new Set<string>();
  const shadow = new Set<string>();
  const text = new Set<string>();
  const font = new Set<string>();
  const blur = new Set<string>();
  const ease = new Set<string>();
  const duration = new Set<string>();
  const customUtilities = new Set<string>();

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
      if (!val.includes('var(--ura-')) {
        continue;
      }
      if (name.startsWith('--color-')) {
        colors.add(name.slice('--color-'.length));
      } else if (name.startsWith('--spacing-')) {
        spacing.add(name.slice('--spacing-'.length));
      } else if (name.startsWith('--radius-')) {
        radius.add(name.slice('--radius-'.length));
      } else if (name.startsWith('--shadow-')) {
        shadow.add(name.slice('--shadow-'.length));
      } else if (name.startsWith('--text-')) {
        text.add(name.slice('--text-'.length));
      } else if (name.startsWith('--font-weight-')) {
        font.add(name.slice('--font-weight-'.length));
      } else if (name.startsWith('--font-')) {
        font.add(name.slice('--font-'.length));
      } else if (name.startsWith('--blur-')) {
        blur.add(name.slice('--blur-'.length));
      } else if (name.startsWith('--ease-')) {
        ease.add(name.slice('--ease-'.length));
      } else if (name.startsWith('--duration-')) {
        duration.add(name.slice('--duration-'.length));
      }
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

  if (colors.size === 0 || spacing.size === 0 || radius.size === 0) {
    throw new Error(`No @theme inline token aliases found in ${indexCssPath}`);
  }

  return {
    colors,
    spacing,
    radius,
    shadow,
    text,
    font,
    blur,
    ease,
    duration,
    customUtilities,
  };
}

function checkCssDeclarationValue(
  filePath: string,
  property: string,
  rawValue: string,
  violations: RawLiteralViolation[],
): void {
  const prop = toKebabCase(property.trim());
  const value = rawValue.trim();

  if (/#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/.test(value)) {
    violations.push({ filePath, kind: 'raw-hex', snippet: `${prop}: ${value}` });
    return;
  }

  if (/\b(?:rgba?|hsla?|oklch|oklab|hwb|lab|lch|color)\s*\(/i.test(value)) {
    violations.push({ filePath, kind: 'raw-color-fn', snippet: `${prop}: ${value}` });
    return;
  }

  if (COLOR_PROPERTIES.has(prop)) {
    const valueWithoutVars = value.replace(/var\([^)]*\)/g, '');
    const words = valueWithoutVars.toLowerCase().match(/[a-z]+/g) ?? [];
    for (const word of words) {
      if (CSS_NAMED_COLORS.has(word)) {
        violations.push({ filePath, kind: 'raw-named-color', snippet: `${prop}: ${value}` });
        return;
      }
    }
  }

  if (DIMENSIONAL_PROPERTIES.has(prop)) {
    const valueWithoutVars = value.replace(/var\([^)]*\)/g, '');
    if (
      /(?:^|[\s,(])(?:[1-9]\d*(?:\.\d+)?|0\.\d+)(?:px|rem|em|pt|cm|mm|in|vh|vw|vmin|vmax|ch|ex|ms|s)\b/i.test(
        valueWithoutVars,
      )
    ) {
      violations.push({ filePath, kind: 'raw-length', snippet: `${prop}: ${value}` });
    }
  }
}

function checkCssBlockDeclarations(
  filePath: string,
  cssText: string,
  violations: RawLiteralViolation[],
): void {
  const stripped = cssText.replace(/\/\*[\s\S]*?\*\//g, '');
  const declRegex = /([a-zA-Z_-][a-zA-Z0-9_-]*)\s*:\s*([^;{}]+)/g;
  for (const match of stripped.matchAll(declRegex)) {
    const prop = match[1];
    const value = match[2];
    if (prop && value) {
      checkCssDeclarationValue(filePath, prop, value, violations);
    }
  }
}

function stripVariantPrefixes(token: string): { validVariants: boolean; base: string } {
  const parts: string[] = [];
  let current = '';
  let bracketDepth = 0;

  for (let i = 0; i < token.length; i += 1) {
    const ch = token[i] ?? '';
    if (ch === '[') {
      bracketDepth += 1;
      current += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
    } else if (ch === ':' && bracketDepth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  parts.push(current);

  const base = parts.pop() ?? '';
  for (const variant of parts) {
    const isRegistered = REGISTERED_VARIANT_PATTERNS.some((pattern) => pattern.test(variant));
    if (!isRegistered) {
      return { validVariants: false, base };
    }
  }

  return { validVariants: true, base };
}

function checkUtilityToken(
  filePath: string,
  rawToken: string,
  approved: ApprovedUtilityRegistry,
  violations: RawLiteralViolation[],
): void {
  const token = rawToken.trim();
  if (!token) {
    return;
  }

  const { validVariants, base } = stripVariantPrefixes(token);
  if (!validVariants) {
    violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    return;
  }

  if (base.includes('[') && base.includes(']')) {
    violations.push({ filePath, kind: 'arbitrary-utility', snippet: token });
    return;
  }

  if (approved.customUtilities.has(base)) {
    return;
  }

  if (base.startsWith('rounded-')) {
    const suffix = base.replace(/^rounded-(?:(?:t|r|b|l|tl|tr|br|bl|s|e|ss|se|es|ee)-)?/, '');
    if (!approved.radius.has(suffix) && !STRUCTURAL_RADIUS_KEYWORDS.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }

  if (base.startsWith('shadow-')) {
    const suffix = base.slice('shadow-'.length);
    if (!approved.shadow.has(suffix) && !STRUCTURAL_SHADOW_KEYWORDS.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }

  if (base.startsWith('font-')) {
    const suffix = base.slice('font-'.length);
    if (!approved.font.has(suffix) && !STRUCTURAL_FONT_KEYWORDS.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }

  if (base.startsWith('backdrop-blur-') || base.startsWith('blur-')) {
    const suffix = base.startsWith('backdrop-blur-')
      ? base.slice('backdrop-blur-'.length)
      : base.slice('blur-'.length);
    if (!approved.blur.has(suffix) && !STRUCTURAL_BLUR_KEYWORDS.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }

  if (base.startsWith('ease-')) {
    const suffix = base.slice('ease-'.length);
    if (!approved.ease.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }

  if (base.startsWith('duration-')) {
    const suffix = base.slice('duration-'.length);
    if (!approved.duration.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }

  for (const prefix of COLOR_UTILITY_PREFIXES) {
    if (!base.startsWith(prefix)) {
      continue;
    }
    const suffix = base.slice(prefix.length);
    if (approved.colors.has(suffix) || STRUCTURAL_COLOR_KEYWORDS.has(suffix)) {
      return;
    }
    if (prefix === 'text-' && (approved.text.has(suffix) || STRUCTURAL_TEXT_KEYWORDS.has(suffix))) {
      return;
    }
    if (prefix === 'border-' && STRUCTURAL_BORDER_KEYWORDS.has(suffix)) {
      return;
    }
    if (prefix === 'outline-' && STRUCTURAL_OUTLINE_KEYWORDS.has(suffix)) {
      return;
    }
    violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    return;
  }

  for (const prefix of SPACING_UTILITY_PREFIXES) {
    if (!base.startsWith(prefix)) {
      continue;
    }
    const suffix = base.slice(prefix.length);
    if (!approved.spacing.has(suffix) && !STRUCTURAL_SPACING_KEYWORDS.has(suffix)) {
      violations.push({ filePath, kind: 'unapproved-utility', snippet: token });
    }
    return;
  }
}

function scanInlineStyleObjects(
  filePath: string,
  source: string,
  violations: RawLiteralViolation[],
): void {
  const styleObjStart = /\bstyle\s*=\s*\{\s*\{/g;
  for (const match of source.matchAll(styleObjStart)) {
    const openIndex = (match.index ?? 0) + match[0].length;
    let depth = 2;
    let i = openIndex;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (ch === '{') {
        depth += 1;
      } else if (ch === '}') {
        depth -= 1;
      }
      i += 1;
    }
    const body = source.slice(openIndex, Math.max(openIndex, i - 2));

    const stringPropRegex =
      /(?:['"]([^'"]+)['"]|([a-zA-Z_$][a-zA-Z0-9_$-]*))\s*:\s*(['"`])([^'"`]*)\3/g;
    for (const propMatch of body.matchAll(stringPropRegex)) {
      const propName = propMatch[1] ?? propMatch[2] ?? '';
      const propVal = propMatch[4] ?? '';
      checkCssDeclarationValue(filePath, propName, propVal, violations);
    }

    const numericPropRegex =
      /(?:['"]([^'"]+)['"]|([a-zA-Z_$][a-zA-Z0-9_$-]*))\s*:\s*(-?(?:[1-9]\d*(?:\.\d+)?|0\.\d+))\b/g;
    for (const numMatch of body.matchAll(numericPropRegex)) {
      const propName = toKebabCase(numMatch[1] ?? numMatch[2] ?? '');
      const numVal = numMatch[3] ?? '';
      if (DIMENSIONAL_PROPERTIES.has(propName)) {
        violations.push({
          filePath,
          kind: 'numeric-inline-dimension',
          snippet: `${propName}: ${numVal}`,
        });
      }
    }
  }
}

function scanClassAttributes(
  filePath: string,
  source: string,
  approved: ApprovedUtilityRegistry,
  violations: RawLiteralViolation[],
): void {
  const staticClassRegex =
    /\b(?:class|className)\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)'|`([^`${}]*)`)\s*\})/g;
  for (const match of source.matchAll(staticClassRegex)) {
    const value = match[1] ?? match[2] ?? match[3] ?? match[4] ?? match[5] ?? '';
    for (const token of value.split(/\s+/)) {
      checkUtilityToken(filePath, token, approved, violations);
    }
  }

  const classListRegex = /\bclassList\s*=\s*\{\s*\{([\s\S]*?)\}\s*\}/g;
  for (const match of source.matchAll(classListRegex)) {
    const body = match[1] ?? '';
    const keyRegex = /(['"])([^'"]+)\1\s*:/g;
    for (const keyMatch of body.matchAll(keyRegex)) {
      for (const token of (keyMatch[2] ?? '').split(/\s+/)) {
        checkUtilityToken(filePath, token, approved, violations);
      }
    }
  }
}

function scanSourceForRawLiterals(
  source: string,
  filePath: string,
  approved: ApprovedUtilityRegistry,
): RawLiteralViolation[] {
  const violations: RawLiteralViolation[] = [];
  const ext = extname(filePath).toLowerCase();

  if (ext === '.css') {
    checkCssBlockDeclarations(filePath, source, violations);
    return violations;
  }

  const withoutBlockComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  scanInlineStyleObjects(filePath, withoutBlockComments, violations);

  const inlineStyleStringRegex =
    /\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)'|\{\s*(?:"([^"]*)"|'([^']*)')\s*\})/g;
  for (const match of withoutBlockComments.matchAll(inlineStyleStringRegex)) {
    const styleString = match[1] ?? match[2] ?? match[3] ?? match[4] ?? '';
    checkCssBlockDeclarations(filePath, styleString, violations);
  }

  scanClassAttributes(filePath, withoutBlockComments, approved, violations);
  return violations;
}

function shouldScanUiFile(absPath: string): boolean {
  const relToRoot = relative(UI_ROOT, absPath).replace(/\\/g, '/');
  if (!relToRoot.startsWith('src/')) {
    return false;
  }
  const ext = extname(relToRoot).toLowerCase();
  if (ext !== '.tsx' && ext !== '.jsx' && ext !== '.css') {
    return false;
  }
  if (relToRoot === 'src/pages/Diagnostics.tsx') {
    return false;
  }
  if (relToRoot === 'src/styles/tokens.css' || relToRoot === 'src/styles/index.css') {
    return false;
  }
  return true;
}

function collectUiSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectUiSourceFiles(fullPath));
    } else if (shouldScanUiFile(fullPath)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('raw-literal guard sample rejections (R3, R4)', () => {
  test('rejects raw hex, rgb(), named colors, raw px lengths, numeric inline dimensions, arbitrary brackets and unapproved Tailwind built-ins', () => {
    const approved = loadApprovedUtilities(INDEX_CSS_PATH);

    const rejectCases: ReadonlyArray<{
      readonly name: string;
      readonly filePath: string;
      readonly source: string;
    }> = [
      {
        name: 'raw hex #fff in component-local CSS',
        filePath: 'packages/ui/src/components/Sample.css',
        source: '.sample { color: #fff; }',
      },
      {
        name: 'raw hex #fff in inline style',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div style={{ backgroundColor: "#fff" }} />;',
      },
      {
        name: 'rgb(1 2 3) in component-local CSS',
        filePath: 'packages/ui/src/components/Sample.css',
        source: '.sample { background-color: rgb(1 2 3); }',
      },
      {
        name: 'rgb(1 2 3) in inline style',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div style={{ color: "rgb(1 2 3)" }} />;',
      },
      {
        name: 'named color red on color property in CSS',
        filePath: 'packages/ui/src/components/Sample.css',
        source: '.sample { color: red; }',
      },
      {
        name: 'named color red on color property in inline style',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <span style={{ color: "red" }} />;',
      },
      {
        name: 'raw width: 12px in CSS',
        filePath: 'packages/ui/src/components/Sample.css',
        source: '.sample { width: 12px; }',
      },
      {
        name: 'raw width: 12px in inline style string',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div style="width: 12px" />;',
      },
      {
        name: 'numeric inline width',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div style={{ width: 12 }} />;',
      },
      {
        name: 'arbitrary spacing utility p-[13px]',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div class="p-[13px]" />;',
      },
      {
        name: 'arbitrary color utility bg-[#fff]',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div class="bg-[#fff]" />;',
      },
      {
        name: 'unapproved built-in Tailwind color bg-red-500',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div class="hover:bg-red-500" />;',
      },
      {
        name: 'unapproved built-in Tailwind width w-72',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div class="sm:w-72" />;',
      },
      {
        name: 'obsolete translucent-chrome utility bg-glass-chrome-bg',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div class="bg-glass-chrome-bg" />;',
      },
      {
        name: 'obsolete control-fill utility bg-control-fill',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source:
          'export const Sample = () => <div class="bg-control-fill hover:bg-control-fill-hover" />;',
      },
      {
        name: 'obsolete glass-chrome blur utility backdrop-blur-glass-chrome',
        filePath: 'packages/ui/src/components/Sample.tsx',
        source: 'export const Sample = () => <div class="backdrop-blur-glass-chrome" />;',
      },
    ];

    for (const sample of rejectCases) {
      const violations = scanSourceForRawLiterals(sample.source, sample.filePath, approved);
      expect(violations.length, `expected rejection for: ${sample.name}`).toBeGreaterThan(0);
    }
  });
});

describe('raw-literal guard sample acceptances (R3, R4)', () => {
  test('accepts mapped token utilities, var(--ura-*) inline/CSS values, nonvisual literals and registered variants', () => {
    const approved = loadApprovedUtilities(INDEX_CSS_PATH);

    const acceptCases: ReadonlyArray<{
      readonly name: string;
      readonly filePath: string;
      readonly source: string;
    }> = [
      {
        name: 'mapped utilities and registered responsive/state variants',
        filePath: 'packages/ui/src/components/Button.tsx',
        source: `
          export const Button = () => (
            <button
              id="action-12"
              tabIndex={0}
              data-count={72}
              class="inline-flex items-center p-4 rounded-control bg-accent-solid text-accent-on-solid font-ui shadow-floating sm:p-6 hover:bg-accent-solid-hover focus-visible:outline-safety-focus-ring disabled:text-fg-disabled motion-reduce:duration-fast"
            >
              Error #404 at 12px red
            </button>
          );
        `,
      },
      {
        name: 'var(--ura-radius-control) in inline style and component-local CSS',
        filePath: 'packages/ui/src/components/Card.tsx',
        source: `
          const maxItems = 72;
          const label = 'red alert #fff';
          export const Card = () => (
            <section
              id="card-4"
              aria-label={label}
              data-limit={maxItems}
              style={{ borderRadius: 'var(--ura-radius-control)', padding: 'var(--ura-space-4)' }}
              class="bg-bg-surface text-fg-primary font-code backdrop-blur-surface ease-motion"
            />
          );
        `,
      },
      {
        name: 'revised glass, element fill, opaque surface, display heading, scrollbar, icon and motion utility aliases',
        filePath: 'packages/ui/src/components/Control.tsx',
        source: `
          export const Control = () => (
            <section class="rounded-app bg-bg-surface">
              <div class="rounded-panel bg-bg-elevated">
                <h1 class="text-display font-display">
                  Title <em class="font-heading-accent text-accent-fg">accent</em>
                </h1>
                <h2 class="text-heading-size font-heading">Section</h2>
                <div class="rounded-card bg-element-fill-rest scrollbar-ura rounded-scrollbar w-scrollbar-size">
                  <button class="h-control-height px-control-padding-inline py-control-padding-block rounded-pill bg-element-fill-rest hover:bg-element-fill-hover aria-selected:bg-element-fill-selected font-label duration-spring ease-spring active:scale-press">
                    <svg class="stroke-icon" />
                    <span class="rounded-field bg-glass-floating-bg border-glass-hairline backdrop-blur-glass-floating backdrop-saturate-glass-floating" />
                  </button>
                </div>
              </div>
            </section>
          );
        `,
      },
      {
        name: 'var(--ura-radius-control) in component-local CSS',
        filePath: 'packages/ui/src/components/Card.css',
        source: '.card { border-radius: var(--ura-radius-control); color: var(--ura-fg-primary); }',
      },
    ];

    for (const sample of acceptCases) {
      const violations = scanSourceForRawLiterals(sample.source, sample.filePath, approved);
      expect(violations, `unexpected violation for: ${sample.name}`).toEqual([]);
    }
  });
});

describe('project source tree scan under packages/ui/src (R3, R4)', () => {
  test('file filter exempts only Diagnostics.tsx and canonical styles entries, includes component-local CSS and excludes dist', () => {
    expect(shouldScanUiFile(join(UI_SRC_DIR, 'pages', 'Diagnostics.tsx'))).toBe(false);
    expect(shouldScanUiFile(join(UI_SRC_DIR, 'styles', 'tokens.css'))).toBe(false);
    expect(shouldScanUiFile(join(UI_SRC_DIR, 'styles', 'index.css'))).toBe(false);
    expect(shouldScanUiFile(join(UI_SRC_DIR, 'components', 'Button.tsx'))).toBe(true);
    expect(shouldScanUiFile(join(UI_SRC_DIR, 'components', 'Button.css'))).toBe(true);
    expect(shouldScanUiFile(join(UI_SRC_DIR, 'index.tsx'))).toBe(true);
    expect(shouldScanUiFile(join(UI_ROOT, 'dist', 'assets', 'index.css'))).toBe(false);
  });

  test('recursive scan of packages/ui/src finds zero raw visual literals', () => {
    const approved = loadApprovedUtilities(INDEX_CSS_PATH);
    const files = collectUiSourceFiles(UI_SRC_DIR);
    expect(files.length).toBeGreaterThan(0);

    const violations: RawLiteralViolation[] = [];
    for (const filePath of files) {
      const source = readFileSync(filePath, 'utf8');
      violations.push(...scanSourceForRawLiterals(source, filePath, approved));
    }

    expect(violations).toEqual([]);
  });
});
