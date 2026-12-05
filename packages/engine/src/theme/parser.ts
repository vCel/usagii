import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { type ParseError, parse as parseJsonc } from 'jsonc-parser';
import { fileExists, listDirectories, readTextFile, statFileSize } from '../adapters/fs-access';

/** Maximum allowed size in bytes for a single VS Code theme JSONC file (1 MiB). */
export const MAX_THEME_FILE_BYTES = 1_048_576;

/** Maximum relative `include` recursion depth for VS Code theme files. */
export const MAX_INCLUDE_DEPTH = 8;

/** Normalized VS Code UI theme kind. */
export type VsCodeUiTheme = 'vs' | 'vs-dark' | 'hc-black' | 'hc-light';

/** Machine-readable error codes thrown by {@link parseVsCodeThemeFile}. */
export type ThemeParseErrorCode =
  | 'file_not_found'
  | 'file_too_large'
  | 'malformed_jsonc'
  | 'invalid_root'
  | 'include_outside_root'
  | 'include_cycle'
  | 'include_depth_exceeded'
  | 'include_not_found';

/** Error thrown when a VS Code theme JSONC file cannot be safely parsed. */
export class ThemeParseError extends Error {
  readonly code: ThemeParseErrorCode;

  constructor(code: ThemeParseErrorCode, message: string) {
    super(message);
    this.name = 'ThemeParseError';
    this.code = code;
  }
}

/** Sanitized TextMate token color rule extracted from a VS Code theme. */
export interface RawTokenColorRule {
  readonly name?: string;
  readonly scope?: string | readonly string[];
  readonly settings: {
    readonly foreground?: string;
    readonly fontStyle?: string;
  };
}

/** Sanitized VS Code theme payload after resolving relative `include` chains. */
export interface ParsedVsCodeTheme {
  readonly name?: string;
  readonly uiTheme: VsCodeUiTheme;
  readonly colors: Readonly<Record<string, string>>;
  readonly tokenColors: readonly RawTokenColorRule[];
  readonly includedFiles: readonly string[];
}

/** Filesystem seam used by {@link parseVsCodeThemeFile} to read and stat theme files. */
export interface ThemeParserFs {
  readonly readTextFile: (path: string) => string;
  readonly fileExists: (path: string) => boolean;
  readonly statFileSize: (path: string) => number;
  readonly listDirectories: (path: string) => string[];
}

/** Options controlling VS Code theme parsing limits, root containment, and filesystem seam. */
export interface ParseThemeOptions {
  readonly allowedRootDir?: string;
  readonly fallbackUiTheme?: VsCodeUiTheme;
  readonly maxBytes?: number;
  readonly maxIncludeDepth?: number;
  /** Optional filesystem implementation overriding the default `fs-access` adapter. */
  readonly fs?: ThemeParserFs;
}

