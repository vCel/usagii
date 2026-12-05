import type { Migration } from '../migrations';

/**
 * Migration v17: multi-harness bindings on `provider_config`. Stores the ordered list of bound
 * targets (`direct` and/or installed ACP harness ids) as JSON while keeping `use_with` populated
 * with the primary target for backward compatibility.
 */
export const m0017ProviderMultiBindings: Migration = {
  version: 17,
  name: 'provider_multi_bindings',
  up(db) {
    db.run(`ALTER TABLE provider_config ADD COLUMN use_withs_json TEXT NOT NULL DEFAULT '[]';`);
  },
  down(db) {
    db.run(`ALTER TABLE provider_config DROP COLUMN use_withs_json;`);
  },
};
