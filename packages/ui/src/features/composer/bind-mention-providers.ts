import {
  COMPOSER_HARNESS_TARGETS,
  DEFAULT_SUBAGENT_PROFILES,
  encodeComposerRefArg,
  threadRef,
  threadSlug,
} from '@usagii/shared';
import type {
  MentionCandidate,
  MentionPrefix,
  MentionProviderRegistration,
  MentionProviderRegistry,
} from '../../registries/mentionRegistry';

/** Live data the composer already has; every source is optional. */
export interface ComposerMentionSources {
  readonly agents?: () => readonly { readonly id: string; readonly name: string }[];
  readonly threads?: () => readonly { readonly threadId: string; readonly title: string }[];
  /**
   * Installed skills known to the webview. When set, `$` is bound: listed skills rank by name and
   * the typed name is always offered as a literal row the engine resolves against its catalogue.
   */
  readonly skills?: () => readonly { readonly name: string; readonly description?: string }[];
  readonly projects?: () => readonly { readonly name: string; readonly rootPath?: string }[];
  /** Entries of the explorer's current folder (`!file` / `!folder` suggestions). */
  readonly explorerEntries?: () => readonly { readonly relPath: string; readonly isDir: boolean }[];
  readonly commits?: () => readonly { readonly oid: string; readonly subject: string }[];
  readonly branches?: () => readonly string[];
  /** Enables `!diff` / `!staged` (expanded by the engine against the thread's worktree). */
  readonly hasGitRepo?: () => boolean;
  /** Recent terminal scrollback; masked by the engine before dispatch. */
  readonly terminalOutput?: () => string;
}

const TERMINAL_TAIL_CHARS = 8_000;

function rank<T>(
  items: readonly T[],
  query: string,
  labelOf: (item: T) => string,
  limit = 50,
): T[] {
  const q = query.toLowerCase();
  return items.filter((item) => !q || labelOf(item).toLowerCase().includes(q)).slice(0, limit);
}

function named<T>(input: {
  readonly prefix: MentionPrefix;
  readonly kind: string;
  readonly label: string;
  readonly items: () => readonly T[];
  readonly nameOf: (item: T) => string;
  readonly detailOf?: (item: T) => string | undefined;
  /** Canonical ref of a picked item (default `<prefix><name>`), e.g. `#thread:<id>`. */
  readonly refOf?: (item: T) => string;
  /** Listed but not pickable (the engine cannot resolve this kind yet). */
  readonly disabled?: boolean;
  /** Also offer the typed query as a literal row (resolved engine-side). */
  readonly literal?: boolean;
}): MentionProviderRegistration {
  return {
    prefix: input.prefix,
    kind: input.kind,
    mode: 'named',
    label: input.label,
    search: (query) => {
      const rows = rank(input.items(), query, input.nameOf).map((item): MentionCandidate => {
        const name = input.nameOf(item);
        const detail = input.detailOf?.(item);
        const ref = input.refOf?.(item) ?? `${input.prefix}${name}`;
        return {
          id: `${input.prefix}${input.kind}:${ref}`,
          prefix: input.prefix,
          kind: input.kind,
          ref,
          label: name,
          ...(detail ? { detail } : {}),
          ...(input.disabled ? { disabled: true } : {}),
        };
      });
      const typed = query.trim();
      if (
        input.literal &&
        /^[A-Za-z][\w.-]*$/.test(typed) &&
        !rows.some((r) => r.label === typed)
      ) {
        rows.push({
          id: `${input.prefix}${input.kind}:${input.prefix}${typed}`,
          prefix: input.prefix,
          kind: input.kind,
          ref: `${input.prefix}${typed}`,
          label: typed,
        });
      }
      return rows;
    },
  };
}

/** Scoped (`!kind:<arg>`) provider; the typed argument is always offered as a literal row. */
function scoped(input: {
  readonly kind: string;
  readonly label: string;
  readonly items: () => readonly { readonly value: string; readonly detail?: string }[];
}): MentionProviderRegistration {
  return {
    prefix: '!',
    kind: input.kind,
    mode: 'scoped',
    label: input.label,
    search: (query) => {
      const rows = rank(input.items(), query, (i) => i.value).map(
        (i): MentionCandidate => ({
          id: `!${input.kind}:${i.value}`,
          prefix: '!',
          kind: input.kind,
          // Percent-escaped so paths with spaces survive the trigger grammar intact.
          ref: `!${input.kind}:${encodeComposerRefArg(i.value)}`,
          label: i.value,
          ...(i.detail ? { detail: i.detail } : {}),
        }),
      );
      const literal = query.trim();
      if (literal && !/\s/.test(literal) && !rows.some((r) => r.label === literal)) {
        rows.push({
          id: `!${input.kind}:${literal}`,
          prefix: '!',
          kind: input.kind,
          ref: `!${input.kind}:${literal}`,
          label: literal,
        });
      }
      return rows;
    },
  };
}

