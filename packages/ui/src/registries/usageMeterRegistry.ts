import { type Accessor, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';
import type { UsageMeterBilling } from '../primitives/display/UsageMeter';

/** What a usage source measures: a provider subscription quota or a prepaid credit balance. */
export type UsageMeterSourceKind = 'quota' | 'credit';

/** One quota/credit window as reported by a real usage source. */
export interface UsageMeterWindowSpec {
  readonly label?: string;
  readonly pctLeft: number;
  readonly resetLabel: string;
}

/** A provider usage snapshot rendered by the activity-rail usage rings. Values come from a real source only. */
export interface ProviderUsageMeterEntry {
  readonly id: string;
  /** Key in `PROVIDER_ICON_CATALOG` (e.g. `'claude-subscription'`, `'gemini-subscription'`, `'openai'`). */
  readonly providerId: string;
  readonly label: string;
  readonly triggerAriaLabel?: string;
  readonly billing: UsageMeterBilling;
  /** Shorter quota window (e.g. 5-hour). Omit to remove the top short arc cleanly. */
  readonly shortLimit?: UsageMeterWindowSpec;
  /** Weekly quota window (in `'quota'` mode) or fallback prepaid credit balance (in `'credit'` mode). */
  readonly weeklyLimit?: UsageMeterWindowSpec;
  /** Prepaid credit balance (in `'credit'` mode); preferred over `weeklyLimit` when set. */
  readonly creditBalance?: UsageMeterWindowSpec;
  /** Optional monthly quota window rendered as a concentric outer ring. */
  readonly monthlyLimit?: UsageMeterWindowSpec;
  /** When enabled, depleting the outer monthly limit (or weekly/credit cap) morphs the outer ring to blue dashed overflow. */
  readonly overflowEnabled?: boolean;
  readonly overflowSpend?: string;
  readonly sessionSpend?: string;
  readonly monthSpend?: string;
  readonly sevenDaySpend?: readonly number[];
}

/** Registration descriptor for one usage source. */
export interface UsageMeterRegistration {
  /** Stable source id; the key persisted in the user's rail order/visibility preferences. */
  readonly id: string;
  /** Key in `PROVIDER_ICON_CATALOG`, used for the source's icon even before data arrives. */
  readonly providerId: string;
  /** Display name shown in Settings › Usage even when `meter()` is `null`. */
  readonly label: string;
  readonly sourceKind: UsageMeterSourceKind;
  /** Reactive meter snapshot; `null` means "no data yet" (omitted from the rail, listed in Settings). */
  readonly meter: Accessor<ProviderUsageMeterEntry | null>;
}

/** Reactive registry API for usage meter sources. */
export interface UsageMeterRegistry {
  register(entry: UsageMeterRegistration): () => void;
  unregister(id: string): void;
  get(id: string): UsageMeterRegistration | undefined;
  has(id: string): boolean;
  list(): readonly UsageMeterRegistration[];
  clear(): void;
}

/**
 * @primitive UsageMeterRegistry
 * @invariants
 * - Maps a source `id` to `{ providerId, label, sourceKind, meter }` without importing provider or feature code.
 * - `list()` is reactive and keeps registration order; re-registering an `id` replaces it in its existing slot.
 * - The disposer returned by `register` removes only that exact registration; a superseded disposer is a no-op.
 * - A `null` `meter()` is "no data": consumers must not fabricate quota values for it.
 * @consumers `<UsageLimitRings />` (activity rail), `<UsageSettingsPanel />`, future provider quota/credit adapters
 */
export function createUsageMeterRegistry(
  initialEntries: readonly UsageMeterRegistration[] = [],
): UsageMeterRegistry {
  const [entries, rawSetEntries] = createSignal<ReadonlyMap<string, UsageMeterRegistration>>(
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
          if (prev.get(entry.id) !== entry) return prev;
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
      setEntries((prev) => (prev.size === 0 ? prev : new Map()));
    },
  };
}

/**
 * @primitive usageMeterRegistry
 * @invariants
 * - Default singleton; ships with zero registrations because no real provider quota source exists yet.
 * @consumers `AppShell.tsx` (rail + Settings › Usage), future provider usage adapters
 */
export const usageMeterRegistry: UsageMeterRegistry = createUsageMeterRegistry();
