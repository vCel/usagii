import type {
  ExplorerEntry,
  ExternalAppEntry,
  ExternalAppId,
  GitBlameLine,
  GitCommitEntry,
  GitDiffFile,
  ProjectRecord,
} from '@usagii/shared';
import type { Accessor } from 'solid-js';
import { AppearanceIpcError, type PayloadOf, type WorkspaceSessionIpc } from './engine-ipc';
import { createSyncedSignal } from './sync-signal';

export interface ExplorerPreviewFile {
  readonly relPath: string;
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly content: string;
}

export interface WorkspaceSession {
  readonly projects: Accessor<readonly ProjectRecord[]>;
  readonly activeProjectId: Accessor<string | null>;
  readonly activeWorktreePath: Accessor<string | null>;
  readonly explorerRelPath: Accessor<string>;
  readonly explorerEntries: Accessor<readonly ExplorerEntry[]>;
  readonly previewFile: Accessor<ExplorerPreviewFile | null>;
  readonly gitStatus: Accessor<PayloadOf<'git.status.result'> | null>;
  readonly diffStaged: Accessor<boolean>;
  readonly diffLayout: Accessor<'unified' | 'split'>;
  readonly diffFiles: Accessor<readonly GitDiffFile[]>;
  readonly diffFileDetails: Accessor<Readonly<Record<string, GitDiffFile>>>;
  readonly loadingDiffFiles: Accessor<Readonly<Record<string, boolean>>>;
  readonly failedDiffFiles?: Accessor<Readonly<Record<string, boolean>>>;
  readonly branches: Accessor<readonly string[]>;
  readonly indexVersion: Accessor<string | null>;
  readonly staleWarning: Accessor<boolean>;
  readonly commits: Accessor<readonly GitCommitEntry[]>;
  readonly blameFile: Accessor<string | null>;
  readonly blameLines: Accessor<readonly GitBlameLine[]>;
  readonly terminalId: Accessor<string | null>;
  readonly terminalOutput: Accessor<string>;
  readonly terminalExited: Accessor<boolean>;
  readonly externalApps?: Accessor<readonly ExternalAppEntry[]>;
  readonly defaultExternalAppId?: Accessor<ExternalAppId | null>;
  readonly errorCode: Accessor<string | null>;
  readonly load: () => Promise<void>;
  readonly loadExternalApps?: () => Promise<void>;
  readonly openExternal?: (relPath?: string, appId?: ExternalAppId) => Promise<boolean>;
  readonly importProject: (rootPath: string, name?: string) => Promise<boolean>;
  readonly createProject: (input: PayloadOf<'project.create'>) => Promise<boolean>;
  readonly createProjectWorktree: (
    projectId: string,
  ) => Promise<PayloadOf<'project.worktree.created'>>;
  readonly selectProject: (projectId: string, worktreePath?: string) => Promise<void>;
  readonly selectWorktree: (path: string) => Promise<void>;
  readonly openExplorerDir: (relPath: string) => Promise<void>;
  readonly openExplorerFile: (relPath: string) => Promise<boolean>;
  readonly refreshGit: () => Promise<void>;
  readonly setDiffStaged: (staged: boolean) => Promise<void>;
  readonly setDiffLayout: (layout: 'unified' | 'split') => void;
  readonly loadFileDiff: (filePath: string, oldFilePath?: string) => Promise<GitDiffFile | null>;
  readonly applyHunk: (
    mode:
      | 'stage_hunk'
      | 'unstage_hunk'
      | 'stage_file'
      | 'unstage_file'
      | 'revert_hunk'
      | 'revert_file'
      | 'stage_all'
      | 'unstage_all',
    filePath?: string,
    hunkPatch?: string,
    threadId?: string,
  ) => Promise<void>;
  readonly commit: (message: string) => Promise<boolean>;
  readonly loadBranches: () => Promise<void>;
  readonly checkoutBranch: (branch: string) => Promise<boolean>;
  readonly createBranch: (branch: string) => Promise<boolean>;
  readonly syncGit: (
    action: PayloadOf<'git.sync'>['action'],
    branch?: string,
    expectedRepoPath?: string,
  ) => Promise<boolean>;
  readonly loadLog: (filePath?: string) => Promise<void>;
  readonly loadBlame: (filePath: string) => Promise<void>;
  readonly openTerminal: (cols?: number, rows?: number) => Promise<void>;
  readonly sendTerminalInput: (data: string) => Promise<void>;
  readonly resizeTerminal: (cols: number, rows: number) => Promise<void>;
  readonly closeTerminal: () => Promise<void>;
  readonly dispose: () => void;
}

