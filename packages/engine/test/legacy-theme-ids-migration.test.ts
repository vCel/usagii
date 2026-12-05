import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { DEFAULT_APPEARANCE_SETTINGS } from '@usagii/shared';
import { currentSchemaVersion, runMigrations } from '../src/db/migrations';
import { m0028LegacyThemeIds } from '../src/db/migrations/0028-legacy-theme-ids';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteAppearanceStore } from '../src/theme/store';

const IMPORTED_ID = `import-${'c'.repeat(64)}`;
const PRE_V28 = MIGRATIONS.slice(0, 27);

function memoryDb(): Database {
  return new Database(':memory:', { strict: true });
}

function settingsJson(db: Database): Record<string, unknown> {
  const row = db
    .query<{ settings_json: string }, []>('SELECT settings_json FROM appearance_settings')
    .get();
  return JSON.parse(row?.settings_json ?? 'null') as Record<string, unknown>;
}

function writeSettings(db: Database, settings: Record<string, unknown>): void {
  db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = 1', [
    JSON.stringify(settings),
  ]);
}

describe('migration 0028 legacy-theme-ids', () => {
  test('is registered as v28 after usage-rail-settings', () => {
    expect(MIGRATIONS[27]).toBe(m0028LegacyThemeIds);
    expect(m0028LegacyThemeIds.version).toBe(28);
    expect(m0028LegacyThemeIds.name).toBe('legacy-theme-ids');
  });

  test('a v27 profile seeded by frozen 0002 is rewritten to the usagii ids', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V28);
    expect(settingsJson(db)).toMatchObject({
      lightSlot: 'uraura-warm-light',
      darkSlot: 'uraura-dark',
    });
    expect(runMigrations(db, MIGRATIONS.slice(0, 28))).toEqual([28]);
    expect(currentSchemaVersion(db)).toBe(28);
    expect(settingsJson(db)).toEqual({
      mode: 'system',
      lightSlot: 'usagii-warm-light',
      darkSlot: 'usagii-dark',
      reduceMotion: 'system',
      highContrast: 'system',
      reduceTransparency: false,
    });
  });

  test('rewrites only exact legacy slot values and preserves every other field', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V28);
    writeSettings(db, {
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      lightSlot: IMPORTED_ID,
      darkSlot: 'uraura-dark',
      locale: 'ja',
      chatFontSize: 120,
    });
    runMigrations(db, MIGRATIONS);
    expect(settingsJson(db)).toEqual({
      ...DEFAULT_APPEARANCE_SETTINGS,
      mode: 'dark',
      lightSlot: IMPORTED_ID,
      darkSlot: 'usagii-dark',
      locale: 'ja',
      chatFontSize: 120,
    });
  });

  test('swapped legacy ids map per value, not per slot', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V28);
    writeSettings(db, {
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: 'high-contrast',
      darkSlot: 'uraura-warm-light',
    });
    m0028LegacyThemeIds.up(db);
    expect(settingsJson(db)).toMatchObject({
      lightSlot: 'high-contrast',
      darkSlot: 'usagii-warm-light',
    });
  });

  test('does not touch near-miss values and is idempotent', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V28);
    const nearMiss = {
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: 'uraura-warm-light-x',
      darkSlot: 'xuraura-dark',
    };
    writeSettings(db, nearMiss);
    m0028LegacyThemeIds.up(db);
    expect(settingsJson(db)).toEqual(nearMiss);

    writeSettings(db, { ...DEFAULT_APPEARANCE_SETTINGS, darkSlot: 'uraura-dark' });
    m0028LegacyThemeIds.up(db);
    const once = settingsJson(db);
    m0028LegacyThemeIds.up(db);
    expect(settingsJson(db)).toEqual(once);
    expect(once.darkSlot).toBe('usagii-dark');
  });
});

describe('SqliteAppearanceStore legacy theme ids', () => {
  test('readSettings tolerates an unmigrated row with legacy ids', () => {
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    writeSettings(db, {
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: 'uraura-warm-light',
      darkSlot: 'uraura-dark',
    });
    const store = new SqliteAppearanceStore(db);
    const state = store.getState();
    expect(state.settings.lightSlot).toBe('usagii-warm-light');
    expect(state.settings.darkSlot).toBe('usagii-dark');
  });

  test('updateSettings accepts legacy ids and persists the usagii ids', () => {
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    const store = new SqliteAppearanceStore(db);
    const legacy = {
      ...DEFAULT_APPEARANCE_SETTINGS,
      lightSlot: 'uraura-warm-light',
      darkSlot: 'uraura-dark',
    } as unknown as typeof DEFAULT_APPEARANCE_SETTINGS;
    const state = store.updateSettings(legacy);
    expect(state.settings.lightSlot).toBe('usagii-warm-light');
    expect(state.settings.darkSlot).toBe('usagii-dark');
    expect(settingsJson(db)).toMatchObject({
      lightSlot: 'usagii-warm-light',
      darkSlot: 'usagii-dark',
    });
  });
});
