import type { Migration } from '../migrations';

/**
 * Migration v18: widen `provider_config.access_mode` CHECK constraint to include `'subscription'`
 * for official CLI OAuth subscription providers (OfficialBinaryRoute). Preserves all existing rows.
 */
export const m0018SubscriptionProviders: Migration = {
  version: 18,
  name: 'subscription_providers',
  up(db) {
    db.run(`
      CREATE TABLE provider_config_v18 (
        provider_id        TEXT NOT NULL PRIMARY KEY,
        display_name       TEXT NOT NULL,
        kind               TEXT NOT NULL CHECK (kind IN ('builtin', 'custom')),
        compatibility      TEXT NOT NULL,
        base_url           TEXT NOT NULL,
        models_endpoint    TEXT NOT NULL,
        access_mode        TEXT NOT NULL CHECK (access_mode IN ('api_key', 'local', 'subscription', 'cloud_iam_unavailable')),
        account_alias      TEXT NOT NULL,
        enabled            INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        available          INTEGER NOT NULL CHECK (available IN (0, 1)),
        unavailable_reason TEXT,
        updated_at         INTEGER NOT NULL,
        api_style          TEXT NOT NULL DEFAULT 'openai',
        use_with           TEXT NOT NULL DEFAULT 'direct',
        models_json        TEXT NOT NULL DEFAULT '[]',
        use_withs_json     TEXT NOT NULL DEFAULT '[]'
      ) STRICT;
    `);
    db.run(`
      INSERT INTO provider_config_v18 (
        provider_id, display_name, kind, compatibility, base_url, models_endpoint,
        access_mode, account_alias, enabled, available, unavailable_reason, updated_at,
        api_style, use_with, models_json, use_withs_json
      )
      SELECT
        provider_id, display_name, kind, compatibility, base_url, models_endpoint,
        access_mode, account_alias, enabled, available, unavailable_reason, updated_at,
        api_style, use_with, models_json, use_withs_json
      FROM provider_config;
    `);
    db.run(`DROP TABLE provider_config;`);
    db.run(`ALTER TABLE provider_config_v18 RENAME TO provider_config;`);
  },
  down(db) {
    db.run(`DELETE FROM provider_config WHERE access_mode = 'subscription';`);
  },
};
