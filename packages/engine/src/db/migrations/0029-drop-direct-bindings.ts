import type { Migration } from '../migrations';

// Frozen at authoring time; deliberately not imported from @usagii/shared so later shared edits
// cannot alter v29 history.
const LEGACY_DIRECT = 'direct';

/** Parses `use_withs_json` into a string list; malformed or non-array values yield null. */
function parseBindings(raw: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string');
  } catch {
    return null;
  }
}

/**
 * Migration v29: removes the legacy `'direct'` binding from every `provider_config` row now that
 * provider bindings must target a real installed harness. `'direct'` is dropped from
 * `use_withs_json` (order and other ids preserved, duplicates collapsed) and `use_with` becomes the
 * first remaining id, or `''` when none remain. A direct-only provider therefore ends up unbound
 * ("needs a harness"); it is never auto-bound because installed harnesses are unknown at
 * migration time. Rows without `'direct'` in either column are left untouched, so re-running is a
 * no-op. `down` is intentionally a no-op: `'direct'` is not a valid binding for this build.
 */
export const m0029DropDirectBindings: Migration = {
  version: 29,
  name: 'drop-direct-bindings',
  up(db) {
    const rows = db
      .query<{ provider_id: string; use_with: string; use_withs_json: string }, []>(
        'SELECT provider_id, use_with, use_withs_json FROM provider_config',
      )
      .all();
    for (const row of rows) {
      const stored = parseBindings(row.use_withs_json);
      // Empty or malformed lists fall back to the primary column, matching the store's read path.
      const source = stored && stored.length > 0 ? stored : [row.use_with];
      if (row.use_with !== LEGACY_DIRECT && !source.includes(LEGACY_DIRECT)) continue;
      const next = [...new Set(source.filter((id) => id !== '' && id !== LEGACY_DIRECT))];
      db.run(
        'UPDATE provider_config SET use_with = ?1, use_withs_json = ?2 WHERE provider_id = ?3',
        [next[0] ?? '', JSON.stringify(next), row.provider_id],
      );
    }
  },
  down() {
    // Data-only cleanup; the legacy 'direct' binding is not restored.
  },
};
