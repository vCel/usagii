import type { Migration } from '../migrations';

/**
 * Migration v10: M8 scoped computer use grants/leases, metadata-only one-use vault handles,
 * minimal-env MCP server configs, declarative plugin manifests, and validated block envelopes.
 * Plaintext secret bytes are strictly excluded from SQLite schema and storage.
 */
export const m0010Extensibility: Migration = {
  version: 10,
  name: 'extensibility',
  up(db) {
    db.run(`
      CREATE TABLE computer_use_grant (
        grant_id             TEXT NOT NULL PRIMARY KEY,
        principal_id         TEXT NOT NULL,
        capability           TEXT NOT NULL,
        window_id            TEXT NOT NULL,
        allowed_actions_json TEXT NOT NULL,
        active               INTEGER NOT NULL CHECK (active IN (0, 1)),
        updated_at           INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE computer_use_lease (
        lease_id       TEXT NOT NULL PRIMARY KEY,
        grant_id       TEXT NOT NULL,
        window_id      TEXT NOT NULL,
        action_kind    TEXT NOT NULL,
        preview_digest TEXT NOT NULL,
        status         TEXT NOT NULL,
        blocker        TEXT,
        expires_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`CREATE INDEX computer_use_lease_updated_idx ON computer_use_lease (updated_at DESC);`);
    db.run(`
      CREATE TABLE vault_handle (
        handle_id             TEXT NOT NULL PRIMARY KEY,
        label                 TEXT NOT NULL,
        purpose               TEXT NOT NULL,
        consumer_id           TEXT NOT NULL,
        consumer_kind         TEXT NOT NULL,
        env_var_name          TEXT NOT NULL,
        target_env            TEXT NOT NULL,
        disable_raw_recording INTEGER NOT NULL CHECK (disable_raw_recording = 1),
        status                TEXT NOT NULL,
        expires_at            INTEGER NOT NULL,
        created_at            INTEGER NOT NULL,
        updated_at            INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE mcp_server (
        server_id              TEXT NOT NULL PRIMARY KEY,
        display_name           TEXT NOT NULL,
        transport              TEXT NOT NULL,
        target_env             TEXT NOT NULL,
        command_or_url         TEXT NOT NULL,
        allowed_env_vars_json  TEXT NOT NULL,
        allowed_roots_json     TEXT NOT NULL,
        vault_handle_id        TEXT,
        enabled                INTEGER NOT NULL CHECK (enabled IN (0, 1)),
        updated_at             INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE plugin_manifest (
        plugin_id                TEXT NOT NULL PRIMARY KEY,
        display_name             TEXT NOT NULL,
        version                  TEXT NOT NULL,
        declarative_only         INTEGER NOT NULL CHECK (declarative_only IN (0, 1)),
        sandboxed_host_available INTEGER NOT NULL CHECK (sandboxed_host_available IN (0, 1)),
        allowed_tools_json       TEXT NOT NULL,
        active                   INTEGER NOT NULL CHECK (active IN (0, 1)),
        updated_at               INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE block_envelope (
        block_id            TEXT NOT NULL PRIMARY KEY,
        version             INTEGER NOT NULL,
        trusted_origin      TEXT NOT NULL,
        kind                TEXT NOT NULL,
        entity_ref          TEXT NOT NULL,
        expected_revision   INTEGER NOT NULL,
        display_data_json   TEXT NOT NULL,
        allowed_actions_json TEXT NOT NULL,
        fallback_read_only  INTEGER NOT NULL CHECK (fallback_read_only IN (0, 1)),
        fallback_text       TEXT
      ) STRICT;
    `);
  },
  down(db) {
    db.run(`DROP TABLE IF EXISTS block_envelope;`);
    db.run(`DROP TABLE IF EXISTS plugin_manifest;`);
    db.run(`DROP TABLE IF EXISTS mcp_server;`);
    db.run(`DROP TABLE IF EXISTS vault_handle;`);
    db.run(`DROP INDEX IF EXISTS computer_use_lease_updated_idx;`);
    db.run(`DROP TABLE IF EXISTS computer_use_lease;`);
    db.run(`DROP TABLE IF EXISTS computer_use_grant;`);
  },
};
