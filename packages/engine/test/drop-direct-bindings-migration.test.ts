import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { providerBindingsOf, providerRecordSchema } from '@usagii/shared';
import { currentSchemaVersion, runMigrations } from '../src/db/migrations';
import { m0029DropDirectBindings } from '../src/db/migrations/0029-drop-direct-bindings';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProviderStore } from '../src/db/provider-store';

const PRE_V29 = MIGRATIONS.slice(0, 28);

function memoryDb(): Database {
  return new Database(':memory:', { strict: true });
}

function insertProvider(db: Database, id: string, useWith: string, useWiths: string): void {
  db.run(
    `INSERT INTO provider_config (
       provider_id, display_name, kind, compatibility, base_url, models_endpoint, access_mode,
       account_alias, enabled, available, unavailable_reason, updated_at, api_style, use_with,
       use_withs_json, models_json
     ) VALUES (?1, ?1, 'custom', 'openai-compatible', 'https://example.com/v1', '/models',
       'api_key', 'Acme', 1, 1, NULL, 1, 'openai', ?2, ?3, '[]')`,
    [id, useWith, useWiths],
  );
}

function bindings(db: Database, id: string): { use_with: string; use_withs_json: string } | null {
  return db
    .query<{ use_with: string; use_withs_json: string }, [string]>(
      'SELECT use_with, use_withs_json FROM provider_config WHERE provider_id = ?1',
    )
    .get(id);
}

describe('migration 0029 drop-direct-bindings', () => {
  test('is registered as v29 after legacy-theme-ids', () => {
    expect(MIGRATIONS[28]).toBe(m0029DropDirectBindings);
    expect(m0029DropDirectBindings.version).toBe(29);
    expect(m0029DropDirectBindings.name).toBe('drop-direct-bindings');
  });

  test('strips direct, keeps real harnesses, leaves direct-only rows unbound', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V29);
    insertProvider(db, 'custom:direct-only', 'direct', '["direct"]');
    insertProvider(db, 'custom:mixed', 'direct', '["direct","claude-code"]');
    insertProvider(db, 'custom:harness', 'claude-code', '["claude-code"]');
    insertProvider(db, 'custom:legacy-col', 'direct', '[]');
    insertProvider(db, 'custom:dupes', 'codex', '["codex","direct","codex","opencode"]');

    // Stop at v29 so later migrations cannot change what this one is checked against.
    expect(runMigrations(db, MIGRATIONS.slice(0, 29))).toEqual([29]);
    expect(currentSchemaVersion(db)).toBe(29);

    expect(bindings(db, 'custom:direct-only')).toEqual({ use_with: '', use_withs_json: '[]' });
    expect(bindings(db, 'custom:mixed')).toEqual({
      use_with: 'claude-code',
      use_withs_json: '["claude-code"]',
    });
    expect(bindings(db, 'custom:harness')).toEqual({
      use_with: 'claude-code',
      use_withs_json: '["claude-code"]',
    });
    expect(bindings(db, 'custom:legacy-col')).toEqual({ use_with: '', use_withs_json: '[]' });
    expect(bindings(db, 'custom:dupes')).toEqual({
      use_with: 'codex',
      use_withs_json: '["codex","opencode"]',
    });
  });

  test('rewrites seeded built-in and OpenRouter rows that defaulted to direct', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V29);
    // Pre-v29 seeding wrote the old schema default.
    insertProvider(db, 'openrouter', 'direct', '["direct"]');
    db.run("UPDATE provider_config SET kind = 'builtin' WHERE provider_id = 'openrouter'");
    runMigrations(db, MIGRATIONS);
    expect(bindings(db, 'openrouter')).toEqual({ use_with: '', use_withs_json: '[]' });
  });

  test('is idempotent', () => {
    const db = memoryDb();
    runMigrations(db, PRE_V29);
    insertProvider(db, 'custom:direct-only', 'direct', '["direct"]');
    insertProvider(db, 'custom:mixed', 'direct', '["direct","claude-code"]');
    insertProvider(db, 'custom:harness', 'claude-code', '["claude-code"]');
    m0029DropDirectBindings.up(db);
    const once = db.query('SELECT * FROM provider_config ORDER BY provider_id').all();
    m0029DropDirectBindings.up(db);
    expect(db.query('SELECT * FROM provider_config ORDER BY provider_id').all()).toEqual(once);
  });
});

describe('provider store read normalization for legacy direct bindings', () => {
  test('rows still carrying direct read as harness-only bindings', () => {
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    // Simulate rows written outside the migration (e.g. by an older build after downgrade).
    insertProvider(db, 'custom:direct-only', 'direct', '["direct"]');
    insertProvider(db, 'custom:mixed', 'direct', '["direct","codex"]');
    insertProvider(db, 'custom:col-only', 'direct', 'not json');
    const store = createProviderStore(db, () => 2);
    const byId = new Map(store.listProviders().map((p) => [p.providerId, p]));

    const directOnly = byId.get('custom:direct-only');
    expect(directOnly?.useWith).toBe('');
    expect(directOnly?.useWiths).toEqual([]);
    expect(directOnly ? providerBindingsOf(directOnly) : null).toEqual([]);

    const mixed = byId.get('custom:mixed');
    expect(mixed?.useWith).toBe('codex');
    expect(mixed?.useWiths).toEqual(['codex']);

    const colOnly = byId.get('custom:col-only');
    expect(colOnly?.useWith).toBe('');
    expect(colOnly?.useWiths).toEqual([]);

    for (const provider of byId.values()) {
      expect(provider.useWith).not.toBe('direct');
      expect(provider.useWiths ?? []).not.toContain('direct');
      // Every stored record must still validate against the shared schema.
      expect(providerRecordSchema.safeParse(provider).success).toBe(true);
    }
  });

  test('freshly seeded built-ins never get a direct binding', () => {
    const db = memoryDb();
    runMigrations(db, MIGRATIONS);
    const store = createProviderStore(db, () => 2);
    store.seedDefaults();
    const rows = db
      .query<{ use_with: string; use_withs_json: string }, []>(
        'SELECT use_with, use_withs_json FROM provider_config',
      )
      .all();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.use_with).not.toBe('direct');
      expect(JSON.parse(row.use_withs_json)).not.toContain('direct');
    }
  });
});
