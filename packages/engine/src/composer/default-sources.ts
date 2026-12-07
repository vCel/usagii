import { COMPOSER_HARNESS_TARGETS, DEFAULT_SUBAGENT_PROFILES } from '@usagii/shared';
import type { HandoffSourceRow } from '../acp/handoff';
import type { AstWorkingSetLedger } from '../context/ast-ledger';
import { type HandoffCompiler, resolveGitArgv } from '../context/handoff-compiler';
import type { TokenCounter } from '../context/tokenizer';
import { defaultGitExec, type GitExecFn } from '../git/service';
import { aggregateSkills } from '../skills/skill-aggregator';
import {
  ComposerMentionResolver,
  createDiffSources,
  createFileSource,
  createFolderSource,
  createListSource,
  createSkillSource,
  createSymbolSource,
  createThreadSource,
  type DiffProvider,
} from './mention-resolver';

const DIFF_MAX_BYTES = 256 * 1024;
/**
 * Never run a configured `diff.external` helper or a `.gitattributes`-selected textconv filter
 * from a user-selected worktree (same safeguards as `snapshot-builder.ts` / `handoff-compiler.ts`).
 */
const SAFE_DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv'] as const;

/** `DiffProvider` over git for one worktree (read-only; output capped, never throws). */
export function createGitDiffProvider(input: {
  readonly root: string;
  readonly distro?: string;
  readonly gitExec?: GitExecFn;
}): DiffProvider {
  const exec = input.gitExec ?? defaultGitExec;
  const run = async (args: readonly string[]): Promise<string | null> => {
    try {
      const git = resolveGitArgv(input.root, input.distro);
      const res = await exec([...git, ...args], {
        timeoutMs: 5_000,
        maxOutputBytes: DIFF_MAX_BYTES,
        truncateOverflow: true,
      });
      if (res.exitCode !== 0) return null;
      return res.truncated ? `${res.stdout}\n[diff truncated]` : res.stdout;
    } catch {
      return null;
    }
  };
  return {
    workingDiff: async () => (await run(['diff', ...SAFE_DIFF_FLAGS])) ?? '',
    stagedDiff: async () => (await run(['diff', ...SAFE_DIFF_FLAGS, '--cached'])) ?? '',
    commit: (sha) => run(['show', ...SAFE_DIFF_FLAGS, '--stat', '--patch', sha, '--']),
    branchDiff: (name) => run(['diff', ...SAFE_DIFF_FLAGS, `${name}...HEAD`, '--']),
    listCommits: async (query) => {
      const out = (await run(['log', '-n', '100', '--format=%H%x09%s'])) ?? '';
      const q = query.toLowerCase();
      return out
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          const [sha = '', subject = ''] = line.split('\t');
          return { sha, subject };
        })
        .filter((c) => !q || c.sha.startsWith(q) || c.subject.toLowerCase().includes(q))
        .slice(0, 50);
    },
    listBranches: async (query) => {
      const out = (await run(['branch', '--format=%(refname:short)'])) ?? '';
      return out
        .split('\n')
        .filter((b) => b && b.toLowerCase().includes(query.toLowerCase()))
        .slice(0, 50);
    },
  };
}

/**
 * @primitive createDefaultComposerResolver
 * @invariants
 * - Binds the built-in sources for one thread/worktree: `@agent` (subagent profiles), `@harness`
 *   (`@codex`/`@claude`/`@gemini`), `$skill` (`SkillAggregator`, scanned lazily once), `#thread`
 *   (`< 400`-token `HandoffCompiler` slice), `!file`/`!folder` (ripgrep, realpath-contained),
 *   `!symbol` (`AstWorkingSetLedger`), `!diff`/`!staged`/`!commit`/`!branch` (git `DiffProvider`).
 * - Without a worktree root only the root-independent sources are bound.
 * - Read-only: never writes to the worktree or the database.
 * @consumers `DurableChatService` (`thread.send` envelope expansion), `packages/engine/test/composer-grammar-queue.test.ts`
 */
export function createDefaultComposerResolver(input: {
  readonly threadId: string;
  readonly root?: string | null;
  readonly distro?: string;
  readonly tokenCounter?: TokenCounter;
  readonly handoffCompiler: Pick<HandoffCompiler, 'compileThreadSlice'>;
  readonly astLedger?: Pick<AstWorkingSetLedger, 'listEntries'>;
  readonly listThreads: () => readonly { readonly threadId: string; readonly title: string }[];
  readonly readThreadRows: (threadId: string) => Promise<readonly HandoffSourceRow[]>;
  readonly gitExec?: GitExecFn;
  readonly userHomeDir?: string;
}): ComposerMentionResolver {
  const resolver = new ComposerMentionResolver(
    input.tokenCounter ? { tokenCounter: input.tokenCounter } : {},
  );
  resolver.register(
    createListSource({
      prefix: '@',
      kind: 'agent',
      label: 'Subagents',
      items: () => DEFAULT_SUBAGENT_PROFILES,
      nameOf: (p) => p.id,
      detailOf: (p) => p.name,
    }),
  );
  resolver.register(
    createListSource({
      prefix: '@',
      kind: 'harness',
      label: 'Execution targets',
      items: () => COMPOSER_HARNESS_TARGETS,
      nameOf: (h) => h.name,
      detailOf: (h) => h.detail,
    }),
  );
  resolver.register(
    createThreadSource({
      listThreads: input.listThreads,
      readThreadRows: input.readThreadRows,
      handoffCompiler: input.handoffCompiler,
    }),
  );
  const root = input.root ?? undefined;
  let skills: ReturnType<typeof aggregateSkills> | undefined;
  resolver.register(
    createSkillSource(() => {
      skills ??= (() => {
        try {
          return aggregateSkills({
            ...(root ? { worktreeRoot: root } : {}),
            ...(input.userHomeDir ? { userHomeDir: input.userHomeDir } : {}),
          });
        } catch {
          return [];
        }
      })();
      return skills;
    }),
  );
  if (root) {
    resolver.register(createFileSource({ root }));
    resolver.register(createFolderSource({ root }));
    if (input.astLedger) {
      resolver.register(
        createSymbolSource({ ledger: input.astLedger, threadId: () => input.threadId, root }),
      );
    }
    const diff = createGitDiffProvider({
      root,
      ...(input.distro ? { distro: input.distro } : {}),
      ...(input.gitExec ? { gitExec: input.gitExec } : {}),
    });
    for (const source of createDiffSources(diff)) resolver.register(source);
  }
  return resolver;
}
