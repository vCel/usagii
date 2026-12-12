/**
 * @primitive BUILTIN_THEME_IDS
 * @invariants Single source of truth for the current built-in theme identifiers (frozen
 * `as const` tuple); {@link BuiltinThemeId} and `builtinThemeIdSchema` derive from it. Frozen
 * DB migrations (0002, 0028) intentionally keep their own literals and never import this.
 * @consumers `BuiltinThemeId`, `builtinThemeIdSchema` (`appearance.ts`), `BUILTIN_THEMES`
 */
export const BUILTIN_THEME_IDS = Object.freeze([
  'usagii-warm-light',
  'usagii-dark',
  'high-contrast',
] as const);

/** Identifier of one of Usagii's three built-in color themes (see {@link BUILTIN_THEME_IDS}). */
export type BuiltinThemeId = (typeof BUILTIN_THEME_IDS)[number];

/**
 * @primitive LEGACY_BUILTIN_THEME_IDS
 * @invariants Frozen map of the built-in theme identifiers persisted before the uraura -> usagii
 * rename to their current {@link BuiltinThemeId} (`uraura-warm-light` -> `usagii-warm-light`,
 * `uraura-dark` -> `usagii-dark`; `high-contrast` never changed). Profile DBs
 * (`appearance_settings`), IPC payloads and UI caches written by older builds may still carry
 * these exact values. Every value is a current built-in id (enforced by `satisfies`).
 * @consumers `isLegacyBuiltinThemeId`, `normalizeLegacyThemeId`, `legacyBuiltinThemeIdSchema`,
 * `packages/shared/test/legacy-theme-ids.test.ts`
 */
export const LEGACY_BUILTIN_THEME_IDS = Object.freeze({
  'uraura-warm-light': 'usagii-warm-light',
  'uraura-dark': 'usagii-dark',
} as const satisfies Record<string, BuiltinThemeId>);

/** A pre-rename built-in theme identifier (see {@link LEGACY_BUILTIN_THEME_IDS}). */
export type LegacyBuiltinThemeId = keyof typeof LEGACY_BUILTIN_THEME_IDS;

/**
 * @primitive isLegacyBuiltinThemeId
 * @invariants Type guard: true only when `value` is a string that is exactly (own key, no case
 * folding, no prototype keys) one of the pre-rename built-in theme identifiers; pure.
 * @consumers `normalizeLegacyThemeId`, `packages/shared/test/legacy-theme-ids.test.ts`
 */
export function isLegacyBuiltinThemeId(value: unknown): value is LegacyBuiltinThemeId {
  return typeof value === 'string' && Object.hasOwn(LEGACY_BUILTIN_THEME_IDS, value);
}

/**
 * Maps an exact pre-rename built-in theme id (`uraura-warm-light`, `uraura-dark`) to its current
 * id; every other value (current ids, imported ids, non-strings) is returned unchanged.
 * @primitive normalizeLegacyThemeId
 * @invariants Exact-match only (no substring/case folding); pure; idempotent.
 * @consumers `themeSlotValueSchema`, `SqliteAppearanceStore` (`isCompatibleSlotValue`)
 */
export function normalizeLegacyThemeId<T>(value: T): T | BuiltinThemeId {
  return isLegacyBuiltinThemeId(value) ? LEGACY_BUILTIN_THEME_IDS[value] : value;
}

/** Appearance slot used to resolve the default built-in theme for a host environment. */
export type ThemeSlotKind = 'light' | 'dark' | 'hc-light' | 'hc-dark';

