import { describe, expect, test } from 'bun:test';
import {
  compositeOver,
  evaluateThemeContrast,
  type FailingContrastPair,
  GLASS_BLURRED_INK_COVERAGE,
  parseCssColor,
  REQUIRED_CONTRAST_PAIRS,
  wcagContrastRatio,
} from '../src/contrast';
import {
  BUILTIN_THEMES,
  type ColorTokenVar,
  GLASS_EFFECTS,
  LOCKED_SAFETY_TOKENS,
  STRUCTURAL_TOKENS,
} from '../src/theme-tokens';

describe('parseCssColor', () => {
  test('expands three-digit hex', () => {
    expect(parseCssColor('#aB3')).toEqual({ r: 170, g: 187, b: 51, a: 1 });
  });

  test('expands four-digit hex including alpha', () => {
    expect(parseCssColor('#aB38')).toEqual({ r: 170, g: 187, b: 51, a: 136 / 255 });
  });

  test('parses six-digit hex with surrounding whitespace', () => {
    expect(parseCssColor('  #12aBcD  ')).toEqual({ r: 18, g: 171, b: 205, a: 1 });
  });

  test('parses eight-digit hex including alpha', () => {
    expect(parseCssColor('#12aBcD80')).toEqual({ r: 18, g: 171, b: 205, a: 128 / 255 });
  });

  test('rejects unsupported and malformed colors', () => {
    for (const raw of ['', 'red', 'rgb(0, 0, 0)', '123456', '#12', '#12345', '#1234567', '#xyz']) {
      expect(parseCssColor(raw)).toBeNull();
    }
  });
});

test('compositeOver uses Porter-Duff source-over with two translucent colors', () => {
  expect(compositeOver({ r: 255, g: 0, b: 0, a: 0.5 }, { r: 0, g: 0, b: 255, a: 0.25 })).toEqual({
    r: 204,
    g: 0,
    b: 51,
    a: 0.625,
  });
});

describe('wcagContrastRatio', () => {
  const black = { r: 0, g: 0, b: 0, a: 1 };
  const white = { r: 255, g: 255, b: 255, a: 1 };

  test('returns 1 for identical colors and 21 for black and white in either order', () => {
    expect(wcagContrastRatio(black, black)).toBe(1);
    expect(wcagContrastRatio(black, white)).toBe(21);
    expect(wcagContrastRatio(white, black)).toBe(21);
  });

  test('composites background over the backdrop before compositing foreground', () => {
    const fg = { ...white, a: 0.5 };
    const bg = { ...white, a: 0.5 };
    expect(wcagContrastRatio(fg, bg, black)).toBeCloseTo(
      wcagContrastRatio(
        { r: 191.25, g: 191.25, b: 191.25, a: 1 },
        { r: 127.5, g: 127.5, b: 127.5, a: 1 },
      ),
      10,
    );
  });
});

test('locks exactly the twelve safety color variables', () => {
  const expected: ColorTokenVar[] = [
    '--ura-safety-warning-bg',
    '--ura-safety-warning-fg',
    '--ura-safety-warning-border',
    '--ura-safety-error-bg',
    '--ura-safety-error-fg',
    '--ura-safety-error-border',
    '--ura-safety-error-solid',
    '--ura-safety-error-on-solid',
    '--ura-safety-elevated-bg',
    '--ura-safety-elevated-fg',
    '--ura-safety-elevated-border',
    '--ura-safety-focus-ring',
  ];
  expect([...LOCKED_SAFETY_TOKENS].sort()).toEqual(expected.sort());
});

