import {
  BUILTIN_THEMES,
  type BuiltinThemeId,
  builtinThemeForSlot,
  type ColorTokenVar,
  clampSafetyTokensToAa,
  compositeOver,
  deriveAaSafetyColors,
  evaluateThemeContrast,
  type FailingContrastPair,
  formatHexColor,
  parseCssColor,
  type RgbaColor,
  relativeLuminance,
  type ThemeColorMap,
  type ThemeSlotKind,
} from '@usagii/shared';
import type { VsCodeUiTheme } from './parser';

/** Mapping entry binding one non-safety Usagii color token to priority-ordered VS Code color keys. */
export interface ColorMappingEntry {
  readonly targetVar: ColorTokenVar;
  readonly vscodeKeys: readonly string[];
  readonly description: string;
}

/** Result of mapping a VS Code theme's `colors` dictionary into Usagii's semantic color tokens. */
export interface MappedThemeResult {
  readonly slotKind: ThemeSlotKind;
  readonly fallbackBuiltinId: BuiltinThemeId;
  readonly tokens: ThemeColorMap;
  readonly rejectedColorKeys: readonly string[];
  readonly ignoredSafetySourceKeys: readonly string[];
  readonly failingAaPairs: readonly FailingContrastPair[];
}

const FROSTED_SURFACE_ALPHA = 0xcc / 255;

/**
 * Priority-ordered mapping from non-safety Usagii color tokens to VS Code theme `colors` keys.
 * Safety-critical tokens in {@link LOCKED_SAFETY_TOKENS} are intentionally excluded (R6).
 */
export const VSCODE_COLOR_MAPPING: readonly ColorMappingEntry[] = [
  {
    targetVar: '--ura-bg-canvas',
    vscodeKeys: ['editor.background'],
    description: 'Primary application canvas background',
  },
  {
    targetVar: '--ura-bg-surface',
    vscodeKeys: ['sideBar.background', 'panel.background', 'editorWidget.background'],
    description: 'Secondary panel and sidebar surface background',
  },
  {
    targetVar: '--ura-bg-elevated',
    vscodeKeys: ['editorWidget.background', 'dropdown.background', 'menu.background'],
    description: 'Elevated popover, dropdown, and floating widget surface',
  },
  {
    targetVar: '--ura-bg-subtle',
    vscodeKeys: [
      'list.hoverBackground',
      'editor.lineHighlightBackground',
      'toolbar.hoverBackground',
    ],
    description: 'Subtle hover and row highlight surface',
  },
  {
    targetVar: '--ura-surface-frosted-bg',
    vscodeKeys: ['notifications.background', 'quickInput.background', 'editorWidget.background'],
    description: 'Translucent floating overlay surface (kept opaque in high-contrast slots)',
  },
  {
    targetVar: '--ura-fg-primary',
    vscodeKeys: ['editor.foreground', 'foreground'],
    description: 'Primary body and heading text color',
  },
  {
    targetVar: '--ura-fg-secondary',
    vscodeKeys: ['sideBar.foreground', 'panelTitle.activeForeground', 'foreground'],
    description: 'Secondary label and chrome text color',
  },
  {
    targetVar: '--ura-fg-muted',
    vscodeKeys: ['descriptionForeground', 'editorLineNumber.foreground', 'tab.inactiveForeground'],
    description: 'Muted helper text and metadata color',
  },
  {
    targetVar: '--ura-fg-disabled',
    vscodeKeys: ['disabledForeground'],
    description: 'Disabled control and inactive label text color',
  },
  {
    targetVar: '--ura-border-subtle',
    vscodeKeys: ['panel.border', 'sideBar.border', 'editorGroup.border', 'widget.border'],
    description: 'Low-emphasis structural divider and container border',
  },
  {
    targetVar: '--ura-border-strong',
    vscodeKeys: ['input.border', 'dropdown.border', 'contrastBorder', 'button.border'],
    description: 'High-emphasis interactive control border',
  },
  {
    targetVar: '--ura-accent-solid',
    vscodeKeys: ['button.background', 'activityBarBadge.background', 'progressBar.background'],
    description: 'Primary solid accent fill for prominent actions',
  },
  {
    targetVar: '--ura-accent-solid-hover',
    vscodeKeys: ['button.hoverBackground', 'button.background'],
    description: 'Hover state fill for primary solid accent actions',
  },
  {
    targetVar: '--ura-accent-on-solid',
    vscodeKeys: ['button.foreground', 'activityBarBadge.foreground'],
    description: 'Foreground text and icon color on solid accent fills',
  },
  {
    targetVar: '--ura-accent-fg',
    vscodeKeys: ['textLink.foreground', 'textLink.activeForeground', 'button.background'],
    description: 'Accent foreground color for links and emphasized text',
  },
  {
    targetVar: '--ura-accent-subtle',
    vscodeKeys: ['list.activeSelectionBackground', 'editor.selectionBackground'],
    description: 'Subtle tinted accent surface for active selections',
  },
  {
    targetVar: '--ura-status-success-bg',
    vscodeKeys: ['diffEditor.insertedTextBackground', 'merge.currentHeaderBackground'],
    description: 'Success banner and badge background surface',
  },
  {
    targetVar: '--ura-status-success-fg',
    vscodeKeys: [
      'terminal.ansiGreen',
      'gitDecoration.addedResourceForeground',
      'testing.iconPassed',
    ],
    description: 'Success status text and icon foreground',
  },
  {
    targetVar: '--ura-status-success-border',
    vscodeKeys: ['testing.iconPassed', 'terminal.ansiGreen'],
    description: 'Success status container border',
  },
  {
    targetVar: '--ura-status-info-bg',
    vscodeKeys: ['inputValidation.infoBackground', 'peekViewEditor.background'],
    description: 'Informational banner and badge background surface',
  },
  {
    targetVar: '--ura-status-info-fg',
    vscodeKeys: ['editorInfo.foreground', 'notificationsInfoIcon.foreground', 'terminal.ansiBlue'],
    description: 'Informational status text and icon foreground',
  },
  {
    targetVar: '--ura-status-info-border',
    vscodeKeys: ['inputValidation.infoBorder', 'editorInfo.foreground'],
    description: 'Informational status container border',
  },
];

