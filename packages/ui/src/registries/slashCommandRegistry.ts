import { createSignal } from 'solid-js';

/** A heading in the composer `/` menu; entries of one group render together, groups by `order`. */
export interface SlashCommandGroup {
  readonly id: string;
  readonly label: () => string;
  /** Lower first; ties keep first-registered order. */
  readonly order?: number;
}

/** What a command's `run` receives: the text after the command token and the full draft text. */
export interface SlashCommandInvocation {
  readonly args: string;
  readonly text: string;
  /** Named values from the inline `$ARGUMENTS` parameter bar (commands with `argumentsSchema`). */
  readonly values?: Readonly<Record<string, string>>;
}

/** One declared command argument: a field in the composer's inline `$ARGUMENTS` parameter bar. */
export interface SlashCommandArgumentSpec {
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
  readonly default?: string;
}

/** Registration descriptor for one composer `/` command. */
export interface SlashCommandRegistration {
  /** Unique id; re-registering an id replaces it in place. */
  readonly id: string;
  /** Command token without the leading `/`, e.g. `rewind` or `spawn:explore` (namespaced). */
  readonly command: string;
  readonly group: SlashCommandGroup;
  readonly description?: () => string;
  /** Short right-aligned detail (e.g. the harness a role runs on). */
  readonly detail?: () => string;
  /** One- or two-character glyph for the row's leading tile. */
  readonly glyph?: string;
  /** `accent` tints the glyph tile (e.g. imported / custom entries). */
  readonly tone?: 'neutral' | 'accent';
  /** True when the command needs text after it (Enter on the bare command completes instead of running). */
  readonly acceptsArgs?: boolean;
  /**
   * Declared variables: picking the command opens the inline `$ARGUMENTS` parameter bar (one field
   * each) instead of running at once; `run` receives the filled `values`. Implies `acceptsArgs`.
   */
  readonly argumentsSchema?: readonly SlashCommandArgumentSpec[];
  /** A visible hint row that cannot be picked from the menu (e.g. "turn this feature on in Settings"). */
  readonly disabled?: boolean;
  /** Never listed in the menu (a catch-all handler only). */
  readonly hidden?: boolean;
  /**
   * Namespace catch-all: `resolve` falls back to this entry for any draft whose first token starts
   * with `command` and matched no exact entry (so a mistyped `/spawn:x` is consumed, not sent).
   */
  readonly matchPrefix?: boolean;
  /**
   * Runs the command. Return `false` to let the draft go out as a normal prompt; anything else
   * (including a promise) means handled, and the composer clears the draft.
   */
  readonly run?: (invocation: SlashCommandInvocation) => boolean | undefined | Promise<unknown>;
}

/** One menu row matched against the typed query. */
export interface SlashCommandMatch {
  readonly entry: SlashCommandRegistration;
  /** `[start, end)` of the matched query inside `command`, for highlighting. */
  readonly highlight: readonly [number, number] | null;
}

/** Reactive registry API for composer `/` commands. */
export interface SlashCommandRegistry {
  register(entry: SlashCommandRegistration): () => void;
  /** Registers a set atomically; the disposer removes exactly those entries. */
  registerMany(entries: readonly SlashCommandRegistration[]): () => void;
  list(): readonly SlashCommandRegistration[];
  /**
   * Menu rows for a draft that is still a bare `/token` (no whitespace yet); `null` when the menu
   * should not show. Prefix matches rank before substring matches; disabled hint rows show whenever
   * their namespace prefix matches.
   */
  match(text: string): readonly SlashCommandMatch[] | null;
  /** The runnable command a full draft invokes (`/token args…`), or `null`. */
  resolve(text: string): { readonly entry: SlashCommandRegistration; readonly args: string } | null;
  clear(): void;
}

const TOKEN_RE = /^\/(\S*)$/;
const INVOKE_RE = /^\/(\S+)(?:\s+([\s\S]*))?$/;

