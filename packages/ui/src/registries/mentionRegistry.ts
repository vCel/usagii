import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** Built-in and extensible composer `@`-mention triggers. */
export type MentionTrigger =
  | '@file'
  | '@symbol'
  | '@diff'
  | '@terminal'
  | '@errors'
  | (string & {});

/** Candidate item surfaced in the mention autocomplete list. */
export interface MentionCandidate {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly estimatedTokens?: number;
}

/** Resolved context payload returned by a mention provider (`gpt-tokenizer`-counted). */
export interface MentionResolvedContext {
  readonly id: string;
  readonly trigger: MentionTrigger;
  readonly label: string;
  readonly content: string;
  readonly tokenCount: number;
}

/** Registration descriptor for one `@`-mention context resolver. */
export interface MentionProviderRegistration {
  readonly trigger: MentionTrigger;
  readonly label: string;
  readonly description?: string;
  readonly search: (
    query: string,
  ) => Promise<readonly MentionCandidate[]> | readonly MentionCandidate[];
  readonly resolve: (candidateId: string) => Promise<MentionResolvedContext>;
}

/** Reactive registry API for composer `@`-mention context providers. */
export interface MentionProviderRegistry {
  register(entry: MentionProviderRegistration): () => void;
  unregister(trigger: MentionTrigger): void;
  get(trigger: MentionTrigger): MentionProviderRegistration | undefined;
  has(trigger: MentionTrigger): boolean;
  list(): readonly MentionProviderRegistration[];
  clear(): void;
}

/**
 * @primitive MentionProviderRegistry
 * @invariants
 * - Maps `@`-mention triggers (`@file`, `@symbol`, `@diff`, `@terminal`, `@errors`, plugin triggers) to async/sync resolvers.
 * - Resolved payloads carry an explicit integer `tokenCount` for budget enforcement.
 * @consumers Composer mention picker, context X-Ray bar
 */
export function createMentionProviderRegistry(
  initialEntries: readonly MentionProviderRegistration[] = [],
): MentionProviderRegistry {
  const [entries, rawSetEntries] = createSignal<
    ReadonlyMap<MentionTrigger, MentionProviderRegistration>
  >(new Map(initialEntries.map((entry) => [entry.trigger, entry])), EXTERNAL_STORE_SIGNAL);
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register(entry) {
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(entry.trigger, entry);
        return next;
      });
      return () => {
        setEntries((prev) => {
          if (!prev.has(entry.trigger)) return prev;
          const next = new Map(prev);
          next.delete(entry.trigger);
          return next;
        });
      };
    },
    unregister(trigger) {
      setEntries((prev) => {
        if (!prev.has(trigger)) return prev;
        const next = new Map(prev);
        next.delete(trigger);
        return next;
      });
    },
    get(trigger) {
      return entries().get(trigger);
    },
    has(trigger) {
      return entries().has(trigger);
    },
    list() {
      return Array.from(entries().values());
    },
    clear() {
      setEntries(new Map());
    },
  };
}

/**
 * @primitive mentionProviderRegistry
 * @invariants
 * - Default singleton registry for composer `@`-mention context resolvers.
 * @consumers Composer mention picker
 */
export const mentionProviderRegistry: MentionProviderRegistry = createMentionProviderRegistry();
