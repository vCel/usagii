/**
 * One-time, non-destructive migration of legacy `uraura.*` localStorage keys to `usagii.*`.
 * Only copies when the target `usagii.*` key is not yet present.
 */
const LEGACY_LOCAL_STORAGE_SUFFIXES = [
  'layout.v1',
  'theme.mode.v1',
  'threadProjects',
  'threadWorktrees',
  'threadTitles',
  'browser.settings.v1',
  'subagents.settings.v1',
  'subagents.settings.v1.migrated',
] as const;

/**
 * Dynamic key families (`<prefix><id>`), e.g. per-workspace composer prefs written by
 * `composer-preferences.ts` as `usagii.composer.v1:${workspaceId}`.
 */
const LEGACY_LOCAL_STORAGE_PREFIXES = ['composer.v1:'] as const;

export interface LegacyStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  /** Key enumeration (as on `Storage`); needed to migrate dynamic prefixed keys. */
  readonly length?: number;
  key?(index: number): string | null;
}

function copyIfMissing(storage: LegacyStorageLike, legacyKey: string, nextKey: string): void {
  if (storage.getItem(nextKey) !== null) return;
  const legacyValue = storage.getItem(legacyKey);
  if (legacyValue !== null) {
    storage.setItem(nextKey, legacyValue);
  }
}

function listKeys(storage: LegacyStorageLike): string[] {
  if (typeof storage.key !== 'function' || typeof storage.length !== 'number') return [];
  const keys: string[] = [];
  // Snapshot first: setItem during migration may reorder Storage indices.
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i);
    if (key !== null) keys.push(key);
  }
  return keys;
}

export function migrateLegacyLocalStorageKeys(storage: LegacyStorageLike): void {
  for (const suffix of LEGACY_LOCAL_STORAGE_SUFFIXES) {
    copyIfMissing(storage, `uraura.${suffix}`, `usagii.${suffix}`);
  }
  for (const key of listKeys(storage)) {
    for (const prefix of LEGACY_LOCAL_STORAGE_PREFIXES) {
      const legacyPrefix = `uraura.${prefix}`;
      if (key.startsWith(legacyPrefix)) {
        copyIfMissing(storage, key, `usagii.${prefix}${key.slice(legacyPrefix.length)}`);
      }
    }
  }
}
