import type { Database } from 'bun:sqlite';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import {
  MAX_LISTED_SKILLS,
  MAX_SKILL_SOURCES,
  type Message,
  PROTOCOL_VERSION,
  type ProjectsImportExternalResponse,
  type SkillSummary,
} from '@usagii/shared';
import { importExternalProjects } from '../import/project-importer';
import { type AggregatedSkill, aggregateSkills } from '../skills/skill-aggregator';

/** Inbound frame types routed to {@link SkillsImportService} by `EnginePipeServer`. */
export const SKILLS_IMPORT_INBOUND_TYPES = new Set<string>([
  'skills.list',
  'projects.importExternal',
]);

export type SkillsImportInboundMessage = Extract<
  Message,
  { readonly type: 'skills.list' | 'projects.importExternal' }
>;

export interface SkillsImportServiceOptions {
  /** Principal that owns imported threads (same one `DurableChatService` uses). */
  readonly principalId: string;
  /** Opens a short-lived connection to the migrated profile DB; the service closes it after each import. */
  readonly openImportDb: () => Database;
  /** Home directory for user skill roots and the default `~/.claude` / `~/.codex` import roots. */
  readonly userHomeDir?: string;
  /** Test seams; default to the real engine modules. */
  readonly aggregate?: typeof aggregateSkills;
  readonly importProjects?: typeof importExternalProjects;
  readonly now?: () => number;
}

const MAX_NAME = 128;
const MAX_DESCRIPTION = 1024;
const MAX_PATH = 1024;
const CONTROL_CHARS_RE = /[\0\r\n]/;

function isAbsoluteHostPath(candidate: string): boolean {
  return isAbsolute(candidate) || /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('\\\\');
}

function isWirePath(candidate: string): boolean {
  return candidate.length > 0 && candidate.length <= MAX_PATH && !CONTROL_CHARS_RE.test(candidate);
}

/** Truncates a string to at most `maxUnits` UTF-16 code units without splitting a surrogate pair. */
function truncateUnicodeSafe(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  let end = maxUnits;
  if (end > 0) {
    const code = value.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) {
      end -= 1;
    }
  }
  return value.slice(0, end);
}

/** Clamps an aggregated skill to the wire contract; returns null when its primary path cannot be sent. */
export function toSkillSummary(skill: AggregatedSkill): SkillSummary | null {
  if (!isWirePath(skill.primaryPath)) return null;
  const sources = skill.sources
    .filter((source) => isWirePath(source.path))
    .slice(0, MAX_SKILL_SOURCES)
    .map((source) => ({ path: source.path, scope: source.scope, origin: source.origin }));
  if (sources.length === 0) return null;
  const name = truncateUnicodeSafe(skill.name.replace(/\s+/g, ' ').trim(), MAX_NAME) || 'skill';
  return {
    contentHash: skill.contentHash,
    name,
    description: truncateUnicodeSafe(skill.description, MAX_DESCRIPTION),
    primaryPath: skill.primaryPath,
    badge: skill.badge,
    harnessOrigins: [...new Set(skill.harnessOrigins)],
    sources,
  };
}

function errorReply(id: string, code: string, message: string): Message {
  return { v: PROTOCOL_VERSION, id, type: 'error', payload: { code, message } };
}

/**
 * @primitive SkillsImportService
 * @invariants
 * - Handles `skills.list` by calling `aggregateSkills` (worktree + user roots, SHA-256 dedup) and maps each
 *   skill to the `SkillSummary` wire shape: no skill bodies, name/description clamped, at most
 *   `MAX_SKILL_SOURCES` sources, at most `MAX_LISTED_SKILLS` entries with `truncated` set beyond that.
 * - Rejects a relative or control-character `worktreeRoot` with an `invalid_path` error frame (never throws
 *   paths back to the webview).
 * - Handles `projects.importExternal` by calling `importExternalProjects` against the default
 *   `~/.claude` / `~/.codex` roots only; the request carries no paths.
 * - Concurrent imports share one in-flight run; each run opens and closes its own profile DB connection.
 * @consumers `EnginePipeServer` (`skills.list`, `projects.importExternal`), `main.ts`, future Settings → Skills
 *   view, onboarding import step and `$skill` autocomplete index
 */
export class SkillsImportService {
  private readonly options: SkillsImportServiceOptions;
  private inFlightImport: Promise<ProjectsImportExternalResponse> | null = null;

  constructor(options: SkillsImportServiceOptions) {
    this.options = options;
  }

  async handleCommand(msg: SkillsImportInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'skills.list': {
        const { worktreeRoot } = msg.payload;
        if (worktreeRoot !== undefined && !isAbsoluteHostPath(worktreeRoot)) {
          return errorReply(msg.id, 'invalid_path', 'worktreeRoot must be an absolute path.');
        }
        const aggregate = this.options.aggregate ?? aggregateSkills;
        const all = aggregate({ worktreeRoot, userHomeDir: this.options.userHomeDir });
        const skills: SkillSummary[] = [];
        let truncated = false;
        for (const skill of all) {
          const summary = toSkillSummary(skill);
          if (!summary) continue;
          if (skills.length >= MAX_LISTED_SKILLS) {
            truncated = true;
            break;
          }
          skills.push(summary);
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'skills.list.result',
          payload: { skills, truncated },
        };
      }

      case 'projects.importExternal': {
        const summary = await this.runImport();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'projects.importExternal.result',
          payload: summary,
        };
      }
    }
  }

  private runImport(): Promise<ProjectsImportExternalResponse> {
    if (this.inFlightImport) return this.inFlightImport;
    const run = (async () => {
      const db = this.options.openImportDb();
      try {
        const home = this.options.userHomeDir ?? homedir();
        const importProjects = this.options.importProjects ?? importExternalProjects;
        const result = await importProjects({
          db,
          principalId: this.options.principalId,
          claudeDir: join(home, '.claude'),
          codexDir: join(home, '.codex'),
          now: this.options.now,
        });
        return {
          projectsImported: result.projectsImported,
          threadsImported: result.threadsImported,
          turnsImported: result.turnsImported,
          skippedDuplicates: result.skippedDuplicates,
        };
      } finally {
        db.close();
      }
    })();
    this.inFlightImport = run;
    const clear = (): void => {
      if (this.inFlightImport === run) this.inFlightImport = null;
    };
    run.then(clear, clear);
    return run;
  }
}