/**
 * @primitive SlashCommandRegistry
 * @invariants
 * - Domain-free: entries are plain descriptors; the registry never imports features, adapters or
 *   shared schemas. Domain modules (e.g. `/spawn:<role>` from `lib/spawn-slash-commands.ts`)
 *   register and dispose their own entries.
 * - `/` stays command-only: `match` only answers for a draft that starts with `/` and has no
 *   whitespace yet; `resolve` only for a draft whose first token is a registered, enabled command
 *   (case-insensitive), else a `matchPrefix` namespace catch-all. `@` mentions and ordinary text
 *   never match. `hidden` entries never list; `disabled` entries list but cannot be picked.
 * - Namespaced commands (`spawn:explore`) group under their `group`; groups sort by `order`, then
 *   registration order. Re-registering an id replaces it in place; a superseded disposer is a no-op.
 * - Entries may declare `argumentsSchema`; the composer then shows the inline `$ARGUMENTS`
 *   parameter bar and passes the filled `values` to `run`.
 * @consumers `<Composer />` `/` menu (built-in `/rewind`), `bindSpawnSlashCommands` (`/spawn:<role>`),
 *   `bindCustomSlashCommands` (custom `/commands` & saved workflows), `<ComposerArgumentsBar />`
 */
export function createSlashCommandRegistry(
  initialEntries: readonly SlashCommandRegistration[] = [],
): SlashCommandRegistry {
  const [entries, setEntries] = createSignal<ReadonlyMap<string, SlashCommandRegistration>>(
    new Map(initialEntries.map((e) => [e.id, e])),
  );

  const ordered = (): SlashCommandRegistration[] => {
    const list = [...entries().values()];
    const groupOrder = new Map<string, number>();
    list.forEach((e, i) => {
      if (!groupOrder.has(e.group.id)) groupOrder.set(e.group.id, i);
    });
    return list
      .map((e, i) => ({ e, i }))
      .sort((a, b) => {
        const ga = a.e.group.order ?? 0;
        const gb = b.e.group.order ?? 0;
        if (ga !== gb) return ga - gb;
        const fa = groupOrder.get(a.e.group.id) ?? 0;
        const fb = groupOrder.get(b.e.group.id) ?? 0;
        return fa !== fb ? fa - fb : a.i - b.i;
      })
      .map(({ e }) => e);
  };

  const removeIfSame = (entry: SlashCommandRegistration): void => {
    setEntries((prev) => {
      if (prev.get(entry.id) !== entry) return prev;
      const next = new Map(prev);
      next.delete(entry.id);
      return next;
    });
  };

  return {
    register(entry) {
      setEntries((prev) => new Map(prev).set(entry.id, entry));
      return () => removeIfSame(entry);
    },
    registerMany(list) {
      setEntries((prev) => {
        const next = new Map(prev);
        for (const e of list) next.set(e.id, e);
        return next;
      });
      return () => {
        for (const e of list) removeIfSame(e);
      };
    },
    list() {
      return ordered();
    },
    match(text) {
      const m = TOKEN_RE.exec(text.trimStart());
      if (!m) return null;
      const query = (m[1] ?? '').toLowerCase();
      const prefix: SlashCommandMatch[] = [];
      const inner: SlashCommandMatch[] = [];
      for (const entry of ordered()) {
        if (entry.hidden) continue;
        const command = entry.command.toLowerCase();
        if (query === '') {
          prefix.push({ entry, highlight: null });
          continue;
        }
        const at = command.indexOf(query);
        if (entry.disabled) {
          // A hint row (e.g. `spawn:`) shows while the typed text is inside its namespace.
          if (command.startsWith(query) || query.startsWith(command)) {
            prefix.push({ entry, highlight: null });
          }
          continue;
        }
        if (at === 0) prefix.push({ entry, highlight: [0, query.length] });
        else if (at > 0) inner.push({ entry, highlight: [at, at + query.length] });
      }
      return [...prefix, ...inner];
    },
    resolve(text) {
      const m = INVOKE_RE.exec(text.trim());
      if (!m) return null;
      const token = (m[1] ?? '').toLowerCase();
      const list = ordered();
      const entry =
        list.find((e) => !e.disabled && e.command.toLowerCase() === token) ??
        list.find((e) => e.matchPrefix === true && token.startsWith(e.command.toLowerCase()));
      return entry ? { entry, args: (m[2] ?? '').trim() } : null;
    },
    clear() {
      setEntries(new Map());
    },
  };
}

/**
 * @primitive slashCommandRegistry
 * @invariants Default singleton for the composer `/` menu.
 * @consumers `<Composer />`, `AppShell.tsx` (`bindSpawnSlashCommands`)
 */
export const slashCommandRegistry: SlashCommandRegistry = createSlashCommandRegistry();