/**
 * Reactive workspace session managing M4 projects, contained file explorer, Git status/diff/hunk
 * staging/commit/history/blame, and interactive ConPTY/WSL2 terminal output polling.
 */
export function createWorkspaceSession(
  ipc: WorkspaceSessionIpc,
  options: { readonly pollIntervalMs?: number } = {},
): WorkspaceSession {
  const pollIntervalMs = options.pollIntervalMs ?? 50;

  const [projects, setProjects] = createSyncedSignal<readonly ProjectRecord[]>([]);
  const [activeProjectId, setActiveProjectId] = createSyncedSignal<string | null>(null);
  const [activeWorktreePath, setActiveWorktreePath] = createSyncedSignal<string | null>(null);
  const [explorerRelPath, setExplorerRelPath] = createSyncedSignal('');
  const [explorerEntries, setExplorerEntries] = createSyncedSignal<readonly ExplorerEntry[]>([]);
  const [previewFile, setPreviewFile] = createSyncedSignal<ExplorerPreviewFile | null>(null);
  const [gitStatus, setGitStatus] = createSyncedSignal<PayloadOf<'git.status.result'> | null>(null);
  const [diffStaged, setDiffStagedSignal] = createSyncedSignal(false);
  const [diffLayout, setDiffLayout] = createSyncedSignal<'unified' | 'split'>('unified');
  const emptyDict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
  const withDictEntry = <T>(
    prev: Readonly<Record<string, T>>,
    key: string,
    value: T,
  ): Record<string, T> => {
    const next = Object.assign(emptyDict<T>(), prev);
    next[key] = value;
    return next;
  };
  const withoutDictEntry = <T>(
    prev: Readonly<Record<string, T>>,
    key: string,
  ): Record<string, T> => {
    const next = Object.assign(emptyDict<T>(), prev);
    delete next[key];
    return next;
  };

  const [diffFiles, setDiffFiles] = createSyncedSignal<readonly GitDiffFile[]>([]);
  const [diffFileDetails, setDiffFileDetails] = createSyncedSignal<
    Readonly<Record<string, GitDiffFile>>
  >(emptyDict<GitDiffFile>());
  const [loadingDiffFiles, setLoadingDiffFiles] = createSyncedSignal<
    Readonly<Record<string, boolean>>
  >(emptyDict<boolean>());
  const [failedDiffFiles, setFailedDiffFiles] = createSyncedSignal<
    Readonly<Record<string, boolean>>
  >(emptyDict<boolean>());
  const [branches, setBranches] = createSyncedSignal<readonly string[]>([]);
  const [indexVersion, setIndexVersion] = createSyncedSignal<string | null>(null);
  const [staleWarning, setStaleWarning] = createSyncedSignal(false);
  const [commits, setCommits] = createSyncedSignal<readonly GitCommitEntry[]>([]);
  const [blameFile, setBlameFile] = createSyncedSignal<string | null>(null);
  const [blameLines, setBlameLines] = createSyncedSignal<readonly GitBlameLine[]>([]);
  const [terminalId, setTerminalId] = createSyncedSignal<string | null>(null);
  const [terminalOutput, setTerminalOutput] = createSyncedSignal('');
  const [terminalExited, setTerminalExited] = createSyncedSignal(false);
  const [externalApps, setExternalApps] = createSyncedSignal<readonly ExternalAppEntry[]>([]);
  const [defaultExternalAppId, setDefaultExternalAppId] = createSyncedSignal<ExternalAppId | null>(
    null,
  );
  const [errorCode, setErrorCode] = createSyncedSignal<string | null>(null);
  let externalAppsLoaded = false;

  let disposed = false;
  let terminalCursor = 0;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollBusy = false;
  let worktreeRequest = 0;
  let previewRequest = 0;
  const isCurrentWorktreeRequest = (request: number): boolean =>
    !disposed && request === worktreeRequest;

  const activeDistro = (): string | undefined => {
    const pid = activeProjectId();
    const proj = projects().find((p) => p.projectId === pid);
    return proj?.distro ?? undefined;
  };

  const captureError = (err: unknown): void => {
    if (err instanceof AppearanceIpcError) {
      setErrorCode(err.code);
      return;
    }
    setErrorCode('worker_failed');
  };

  const stopTerminalPolling = (): void => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const pollTerminalOnce = async (): Promise<void> => {
    const id = terminalId();
    if (disposed || !id || pollBusy) return;
    pollBusy = true;
    try {
      const out = await ipc.readTerminal(id, terminalCursor);
      if (disposed || terminalId() !== id) return;
      if (out.data.length > 0) {
        setTerminalOutput((prev) => `${prev}${out.data}`);
      }
      terminalCursor = out.nextByte;
      if (out.exited) {
        setTerminalExited(true);
        stopTerminalPolling();
      }
    } catch {
      // Ignore transient poll failure.
    } finally {
      pollBusy = false;
    }
  };

  const startTerminalPolling = (): void => {
    stopTerminalPolling();
    pollTimer = setInterval(() => {
      void pollTerminalOnce();
    }, pollIntervalMs);
  };

  const refreshWorktree = async (
    rootPath: string,
    project: ProjectRecord,
    request: number,
  ): Promise<boolean> => {
    const distro = project.distro ?? undefined;
    const [expRes, statusRes, diffRes, logRes] = await Promise.all([
      ipc.listExplorer(rootPath, ''),
      ipc.getGitStatus(rootPath, distro).catch(() => null),
      ipc
        .getGitDiff({ repoPath: rootPath, staged: diffStaged(), summaryOnly: true, distro })
        .catch(() => null),
      ipc.getGitLog({ repoPath: rootPath, limit: 50, distro }).catch(() => null),
    ]);
    if (!isCurrentWorktreeRequest(request)) return false;
    setActiveProjectId(project.projectId);
    setActiveWorktreePath(rootPath);
    setExplorerRelPath('');
    setExplorerEntries(expRes.entries);
    previewRequest += 1;
    setPreviewFile(null);
    setGitStatus(statusRes);
    setDiffFiles(diffRes?.files ?? []);
    setDiffFileDetails(emptyDict<GitDiffFile>());
    setLoadingDiffFiles(emptyDict<boolean>());
    setFailedDiffFiles(emptyDict<boolean>());
    setIndexVersion(diffRes?.indexVersion ?? statusRes?.indexVersion ?? null);
    setStaleWarning(false);
    setCommits(logRes?.commits ?? []);
    setBlameFile(null);
    setBlameLines([]);

    return true;
  };

  const refreshGit = async (): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath) return;
    const distro = activeDistro();
    try {
      setErrorCode(null);
      const [statusRes, diffRes, logRes] = await Promise.all([
        ipc.getGitStatus(repoPath, distro),
        ipc.getGitDiff({ repoPath, staged: diffStaged(), summaryOnly: true, distro }),
        ipc.getGitLog({ repoPath, limit: 50, distro }),
      ]);
      if (disposed || repoPath !== activeWorktreePath()) return;
      setGitStatus(statusRes);
      setDiffFiles(diffRes.files);
      setDiffFileDetails(emptyDict<GitDiffFile>());
      setLoadingDiffFiles(emptyDict<boolean>());
      setFailedDiffFiles(emptyDict<boolean>());
      setIndexVersion(diffRes.indexVersion);
      setCommits(logRes.commits);
    } catch (err) {
      captureError(err);
    }
  };

  const load = async (): Promise<void> => {
    const request = ++worktreeRequest;
    try {
      setErrorCode(null);
      const res = await ipc.listProjects();
      if (!isCurrentWorktreeRequest(request)) return;
      setProjects(res.projects);
      const initial =
        res.projects.find((p) => p.projectId === res.activeProjectId) ?? res.projects[0];
      if (initial) {
        await refreshWorktree(initial.rootPath, initial, request);
      }
    } catch (err) {
      if (isCurrentWorktreeRequest(request)) captureError(err);
    }
  };

  const updateProjectCatalog = async (
    operation: () => Promise<PayloadOf<'project.list.result'>>,
  ): Promise<boolean> => {
    const request = ++worktreeRequest;
    try {
      setErrorCode(null);
      const res = await operation();
      if (disposed) return false;
      if (!isCurrentWorktreeRequest(request)) {
        // A superseded write may have saved projects; retain new entries without replacing newer data.
        setProjects((current) => {
          const known = new Set(current.map((project) => project.projectId));
          const added = res.projects.filter((project) => !known.has(project.projectId));
          return added.length > 0 ? [...current, ...added] : current;
        });
        return false;
      }
      setProjects(res.projects);
      const target = res.projects.find((p) => p.projectId === res.activeProjectId);
      if (!target) throw new AppearanceIpcError('not_found');
      return await refreshWorktree(target.rootPath, target, request);
    } catch (err) {
      if (isCurrentWorktreeRequest(request)) captureError(err);
      return false;
    }
  };

  const importProject = async (rootPath: string, name?: string): Promise<boolean> => {
    const clean = rootPath.trim();
    if (!clean) return false;
    return updateProjectCatalog(() => ipc.importProject(clean, name?.trim() || undefined));
  };

  const createProject = (input: PayloadOf<'project.create'>): Promise<boolean> =>
    updateProjectCatalog(() => {
      if (!ipc.createProject) throw new AppearanceIpcError('unavailable');
      return ipc.createProject(input);
    });

  const createProjectWorktree = async (projectId: string) => {
    if (!ipc.createProjectWorktree) throw new AppearanceIpcError('unavailable');
    return ipc.createProjectWorktree(projectId);
  };

  const selectProject = async (projectId: string, worktreePath?: string): Promise<void> => {
    const target = projects().find((p) => p.projectId === projectId);
    if (!target) return;
    const request = ++worktreeRequest;
    try {
      setErrorCode(null);
      await refreshWorktree(worktreePath ?? target.rootPath, target, request);
    } catch (err) {
      if (isCurrentWorktreeRequest(request)) captureError(err);
    }
  };

  const selectWorktree = async (path: string): Promise<void> => {
    const projectId = activeProjectId();
    if (projectId) await selectProject(projectId, path);
  };

  const openExplorerDir = async (relPath: string): Promise<void> => {
    const rootPath = activeWorktreePath();
    if (!rootPath) return;
    try {
      setErrorCode(null);
      const res = await ipc.listExplorer(rootPath, relPath);
      if (disposed) return;
      setExplorerRelPath(res.relPath);
      setExplorerEntries(res.entries);
    } catch (err) {
      captureError(err);
    }
  };

  const openExplorerFile = async (relPath: string): Promise<boolean> => {
    const rootPath = activeWorktreePath();
    if (!rootPath) return false;
    const req = ++previewRequest;
    try {
      setErrorCode(null);
      const res = await ipc.readExplorerFile(rootPath, relPath);
      if (disposed || req !== previewRequest || rootPath !== activeWorktreePath()) return false;
      setPreviewFile({
        relPath: res.relPath,
        isBinary: res.isBinary,
        truncated: res.truncated,
        content: res.content,
      });
      return true;
    } catch (err) {
      if (!disposed && req === previewRequest && rootPath === activeWorktreePath()) {
        captureError(err);
      }
      return false;
    }
  };

  const setDiffStaged = async (staged: boolean): Promise<void> => {
    setDiffStagedSignal(staged);
    await refreshGit();
  };

  const loadFileDiff = async (
    filePath: string,
    oldFilePath?: string,
  ): Promise<GitDiffFile | null> => {
    const details = diffFileDetails();
    if (Object.hasOwn(details, filePath)) {
      const existing = details[filePath];
      if (existing) return existing;
    }
    const summaryEntry = diffFiles().find((f) => f.newPath === filePath);
    if (summaryEntry && summaryEntry.hunks.length > 0) {
      setDiffFileDetails((prev) => withDictEntry(prev, filePath, summaryEntry));
      return summaryEntry;
    }
    const repoPath = activeWorktreePath();
    if (!repoPath) return null;
    const staged = diffStaged();
    const distro = activeDistro();
    const resolvedOldPath =
      oldFilePath ??
      (summaryEntry && summaryEntry.oldPath !== summaryEntry.newPath
        ? summaryEntry.oldPath
        : undefined);
    setFailedDiffFiles((prev) => withoutDictEntry(prev, filePath));
    setLoadingDiffFiles((prev) => withDictEntry(prev, filePath, true));
    try {
      const res = await ipc.getGitDiff({
        repoPath,
        staged,
        filePath,
        ...(resolvedOldPath ? { oldFilePath: resolvedOldPath } : {}),
        distro,
      });
      if (disposed || repoPath !== activeWorktreePath() || staged !== diffStaged()) {
        return null;
      }
      const match = res.files.find((f) => f.newPath === filePath) ?? res.files[0] ?? null;
      if (match) {
        setDiffFileDetails((prev) => withDictEntry(prev, filePath, match));
      } else {
        setFailedDiffFiles((prev) => withDictEntry(prev, filePath, true));
      }
      return match;
    } catch (err) {
      if (!disposed && repoPath === activeWorktreePath() && staged === diffStaged()) {
        setFailedDiffFiles((prev) => withDictEntry(prev, filePath, true));
      }
      captureError(err);
      return null;
    } finally {
      if (!disposed) {
        setLoadingDiffFiles((prev) => withoutDictEntry(prev, filePath));
      }
    }
  };

  const applyHunk = async (
    mode:
      | 'stage_hunk'
      | 'unstage_hunk'
      | 'stage_file'
      | 'unstage_file'
      | 'revert_hunk'
      | 'revert_file'
      | 'stage_all'
      | 'unstage_all',
    filePath?: string,
    hunkPatch?: string,
    threadId?: string,
  ): Promise<void> => {
    const repoPath = activeWorktreePath();
    const expectedIndexVersion = indexVersion();
    if (!repoPath || !expectedIndexVersion) return;
    try {
      setErrorCode(null);
      const res = await ipc.applyGitHunk({
        repoPath,
        mode,
        ...(filePath !== undefined ? { filePath } : {}),
        ...(hunkPatch !== undefined ? { hunkPatch } : {}),
        expectedIndexVersion,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
        ...(threadId ? { threadId } : {}),
      });
      if (disposed) return;
      if (res.stale) {
        setStaleWarning(true);
        setIndexVersion(res.indexVersion);

        return;
      }
      setStaleWarning(false);
      await refreshGit();
    } catch (err) {
      captureError(err);
    }
  };

  const loadBranches = async (): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath || !ipc.getGitBranches) return;
    try {
      const res = await ipc.getGitBranches({
        repoPath,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed || repoPath !== activeWorktreePath()) return;
      setBranches(res.branches);
    } catch (err) {
      captureError(err);
    }
  };

  const runBranchAction = async (
    action: 'checkout' | 'create',
    branch: string,
  ): Promise<boolean> => {
    const repoPath = activeWorktreePath();
    const trimmed = branch.trim();
    if (!repoPath || !trimmed || !ipc.gitBranchAction) return false;
    try {
      setErrorCode(null);
      const res = await ipc.gitBranchAction({
        repoPath,
        action,
        branch: trimmed,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return false;
      await Promise.all([refreshGit(), loadBranches()]);
      return res.applied;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const checkoutBranch = (branch: string): Promise<boolean> => runBranchAction('checkout', branch);
  const createBranch = (branch: string): Promise<boolean> => runBranchAction('create', branch);

  const syncGit = async (
    action: PayloadOf<'git.sync'>['action'],
    branch?: string,
    expectedRepoPath?: string,
  ): Promise<boolean> => {
    const repoPath = activeWorktreePath();
    if (!repoPath || !ipc.gitSync) return false;
    if (expectedRepoPath !== undefined && repoPath !== expectedRepoPath) return false;
    try {
      setErrorCode(null);
      const res = await ipc.gitSync({
        repoPath,
        action,
        ...(branch ? { branch } : {}),
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return false;
      await refreshGit();
      return res.applied;
    } catch (err) {
      captureError(err);
      const savedError = errorCode();
      if (action === 'stash_pop' || action === 'pull' || action === 'pull_origin') {
        await refreshGit();
        if (!disposed && savedError) setErrorCode(savedError);
      }
      return false;
    }
  };

  const commit = async (message: string): Promise<boolean> => {
    const repoPath = activeWorktreePath();
    const expectedIndexVersion = indexVersion();
    const trimmed = message.trim();
    if (!repoPath || !expectedIndexVersion || !trimmed) return false;
    try {
      setErrorCode(null);
      const res = await ipc.commitGit({
        repoPath,
        message: trimmed,
        expectedIndexVersion,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return false;
      if (res.stale) {
        setStaleWarning(true);
        setIndexVersion(res.indexVersion);

        return false;
      }
      setStaleWarning(false);
      await refreshGit();
      return res.applied;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  // Each loadLog call takes a generation; a reply is applied only while it is still the newest call
  // and the project / worktree it was requested for is still selected.
  let logRequest = 0;
  const loadLog = async (filePath?: string): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath) return;
    const projectId = activeProjectId();
    const request = ++logRequest;
    const isCurrentLogRequest = (): boolean =>
      !disposed &&
      request === logRequest &&
      repoPath === activeWorktreePath() &&
      projectId === activeProjectId();
    try {
      setErrorCode(null);
      const res = await ipc.getGitLog({
        repoPath,
        limit: 50,
        ...(filePath ? { filePath } : {}),
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (isCurrentLogRequest()) {
        setCommits(res.commits);
      }
    } catch (err) {
      if (isCurrentLogRequest()) captureError(err);
    }
  };

  const loadBlame = async (filePath: string): Promise<void> => {
    const repoPath = activeWorktreePath();
    if (!repoPath) return;
    try {
      setErrorCode(null);
      const res = await ipc.getGitBlame({
        repoPath,
        filePath,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (!disposed) {
        setBlameFile(res.filePath);
        setBlameLines(res.lines);
      }
    } catch (err) {
      captureError(err);
    }
  };

  const openTerminal = async (cols = 100, rows = 28): Promise<void> => {
    const worktreeRoot = activeWorktreePath();
    if (!worktreeRoot) return;
    try {
      setErrorCode(null);
      const existing = terminalId();
      if (existing) {
        await ipc.closeTerminal(existing).catch(() => undefined);
      }
      const opened = await ipc.openTerminal({
        worktreeRoot,
        cols,
        rows,
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (disposed) return;
      terminalCursor = 0;
      setTerminalId(opened.terminalId);
      setTerminalOutput('');
      setTerminalExited(false);

      startTerminalPolling();
      await pollTerminalOnce();
    } catch (err) {
      captureError(err);
    }
  };

  const sendTerminalInput = async (data: string): Promise<void> => {
    const id = terminalId();
    if (!id || !data) return;
    try {
      setErrorCode(null);
      await ipc.writeTerminal(id, data);
      await pollTerminalOnce();
    } catch (err) {
      captureError(err);
    }
  };

  const resizeTerminal = async (cols: number, rows: number): Promise<void> => {
    const id = terminalId();
    if (!id) return;
    try {
      await ipc.resizeTerminal(id, cols, rows);
    } catch (err) {
      captureError(err);
    }
  };

  const closeTerminal = async (): Promise<void> => {
    const id = terminalId();
    stopTerminalPolling();
    if (!id) return;
    try {
      await ipc.closeTerminal(id);
    } catch {
      // Ignore already-closed terminal.
    } finally {
      if (!disposed) {
        setTerminalId(null);
        setTerminalExited(false);
      }
    }
  };

  const loadExternalApps = async (): Promise<void> => {
    if (externalAppsLoaded || !ipc.listExternalApps) return;
    externalAppsLoaded = true;
    try {
      const res = await ipc.listExternalApps();
      if (!disposed) {
        setExternalApps(res.apps);
        setDefaultExternalAppId(res.defaultAppId);
      }
    } catch {
      externalAppsLoaded = false;
    }
  };

  const openExternal = async (relPath?: string, appId?: ExternalAppId): Promise<boolean> => {
    const worktreeRoot = activeWorktreePath();
    if (!worktreeRoot || !ipc.openExternal) return false;
    try {
      setErrorCode(null);
      const res = await ipc.openExternal({
        worktreeRoot,
        ...(relPath ? { relPath } : {}),
        ...(appId ? { appId } : {}),
        ...(activeDistro() ? { distro: activeDistro() } : {}),
      });
      if (!disposed && res.opened && res.appId) {
        const picked = externalApps().find((a) => a.id === res.appId);
        if (picked?.category === 'ide') {
          setDefaultExternalAppId(res.appId);
        }
      }
      return res.opened;
    } catch (err) {
      captureError(err);
      return false;
    }
  };

  const dispose = (): void => {
    disposed = true;
    stopTerminalPolling();
  };

  return {
    projects,
    activeProjectId,
    activeWorktreePath,
    explorerRelPath,
    explorerEntries,
    previewFile,
    gitStatus,
    diffStaged,
    diffLayout,
    diffFiles,
    diffFileDetails,
    loadingDiffFiles,
    failedDiffFiles,
    branches,
    indexVersion,
    staleWarning,
    commits,
    blameFile,
    blameLines,
    terminalId,
    terminalOutput,
    terminalExited,
    externalApps,
    defaultExternalAppId,
    errorCode,
    load,
    loadExternalApps,
    openExternal,
    importProject,
    createProject,
    createProjectWorktree,
    selectProject,
    selectWorktree,
    openExplorerDir,
    openExplorerFile,
    refreshGit,
    setDiffStaged,
    setDiffLayout,
    loadFileDiff,
    applyHunk,
    commit,
    loadBranches,
    checkoutBranch,
    createBranch,
    syncGit,
    loadLog,
    loadBlame,
    openTerminal,
    sendTerminalInput,
    resizeTerminal,
    closeTerminal,
    dispose,
  };
}
