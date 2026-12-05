import type { Database } from 'bun:sqlite';
import type {
  CandidateStatus,
  ForgeGrant,
  ForgeSnapshot,
  FusionConflict,
  FusionSession,
  ParallelCandidate,
  ParallelRun,
  WalkthroughItem,
} from '@usagii/shared';

interface RunRow {
  run_id: string;
  repo_path: string;
  base_branch: string;
  base_oid: string;
  prompt_summary: string;
  created_at: number;
}

interface CandidateRow {
  candidate_id: string;
  run_id: string;
  label: string;
  route_id: string;
  branch_name: string;
  worktree_path: string;
  base_oid: string;
  dev_server_port: number;
  terminal_slot_id: string;
  browser_target_id: string;
  status: CandidateStatus;
  patch_hash: string | null;
  index_version: string | null;
  changed_files_json: string;
  test_passed: number | null;
  test_summary: string | null;
  updated_at: number;
}

interface WalkthroughRow {
  walkthrough_id: string;
  run_id: string;
  candidate_id: string;
  file_path: string;
  hunk_id: string;
  patch_hash: string;
  expected_index_version: string;
  title: string;
  explanation: string;
  stale: number;
  created_at: number;
}

interface FusionRow {
  fusion_id: string;
  run_id: string;
  fusion_branch: string;
  fusion_worktree_path: string;
  base_oid: string;
  contributing_candidates_json: string;
  contributing_hashes_json: string;
  conflicts_json: string;
  checks_passed: number | null;
  checks_summary: string | null;
  status: FusionSession['status'];
  created_at: number;
  updated_at: number;
}

interface GrantRow {
  grant_id: string;
  provider: ForgeGrant['provider'];
  host: string;
  owner_repo: string;
  account_alias: string;
  allowed_actions_json: string;
  active: number;
  created_at: number;
}

interface SnapshotRow {
  snapshot_id: string;
  provider: ForgeSnapshot['provider'];
  host: string;
  owner_repo: string;
  kind: ForgeSnapshot['kind'];
  resource_number: number;
  title: string;
  state: string;
  url: string;
  account_alias: string;
  digest: string;
  fetched_at: number;
}

function toCandidate(row: CandidateRow): ParallelCandidate {
  return {
    candidateId: row.candidate_id,
    runId: row.run_id,
    label: row.label,
    routeId: row.route_id,
    branchName: row.branch_name,
    worktreePath: row.worktree_path,
    baseOid: row.base_oid,
    devServerPort: row.dev_server_port,
    terminalSlotId: row.terminal_slot_id,
    browserTargetId: row.browser_target_id,
    status: row.status,
    patchHash: row.patch_hash,
    indexVersion: row.index_version,
    changedFiles: JSON.parse(row.changed_files_json) as string[],
    testPassed: row.test_passed === null ? null : row.test_passed === 1,
    testSummary: row.test_summary,
    updatedAt: row.updated_at,
  };
}

export interface ParallelStore {
  listRuns(): ParallelRun[];
  insertRunWithCandidates(run: ParallelRun): ParallelRun;
  updateCandidate(input: {
    readonly candidateId: string;
    readonly status: CandidateStatus;
    readonly patchHash: string | null;
    readonly indexVersion: string | null;
    readonly changedFiles: readonly string[];
    readonly testPassed: boolean | null;
    readonly testSummary: string | null;
  }): ParallelCandidate | null;
  listWalkthroughs(): WalkthroughItem[];
  upsertWalkthroughs(items: readonly WalkthroughItem[]): void;
  listFusions(): FusionSession[];
  upsertFusion(session: FusionSession): FusionSession;
  listForgeGrants(): ForgeGrant[];
  upsertForgeGrant(grant: ForgeGrant): ForgeGrant;
  listForgeSnapshots(): ForgeSnapshot[];
  insertForgeSnapshot(snapshot: ForgeSnapshot): ForgeSnapshot;
}