const DEFAULT_FS: ThemeParserFs = {
  readTextFile: (path) => readTextFile(path),
  fileExists: (path) => fileExists(path),
  statFileSize: (path) => statFileSize(path),
  listDirectories: (path) => listDirectories(path),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalPathKey(filePath: string): string {
  const resolved = resolve(filePath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isInsideRoot(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = resolve(rootDir);
  const resolvedTarget = resolve(targetPath);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel === '') {
    return true;
  }
  if (isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../');
}

function normalizeUiTheme(value: unknown): VsCodeUiTheme | undefined {
  switch (value) {
    case 'vs':
    case 'light':
      return 'vs';
    case 'vs-dark':
    case 'dark':
      return 'vs-dark';
    case 'hc-black':
    case 'hcDark':
      return 'hc-black';
    case 'hc-light':
    case 'hcLight':
      return 'hc-light';
    default:
      return undefined;
  }
}

function extractColors(raw: unknown): Record<string, string> {
  if (!isPlainObject(raw)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      result[key] = value;
    }
  }
  return result;
}

function extractTokenColors(raw: unknown): RawTokenColorRule[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: RawTokenColorRule[] = [];
  for (const entry of raw) {
    if (!isPlainObject(entry) || !isPlainObject(entry.settings)) {
      continue;
    }
    const settings: { foreground?: string; fontStyle?: string } = {};
    if (typeof entry.settings.foreground === 'string') {
      settings.foreground = entry.settings.foreground;
    }
    if (typeof entry.settings.fontStyle === 'string') {
      settings.fontStyle = entry.settings.fontStyle;
    }
    const rule: {
      name?: string;
      scope?: string | readonly string[];
      settings: { readonly foreground?: string; readonly fontStyle?: string };
    } = { settings };
    if (typeof entry.name === 'string') {
      rule.name = entry.name;
    }
    if (typeof entry.scope === 'string') {
      rule.scope = entry.scope;
    } else if (Array.isArray(entry.scope)) {
      rule.scope = entry.scope.filter((item): item is string => typeof item === 'string');
    }
    result.push(rule);
  }
  return result;
}

interface InternalParseConfig {
  readonly allowedRootDir?: string;
  readonly fallbackUiTheme: VsCodeUiTheme;
  readonly maxBytes: number;
  readonly maxIncludeDepth: number;
  readonly fs: ThemeParserFs;
}

function parseThemeRecursive(
  filePath: string,
  depth: number,
  isInclude: boolean,
  ancestors: Set<string>,
  config: InternalParseConfig,
): ParsedVsCodeTheme {
  const resolvedPath = resolve(filePath);
  if (!config.fs.fileExists(resolvedPath)) {
    throw new ThemeParseError(
      isInclude ? 'include_not_found' : 'file_not_found',
      `Theme file not found: ${resolvedPath}`,
    );
  }

  const size = config.fs.statFileSize(resolvedPath);
  if (size > config.maxBytes) {
    throw new ThemeParseError(
      'file_too_large',
      `Theme file exceeds ${config.maxBytes} bytes (${size} bytes): ${resolvedPath}`,
    );
  }

  const rawText = config.fs.readTextFile(resolvedPath);
  const textWithoutBom = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  const errors: ParseError[] = [];
  const parsed: unknown = parseJsonc(textWithoutBom, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });

  if (errors.length > 0) {
    throw new ThemeParseError(
      'malformed_jsonc',
      `Malformed JSONC in theme file (${errors.length} error(s)): ${resolvedPath}`,
    );
  }

  if (!isPlainObject(parsed)) {
    throw new ThemeParseError(
      'invalid_root',
      `Theme file root must be a JSON object: ${resolvedPath}`,
    );
  }

  const ownColors = extractColors(parsed.colors);
  const ownTokenColors = extractTokenColors(parsed.tokenColors);
  const ownUiTheme = normalizeUiTheme(parsed.uiTheme) ?? normalizeUiTheme(parsed.type);
  const ownName = typeof parsed.name === 'string' ? parsed.name : undefined;

  let baseTheme: ParsedVsCodeTheme | undefined;
  let directIncludePath: string | undefined;

  if (typeof parsed.include === 'string' && parsed.include.length > 0) {
    if (depth >= config.maxIncludeDepth) {
      throw new ThemeParseError(
        'include_depth_exceeded',
        `Theme include depth exceeded limit of ${config.maxIncludeDepth}: ${resolvedPath}`,
      );
    }

    const includePath = resolve(dirname(resolvedPath), parsed.include);
    if (config.allowedRootDir !== undefined && !isInsideRoot(includePath, config.allowedRootDir)) {
      throw new ThemeParseError(
        'include_outside_root',
        `Theme include escapes allowed root directory: ${includePath}`,
      );
    }

    const currentKey = canonicalPathKey(resolvedPath);
    const includeKey = canonicalPathKey(includePath);
    if (includeKey === currentKey || ancestors.has(includeKey)) {
      throw new ThemeParseError(
        'include_cycle',
        `Theme include cycle detected involving: ${includePath}`,
      );
    }

    ancestors.add(currentKey);
    try {
      baseTheme = parseThemeRecursive(includePath, depth + 1, true, ancestors, config);
    } finally {
      ancestors.delete(currentKey);
    }
    directIncludePath = includePath;
  }

  const mergedColors: Record<string, string> = baseTheme
    ? { ...baseTheme.colors, ...ownColors }
    : ownColors;
  const mergedTokenColors: RawTokenColorRule[] = baseTheme
    ? [...baseTheme.tokenColors, ...ownTokenColors]
    : ownTokenColors;
  const includedFiles: string[] =
    baseTheme && directIncludePath !== undefined
      ? [...baseTheme.includedFiles, directIncludePath]
      : [];
  const uiTheme = ownUiTheme ?? baseTheme?.uiTheme ?? config.fallbackUiTheme;

  if (ownName !== undefined) {
    return {
      name: ownName,
      uiTheme,
      colors: mergedColors,
      tokenColors: mergedTokenColors,
      includedFiles,
    };
  }

  return {
    uiTheme,
    colors: mergedColors,
    tokenColors: mergedTokenColors,
    includedFiles,
  };
}

/**
 * Safely parses a VS Code JSONC color theme file and its relative `include` chain.
 * Enforces file size limits, root directory containment, cycle detection, and max include depth.
 */
export function parseVsCodeThemeFile(
  entryPath: string,
  options?: ParseThemeOptions,
): ParsedVsCodeTheme {
  const config: InternalParseConfig = {
    allowedRootDir: options?.allowedRootDir,
    fallbackUiTheme: options?.fallbackUiTheme ?? 'vs-dark',
    maxBytes: options?.maxBytes ?? MAX_THEME_FILE_BYTES,
    maxIncludeDepth: options?.maxIncludeDepth ?? MAX_INCLUDE_DEPTH,
    fs: options?.fs ?? DEFAULT_FS,
  };

  return parseThemeRecursive(entryPath, 0, false, new Set<string>(), config);
}
