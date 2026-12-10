import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';
import type { ModalShellLayout, ModalShellSize } from '../primitives/modal/ModalShell';

/**
 * Modal width / layout preset supported by `<ModalShell />`. Derived from the primitive's closed
 * union (which keeps its literals local for `@shadcn/lint`), so the two cannot drift apart.
 */
export type ModalSize = ModalShellSize;

/** `default` pads and scrolls the body; `split` gives the body edge-to-edge ownership of its layout. */
export type ModalLayout = ModalShellLayout;

/** Built-in and extensible modal identifiers. */
export type ModalId =
  | 'command-palette'
  | 'settings-hub'
  | 'confirm-gate'
  | 'custom-provider-wizard'
  | 'onboarding'
  | (string & {});

/** Props passed to every modal component rendered inside `<ModalHost />`. */
export interface ModalComponentProps<TPayload = unknown> {
  readonly modalId: ModalId;
  readonly payload: TPayload;
  readonly onClose: () => void;
}

/** Registration descriptor for one modal dialog. */
export interface ModalRegistration<TPayload = unknown> {
  readonly id: ModalId;
  readonly title: string;
  readonly description?: string;
  readonly size: ModalSize;
  readonly layout?: ModalLayout;
  readonly dismissible: boolean;
  readonly modal?: boolean;
  readonly component: Component<ModalComponentProps<TPayload>>;
}

/** Reactive registry API for modal dialogs. */
export interface ModalRegistry {
  register<TPayload = unknown>(entry: ModalRegistration<TPayload>): () => void;
  unregister(id: ModalId): void;
  get(id: ModalId): ModalRegistration | undefined;
  has(id: ModalId): boolean;
  list(): readonly ModalRegistration[];
  clear(): void;
}

/**
 * @primitive ModalRegistry
 * @invariants
 * - Maps `ModalId` to `{ title, description, size, layout, dismissible, component }`; `layout` is optional and defaults to `default`.
 * - Enforces explicit `size` (`sm | md | lg | xl | palette`) and `dismissible` metadata for `<ModalHost />`.
 * @consumers `<ModalHost />`, `<ModalShell />`, command-palette/settings/confirm/onboarding features
 */
export function createModalRegistry(
  initialEntries: readonly ModalRegistration[] = [],
): ModalRegistry {
  const [entries, rawSetEntries] = createSignal<ReadonlyMap<ModalId, ModalRegistration>>(
    new Map(initialEntries.map((entry) => [entry.id, entry])),
    EXTERNAL_STORE_SIGNAL,
  );
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register<TPayload = unknown>(entry: ModalRegistration<TPayload>) {
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(entry.id, entry as ModalRegistration);
        return next;
      });
      return () => {
        setEntries((prev) => {
          if (!prev.has(entry.id)) return prev;
          const next = new Map(prev);
          next.delete(entry.id);
          return next;
        });
      };
    },
    unregister(id) {
      setEntries((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    },
    get(id) {
      return entries().get(id);
    },
    has(id) {
      return entries().has(id);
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
 * @primitive modalRegistry
 * @invariants
 * - Default singleton registry for focus-trapped workspace modals.
 * @consumers `<ModalHost />`
 */
export const modalRegistry: ModalRegistry = createModalRegistry();
