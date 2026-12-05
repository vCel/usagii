import { describe, expect, test } from 'bun:test';
import {
  applyUsageMeterOrder,
  DEFAULT_USAGE_RAIL_SETTINGS,
  resolveUsageMeterItems,
  resolveVisibleUsageMeters,
  setUsageMeterHidden,
  USAGE_RAIL_SETTINGS_MAX_IDS,
  USAGE_RAIL_SETTINGS_VERSION,
  usageRailSettingsSchema,
} from '../src/index';

function idList(count: number, prefix = 'meter'): string[] {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(`${prefix}-${index}`);
  }
  return ids;
}

interface TestMeter {
  readonly id: string;
  readonly label: string;
}

const registeredMeters: TestMeter[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'gemini', label: 'Gemini' },
  { id: 'codex', label: 'Codex' },
];

describe('usageRailSettingsSchema', () => {
  test('parses an empty record into the default settings', () => {
    expect(usageRailSettingsSchema.parse({})).toEqual({
      version: 1,
      order: [],
      hidden: [],
    });
    expect(usageRailSettingsSchema.parse({})).toEqual(DEFAULT_USAGE_RAIL_SETTINGS);
    expect(USAGE_RAIL_SETTINGS_VERSION).toBe(1);
    expect(USAGE_RAIL_SETTINGS_MAX_IDS).toBe(64);
  });

  test('deduplicates order and hidden ids in first-seen order', () => {
    const parsed = usageRailSettingsSchema.parse({
      order: ['claude', 'gemini', 'claude', 'codex', 'gemini'],
      hidden: ['gemini', 'gemini'],
    });
    expect(parsed.order).toEqual(['claude', 'gemini', 'codex']);
    expect(parsed.hidden).toEqual(['gemini']);
  });

  test('accepts 64 ids per list and rejects 65', () => {
    const ids = idList(USAGE_RAIL_SETTINGS_MAX_IDS);
    expect(usageRailSettingsSchema.safeParse({ order: ids }).success).toBe(true);
    expect(usageRailSettingsSchema.safeParse({ hidden: ids }).success).toBe(true);
    const tooMany = [...ids, 'meter-64'];
    expect(usageRailSettingsSchema.safeParse({ order: tooMany }).success).toBe(false);
    expect(usageRailSettingsSchema.safeParse({ hidden: tooMany }).success).toBe(false);
  });

  test('checks the 64-id cap before deduplicating (65 raw ids fail even with duplicates)', () => {
    const ids = idList(USAGE_RAIL_SETTINGS_MAX_IDS);
    const duped = [...ids, 'meter-0', 'meter-1'];
    expect(duped).toHaveLength(USAGE_RAIL_SETTINGS_MAX_IDS + 2);
    expect(usageRailSettingsSchema.safeParse({ order: duped }).success).toBe(false);
    expect(usageRailSettingsSchema.safeParse({ hidden: duped }).success).toBe(false);
  });

  test('measures id length in Unicode code points like zod v4 .max (64 astral chars pass, 129 fail)', () => {
    const crab = '\u{1F980}';
    expect(usageRailSettingsSchema.safeParse({ order: [crab.repeat(64)] }).success).toBe(true);
    expect(usageRailSettingsSchema.safeParse({ order: [crab.repeat(65)] }).success).toBe(true);
    expect(usageRailSettingsSchema.safeParse({ order: [crab.repeat(129)] }).success).toBe(false);
  });

  test.each(['', '   ', 'bad\u0000id'])(
    'rejects a blank or NUL-containing meter id: %s',
    (meterId) => {
      expect(usageRailSettingsSchema.safeParse({ order: [meterId] }).success).toBe(false);
      expect(usageRailSettingsSchema.safeParse({ hidden: [meterId] }).success).toBe(false);
    },
  );

  test('rejects an unsupported settings version', () => {
    expect(usageRailSettingsSchema.safeParse({ version: 2, order: [], hidden: [] }).success).toBe(
      false,
    );
  });

  test('rejects unknown keys', () => {
    expect(
      usageRailSettingsSchema.safeParse({ version: 1, order: [], hidden: [], extra: true }).success,
    ).toBe(false);
  });
});

