import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import {
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  type ProviderRecord,
} from '@usagii/shared';
import { Show } from 'solid-js';
import { Composer } from '../src/components/chat/Composer';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import { createLocalStorageComposerPort } from '../src/lib/composer-preferences';
import { createEngineIpc, type ProviderSessionIpc } from '../src/lib/engine-ipc';
import { createProviderSession } from '../src/lib/provider-session';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import { HarnessesPanel } from '../src/pages/HarnessesPanel';
import { ProvidersPanel } from '../src/pages/ProvidersPanel';
import { IndexTabsHost } from '../src/primitives/tabs';

afterEach(() => {
  cleanup();
});

type Section = 'providers' | 'harnesses';

/** Both AI sections in the real settings host, so the Harnesses and Providers tabs and their leave guard apply. */
function renderSections(options: {
  readonly session: ReturnType<typeof createProviderSession>;
  readonly chat: ReturnType<typeof createChatSession>;
  readonly confirmLeave?: (proceed: () => void) => void;
}) {
  const [section, setSection] = createSignal<Section>('providers');
  const view = render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <IndexTabsHost<Section>
        ariaLabel="Settings"
        tabs={[
          { id: 'providers', label: 'Providers' },
          { id: 'harnesses', label: 'Harnesses' },
        ]}
        value={section()}
        onChange={setSection}
        confirmLeave={options.confirmLeave}
      >
        <Show
          when={section() === 'providers'}
          fallback={<HarnessesPanel session={options.session} chat={options.chat} locale="en" />}
        >
          <ProvidersPanel session={options.session} locale="en" />
        </Show>
      </IndexTabsHost>
    </PrimitiveI18nProvider>
  ));
  return { view, section };
}

/** The harness roster as the engine reports it: real built-in manifests, with the probe result stubbed. */
function harnessRoster() {
  return BUILTIN_HARNESS_MANIFESTS.map((m) => ({
    manifest:
      m.harnessId === 'codex'
        ? {
            ...m,
            certification: {
              state: 'available' as const,
              blocker: null,
              verifiedVersion: '1.0.0',
              capabilityTestDate: '2026-11-22',
            },
          }
        : m,
    adapterMode: (m.harnessId === 'opencode' || m.harnessId === 'gemini-cli'
      ? 'acp'
      : 'structured_cli') as 'acp' | 'structured_cli',
    osSupport: ['win32' as const, 'wsl' as const],
    binaryPath: ['opencode', 'codex'].includes(m.harnessId) ? `C:\\bin\\${m.harnessId}.exe` : null,
    subscriptionLabel: 'Vendor-managed subscription',
  }));
}

function createFakeProviderIpc(options: { readonly failSave?: () => boolean } = {}): {
  readonly ipc: ProviderSessionIpc;
  readonly probes: { count: number };
} {
  const providers: ProviderRecord[] = [...BUILTIN_PROVIDERS];
  const models = [...BUILTIN_PROVIDER_MODELS];
  const harnesses = harnessRoster();
  const probes = { count: 0 };
  return {
    probes,
    ipc: {
      async getProviderRoster() {
        return { providers, models, harnesses };
      },
      async setProviderEnabled(providerId: string, enabled: boolean) {
        const current = providers.find((p) => p.providerId === providerId);
        if (!current) throw new Error('unknown_provider');
        const saved: ProviderRecord = { ...current, enabled };
        providers.splice(providers.indexOf(current), 1, saved);
        return saved;
      },
      async upsertProvider(input) {
        if (options.failSave?.()) throw new Error('save failed');
        const created: ProviderRecord = {
          providerId: input.providerId ?? 'custom:new',
          displayName: input.displayName,
          kind: 'custom',
          compatibility: input.compatibility ?? 'openai-compatible',
          baseUrl: input.baseUrl,
          modelsEndpoint: input.modelsEndpoint ?? '/v1/models',
          accessMode: input.accessMode ?? 'local',
          accountAlias: input.accountAlias ?? input.displayName,
          enabled: input.enabled ?? true,
          available: true,
          unavailableReason: null,
          updatedAt: 100,
          apiStyle: input.apiStyle,
          useWith: input.useWith,
          models: input.models,
          hasKey: false,
        };
        providers.push(created);
        return { provider: created };
      },
      async deleteProvider(providerId) {
        return { providerId, removed: false };
      },
      async fetchProviderModels(providerId) {
        return {
          diff: {
            providerId,
            fetchedAt: 200,
            ok: true,
            errorCode: null,
            added: [],
            changed: [],
            retired: [],
            preservedWorkingList: false,
          },
          models,
        };
      },
      async updateProviderModel(input) {
        const found = models.find((m) => m.routeId === input.routeId);
        if (!found) throw new Error('missing route');
        return { model: found };
      },
      async testProvider(providerId) {
        return { providerId, ok: true, errorCode: null, message: null, latencyMs: 1 };
      },
      async setProviderKey() {
        return true;
      },
      async removeProviderKey() {
        return false;
      },
      async hasProviderKey() {
        return false;
      },
      async probeHarnesses() {
        probes.count += 1;
        return {
          harnesses: harnesses.map((h) =>
            h.manifest.harnessId === 'opencode'
              ? {
                  ...h,
                  manifest: {
                    ...h.manifest,
                    certification: {
                      state: 'available' as const,
                      blocker: null,
                      verifiedVersion: '2.3.2',
                      capabilityTestDate: '2026-11-22',
                    },
                  },
                }
              : h,
          ),
        };
      },
    },
  };
}

