import type { JSX } from '@solidjs/web';
import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** Built-in and plugin-extensible bottom drawer pane kinds. */
export type BottomPaneKind = 'terminal' | 'verify-output' | 'code-mode' | (string & {});

/** Props passed to every view mounted inside a bottom drawer tab. */
export interface BottomPaneComponentProps {
  readonly tabId: string;
  readonly kind: BottomPaneKind;
  readonly hidden?: () => boolean;
  readonly onClose: () => void;
}

/** Registration descriptor for one bottom drawer pane kind. */
export interface BottomPaneRegistration {
  readonly kind: BottomPaneKind;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly allowMultiple: boolean;
  readonly component: Component<BottomPaneComponentProps>;
  /**
   * Actions for the active view, rendered by the host in the shared `<PaneTabBar />` trailing slot (the view
   * never draws its own header or tab strip).
   */
  readonly headerActions?: Component<BottomPaneComponentProps>;
  /**
   * Optional compact floating accessory rendered by `<BottomDrawerHost />` above the drawer's top-right edge.
   */
  readonly floatingAccessory?: Component<BottomPaneComponentProps>;
}

/** Reactive registry API for bottom drawer views. */
export interface BottomPaneRegistry {
  register(entry: BottomPaneRegistration): () => void;
  unregister(kind: BottomPaneKind): void;
  get(kind: BottomPaneKind): BottomPaneRegistration | undefined;
  has(kind: BottomPaneKind): boolean;
  list(): readonly BottomPaneRegistration[];
  clear(): void;
}

/**
 * @primitive BottomPaneRegistry
 * @invariants
 * - Maps `BottomPaneKind` to `{ label, icon, allowMultiple, component, headerActions?, floatingAccessory? }` cleanly without feature imports.
 * - Reactive signal backing keeps `<BottomDrawerHost />` and `<PaneTabBar />` `+` spawn menus in sync.
 * @consumers `<BottomDrawerHost />`, `<PaneTabBar />`, terminal, verify-output, code-mode playground
 */
export function createBottomPaneRegistry(
  initialEntries: readonly BottomPaneRegistration[] = [],
): BottomPaneRegistry {
  const [entries, rawSetEntries] = createSignal<
    ReadonlyMap<BottomPaneKind, BottomPaneRegistration>
  >(new Map(initialEntries.map((entry) => [entry.kind, entry])), EXTERNAL_STORE_SIGNAL);
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register(entry) {
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(entry.kind, entry);
        return next;
      });
      return () => {
        setEntries((prev) => {
          if (!prev.has(entry.kind)) return prev;
          const next = new Map(prev);
          next.delete(entry.kind);
          return next;
        });
      };
    },
    unregister(kind) {
      setEntries((prev) => {
        if (!prev.has(kind)) return prev;
        const next = new Map(prev);
        next.delete(kind);
        return next;
      });
    },
    get(kind) {
      return entries().get(kind);
    },
    has(kind) {
      return entries().has(kind);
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
 * @primitive bottomPaneRegistry
 * @invariants
 * - Default singleton registry for Main-Chat-docked bottom drawer views.
 * @consumers `<BottomDrawerHost />`, terminal/verify/code-mode adapters
 */
export const bottomPaneRegistry: BottomPaneRegistry = createBottomPaneRegistry();
