import { z } from 'zod';
import { hasWorktreeRelativeShape } from './worktree-path';

const WIRE_VERSION = 1;
const IDENT_RE = /^[A-Za-z0-9._:+-]{1,64}$/;
const REFINE_MSG = { message: 'invalid m4 protocol value' } as const;
const nonWhitespace = (s: string): boolean => s.trim().length > 0;

function utf8Bytes(min: number, max: number) {
  return z.string().refine((s) => {
    const n = new TextEncoder().encode(s).length;
    return n >= min && n <= max;
  }, REFINE_MSG);
}

function m4Envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(WIRE_VERSION),
    id: z.string().min(1).max(64),
    type: z.literal(type),
    payload,
  });
}

const pathText = utf8Bytes(1, 1024).refine(nonWhitespace, REFINE_MSG);
/** Worktree-relative path; see `hasWorktreeRelativeShape`. */
const relPath = utf8Bytes(1, 1024).refine(hasWorktreeRelativeShape, REFINE_MSG);
/** Optional worktree-relative path; `''` (or absent) names the worktree root itself. */
const relPathOpt = utf8Bytes(0, 1024)
  .refine((p) => p === '' || hasWorktreeRelativeShape(p), REFINE_MSG)
  .optional();
const distroOpt = z.string().min(1).max(64).optional();
const hexDigest = z.string().regex(/^[0-9a-f]{64}$/);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const threadIdOpt = z.string().regex(UUID_RE).optional();

export const projectRecordSchema = z.strictObject({
  projectId: z.string().regex(IDENT_RE),
  name: utf8Bytes(1, 128),
  rootPath: utf8Bytes(1, 1024),
  envKind: z.enum(['windows', 'wsl']),
  distro: z.string().min(1).max(64).nullable(),
  defaultBranch: z.string().min(1).max(128),
  createdAt: z.int().nonnegative(),
  updatedAt: z.int().nonnegative(),
});
export type ProjectRecord = z.infer<typeof projectRecordSchema>;

export const explorerEntrySchema = z.strictObject({
  name: utf8Bytes(1, 256),
  relPath: utf8Bytes(1, 1024),
  isDir: z.boolean(),
  sizeBytes: z.int().nonnegative(),
});
export type ExplorerEntry = z.infer<typeof explorerEntrySchema>;

export const gitStatusEntrySchema = z.strictObject({
  path: utf8Bytes(1, 1024),
  indexStatus: z.string().min(1).max(4),
  worktreeStatus: z.string().min(1).max(4),
});
export type GitStatusEntry = z.infer<typeof gitStatusEntrySchema>;

export const gitWorktreeInfoSchema = z.strictObject({
  path: utf8Bytes(1, 1024),
  branch: z.string().max(128).nullable(),
  headOid: z.string().max(64).nullable(),
  isMain: z.boolean(),
});
export type GitWorktreeInfo = z.infer<typeof gitWorktreeInfoSchema>;

export const gitDiffLineSchema = z.strictObject({
  kind: z.enum(['context', 'add', 'del']),
  oldLine: z.int().positive().nullable(),
  newLine: z.int().positive().nullable(),
  text: z.string().max(65_536),
});
export type GitDiffLine = z.infer<typeof gitDiffLineSchema>;

export const gitDiffHunkSchema = z.strictObject({
  hunkId: z.string().min(1).max(64),
  header: z.string().min(1).max(256),
  oldStart: z.int().nonnegative(),
  oldLines: z.int().nonnegative(),
  newStart: z.int().nonnegative(),
  newLines: z.int().nonnegative(),
  patch: z.string().max(262_144),
  lines: z.array(gitDiffLineSchema).max(4096),
});
export type GitDiffHunk = z.infer<typeof gitDiffHunkSchema>;

export const gitDiffFileSchema = z.strictObject({
  oldPath: utf8Bytes(1, 1024),
  newPath: utf8Bytes(1, 1024),
  status: z.enum(['modified', 'added', 'deleted', 'renamed']),
  isBinary: z.boolean(),
  addedCount: z.int().nonnegative(),
  removedCount: z.int().nonnegative(),
  hunks: z.array(gitDiffHunkSchema).max(512),
});
export type GitDiffFile = z.infer<typeof gitDiffFileSchema>;

