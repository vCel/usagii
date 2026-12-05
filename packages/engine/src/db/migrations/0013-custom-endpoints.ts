import type { Migration } from '../migrations';

/**
 * Migration v13: custom endpoints bound to a harness. Adds the API style, the bound target and the
 * endpoint's model list to `provider_config`. Existing rows keep working: defaults are
 * `openai` / `direct` / no models. No key material is ever stored here (keys live in the OS
 * credential store and in engine memory).
 */
export const m0013CustomEndpoints: Migration = {
  version: 13,
  name: 'custom_endpoints',
  up(db) {
    db.run(`ALTER TABLE provider_config ADD COLUMN api_style TEXT NOT NULL DEFAULT 'openai';`);
    db.run(`ALTER TABLE provider_config ADD COLUMN use_with TEXT NOT NULL DEFAULT 'direct';`);
    db.run(`ALTER TABLE provider_config ADD COLUMN models_json TEXT NOT NULL DEFAULT '[]';`);
  },
  down(db) {
    db.run(`ALTER TABLE provider_config DROP COLUMN models_json;`);
    db.run(`ALTER TABLE provider_config DROP COLUMN use_with;`);
    db.run(`ALTER TABLE provider_config DROP COLUMN api_style;`);
  },
};