describe('theme contrast', () => {
  test('requires WCAG AA thresholds for both text and UI pairs', () => {
    const thresholds = new Set(
      REQUIRED_CONTRAST_PAIRS.map((pair) => `${pair.category}:${pair.minRatio}`),
    );
    expect([...thresholds].sort()).toEqual(['text:4.5', 'ui:3']);
  });

  test('all three built-in themes pass every required contrast pair', () => {
    expect(Object.keys(BUILTIN_THEMES).sort()).toEqual([
      'high-contrast',
      'usagii-dark',
      'usagii-warm-light',
    ]);
    for (const [mode, colors] of Object.entries(BUILTIN_THEMES)) {
      expect(evaluateThemeContrast(colors), mode).toEqual([]);
    }
  });

  test('floating glass text passes AA over the app backdrops (surfaces, plain and with blurred text) in all three modes', () => {
    for (const [mode, colors] of Object.entries(BUILTIN_THEMES)) {
      const glass = ['--ura-surface-frosted-bg', '--ura-glass-floating-bg'] as const;
      for (const bgVar of glass) {
        expect(parseCssColor(colors[bgVar])?.a).toBeGreaterThan(0);
        if (mode === 'high-contrast') {
          expect(parseCssColor(colors[bgVar])?.a).toBe(1);
        } else {
          expect(parseCssColor(colors[bgVar])?.a).toBeLessThan(1);
        }
        for (const fgVar of [
          '--ura-fg-primary',
          '--ura-fg-secondary',
          '--ura-fg-muted',
          '--ura-accent-fg',
        ] as const) {
          expect(REQUIRED_CONTRAST_PAIRS).toContainEqual(
            expect.objectContaining({ fgVar, bgVar, minRatio: 4.5 }),
          );
        }
      }
      for (const { fgVar, bgVar } of REQUIRED_CONTRAST_PAIRS.filter(
        (pair) => pair.category === 'text' && glass.some((bgVar) => bgVar === pair.bgVar),
      )) {
        const fg = parseCssColor(colors[fgVar]);
        const bg = parseCssColor(colors[bgVar]);
        if (!fg || !bg) {
          throw new Error(`Invalid color in ${mode}: ${fgVar} on ${bgVar}`);
        }
        const ink = parseCssColor(colors['--ura-fg-primary']);
        if (!ink) {
          throw new Error(`Invalid ink color in ${mode}`);
        }
        for (const surfaceVar of [
          '--ura-bg-canvas',
          '--ura-bg-surface',
          '--ura-bg-elevated',
          '--ura-bg-subtle',
        ] as const) {
          const surface = parseCssColor(colors[surfaceVar]);
          if (!surface) {
            throw new Error(`Invalid surface in ${mode}: ${surfaceVar}`);
          }
          const smeared = compositeOver({ ...ink, a: GLASS_BLURRED_INK_COVERAGE }, surface);
          for (const backdrop of [surface, smeared]) {
            expect(wcagContrastRatio(fg, bg, backdrop)).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
    expect(GLASS_EFFECTS['high-contrast']['--ura-glass-floating-blur']).toBe('0px');
  });

  test('chrome is opaque and every element fill has AA text and a 3:1 boundary on it', () => {
    for (const [mode, colors] of Object.entries(BUILTIN_THEMES)) {
      for (const surface of [
        '--ura-bg-canvas',
        '--ura-bg-surface',
        '--ura-bg-elevated',
        '--ura-bg-subtle',
      ] as const) {
        expect(parseCssColor(colors[surface])?.a).toBe(1);
        expect(REQUIRED_CONTRAST_PAIRS).toContainEqual(
          expect.objectContaining({ fgVar: '--ura-border-strong', bgVar: surface, minRatio: 3 }),
        );
      }
      for (const bgVar of [
        '--ura-element-fill-rest',
        '--ura-element-fill-hover',
        '--ura-element-fill-selected',
      ] as const) {
        const fill = parseCssColor(colors[bgVar]);
        expect(fill?.a).toBeGreaterThan(0);
        if (mode === 'high-contrast') {
          expect(fill?.a).toBe(1);
        } else {
          expect(fill?.a).toBeLessThan(1);
        }
        for (const fgVar of [
          '--ura-fg-primary',
          '--ura-fg-secondary',
          '--ura-fg-muted',
          '--ura-accent-fg',
        ] as const) {
          expect(REQUIRED_CONTRAST_PAIRS).toContainEqual(
            expect.objectContaining({ fgVar, bgVar, minRatio: 4.5 }),
          );
        }
        expect(REQUIRED_CONTRAST_PAIRS).toContainEqual(
          expect.objectContaining({ fgVar: '--ura-border-strong', bgVar, minRatio: 3 }),
        );
      }
    }
  });

  test('rejects element text that passes on canvas but fails with the fill on another surface', () => {
    const bgVar = '--ura-element-fill-selected';
    const fgVar = '--ura-fg-muted';
    const colors = {
      ...BUILTIN_THEMES['usagii-dark'],
      '--ura-bg-subtle': '#424242',
      [bgVar]: '#FFFFFF24',
    };
    const fg = parseCssColor(colors[fgVar]);
    const fill = parseCssColor(colors[bgVar]);
    const canvas = parseCssColor(colors['--ura-bg-canvas']);
    if (!fg || !fill || !canvas) {
      throw new Error('Expected valid test colors');
    }
    expect(wcagContrastRatio(fg, fill, canvas)).toBeGreaterThanOrEqual(4.5);
    expect(evaluateThemeContrast(colors)).toContainEqual(
      expect.objectContaining({ fgVar, bgVar, requiredRatio: 4.5 }),
    );
  });

  test('rejects a low-contrast field or switch boundary on opaque and glass containers', () => {
    const fgVar = '--ura-border-strong';
    const colors = {
      ...BUILTIN_THEMES['usagii-dark'],
      [fgVar]: '#302C28',
    };
    const failures = evaluateThemeContrast(colors);
    for (const bgVar of [
      '--ura-bg-elevated',
      '--ura-surface-frosted-bg',
      '--ura-glass-floating-bg',
    ] as const) {
      expect(failures).toContainEqual(expect.objectContaining({ fgVar, bgVar, requiredRatio: 3 }));
    }
  });

  test('rejects a field border that passes on the opaque shell but fails over bright glass', () => {
    const fgVar = '--ura-border-strong';
    const bgVar = '--ura-glass-floating-bg';
    // Calibrated warm gray: >= 3 on the opaque elevated shell (~3.14), < 3 over bright glass (~2.86).
    const colors = { ...BUILTIN_THEMES['usagii-dark'], [fgVar]: '#716961' };
    const failures = evaluateThemeContrast(colors);
    expect(failures).not.toContainEqual(
      expect.objectContaining({ fgVar, bgVar: '--ura-bg-elevated' }),
    );
    expect(failures).toContainEqual(expect.objectContaining({ fgVar, bgVar, requiredRatio: 3 }));
  });

  test('rejects glass that passes over a plain surface but fails over blurred text behind it', () => {
    const colors = BUILTIN_THEMES['usagii-dark'];
    const bgVar = '--ura-glass-floating-bg';
    const fgVar = '--ura-fg-muted';
    const fg = parseCssColor(colors[fgVar]);
    const bg = parseCssColor('#18161314');
    const canvas = parseCssColor(colors['--ura-bg-canvas']);
    const ink = parseCssColor(colors['--ura-fg-primary']);
    if (!fg || !bg || !canvas || !ink) {
      throw new Error('Expected valid test colors');
    }
    const smeared = compositeOver({ ...ink, a: GLASS_BLURRED_INK_COVERAGE }, canvas);
    expect(wcagContrastRatio(fg, bg, canvas)).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio(fg, bg, smeared)).toBeLessThan(4.5);
    expect(evaluateThemeContrast({ ...colors, [bgVar]: '#18161314' })).toContainEqual(
      expect.objectContaining({ fgVar, bgVar, requiredRatio: 4.5 }),
    );
  });

  test('reports the exact failing pair with a ratio rounded to two decimals', () => {
    const fgVar = '--ura-status-success-fg';
    const bgVar = '--ura-status-success-bg';
    const pair = REQUIRED_CONTRAST_PAIRS.find(
      (entry) => entry.fgVar === fgVar && entry.bgVar === bgVar,
    );
    if (!pair) {
      throw new Error('Missing required success text contrast pair');
    }
    const colors = { ...BUILTIN_THEMES['high-contrast'], [fgVar]: '#444444' };
    const expected: FailingContrastPair = {
      pairId: pair.pairId,
      fgVar,
      bgVar,
      ratio: 2.16,
      requiredRatio: 4.5,
    };
    expect(evaluateThemeContrast(colors)).toEqual([expected]);
  });

  test('defines 24px safety blur and translucent safety tints in light/dark with opaque high-contrast', () => {
    expect(STRUCTURAL_TOKENS['--ura-surface-frosted-blur']).toBe('16px');
    expect(STRUCTURAL_TOKENS['--ura-safety-frosted-blur']).toBe('24px');

    const safetyBgVars: readonly ColorTokenVar[] = [
      '--ura-safety-warning-bg',
      '--ura-safety-error-bg',
      '--ura-safety-elevated-bg',
    ];

    for (const mode of ['usagii-warm-light', 'usagii-dark'] as const) {
      for (const bgVar of safetyBgVars) {
        const parsed = parseCssColor(BUILTIN_THEMES[mode][bgVar]);
        expect(parsed).not.toBeNull();
        expect(parsed?.a).toBeLessThan(1);
        expect(parsed?.a).toBeGreaterThan(0);
      }
    }

    for (const bgVar of safetyBgVars) {
      const parsed = parseCssColor(BUILTIN_THEMES['high-contrast'][bgVar]);
      expect(parsed).not.toBeNull();
      expect(parsed?.a).toBe(1);
    }
  });

  test('fails a translucent safety tint that passes over canvas but fails over another base surface', () => {
    const colors = {
      ...BUILTIN_THEMES['usagii-warm-light'],
      '--ura-bg-canvas': '#FAF8F5',
      '--ura-bg-surface': '#F3EFEA',
      '--ura-bg-elevated': '#FFFFFF',
      // Pinned so the fixture keeps a darker base surface whatever the built-in palette is.
      '--ura-bg-subtle': '#EAE4DC',
      '--ura-safety-warning-bg': '#FDF1DC66',
      '--ura-safety-warning-fg': '#985E00',
    };
    const fg = parseCssColor(colors['--ura-safety-warning-fg']);
    const bg = parseCssColor(colors['--ura-safety-warning-bg']);
    const canvas = parseCssColor(colors['--ura-bg-canvas']);
    const subtle = parseCssColor(colors['--ura-bg-subtle']);
    if (!fg || !bg || !canvas || !subtle) {
      throw new Error('Expected valid test colors');
    }

    expect(wcagContrastRatio(fg, bg, canvas)).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrastRatio(fg, bg, subtle)).toBeLessThan(4.5);

    expect(evaluateThemeContrast(colors)).toEqual([
      {
        pairId: 'safety-warning-fg-on-safety-warning-bg',
        fgVar: '--ura-safety-warning-fg',
        bgVar: '--ura-safety-warning-bg',
        ratio: 4.44,
        requiredRatio: 4.5,
      },
    ]);
  });
});
