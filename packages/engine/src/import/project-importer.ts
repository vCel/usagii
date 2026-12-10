import type { Database } from 'bun:sqlite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { projectRecordSchema } from '@usagii/shared';
import { createProjectStore } from '../db/project-store';
import { createTurnStore } from '../db/turn-store';
import { classifyPath } from '../wsl/paths';

/**
 * @primitive ProjectImporter
 * @invariants
 * - One-shot idempotent importer migrating existing `~/.claude` and `~/.codex` projects and
 *   conversation threads into `bun:sqlite` WAL (`project`, `thread`, `turn`, `event_log`).
 * - Uses deterministic `projectId` and `commandId` (`<= 64` chars) so repeated runs never create
 *   duplicate projects, threads, or turns.
 * - Strictly ignores credential, auth, secret, and token files (`.credentials.json`, `auth.json`,
 *   `*secret*`, `*token*`, `.env*`).
 * @consumers `WorkspaceService`, `SkillsImportService` (`projects.importExternal`), onboarding / profile migration
 */

export interface ProjectImportOptions {
  readonly db: Database;
  readonly principalId: string;
  readonly claudeDir?: string;
  readonly codexDir?: string;
  readonly now?: () => number;
}

export interface ProjectImportSummary {
  readonly projectsImported: number;
  readonly threadsImported: number;
  readonly turnsImported: number;
  readonly skippedDuplicates: number;
}

interface ParsedTurn {
  readonly externalId: string;
  readonly prompt: string;
  readonly assistantText?: string;
}

interface ParsedSession {
  readonly source: 'claude' | 'codex';
  readonly sessionId: string;
  readonly projectPath: string;
  readonly title: string;
  readonly turns: readonly ParsedTurn[];
}

const FORBIDDEN_CREDENTIAL_FILE_RE = /(?:credentials|auth\.json|secret|token|\.env)/i;
const MAX_JSONL_BYTES = 4 * 1024 * 1024;

function sha256Hex(input: string): string {
  return new Bun.CryptoHasher('sha256').update(input).digest('hex');
}

function clampPrompt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Imported session';
  return trimmed.slice(0, 4096);
}

function clampTitle(raw: string): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim();
  if (!trimmed) return 'Imported Session';
  return trimmed.slice(0, 128);
}

function isValidProjectPath(candidate: string): boolean {
  if (!candidate || candidate.length > 1024) return false;
  if (candidate.includes('\0') || candidate.includes('\r') || candidate.includes('\n')) {
    return false;
  }
  return isAbsolute(candidate) || /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('\\\\');
}

function collectJsonlFiles(rootDir: string, maxDepth = 4): string[] {
  if (!existsSync(rootDir)) return [];
  const out: string[] = [];
  const visit = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(full, depth + 1);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        if (FORBIDDEN_CREDENTIAL_FILE_RE.test(entry.name)) {
          continue;
        }
        out.push(full);
      }
    }
  };
  visit(rootDir, 0);
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block === 'string') {
      parts.push(block);
    } else if (
      typeof block === 'object' &&
      block !== null &&
      'text' in block &&
      typeof (block as { text: unknown }).text === 'string'
    ) {
      parts.push((block as { text: string }).text);
    }
  }
  return parts.join('\n').trim();
}

function parseJsonlSession(filePath: string, source: 'claude' | 'codex'): ParsedSession | null {
  try {
    const st = statSync(filePath);
    if (st.size === 0 || st.size > MAX_JSONL_BYTES) return null;
    const raw = readFileSync(filePath, 'utf8');
    let projectPath = '';
    let sessionId = basename(filePath, '.jsonl');
    const turns: ParsedTurn[] = [];
    let pendingPrompt = '';
    let turnIndex = 0;

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        continue;
      }

      const payload =
        typeof obj.payload === 'object' && obj.payload !== null
          ? (obj.payload as Record<string, unknown>)
          : undefined;

      if (!projectPath) {
        const cwd =
          typeof obj.cwd === 'string'
            ? obj.cwd
            : typeof obj.projectPath === 'string'
              ? obj.projectPath
              : typeof payload?.cwd === 'string'
                ? payload.cwd
                : '';
        if (cwd && isValidProjectPath(cwd)) projectPath = cwd;
      }
      if (typeof obj.sessionId === 'string' && obj.sessionId) {
        sessionId = obj.sessionId;
      } else if (obj.type === 'session_meta' && typeof payload?.id === 'string' && payload.id) {
        sessionId = payload.id;
      }

      const role =
        typeof obj.role === 'string'
          ? obj.role
          : typeof payload?.role === 'string'
            ? payload.role
            : typeof (obj.message as Record<string, unknown> | undefined)?.role === 'string'
              ? ((obj.message as Record<string, unknown>).role as string)
              : typeof obj.type === 'string'
                ? obj.type
                : '';
      const rawText =
        extractTextContent(obj.content) ||
        extractTextContent(payload?.content) ||
        extractTextContent((obj.message as Record<string, unknown> | undefined)?.content) ||
        (typeof obj.prompt === 'string' ? obj.prompt : '') ||
        (typeof obj.display === 'string' ? obj.display : '');

      if (!rawText.trim()) continue;
      if (role === 'user' || role === 'human') {
        if (pendingPrompt) {
          turns.push({
            externalId: `${sessionId}:${turnIndex++}`,
            prompt: clampPrompt(pendingPrompt),
          });
        }
        pendingPrompt = rawText;
      } else if (role === 'assistant') {
        if (pendingPrompt) {
          turns.push({
            externalId: `${sessionId}:${turnIndex++}`,
            prompt: clampPrompt(pendingPrompt),
            assistantText: rawText.trim(),
          });
          pendingPrompt = '';
        }
      }
    }

    if (pendingPrompt) {
      turns.push({ externalId: `${sessionId}:${turnIndex++}`, prompt: clampPrompt(pendingPrompt) });
    }
    if (!projectPath || turns.length === 0) return null;

    return {
      source,
      sessionId,
      projectPath,
      title: clampTitle(turns[0]?.prompt ?? sessionId),
      turns,
    };
  } catch {
    return null;
  }
}