const REFERENCED_VSCODE_KEYS: ReadonlySet<string> = new Set(
  VSCODE_COLOR_MAPPING.flatMap((entry) => entry.vscodeKeys),
);

/**
 * VS Code color keys associated with warning, error, or focus semantics.
 * These keys are intentionally ignored so imported themes cannot alter locked safety tokens (R6).
 */
const IGNORED_SAFETY_SOURCE_KEYS: ReadonlySet<string> = new Set([
  'contrastActiveBorder',
  'editorError.background',
  'editorError.border',
  'editorError.foreground',
  'editorWarning.background',
  'editorWarning.border',
  'editorWarning.foreground',
  'errorForeground',
  'focusBorder',
  'inputValidation.errorBackground',
  'inputValidation.errorBorder',
  'inputValidation.errorForeground',
  'inputValidation.warningBackground',
  'inputValidation.warningBorder',
  'inputValidation.warningForeground',
  'list.errorForeground',
  'list.warningForeground',
  'notificationsErrorIcon.foreground',
  'notificationsWarningIcon.foreground',
  'problemsErrorIcon.foreground',
  'problemsWarningIcon.foreground',
]);

/** Maps a normalized VS Code `uiTheme` value to the corresponding Usagii appearance slot kind. */
export function uiThemeToSlotKind(uiTheme: VsCodeUiTheme): ThemeSlotKind {
  switch (uiTheme) {
    case 'vs':
      return 'light';
    case 'vs-dark':
      return 'dark';
    case 'hc-black':
      return 'hc-dark';
    case 'hc-light':
      return 'hc-light';
  }
}

function isHighContrastSlot(slotKind: ThemeSlotKind): boolean {
  return slotKind === 'hc-dark' || slotKind === 'hc-light';
}

function formatMappedColor(
  targetVar: ColorTokenVar,
  color: RgbaColor,
  slotKind: ThemeSlotKind,
): string {
  if (targetVar === '--ura-surface-frosted-bg') {
    if (isHighContrastSlot(slotKind)) {
      return formatHexColor({ ...color, a: 1 });
    }
    if (color.a >= 1) {
      return formatHexColor({ ...color, a: FROSTED_SURFACE_ALPHA });
    }
  }
  return formatHexColor(color);
}

