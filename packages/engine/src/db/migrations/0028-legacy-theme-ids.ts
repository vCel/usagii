import type { Migration } from '../migrations';

// Frozen at authoring time: the exact pre-rename built-in theme ids and their replacements.
// Deliberately not imported from @usagii/shared so later shared edits cannot alter v28 history.
const LEGACY_TO_CURRENT: Readonly<Record<string, string>> = Object.freeze({
  'uraura-warm-light': 'usagii-warm-light',
  'uraura-dark': 'usagii-dark',
});

const SLOT_KEYS = ['lightSlot', 'darkSlot'] as const;

/**
 * Migration v28: rewrites the pre-rename built-in theme ids (`uraura-warm-light`, `uraura-dark`)
 * stored in `appearance_settings.settings_json` slot fields to `usagii-warm-light` /
 * `usagii-dark`. Only exact slot values are replaced (never substrings or other keys); rows that
 * are already current, malformed, or not objects are left untouched, so re-running is a no-op.
 * `down` is intentionally a no-op: the old ids are no longer valid for this build.
 */
export const m0028LegacyThemeIds: Migration = {
  version: 28,
  name: 'legacy-theme-ids',
  up(db) {
    const rows = db
      .query<{ id: number; settings_json: string }, []>(
        'SELECT id, settings_json FROM appearance_settings',
      )
      .all();
    for (const row of rows) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(row.settings_json);
      } catch {
        continue;
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }
      const settings = parsed as Record<string, unknown>;
      let changed = false;
      for (const key of SLOT_KEYS) {
        const value = settings[key];
        if (typeof value === 'string' && Object.hasOwn(LEGACY_TO_CURRENT, value)) {
          settings[key] = LEGACY_TO_CURRENT[value];
          changed = true;
        }
      }
      if (changed) {
        db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = ?2', [
          JSON.stringify(settings),
          row.id,
        ]);
      }
    }
  },
  down() {
    // Data-only rename; the legacy ids are not restored.
  },
};