/** Serialized SQLite store for M7 parallel candidates, walkthroughs, Fusion, and scoped forge state. */
export function createParallelStore(db: Database, now: () => number): ParallelStore {
  return {
    listRuns() {
      const runs = db
        .query<RunRow, []>(
          'SELECT run_id, repo_path, base_branch, base_oid, prompt_summary, created_at FROM parallel_run ORDER BY created_at DESC',
        )
        .all();
      const candidates = db
        .query<CandidateRow, []>('SELECT * FROM parallel_candidate ORDER BY candidate_id ASC')
        .all();
      const byRun = new Map<string, ParallelCandidate[]>();
      for (const c of candidates) {
        const list = byRun.get(c.run_id) ?? [];
        list.push(toCandidate(c));
        byRun.set(c.run_id, list);
      }
      return runs.map((r) => ({
        runId: r.run_id,
        repoPath: r.repo_path,
        baseBranch: r.base_branch,
        baseOid: r.base_oid,
        promptSummary: r.prompt_summary,
        createdAt: r.created_at,
        candidates: byRun.get(r.run_id) ?? [],
      }));
    },

    insertRunWithCandidates(run) {
      const tx = db.transaction((r: ParallelRun) => {
        db.query(
          `INSERT INTO parallel_run (run_id, repo_path, base_branch, base_oid, prompt_summary, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        ).run(r.runId, r.repoPath, r.baseBranch, r.baseOid, r.promptSummary, r.createdAt);
        for (const c of r.candidates) {
          db.query(
            `INSERT INTO parallel_candidate (
               candidate_id, run_id, label, route_id, branch_name, worktree_path, base_oid,
               dev_server_port, terminal_slot_id, browser_target_id, status, patch_hash,
               index_version, changed_files_json, test_passed, test_summary, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
          ).run(
            c.candidateId,
            c.runId,
            c.label,
            c.routeId,
            c.branchName,
            c.worktreePath,
            c.baseOid,
            c.devServerPort,
            c.terminalSlotId,
            c.browserTargetId,
            c.status,
            c.patchHash,
            c.indexVersion,
            JSON.stringify(c.changedFiles),
            c.testPassed === null ? null : c.testPassed ? 1 : 0,
            c.testSummary,
            c.updatedAt,
          );
        }
      });
      tx(run);
      return run;
    },

    updateCandidate(input) {
      const existing = db
        .query<CandidateRow, [string]>('SELECT * FROM parallel_candidate WHERE candidate_id = ?1')
        .get(input.candidateId);
      if (!existing) return null;
      const ts = now();
      db.query(
        `UPDATE parallel_candidate
         SET status = ?1, patch_hash = ?2, index_version = ?3, changed_files_json = ?4,
             test_passed = ?5, test_summary = ?6, updated_at = ?7
         WHERE candidate_id = ?8`,
      ).run(
        input.status,
        input.patchHash,
        input.indexVersion,
        JSON.stringify(input.changedFiles),
        input.testPassed === null ? null : input.testPassed ? 1 : 0,
        input.testSummary,
        ts,
        input.candidateId,
      );
      return {
        ...toCandidate(existing),
        status: input.status,
        patchHash: input.patchHash,
        indexVersion: input.indexVersion,
        changedFiles: [...input.changedFiles],
        testPassed: input.testPassed,
        testSummary: input.testSummary,
        updatedAt: ts,
      };
    },

    listWalkthroughs() {
      const rows = db
        .query<WalkthroughRow, []>('SELECT * FROM walkthrough_item ORDER BY created_at DESC')
        .all();
      return rows.map((row) => ({
        walkthroughId: row.walkthrough_id,
        runId: row.run_id,
        candidateId: row.candidate_id,
        filePath: row.file_path,
        hunkId: row.hunk_id,
        patchHash: row.patch_hash,
        expectedIndexVersion: row.expected_index_version,
        title: row.title,
        explanation: row.explanation,
        stale: row.stale === 1,
        createdAt: row.created_at,
      }));
    },

    upsertWalkthroughs(items) {
      const tx = db.transaction((entries: readonly WalkthroughItem[]) => {
        for (const w of entries) {
          db.query(
            `INSERT INTO walkthrough_item (
               walkthrough_id, run_id, candidate_id, file_path, hunk_id, patch_hash,
               expected_index_version, title, explanation, stale, created_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(walkthrough_id) DO UPDATE SET
               patch_hash = excluded.patch_hash,
               expected_index_version = excluded.expected_index_version,
               title = excluded.title,
               explanation = excluded.explanation,
               stale = excluded.stale`,
          ).run(
            w.walkthroughId,
            w.runId,
            w.candidateId,
            w.filePath,
            w.hunkId,
            w.patchHash,
            w.expectedIndexVersion,
            w.title,
            w.explanation,
            w.stale ? 1 : 0,
            w.createdAt,
          );
        }
      });
      tx(items);
    },

    listFusions() {
      const rows = db
        .query<FusionRow, []>('SELECT * FROM fusion_session ORDER BY created_at DESC')
        .all();
      return rows.map((row) => ({
        fusionId: row.fusion_id,
        runId: row.run_id,
        fusionBranch: row.fusion_branch,
        fusionWorktreePath: row.fusion_worktree_path,
        baseOid: row.base_oid,
        contributingCandidateIds: JSON.parse(row.contributing_candidates_json) as string[],
        contributingPatchHashes: JSON.parse(row.contributing_hashes_json) as Record<string, string>,
        conflicts: JSON.parse(row.conflicts_json) as FusionConflict[],
        checksPassed: row.checks_passed === null ? null : row.checks_passed === 1,
        checksSummary: row.checks_summary,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      }));
    },

    upsertFusion(session) {
      db.query(
        `INSERT INTO fusion_session (
           fusion_id, run_id, fusion_branch, fusion_worktree_path, base_oid,
           contributing_candidates_json, contributing_hashes_json, conflicts_json,
           checks_passed, checks_summary, status, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
         ON CONFLICT(fusion_id) DO UPDATE SET
           conflicts_json = excluded.conflicts_json,
           checks_passed = excluded.checks_passed,
           checks_summary = excluded.checks_summary,
           status = excluded.status,
           updated_at = excluded.updated_at`,
      ).run(
        session.fusionId,
        session.runId,
        session.fusionBranch,
        session.fusionWorktreePath,
        session.baseOid,
        JSON.stringify(session.contributingCandidateIds),
        JSON.stringify(session.contributingPatchHashes),
        JSON.stringify(session.conflicts),
        session.checksPassed === null ? null : session.checksPassed ? 1 : 0,
        session.checksSummary,
        session.status,
        session.createdAt,
        session.updatedAt,
      );
      return session;
    },

    listForgeGrants() {
      const rows = db
        .query<GrantRow, []>('SELECT * FROM forge_grant ORDER BY created_at DESC')
        .all();
      return rows.map((r) => ({
        grantId: r.grant_id,
        provider: r.provider,
        host: r.host,
        ownerRepo: r.owner_repo,
        accountAlias: r.account_alias,
        allowedActions: JSON.parse(r.allowed_actions_json) as ForgeGrant['allowedActions'],
        active: r.active === 1,
        createdAt: r.created_at,
      }));
    },

    upsertForgeGrant(grant) {
      db.query(
        `INSERT INTO forge_grant (
           grant_id, provider, host, owner_repo, account_alias, allowed_actions_json, active, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(grant_id) DO UPDATE SET
           allowed_actions_json = excluded.allowed_actions_json,
           active = excluded.active`,
      ).run(
        grant.grantId,
        grant.provider,
        grant.host,
        grant.ownerRepo,
        grant.accountAlias,
        JSON.stringify(grant.allowedActions),
        grant.active ? 1 : 0,
        grant.createdAt,
      );
      return grant;
    },

    listForgeSnapshots() {
      const rows = db
        .query<SnapshotRow, []>('SELECT * FROM forge_snapshot ORDER BY fetched_at DESC')
        .all();
      return rows.map((r) => ({
        snapshotId: r.snapshot_id,
        provider: r.provider,
        host: r.host,
        ownerRepo: r.owner_repo,
        kind: r.kind,
        resourceNumber: r.resource_number,
        title: r.title,
        state: r.state,
        url: r.url,
        accountAlias: r.account_alias,
        digest: r.digest,
        fetchedAt: r.fetched_at,
      }));
    },

    insertForgeSnapshot(snapshot) {
      db.query(
        `INSERT INTO forge_snapshot (
           snapshot_id, provider, host, owner_repo, kind, resource_number,
           title, state, url, account_alias, digest, fetched_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)`,
      ).run(
        snapshot.snapshotId,
        snapshot.provider,
        snapshot.host,
        snapshot.ownerRepo,
        snapshot.kind,
        snapshot.resourceNumber,
        snapshot.title,
        snapshot.state,
        snapshot.url,
        snapshot.accountAlias,
        snapshot.digest,
        snapshot.fetchedAt,
      );
      return snapshot;
    },
  };
}
