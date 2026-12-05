import type { CatalogKey } from './types';

const KEY_BY_CODE = {
  file_not_found: 'appearance.error.fileNotFound',
  file_too_large: 'appearance.error.fileTooLarge',
  malformed_jsonc: 'appearance.error.malformedJsonc',
  invalid_root: 'appearance.error.invalidRoot',
  include_outside_root: 'appearance.error.includeOutsideRoot',
  include_cycle: 'appearance.error.includeCycle',
  include_depth_exceeded: 'appearance.error.includeDepth',
  include_not_found: 'appearance.error.includeNotFound',
  discovery_not_found: 'appearance.error.discoveryNotFound',
  invalid_source_path: 'appearance.error.invalidSourcePath',
  invalid_settings: 'appearance.error.invalidSettings',
  invalid_theme: 'appearance.error.invalidTheme',
} as const satisfies Readonly<Record<string, CatalogKey>>;

/** Maps a wire/parser error code to a localized key; unknown codes and raw text never surface. */
export function appearanceErrorKey(code: string): CatalogKey {
  return Object.hasOwn(KEY_BY_CODE, code)
    ? KEY_BY_CODE[code as keyof typeof KEY_BY_CODE]
    : 'appearance.error.operationFailed';
}