/**
 * @primitive gitCommitEntrySchema (`GitCommitEntry`)
 * @invariants Strict `git.log.result` entries accept omitted `parents` and
 * `refs`. Each array has at most 16 entries; parent OIDs are 4–64 characters
 * and ref labels are 1–128 UTF-8 bytes.
 * @consumers `GitService`, `WorkspaceService`, and the UI workspace session
 * that supplies Git Workspace and Inspector history.
 */
export const gitCommitEntrySchema = z.strictObject({
  oid: z.string().min(4).max(64),
  shortOid: z.string().min(4).max(16),
  author: utf8Bytes(0, 128),
  dateIso: z.string().max(64),
  subject: utf8Bytes(0, 512),
  parents: z.array(z.string().min(4).max(64)).max(16).optional(),
  refs: z.array(utf8Bytes(1, 128)).max(16).optional(),
});
export type GitCommitEntry = z.infer<typeof gitCommitEntrySchema>;

export const gitBlameLineSchema = z.strictObject({
  lineNumber: z.int().positive(),
  oid: z.string().min(4).max(64),
  author: utf8Bytes(0, 128),
  summary: utf8Bytes(0, 512),
  text: z.string().max(65_536),
});
export type GitBlameLine = z.infer<typeof gitBlameLineSchema>;

const projectImport = m4Envelope(
  'project.import',
  z.strictObject({
    rootPath: pathText,
    name: utf8Bytes(1, 128).optional(),
  }),
);

/**
 * @primitive `project.create` workspace request.
 * @invariants Blank and clone are distinct; clone requires an explicit HTTPS or SSH URL.
 * @consumers Workspace session, Rust pipe bridge, and WorkspaceService.
 */