function inferEnvKind(rootPath: string): { envKind: 'windows' | 'wsl'; distro: string | null } {
  try {
    const classified = classifyPath(rootPath);
    if (classified.kind === 'wsl') {
      return { envKind: 'wsl', distro: classified.distro };
    }
  } catch {
    // Fall through to windows default.
  }
  return { envKind: 'windows', distro: null };
}

function clampUtf8(input: string, maxBytes: number): string {
  let bytes = 0;
  let out = '';
  for (const char of input) {
    bytes += Buffer.byteLength(char, 'utf8');
    if (bytes > maxBytes) break;
    out += char;
  }
  return out;
}

/**
 * Imports existing `~/.claude` and `~/.codex` projects & conversation threads into `bun:sqlite`
 * WAL idempotently, skipping credential/token files.
 */
export async function importExternalProjects(
  options: ProjectImportOptions,
): Promise<ProjectImportSummary> {
  const now = options.now ?? (() => Date.now());
  const home = homedir();
  const claudeDir = options.claudeDir ?? join(home, '.claude');
  const codexDir = options.codexDir ?? join(home, '.codex');

  const sessions: ParsedSession[] = [];
  for (const file of collectJsonlFiles(join(claudeDir, 'projects'))) {
    const parsed = parseJsonlSession(file, 'claude');
    if (parsed) sessions.push(parsed);
  }
  for (const file of collectJsonlFiles(join(codexDir, 'sessions'))) {
    const parsed = parseJsonlSession(file, 'codex');
    if (parsed) sessions.push(parsed);
  }

  const projectStore = createProjectStore(options.db, now);
  const turnStore = createTurnStore(options.db, now);

  let projectsImported = 0;
  let threadsImported = 0;
  let turnsImported = 0;
  let skippedDuplicates = 0;
  const seenProjects = new Set<string>();

  for (const session of sessions) {
    const projectId = `proj-${sha256Hex(session.projectPath).slice(0, 16)}`;
    if (!seenProjects.has(projectId)) {
      const existing = projectStore.getProject({ projectId });
      if (!existing) {
        const { envKind, distro } = inferEnvKind(session.projectPath);
        const rawName = basename(session.projectPath.replace(/[\\/]+$/, '')) || 'Project';
        const displayName = clampUtf8(rawName, 128) || 'Project';
        const candidate = {
          projectId,
          name: displayName,
          rootPath: session.projectPath,
          envKind,
          distro: distro ? distro.slice(0, 64) : null,
          defaultBranch: 'main',
        };
        if (projectRecordSchema.safeParse({ ...candidate, createdAt: 0, updatedAt: 0 }).success) {
          projectStore.upsertProject(candidate);
          projectsImported += 1;
        }
      }
      seenProjects.add(projectId);
    }

    const threadCmdId = `imp-${session.source}-${sha256Hex(session.sessionId).slice(0, 24)}`;
    const existingReceipt = options.db
      .query<{ c: number }, [string, string]>(
        'SELECT count(*) AS c FROM command_receipt WHERE principal_id = ?1 AND cmd_id = ?2',
      )
      .get(options.principalId, threadCmdId);

    const { threadId } = await turnStore.createThread({
      principalId: options.principalId,
      title: session.title,
      commandId: threadCmdId,
    });
    if ((existingReceipt?.c ?? 0) === 0) {
      threadsImported += 1;
    } else {
      skippedDuplicates += 1;
    }

    for (const turn of session.turns) {
      const turnHash = sha256Hex(`${session.source}:${turn.externalId}`).slice(0, 24);
      const turnCmdId = `imp-t-${turnHash}`;
      const finishCmdId = `imp-f-${turnHash}`;
      // Gate idempotency on the finish receipt so a crash between startTurn and finishTurn
      // resumes and completes the turn on retry instead of leaving it permanently open.
      const finishReceiptExists = options.db
        .query<{ c: number }, [string, string]>(
          'SELECT count(*) AS c FROM command_receipt WHERE principal_id = ?1 AND cmd_id = ?2',
        )
        .get(options.principalId, finishCmdId);

      if ((finishReceiptExists?.c ?? 0) > 0) {
        skippedDuplicates += 1;
        continue;
      }

      const { turnId } = await turnStore.startTurn({
        principalId: options.principalId,
        threadId,
        commandId: turnCmdId,
        prompt: turn.prompt,
        presetId: 'builder',
        route: 'acp',
        harnessId: session.source === 'claude' ? 'claude-code' : 'codex',
      });
      if (turn.assistantText) {
        await turnStore.appendText({
          principalId: options.principalId,
          threadId,
          turnId,
          commandId: `imp-x-${turnHash}`,
          startByte: 0,
          text: turn.assistantText,
        });
      }
      await turnStore.finishTurn({
        principalId: options.principalId,
        threadId,
        turnId,
        commandId: finishCmdId,
        status: 'completed',
        needsReview: false,
        reason: 'completed',
        usage: null,
      });
      turnsImported += 1;
    }
  }

  return { projectsImported, threadsImported, turnsImported, skippedDuplicates };
}
