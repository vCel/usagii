import type { ColorTokenVar, ThemeColorMap } from './theme-tokens';

/** sRGB color with 0..255 RGB channels and a 0..1 alpha channel. */
export interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

/** Specification of a required foreground/background WCAG contrast pair. */
export interface ContrastPairSpec {
  readonly pairId: string;
  readonly fgVar: ColorTokenVar;
  readonly bgVar: ColorTokenVar;
  readonly minRatio: 4.5 | 3;
  readonly category: 'text' | 'ui';
}

/** Contrast pair that failed its required WCAG 2.1 AA threshold. */
export interface FailingContrastPair {
  readonly pairId: string;
  readonly fgVar: ColorTokenVar;
  readonly bgVar: ColorTokenVar;
  readonly ratio: number;
  readonly requiredRatio: 4.5 | 3;
}

const HEX_COLOR_PATTERN = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

const OPAQUE_WHITE: RgbaColor = { r: 255, g: 255, b: 255, a: 1 };
const OPAQUE_BLACK: RgbaColor = { r: 0, g: 0, b: 0, a: 1 };

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function formatHexByte(value: number): string {
  return clamp(Math.round(value), 0, 255).toString(16).padStart(2, '0').toUpperCase();
}

function linearizeChannel(channel: number): number {
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function makePair(
  fgVar: ColorTokenVar,
  bgVar: ColorTokenVar,
  minRatio: 4.5 | 3,
  category: 'text' | 'ui',
): ContrastPairSpec {
  const fgName = fgVar.replace(/^--ura-/, '');
  const bgName = bgVar.replace(/^--ura-/, '');
  return {
    pairId: `${fgName}-on-${bgName}`,
    fgVar,
    bgVar,
    minRatio,
    category,
  };
}

const BASE_SURFACE_VARS: readonly ColorTokenVar[] = [
  '--ura-bg-canvas',
  '--ura-bg-surface',
  '--ura-bg-elevated',
  '--ura-bg-subtle',
];

const TEXT_ON_SURFACE_FG_VARS: readonly ColorTokenVar[] = [
  '--ura-fg-primary',
  '--ura-fg-secondary',
  '--ura-fg-muted',
  '--ura-accent-fg',
];

const GLASS_BG_VARS: readonly ColorTokenVar[] = [
  '--ura-surface-frosted-bg',
  '--ura-glass-floating-bg',
];

const ELEMENT_FILL_VARS: readonly ColorTokenVar[] = [
  '--ura-element-fill-rest',
  '--ura-element-fill-hover',
  '--ura-element-fill-selected',
];

/** Complete registry of foreground/background pairs enforced against WCAG 2.1 AA. */
export const REQUIRED_CONTRAST_PAIRS: readonly ContrastPairSpec[] = [
  ...TEXT_ON_SURFACE_FG_VARS.flatMap((fgVar) =>
    [...BASE_SURFACE_VARS, ...GLASS_BG_VARS, ...ELEMENT_FILL_VARS].map((bgVar) =>
      makePair(fgVar, bgVar, 4.5, 'text'),
    ),
  ),
  makePair('--ura-accent-on-solid', '--ura-accent-solid', 4.5, 'text'),
  makePair('--ura-accent-on-solid', '--ura-accent-solid-hover', 4.5, 'text'),
  makePair('--ura-accent-fg', '--ura-accent-subtle', 4.5, 'text'),
  makePair('--ura-status-success-fg', '--ura-status-success-bg', 4.5, 'text'),
  makePair('--ura-status-info-fg', '--ura-status-info-bg', 4.5, 'text'),
  makePair('--ura-safety-warning-fg', '--ura-safety-warning-bg', 4.5, 'text'),
  makePair('--ura-safety-error-fg', '--ura-safety-error-bg', 4.5, 'text'),
  makePair('--ura-safety-error-on-solid', '--ura-safety-error-solid', 4.5, 'text'),
  makePair('--ura-safety-elevated-fg', '--ura-safety-elevated-bg', 4.5, 'text'),
  ...[...BASE_SURFACE_VARS, ...GLASS_BG_VARS, ...ELEMENT_FILL_VARS].map((bgVar) =>
    makePair('--ura-border-strong', bgVar, 3, 'ui'),
  ),
  makePair('--ura-safety-focus-ring', '--ura-bg-canvas', 3, 'ui'),
  makePair('--ura-safety-focus-ring', '--ura-bg-surface', 3, 'ui'),
  makePair('--ura-safety-focus-ring', '--ura-bg-subtle', 3, 'ui'),
  makePair('--ura-status-success-border', '--ura-status-success-bg', 3, 'ui'),
  makePair('--ura-status-info-border', '--ura-status-info-bg', 3, 'ui'),
  makePair('--ura-safety-warning-border', '--ura-safety-warning-bg', 3, 'ui'),
  makePair('--ura-safety-error-border', '--ura-safety-error-bg', 3, 'ui'),
  makePair('--ura-safety-elevated-border', '--ura-safety-elevated-bg', 3, 'ui'),
];

/** Parses a CSS hex color (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`), or returns `null` if invalid. */
export function parseCssColor(raw: string): RgbaColor | null {
  const match = HEX_COLOR_PATTERN.exec(raw.trim());
  if (!match) {
    return null;
  }
  const hex = match[1];
  if (!hex) {
    return null;
  }
  if (hex.length === 3 || hex.length === 4) {
    const r = Number.parseInt(hex.slice(0, 1).repeat(2), 16);
    const g = Number.parseInt(hex.slice(1, 2).repeat(2), 16);
    const b = Number.parseInt(hex.slice(2, 3).repeat(2), 16);
    const a = hex.length === 4 ? Number.parseInt(hex.slice(3, 4).repeat(2), 16) / 255 : 1;
    return { r, g, b, a };
  }
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a };
}

