import type { Migration } from '../migrations';

/** Migration v9: M7 parallel candidates, walkthroughs, disjoint Fusion sessions, and scoped forge grants/snapshots. */
export const m0009ParallelFusion: Migration = {
  version: 9,
  name: 'parallel_fusion',
  up(db) {
    db.run(`
      CREATE TABLE parallel_run (
        run_id         TEXT NOT NULL PRIMARY KEY,
        repo_path      TEXT NOT NULL,
        base_branch    TEXT NOT NULL,
        base_oid       TEXT NOT NULL,
        prompt_summary TEXT NOT NULL,
        created_at     INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE parallel_candidate (
        candidate_id      TEXT NOT NULL PRIMARY KEY,
        run_id            TEXT NOT NULL,
        label             TEXT NOT NULL,
        route_id          TEXT NOT NULL,
        branch_name       TEXT NOT NULL,
        worktree_path     TEXT NOT NULL,
        base_oid          TEXT NOT NULL,
        dev_server_port   INTEGER NOT NULL,
        terminal_slot_id  TEXT NOT NULL,
        browser_target_id TEXT NOT NULL,
        status            TEXT NOT NULL,
        patch_hash        TEXT,
        index_version     TEXT,
        changed_files_json TEXT NOT NULL,
        test_passed       INTEGER,
        test_summary      TEXT,
        updated_at        INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(
      `CREATE INDEX parallel_candidate_run_idx ON parallel_candidate (run_id, updated_at DESC);`,
    );
    db.run(`
      CREATE TABLE walkthrough_item (
        walkthrough_id         TEXT NOT NULL PRIMARY KEY,
        run_id                 TEXT NOT NULL,
        candidate_id           TEXT NOT NULL,
        file_path              TEXT NOT NULL,
        hunk_id                TEXT NOT NULL,
        patch_hash             TEXT NOT NULL,
        expected_index_version TEXT NOT NULL,
        title                  TEXT NOT NULL,
        explanation            TEXT NOT NULL,
        stale                  INTEGER NOT NULL CHECK (stale IN (0, 1)),
        created_at             INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE fusion_session (
        fusion_id                    TEXT NOT NULL PRIMARY KEY,
        run_id                       TEXT NOT NULL,
        fusion_branch                TEXT NOT NULL,
        fusion_worktree_path         TEXT NOT NULL,
        base_oid                     TEXT NOT NULL,
        contributing_candidates_json TEXT NOT NULL,
        contributing_hashes_json     TEXT NOT NULL,
        conflicts_json               TEXT NOT NULL,
        checks_passed                INTEGER,
        checks_summary               TEXT,
        status                       TEXT NOT NULL,
        created_at                   INTEGER NOT NULL,
        updated_at                   INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE forge_grant (
        grant_id             TEXT NOT NULL PRIMARY KEY,
        provider             TEXT NOT NULL,
        host                 TEXT NOT NULL,
        owner_repo           TEXT NOT NULL,
        account_alias        TEXT NOT NULL,
        allowed_actions_json TEXT NOT NULL,
        active               INTEGER NOT NULL CHECK (active IN (0, 1)),
        created_at           INTEGER NOT NULL
      ) STRICT;
    `);
    db.run(`
      CREATE TABLE forge_snapshot (
        snapshot_id     TEXT NOT NULL PRIMARY KEY,
        provider        TEXT NOT NULL,
        host            TEXT NOT NULL,
        owner_repo      TEXT NOT NULL,
        kind            TEXT NOT NULL,
        resource_number INTEGER NOT NULL,
        title           TEXT NOT NULL,
        state           TEXT NOT NULL,
        url             TEXT NOT NULL,
        account_alias   TEXT NOT NULL,
        digest          TEXT NOT NULL,
        fetched_at      INTEGER NOT NULL
      ) STRICT;
    `);
  },
  down(db) {
    db.run(`DROP TABLE IF EXISTS forge_snapshot;`);
    db.run(`DROP TABLE IF EXISTS forge_grant;`);
    db.run(`DROP TABLE IF EXISTS fusion_session;`);
    db.run(`DROP TABLE IF EXISTS walkthrough_item;`);
    db.run(`DROP TABLE IF EXISTS parallel_candidate;`);
    db.run(`DROP TABLE IF EXISTS parallel_run;`);
  },
};
