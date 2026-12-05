import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { resolveRailUsageMeters } from '../src/features/usage/railMeters';
import { createUsageRailSettings } from '../src/lib/usage-rail-settings';
import { UsageSettingsPanel } from '../src/pages/UsageSettingsPanel';
import type { ProviderUsageMeterEntry, UsageMeterRegistration } from '../src/registries';

afterEach(() => cleanup());

function meter(id: string, label: string): ProviderUsageMeterEntry {
  return {
    id,
    providerId: 'claude-subscription',
    label,
    billing: 'quota',
    weeklyLimit: { pctLeft: 50, resetLabel: '2d' },
  };
}

const SOURCES: readonly UsageMeterRegistration[] = [
  {
    id: 'claude-quota',
    providerId: 'claude-subscription',
    label: 'Claude',
    sourceKind: 'quota',
    meter: () => meter('claude-quota', 'Claude'),
  },
  {
    id: 'openrouter-credit',
    providerId: 'openrouter',
    label: 'OpenRouter',
    sourceKind: 'credit',
    meter: () => null,
  },
];

describe('UsageSettingsPanel', () => {
  test('shows the empty state when no usage sources are registered', () => {
    const view = render(() => (
      <UsageSettingsPanel
        store={createUsageRailSettings()}
        sources={() => []}
        tokensSaved={() => 0}
        locale="en"
      />
    ));
    expect(view.getByText('No usage sources connected yet.')).toBeTruthy();
    expect(view.container.querySelector('ol')).toBeNull();
  });

  test('lists sources with kind and "No data yet", toggles visibility and reorders', () => {
    const store = createUsageRailSettings();
    const view = render(() => (
      <UsageSettingsPanel
        store={store}
        sources={() => SOURCES}
        tokensSaved={() => 10}
        locale="en"
      />
    ));
    expect(view.getByText('Subscription quota')).toBeTruthy();
    expect(view.getByText('Prepaid credit')).toBeTruthy();
    expect(view.getByText('No data yet')).toBeTruthy();

    const toggle = view.getByRole('switch', { name: 'Show Claude in the activity rail' });
    fireEvent.click(toggle);
    expect(store.settings().hidden).toEqual(['claude-quota']);

    fireEvent.click(view.getByRole('button', { name: 'Move OpenRouter up' }));
    expect(store.settings().order).toEqual(['openrouter-credit', 'claude-quota']);
    const rows = Array.from(view.container.querySelectorAll('[data-reorder-item-id]')).map((el) =>
      el.getAttribute('data-reorder-item-id'),
    );
    expect(rows).toEqual(['openrouter-credit', 'claude-quota']);
  });

  test('controls are disabled until preferences load over IPC', () => {
    const store = createUsageRailSettings({
      getUsageRailSettings: () => new Promise(() => undefined),
      setUsageRailSettings: async (settings) => ({ settings }),
    });
    const view = render(() => (
      <UsageSettingsPanel store={store} sources={() => SOURCES} tokensSaved={() => 0} locale="en" />
    ));
    expect(view.getByText('Loading saved preferences…')).toBeTruthy();
    const toggle = view.getByRole('switch', {
      name: 'Show Claude in the activity rail',
    }) as HTMLButtonElement;
    expect(toggle.disabled || toggle.getAttribute('aria-disabled') === 'true').toBe(true);
  });
});

describe('resolveRailUsageMeters', () => {
  test('applies order and hidden, skips null meters, and waits for hydration', () => {
    const [settings] = createSignal({ order: ['openrouter-credit', 'claude-quota'], hidden: [] });
    expect(resolveRailUsageMeters(SOURCES, settings(), false)).toEqual([]);
    expect(resolveRailUsageMeters(SOURCES, settings(), true).map((m) => m.id)).toEqual([
      'claude-quota',
    ]);
    expect(resolveRailUsageMeters(SOURCES, { order: [], hidden: ['claude-quota'] }, true)).toEqual(
      [],
    );
    expect(resolveRailUsageMeters([], { order: [], hidden: [] }, true)).toEqual([]);
  });
});