const projectCreate = m4Envelope(
  'project.create',
  z.discriminatedUnion('mode', [
    z.strictObject({
      mode: z.literal('blank'),
      rootPath: pathText,
      name: utf8Bytes(1, 128).optional(),
    }),
    z.strictObject({
      mode: z.literal('clone'),
      rootPath: pathText,
      url: utf8Bytes(1, 2048).refine((url) => /^(?:https|ssh):\/\//.test(url), REFINE_MSG),
    }),
  ]),
);

/**
 * @primitive `project.worktree.create` / `project.worktree.created` workspace request and reply.
 * @invariants A persisted project identifies the source; the reply contains a checked-out path and its branch.
 * @consumers Chat sidebar, composer, Rust pipe bridge, and WorkspaceService.
 */
const projectWorktreeCreate = m4Envelope(
  'project.worktree.create',
  z.strictObject({ projectId: z.string().regex(IDENT_RE) }),
);
const projectWorktreeCreated = m4Envelope(
  'project.worktree.created',
  z.strictObject({ worktreePath: pathText, branch: utf8Bytes(1, 128) }),
);

const projectList = m4Envelope('project.list', z.strictObject({}));

const projectListResult = m4Envelope(
  'project.list.result',
  z.strictObject({
    projects: z.array(projectRecordSchema).max(128),
    activeProjectId: z.string().regex(IDENT_RE).nullable(),
  }),
);

const explorerList = m4Envelope(
  'explorer.list',
  z.strictObject({
    rootPath: pathText,
    relPath: relPathOpt,
  }),
);

const explorerListResult = m4Envelope(
  'explorer.list.result',
  z.strictObject({
    rootPath: utf8Bytes(1, 1024),
    relPath: utf8Bytes(0, 1024),
    entries: z.array(explorerEntrySchema).max(500),
  }),
);

const explorerRead = m4Envelope(
  'explorer.read',
  z.strictObject({
    rootPath: pathText,
    relPath,
  }),
);

const explorerReadResult = m4Envelope(
  'explorer.read.result',
  z.strictObject({
    rootPath: utf8Bytes(1, 1024),
    relPath: utf8Bytes(1, 1024),
    isBinary: z.boolean(),
    truncated: z.boolean(),
    content: z.string().max(262_144),
  }),
);

const gitStatus = m4Envelope(
  'git.status',
  z.strictObject({
    repoPath: pathText,
    distro: distroOpt,
  }),
);

const gitStatusResult = m4Envelope(
  'git.status.result',
  z.strictObject({
    repoPath: utf8Bytes(1, 1024),
    envKind: z.enum(['windows', 'wsl']),
    branch: z.string().max(128).nullable(),
    headOid: z.string().max(64).nullable(),
    indexVersion: hexDigest,
    entries: z.array(gitStatusEntrySchema).max(2048),
    worktrees: z.array(gitWorktreeInfoSchema).max(64),
    /** Local-ref ahead/behind vs `@{upstream}`; refreshed by a non-blocking background fetch. */
    aheadBehind: z
      .strictObject({
        ahead: z.number().int().nonnegative(),
        behind: z.number().int().nonnegative(),
        upstream: z.string().max(256).nullable(),
      })
      .optional(),
  }),
);

const gitDiff = m4Envelope(
  'git.diff',
  z.strictObject({
    repoPath: pathText,
    staged: z.boolean(),
    filePath: relPathOpt,
    /** Original path for a renamed file so Git detects the rename instead of synthesizing an addition. */
    oldFilePath: relPathOpt,
    /** When true, runs lightweight `--numstat` only (empty `hunks[]`) so files load lazily on open. */
    summaryOnly: z.boolean().optional(),
    distro: distroOpt,
  }),
);

const gitDiffResult = m4Envelope(
  'git.diff.result',
  z.strictObject({
    repoPath: utf8Bytes(1, 1024),
    staged: z.boolean(),
    indexVersion: hexDigest,
    files: z.array(gitDiffFileSchema).max(512),
  }),
);

const gitHunkApply = m4Envelope(
  'git.hunk.apply',
  z
    .strictObject({
      repoPath: pathText,
      mode: z.enum([
        'stage_hunk',
        'unstage_hunk',
        'stage_file',
        'unstage_file',
        'revert_hunk',
        'revert_file',
        'stage_all',
        'unstage_all',
      ]),
      filePath: relPath.optional(),
      hunkPatch: z.string().max(262_144).optional(),
      expectedIndexVersion: hexDigest,
      distro: distroOpt,
      threadId: threadIdOpt,
    })
    .superRefine((val, ctx) => {
      if (val.mode !== 'stage_all' && val.mode !== 'unstage_all' && !val.filePath) {
        ctx.addIssue({
          code: 'custom',
          path: ['filePath'],
          message: 'filePath is required unless mode is stage_all or unstage_all',
        });
      }
    }),
);

const branchName = utf8Bytes(1, 128).refine(
  (s) => !s.startsWith('-') && !s.includes('\0') && !/[\s~^:?*[\\]/.test(s) && !s.includes('..'),
  'invalid branch name',
);

const gitBranches = m4Envelope(
  'git.branches',
  z.strictObject({
    repoPath: pathText,
    distro: distroOpt,
  }),
);

const gitBranchesResult = m4Envelope(
  'git.branches.result',
  z.strictObject({
    repoPath: utf8Bytes(1, 1024),
    current: z.string().max(128).nullable(),
    branches: z.array(z.string().max(128)).max(512),
  }),
);

const gitBranchAction = m4Envelope(
  'git.branch.action',
  z.strictObject({
    repoPath: pathText,
    action: z.enum(['checkout', 'create']),
    branch: branchName,
    distro: distroOpt,
  }),
);

const gitSync = m4Envelope(
  'git.sync',
  z.strictObject({
    repoPath: pathText,
    action: z.enum([
      'pull',
      'pull_origin',
      'push',
      'fetch',
      'fetch_origin',
      'stash_push',
      'stash_pop',
    ]),
    branch: branchName.optional(),
    distro: distroOpt,
  }),
);

const gitCommit = m4Envelope(
  'git.commit',
  z.strictObject({
    repoPath: pathText,
    message: utf8Bytes(1, 4096).refine(nonWhitespace, REFINE_MSG),
    expectedIndexVersion: hexDigest,
    distro: distroOpt,
  }),
);

const gitMutationResult = m4Envelope(
  'git.mutation.result',
  z.strictObject({
    applied: z.boolean(),
    stale: z.boolean(),
    indexVersion: hexDigest,
    oid: z.string().max(64).nullable(),
  }),
);

const gitLog = m4Envelope(
  'git.log',
  z.strictObject({
    repoPath: pathText,
    limit: z.int().min(1).max(200).optional(),
    filePath: relPathOpt,
    distro: distroOpt,
  }),
);

const gitLogResult = m4Envelope(
  'git.log.result',
  z.strictObject({
    repoPath: utf8Bytes(1, 1024),
    commits: z.array(gitCommitEntrySchema).max(200),
  }),
);

const gitBlame = m4Envelope(
  'git.blame',
  z.strictObject({
    repoPath: pathText,
    filePath: relPath,
    distro: distroOpt,
  }),
);

const gitBlameResult = m4Envelope(
  'git.blame.result',
  z.strictObject({
    repoPath: utf8Bytes(1, 1024),
    filePath: utf8Bytes(1, 1024),
    lines: z.array(gitBlameLineSchema).max(4096),
  }),
);

/**
 * Shell profiles a terminal can start. Which ones exist is platform-specific and probed by the engine
 * (`terminal.profiles`); nothing is assumed installed. Omitted on `terminal.open` = the platform default
 * (PowerShell 7 -> Windows PowerShell -> cmd on Windows; `$SHELL` -> first available shell on macOS/Linux).
 * WSL worktrees always start the distro shell.
 */
export const TERMINAL_PROFILE_IDS = [
  'pwsh',
  'powershell',
  'cmd',
  'gitbash',
  'wsl',
  'zsh',
  'bash',
  'fish',
  'sh',
] as const;
export const terminalProfileIdSchema = z.enum(TERMINAL_PROFILE_IDS);
export type TerminalProfileId = z.infer<typeof terminalProfileIdSchema>;

const terminalOpen = m4Envelope(
  'terminal.open',
  z.strictObject({
    /** Omitted = no project open: the shell starts in the user's home folder. */
    worktreeRoot: pathText.optional(),
    cols: z.int().min(20).max(400),
    rows: z.int().min(5).max(120),
    distro: distroOpt,
    profile: terminalProfileIdSchema.optional(),
  }),
);

const terminalOpened = m4Envelope(
  'terminal.opened',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
    envKind: z.enum(['windows', 'wsl']),
    cols: z.int().min(20).max(400),
    rows: z.int().min(5).max(120),
    /** The profile that actually started (after fallback, e.g. `pwsh` -> `powershell`). */
    profile: terminalProfileIdSchema.optional(),
  }),
);

