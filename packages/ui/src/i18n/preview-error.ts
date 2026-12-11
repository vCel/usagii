import type { CatalogKey } from './types';

const KEY_BY_CODE = {
  isolation_blocked: 'preview.error.isolationBlocked',
  already_attached: 'preview.error.alreadyAttached',
  forbidden_target: 'preview.error.forbiddenTarget',
  unauthorized_peer: 'preview.error.unauthorizedPeer',
  stale_navigation: 'preview.error.staleNavigation',
  port_collision: 'preview.error.portCollision',
  unpinned_baseline: 'preview.error.unpinnedBaseline',
  unredacted_export_forbidden: 'preview.error.unredactedExportForbidden',
  invalid_url: 'preview.error.invalidUrl',
  not_frozen: 'preview.error.notFrozen',
  browser_crash_loop: 'preview.error.browserCrashLoop',
} as const satisfies Readonly<Record<string, CatalogKey>>;

/** Maps a preview/broker error code to a localized catalog key; raw text never surfaces. */
export function previewErrorKey(code: string): CatalogKey {
  return Object.hasOwn(KEY_BY_CODE, code)
    ? KEY_BY_CODE[code as keyof typeof KEY_BY_CODE]
    : 'preview.error.operationFailed';
}
