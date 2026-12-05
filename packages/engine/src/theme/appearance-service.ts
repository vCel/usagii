import { createHash } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path';
import {
  type AppearanceSettings,
  type AppearanceState,
  appearanceSettingsSchema,
  COLOR_TOKEN_VARS,
  type ColorTokenVar,
  evaluateThemeContrast,
  formatHexColor,
  type Message,
  parseCssColor,
  type ThemeColorMap,
  type ThemeSnapshot,
  themeSnapshotSchema,
} from '@usagii/shared';
import { mapVsCodeColorsToTokens } from './color-mapper';
import {
  type ParsedVsCodeTheme,
  type ParseThemeOptions,
  parseVsCodeThemeFile,
  type RawTokenColorRule,
  type ThemeParseErrorCode,
} from './parser';
import {
  type DiscoveredThemeEntry,
  type ScanThemesOptions,
  scanInstalledVsCodeThemes,
} from './scanner';

/** Persistence port required by {@link createAppearanceService}. */
export interface AppearanceStorePort {
  readonly getState: () => AppearanceState | Promise<AppearanceState>;
  readonly updateSettings: (
    settings: AppearanceSettings,
  ) => AppearanceState | Promise<AppearanceState>;
  readonly putTheme: (theme: ThemeSnapshot) => ThemeSnapshot | Promise<ThemeSnapshot>;
  readonly deleteTheme: (themeId: string) => AppearanceState | Promise<AppearanceState>;
}

/** Theme parser seam compatible with Phase 1 {@link parseVsCodeThemeFile}. */
export type ParseThemeFn = (entryPath: string, options?: ParseThemeOptions) => ParsedVsCodeTheme;

/** Editor theme scanner seam compatible with Phase 1 {@link scanInstalledVsCodeThemes}. */
export type ScanThemesFn = (options?: ScanThemesOptions) => DiscoveredThemeEntry[];

/** Wire entry returned by `theme.scan.result`. */
export type ThemeScanEntry = Extract<
  Message,
  { readonly type: 'theme.scan.result' }
>['payload']['entries'][number];

/** Inbound request payload accepted by `theme.import.file`. */
export type ThemeImportRequest = Extract<
  Message,
  { readonly type: 'theme.import.file' }
>['payload'];

/** Service contract handling appearance state, editor scanning, and theme imports. */
export interface AppearanceServicePort {
  readonly getState: () => Promise<AppearanceState>;
  readonly updateSettings: (settings: AppearanceSettings) => Promise<AppearanceState>;
  readonly scanThemes: () => Promise<readonly ThemeScanEntry[]>;
  readonly importTheme: (request: ThemeImportRequest) => Promise<ThemeSnapshot>;
  readonly deleteTheme: (themeId: string) => Promise<AppearanceState>;
}

/** Injectable dependencies for {@link createAppearanceService}. */
export interface AppearanceServiceDeps {
  readonly store: AppearanceStorePort;
  readonly parse?: ParseThemeFn;
  readonly scan?: ScanThemesFn;
}

/** Stable domain error codes surfaced by the appearance service and store. */
export type AppearanceErrorCode =
  | ThemeParseErrorCode
  | 'discovery_not_found'
  | 'invalid_source_path'
  | 'invalid_settings'
  | 'invalid_theme'
  | 'appearance_failed';

/** Plain wire-safe error payload returned for appearance command failures. */
export interface AppearanceWireError {
  readonly code: AppearanceErrorCode;
  readonly message: string;
}

/** Domain error thrown by {@link createAppearanceService} with a stable wire code. */
export class AppearanceServiceError extends Error {
  readonly code: AppearanceErrorCode;

  constructor(code: AppearanceErrorCode, message: string) {
    super(message);
    this.name = 'AppearanceServiceError';
    this.code = code;
  }
}

const KNOWN_ERROR_MESSAGES: Readonly<
  Record<Exclude<AppearanceErrorCode, 'appearance_failed'>, string>
> = {
  file_not_found: 'Theme file was not found.',
  file_too_large: 'Theme file exceeds the maximum allowed size.',
  malformed_jsonc: 'Theme file is not valid JSONC.',
  invalid_root: 'Theme file root must be a JSON object.',
  include_outside_root: 'Theme include path escapes the allowed directory.',
  include_cycle: 'Theme include chain contains a cycle.',
  include_depth_exceeded: 'Theme include chain exceeds the maximum depth.',
  include_not_found: 'Included theme file was not found.',
  discovery_not_found: 'Discovered theme entry was not found.',
  invalid_source_path: 'Theme source path must be an absolute path.',
  invalid_settings: 'Appearance settings are invalid.',
  invalid_theme: 'Theme snapshot is invalid.',
};

