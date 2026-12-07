import { type ActiveComposerTrigger, findActiveTrigger, templateTabStops } from '@usagii/shared';
import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import type {
  MentionCandidate,
  MentionPrefix,
  MentionProviderRegistry,
} from '../../registries/mentionRegistry';

/** What a key press resolved to; the composer applies picks to its draft. */
export type TriggerKeyResult =
  | { readonly type: 'none' }
  | { readonly type: 'handled' }
  | { readonly type: 'pick'; readonly candidate: MentionCandidate };

export interface ComposerTriggerControllerOptions {
  readonly registry: Accessor<MentionProviderRegistry>;
  /** Text of the segment the caret is in. */
  readonly text: Accessor<string>;
  /** Caret offset inside {@link text}. */
  readonly caret: Accessor<number>;
  /** Prefixes handled elsewhere (the `/` command menu owns `/`). */
  readonly excludePrefixes?: readonly MentionPrefix[];
  readonly limit?: number;
}

export interface ComposerTriggerController {
  /** The trigger being typed at the caret, or `null`. */
  readonly active: Accessor<ActiveComposerTrigger | null>;
  readonly candidates: Accessor<readonly MentionCandidate[]>;
  readonly activeIndex: Accessor<number>;
  readonly open: Accessor<boolean>;
  /**
   * True while {@link candidates} belong to an earlier query (a newer search is still pending).
   * Stale rows stay visible to avoid flicker but can never be picked.
   */
  readonly stale: Accessor<boolean>;
  setActiveIndex(index: number): void;
  /** `Esc`: closes the popover until the text changes, never deleting text. */
  dismiss(): void;
  /** Keyboard handling while open (↑/↓ select, Enter/Tab pick, Esc dismiss). */
  handleKey(event: KeyboardEvent): TriggerKeyResult;
}

/**
 * Reactive controller for the `@`, `$`, `#` and `!` trigger popovers (and any prefix not
 * excluded). Uses the shared grammar (`findActiveTrigger`) so word-boundary and code-fence
 * suppression match the engine exactly, and queries the `MentionProviderRegistry` with a sequence
 * guard so a slow provider never overwrites newer results.
 */
function keyOf(t: ActiveComposerTrigger): string {
  return `${t.prefix}${t.start}:${t.query}`;
}

export function createComposerTriggerController(
  options: ComposerTriggerControllerOptions,
): ComposerTriggerController {
  const excluded = new Set<MentionPrefix>(options.excludePrefixes ?? []);
  const active = createMemo<ActiveComposerTrigger | null>(
    () => {
      const trigger = findActiveTrigger(options.text(), options.caret());
      return trigger && !excluded.has(trigger.prefix) ? trigger : null;
    },
    null,
    {
      equals: (a, b) =>
        a === b ||
        (!!a && !!b && a.prefix === b.prefix && a.start === b.start && a.query === b.query),
    },
  );
  const [candidates, setCandidates] = createSignal<readonly MentionCandidate[]>([]);
  /** Key (`prefix start:query`) of the search the current candidates came from. */
  const [resultsFor, setResultsFor] = createSignal<string | null>(null);
  const [activeIndex, setActiveIndex] = createSignal(0);
  const [dismissedFor, setDismissedFor] = createSignal<string | null>(null);
  let seq = 0;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  createEffect(
    on(active, (trigger) => {
      const mine = ++seq;
      setActiveIndex(0);
      if (!trigger) {
        setCandidates([]);
        setResultsFor(null);
        return;
      }
      const key = keyOf(trigger);
      void options
        .registry()
        .search(trigger.prefix, trigger.query, options.limit ?? 50)
        .then((rows) => {
          if (disposed || mine !== seq) return;
          setCandidates(rows);
          setResultsFor(key);
        })
        .catch(() => {
          if (disposed || mine !== seq) return;
          setCandidates([]);
          setResultsFor(key);
        });
    }),
  );

  const dismissKey = (): string | null => {
    const t = active();
    return t ? keyOf(t) : null;
  };
  const stale = (): boolean => resultsFor() !== dismissKey();
  const open = (): boolean =>
    active() !== null && candidates().length > 0 && dismissedFor() !== dismissKey();

  return {
    active,
    candidates,
    activeIndex,
    open,
    stale,
    setActiveIndex,
    dismiss() {
      setDismissedFor(dismissKey());
    },
    handleKey(event) {
      if (!open()) return { type: 'none' };
      const count = candidates().length;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setActiveIndex((i) => (i + step + count) % count);
        return { type: 'handled' };
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setDismissedFor(dismissKey());
        return { type: 'handled' };
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey) {
        const candidate = candidates()[activeIndex()];
        if (!candidate) return { type: 'none' };
        event.preventDefault();
        // Rows from the previous query (`!file:src` while `!diff` is searching) are never picked.
        if (candidate.disabled || stale()) return { type: 'handled' };
        return { type: 'pick', candidate };
      }
      return { type: 'none' };
    },
  };
}

/**
 * Applies a scope row (`!file:`) to the segment text: replaces the typed trigger with the scope
 * token so the second picker step opens. Returns the new text and caret.
 */
export function applyScopeCandidate(
  text: string,
  trigger: ActiveComposerTrigger,
  caret: number,
  candidate: Pick<MentionCandidate, 'ref'>,
): { readonly text: string; readonly caret: number } {
  const next = `${text.slice(0, trigger.start)}${candidate.ref}${text.slice(caret)}`;
  return { text: next, caret: trigger.start + candidate.ref.length };
}

/**
 * Inline snippet expansion: replaces the typed `$snippet` trigger with the template body. Returns
 * the new text and the first `{{variable}}` tab-stop to select (or the end of the body).
 */
export function expandSnippetAt(
  text: string,
  trigger: ActiveComposerTrigger,
  caret: number,
  body: string,
): { readonly text: string; readonly selection: readonly [number, number] } {
  const next = `${text.slice(0, trigger.start)}${body}${text.slice(caret)}`;
  const stop = templateTabStops(next).find((s) => s.start >= trigger.start);
  const end = trigger.start + body.length;
  return { text: next, selection: stop ? [stop.start, stop.end] : [end, end] };
}

/** The next `{{variable}}` tab-stop at or after `caret` (wrapping), or `null`. */
export function nextTabStop(text: string, caret: number): readonly [number, number] | null {
  const stops = templateTabStops(text);
  const next = stops.find((s) => s.start >= caret) ?? stops[0];
  return next ? [next.start, next.end] : null;
}

/** `[!diff · 1.2k tok]`-style compact token count. */
export function formatTokenBadge(tokens: number): string {
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(tokens >= 10_000 ? 0 : 1)}k`;
  return String(tokens);
}
