import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { type ParseError, parse as parseJsonc } from 'jsonc-parser';
import { readEnv } from '../adapters/env-access';
import { fileExists, listDirectories, readTextFile, statFileSize } from '../adapters/fs-access';
import { MAX_THEME_FILE_BYTES, type ThemeParserFs, type VsCodeUiTheme } from './parser';

/** Supported VS Code-family editor installations scanned for color theme extensions. */
export type VsCodeSourceApp = 'vscode' | 'vscode-insiders' | 'cursor' | 'vscode-oss';

/** Relative extension roots under `%USERPROFILE%` for each supported VS Code-family editor. */
export const VSCODE_EXTENSION_ROOTS: ReadonlyArray<{
  readonly sourceApp: VsCodeSourceApp;
  readonly relativeDir: string;
}> = [
  { sourceApp: 'vscode', relativeDir: '.vscode\\extensions' },
  { sourceApp: 'vscode-insiders', relativeDir: '.vscode-insiders\\extensions' },
  { sourceApp: 'cursor', relativeDir: '.cursor\\extensions' },
  { sourceApp: 'vscode-oss', relativeDir: '.vscode-oss\\extensions' },
];

/** Discovered VS Code color theme entry from an installed editor extension. */
export interface DiscoveredThemeEntry {
  readonly id: string;
  readonly label: string;
  readonly uiTheme: VsCodeUiTheme;
  readonly sourceApp: VsCodeSourceApp;
  readonly extensionId: string;
  readonly extensionDir: string;
  readonly themePath: string;
}

/** Options controlling the user profile root and filesystem seam for {@link scanInstalledVsCodeThemes}. */
export interface ScanThemesOptions {
  readonly userProfileDir?: string;
  /** Optional filesystem implementation overriding the default `fs-access` adapter. */
  readonly fs?: ThemeParserFs;
}

const DEFAULT_FS: ThemeParserFs = {
  readTextFile,
  fileExists,
  statFileSize,
  listDirectories,
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStrictlyInsideRoot(targetPath: string, rootDir: string): boolean {
  const resolvedRoot = resolve(rootDir);
  const resolvedTarget = resolve(targetPath);
  const rel = relative(resolvedRoot, resolvedTarget);
  if (rel === '' || isAbsolute(rel)) {
    return false;
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../');
}

function normalizeUiTheme(value: unknown): VsCodeUiTheme {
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
      return 'vs-dark';
  }
}

function resolveExtensionId(manifest: Record<string, unknown>, fallbackFolder: string): string {
  const publisher = typeof manifest.publisher === 'string' ? manifest.publisher.trim() : '';
  const name = typeof manifest.name === 'string' ? manifest.name.trim() : '';
  if (publisher.length > 0 && name.length > 0) {
    return `${publisher}.${name}`;
  }
  return fallbackFolder;
}

function resolveThemeLabel(contrib: Record<string, unknown>, themePath: string): string {
  if (typeof contrib.label === 'string' && contrib.label.trim().length > 0) {
    return contrib.label.trim();
  }
  if (typeof contrib.id === 'string' && contrib.id.trim().length > 0) {
    return contrib.id.trim();
  }
  return basename(themePath, extname(themePath));
}

function scanExtensionDirectory(
  sourceApp: VsCodeSourceApp,
  extensionFolder: string,
  extDir: string,
  fs: ThemeParserFs,
): DiscoveredThemeEntry[] {
  const manifestPath = join(extDir, 'package.json');
  if (!fs.fileExists(manifestPath)) {
    return [];
  }
  if (fs.statFileSize(manifestPath) > MAX_THEME_FILE_BYTES) {
    return [];
  }

  const rawText = fs.readTextFile(manifestPath);
  const textWithoutBom = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  const errors: ParseError[] = [];
  const manifest: unknown = parseJsonc(textWithoutBom, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  });

  if (errors.length > 0 || !isPlainObject(manifest)) {
    return [];
  }

  if (!isPlainObject(manifest.contributes) || !Array.isArray(manifest.contributes.themes)) {
    return [];
  }

  const extensionId = resolveExtensionId(manifest, extensionFolder);
  const discovered: DiscoveredThemeEntry[] = [];

  for (const contrib of manifest.contributes.themes) {
    if (!isPlainObject(contrib)) {
      continue;
    }
    if (typeof contrib.path !== 'string' || contrib.path.trim().length === 0) {
      continue;
    }

    const themePath = resolve(extDir, contrib.path);
    if (!isStrictlyInsideRoot(themePath, extDir)) {
      continue;
    }
    if (!fs.fileExists(themePath)) {
      continue;
    }

    const normalizedRelPath = relative(extDir, themePath).replace(/\\/g, '/');
    discovered.push({
      id: `${sourceApp}:${extensionFolder}:${normalizedRelPath}`,
      label: resolveThemeLabel(contrib, themePath),
      uiTheme: normalizeUiTheme(contrib.uiTheme),
      sourceApp,
      extensionId,
      extensionDir: extDir,
      themePath,
    });
  }

  return discovered;
}

/**
 * Scans installed VS Code, VS Code Insiders, Cursor, and VS Code OSS extension folders read-only
 * and returns all valid contributed color themes sorted deterministically.
 */
export function scanInstalledVsCodeThemes(options?: ScanThemesOptions): DiscoveredThemeEntry[] {
  const userProfileDir = options?.userProfileDir ?? readEnv('USERPROFILE');
  if (userProfileDir === undefined || userProfileDir.trim().length === 0) {
    return [];
  }

  const fs = options?.fs ?? DEFAULT_FS;
  const entries: DiscoveredThemeEntry[] = [];

  for (const root of VSCODE_EXTENSION_ROOTS) {
    const extensionsDir = join(userProfileDir, root.relativeDir);
    if (!fs.fileExists(extensionsDir)) {
      continue;
    }

    let extensionFolders: string[];
    try {
      extensionFolders = fs.listDirectories(extensionsDir);
    } catch {
      continue;
    }

    for (const extensionFolder of extensionFolders) {
      if (extensionFolder.startsWith('.')) {
        continue;
      }
      const extDir = resolve(extensionsDir, extensionFolder);
      try {
        entries.push(...scanExtensionDirectory(root.sourceApp, extensionFolder, extDir, fs));
      } catch {
        // Skip unreadable or malformed extension manifests without aborting neighboring scans.
      }
    }
  }

  entries.sort(
    (a, b) =>
      a.label.localeCompare(b.label) ||
      a.sourceApp.localeCompare(b.sourceApp) ||
      a.themePath.localeCompare(b.themePath),
  );

  return entries;
}