const VALID_FONT_STYLES = ['bold', 'italic', 'underline', 'strikethrough'] as const;
const MAX_LABEL_LENGTH = 256;
const MAX_SCOPE_LENGTH = 512;
const MAX_SCOPE_ARRAY_LENGTH = 256;
const MAX_TOKEN_COLOR_RULES = 4096;

function isKnownErrorCode(code: string): code is Exclude<AppearanceErrorCode, 'appearance_failed'> {
  return Object.hasOwn(KNOWN_ERROR_MESSAGES, code);
}

/**
 * Maps an unknown thrown value from an appearance operation to a plain wire-safe error code
 * and constant message without exposing paths, file contents, or raw exception text.
 */
export function toAppearanceWireError(error: unknown): AppearanceWireError {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const rawCode = (error as { readonly code?: unknown }).code;
    if (typeof rawCode === 'string' && isKnownErrorCode(rawCode)) {
      return {
        code: rawCode,
        message: KNOWN_ERROR_MESSAGES[rawCode],
      };
    }
  }
  return {
    code: 'appearance_failed',
    message: 'Appearance operation failed.',
  };
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function normalizePathForId(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function computeThemeId(sourceApp: ThemeSnapshot['sourceApp'], sourcePath: string): string {
  return `import-${sha256Hex(`${sourceApp}\n${normalizePathForId(sourcePath)}`)}`;
}

function resolveDisplayLabel(
  preferredLabel: string | undefined,
  parsedName: string | undefined,
  sourcePath: string,
): string {
  const candidate =
    preferredLabel?.trim() ||
    parsedName?.trim() ||
    basename(sourcePath, extname(sourcePath)).trim() ||
    'Untitled Theme';
  return candidate.slice(0, MAX_LABEL_LENGTH);
}

function normalizeFontStyle(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return '';
  }
  const found = new Set<string>();
  for (const word of trimmed.split(/\s+/)) {
    const lower = word.toLowerCase();
    if (
      lower === 'bold' ||
      lower === 'italic' ||
      lower === 'underline' ||
      lower === 'strikethrough'
    ) {
      found.add(lower);
    }
  }
  if (found.size === 0) {
    return undefined;
  }
  return VALID_FONT_STYLES.filter((style) => found.has(style)).join(' ');
}

function normalizeTokenColorRules(
  rules: readonly RawTokenColorRule[],
): ThemeSnapshot['tokenColors'] {
  const normalized: ThemeSnapshot['tokenColors'] = [];
  const limit = Math.min(rules.length, MAX_TOKEN_COLOR_RULES);

  for (let i = 0; i < limit; i += 1) {
    const rule = rules[i];
    if (rule === undefined) {
      continue;
    }

    const name = typeof rule.name === 'string' ? rule.name.slice(0, MAX_LABEL_LENGTH) : undefined;

    let scope: string | string[] | undefined;
    if (typeof rule.scope === 'string') {
      if (rule.scope.length > 0) {
        scope = rule.scope.slice(0, MAX_SCOPE_LENGTH);
      }
    } else if (Array.isArray(rule.scope)) {
      const scopes: string[] = [];
      for (const entry of rule.scope) {
        if (entry.length > 0) {
          scopes.push(entry.slice(0, MAX_SCOPE_LENGTH));
          if (scopes.length >= MAX_SCOPE_ARRAY_LENGTH) {
            break;
          }
        }
      }
      scope = scopes;
    }

    const parsedFg =
      rule.settings.foreground !== undefined ? parseCssColor(rule.settings.foreground) : null;
    const foreground = parsedFg !== null ? formatHexColor(parsedFg) : undefined;
    const fontStyle = normalizeFontStyle(rule.settings.fontStyle);

    const settings: { foreground?: string; fontStyle?: string } = {};
    if (foreground !== undefined) {
      settings.foreground = foreground;
    }
    if (fontStyle !== undefined) {
      settings.fontStyle = fontStyle;
    }

    const entry: {
      name?: string;
      scope?: string | string[];
      settings: { foreground?: string; fontStyle?: string };
    } = { settings };
    if (name !== undefined) {
      entry.name = name;
    }
    if (scope !== undefined) {
      entry.scope = scope;
    }

    // Preserve fixed field order (name, scope, settings) for deterministic digest JSON.
    const ordered: ThemeSnapshot['tokenColors'][number] = {
      ...(entry.name !== undefined ? { name: entry.name } : {}),
      ...(entry.scope !== undefined ? { scope: entry.scope } : {}),
      settings: entry.settings,
    };
    normalized.push(ordered);
  }

  return normalized;
}

