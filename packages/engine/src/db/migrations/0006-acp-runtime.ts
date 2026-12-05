import type { Migration } from '../migrations';

/**
 * Additive ACP runtime projections (M3): worktree root bindings, durable thread
 * approval grants, full-fidelity handoff packets, and custom ACP binary specs.
 */
export const m0006AcpRuntime: Migration = {
  version: 6,
  name: 'acp-runtime',
  up(db) {
    db.run(`CREATE TABLE thread_worktree (
  thread_id TEXT PRIMARY KEY CHECK(length(thread_id) BETWEEN 1 AND 64),
  root_path TEXT NOT NULL CHECK(length(root_path) BETWEEN 1 AND 1024),
  env_kind TEXT NOT NULL CHECK(env_kind IN ('windows', 'wsl')),
  distro TEXT,
  updated_at INTEGER NOT NULL
) STRICT`);
    db.run(`CREATE TABLE approval_grant (
  profile TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  tool_key TEXT NOT NULL,
  principal TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('allow_tool_in_thread', 'revoked')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(profile, thread_id, tool_key, principal)
) STRICT`);
    db.run(`CREATE TABLE handoff_packet (
  packet_id TEXT PRIMARY KEY CHECK(length(packet_id) BETWEEN 1 AND 64),
  thread_id TEXT NOT NULL,
  source_route TEXT NOT NULL,
  source_harness_id TEXT,
  target_route TEXT NOT NULL,
  target_harness_id TEXT,
  digest TEXT NOT NULL CHECK(length(digest) = 64),
  prefix_hash TEXT NOT NULL CHECK(length(prefix_hash) = 64),
  selected_count INTEGER NOT NULL CHECK(selected_count >= 0),
  omitted_count INTEGER NOT NULL CHECK(omitted_count >= 0),
  packet_json TEXT NOT NULL CHECK(json_valid(packet_json)),
  consumed_turn_id TEXT,
  created_at INTEGER NOT NULL
) STRICT`);
    db.run(`CREATE TABLE custom_harness (
  harness_id TEXT PRIMARY KEY CHECK(length(harness_id) BETWEEN 1 AND 64),
  display_name TEXT NOT NULL,
  command TEXT NOT NULL,
  args_json TEXT NOT NULL CHECK(json_valid(args_json)),
  env_allowlist_json TEXT NOT NULL CHECK(json_valid(env_allowlist_json)),
  updated_at INTEGER NOT NULL
) STRICT`);
  },
  down(db) {
    db.run('DROP TABLE custom_harness');
    db.run('DROP TABLE handoff_packet');
    db.run('DROP TABLE approval_grant');
    db.run('DROP TABLE thread_worktree');
  },
};
