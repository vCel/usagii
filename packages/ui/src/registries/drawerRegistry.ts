import type { JSX } from '@solidjs/web';
import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** Left activity rail / secondary drawer IDs. */
export type DrawerId =
  | 'agents'
  | 'workflows'
  | 'checklist'
  | 'usage'
  | 'archive'
  | 'skills'
  | (string & {});

/** Props passed to every secondary drawer panel component. */
export interface DrawerComponentProps {
  readonly drawerId: DrawerId;
  readonly onClose: () => void;
}

/** Registration descriptor for one secondary drawer view. */
export interface DrawerRegistration {
  readonly id: DrawerId;
  readonly label: string;
  readonly icon: () => JSX.Element;
  readonly shortcut?: string;
  readonly order?: number;
  readonly hideHeader?: boolean;
  readonly component: Component<DrawerComponentProps>;
}

/** Reactive registry API for left-rail secondary drawer panels. */
export interface DrawerRegistry {
  register(entry: DrawerRegistration): () => void;
  unregister(id: DrawerId): void;
  get(id: DrawerId): DrawerRegistration | undefined;
  has(id: DrawerId): boolean;
  list(): readonly DrawerRegistration[];
  clear(): void;
}

/**
 * @primitive DrawerRegistry
 * @invariants
 * - Maps left-rail icon IDs to secondary drawer panel descriptors sorted deterministically by `order`.
 * - Contains zero direct feature imports; consumers register lazy or lightweight components at boot.
 * @consumers `<ActivityRail />`, `<SecondaryDrawerHost />`
 */
export function createDrawerRegistry(
  initialEntries: readonly DrawerRegistration[] = [],
): DrawerRegistry {
  const [entries, rawSetEntries] = createSignal<ReadonlyMap<DrawerId, DrawerRegistration>>(
    new Map(initialEntries.map((entry) => [entry.id, entry])),
    EXTERNAL_STORE_SIGNAL,
  );
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register(entry) {
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(entry.id, entry);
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
      return Array.from(entries().values()).sort(
        (a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER),
      );
    },
    clear() {
      setEntries(new Map());
    },
  };
}

/**
 * @primitive drawerRegistry
 * @invariants
 * - Default singleton registry for left-rail secondary drawer panels.
 * @consumers `<ActivityRail />`, `<SecondaryDrawerHost />`
 */
export const drawerRegistry: DrawerRegistry = createDrawerRegistry();
