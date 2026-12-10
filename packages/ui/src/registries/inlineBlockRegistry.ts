import { type Component, createSignal, flush } from 'solid-js';

/** Stream-embedded inline card block kinds (including SEP-1865 `ui://` MCP App resources). */
export type InlineBlockKind =
  | 'reasoning-pill'
  | 'subagent-card'
  | 'inline-diff'
  | 'inline_question'
  | 'approval-gate'
  | 'checklist'
  | 'ephemeral-secret'
  | 'jit-tool-install'
  | 'jit_install'
  | 'mcp-ui'
  | 'genui-block'
  | (string & {});

/** Props passed to every component mounted inside `<InlineBlockHost />`. */
export interface InlineBlockComponentProps<TPayload = unknown> {
  readonly id: string;
  readonly kind: InlineBlockKind;
  readonly resourceUri?: string;
  readonly payload: TPayload;
}

/** Registration descriptor for an inline stream block or `ui://` MCP resource handler. */
export interface InlineBlockRegistration<TPayload = unknown> {
  readonly kind: InlineBlockKind;
  readonly label: string;
  readonly matchesUriPrefix?: string;
  readonly component: Component<InlineBlockComponentProps<TPayload>>;
}

/** Reactive registry API for inline stream cards. */
export interface InlineBlockRegistry {
  register<TPayload = unknown>(entry: InlineBlockRegistration<TPayload>): () => void;
  unregister(kind: InlineBlockKind): void;
  get(kind: InlineBlockKind): InlineBlockRegistration | undefined;
  resolve(kind: InlineBlockKind, resourceUri?: string): InlineBlockRegistration | undefined;
  has(kind: InlineBlockKind): boolean;
  list(): readonly InlineBlockRegistration[];
  clear(): void;
}

/**
 * @primitive InlineBlockRegistry
 * @invariants
 * - Maps `InlineBlockKind` and optional `ui://` URI prefixes to stream card components.
 * - `resolve(kind, resourceUri)` prefers exact `kind` match and falls back to matching `matchesUriPrefix`.
 * @consumers `<InlineBlockHost />`, `<CollapsibleCard />`, chat stream renderers
 */
export function createInlineBlockRegistry(
  initialEntries: readonly InlineBlockRegistration[] = [],
): InlineBlockRegistry {
  const [entries, rawSetEntries] = createSignal<
    ReadonlyMap<InlineBlockKind, InlineBlockRegistration>
  >(new Map(initialEntries.map((entry) => [entry.kind, entry])));
  const setEntries: typeof rawSetEntries = (next) => flush(() => rawSetEntries(next));

  return {
    register<TPayload = unknown>(entry: InlineBlockRegistration<TPayload>) {
      setEntries((prev) => {
        const next = new Map(prev);
        next.set(entry.kind, entry as InlineBlockRegistration);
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
    resolve(kind, resourceUri) {
      const map = entries();
      const direct = map.get(kind);
      if (direct) return direct;
      if (!resourceUri) return undefined;
      for (const candidate of map.values()) {
        if (candidate.matchesUriPrefix && resourceUri.startsWith(candidate.matchesUriPrefix)) {
          return candidate;
        }
      }
      return undefined;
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
 * @primitive inlineBlockRegistry
 * @invariants
 * - Default singleton registry for stream-embedded UI blocks.
 * @consumers `<InlineBlockHost />`
 */
export const inlineBlockRegistry: InlineBlockRegistry = createInlineBlockRegistry();
