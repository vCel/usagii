import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type SubagentOrchestrationSettings,
} from '@usagii/shared';
import { createSubagentSettings, type SubagentSettingsIpcPort } from '../src/lib/subagent-settings';
import { SubagentsSettingsPanel } from '../src/pages/SubagentsSettingsPanel';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

const flush = () => Bun.sleep(5);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const saved: SubagentOrchestrationSettings = {
  ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  enableSubagents: false,
  maxConcurrency: 4,
};

describe('Settings -> Subagents panel', () => {
  afterEach(() => {
    cleanup();
  });

  test('renders Overview by default with Enable switch, Max Parallel Workers, and role tabs (no Allow Swarm)', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole, getByText, queryByText } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));

    expect(container.querySelector('[data-subagents-settings="true"]')).toBeTruthy();
    expect(container.querySelector('[data-subagent-overview="true"]')).toBeTruthy();
    expect(getByText('Subagents')).toBeTruthy();
    expect(queryByText('Allow Swarm')).toBeNull();
    // On by default.
    expect(getByRole('switch', { name: 'Enable Subagents' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(getByRole('group', { name: 'Max Parallel Workers' })).toBeTruthy();
    expect(getByRole('tab', { name: /Overview/ })).toBeTruthy();
    for (const name of ['Explore', 'Implement', 'Review', 'Verify']) {
      expect(getByRole('tab', { name })).toBeTruthy();
    }
    expect(container.querySelector('[data-setting-id="subagents.enabled"]')).toBeTruthy();
    expect(container.querySelector('[data-setting-id="subagents.maxConcurrency"]')).toBeTruthy();
  });

  test('the explore role shows "Inherit current" and no Direct API option, even for an unnormalised legacy value', async () => {
    const fresh = createSubagentSettings(makeMemoryStorage());
    const first = render(() => <SubagentsSettingsPanel store={fresh} locale="en" />);
    fireEvent.click(first.getByRole('tab', { name: 'Explore' }));
    expect(first.container.textContent).toContain('Inherit current');
    expect(first.container.textContent).not.toContain('Direct API');
    expect(first.container.textContent).not.toContain('In-Process');
    first.unmount();

    const legacy = {
      ...saved,
      profiles: saved.profiles.map((p) =>
        p.id === 'explore' ? { ...p, harnessId: 'direct-api' } : p,
      ),
    } as SubagentOrchestrationSettings;
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({ settings: legacy, isDefault: false }),
      setSubagentSettings: async (next) => ({ settings: next, isDefault: false }),
    };
    const store = createSubagentSettings(makeMemoryStorage(), ipc, { schedule: () => {} });
    await store.syncFromEngine();
    const second = render(() => <SubagentsSettingsPanel store={store} locale="ja" />);
    fireEvent.click(second.getByRole('tab', { name: 'Explore' }));
    expect(second.container.textContent).toContain('現在のハーネスを継承');
    expect(second.container.textContent).not.toContain('direct-api');
    expect(second.container.textContent).not.toContain('Direct API');
  });

  test('disables controls and shows a loading caption until hydrated from SQLite', async () => {
    const gate = deferred<{ settings: SubagentOrchestrationSettings; isDefault: boolean }>();
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: () => gate.promise,
      setSubagentSettings: async (next) => ({ settings: next, isDefault: false }),
    };
    const store = createSubagentSettings(makeMemoryStorage(), ipc, { schedule: () => {} });
    const { getByRole, getByText, queryByText } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));

    const enableSwitch = getByRole('switch', { name: 'Enable Subagents' }) as HTMLButtonElement;
    const addBtn = getByRole('button', { name: 'New subagent' }) as HTMLButtonElement;
    expect(enableSwitch.disabled).toBe(true);
    expect(addBtn.disabled).toBe(true);
    expect(getByText('Loading saved settings…')).toBeTruthy();

    gate.resolve({ settings: { ...saved, enableSubagents: true }, isDefault: false });
    await flush();

    expect(store.hydrated()).toBe(true);
    expect(queryByText('Loading saved settings…')).toBeNull();
    expect(enableSwitch.disabled).toBe(false);
    expect(addBtn.disabled).toBe(false);
    expect(enableSwitch.getAttribute('aria-checked')).toBe('true');
  });

  test('toggling Enable calls the store and unlocks the worker stepper', async () => {
    const setCalls: SubagentOrchestrationSettings[] = [];
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({ settings: saved, isDefault: false }),
      setSubagentSettings: async (next) => {
        setCalls.push(next);
        return { settings: next, isDefault: false };
      },
    };
    const store = createSubagentSettings(makeMemoryStorage(), ipc, { schedule: () => {} });
    await store.syncFromEngine();
    const { getByRole } = render(() => <SubagentsSettingsPanel store={store} locale="en" />);

    const decrease = getByRole('button', {
      name: 'Decrease Max Parallel Workers',
    }) as HTMLButtonElement;
    expect(decrease.disabled).toBe(true);

    fireEvent.click(getByRole('switch', { name: 'Enable Subagents' }));
    expect(store.settings().enableSubagents).toBe(true);
    expect(decrease.disabled).toBe(false);

    fireEvent.click(decrease);
    expect(store.settings().maxConcurrency).toBe(3);
    await flush();
    expect(setCalls.at(-1)).toMatchObject({ enableSubagents: true, maxConcurrency: 3 });
  });

  test('shows an inline error when a background write fails', async () => {
    const ipc: SubagentSettingsIpcPort = {
      getSubagentSettings: async () => ({ settings: saved, isDefault: false }),
      setSubagentSettings: async () => {
        throw new Error('sqlite busy');
      },
    };
    const store = createSubagentSettings(makeMemoryStorage(), ipc, { schedule: () => {} });
    await store.syncFromEngine();
    const { getByRole, queryByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    expect(queryByRole('alert')).toBeNull();

    const enableSwitch = getByRole('switch', { name: 'Enable Subagents' });
    fireEvent.click(enableSwitch);
    await flush();

    expect(store.lastError()).toBe('write_failed');
    expect(getByRole('alert').textContent).toContain('Couldn’t save subagent settings');
    expect(enableSwitch.getAttribute('aria-checked')).toBe('false');
  });

  test('shows an inline error when a local save is rejected', () => {
    const storage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota exceeded');
      },
    };
    const store = createSubagentSettings(storage);
    const { getByRole } = render(() => <SubagentsSettingsPanel store={store} locale="en" />);

    fireEvent.click(getByRole('switch', { name: 'Enable Subagents' }));
    expect(store.settings().enableSubagents).toBe(true);
    expect(getByRole('alert').textContent).toContain('Couldn’t save subagent settings');
  });

  test('split view: selecting a role shows About, composer Model picker, Fallbacks, Behavior, Tools and Hooks', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole, queryByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    // Overview is selected by default; ArrowDown moves to Explore.
    fireEvent.keyDown(getByRole('tab', { name: /Overview/ }), { key: 'ArrowDown' });
    expect(getByRole('tab', { name: 'Explore' }).getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-subagent-role-editor="explore"]')).not.toBeNull();
    // Built-in roles cannot be deleted.
    expect(queryByRole('button', { name: 'Delete' })).toBeNull();

    // Subagents are on by default; select Review.
    fireEvent.click(getByRole('tab', { name: 'Review' }));
    expect(getByRole('region', { name: 'Review' })).toBeTruthy();

    expect(container.querySelector('#subagent-profile-name-review')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-description-review')).not.toBeNull();
    expect(container.querySelector('[data-subagent-model-picker="review"]')).not.toBeNull();
    expect(container.querySelector('[data-subagent-fallbacks="review"]')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-max-turns-review')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-workspace-review')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-instructions-review')).not.toBeNull();

    // Removing a tool via TagChipInput persists and keeps the editor mounted.
    const editorBefore = container.querySelector('[data-subagent-role-editor="review"]');
    fireEvent.click(getByRole('button', { name: 'Remove git_log' }));
    expect(store.settings().profiles.find((p) => p.id === 'review')?.allowedTools).not.toContain(
      'git_log',
    );
    expect(container.querySelector('[data-subagent-role-editor="review"]')).toBe(editorBefore);
  });

  test('each role has an Enabled switch (on by default) that turns that one role off and back on', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    fireEvent.click(getByRole('tab', { name: 'Review' }));
    expect(
      container.querySelector('[data-setting-id="subagents.profile.review.enabled"]'),
    ).not.toBeNull();
    const roleSwitch = getByRole('switch', { name: 'Enabled' });
    expect(roleSwitch.getAttribute('aria-checked')).toBe('true');

    fireEvent.click(roleSwitch);
    expect(store.settings().profiles.find((p) => p.id === 'review')?.enabled).toBe(false);
    expect(store.settings().profiles.find((p) => p.id === 'explore')?.enabled).toBeUndefined();
    expect(roleSwitch.getAttribute('aria-checked')).toBe('false');
    // The list rail marks the switched-off role.
    expect(getByRole('tab', { name: /Review/ }).textContent).toContain('Off');
    // The rest of the role stays editable while it is off.
    expect(
      (container.querySelector('#subagent-profile-name-review') as HTMLInputElement).disabled,
    ).toBe(false);

    fireEvent.click(roleSwitch);
    expect(store.settings().profiles.find((p) => p.id === 'review')?.enabled).toBeUndefined();
    expect(roleSwitch.getAttribute('aria-checked')).toBe('true');
  });

  test('Google Antigravity is supported and a role locked to agy normalizes and displays it', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    store.updateProfile('review', { harnessId: 'agy' });
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    expect(store.settings().profiles.find((p) => p.id === 'review')?.harnessId).toBe('antigravity');
    fireEvent.click(getByRole('tab', { name: 'Review' }));
    expect(container.textContent).toContain('Google Antigravity');
    expect(container.textContent).not.toContain('warning');
  });

  test('adds and deletes a custom subagent role, and adds/removes a fallback model', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));

    fireEvent.click(getByRole('button', { name: 'New subagent' }));
    expect(store.settings().profiles.some((p) => p.id === 'custom-1')).toBe(true);
    expect(container.querySelector('[data-subagent-role-editor="custom-1"]')).not.toBeNull();

    // Add a fallback model, then remove it.
    fireEvent.click(getByRole('button', { name: 'Add fallback' }));
    expect(store.settings().profiles.find((p) => p.id === 'custom-1')?.fallbackModels?.length).toBe(
      1,
    );
    fireEvent.click(getByRole('button', { name: 'Remove fallback' }));
    expect(
      store.settings().profiles.find((p) => p.id === 'custom-1')?.fallbackModels,
    ).toBeUndefined();

    // Delete the custom role -> returns to Overview.
    fireEvent.click(getByRole('button', { name: 'Delete' }));
    expect(store.settings().profiles.some((p) => p.id === 'custom-1')).toBe(false);
    expect(container.querySelector('[data-subagent-overview="true"]')).not.toBeNull();
  });

  test('adds a lifecycle hook from the editor', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    fireEvent.click(getByRole('tab', { name: 'Implement' }));
    fireEvent.click(getByRole('button', { name: 'Add hook' }));
    const save = getByRole('button', { name: 'Add' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const command = container.querySelector('#subagent-hook-command-implement') as HTMLInputElement;
    fireEvent.input(command, { target: { value: 'bun run typecheck' } });
    fireEvent.click(getByRole('button', { name: 'Add' }));
    expect(store.settings().profiles.find((p) => p.id === 'implement')?.hooks).toEqual([
      {
        event: 'onFileMutated',
        action: 'command',
        command: 'bun run typecheck',
        timeoutMs: 30_000,
      },
    ]);
    expect(container.textContent).toContain('After a file changes');
  });

  test('Sync Repo Agents is manual: shown only with a handler and calls it on click', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const first = render(() => <SubagentsSettingsPanel store={store} locale="en" />);
    expect(first.queryByRole('button', { name: 'Sync…' })).toBeNull();
    first.unmount();

    let calls = 0;
    const { getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" onSyncRepoAgents={() => (calls += 1)} />
    ));
    expect(calls).toBe(0);
    fireEvent.click(getByRole('button', { name: 'Sync…' }));
    expect(calls).toBe(1);
  });
});