const SAFETY_ERROR_KEYS = [
  'errorForeground',
  'editorError.foreground',
  'inputValidation.errorForeground',
  'list.errorForeground',
  'notificationsErrorIcon.foreground',
  'problemsErrorIcon.foreground',
] as const;

const SAFETY_WARNING_KEYS = [
  'editorWarning.foreground',
  'inputValidation.warningForeground',
  'list.warningForeground',
  'notificationsWarningIcon.foreground',
  'problemsWarningIcon.foreground',
] as const;

const SAFETY_FOCUS_KEYS = ['focusBorder', 'contrastActiveBorder'] as const;

const EXTRA_DIFF_KEYS = [
  'diffEditor.insertedTextBackground',
  'diffEditor.insertedLineBackground',
  'diffEditor.removedTextBackground',
  'diffEditor.removedLineBackground',
  'gitDecoration.addedResourceForeground',
  'terminal.ansiGreen',
] as const;

const ALL_REFERENCED_KEYS: ReadonlySet<string> = new Set([
  ...REFERENCED_VSCODE_KEYS,
  ...SAFETY_ERROR_KEYS,
  ...SAFETY_WARNING_KEYS,
  ...SAFETY_FOCUS_KEYS,
  ...EXTRA_DIFF_KEYS,
]);

function firstValidColor(
  validColors: ReadonlyMap<string, RgbaColor>,
  keys: readonly string[],
): RgbaColor | undefined {
  for (const key of keys) {
    const color = validColors.get(key);
    if (color !== undefined) return color;
  }
  return undefined;
}

/**
 * Maps a VS Code theme's `colors` dictionary onto Usagii's semantic color tokens.
 * Invalid per-key values are skipped and recorded without aborting the theme (R12),
 * safety tokens are mapped from the imported theme and contrast-clamped to WCAG 2.1 AA (4.5:1 text,
 * 3.0:1 borders & focus ring), derived surfaces (`glass-floating-bg`, `element-fill-*`,
 * `element-opaque-*`, `diff-*`) follow the mapped canvas/ink, and the resulting token map is
 * evaluated against WCAG 2.1 AA contrast pairs (R16).
 */
