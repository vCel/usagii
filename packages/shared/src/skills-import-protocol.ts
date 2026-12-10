import { z } from 'zod';

const PROTOCOL_VERSION = 1 as const;
const SHA256_RE = /^[0-9a-f]{64}$/;

const msgId = z.string().min(1).max(64);
const pathText = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => !/[\0\r\n]/.test(value), 'path must not contain control characters');
const count = z.int().nonnegative();

function envelope<T extends string, P extends z.ZodType>(type: T, payload: P) {
  return z.strictObject({
    v: z.literal(PROTOCOL_VERSION),
    id: msgId,
    type: z.literal(type),
    payload,
  });
}

/** Max skills returned by one `skills.list.result`; the engine sets `truncated` beyond this. */
export const MAX_LISTED_SKILLS = 2048;
/** Max source locations kept per deduplicated skill on the wire. */
export const MAX_SKILL_SOURCES = 32;

/** Harness family a skill root belongs to (mirrors `SkillHarnessOrigin` in the engine aggregator). */
export const skillHarnessOriginSchema = z.enum([
  'shared',
  'usagii',
  'claude',
  'codex',
  'opencode',
  'cursor',
]);
export type SkillHarnessOrigin = z.infer<typeof skillHarnessOriginSchema>;

export const skillSourceSchema = z.strictObject({
  path: pathText,
  scope: z.enum(['worktree', 'user']),
  origin: skillHarnessOriginSchema,
});
export type SkillSource = z.infer<typeof skillSourceSchema>;

/**
 * One deduplicated `SKILL.md` as listed to the UI. The skill body is deliberately not on the wire:
 * listing stays cheap and the `$skill` index reads content engine-side.
 */
export const skillSummarySchema = z.strictObject({
  contentHash: z.string().regex(SHA256_RE),
  name: z.string().min(1).max(128),
  description: z.string().max(1024),
  primaryPath: pathText,
  badge: z.enum(['Shared', 'Local']),
  harnessOrigins: z.array(skillHarnessOriginSchema).min(1).max(6),
  sources: z.array(skillSourceSchema).min(1).max(MAX_SKILL_SOURCES),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;

export const skillsListRequestSchema = z.strictObject({
  /** Absolute worktree root whose `.usagii|.agents|.claude|.codex|.opencode|.cursor/skills` are scanned. */
  worktreeRoot: pathText.optional(),
});
export type SkillsListRequest = z.infer<typeof skillsListRequestSchema>;

export const skillsListResponseSchema = z.strictObject({
  skills: z.array(skillSummarySchema).max(MAX_LISTED_SKILLS),
  truncated: z.boolean(),
});
export type SkillsListResponse = z.infer<typeof skillsListResponseSchema>;

/** Carries no paths: the engine only ever reads its own default `~/.claude` and `~/.codex` roots. */
export const projectsImportExternalRequestSchema = z.strictObject({});
export type ProjectsImportExternalRequest = z.infer<typeof projectsImportExternalRequestSchema>;

export const projectsImportExternalResponseSchema = z.strictObject({
  projectsImported: count,
  threadsImported: count,
  turnsImported: count,
  skippedDuplicates: count,
});
export type ProjectsImportExternalResponse = z.infer<typeof projectsImportExternalResponseSchema>;

/**
 * @primitive Skills & external-project import IPC contract (`skills.list`, `projects.importExternal`)
 * @invariants
 * - Append-only v1 frames merged into `messageSchema` / `MESSAGE_TYPES`; strict objects reject unknown keys.
 * - `skills.list` returns at most `MAX_LISTED_SKILLS` content-hash-deduplicated summaries (no skill bodies)
 *   with `truncated: true` when more exist; each lists at most `MAX_SKILL_SOURCES` sources.
 * - `projects.importExternal` takes an empty payload, so the webview can never steer the importer at
 *   arbitrary directories; distinct from the M4 single-folder `project.import`.
 * @consumers `SkillsImportService` (engine), `EnginePipeServer`, `createEngineIpc` (`listSkills`,
 *   `importExternalProjects`), future Settings → Skills view, onboarding import step, `$skill` autocomplete
 */
export const skillsImportMessageSchema = z.discriminatedUnion('type', [
  envelope('skills.list', skillsListRequestSchema),
  envelope('skills.list.result', skillsListResponseSchema),
  envelope('projects.importExternal', projectsImportExternalRequestSchema),
  envelope('projects.importExternal.result', projectsImportExternalResponseSchema),
]);

export const SKILLS_IMPORT_MESSAGE_TYPES = [
  'skills.list',
  'skills.list.result',
  'projects.importExternal',
  'projects.importExternal.result',
] as const;
