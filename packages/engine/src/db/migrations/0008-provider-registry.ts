import type { Migration } from '../migrations';

/** Migration v8: M6 provider registry, model routes, and harness certification records. */
export const m0008ProviderRegistry: Migration = {
  version: 8,
  name: 'provider_registry',
  up(db) {
    db.run(`
      CREATE TABLE provider_config (
        provider_id        TEXT NOT NULL PRIMARY KEY,
        display_name       TEXT NOT NULL,
        kind               TEXT NOT NULL CHECK (kind IN ('builtin', 'custom')),
        compatibility      TEXT NOT NULL,
        base_url           TEXT NOT NULL,
        models_endpoint    TEXT NOT NULL,
        access_mode        TEXT NOT NULL CHECK (access_mode IN ('api_key', 'local', 'cloud_iam_unavailable')),
        account_alias      TEXT NOT NULL,
        enabled            INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        available          INTEGER NOT NULL CHECK (available IN (0, 1)),
        unavailable_reason TEXT,
        updated_at         INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE provider_model (
        route_id         TEXT NOT NULL PRIMARY KEY,
        harness_id       TEXT NOT NULL,
        provider_id      TEXT NOT NULL,
        model_id         TEXT NOT NULL,
        display_name     TEXT NOT NULL,
        context_window   INTEGER,
        hidden           INTEGER NOT NULL CHECK (hidden IN (0, 1)),
        favorite         INTEGER NOT NULL CHECK (favorite IN (0, 1)),
        last_used_at     INTEGER,
        retired          INTEGER NOT NULL CHECK (retired IN (0, 1)),
        provenance       TEXT NOT NULL CHECK (provenance IN ('catalog', 'discovered', 'user_override')),
        capabilities_json TEXT NOT NULL,
        updated_at       INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE INDEX provider_model_provider_idx ON provider_model (provider_id, hidden, retired);
    `);
    db.run(`
      CREATE TABLE harness_certification (
        harness_id           TEXT NOT NULL PRIMARY KEY,
        state                TEXT NOT NULL CHECK (state IN ('available', 'unavailable')),
        blocker              TEXT,
        verified_version     TEXT,
        capability_test_date TEXT,
        binary_path          TEXT,
        updated_at           INTEGER NOT NULL
      ) STRICT;
    `);
  },
  down(db) {
    db.run(`DROP TABLE IF EXISTS harness_certification;`);
    db.run(`DROP TABLE IF EXISTS provider_model;`);
    db.run(`DROP TABLE IF EXISTS provider_config;`);
  },
};