function single(
  kind: string,
  label: string,
  available: () => boolean = () => true,
): MentionProviderRegistration {
  return {
    prefix: '!',
    kind,
    mode: 'single',
    label,
    search: () => [
      {
        id: `!${kind}`,
        prefix: '!',
        kind,
        ref: `!${kind}`,
        label: kind,
        detail: label,
        ...(available() ? {} : { disabled: true }),
      },
    ],
  };
}

/**
 * Binds the composer's built-in trigger providers into `registry`: `@` agents (subagent profiles)
 * and execution targets (`@codex`, `@claude`, `@gemini`); `#` threads (slugged titles; the engine
 * injects a `< 400`-token `HandoffCompiler` slice) and projects; `!` workspace context (`file`,
 * `folder`, `symbol`, `commit`, `branch`, `diff`, `staged`, `terminal`). Workspace context binds
 * exclusively under `!`. Pills carry refs; the engine resolves, token-counts and secret-masks on
 * send. Returns one disposer for everything registered.
 */
export function bindComposerMentionProviders(
  registry: MentionProviderRegistry,
  sources: ComposerMentionSources,
): () => void {
  const regs: MentionProviderRegistration[] = [
    named({
      prefix: '@',
      kind: 'agent',
      label: 'Subagents',
      items: sources.agents ?? (() => DEFAULT_SUBAGENT_PROFILES),
      nameOf: (p) => p.id,
      detailOf: (p) => p.name,
    }),
    named({
      prefix: '@',
      kind: 'harness',
      label: 'Execution targets',
      items: () => COMPOSER_HARNESS_TARGETS,
      nameOf: (h) => h.name,
      detailOf: (h) => h.detail,
    }),
  ];
  const { threads, projects, skills, explorerEntries, commits, branches, terminalOutput } = sources;
  if (skills) {
    regs.push(
      named({
        prefix: '$',
        kind: 'skill',
        label: 'Skills',
        items: skills,
        nameOf: (s) => s.name,
        detailOf: (s) => s.description,
        literal: true,
      }),
    );
  }
  if (threads) {
    regs.push(
      named({
        prefix: '#',
        kind: 'thread',
        label: 'Threads',
        items: threads,
        nameOf: (t) => threadSlug(t.title),
        detailOf: (t) => t.title,
        // The stable id, not the slug: equal titles must not resolve to the wrong thread.
        refOf: (t) => threadRef(t.threadId),
      }),
    );
  }
  if (projects) {
    regs.push(
      named({
        prefix: '#',
        kind: 'project',
        label: 'Projects',
        items: projects,
        nameOf: (p) => threadSlug(p.name),
        detailOf: (p) => p.name,
        // Listed as a hint only: the engine has no project source to resolve it yet.
        disabled: true,
      }),
    );
  }
  regs.push(
    scoped({
      kind: 'file',
      label: 'Files',
      items: () =>
        (explorerEntries?.() ?? []).filter((e) => !e.isDir).map((e) => ({ value: e.relPath })),
    }),
    scoped({
      kind: 'folder',
      label: 'Folders',
      items: () =>
        (explorerEntries?.() ?? []).filter((e) => e.isDir).map((e) => ({ value: e.relPath })),
    }),
    scoped({ kind: 'symbol', label: 'Symbols', items: () => [] }),
  );
  if (commits) {
    regs.push(
      scoped({
        kind: 'commit',
        label: 'Commits',
        items: () => commits().map((c) => ({ value: c.oid.slice(0, 12), detail: c.subject })),
      }),
    );
  }
  // Checked live (git status loads after binding); rows render disabled outside a repo.
  const hasGitRepo = (): boolean => sources.hasGitRepo?.() ?? true;
  if (branches || sources.hasGitRepo) {
    // Without a branch list the typed name is still offered as a literal row (engine-resolved).
    regs.push(
      scoped({
        kind: 'branch',
        label: 'Branches',
        items: () => (branches && hasGitRepo() ? branches().map((b) => ({ value: b })) : []),
      }),
    );
  }
  regs.push(
    single('diff', 'Working tree diff', hasGitRepo),
    single('staged', 'Staged diff', hasGitRepo),
  );
  if (terminalOutput) {
    regs.push({
      ...single('terminal', 'Terminal output'),
      resolve: async (ref) => {
        const content = terminalOutput().slice(-TERMINAL_TAIL_CHARS);
        if (!content.trim()) return null;
        // Raw tail: the engine re-masks `!terminal` content with `{{API_KEY_<hash>}}` on send.
        return { id: ref, ref, label: 'Terminal output', content, tokenCount: 0 };
      },
    });
  }
  const disposers = regs.map((r) => registry.register(r));
  return () => {
    for (const dispose of disposers) dispose();
  };
}
