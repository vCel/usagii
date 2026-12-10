import type { JSX } from '@solidjs/web';
import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/**
 * Built-in and plugin-extensible right split pane kinds.
 *
 * `'subagent-chat'`: the subagent Side Chat (`<SubagentSideChatPane />`), registered by `AppShell.tsx`
 * with `allowMultiple: false`. It is opened by the Inspector subagent cards as a new tab in the first
 * open right pane (never replacing that pane's root tab) or as a new split when none is open, so it
 * never raises the pane count past `MAX_RIGHT_PANES`.
 */
export type RightPaneKind =
  | 'browser'
  | 'terminal'
  | 'side-chat'
  | 'file-explorer'
  | 'diff'
  | 'git'
  | 'git-history'
  | 'context-inspector'
  | 'subagent-chat'
  | (string & {});

/** Props passed to every view mounted inside a right split pane tab. */
export interface RightPaneComponentProps {
  /** Id of the right pane column hosting this tab; views keyed per pane (e.g. browser tab sessions) look it up explicitly. */
  readonly paneId: string;
  readonly tabId: string;
  readonly kind: RightPaneKind;
  readonly hidden?: () => boolean;
  readonly onClose: () => void;
}

/** Registration descriptor for one right split pane kind. */
export interface RightPaneRegistration {
  readonly kind: RightPaneKind;
  readonly label: string;
  readonly icon?: () => JSX.Element;
  readonly allowMultiple: boolean;
  readonly component: Component<RightPaneComponentProps>;
}

/** Reactive registry API for right split pane views. */
export interface RightPaneRegistry {
  register(entry: RightPaneRegistration): () => void;
  unregister(kind: RightPaneKind): void;
  get(kind: RightPaneKind): RightPaneRegistration | undefined;
  has(kind: RightPaneKind): boolean;
  list(): readonly RightPaneRegistration[];
  clear(): void;
}

/**
 * @primitive RightPaneRegistry
 * @invariants
 * - Maps `RightPaneKind` to `{ label, icon, allowMultiple, component }` without importing feature implementations.
 * - Views receive `RightPaneComponentProps` (`paneId` (required), `tabId`, `kind`, `hidden?`, `onClose`); `paneId` lets
 *   per-pane views (e.g. split browser panes with their own tab sessions) resolve their column explicitly.
 * - Reactive map updates notify `<RightSplitHost />` and `<PaneTabBar />` `+` menus immediately.
 * - Single-instance kinds (`allowMultiple: false`, e.g. `'side-chat'`, `'subagent-chat'`) are focused, not duplicated, by their openers.
 * @consumers `<RightSplitHost />`, `<PaneTabBar />`, browser/terminal/side-chat/file-explorer/context-inspector plugins, `'subagent-chat'` (`<SubagentSideChatPane />` via `AppShell.tsx`)
 */
export function createRightPaneRegistry(
  initialEntries: readonly RightPaneRegistration[] = [],
): RightPaneRegistry {
  const [entries, rawSetEntries] = createSignal<ReadonlyMap<RightPaneKind, RightPaneRegistration>>(
    new Map(initialEntries.map((entry) => [entry.kind, entry])),
    EXTERNAL_STORE_SIGNAL,
  );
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
 * @primitive rightPaneRegistry
 * @invariants
 * - Default singleton registry shared by workspace right-split consumers.
 * @consumers `<RightSplitHost />`, workspace view adapters
 */
export const rightPaneRegistry: RightPaneRegistry = createRightPaneRegistry();
