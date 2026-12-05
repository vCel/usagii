import {
  BUILTIN_THEMES,
  type BuiltinThemeId,
  builtinThemeForSlot,
  type ColorTokenVar,
  evaluateThemeContrast,
  type FailingContrastPair,
  formatHexColor,
  LOCKED_SAFETY_TOKENS,
  parseCssColor,
  type RgbaColor,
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

/**
 * Maps a VS Code theme's `colors` dictionary onto Usagii's semantic color tokens.
 * Invalid per-key values are skipped and recorded without aborting the theme (R12),
 * locked safety tokens always retain their same-mode built-in values (R6),
 * and the resulting token map is evaluated against WCAG 2.1 AA contrast pairs (R16).
 */
export function mapVsCodeColorsToTokens(
  uiTheme: VsCodeUiTheme,
  rawColors: Readonly<Record<string, string>>,
): MappedThemeResult {
  const slotKind = uiThemeToSlotKind(uiTheme);
  const fallbackBuiltinId = builtinThemeForSlot(slotKind);
  const fallbackTokens = BUILTIN_THEMES[fallbackBuiltinId];
  const tokens: ThemeColorMap = { ...fallbackTokens };

  const validColors = new Map<string, RgbaColor>();
  const rejectedKeys = new Set<string>();
  const ignoredSafetyKeys = new Set<string>();

  for (const [key, rawValue] of Object.entries(rawColors)) {
    if (IGNORED_SAFETY_SOURCE_KEYS.has(key)) {
      ignoredSafetyKeys.add(key);
    }
    if (!REFERENCED_VSCODE_KEYS.has(key)) {
      continue;
    }
    const parsed = parseCssColor(rawValue);
    if (parsed === null) {
      rejectedKeys.add(key);
      continue;
    }
    validColors.set(key, parsed);
  }

  for (const entry of VSCODE_COLOR_MAPPING) {
    // Defense-in-depth invariant (R6): never allow mapping onto a locked safety token.
    if (LOCKED_SAFETY_TOKENS.has(entry.targetVar)) {
      continue;
    }
    for (const vscodeKey of entry.vscodeKeys) {
      const parsed = validColors.get(vscodeKey);
      if (parsed !== undefined) {
        tokens[entry.targetVar] = formatMappedColor(entry.targetVar, parsed, slotKind);
        break;
      }
    }
  }

  const failingAaPairs = evaluateThemeContrast(tokens);

  return {
    slotKind,
    fallbackBuiltinId,
    tokens,
    rejectedColorKeys: [...rejectedKeys].sort(),
    ignoredSafetySourceKeys: [...ignoredSafetyKeys].sort(),
    failingAaPairs,
  };
}
