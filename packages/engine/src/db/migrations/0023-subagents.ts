import type { Migration } from '../migrations';

/**
 * Migration v23: subagent profiles, durable terminal run records (`parent_thread_id`,
 * `parent_turn_id`), and transactional advisory file claims (`subagent_file_claims`).
 */
export const m0023Subagents: Migration = {
  version: 23,
  name: 'subagents',
  up(db) {
    db.run(`CREATE TABLE subagent_profiles (
  profile_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  role_kind TEXT NOT NULL,
  harness_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  workspace_mode TEXT NOT NULL,
  profile_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT`);

    db.run(`CREATE TABLE subagent_runs (
  run_id TEXT PRIMARY KEY,
  parent_thread_id TEXT NOT NULL,
  parent_turn_id TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  role_kind TEXT NOT NULL,
  execution_mode TEXT NOT NULL,
  status TEXT NOT NULL,
  current_step INTEGER NOT NULL,
  total_steps INTEGER NOT NULL,
  steps_json TEXT NOT NULL,
  return_envelope TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER
) STRICT`);
    db.run(
      'CREATE INDEX subagent_runs_parent ON subagent_runs (parent_thread_id, parent_turn_id, started_at)',
    );

    db.run(`CREATE TABLE subagent_file_claims (
  claim_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  parent_thread_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  acquired_at INTEGER NOT NULL,
  UNIQUE(parent_thread_id, file_path)
) STRICT`);
    db.run('CREATE INDEX subagent_file_claims_run ON subagent_file_claims (run_id)');
  },
  down(db) {
    db.run('DROP TABLE IF EXISTS subagent_file_claims');
    db.run('DROP TABLE IF EXISTS subagent_runs');
    db.run('DROP TABLE IF EXISTS subagent_profiles');
  },
};