/** Complete registry of color CSS custom property names across all theme slots. */
export const COLOR_TOKEN_VARS = [
  '--ura-bg-canvas',
  '--ura-bg-surface',
  '--ura-bg-elevated',
  '--ura-bg-subtle',
  '--ura-surface-frosted-bg',
  '--ura-glass-floating-bg',
  '--ura-element-fill-rest',
  '--ura-element-fill-hover',
  '--ura-element-fill-selected',
  '--ura-element-opaque-rest',
  '--ura-element-opaque-hover',
  '--ura-element-opaque-selected',
  '--ura-fg-primary',
  '--ura-fg-secondary',
  '--ura-fg-muted',
  '--ura-fg-disabled',
  '--ura-border-subtle',
  '--ura-border-strong',
  '--ura-accent-solid',
  '--ura-accent-solid-hover',
  '--ura-accent-on-solid',
  '--ura-accent-fg',
  '--ura-accent-subtle',
  '--ura-status-success-bg',
  '--ura-status-success-fg',
  '--ura-status-success-border',
  '--ura-status-info-bg',
  '--ura-status-info-fg',
  '--ura-status-info-border',
  '--ura-diff-add-bg',
  '--ura-diff-add-fg',
  '--ura-diff-remove-bg',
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
  '--ura-role-honey-bg',
  '--ura-role-honey-fg',
  '--ura-role-honey-dot',
  '--ura-role-sky-bg',
  '--ura-role-sky-fg',
  '--ura-role-sky-dot',
  '--ura-role-emerald-bg',
  '--ura-role-emerald-fg',
  '--ura-role-emerald-dot',
  '--ura-role-violet-bg',
  '--ura-role-violet-fg',
  '--ura-role-violet-dot',
  '--ura-role-coral-bg',
  '--ura-role-coral-fg',
  '--ura-role-coral-dot',
  '--ura-role-amber-bg',
  '--ura-role-amber-fg',
  '--ura-role-amber-dot',
  '--ura-role-rose-bg',
  '--ura-role-rose-fg',
  '--ura-role-rose-dot',
  '--ura-role-slate-bg',
  '--ura-role-slate-fg',
  '--ura-role-slate-dot',
] as const;

/** Union of all registered color CSS custom property names. */
export type ColorTokenVar = (typeof COLOR_TOKEN_VARS)[number];

/** Complete mapping from every registered color CSS custom property to its hex color value. */
export type ThemeColorMap = Record<ColorTokenVar, string>;

/** Safety-critical CSS custom properties that imported themes must never override. */
export const LOCKED_SAFETY_TOKENS: ReadonlySet<ColorTokenVar> = new Set<ColorTokenVar>([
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
]);

/** Non-color structural CSS custom properties shared across themes. */
export const STRUCTURAL_TOKENS = {
  '--ura-radius-row': '8px',
  '--ura-radius-control': '12px',
  '--ura-radius-floating': '14px',
  '--ura-radius-panel': '16px',
  '--ura-radius-pill': '9999px',
  '--ura-control-height': '40px',
  '--ura-control-padding-block': '9px',
  '--ura-control-padding-inline': '18px',
  '--ura-label-weight': '500',
  '--ura-display-size': 'clamp(28px, 5vw, 48px)',
  '--ura-display-weight': '750',
  '--ura-heading-size': '24px',
  '--ura-heading-weight': '700',
  '--ura-heading-accent-style': 'italic',
  '--ura-scrollbar-width': 'thin',
  '--ura-scrollbar-size': '10px',
  '--ura-scrollbar-thumb': 'color-mix(in srgb, var(--ura-fg-primary) 24%, transparent)',
  '--ura-scrollbar-track': 'transparent',
  '--ura-scrollbar-radius': 'var(--ura-radius-pill)',
  '--ura-motion-fast': '120ms',
  '--ura-motion-base': '180ms',
  '--ura-motion-ease': 'cubic-bezier(0.2, 0, 0, 1)',
  '--ura-motion-spring': 'linear(0, 0.55 18%, 0.95 35%, 1.14 52%, 1.06 70%, 0.99 86%, 1)',
  '--ura-motion-spring-duration': '240ms',
  '--ura-press-scale': '0.96',
  '--ura-press-duration': '80ms',
  '--ura-press-ease': 'ease',
  '--ura-icon-stroke': '2px',
  '--ura-focus-ring-width': '2px',
  '--ura-focus-ring-offset': '2px',
  '--ura-glass-hairline-width': '1px',
  '--ura-surface-frosted-blur': '16px',
  '--ura-safety-frosted-blur': '24px',
} as const;