const terminalProfiles = m4Envelope('terminal.profiles', z.strictObject({}));

const terminalProfilesResult = m4Envelope(
  'terminal.profiles.result',
  z.strictObject({
    /** Profiles that can start on this machine, in menu order. */
    available: z.array(terminalProfileIdSchema).max(TERMINAL_PROFILE_IDS.length),
    /** What a terminal opened without a profile starts; null when no shell could be found. */
    defaultProfile: terminalProfileIdSchema.nullable(),
  }),
);

const terminalWrite = m4Envelope(
  'terminal.write',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
    data: z.string().max(65_536),
  }),
);

const terminalResize = m4Envelope(
  'terminal.resize',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
    cols: z.int().min(20).max(400),
    rows: z.int().min(5).max(120),
  }),
);

const terminalRead = m4Envelope(
  'terminal.read',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
    afterByte: z.int().nonnegative(),
  }),
);

const terminalOutput = m4Envelope(
  'terminal.output',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
    startByte: z.int().nonnegative(),
    nextByte: z.int().nonnegative(),
    data: z.string().max(262_144),
    exited: z.boolean(),
    exitCode: z.int().nullable(),
  }),
);

const terminalClose = m4Envelope(
  'terminal.close',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
  }),
);

const terminalAck = m4Envelope(
  'terminal.ack',
  z.strictObject({
    terminalId: z.string().regex(IDENT_RE),
    ok: z.boolean(),
  }),
);

/**
 * Desktop IDEs, editors, file explorers, and terminals that can open a workspace file or folder.
 * Every entry is dynamically probed on the host machine (`workspace.apps.list`); nothing is assumed installed.
 */