/** Formats an `RgbaColor` as uppercase `#RRGGBB` when opaque, or `#RRGGBBAA` when translucent. */
export function formatHexColor(color: RgbaColor): string {
  const rgb = `#${formatHexByte(color.r)}${formatHexByte(color.g)}${formatHexByte(color.b)}`;
  if (color.a >= 1) {
    return rgb;
  }
  return `${rgb}${formatHexByte(clamp(color.a, 0, 1) * 255)}`;
}

/** Composites `fg` over `bg` using Porter-Duff `source-over` in sRGB. */
export function compositeOver(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const aOut = fg.a + bg.a * (1 - fg.a);
  if (aOut <= 0) {
    return { r: 0, g: 0, b: 0, a: 0 };
  }
  const bgWeight = bg.a * (1 - fg.a);
  return {
    r: (fg.r * fg.a + bg.r * bgWeight) / aOut,
    g: (fg.g * fg.a + bg.g * bgWeight) / aOut,
    b: (fg.b * fg.a + bg.b * bgWeight) / aOut,
    a: aOut,
  };
}

/** Computes WCAG 2.1 relative luminance for an sRGB color. */
export function relativeLuminance(color: RgbaColor): number {
  const r = linearizeChannel(color.r);
  const g = linearizeChannel(color.g);
  const b = linearizeChannel(color.b);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Computes the exact WCAG 2.1 contrast ratio between `fg` and `bg`, compositing translucency over `backdrop`. */
export function wcagContrastRatio(
  fg: RgbaColor,
  bg: RgbaColor,
  backdrop: RgbaColor = OPAQUE_WHITE,
): number {
  const resolvedBg = bg.a < 1 ? compositeOver(bg, backdrop) : bg;
  const resolvedFg = fg.a < 1 ? compositeOver(fg, resolvedBg) : fg;
  const l1 = relativeLuminance(resolvedFg);
  const l2 = relativeLuminance(resolvedBg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function rgbToHsl(color: RgbaColor): { h: number; s: number; l: number } {
  const r = clamp(color.r, 0, 255) / 255;
  const g = clamp(color.g, 0, 255) / 255;
  const b = clamp(color.b, 0, 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h / 6, s, l };
}

function hueToRgb(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgba(h: number, s: number, l: number, a: number): RgbaColor {
  if (s === 0) {
    const v = Math.round(clamp(l, 0, 1) * 255);
    return { r: v, g: v, b: v, a };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: Math.round(clamp(hueToRgb(p, q, h + 1 / 3), 0, 1) * 255),
    g: Math.round(clamp(hueToRgb(p, q, h), 0, 1) * 255),
    b: Math.round(clamp(hueToRgb(p, q, h - 1 / 3), 0, 1) * 255),
    a,
  };
}

/**
 * Adjusts `fg`'s lightness (preserving hue and saturation) until it reaches `minRatio` WCAG 2.1
 * contrast against `bg` (composited over `backdrop`). Returns `fg` unchanged if it already passes.
 */
export function adjustForContrast(
  fg: RgbaColor,
  bg: RgbaColor,
  minRatio: number,
  backdrop: RgbaColor = OPAQUE_WHITE,
): RgbaColor {
  if (wcagContrastRatio(fg, bg, backdrop) >= minRatio) {
    return fg;
  }
  const resolvedBg = bg.a < 1 ? compositeOver(bg, backdrop) : bg;
  const bgLum = relativeLuminance(resolvedBg);
  const { h, s, l: startL } = rgbToHsl(fg);

  const search = (towardWhite: boolean): RgbaColor => {
    let lo = towardWhite ? startL : 0;
    let hi = towardWhite ? 1 : startL;
    let best = hslToRgba(h, s, towardWhite ? 1 : 0, fg.a);
    for (let i = 0; i < 18; i += 1) {
      const mid = (lo + hi) / 2;
      const candidate = hslToRgba(h, s, mid, fg.a);
      if (wcagContrastRatio(candidate, resolvedBg, backdrop) >= minRatio) {
        best = candidate;
        if (towardWhite) hi = mid;
        else lo = mid;
      } else {
        if (towardWhite) lo = mid;
        else hi = mid;
      }
    }
    return best;
  };

  const preferLight = bgLum < 0.35;
  const primary = search(preferLight);
  if (wcagContrastRatio(primary, resolvedBg, backdrop) >= minRatio) {
    return primary;
  }
  const alternate = search(!preferLight);
  return wcagContrastRatio(alternate, resolvedBg, backdrop) >=
    wcagContrastRatio(primary, resolvedBg, backdrop)
    ? alternate
    : primary;
}

/** Derives WCAG-AA safety tokens (`bg`, `fg`, `border`, `solid`, `onSolid`) from a single base hue. */
export function deriveAaSafetyColors(
  base: RgbaColor,
  canvas: RgbaColor,
  isHighContrast: boolean,
): {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
  readonly solid: string;
  readonly onSolid: string;
} {
  const opaqueCanvas = canvas.a < 1 ? compositeOver(canvas, OPAQUE_WHITE) : canvas;
  const isDark = relativeLuminance(opaqueCanvas) < 0.35;
  const opaqueBase: RgbaColor = { r: base.r, g: base.g, b: base.b, a: 1 };

  const bgColor: RgbaColor = isHighContrast
    ? { r: 0, g: 0, b: 0, a: 1 }
    : {
        ...compositeOver({ ...opaqueBase, a: isDark ? 0.16 : 0.12 }, opaqueCanvas),
        a: 0xd9 / 255,
      };
  const resolvedBg = compositeOver(bgColor, opaqueCanvas);
  const fgColor = adjustForContrast(opaqueBase, resolvedBg, 4.5, opaqueCanvas);
  const borderColor = adjustForContrast(opaqueBase, resolvedBg, 3.0, opaqueCanvas);

  const whiteOnSolid = wcagContrastRatio(OPAQUE_WHITE, opaqueBase);
  const blackOnSolid = wcagContrastRatio(OPAQUE_BLACK, opaqueBase);
  let solidColor = opaqueBase;
  let onSolidColor = whiteOnSolid >= blackOnSolid ? OPAQUE_WHITE : OPAQUE_BLACK;
  if (Math.max(whiteOnSolid, blackOnSolid) < 4.5) {
    solidColor = adjustForContrast(opaqueBase, onSolidColor, 4.5);
    onSolidColor =
      wcagContrastRatio(OPAQUE_WHITE, solidColor) >= wcagContrastRatio(OPAQUE_BLACK, solidColor)
        ? OPAQUE_WHITE
        : OPAQUE_BLACK;
  }

  return {
    bg: formatHexColor(bgColor),
    fg: formatHexColor(fgColor),
    border: formatHexColor(borderColor),
    solid: formatHexColor(solidColor),
    onSolid: formatHexColor(onSolidColor),
  };
}

/**
 * Ensures all 12 `--ura-safety-*` tokens in `tokens` satisfy WCAG 2.1 AA contrast ratios
 * (4.5:1 text, 3.0:1 borders & focus ring), adjusting lightness while preserving hue or falling
 * back to `fallback` when a value is missing or unparseable.
 */
export function clampSafetyTokensToAa(
  tokens: ThemeColorMap,
  fallback: ThemeColorMap,
  isHighContrast: boolean,
): ThemeColorMap {
  const next: ThemeColorMap = { ...tokens };
  const canvas =
    parseCssColor(next['--ura-bg-canvas']) ??
    parseCssColor(fallback['--ura-bg-canvas']) ??
    OPAQUE_WHITE;
  const surface = parseCssColor(next['--ura-bg-surface']) ?? canvas;
  const subtle = parseCssColor(next['--ura-bg-subtle']) ?? canvas;

  const baseBackdrops = resolveBaseSurfaceBackdrops(next);

  const worstBaseRatio = (
    color: RgbaColor,
    bg: RgbaColor,
  ): { ratio: number; backdrop: RgbaColor } => {
    let minRatio = Number.POSITIVE_INFINITY;
    let worst = canvas;
    for (const backdrop of baseBackdrops) {
      const ratio = wcagContrastRatio(color, bg, backdrop);
      if (ratio < minRatio) {
        minRatio = ratio;
        worst = backdrop;
      }
    }
    return { ratio: minRatio, backdrop: worst };
  };

  const clampGroup = (
    bgVar: ColorTokenVar,
    fgVar: ColorTokenVar,
    borderVar: ColorTokenVar,
  ): void => {
    const bg = parseCssColor(next[bgVar]) ?? parseCssColor(fallback[bgVar]);
    const fg = parseCssColor(next[fgVar]) ?? parseCssColor(fallback[fgVar]);
    const border = parseCssColor(next[borderVar]) ?? parseCssColor(fallback[borderVar]);
    if (!bg || !fg || !border) {
      next[bgVar] = fallback[bgVar];
      next[fgVar] = fallback[fgVar];
      next[borderVar] = fallback[borderVar];
      return;
    }
    const resolvedBg = isHighContrast ? { r: 0, g: 0, b: 0, a: 1 } : bg;
    const fgCheck = worstBaseRatio(fg, resolvedBg);
    const clampedFg =
      fgCheck.ratio >= 4.5 ? fg : adjustForContrast(fg, resolvedBg, 4.6, fgCheck.backdrop);
    const finalFgCheck = worstBaseRatio(clampedFg, resolvedBg);
    const finalFg =
      finalFgCheck.ratio >= 4.5
        ? clampedFg
        : adjustForContrast(clampedFg, resolvedBg, 4.6, finalFgCheck.backdrop);

    const borderCheck = worstBaseRatio(border, resolvedBg);
    const clampedBorder =
      borderCheck.ratio >= 3.0
        ? border
        : adjustForContrast(border, resolvedBg, 3.1, borderCheck.backdrop);
    const finalBorderCheck = worstBaseRatio(clampedBorder, resolvedBg);
    const finalBorder =
      finalBorderCheck.ratio >= 3.0
        ? clampedBorder
        : adjustForContrast(clampedBorder, resolvedBg, 3.1, finalBorderCheck.backdrop);

    next[bgVar] = formatHexColor(resolvedBg);
    next[fgVar] =
      worstBaseRatio(finalFg, resolvedBg).ratio >= 4.5 ? formatHexColor(finalFg) : fallback[fgVar];
    next[borderVar] =
      worstBaseRatio(finalBorder, resolvedBg).ratio >= 3.0
        ? formatHexColor(finalBorder)
        : fallback[borderVar];
  };

  clampGroup('--ura-safety-warning-bg', '--ura-safety-warning-fg', '--ura-safety-warning-border');
  clampGroup('--ura-safety-error-bg', '--ura-safety-error-fg', '--ura-safety-error-border');
  clampGroup(
    '--ura-safety-elevated-bg',
    '--ura-safety-elevated-fg',
    '--ura-safety-elevated-border',
  );

  const errorSolid =
    parseCssColor(next['--ura-safety-error-solid']) ??
    parseCssColor(fallback['--ura-safety-error-solid']);
  const errorOnSolid =
    parseCssColor(next['--ura-safety-error-on-solid']) ??
    parseCssColor(fallback['--ura-safety-error-on-solid']);
  if (errorSolid && errorOnSolid) {
    next['--ura-safety-error-solid'] = formatHexColor(errorSolid);
    next['--ura-safety-error-on-solid'] = formatHexColor(
      adjustForContrast(errorOnSolid, errorSolid, 4.5, canvas),
    );
  } else {
    next['--ura-safety-error-solid'] = fallback['--ura-safety-error-solid'];
    next['--ura-safety-error-on-solid'] = fallback['--ura-safety-error-on-solid'];
  }

  const rawFocus =
    parseCssColor(next['--ura-safety-focus-ring']) ??
    parseCssColor(fallback['--ura-safety-focus-ring']);
  if (rawFocus) {
    let focus = rawFocus;
    for (const bg of [canvas, surface, subtle]) {
      focus = adjustForContrast(focus, bg, 3.0, canvas);
    }
    const minFocusRatio = Math.min(
      wcagContrastRatio(focus, canvas, canvas),
      wcagContrastRatio(focus, surface, canvas),
      wcagContrastRatio(focus, subtle, canvas),
    );
    next['--ura-safety-focus-ring'] =
      minFocusRatio >= 3.0 ? formatHexColor(focus) : fallback['--ura-safety-focus-ring'];
  } else {
    next['--ura-safety-focus-ring'] = fallback['--ura-safety-focus-ring'];
  }

  return next;
}

function resolveBaseSurfaceBackdrops(colors: ThemeColorMap): readonly RgbaColor[] {
  const rawCanvas = parseCssColor(colors['--ura-bg-canvas']) ?? OPAQUE_WHITE;
  const canvas = rawCanvas.a < 1 ? compositeOver(rawCanvas, OPAQUE_WHITE) : rawCanvas;
  const backdrops: RgbaColor[] = [];

  for (const surfaceVar of BASE_SURFACE_VARS) {
    const parsed = parseCssColor(colors[surfaceVar]);
    if (!parsed) {
      continue;
    }
    backdrops.push(parsed.a < 1 ? compositeOver(parsed, canvas) : parsed);
  }

  return backdrops.length > 0 ? backdrops : [canvas];
}

/**
 * Share of a backdrop pixel that blurred, text-dense content can cover. Floating glass always sits
 * over the app's own UI behind a strong blur, so its realistic backdrop is a base surface, or that
 * surface with this much primary-text "ink" smeared into it (dense code or prose under the blur).
 */
export const GLASS_BLURRED_INK_COVERAGE = 0.3;

function resolveGlassBackdrops(
  colors: ThemeColorMap,
  baseBackdrops: readonly RgbaColor[],
): readonly RgbaColor[] {
  const ink = parseCssColor(colors['--ura-fg-primary']);
  if (!ink) {
    return baseBackdrops;
  }
  const smear = { ...ink, a: ink.a * GLASS_BLURRED_INK_COVERAGE };
  return [...baseBackdrops, ...baseBackdrops.map((surface) => compositeOver(smear, surface))];
}

function glassBackdropContrast(
  fg: RgbaColor,
  bg: RgbaColor,
  glassBackdrops: readonly RgbaColor[],
): number {
  let ratio = Number.POSITIVE_INFINITY;
  for (const backdrop of glassBackdrops) {
    ratio = Math.min(ratio, wcagContrastRatio(fg, bg, backdrop));
  }
  return ratio;
}

/** Worst case over any sRGB backdrop; kept for callers that cannot assume an in-app backdrop. */
export function arbitraryBackdropContrast(fg: RgbaColor, bg: RgbaColor): number {
  // Every filtered sRGB backdrop lies between black and white channel-wise.
  const darkest = compositeOver(bg, OPAQUE_BLACK);
  const lightest = compositeOver(bg, OPAQUE_WHITE);
  const minBg = relativeLuminance(darkest);
  const maxBg = relativeLuminance(lightest);
  const minFg = relativeLuminance(compositeOver(fg, darkest));
  const maxFg = relativeLuminance(compositeOver(fg, lightest));
  if (maxFg < minBg) {
    return (minBg + 0.05) / (maxFg + 0.05);
  }
  if (minFg > maxBg) {
    return (minFg + 0.05) / (maxBg + 0.05);
  }
  return 1;
}

/**
 * Evaluates all required WCAG 2.1 AA contrast pairs for a theme color map and returns any failures.
 * Floating glass is checked against the app's own backdrops (base surfaces, plain and with blurred
 * dense text); translucent element fills and safety tints are checked against the base surfaces.
 */
export function evaluateThemeContrast(colors: ThemeColorMap): FailingContrastPair[] {
  const backdrops = resolveBaseSurfaceBackdrops(colors);
  const glassBackdrops = resolveGlassBackdrops(colors, backdrops);
  const primaryBackdrop = backdrops[0] ?? OPAQUE_WHITE;
  const failures: FailingContrastPair[] = [];

  for (const pair of REQUIRED_CONTRAST_PAIRS) {
    const fg = parseCssColor(colors[pair.fgVar]);
    const bg = parseCssColor(colors[pair.bgVar]);
    if (!fg || !bg) {
      failures.push({
        pairId: pair.pairId,
        fgVar: pair.fgVar,
        bgVar: pair.bgVar,
        ratio: 0,
        requiredRatio: pair.minRatio,
      });
      continue;
    }

    let rawRatio: number;
    if (GLASS_BG_VARS.includes(pair.bgVar)) {
      rawRatio = glassBackdropContrast(fg, bg, glassBackdrops);
    } else if (bg.a < 1) {
      rawRatio = Number.POSITIVE_INFINITY;
      for (const backdrop of backdrops) {
        rawRatio = Math.min(rawRatio, wcagContrastRatio(fg, bg, backdrop));
      }
    } else {
      rawRatio = wcagContrastRatio(fg, bg, primaryBackdrop);
    }

    if (rawRatio < pair.minRatio) {
      failures.push({
        pairId: pair.pairId,
        fgVar: pair.fgVar,
        bgVar: pair.bgVar,
        ratio: Math.round(rawRatio * 100) / 100,
        requiredRatio: pair.minRatio,
      });
    }
  }

  return failures;
}
