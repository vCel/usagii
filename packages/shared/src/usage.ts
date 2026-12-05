import { z } from 'zod';

/** Current persisted shape version of {@link usageRailSettingsSchema}. */
export const USAGE_RAIL_SETTINGS_VERSION = 1 as const;
/** Maximum ids accepted per `order` / `hidden` list. */
export const USAGE_RAIL_SETTINGS_MAX_IDS = 64 as const;
/** Maximum length of one usage meter id. */
export const USAGE_RAIL_METER_ID_MAX_LEN = 128 as const;

function dedupeIds(ids: readonly string[]): string[] {
  return [...new Set(ids)];
}

/** A usage meter source id: non-blank, NUL-free, at most {@link USAGE_RAIL_METER_ID_MAX_LEN} chars. */
export const usageMeterIdSchema = z
  .string()
  .min(1)
  .max(USAGE_RAIL_METER_ID_MAX_LEN)
  .refine((value) => value.trim().length > 0 && !value.includes('\u0000'), {
    message: 'Usage meter id must be non-blank and NUL-free',
  });

const usageMeterIdListSchema = z
  .array(usageMeterIdSchema)
  .max(USAGE_RAIL_SETTINGS_MAX_IDS)
  .transform(dedupeIds);

/**
 * @primitive usageRailSettingsSchema
 * @invariants
 * - Strict persisted record `{ version: 1, order: string[], hidden: string[] }` holding the user's
 *   activity-rail usage meter order and visibility. It never carries quota values.
 * - `order` and `hidden` reject blank/NUL ids, cap wire input at `USAGE_RAIL_SETTINGS_MAX_IDS` (64)
 *   and deduplicate in first-seen order.
 * - Stale ids (sources not currently registered) stay valid and survive edits, so a source that
 *   disappears and returns keeps its slot and visibility.
 * @consumers `usage.settings.set` / `usage.settings.result` durable frames, engine `UsageRailStore`,
 *   UI `createUsageRailSettings`, `<UsageLimitRings />`, `<UsageSettingsPanel />`
 */
export const usageRailSettingsSchema = z.strictObject({
  version: z.literal(USAGE_RAIL_SETTINGS_VERSION).default(USAGE_RAIL_SETTINGS_VERSION),
  order: usageMeterIdListSchema.default([]),
  hidden: usageMeterIdListSchema.default([]),
});

/** Parsed usage rail preferences. */
export type UsageRailSettings = z.infer<typeof usageRailSettingsSchema>;
/** Wire/input shape of usage rail preferences (all fields optional). */
export type UsageRailSettingsInput = z.input<typeof usageRailSettingsSchema>;

/** Defaults: no explicit order, nothing hidden (every registered meter shows in registration order). */
export const DEFAULT_USAGE_RAIL_SETTINGS: UsageRailSettings = {
  version: USAGE_RAIL_SETTINGS_VERSION,
  order: [],
  hidden: [],
};

/** One registered meter with its resolved visibility. */
export interface ResolvedUsageMeterItem<T extends { readonly id: string }> {
  readonly item: T;
  readonly hidden: boolean;
}

type UsageRailOrderView = Pick<UsageRailSettings, 'order' | 'hidden'>;

/**
 * Orders registered meters by the user's preferences: ids in `settings.order` first (in that order),
 * then every other registered meter in registration order. Each item carries `hidden` from
 * `settings.hidden`. Stale ids are ignored in the output; `settings` is never mutated.
 */
export function resolveUsageMeterItems<T extends { readonly id: string }>(
  registered: readonly T[],
  settings: UsageRailOrderView,
): readonly ResolvedUsageMeterItem<T>[] {
  const byId = new Map<string, T>();
  for (const item of registered) {
    if (!byId.has(item.id)) byId.set(item.id, item);
  }
  const hiddenSet = new Set(settings.hidden);
  const placed = new Set<string>();
  const out: ResolvedUsageMeterItem<T>[] = [];
  const place = (item: T): void => {
    if (placed.has(item.id)) return;
    placed.add(item.id);
    out.push({ item, hidden: hiddenSet.has(item.id) });
  };
  for (const id of settings.order) {
    const item = byId.get(id);
    if (item) place(item);
  }
  for (const item of byId.values()) place(item);
  return out;
}

/** {@link resolveUsageMeterItems} without hidden meters, unwrapped to the items. */
export function resolveVisibleUsageMeters<T extends { readonly id: string }>(
  registered: readonly T[],
  settings: UsageRailOrderView,
): readonly T[] {
  return resolveUsageMeterItems(registered, settings)
    .filter((entry) => !entry.hidden)
    .map((entry) => entry.item);
}

/**
 * Returns new settings whose `order` starts with `activeOrderIds` (deduped), followed by stale ids from
 * `settings.order` that are not in it, capped at {@link USAGE_RAIL_SETTINGS_MAX_IDS}. `hidden` is kept.
 */
export function applyUsageMeterOrder(
  settings: UsageRailSettings,
  activeOrderIds: readonly string[],
): UsageRailSettings {
  const active = dedupeIds(activeOrderIds);
  const activeSet = new Set(active);
  const stale = settings.order.filter((id) => !activeSet.has(id));
  return usageRailSettingsSchema.parse({
    version: USAGE_RAIL_SETTINGS_VERSION,
    order: [...active, ...stale].slice(0, USAGE_RAIL_SETTINGS_MAX_IDS),
    hidden: [...settings.hidden],
  });
}

/**
 * Returns new settings with `meterId` added to (appended) or removed from `hidden`, preserving every other
 * id (including stale ones) in both lists. Adding to a full list drops the oldest hidden id.
 */
export function setUsageMeterHidden(
  settings: UsageRailSettings,
  meterId: string,
  hidden: boolean,
): UsageRailSettings {
  const rest = settings.hidden.filter((id) => id !== meterId);
  const nextHidden = hidden ? [...rest, meterId].slice(-USAGE_RAIL_SETTINGS_MAX_IDS) : rest;
  return usageRailSettingsSchema.parse({
    version: USAGE_RAIL_SETTINGS_VERSION,
    order: [...settings.order],
    hidden: nextHidden,
  });
}