export const EXTERNAL_APP_IDS = [
  'vscode',
  'vscode-insiders',
  'cursor',
  'windsurf',
  'antigravity',
  'zed',
  'visualstudio',
  'rider',
  'webstorm',
  'idea',
  'pycharm',
  'goland',
  'sublime',
  'notepadpp',
  'notepad',
  'file-explorer',
  'files-app',
  'dopus',
  'onecommander',
  'totalcmd',
  'windows-terminal',
  'pwsh',
  'iterm',
  'terminal-app',
] as const;
export const externalAppIdSchema = z.enum(EXTERNAL_APP_IDS);
export type ExternalAppId = z.infer<typeof externalAppIdSchema>;

export const EXTERNAL_APP_CATEGORIES = ['ide', 'explorer', 'terminal'] as const;
export const externalAppCategorySchema = z.enum(EXTERNAL_APP_CATEGORIES);
export type ExternalAppCategory = z.infer<typeof externalAppCategorySchema>;

export const externalAppEntrySchema = z.strictObject({
  id: externalAppIdSchema,
  label: utf8Bytes(1, 128),
  category: externalAppCategorySchema,
});
export type ExternalAppEntry = z.infer<typeof externalAppEntrySchema>;

const workspaceAppsList = m4Envelope('workspace.apps.list', z.strictObject({}));

const workspaceAppsListResult = m4Envelope(
  'workspace.apps.list.result',
  z.strictObject({
    apps: z.array(externalAppEntrySchema).max(EXTERNAL_APP_IDS.length),
    defaultAppId: externalAppIdSchema.nullable(),
  }),
);

const workspaceOpenExternal = m4Envelope(
  'workspace.openExternal',
  z.strictObject({
    worktreeRoot: pathText,
    relPath: relPathOpt,
    appId: externalAppIdSchema.optional(),
    distro: distroOpt,
  }),
);

const workspaceOpenExternalResult = m4Envelope(
  'workspace.openExternal.result',
  z.strictObject({
    opened: z.boolean(),
    appId: externalAppIdSchema.nullable(),
  }),
);

export const m4MessageSchema = z.discriminatedUnion('type', [
  projectImport,
  projectCreate,
  projectWorktreeCreate,
  projectWorktreeCreated,
  projectList,
  projectListResult,
  explorerList,
  explorerListResult,
  explorerRead,
  explorerReadResult,
  gitStatus,
  gitStatusResult,
  gitDiff,
  gitDiffResult,
  gitHunkApply,
  gitCommit,
  gitMutationResult,
  gitLog,
  gitLogResult,
  gitBlame,
  gitBlameResult,
  gitBranches,
  gitBranchesResult,
  gitBranchAction,
  gitSync,
  terminalOpen,
  terminalOpened,
  terminalWrite,
  terminalResize,
  terminalRead,
  terminalOutput,
  terminalClose,
  terminalAck,
  terminalProfiles,
  terminalProfilesResult,
  workspaceAppsList,
  workspaceAppsListResult,
  workspaceOpenExternal,
  workspaceOpenExternalResult,
]);

export type M4Message = z.infer<typeof m4MessageSchema>;

export const M4_MESSAGE_TYPES: readonly M4Message['type'][] = [
  'project.import',
  'project.create',
  'project.worktree.create',
  'project.worktree.created',
  'project.list',
  'project.list.result',
  'explorer.list',
  'explorer.list.result',
  'explorer.read',
  'explorer.read.result',
  'git.status',
  'git.status.result',
  'git.diff',
  'git.diff.result',
  'git.hunk.apply',
  'git.commit',
  'git.mutation.result',
  'git.log',
  'git.log.result',
  'git.blame',
  'git.blame.result',
  'git.branches',
  'git.branches.result',
  'git.branch.action',
  'git.sync',
  'terminal.open',
  'terminal.opened',
  'terminal.write',
  'terminal.resize',
  'terminal.read',
  'terminal.output',
  'terminal.close',
  'terminal.ack',
  'terminal.profiles',
  'terminal.profiles.result',
  'workspace.apps.list',
  'workspace.apps.list.result',
  'workspace.openExternal',
  'workspace.openExternal.result',
];
