import type { JSX } from '@solidjs/web';
import { type Component, createSignal } from 'solid-js';
import { EXTERNAL_STORE_SIGNAL, syncFlush } from '../lib/sync-signal';

/** One of the seven themed tints of the retired binder layout; accepted but no longer drawn. */
export type SettingsSectionTint = 1 | 2 | 3 | 4 | 5 | 6 | 7;

/** Navigation group a section is listed under; `label` is its visible, non-interactive heading. */
export interface SettingsGroup {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

/** A searchable setting inside a section; `id` matches the row's `data-setting-id`. */
export interface SettingsSearchEntry {
  readonly id: string;
  readonly label: string;
  readonly keywords?: readonly string[];
}

/** Registration for one Settings section (one navigation row + its page). */
export interface SettingsSectionRegistration<TId extends string = string> {
  readonly id: TId;
  /** Use a getter (`get label() { return t(...) }`) to stay locale-reactive. */
  readonly label: string;
  readonly description?: string;
  readonly icon?: () => JSX.Element;
  readonly group?: SettingsGroup;
  /** @deprecated Binder colour band, no longer drawn; remove once consumers stop passing it. */
  readonly tint?: SettingsSectionTint;
  readonly component: Component;
  readonly entries?: readonly SettingsSearchEntry[];
}

/** One search hit: a section, or a setting inside it. */
export interface SettingsSearchHit<TId extends string = string> {
  readonly sectionId: TId;
  readonly sectionLabel: string;
  /** Absent when the section itself matched. */
  readonly entryId?: string;
  readonly label: string;
}

/** Reactive registry API for Settings sections. */
export interface SettingsRegistry<TId extends string = string> {
  register(entry: SettingsSectionRegistration<TId>): () => void;
  get(id: TId): SettingsSectionRegistration<TId> | undefined;
  list(): readonly SettingsSectionRegistration<TId>[];
  /** Distinct groups of the registered sections, in first-seen order. */
  groups(): readonly SettingsGroup[];
  search(query: string): readonly SettingsSearchHit<TId>[];
}

const normalize = (value: string): string => value.toLocaleLowerCase().trim();

/**
 * @primitive SettingsRegistry
 * @invariants
 * - Ordered sections (`id`, `label`, optional `description`, `icon`, `group`) plus searchable setting entries;
 *   registration order is navigation order. Re-registering an `id` replaces it in place.
 * - `groups()` derives the navigation groups from sections, first-seen order, each group listed once.
 * - `search()` matches case-insensitively on section labels, entry labels and keywords; section hits come before
 *   entry hits, and an empty query returns no hits.
 * - Holds no DOM or layout; `<IndexTabsHost />` renders it. Zero `features/*` imports.
 * @consumers `AppShell.tsx` Settings hub (`<IndexTabsHost />`), future plugin-contributed settings sections
 */
export function createSettingsRegistry<TId extends string = string>(
  initialEntries: readonly SettingsSectionRegistration<TId>[] = [],
): SettingsRegistry<TId> {
  const [entries, rawSetEntries] = createSignal<readonly SettingsSectionRegistration<TId>[]>(
    initialEntries,
    EXTERNAL_STORE_SIGNAL,
  );
  const setEntries: typeof rawSetEntries = (next) => syncFlush(() => rawSetEntries(next));

  return {
    register(entry) {
      setEntries((prev) => {
        const index = prev.findIndex((candidate) => candidate.id === entry.id);
        if (index < 0) return [...prev, entry];
        const next = [...prev];
        next[index] = entry;
        return next;
      });
      return () => setEntries((prev) => prev.filter((candidate) => candidate !== entry));
    },
    get(id) {
      return entries().find((candidate) => candidate.id === id);
    },
    list() {
      return entries();
    },
    groups() {
      const seen = new Map<string, SettingsGroup>();
      for (const section of entries()) {
        if (section.group && !seen.has(section.group.id)) seen.set(section.group.id, section.group);
      }
      return [...seen.values()];
    },
    search(query) {
      const needle = normalize(query);
      if (needle.length === 0) return [];
      const sections: SettingsSearchHit<TId>[] = [];
      const settings: SettingsSearchHit<TId>[] = [];
      for (const section of entries()) {
        if (normalize(section.label).includes(needle)) {
          sections.push({
            sectionId: section.id,
            sectionLabel: section.label,
            label: section.label,
          });
        }
        for (const entry of section.entries ?? []) {
          const haystack = [entry.label, ...(entry.keywords ?? [])].map(normalize);
          if (haystack.some((value) => value.includes(needle))) {
            settings.push({
              sectionId: section.id,
              sectionLabel: section.label,
              entryId: entry.id,
              label: entry.label,
            });
          }
        }
      }
      return [...sections, ...settings];
    },
  };
}
