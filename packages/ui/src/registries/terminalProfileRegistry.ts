import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/**
 * A shell profile id as reported by the engine (`terminal.profiles`). Kept as a string here so plugins and
 * future platforms can register profiles without a UI change; the engine decides what can start.
 */
export type TerminalProfileKey = string;

/** Display descriptor for one shell profile. */
export interface TerminalProfileRegistration {
  readonly id: TerminalProfileKey;
  readonly label: string;
  readonly icon?: () => JSX.Element;
}

/** Reactive registry API for terminal shell profiles. */
export interface TerminalProfileRegistry {
  register(entry: TerminalProfileRegistration): () => void;
  get(id: TerminalProfileKey): TerminalProfileRegistration | undefined;
  /** Display label for an id, falling back to the id itself for unregistered profiles. */
  label(id: TerminalProfileKey): string;
  list(): readonly TerminalProfileRegistration[];
}

/**
 * @primitive TerminalProfileRegistry
 * @invariants
 * - Maps engine profile ids (`pwsh`, `zsh`, ...) to display `{ label, icon }` only; it never decides which
 *   shells exist or how they start (the engine probes the machine per platform).
 * - Reactive: re-registering an id replaces its descriptor and updates every menu that lists it.
 * @consumers Terminal "new terminal" `<SplitMenuButton />` menu and session rows (`features/terminal`),
 *   future terminal settings (default profile picker)
 */
export function createTerminalProfileRegistry(
  initialEntries: readonly TerminalProfileRegistration[] = [],
): TerminalProfileRegistry {
  const [entries, rawSetEntries] = createSignal<
    ReadonlyMap<TerminalProfileKey, TerminalProfileRegistration>
  >(new Map(initialEntries.map((entry) => [entry.id, entry])), EXTERNAL_STORE_SIGNAL);
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register(entry) {
      setEntries((prev) => new Map(prev).set(entry.id, entry));
      return () => {
        setEntries((prev) => {
          if (prev.get(entry.id) !== entry) return prev;
          const next = new Map(prev);
          next.delete(entry.id);
          return next;
        });
      };
    },
    get(id) {
      return entries().get(id);
    },
    label(id) {
      return entries().get(id)?.label ?? id;
    },
    list() {
      return Array.from(entries().values());
    },
  };
}