/** Per-mode CSS effects for floating glass. */
export const GLASS_EFFECTS = {
  'usagii-warm-light': {
    '--ura-glass-floating-blur': '24px',
    '--ura-glass-floating-saturation': '120%',
    '--ura-elevation-floating': '0 1px 4px #1F1B1814',
  },
  'usagii-dark': {
    '--ura-glass-floating-blur': '24px',
    '--ura-glass-floating-saturation': '125%',
    '--ura-elevation-floating': '0 1px 4px #00000026',
  },
  'high-contrast': {
    '--ura-glass-floating-blur': '0px',
    '--ura-glass-floating-saturation': '100%',
    '--ura-elevation-floating': 'none',
  },
} as const satisfies Record<BuiltinThemeId, Record<`--ura-${string}`, string>>;

/** Built-in theme color maps calibrated to satisfy WCAG 2.1 AA contrast requirements. */
export const BUILTIN_THEMES: Readonly<Record<BuiltinThemeId, ThemeColorMap>> = {
  'usagii-warm-light': {
    '--ura-bg-canvas': '#FCFBF9',
    '--ura-bg-surface': '#F3F1EC',
    '--ura-bg-elevated': '#FFFFFF',
    '--ura-bg-subtle': '#F7F5F0',
    '--ura-surface-frosted-bg': '#FCFBF9ED',
    '--ura-glass-floating-bg': '#FCFBF98F',
    '--ura-element-fill-rest': '#26221D0A',
    '--ura-element-fill-hover': '#26221D12',
    '--ura-element-fill-selected': '#26221D1A',
    '--ura-element-opaque-rest': '#DFD8D0',
    '--ura-element-opaque-hover': '#D9D2CA',
    '--ura-element-opaque-selected': '#D5CEC6',
    '--ura-fg-primary': '#181614',
    '--ura-fg-secondary': '#433E38',
    '--ura-fg-muted': '#575049',
    '--ura-fg-disabled': '#9E968D',
    '--ura-border-subtle': '#26221D14',
    '--ura-border-strong': '#787066',
    '--ura-accent-solid': '#E5A31A',
    '--ura-accent-solid-hover': '#D19110',
    '--ura-accent-on-solid': '#1B1508',
    '--ura-accent-fg': '#784A00',
    '--ura-accent-subtle': '#FDF2D6',
    '--ura-status-success-bg': '#E8F5EE',
    '--ura-status-success-fg': '#146C43',
    '--ura-status-success-border': '#1E8A56',
    '--ura-status-info-bg': '#EAF2FB',
    '--ura-status-info-fg': '#1B5EA6',
    '--ura-status-info-border': '#2D7CD1',
    '--ura-diff-add-bg': '#E8F5EE',
    '--ura-diff-add-fg': '#146C43',
    '--ura-diff-remove-bg': '#FBE9E6',
    '--ura-safety-warning-bg': '#FCF0D9D9',
    '--ura-safety-warning-fg': '#6E4300',
    '--ura-safety-warning-border': '#B06A0A',
    '--ura-safety-error-bg': '#FBE9E6D9',
    '--ura-safety-error-fg': '#8C1D1D',
    '--ura-safety-error-border': '#C93B3B',
    '--ura-safety-error-solid': '#C93B3B',
    '--ura-safety-error-on-solid': '#FFFFFF',
    '--ura-safety-elevated-bg': '#F3E8FDD9',
    '--ura-safety-elevated-fg': '#59208A',
    '--ura-safety-elevated-border': '#7B35B8',
    '--ura-safety-focus-ring': '#9E6600',
    '--ura-role-honey-bg': '#FDF2D6',
    '--ura-role-honey-fg': '#855200',
    '--ura-role-honey-dot': '#D9960F',
    '--ura-role-sky-bg': '#EAF2FB',
    '--ura-role-sky-fg': '#195699',
    '--ura-role-sky-dot': '#2D7CD1',
    '--ura-role-emerald-bg': '#E8F5EE',
    '--ura-role-emerald-fg': '#146C43',
    '--ura-role-emerald-dot': '#1E8A56',
    '--ura-role-violet-bg': '#F3E8FD',
    '--ura-role-violet-fg': '#5D2391',
    '--ura-role-violet-dot': '#7B35B8',
    '--ura-role-coral-bg': '#FBECE9',
    '--ura-role-coral-fg': '#9A3424',
    '--ura-role-coral-dot': '#E26D5C',
    '--ura-role-amber-bg': '#FEF3E2',
    '--ura-role-amber-fg': '#854200',
    '--ura-role-amber-dot': '#D97706',
    '--ura-role-rose-bg': '#FCE7F3',
    '--ura-role-rose-fg': '#9D174D',
    '--ura-role-rose-dot': '#DB2777',
    '--ura-role-slate-bg': '#EBE7E0',
    '--ura-role-slate-fg': '#3B3630',
    '--ura-role-slate-dot': '#6B635A',
  },
  'usagii-dark': {
    '--ura-bg-canvas': '#131214',
    '--ura-bg-surface': '#0D0C0E',
    '--ura-bg-elevated': '#1D1C20',
    '--ura-bg-subtle': '#17161A',
    '--ura-surface-frosted-bg': '#131214EF',
    '--ura-glass-floating-bg': '#17161A8A',
    '--ura-element-fill-rest': '#F5F2EC0D',
    '--ura-element-fill-hover': '#F5F2EC14',
    '--ura-element-fill-selected': '#F5F2EC1D',
    '--ura-element-opaque-rest': '#332D28',
    '--ura-element-opaque-hover': '#3A3530',
    '--ura-element-opaque-selected': '#413C37',
    '--ura-fg-primary': '#F4F2EE',
    '--ura-fg-secondary': '#CBC5BC',
    '--ura-fg-muted': '#ADA79E',
    '--ura-fg-disabled': '#5B5650',
    '--ura-border-subtle': '#F5F2EC14',
    '--ura-border-strong': '#908A82',
    '--ura-accent-solid': '#F5C451',
    '--ura-accent-solid-hover': '#F8D273',
    '--ura-accent-on-solid': '#191408',
    '--ura-accent-fg': '#F5C451',
    '--ura-accent-subtle': '#2B2416',
    '--ura-status-success-bg': '#11251B',
    '--ura-status-success-fg': '#4ADE80',
    '--ura-status-success-border': '#299D69',
    '--ura-status-info-bg': '#111E2F',
    '--ura-status-info-fg': '#60A5FA',
    '--ura-status-info-border': '#3B82CE',
    '--ura-diff-add-bg': '#11251B',
    '--ura-diff-add-fg': '#4ADE80',
    '--ura-diff-remove-bg': '#2E1513',
    '--ura-safety-warning-bg': '#2B1F08D9',
    '--ura-safety-warning-fg': '#FBBF24',
    '--ura-safety-warning-border': '#C9951F',
    '--ura-safety-error-bg': '#2E1513D9',
    '--ura-safety-error-fg': '#F87171',
    '--ura-safety-error-border': '#D45454',
    '--ura-safety-error-solid': '#F87171',
    '--ura-safety-error-on-solid': '#141312',
    '--ura-safety-elevated-bg': '#28153BD9',
    '--ura-safety-elevated-fg': '#D6ADFF',
    '--ura-safety-elevated-border': '#A86EE6',
    '--ura-safety-focus-ring': '#F5C451',
    '--ura-role-honey-bg': '#2B2416',
    '--ura-role-honey-fg': '#F5C451',
    '--ura-role-honey-dot': '#F5C451',
    '--ura-role-sky-bg': '#122136',
    '--ura-role-sky-fg': '#7DD3FC',
    '--ura-role-sky-dot': '#60A5FA',
    '--ura-role-emerald-bg': '#11251B',
    '--ura-role-emerald-fg': '#5EEAD4',
    '--ura-role-emerald-dot': '#34D399',
    '--ura-role-violet-bg': '#251738',
    '--ura-role-violet-fg': '#D8B4FE',
    '--ura-role-violet-dot': '#C084FC',
    '--ura-role-coral-bg': '#2F1B18',
    '--ura-role-coral-fg': '#F5A696',
    '--ura-role-coral-dot': '#F29B89',
    '--ura-role-amber-bg': '#2D1F10',
    '--ura-role-amber-fg': '#FDBA74',
    '--ura-role-amber-dot': '#FB923C',
    '--ura-role-rose-bg': '#2F1624',
    '--ura-role-rose-fg': '#F9A8D4',
    '--ura-role-rose-dot': '#F472B6',
    '--ura-role-slate-bg': '#232125',
    '--ura-role-slate-fg': '#D6D0C7',
    '--ura-role-slate-dot': '#9E988F',
  },
  'high-contrast': {
    '--ura-bg-canvas': '#000000',
    '--ura-bg-surface': '#000000',
    '--ura-bg-elevated': '#000000',
    '--ura-bg-subtle': '#121212',
    '--ura-surface-frosted-bg': '#000000',
    '--ura-glass-floating-bg': '#000000',
    '--ura-element-fill-rest': '#292929',
    '--ura-element-fill-hover': '#3D3D3D',
    '--ura-element-fill-selected': '#444444',
    '--ura-element-opaque-rest': '#292929',
    '--ura-element-opaque-hover': '#3D3D3D',
    '--ura-element-opaque-selected': '#444444',
    '--ura-fg-primary': '#FFFFFF',
    '--ura-fg-secondary': '#FFFFFF',
    '--ura-fg-muted': '#E0E0E0',
    '--ura-fg-disabled': '#949494',
    '--ura-border-subtle': '#FFFFFF',
    '--ura-border-strong': '#FFFFFF',
    '--ura-accent-solid': '#FF9E7D',
    '--ura-accent-solid-hover': '#FFB499',
    '--ura-accent-on-solid': '#000000',
    '--ura-accent-fg': '#FF9E7D',
    '--ura-accent-subtle': '#000000',
    '--ura-status-success-bg': '#000000',
    '--ura-status-success-fg': '#75FFB0',
    '--ura-status-success-border': '#75FFB0',
    '--ura-status-info-bg': '#000000',
    '--ura-status-info-fg': '#8CC8FF',
    '--ura-status-info-border': '#8CC8FF',
    '--ura-diff-add-bg': '#000000',
    '--ura-diff-add-fg': '#75FFB0',
    '--ura-diff-remove-bg': '#000000',
    '--ura-safety-warning-bg': '#000000',
    '--ura-safety-warning-fg': '#FFE066',
    '--ura-safety-warning-border': '#FFE066',
    '--ura-safety-error-bg': '#000000',
    '--ura-safety-error-fg': '#FF9999',
    '--ura-safety-error-border': '#FF9999',
    '--ura-safety-error-solid': '#FF9999',
    '--ura-safety-error-on-solid': '#000000',
    '--ura-safety-elevated-bg': '#000000',
    '--ura-safety-elevated-fg': '#E2BFFF',
    '--ura-safety-elevated-border': '#E2BFFF',
    '--ura-safety-focus-ring': '#FFFF00',
    '--ura-role-honey-bg': '#000000',
    '--ura-role-honey-fg': '#FFE066',
    '--ura-role-honey-dot': '#FFE066',
    '--ura-role-sky-bg': '#000000',
    '--ura-role-sky-fg': '#8CC8FF',
    '--ura-role-sky-dot': '#8CC8FF',
    '--ura-role-emerald-bg': '#000000',
    '--ura-role-emerald-fg': '#75FFB0',
    '--ura-role-emerald-dot': '#75FFB0',
    '--ura-role-violet-bg': '#000000',
    '--ura-role-violet-fg': '#E2BFFF',
    '--ura-role-violet-dot': '#E2BFFF',
    '--ura-role-coral-bg': '#000000',
    '--ura-role-coral-fg': '#FFB499',
    '--ura-role-coral-dot': '#FFB499',
    '--ura-role-amber-bg': '#000000',
    '--ura-role-amber-fg': '#FFB84D',
    '--ura-role-amber-dot': '#FFB84D',
    '--ura-role-rose-bg': '#000000',
    '--ura-role-rose-fg': '#FF99CC',
    '--ura-role-rose-dot': '#FF99CC',
    '--ura-role-slate-bg': '#000000',
    '--ura-role-slate-fg': '#FFFFFF',
    '--ura-role-slate-dot': '#FFFFFF',
  },
};

/** Returns the default built-in theme identifier for an appearance slot. */
export function builtinThemeForSlot(slot: ThemeSlotKind): BuiltinThemeId {
  switch (slot) {
    case 'light':
      return 'usagii-warm-light';
    case 'dark':
      return 'usagii-dark';
    case 'hc-light':
    case 'hc-dark':
      return 'high-contrast';
  }
}