function createChat() {
  const values = new Map<string, string>();
  const composerStorage = createLocalStorageComposerPort({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  });
  const ipc = {
    ...createEngineIpc(async () => {
      throw new Error('Unexpected engine request');
    }),
    async listHarnesses() {
      return [
        {
          harnessId: 'codex',
          displayName: 'OpenAI Codex',
          availability: 'available' as const,
          blocker: null,
          verifiedVersion: null,
          enforceableReadOnly: true,
          isCustom: false,
          supportsModel: true,
          supportsEffort: true,
          customEndpointStyles: [],
        },
      ];
    },
  };
  return createChatSession(ipc, { composerStorage });
}

/** Expands a roster row through its toggle button; returns the row, the toggle and the panel it controls. */
function openRow(root: HTMLElement, name: RegExp) {
  const toggle = within(root).getByRole<HTMLButtonElement>('button', { name });
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle);
  const panelId = toggle.getAttribute('aria-controls');
  const panel = panelId ? document.getElementById(panelId) : null;
  return { row: toggle.closest('li') as HTMLElement, toggle, panel };
}

describe('Harnesses settings section', () => {
  test('harness picker settings persist order and visibility and keep the in-use tab', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const values = new Map<string, string>();
    const composerStorage = createLocalStorageComposerPort({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => void values.set(key, value),
    });
    let codexAvailable = true;
    const ipc = {
      ...createEngineIpc(async () => {
        throw new Error('Unexpected engine request');
      }),
      async listHarnesses() {
        return [
          {
            harnessId: 'codex',
            displayName: 'OpenAI Codex',
            availability: codexAvailable ? ('available' as const) : ('unavailable' as const),
            blocker: codexAvailable ? null : ('binary_not_found' as const),
            verifiedVersion: null,
            enforceableReadOnly: true,
            isCustom: false,
            supportsModel: true,
            supportsEffort: true,
            customEndpointStyles: [],
          },
        ];
      },
    };
    const initial = createChatSession(ipc, { composerStorage });
    await session.load();
    const settings = renderSections({ session, chat: initial });
    fireEvent.click(settings.view.getByRole('tab', { name: 'Harnesses' }));
    const harnesses = within(settings.view.getByRole('region', { name: 'Official CLI harnesses' }));
    // Unified list holds official CLI harnesses only (no Direct APIs row, no Fake row, no duplicate section).
    expect(harnesses.getAllByRole('listitem')).toHaveLength(BUILTIN_HARNESS_MANIFESTS.length);
    const dragHandle = harnesses.getByRole<HTMLButtonElement>('button', {
      name: 'Drag to reorder OpenAI Codex',
    });
    for (let i = 0; i < BUILTIN_HARNESS_MANIFESTS.length; i += 1) {
      fireEvent.keyDown(dragHandle, { key: 'ArrowUp' });
    }
    fireEvent.click(harnesses.getByRole('switch', { name: 'Show OpenCode in the model picker' }));
    settings.view.unmount();
    initial.dispose();

    const chat = createChatSession(ipc, { composerStorage });
    await chat.refreshHarnesses();
    expect(chat.harnessPicker().order[0]).toBe('codex');
    expect(chat.harnessPicker().hidden).toContain('opencode');
    const view = render(() => <Composer session={chat} />);
    fireEvent.click(view.getByRole('button', { name: /^Model/ }));
    const picker = within(view.getByRole('dialog', { name: 'Model' }));
    expect(picker.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))).toEqual([
      'OpenAI Codex',
      'Fake',
    ]);
    fireEvent.click(picker.getByRole('tab', { name: 'OpenAI Codex' }));
    fireEvent.click(picker.getByRole('option', { name: 'Default model' }));
    const savedPreferences = composerStorage.load();
    codexAvailable = false;
    await chat.refreshHarnesses();
    fireEvent.click(view.getByRole('button', { name: /^Model/ }));
    const reopened = within(view.getByRole('dialog', { name: 'Model' }));
    expect(reopened.getByRole('tab', { name: 'OpenAI Codex' }).getAttribute('aria-disabled')).toBe(
      'true',
    );
    expect(reopened.queryAllByRole('option')).toHaveLength(0);
    expect(composerStorage.load()).toBe(savedPreferences);
    chat.dispose();

    const restored = createChatSession(ipc, { composerStorage });
    await restored.refreshHarnesses();
    expect(restored.route()).toBe('acp');
    expect(restored.selectedHarnessId()).toBe('codex');
    expect(composerStorage.load()).toBe(savedPreferences);
    restored.dispose();
    session.dispose();
  });

  test('the harnesses page splits into Installed and Not Installed categories and expands in place', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const chat = createChat();
    await session.load();
    const view = renderSections({ session, chat });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));

    const installedList = view.view.getByRole('list', { name: 'Installed' });
    const notInstalledList = view.view.getByRole('list', { name: 'Not Installed' });
    expect(within(installedList).getAllByRole('listitem')).toHaveLength(2);
    expect(within(notInstalledList).getAllByRole('listitem')).toHaveLength(
      BUILTIN_HARNESS_MANIFESTS.length - 2,
    );
    // Not Installed rows have their picker switches disabled and unchecked.
    const geminiSwitch = within(notInstalledList).getByRole<HTMLInputElement>('switch', {
      name: 'Show Gemini CLI in the model picker',
    });
    expect(geminiSwitch.disabled || geminiSwitch.getAttribute('aria-disabled') === 'true').toBe(
      true,
    );
    expect(view.view.queryByText('Direct APIs')).toBeNull();
    expect(view.view.queryByRole('list', { name: 'Providers' })).toBeNull();
    expect(view.view.queryByRole('region', { name: 'Model providers' })).toBeNull();

    const { panel } = openRow(view.view.container, /^OpenCode\b/);
    expect(panel?.textContent).toContain('Command');
    expect(panel?.textContent).toContain('Args');
    expect(panel?.textContent).toContain('Version');
    expect(panel?.textContent).toContain('Auth');
    const crumb = view.view.container.querySelector('.ura-index-crumb');
    expect(crumb?.textContent ?? '').not.toContain('OpenCode');
    chat.dispose();
    session.dispose();
  });

  test('Probe Binary inside an expanded row calls probeHarnesses and refreshHarnesses, once each', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    const chat = createChat();
    await session.load();
    const probe = spyOn(session, 'probeHarnesses');
    const refresh = spyOn(chat, 'refreshHarnesses');
    const view = renderSections({ session, chat });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));

    const { panel } = openRow(view.view.container, /^OpenCode\b/);
    fireEvent.click(within(panel as HTMLElement).getByRole('button', { name: 'Re-check' }));
    await view.view.findByText('2.3.2');
    expect(probe).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fake.probes.count).toBe(1);
    chat.dispose();
    session.dispose();
  }, 60_000);

  test('moving and hiding an installed harness saves the picker and never asks to leave', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const chat = createChat();
    await session.load();
    const save = spyOn(chat, 'setHarnessPicker');
    const asked: Array<() => void> = [];
    const view = renderSections({
      session,
      chat,
      confirmLeave: (proceed) => asked.push(proceed),
    });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));

    const dragHandle = view.view.getByRole('button', { name: 'Drag to reorder OpenAI Codex' });
    fireEvent.keyDown(dragHandle, { key: 'ArrowUp' });
    expect(save.mock.calls.at(-1)?.[0].order).toContain('codex');
    fireEvent.click(view.view.getByRole('switch', { name: 'Show OpenCode in the model picker' }));
    expect(save.mock.calls.at(-1)?.[0].hidden).toContain('opencode');
    expect(asked).toHaveLength(0);
    chat.dispose();
    session.dispose();
  });

  test('a failed endpoint save keeps the draft; leaving for Harnesses asks first and keep editing keeps it', async () => {
    let failSave = false;
    let attempts = 0;
    const failedSaveCount = () => attempts;
    const session = createProviderSession(
      createFakeProviderIpc({
        failSave: () => {
          if (!failSave) return false;
          attempts += 1;
          return true;
        },
      }).ipc,
    );
    const chat = createChat();
    await session.load();
    const asked: Array<() => void> = [];
    const view = renderSections({
      session,
      chat,
      confirmLeave: (proceed) => asked.push(proceed),
    });

    fireEvent.click(view.view.getByRole('button', { name: 'Add provider' }));
    fireEvent.click(view.view.getByRole('button', { name: 'Custom endpoint' }));
    fireEvent.input(view.view.getByLabelText('Name'), { target: { value: 'Local vLLM' } });
    fireEvent.input(view.view.getByLabelText('Base URL'), {
      target: { value: 'http://127.0.0.1:8000' },
    });
    fireEvent.click(view.view.getByRole('button', { name: 'Add model' }));
    fireEvent.input(view.view.getByLabelText('Model ID'), { target: { value: 'local-model' } });
    const addButtons = view.view.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addButtons[addButtons.length - 1] as HTMLElement);
    failSave = true;
    fireEvent.click(view.view.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(failedSaveCount()).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.view.getByLabelText<HTMLInputElement>('Name').value).toBe('Local vLLM');

    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));
    expect(asked).toHaveLength(1);
    expect(view.view.queryByRole('list', { name: 'Installed' })).toBeNull();
    expect(view.view.getByLabelText<HTMLInputElement>('Name').value).toBe('Local vLLM');

    asked[0]?.();
    expect(view.view.getByRole('list', { name: 'Installed' })).toBeTruthy();
    expect(view.view.queryByLabelText('Name')).toBeNull();
    chat.dispose();
    session.dispose();
  });

  test('the toolbar holds search only without Scan PATH, Custom ACP, or unimplemented pool controls', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const chat = createChat();
    await session.load();
    const view = renderSections({ session, chat });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));

    const header = view.view.container.querySelector<HTMLElement>('.ura-index-sheet-head');
    expect(header).not.toBeNull();
    const scope = within(header as HTMLElement);
    expect(scope.getByLabelText('Search harnesses')).toBeTruthy();
    expect(scope.queryByRole('button', { name: 'Scan PATH / WSL2' })).toBeNull();
    expect(scope.queryByRole('button', { name: /\+ Custom ACP/i })).toBeNull();
    expect(scope.queryByRole('switch')).toBeNull();
    expect(
      view.view.getByRole('region', { name: 'Official CLI harnesses' }).textContent,
    ).not.toMatch(/max warm|idle reaper|dispose on switch/i);
    chat.dispose();
    session.dispose();
  });

  test('the harness search filters the roster by name and an unmatched query shows the empty state', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const chat = createChat();
    await session.load();
    const view = renderSections({ session, chat });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));
    const search = view.view.getByLabelText<HTMLInputElement>('Search harnesses');

    fireEvent.input(search, { target: { value: 'codex' } });
    const roster = within(view.view.getByRole('list', { name: 'Installed' }));
    expect(roster.getAllByRole('listitem')).toHaveLength(1);
    expect(roster.getByRole('button', { name: /^OpenAI Codex/ })).toBeTruthy();

    fireEvent.input(search, { target: { value: 'zzz-no-harness' } });
    expect(view.view.queryByRole('list', { name: 'Installed' })).toBeNull();
    expect(view.view.queryByRole('list', { name: 'Not Installed' })).toBeNull();
    expect(view.view.getByText(createI18n('en').t('providers.grid.empty'))).toBeTruthy();
    chat.dispose();
    session.dispose();
  });

  test('each harness row is collapsed by default and toggles through an accessible button', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const chat = createChat();
    await session.load();
    const view = renderSections({ session, chat });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));

    const region = view.view.getByRole('region', { name: 'Official CLI harnesses' });
    const rows = within(region).getAllByRole('listitem');
    expect(rows).toHaveLength(BUILTIN_HARNESS_MANIFESTS.length);
    for (const row of rows)
      expect(within(row).getByRole('button', { expanded: false })).toBeTruthy();

    const { toggle, row, panel } = openRow(view.view.container, /^OpenCode\b/);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(panel).not.toBeNull();
    expect(row.contains(panel)).toBe(true);

    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const after = document.getElementById(toggle.getAttribute('aria-controls') ?? '');
    expect(after === null || after.hidden || after.getAttribute('data-open') === 'false').toBe(
      true,
    );
    chat.dispose();
    session.dispose();
  });

  test('expanded rows show compact Command, Args, Version, Auth, Providers and Probe Binary', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const chat = createChat();
    await session.load();
    const view = renderSections({ session, chat });
    fireEvent.click(view.view.getByRole('tab', { name: 'Harnesses' }));
    const root = view.view.container;

    const opencode = openRow(root, /^OpenCode\b/);
    expect(opencode.panel?.textContent).toContain('C:\\bin\\opencode.exe');
    expect(opencode.panel?.textContent).toContain('Auth');
    expect(
      within(opencode.panel as HTMLElement).getByRole('button', { name: 'Re-check' }),
    ).toBeTruthy();

    const codex = openRow(root, /^OpenAI Codex\b/);
    expect(codex.panel?.textContent).toContain('1.0.0');
    expect(codex.panel?.textContent).toContain('C:\\bin\\codex.exe');

    const gemini = openRow(root, /^Gemini CLI\b/);
    expect(gemini.panel).not.toBeNull();
    expect(gemini.panel?.textContent).not.toMatch(/\.exe|C:\\/);
    chat.dispose();
    session.dispose();
  });

  test('installed harnesses expose Connect login button and not-installed binaries expose Install', async () => {
    const commands: string[] = [];
    const base = createFakeProviderIpc().ipc;
    const ipc: ProviderSessionIpc = {
      ...base,
      async getProviderRoster() {
        const roster = await base.getProviderRoster();
        return {
          ...roster,
          harnesses: roster.harnesses.map((entry) =>
            entry.manifest.harnessId === 'gemini-cli'
              ? {
                  ...entry,
                  binaryPath: null,
                  manifest: {
                    ...entry.manifest,
                    certification: {
                      state: 'unavailable',
                      blocker: 'binary_not_found',
                      verifiedVersion: null,
                      capabilityTestDate: null,
                    },
                  },
                }
              : entry,
          ),
        };
      },
    };
    const session = createProviderSession(ipc);
    const chat = createChat();
    await session.load();
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <HarnessesPanel
          session={session}
          chat={chat}
          locale="en"
          onRunCommand={(cmd) => commands.push(cmd)}
        />
      </PrimitiveI18nProvider>
    ));

    const { panel } = openRow(view.container, /^OpenCode\b/);
    fireEvent.click(within(panel as HTMLElement).getByRole('button', { name: 'Connect' }));

    const gemini = openRow(view.container, /^Gemini CLI\b/);
    expect(
      within(gemini.panel as HTMLElement).queryByRole('button', { name: 'Install' }),
    ).toBeNull();
    fireEvent.click(within(gemini.row).getByRole('button', { name: 'Install' }));

    expect(commands).toEqual(['opencode auth login', 'npm install -g @google/gemini-cli']);
    chat.dispose();
    session.dispose();
  });
});