function buildCanonicalTokens(source: ThemeColorMap): ThemeColorMap {
  const ordered = {} as ThemeColorMap;
  for (const tokenVar of COLOR_TOKEN_VARS) {
    ordered[tokenVar as ColorTokenVar] = source[tokenVar];
  }
  return ordered;
}

function toWireScanEntry(entry: DiscoveredThemeEntry): ThemeScanEntry {
  return {
    id: entry.id,
    label: entry.label,
    sourceApp: entry.sourceApp,
    uiTheme: entry.uiTheme,
    themePath: entry.themePath,
  };
}

/**
 * Creates an injectable appearance service orchestrating theme scanning, JSONC parsing,
 * semantic token mapping, WCAG AA evaluation, deterministic digesting, and profile persistence.
 */
export function createAppearanceService(deps: AppearanceServiceDeps): AppearanceServicePort {
  const { store } = deps;
  const parse = deps.parse ?? parseVsCodeThemeFile;
  const scan = deps.scan ?? scanInstalledVsCodeThemes;

  return {
    async getState(): Promise<AppearanceState> {
      return await store.getState();
    },

    async updateSettings(settings: AppearanceSettings): Promise<AppearanceState> {
      const validated = appearanceSettingsSchema.safeParse(settings);
      if (!validated.success) {
        throw new AppearanceServiceError('invalid_settings', KNOWN_ERROR_MESSAGES.invalid_settings);
      }
      return await store.updateSettings(validated.data);
    },

    async scanThemes(): Promise<readonly ThemeScanEntry[]> {
      return scan().map(toWireScanEntry);
    },

    async importTheme(request: ThemeImportRequest): Promise<ThemeSnapshot> {
      let sourcePath: string;
      let sourceApp: ThemeSnapshot['sourceApp'];
      let preferredLabel: string | undefined;
      let parsed: ParsedVsCodeTheme;

      if (request.sourceApp === 'file') {
        if (!isAbsolute(request.sourcePath)) {
          throw new AppearanceServiceError(
            'invalid_source_path',
            KNOWN_ERROR_MESSAGES.invalid_source_path,
          );
        }
        sourcePath = request.sourcePath;
        sourceApp = 'file';
        parsed = parse(sourcePath, {
          allowedRootDir: dirname(sourcePath),
        });
      } else {
        const discovered = scan();
        const entry = discovered.find(
          (item) => item.id === request.discoveryId && item.sourceApp === request.sourceApp,
        );
        if (entry === undefined) {
          throw new AppearanceServiceError(
            'discovery_not_found',
            KNOWN_ERROR_MESSAGES.discovery_not_found,
          );
        }
        sourcePath = entry.themePath;
        sourceApp = entry.sourceApp;
        preferredLabel = entry.label;
        parsed = parse(entry.themePath, {
          allowedRootDir: entry.extensionDir,
          fallbackUiTheme: entry.uiTheme,
        });
      }

      const mapped = mapVsCodeColorsToTokens(parsed.uiTheme, parsed.colors);
      const tokens = buildCanonicalTokens(mapped.tokens);
      const tokenColors = normalizeTokenColorRules(parsed.tokenColors);
      const failingAaPairs = evaluateThemeContrast(tokens).map((pair) => ({
        pairId: pair.pairId,
        fgVar: pair.fgVar,
        bgVar: pair.bgVar,
        ratio: pair.ratio,
        requiredRatio: pair.requiredRatio,
      }));
      const digest = sha256Hex(
        JSON.stringify({
          slotKind: mapped.slotKind,
          tokens,
          tokenColors,
        }),
      );
      const themeId = computeThemeId(sourceApp, sourcePath);
      const label = resolveDisplayLabel(preferredLabel, parsed.name, sourcePath);

      const validated = themeSnapshotSchema.safeParse({
        themeId,
        label,
        sourcePath,
        sourceApp,
        digest,
        slotKind: mapped.slotKind,
        tokens,
        tokenColors,
        failingAaPairs,
      });

      if (!validated.success) {
        throw new AppearanceServiceError('invalid_theme', KNOWN_ERROR_MESSAGES.invalid_theme);
      }

      return await store.putTheme(validated.data);
    },

    async deleteTheme(themeId: string): Promise<AppearanceState> {
      return await store.deleteTheme(themeId);
    },
  };
}
