import type { Database } from 'bun:sqlite';
import type { ProjectRecord } from '@usagii/shared';

interface ProjectRow {
  project_id: string;
  name: string;
  root_path: string;
  env_kind: 'windows' | 'wsl';
  distro: string | null;
  default_branch: string;
  created_at: number;
  updated_at: number;
}

function toRecord(row: ProjectRow): ProjectRecord {
  return {
    projectId: row.project_id,
    name: row.name,
    rootPath: row.root_path,
    envKind: row.env_kind,
    distro: row.distro,
    defaultBranch: row.default_branch,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ProjectStore {
  upsertProject(input: {
    readonly projectId: string;
    readonly name: string;
    readonly rootPath: string;
    readonly envKind: 'windows' | 'wsl';
    readonly distro: string | null;
    readonly defaultBranch: string;
  }): ProjectRecord;
  listProjects(): ProjectRecord[];
  getProject(input: { readonly projectId: string }): ProjectRecord | null;
}

/**
 * Serialized SQLite store for M4 imported workspace projects.
 */
export function createProjectStore(db: Database, now: () => number): ProjectStore {
  return {
    upsertProject(input) {
      const ts = now();
      const existing = db
        .query<ProjectRow, [string]>(
          `SELECT project_id, name, root_path, env_kind, distro, default_branch, created_at, updated_at
           FROM project WHERE root_path = ?1`,
        )
        .get(input.rootPath);

      const id = existing?.project_id ?? input.projectId;
      const createdAt = existing?.created_at ?? ts;
      db.query(
        `INSERT INTO project (
           project_id, name, root_path, env_kind, distro, default_branch, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(project_id) DO UPDATE SET
           name = excluded.name,
           env_kind = excluded.env_kind,
           distro = excluded.distro,
           default_branch = excluded.default_branch,
           updated_at = excluded.updated_at`,
      ).run(
        id,
        input.name,
        input.rootPath,
        input.envKind,
        input.distro,
        input.defaultBranch,
        createdAt,
        ts,
      );

      return {
        projectId: id,
        name: input.name,
        rootPath: input.rootPath,
        envKind: input.envKind,
        distro: input.distro,
        defaultBranch: input.defaultBranch,
        createdAt,
        updatedAt: ts,
      };
    },

    listProjects() {
      const rows = db
        .query<ProjectRow, []>(
          `SELECT project_id, name, root_path, env_kind, distro, default_branch, created_at, updated_at
           FROM project ORDER BY updated_at DESC, created_at DESC`,
        )
        .all();
      return rows.map(toRecord);
    },

    getProject(input) {
      const row = db
        .query<ProjectRow, [string]>(
          `SELECT project_id, name, root_path, env_kind, distro, default_branch, created_at, updated_at
           FROM project WHERE project_id = ?1`,
        )
        .get(input.projectId);
      return row ? toRecord(row) : null;
    },
  };
}
