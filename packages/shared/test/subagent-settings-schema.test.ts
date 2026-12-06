import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  DEFAULT_SUBAGENT_PROFILES,
  isSubagentInheritHarnessId,
  isSubagentProfileEnabled,
  normalizeSubagentHarnessId,
  SUBAGENT_INHERIT_HARNESS_ID,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  subagentOrchestrationSettingsSchema,
  subagentProfileSchema,
} from '../src/subagents';

describe("subagent 'inherit' harness sentinel", () => {
  test("the explore default uses 'inherit' and no default profile carries 'direct-api'", () => {
    expect(SUBAGENT_INHERIT_HARNESS_ID).toBe('inherit');
    expect(DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'explore')?.harnessId).toBe('inherit');
    expect(DEFAULT_SUBAGENT_PROFILES.some((p) => p.harnessId === 'direct-api')).toBe(false);
  });

  test("normalizeSubagentHarnessId maps legacy 'direct-api' to 'inherit' and keeps others", () => {
    expect(normalizeSubagentHarnessId('direct-api')).toBe('inherit');
    expect(normalizeSubagentHarnessId('inherit')).toBe('inherit');
    expect(normalizeSubagentHarnessId('codex')).toBe('codex');
    expect(isSubagentInheritHarnessId('direct-api')).toBe(true);
    expect(isSubagentInheritHarnessId('inherit')).toBe(true);
    expect(isSubagentInheritHarnessId('opencode')).toBe(false);
  });

  test("the profile and settings schemas accept a legacy 'direct-api' payload but emit 'inherit'", () => {
    const explore = DEFAULT_SUBAGENT_PROFILES[0];
    if (!explore) throw new Error('missing default profile');
    const legacy = { ...explore, harnessId: 'direct-api' };
    expect(subagentProfileSchema.parse(legacy).harnessId).toBe('inherit');
    const settings = subagentOrchestrationSettingsSchema.parse({
      profiles: [legacy, ...DEFAULT_SUBAGENT_PROFILES.slice(1)],
    });
    expect(settings.profiles[0]?.harnessId).toBe('inherit');
    expect(JSON.stringify(settings)).not.toContain('direct-api');
  });
});

describe('subagentOrchestrationSettingsSchema profile id uniqueness', () => {
  test('accepts the default settings', () => {
    expect(
      subagentOrchestrationSettingsSchema.safeParse(DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS)
        .success,
    ).toBe(true);
  });

  test('rejects duplicate profile ids (the store upsert would silently keep only the last)', () => {
    const explore = DEFAULT_SUBAGENT_PROFILES[0];
    if (!explore) throw new Error('missing default profile');
    const result = subagentOrchestrationSettingsSchema.safeParse({
      enableSubagents: false,
      maxConcurrency: 2,
      profiles: [explore, { ...explore, name: 'Explore 2' }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path.join('.') === 'profiles.1.id')).toBe(
        true,
      );
    }
  });
});

describe('subagentOrchestrationSettingsSchema enableSubagents + maxConcurrency', () => {
  const profiles = [...DEFAULT_SUBAGENT_PROFILES];

  test('defaults: enabled, maxConcurrency 4', () => {
    expect(DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.enableSubagents).toBe(true);
    expect(DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.maxConcurrency).toBe(4);
    expect(SUBAGENT_MIN_SWARM_CONCURRENCY).toBe(1);
    expect(SUBAGENT_MAX_SWARM_CONCURRENCY).toBe(4);
    const parsed = subagentOrchestrationSettingsSchema.parse({ profiles });
    expect(parsed.enableSubagents).toBe(true);
    expect(parsed.maxConcurrency).toBe(4);
  });

  test('accepts maxConcurrency 1..4 and rejects 0 / 5', () => {
    for (const maxConcurrency of [1, 2, 3, 4]) {
      expect(
        subagentOrchestrationSettingsSchema.safeParse({
          enableSubagents: true,
          maxConcurrency,
          profiles,
        }).success,
      ).toBe(true);
    }
    for (const maxConcurrency of [0, 5]) {
      expect(
        subagentOrchestrationSettingsSchema.safeParse({
          enableSubagents: true,
          maxConcurrency,
          profiles,
        }).success,
      ).toBe(false);
    }
  });

  test('rejects the removed allowSwarm field and a non-boolean enableSubagents', () => {
    expect(
      subagentOrchestrationSettingsSchema.safeParse({
        enableSubagents: true,
        allowSwarm: true,
        maxConcurrency: 2,
        profiles,
      }).success,
    ).toBe(false);
    expect(
      subagentOrchestrationSettingsSchema.safeParse({
        enableSubagents: 1,
        maxConcurrency: 2,
        profiles,
      }).success,
    ).toBe(false);
  });

  test('reads the pre-rename enabled key as enableSubagents and never emits enabled', () => {
    const legacy = subagentOrchestrationSettingsSchema.parse({
      enabled: true,
      maxConcurrency: 2,
      profiles,
    });
    expect(legacy.enableSubagents).toBe(true);
    expect(Object.hasOwn(legacy, 'enabled')).toBe(false);
    expect(JSON.stringify(legacy)).not.toContain('"enabled"');

    // An explicit current key wins over the legacy one.
    const both = subagentOrchestrationSettingsSchema.parse({
      enabled: false,
      enableSubagents: true,
      maxConcurrency: 2,
      profiles,
    });
    expect(both.enableSubagents).toBe(true);
    expect(Object.hasOwn(both, 'enabled')).toBe(false);
  });
});

describe('per-profile enabled switch', () => {
  const first = DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles[0];
  if (!first) throw new Error('missing default profile');
  const base = first;

  test('absent or true means enabled; only an explicit false disables', () => {
    expect(isSubagentProfileEnabled(base)).toBe(true);
    expect('enabled' in base).toBe(false);
    expect(isSubagentProfileEnabled({ enabled: true })).toBe(true);
    expect(isSubagentProfileEnabled({ enabled: false })).toBe(false);
  });

  test('the schema accepts a boolean and rejects anything else', () => {
    expect(subagentProfileSchema.parse({ ...base, enabled: false }).enabled).toBe(false);
    expect(subagentProfileSchema.safeParse({ ...base, enabled: 'no' }).success).toBe(false);
    expect(subagentProfileSchema.safeParse({ ...base, enabled: 0 }).success).toBe(false);
  });
});
