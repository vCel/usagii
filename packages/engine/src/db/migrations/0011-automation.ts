import type { Migration } from '../migrations';

/**
 * Migration v11: M9 paired clients, bounded remote worker leases, versioned DAG workflows,
 * timezone/DST schedules with unique (schedule_id, occurrence_key), and verified bot bridges.
 */
export const m0011Automation: Migration = {
  version: 11,
  name: 'automation',
  up(db) {
    db.run(`
      CREATE TABLE paired_client (
        client_id             TEXT NOT NULL PRIMARY KEY,
        device_name           TEXT NOT NULL,
        platform              TEXT NOT NULL,
        mode                  TEXT NOT NULL,
        relay_key_fingerprint TEXT NOT NULL,
        allowed_scopes_json   TEXT NOT NULL,
        last_cursor           TEXT NOT NULL,
        active                INTEGER NOT NULL CHECK (active IN (0, 1)),
        paired_at             INTEGER NOT NULL,
        updated_at            INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE remote_worker_lease (
        lease_id                 TEXT NOT NULL PRIMARY KEY,
        worker_id                TEXT NOT NULL,
        job_id                   TEXT NOT NULL,
        epoch                    INTEGER NOT NULL,
        base_oid                 TEXT NOT NULL,
        patch_digest             TEXT NOT NULL,
        artifact_manifest_digest TEXT NOT NULL,
        local_auth_forwarded     INTEGER NOT NULL CHECK (local_auth_forwarded = 0),
        status                   TEXT NOT NULL,
        diff_preview             TEXT,
        blocker                  TEXT,
        expires_at               INTEGER NOT NULL,
        updated_at               INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE workflow_definition (
        workflow_id       TEXT NOT NULL PRIMARY KEY,
        version           INTEGER NOT NULL,
        display_name      TEXT NOT NULL,
        concurrency_limit INTEGER NOT NULL,
        steps_json        TEXT NOT NULL,
        active            INTEGER NOT NULL CHECK (active IN (0, 1)),
        updated_at        INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE workflow_run (
        run_id              TEXT NOT NULL PRIMARY KEY,
        workflow_id         TEXT NOT NULL,
        workflow_version    INTEGER NOT NULL,
        idempotency_key     TEXT NOT NULL,
        status              TEXT NOT NULL,
        completed_steps_json TEXT NOT NULL,
        blocker             TEXT,
        created_at          INTEGER NOT NULL,
        updated_at          INTEGER NOT NULL,
        UNIQUE (workflow_id, idempotency_key)
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE schedule_definition (
        schedule_id       TEXT NOT NULL PRIMARY KEY,
        workflow_id       TEXT NOT NULL,
        kind              TEXT NOT NULL,
        expression        TEXT NOT NULL,
        timezone          TEXT NOT NULL,
        dst_policy        TEXT NOT NULL,
        next_due_at       INTEGER NOT NULL,
        last_evaluated_at INTEGER,
        active            INTEGER NOT NULL CHECK (active IN (0, 1)),
        updated_at        INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE schedule_occurrence (
        schedule_id    TEXT NOT NULL,
        occurrence_key TEXT NOT NULL,
        scheduled_for  INTEGER NOT NULL,
        status         TEXT NOT NULL,
        run_id         TEXT,
        recorded_at    INTEGER NOT NULL,
        PRIMARY KEY (schedule_id, occurrence_key)
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE bridge_binding (
        binding_id            TEXT NOT NULL PRIMARY KEY,
        platform              TEXT NOT NULL,
        external_user_id      TEXT NOT NULL,
        channel_id            TEXT NOT NULL,
        principal_id          TEXT NOT NULL,
        project_id            TEXT NOT NULL,
        allowed_commands_json TEXT NOT NULL,
        verified              INTEGER NOT NULL CHECK (verified IN (0, 1)),
        active                INTEGER NOT NULL CHECK (active IN (0, 1)),
        updated_at            INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE bridge_event (
        event_id             TEXT NOT NULL PRIMARY KEY,
        binding_id           TEXT NOT NULL,
        platform             TEXT NOT NULL,
        command              TEXT NOT NULL,
        normalized_job_id    TEXT,
        notification_summary TEXT NOT NULL,
        redacted             INTEGER NOT NULL CHECK (redacted = 1),
        allowed              INTEGER NOT NULL CHECK (allowed IN (0, 1)),
        blocker              TEXT,
        created_at           INTEGER NOT NULL
      ) STRICT;
    `);
  },
  down(db) {
    db.run(`DROP TABLE IF EXISTS bridge_event;`);
    db.run(`DROP TABLE IF EXISTS bridge_binding;`);
    db.run(`DROP TABLE IF EXISTS schedule_occurrence;`);
    db.run(`DROP TABLE IF EXISTS schedule_definition;`);
    db.run(`DROP TABLE IF EXISTS workflow_run;`);
    db.run(`DROP TABLE IF EXISTS workflow_definition;`);
    db.run(`DROP TABLE IF EXISTS remote_worker_lease;`);
    db.run(`DROP TABLE IF EXISTS paired_client;`);
  },
};
