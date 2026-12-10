import { describe, expect, test } from 'bun:test';
import { createRoot, createTrackedEffect, flush } from 'solid-js';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import {
  createUsageMeterRegistry,
  type ProviderUsageMeterEntry,
  type UsageMeterRegistration,
  usageMeterRegistry,
} from '../src/registries';

function makeEntry(
  id: string,
  providerId: string,
  billing: ProviderUsageMeterEntry['billing'],
): ProviderUsageMeterEntry {
  return {
    id,
    providerId,
    label: id,
    billing,
    weeklyLimit: { pctLeft: 75, resetLabel: 'Resets in 3d' },
  };
}

describe('usageMeterRegistry', () => {
  test('default singleton ships empty with zero fabricated sources', () => {
    expect(usageMeterRegistry.list()).toEqual([]);
  });

  test('registers entries in order, replaces in place, and invalidates superseded disposers', () => {
    const registry = createUsageMeterRegistry();
    const claudeV1: UsageMeterRegistration = {
      id: 'claude-quota',
      providerId: 'claude-subscription',
      label: 'Claude',
      sourceKind: 'quota',
      meter: () => makeEntry('claude-quota', 'claude-subscription', 'quota'),
    };
    const openrouter: UsageMeterRegistration = {
      id: 'openrouter-credit',
      providerId: 'openrouter',
      label: 'OpenRouter',
      sourceKind: 'credit',
      meter: () => makeEntry('openrouter-credit', 'openrouter', 'credit'),
    };

    const disposeClaudeV1 = registry.register(claudeV1);
    registry.register(openrouter);

    expect(registry.has('claude-quota')).toBe(true);
    expect(registry.has('openrouter-credit')).toBe(true);
    expect(registry.get('claude-quota')).toBe(claudeV1);
    expect(registry.get('openrouter-credit')).toBe(openrouter);
    expect(registry.list().map((entry) => entry.id)).toEqual(['claude-quota', 'openrouter-credit']);

    const claudeV2: UsageMeterRegistration = {
      id: 'claude-quota',
      providerId: 'claude-subscription',
      label: 'Claude',
      sourceKind: 'quota',
      meter: () => ({
        ...makeEntry('claude-quota', 'claude-subscription', 'quota'),
        label: 'Claude v2',
      }),
    };
    const disposeClaudeV2 = registry.register(claudeV2);

    expect(registry.list().map((entry) => entry.id)).toEqual(['claude-quota', 'openrouter-credit']);
    expect(registry.get('claude-quota')).toBe(claudeV2);
    expect(registry.get('claude-quota')?.meter()?.label).toBe('Claude v2');

    disposeClaudeV1();
    expect(registry.has('claude-quota')).toBe(true);
    expect(registry.get('claude-quota')).toBe(claudeV2);

    disposeClaudeV2();
    expect(registry.has('claude-quota')).toBe(false);
    expect(registry.list().map((entry) => entry.id)).toEqual(['openrouter-credit']);
  });

  test('keeps null meter sources registered and exposes updates reactively', () => {
    const registry = createUsageMeterRegistry();
    const [entry, setEntry] = createSignal<ProviderUsageMeterEntry | null>(null);

    registry.register({
      id: 'codex-quota',
      providerId: 'openai',
      label: 'Codex',
      sourceKind: 'quota',
      meter: entry,
    });

    const snapshots: Array<string | null> = [];
    const dispose = createRoot((rootDispose) => {
      createTrackedEffect(() => {
        snapshots.push(registry.get('codex-quota')?.meter()?.label ?? null);
      });
      return rootDispose;
    });
    flush();

    try {
      expect(registry.has('codex-quota')).toBe(true);
      expect(registry.list().map((item) => item.id)).toEqual(['codex-quota']);
      expect(registry.get('codex-quota')?.meter()).toBeNull();
      expect(snapshots).toEqual([null]);

      setEntry(makeEntry('codex-quota', 'openai', 'quota'));
      expect(registry.get('codex-quota')?.meter()?.label).toBe('codex-quota');
      expect(snapshots).toEqual([null, 'codex-quota']);
    } finally {
      dispose();
    }
  });

  test('reactively updates list() on register, disposer, unregister, and clear inside createRoot', () => {
    const registry = createUsageMeterRegistry();
    const observed: string[][] = [];

    const disposeRoot = createRoot((rootDispose) => {
      createTrackedEffect(() => {
        observed.push(registry.list().map((entry) => entry.id));
      });
      return rootDispose;
    });
    flush();

    try {
      const disposeA = registry.register({
        id: 'source-a',
        providerId: 'provider-a',
        label: 'Source a',
        sourceKind: 'quota',
        meter: () => makeEntry('source-a', 'claude-subscription', 'quota'),
      });
      registry.register({
        id: 'source-b',
        providerId: 'provider-b',
        label: 'Source b',
        sourceKind: 'credit',
        meter: () => makeEntry('source-b', 'openrouter', 'credit'),
      });
      registry.register({
        id: 'source-c',
        providerId: 'provider-c',
        label: 'Source c',
        sourceKind: 'quota',
        meter: () => makeEntry('source-c', 'gemini-subscription', 'quota'),
      });

      disposeA();
      expect(registry.has('source-a')).toBe(false);
      expect(registry.get('source-a')).toBeUndefined();

      registry.unregister('source-b');
      expect(registry.has('source-b')).toBe(false);
      expect(registry.get('source-b')).toBeUndefined();

      registry.clear();
      expect(registry.has('source-c')).toBe(false);
      expect(registry.get('source-c')).toBeUndefined();
      expect(registry.list()).toEqual([]);

      expect(observed).toEqual([
        [],
        ['source-a'],
        ['source-a', 'source-b'],
        ['source-a', 'source-b', 'source-c'],
        ['source-b', 'source-c'],
        ['source-c'],
        [],
      ]);
    } finally {
      disposeRoot();
    }
  });
});
