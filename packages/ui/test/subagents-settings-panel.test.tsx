import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type SubagentOrchestrationSettings,
} from '@usagii/shared';
import { GlobalGlassTooltip } from '../src/components/primitives/shared';
import { createSubagentSettings, type SubagentSettingsIpcPort } from '../src/lib/subagent-settings';
import { SubagentsSettingsPanel } from '../src/pages/SubagentsSettingsPanel';
import { DashedAddButton } from '../src/primitives/controls/DashedAddButton';
import { HoldToConfirmButton } from '../src/primitives/controls/HoldToConfirmButton';
import { truncateMiddleText } from '../src/primitives/controls/MiddleTruncate';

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

/**
 * Drives a `<HoldToConfirmButton />` deterministically by stubbing `requestAnimationFrame`
 * and advancing the frame timestamp across `totalMs`.
 */
function holdButton(button: HTMLElement, totalMs: number, releaseEarly = false) {
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  const queue = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let now = 1000;

  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id: number) => {
    queue.delete(id);
  };

  try {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1 });
    const stepMs = 200;
    let elapsed = 0;
    while (elapsed <= totalMs && queue.size > 0) {
      const batch = [...queue.entries()];
      queue.clear();
      for (const [, cb] of batch) {
        cb(now);
      }
      now += stepMs;
      elapsed += stepMs;
    }
    if (releaseEarly) {
      fireEvent.pointerUp(button, { button: 0, pointerId: 1 });
      // Drain unwind frames so the component's rAF loop returns to idle.
      let unwindGuard = 0;
      while (queue.size > 0 && unwindGuard < 20) {
        const batch = [...queue.entries()];
        queue.clear();
        for (const [, cb] of batch) {
          cb(now);
        }
        now += stepMs;
        unwindGuard += 1;
      }
    }
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCancel;
  }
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

  test('renders Overview by default with Enable switch, Max Parallel Workers, and role tabs with On/Off detail (no Allow Swarm)', () => {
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
      const tab = getByRole('tab', { name: new RegExp(`^${name}\\b`) });
      expect(tab).toBeTruthy();
      expect(tab.querySelector('.ura-vtab-detail')?.textContent).toBe('On');
    }
    expect(container.querySelector('[data-setting-id="subagents.enabled"]')).toBeTruthy();
    expect(container.querySelector('[data-setting-id="subagents.maxConcurrency"]')).toBeTruthy();
  });

  test('the explore role inherits parent chat by default and shows no Direct API option, even for an unnormalised legacy value', async () => {
    const fresh = createSubagentSettings(makeMemoryStorage());
    const first = render(() => <SubagentsSettingsPanel store={fresh} locale="en" />);
    fireEvent.click(first.getByRole('tab', { name: /^Explore\b/ }));
    const inheritSwitch = first.getByRole('switch', { name: 'Inherit from parent chat' });
    expect(inheritSwitch.getAttribute('aria-checked')).toBe('true');
    expect(first.container.textContent).toContain('Inherit from parent chat');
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
    fireEvent.click(second.getByRole('tab', { name: /^Explore\b/ }));
    expect(second.container.textContent).toContain('親チャットから継承');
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

  test('split view: selecting a role shows About, Inherit toggle, Model picker, Fallbacks, Behavior, Tool permissions and Hooks', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole, queryByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    // Overview is selected by default; ArrowDown moves to Explore.
    fireEvent.keyDown(getByRole('tab', { name: /Overview/ }), { key: 'ArrowDown' });
    expect(getByRole('tab', { name: /^Explore\b/ }).getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-subagent-role-editor="explore"]')).not.toBeNull();
    // Built-in roles cannot be deleted; they offer Hold to restore defaults instead.
    expect(queryByRole('button', { name: /Hold to delete/i })).toBeNull();
    expect(getByRole('button', { name: 'Hold to restore defaults' })).toBeTruthy();

    // Subagents are on by default; select Review.
    fireEvent.click(getByRole('tab', { name: /^Review\b/ }));
    expect(getByRole('region', { name: 'Review' })).toBeTruthy();

    expect(container.querySelector('#subagent-profile-name-review')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-description-review')).not.toBeNull();
    expect(container.querySelector('[data-subagent-model-picker="review"]')).not.toBeNull();
    expect(container.querySelector('[data-subagent-fallbacks="review"]')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-max-turns-review')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-workspace-review')).not.toBeNull();
    expect(container.querySelector('#subagent-profile-instructions-review')).not.toBeNull();

    // Built-in roles ship explicit rules: Review's unlisted canonical tools show as Deny.
    const webFetch = container.querySelector('[aria-label="web_fetch permission"]');
    expect(
      [...(webFetch?.querySelectorAll('button') ?? [])]
        .find((b) => b.getAttribute('aria-pressed') === 'true')
        ?.textContent?.trim(),
    ).toBe('Deny');

    // Switching a tool policy to Ask updates toolPolicies, and removing it returns it to Inherit.
    const editorBefore = container.querySelector('[data-subagent-role-editor="review"]');
    const gitLogGroup = container.querySelector('[aria-label*="git_log"]');
    expect(gitLogGroup).toBeTruthy();
    const askBtn = [...(gitLogGroup?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Ask',
    );
    expect(askBtn).toBeTruthy();
    if (askBtn) fireEvent.click(askBtn);
    expect(store.settings().profiles.find((p) => p.id === 'review')?.toolPolicies?.git_log).toBe(
      'ask',
    );
    // SegmentedControl stays mounted in place so its spring-gliding indicator animates.
    expect(container.querySelector('[aria-label*="git_log"]')).toBe(gitLogGroup);

    // Inherit keeps the row visible but defers to the parent; it is not an allow.
    const inheritBtn = [...(gitLogGroup?.querySelectorAll('button') ?? [])].find(
      (b) => b.textContent?.trim() === 'Inherit',
    );
    expect(inheritBtn).toBeTruthy();
    if (inheritBtn) fireEvent.click(inheritBtn);
    const reviewAfterInherit = store.settings().profiles.find((p) => p.id === 'review');
    expect(reviewAfterInherit?.toolPolicies?.git_log).toBe('inherit');
    expect(container.querySelector('[aria-label*="git_log"]')).toBe(gitLogGroup);

    // The Tools heading carries the inherit explanation as an (i) hint instead of a footnote row.
    const toolsHint = container.querySelector(
      '.ura-prop-group-title .ura-prop-row-info-btn[data-tooltip^="Unlisted tools inherit"]',
    );
    expect(toolsHint).not.toBeNull();
    expect(container.querySelector('.ura-subagent-tools-footnote')).toBeNull();

    fireEvent.click(getByRole('button', { name: 'Remove git_log' }));
    expect(
      store.settings().profiles.find((p) => p.id === 'review')?.toolPolicies?.git_log,
    ).toBeUndefined();
    expect(container.querySelector('[data-subagent-role-editor="review"]')).toBe(editorBefore);
  });

  test('Inherit from parent chat disables Primary model when ON and unlocks it when OFF', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));

    fireEvent.click(getByRole('tab', { name: /^Explore\b/ }));
    const inheritSwitch = getByRole('switch', { name: 'Inherit from parent chat' });
    expect(inheritSwitch.getAttribute('aria-checked')).toBe('true');

    const primaryRow = container
      .querySelector('[data-subagent-model-picker="explore"]')
      ?.closest('.ura-prop-row');
    expect(primaryRow?.getAttribute('data-disabled')).toBe('true');

    // Toggle inherit OFF -> Primary model becomes active and pins to first enabled harness.
    fireEvent.click(inheritSwitch);
    expect(inheritSwitch.getAttribute('aria-checked')).toBe('false');
    expect(primaryRow?.getAttribute('data-disabled')).toBeNull();
    expect(store.settings().profiles.find((p) => p.id === 'explore')?.harnessId).toBe(
      'claude-code',
    );
  });

  test('ModelPicker shows only enabled harnesses in Composer order', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.updateProfile('explore', { harnessId: 'opencode' });
    const harnesses = [
      {
        harnessId: 'claude-code',
        displayName: 'Claude Code',
        availability: 'available' as const,
        supportsEffort: true,
        models: [
          {
            modelId: 'claude-sonnet-4-5',
            displayName: 'Claude Sonnet 4.5',
            provider: 'Anthropic',
          },
        ],
      },
      {
        harnessId: 'codex',
        displayName: 'Codex',
        availability: 'available' as const,
        supportsEffort: true,
        models: [{ modelId: 'gpt-5', displayName: 'GPT-5', provider: 'OpenAI' }],
      },
      {
        harnessId: 'opencode',
        displayName: 'OpenCode',
        availability: 'available' as const,
        supportsEffort: true,
        models: [{ modelId: 'gpt-4.1-mini', displayName: 'GPT-4.1 Mini', provider: 'OpenRouter' }],
      },
    ];
    const harnessPicker = {
      order: ['opencode', 'claude-code', 'codex'],
      hidden: ['codex'],
    };

    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel
        store={store}
        locale="en"
        harnesses={harnesses}
        harnessPicker={harnessPicker}
      />
    ));
    fireEvent.click(getByRole('tab', { name: /^Explore\b/ }));
    const trigger = container.querySelector(
      '[data-subagent-model-picker="explore"] [data-half="model"]',
    ) as HTMLButtonElement;
    expect(trigger).toBeTruthy();
    fireEvent.click(trigger);

    const harnessNames = [...document.querySelectorAll('.ura-cmp-slot[role="tab"]')].map((el) =>
      el.getAttribute('aria-label'),
    );
    expect(harnessNames).toEqual(['OpenCode', 'Claude Code']);
  });

  test('resetProfile restores defaults but keeps the role switch and never aliases the defaults', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.updateProfile('review', {
      enabled: false,
      instructions: 'custom',
      toolPolicies: { read_file: 'deny' },
    });
    if (!store.resetProfile) throw new Error('store.resetProfile missing');
    expect(store.resetProfile('review')).not.toBe('invalid');
    const review = store.settings().profiles.find((p) => p.id === 'review');
    expect(review?.enabled).toBe(false);
    expect(review?.instructions).not.toBe('custom');
    expect(review?.toolPolicies).not.toEqual({ read_file: 'deny' });
    const builtin = DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS.profiles.find((p) => p.id === 'review');
    expect(review?.toolPolicies).toEqual(builtin?.toolPolicies);
    expect(review?.toolPolicies).not.toBe(builtin?.toolPolicies);
    expect(review?.hooks === undefined || review.hooks !== builtin?.hooks).toBe(true);
  });

  test('each role has an Enabled switch (on by default) that turns that one role off and back on', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    fireEvent.click(getByRole('tab', { name: /^Review\b/ }));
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
    expect(getByRole('tab', { name: /^Review\b/ }).textContent).toContain('Off');
    // The rest of the role stays editable while it is off.
    expect((getByRole('textbox', { name: 'Name' }) as HTMLInputElement).disabled).toBe(false);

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
    fireEvent.click(getByRole('tab', { name: /^Review\b/ }));
    expect(container.textContent).toContain('Google Antigravity');
    expect(container.textContent).not.toContain('warning');
  });

  test('can rename a subagent even while global Enable Subagents is Off, and pick icon/color', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(false);
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));

    // Global Enable Subagents is switched off; roles remain editable.
    // Fire focusIn before typing to verify blur/focusOut commits before clearing the editing flag.
    fireEvent.click(getByRole('tab', { name: /^Explore\b/ }));
    const nameInput = container.querySelector('#subagent-profile-name-explore') as HTMLInputElement;
    expect(nameInput.disabled).toBe(false);
    fireEvent.focusIn(nameInput);
    fireEvent.input(nameInput, { target: { value: 'Codebase Scout' } });
    fireEvent.focusOut(nameInput);
    expect(store.settings().profiles.find((p) => p.id === 'explore')?.name).toBe('Codebase Scout');

    // Open icon & color picker popover and pick Terminal + emerald.
    fireEvent.click(getByRole('button', { name: 'Icon & color' }));
    fireEvent.click(getByRole('button', { name: 'terminal' }));
    fireEvent.click(getByRole('button', { name: 'emerald' }));
    const updated = store.settings().profiles.find((p) => p.id === 'explore');
    expect(updated?.icon).toBe('terminal');
    expect(updated?.color).toBe('emerald');
  });

  test('closing the role editor with a debounced name edit pending commits it after disposal', async () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));

    fireEvent.click(getByRole('tab', { name: /^Explore\b/ }));
    const nameInput = container.querySelector('#subagent-profile-name-explore') as HTMLInputElement;
    // No focus events: the debounce timer is the only pending commit path.
    fireEvent.input(nameInput, { target: { value: 'Pending Scout' } });
    expect(store.settings().profiles.find((p) => p.id === 'explore')?.name).not.toBe(
      'Pending Scout',
    );

    // Switching to Overview unmounts the editor before the debounce fires.
    expect(() => fireEvent.click(getByRole('tab', { name: /Overview/ }))).not.toThrow();
    expect(container.querySelector('#subagent-profile-name-explore')).toBeNull();
    await Promise.resolve();

    expect(store.settings().profiles.find((p) => p.id === 'explore')?.name).toBe('Pending Scout');
    expect(getByRole('tab', { name: /^Pending Scout\b/ })).toBeTruthy();
  });

  test('toggling a role On/Off keeps its left-list tab DOM node mounted (no remount animation)', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const { getByRole } = render(() => <SubagentsSettingsPanel store={store} locale="en" />);

    const tabBefore = getByRole('tab', { name: /^Explore\b/ });
    fireEvent.click(tabBefore);
    const enabledSwitch = getByRole('switch', { name: 'Enabled' });
    fireEvent.click(enabledSwitch);

    const tabAfter = getByRole('tab', { name: /^Explore\b/ });
    expect(tabAfter).toBe(tabBefore);
    expect(tabAfter.querySelector('.ura-vtab-detail')?.textContent).toBe('Off');
  });

  test('adds and hold-deletes a custom subagent role, and adds/removes a fallback model', () => {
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

    // Short press on Hold to delete cancels without deleting.
    const holdDeleteBtn = getByRole('button', { name: 'Hold to delete' });
    holdButton(holdDeleteBtn, 300, true);
    expect(store.settings().profiles.some((p) => p.id === 'custom-1')).toBe(true);

    // Holding past duration deletes the custom role -> returns to Overview.
    holdButton(holdDeleteBtn, 1400);
    expect(store.settings().profiles.some((p) => p.id === 'custom-1')).toBe(false);
    expect(container.querySelector('[data-subagent-overview="true"]')).not.toBeNull();
  });

  test('built-in role Hold to restore defaults resets edits back to built-in defaults', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.updateProfile('explore', { name: 'Custom Explore', maxTurns: 20 });
    const { getByRole } = render(() => <SubagentsSettingsPanel store={store} locale="en" />);

    fireEvent.click(getByRole('tab', { name: /^Custom Explore\b/ }));
    const resetBtn = getByRole('button', { name: 'Hold to restore defaults' });
    holdButton(resetBtn, 1400);

    const restored = store.settings().profiles.find((p) => p.id === 'explore');
    expect(restored?.name).toBe('Explore');
    expect(restored?.maxTurns).toBe(8);
  });

  test('adds a lifecycle hook from the editor', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    const { container, getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    fireEvent.click(getByRole('tab', { name: /^Implement\b/ }));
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

  test('Sync Repo Agents is manual: shown only with a handler and calls it on click with full label', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    const first = render(() => <SubagentsSettingsPanel store={store} locale="en" />);
    expect(first.queryByRole('button', { name: 'Sync repo agents' })).toBeNull();
    first.unmount();

    let calls = 0;
    const { getByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" onSyncRepoAgents={() => (calls += 1)} />
    ));
    expect(calls).toBe(0);
    fireEvent.click(getByRole('button', { name: 'Sync repo agents' }));
    expect(calls).toBe(1);
  });

  test('HoldToConfirmButton primitive renders invisible grid sizers and respects early release', () => {
    let confirmed = 0;
    let canceled = 0;
    const { getByRole } = render(() => (
      <HoldToConfirmButton
        label="Hold to delete"
        holdingLabel="Keep holding…"
        confirmedLabel="Deleted"
        durationMs={600}
        onConfirm={() => (confirmed += 1)}
        onCancel={() => (canceled += 1)}
      />
    ));
    const btn = getByRole('button', { name: 'Hold to delete' });
    expect(btn.querySelectorAll('.ura-hold-sizer').length).toBe(3);

    holdButton(btn, 200, true);
    expect(confirmed).toBe(0);
    expect(canceled).toBe(1);

    holdButton(btn, 800);
    expect(confirmed).toBe(1);
    expect(btn.getAttribute('data-confirmed')).toBe('true');
  });

  test('HoldToConfirmButton resets to idle when onConfirm returns false', () => {
    let calls = 0;
    const { getByRole } = render(() => (
      <HoldToConfirmButton
        label="Hold to delete"
        durationMs={400}
        onConfirm={() => {
          calls += 1;
          return false;
        }}
      />
    ));
    const btn = getByRole('button', { name: 'Hold to delete' });
    holdButton(btn, 600);
    expect(calls).toBe(1);
    expect(btn.getAttribute('data-confirmed')).toBe('false');
    // Can be held again immediately since it reset to idle.
    holdButton(btn, 600);
    expect(calls).toBe(2);
  });

  test('deleting a hook above the one being edited shifts editingHookIndex and preserves onTurnCompleted matcher', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    store.updateProfile('implement', {
      hooks: [
        { event: 'onFileMutated', action: 'command', command: 'echo A', timeoutMs: 10_000 },
        {
          event: 'onTurnCompleted',
          action: 'command',
          matcher: 'migrations/**',
          command: 'echo B',
          timeoutMs: 15_000,
        },
      ],
    });
    const { container, getByRole, getAllByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    fireEvent.click(getByRole('tab', { name: /^Implement\b/ }));

    // Open Edit on hook #2 (index 1: onTurnCompleted with matcher 'migrations/**').
    const editButtons = getAllByRole('button', { name: 'Edit hook' });
    const secondEdit = editButtons[1];
    expect(secondEdit).toBeTruthy();
    if (secondEdit) fireEvent.click(secondEdit);

    // Delete hook #1 (index 0) while editing hook #2.
    const removeButtons = getAllByRole('button', { name: 'Remove hook' });
    const firstRemove = removeButtons[0];
    expect(firstRemove).toBeTruthy();
    if (firstRemove) fireEvent.click(firstRemove);

    // Update command and save — must update the surviving onTurnCompleted hook and keep its matcher.
    const cmdInput = container.querySelector(
      '#subagent-hook-command-implement',
    ) as HTMLInputElement;
    fireEvent.input(cmdInput, { target: { value: 'echo B-updated' } });
    fireEvent.click(getByRole('button', { name: 'Add' }));

    expect(store.settings().profiles.find((p) => p.id === 'implement')?.hooks).toEqual([
      {
        event: 'onTurnCompleted',
        action: 'command',
        matcher: 'migrations/**',
        command: 'echo B-updated',
        timeoutMs: 15_000,
      },
    ]);
  });

  test('truncateMiddleText preserves start and end of long subagent names', () => {
    expect(truncateMiddleText('Explore', 12)).toBe('Explore');
    expect(truncateMiddleText('Accessibility & Performance Auditor', 15)).toBe('Accessib…uditor');
  });

  test('DashedAddButton renders empty/compact states, hides at max capacity, and Fallback models badge tracks X / 4', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    const { container, getByRole, queryByRole } = render(() => (
      <SubagentsSettingsPanel store={store} locale="en" />
    ));
    fireEvent.click(getByRole('tab', { name: /^Implement\b/ }));

    // Fallback models starts empty (0 / 4 badge + empty-state DashedAddButton).
    const fallbacksRegion = container.querySelector('[data-subagent-fallbacks="implement"]');
    expect(fallbacksRegion).toBeTruthy();
    expect(container.textContent).toContain('0 / 4');

    const initialAddFallback = getByRole('button', { name: 'Add fallback' });
    expect(initialAddFallback.getAttribute('data-dashed-add')).toBe('true');
    expect(initialAddFallback.getAttribute('data-empty')).toBe('true');

    // Add 1 fallback -> compact dashed button + 1 / 4 badge.
    fireEvent.click(initialAddFallback);
    expect(container.textContent).toContain('1 / 4');
    const compactAddFallback = getByRole('button', { name: 'Add fallback' });
    expect(compactAddFallback.getAttribute('data-empty')).toBe('false');

    // Add remaining 3 fallbacks up to max capacity (4 / 4) -> DashedAddButton hides completely.
    fireEvent.click(compactAddFallback);
    fireEvent.click(getByRole('button', { name: 'Add fallback' }));
    fireEvent.click(getByRole('button', { name: 'Add fallback' }));
    expect(container.textContent).toContain('4 / 4');
    expect(queryByRole('button', { name: 'Add fallback' })).toBeNull();

    // Tools and Hooks use DashedAddButton without max-capacity badges in their headers.
    const addToolBtn = getByRole('button', { name: 'Add tool rule' });
    expect(addToolBtn.getAttribute('data-dashed-add')).toBe('true');
    const addHookBtn = getByRole('button', { name: 'Add hook' });
    expect(addHookBtn.getAttribute('data-dashed-add')).toBe('true');
    expect(addHookBtn.getAttribute('data-empty')).toBe('true');
  });

  test('DashedAddButton primitive hides cleanly when hidden is true', () => {
    const { container } = render(() => (
      <DashedAddButton label="Add item" hidden onClick={() => {}} />
    ));
    expect(container.querySelector('[data-dashed-add="true"]')).toBeNull();
  });

  test('clicking the avatar icon opens the appearance popover under the avatar while Icon & color opens it on the right', () => {
    const store = createSubagentSettings(makeMemoryStorage());
    store.setEnabled(true);
    const { getByRole } = render(() => <SubagentsSettingsPanel store={store} locale="en" />);
    fireEvent.click(getByRole('tab', { name: /^Implement\b/ }));

    // Avatar button is interactive (not hidden behind aria-hidden) and opens popover.
    const avatarBtn = getByRole('button', { name: 'Customize icon and color' });
    expect(avatarBtn.closest('[aria-hidden="true"]')).toBeNull();
    fireEvent.click(avatarBtn);
    const dialogFromAvatar = document.querySelector(
      '[role="dialog"][aria-label="Customize icon and color"]',
    );
    expect(dialogFromAvatar).toBeTruthy();

    // Clicking Icon & color switches the popover anchor to the right-side pill button.
    const pillBtn = getByRole('button', { name: 'Icon & color' });
    fireEvent.click(pillBtn);
    const dialogFromPill = document.querySelector(
      '[role="dialog"][aria-label="Customize icon and color"]',
    );
    expect(dialogFromPill).toBeTruthy();
  });

  test('GlobalGlassTooltip allows multi-line wrapping without single-line truncation', () => {
    const longInfo =
      "Unlisted tools inherit the parent thread's permission policy. Spawning tools are never allowed.";
    const { getByRole } = render(() => (
      <>
        <button type="button" data-tooltip={longInfo}>
          Tools info
        </button>
        <GlobalGlassTooltip />
      </>
    ));
    const trigger = getByRole('button', { name: 'Tools info' });
    trigger.getBoundingClientRect = () =>
      ({
        left: 20,
        top: 20,
        right: 40,
        bottom: 40,
        width: 20,
        height: 20,
        x: 20,
        y: 20,
        toJSON: () => ({}),
      }) as DOMRect;
    fireEvent.pointerOver(trigger);
    const tooltip = document.querySelector('[data-global-tooltip="true"]');
    expect(tooltip).toBeTruthy();
    expect(tooltip?.textContent).toContain(longInfo);
    expect(tooltip?.className).toContain('whitespace-normal');
    expect(tooltip?.className).not.toContain('whitespace-nowrap');
    expect(tooltip?.querySelector('.truncate')).toBeNull();
  });
});