describe('resolveUsageMeterItems and resolveVisibleUsageMeters', () => {
  test('puts known order ids first and appends the rest in registration order, all visible', () => {
    const items = resolveUsageMeterItems(registeredMeters, {
      order: ['codex', 'claude'],
      hidden: [],
    });
    expect(items.map((entry) => entry.item.id)).toEqual(['codex', 'claude', 'gemini']);
    expect(items.map((entry) => entry.hidden)).toEqual([false, false, false]);
  });

  test('flags hidden meters, including ones absent from order, and filters them from visible', () => {
    const settings = { order: ['claude'], hidden: ['gemini', 'codex'] };
    const items = resolveUsageMeterItems(registeredMeters, settings);
    expect(items.find((entry) => entry.item.id === 'gemini')).toEqual({
      item: { id: 'gemini', label: 'Gemini' },
      hidden: true,
    });
    expect(resolveVisibleUsageMeters(registeredMeters, settings).map((meter) => meter.id)).toEqual([
      'claude',
    ]);
  });

  test('ignores stale ids in settings without mutating them', () => {
    const settings = { order: ['claude', 'stale-order'], hidden: ['gemini', 'stale-hidden'] };
    const items = resolveUsageMeterItems(registeredMeters, settings);
    expect(items.map((entry) => entry.item.id)).toEqual(['claude', 'gemini', 'codex']);
    expect(items.map((entry) => entry.hidden)).toEqual([false, true, false]);
    expect(settings.order).toEqual(['claude', 'stale-order']);
    expect(settings.hidden).toEqual(['gemini', 'stale-hidden']);
  });
});

describe('applyUsageMeterOrder and setUsageMeterHidden', () => {
  test('prepends the active order, retains stale ids, and leaves hidden intact', () => {
    const prev = usageRailSettingsSchema.parse({
      order: ['a', 'stale-1', 'b', 'stale-2'],
      hidden: ['stale-hidden'],
    });
    const next = applyUsageMeterOrder(prev, ['b', 'a']);
    expect(next.order).toEqual(['b', 'a', 'stale-1', 'stale-2']);
    expect(next.hidden).toEqual(['stale-hidden']);
    expect(prev.order).toEqual(['a', 'stale-1', 'b', 'stale-2']);
    expect(prev.hidden).toEqual(['stale-hidden']);
  });

  test('dedupes the active order and caps the result at 64 ids', () => {
    const stale = idList(USAGE_RAIL_SETTINGS_MAX_IDS, 'stale');
    const prev = usageRailSettingsSchema.parse({ order: stale, hidden: [] });
    const next = applyUsageMeterOrder(prev, ['active', 'active']);
    expect(next.order.length).toBe(USAGE_RAIL_SETTINGS_MAX_IDS);
    expect(next.order).toEqual(['active', ...stale.slice(0, USAGE_RAIL_SETTINGS_MAX_IDS - 1)]);
  });

  test('adds a hidden id once, removes only it, and preserves stale ids throughout', () => {
    const prev = usageRailSettingsSchema.parse({
      order: ['claude', 'stale-order'],
      hidden: ['stale-hidden'],
    });
    const hidden = setUsageMeterHidden(prev, 'claude', true);
    expect(hidden.hidden).toEqual(['stale-hidden', 'claude']);
    expect(hidden.order).toEqual(['claude', 'stale-order']);
    expect(setUsageMeterHidden(hidden, 'claude', true).hidden).toEqual(['stale-hidden', 'claude']);
    const visible = setUsageMeterHidden(hidden, 'claude', false);
    expect(visible.hidden).toEqual(['stale-hidden']);
    expect(visible.order).toEqual(['claude', 'stale-order']);
  });
});