export function mapVsCodeColorsToTokens(
  uiTheme: VsCodeUiTheme,
  rawColors: Readonly<Record<string, string>>,
): MappedThemeResult {
  const slotKind = uiThemeToSlotKind(uiTheme);
  const fallbackBuiltinId = builtinThemeForSlot(slotKind);
  const fallbackTokens = BUILTIN_THEMES[fallbackBuiltinId];
  const tokens: ThemeColorMap = { ...fallbackTokens };
  const isHc = isHighContrastSlot(slotKind);

  const validColors = new Map<string, RgbaColor>();
  const rejectedKeys = new Set<string>();
  const ignoredSafetyKeys = new Set<string>();

  for (const [key, rawValue] of Object.entries(rawColors)) {
    if (!ALL_REFERENCED_KEYS.has(key)) {
      if (IGNORED_SAFETY_SOURCE_KEYS.has(key)) {
        ignoredSafetyKeys.add(key);
      }
      continue;
    }
    const parsed = parseCssColor(rawValue);
    if (parsed === null) {
      rejectedKeys.add(key);
      continue;
    }
    validColors.set(key, parsed);
  }

  const mappedVars = new Set<ColorTokenVar>();
  for (const entry of VSCODE_COLOR_MAPPING) {
    for (const vscodeKey of entry.vscodeKeys) {
      const parsed = validColors.get(vscodeKey);
      if (parsed !== undefined) {
        tokens[entry.targetVar] = formatMappedColor(entry.targetVar, parsed, slotKind);
        mappedVars.add(entry.targetVar);
        break;
      }
    }
  }

  // Map diff tokens from VS Code diffEditor / gitDecoration keys when present.
  const diffAddBg = firstValidColor(validColors, [
    'diffEditor.insertedTextBackground',
    'diffEditor.insertedLineBackground',
  ]);
  if (diffAddBg) tokens['--ura-diff-add-bg'] = formatHexColor(diffAddBg);
  const diffAddFg = firstValidColor(validColors, [
    'gitDecoration.addedResourceForeground',
    'terminal.ansiGreen',
  ]);
  if (diffAddFg) tokens['--ura-diff-add-fg'] = formatHexColor(diffAddFg);
  const diffRemoveBg = firstValidColor(validColors, [
    'diffEditor.removedTextBackground',
    'diffEditor.removedLineBackground',
  ]);
  if (diffRemoveBg) tokens['--ura-diff-remove-bg'] = formatHexColor(diffRemoveBg);

  // Derive glass-floating-bg, element-fill-*, and element-opaque-* from mapped canvas/ink.
  const canvas =
    parseCssColor(tokens['--ura-bg-canvas']) ?? parseCssColor(fallbackTokens['--ura-bg-canvas']);
  const subtle = parseCssColor(tokens['--ura-bg-subtle']) ?? canvas;
  const ink =
    parseCssColor(tokens['--ura-fg-primary']) ?? parseCssColor(fallbackTokens['--ura-fg-primary']);
  if (canvas && subtle && !isHc) {
    const isDark = relativeLuminance(canvas) < 0.35;
    if (mappedVars.has('--ura-bg-subtle') || mappedVars.has('--ura-bg-canvas')) {
      tokens['--ura-glass-floating-bg'] = formatHexColor({
        r: subtle.r,
        g: subtle.g,
        b: subtle.b,
        a: isDark ? 0x8a / 255 : 0x8f / 255,
      });
    }
    if (ink && (mappedVars.has('--ura-fg-primary') || mappedVars.has('--ura-bg-canvas'))) {
      const alphas: readonly [ColorTokenVar, ColorTokenVar, number] = isDark
        ? ['--ura-element-fill-rest', '--ura-element-opaque-rest', 0.05]
        : ['--ura-element-fill-rest', '--ura-element-opaque-rest', 0.04];
      const hoverAlpha = isDark ? 0.08 : 0.07;
      const selectedAlpha = isDark ? 0.11 : 0.1;
      const pairs: readonly (readonly [ColorTokenVar, ColorTokenVar, number])[] = [
        alphas,
        ['--ura-element-fill-hover', '--ura-element-opaque-hover', hoverAlpha],
        ['--ura-element-fill-selected', '--ura-element-opaque-selected', selectedAlpha],
      ];
      for (const [fillVar, opaqueVar, alpha] of pairs) {
        const fill: RgbaColor = { r: ink.r, g: ink.g, b: ink.b, a: alpha };
        tokens[fillVar] = formatHexColor(fill);
        tokens[opaqueVar] = formatHexColor({ ...compositeOver(fill, canvas), a: 1 });
      }
    }
  }

  // Recolourable safety tokens: derive from imported error/warning/focus keys and clamp to WCAG AA.
  if (canvas) {
    const errorBase = firstValidColor(validColors, SAFETY_ERROR_KEYS);
    if (errorBase) {
      const derived = deriveAaSafetyColors(errorBase, canvas, isHc);
      tokens['--ura-safety-error-bg'] = derived.bg;
      tokens['--ura-safety-error-fg'] = derived.fg;
      tokens['--ura-safety-error-border'] = derived.border;
      tokens['--ura-safety-error-solid'] = derived.solid;
      tokens['--ura-safety-error-on-solid'] = derived.onSolid;
    }

    const warningBase = firstValidColor(validColors, SAFETY_WARNING_KEYS);
    if (warningBase) {
      const derived = deriveAaSafetyColors(warningBase, canvas, isHc);
      tokens['--ura-safety-warning-bg'] = derived.bg;
      tokens['--ura-safety-warning-fg'] = derived.fg;
      tokens['--ura-safety-warning-border'] = derived.border;
    }

    const focusBase = firstValidColor(validColors, SAFETY_FOCUS_KEYS);
    if (focusBase) {
      tokens['--ura-safety-focus-ring'] = formatHexColor({ ...focusBase, a: 1 });
    }
  }

  const clampedTokens = clampSafetyTokensToAa(tokens, fallbackTokens, isHc);
  const failingAaPairs = evaluateThemeContrast(clampedTokens);

  return {
    slotKind,
    fallbackBuiltinId,
    tokens: clampedTokens,
    rejectedColorKeys: [...rejectedKeys].sort(),
    ignoredSafetySourceKeys: [...ignoredSafetyKeys].sort(),
    failingAaPairs,
  };
}
