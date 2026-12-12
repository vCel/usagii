import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor, within } from '@solidjs/testing-library';
import {
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  encodeMessage,
  makeModelRouteId,
  PROTOCOL_VERSION,
  type ProviderRecord,
  unifiedApiPeerId,
} from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createEngineIpc, type ProviderSessionIpc } from '../src/lib/engine-ipc';
import { createProviderSession } from '../src/lib/provider-session';
import { ProvidersPanel, type ProvidersPanelProps } from '../src/pages/ProvidersPanel';
import { IndexTabsHost } from '../src/primitives/tabs';

afterEach(() => {
  cleanup();
});

/** The panel inside the real settings host, so provider pages get their "Providers /" back link. */
function renderPanel(props: ProvidersPanelProps) {
  return render(() => (
    <PrimitiveI18nProvider i18n={createI18n('en')}>
      <IndexTabsHost
        ariaLabel="Settings"
        tabs={[{ id: 'providers', label: 'Providers' }]}
        value="providers"
        onChange={() => {}}
      >
        <ProvidersPanel {...props} />
      </IndexTabsHost>
    </PrimitiveI18nProvider>
  ));
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Opens a provider card; its accessible name starts with the card label. */
function openCard(view: ReturnType<typeof render>, label: string): void {
  const name = new RegExp(`^${escapeRegExp(label)}(\\s|$)`);
  const match = view
    .queryAllByRole('button', { name })
    .filter((b) => b.classList.contains('ura-action-card'));
  if (!match[0]) throw new Error(`no card named ${label}`);
  fireEvent.click(match[0]);
}
/** Back to the grid through the header breadcrumb. */
function backToGrid(view: ReturnType<typeof render>): void {
  const crumb = view.container.querySelector<HTMLButtonElement>('.ura-index-crumb');
  if (crumb === null) throw new Error('no breadcrumb: not on a provider page');
  fireEvent.click(crumb);
}
function createFakeProviderIpc(): {
  readonly ipc: ProviderSessionIpc;
  readonly getModels: () => typeof models;
} {
  let providers: ProviderRecord[] = [...BUILTIN_PROVIDERS];
  let models = [...BUILTIN_PROVIDER_MODELS];
  const harnesses = BUILTIN_HARNESS_MANIFESTS.map((m) => ({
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

  return {
    getModels: () => models,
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
      async setProviderBindings(providerId: string, useWiths: readonly string[]) {
        const current = providers.find((p) => p.providerId === providerId);
        if (!current) throw new Error('unknown_provider');
        const deduped = [...new Set(useWiths)];
        const saved: ProviderRecord = {
          ...current,
          useWith: deduped[0] ?? current.useWith,
          useWiths: deduped,
        };
        providers.splice(providers.indexOf(current), 1, saved);
        return saved;
      },
      async addProviderModel(input) {
        const current = providers.find((p) => p.providerId === input.providerId);
        if (!current) throw new Error('unknown_provider');
        const entry = {
          modelId: input.modelId,
          ...(input.displayName ? { displayName: input.displayName } : {}),
          ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
          ...(input.maxOutputTokens !== undefined
            ? { maxOutputTokens: input.maxOutputTokens }
            : {}),
          ...(input.reasoningLevels !== undefined
            ? { reasoningLevels: [...input.reasoningLevels] }
            : {}),
          ...(input.inputModalities !== undefined
            ? { inputModalities: [...input.inputModalities] }
            : {}),
          ...(input.outputModalities !== undefined
            ? { outputModalities: [...input.outputModalities] }
            : {}),
          ...(input.imageGeneration !== undefined
            ? { imageGeneration: input.imageGeneration }
            : {}),
          ...(input.toolCalls !== undefined ? { toolCalls: input.toolCalls } : {}),
        };
        const saved: ProviderRecord = {
          ...current,
          models: [...current.models.filter((m) => m.modelId !== input.modelId), entry],
        };
        providers = providers.map((p) => (p.providerId === saved.providerId ? saved : p));
        const harnessId = current.accessMode === 'local' ? 'local-api' : 'direct-api';
        const routeId = makeModelRouteId(harnessId, current.providerId, input.modelId);
        models = [
          ...models.filter((m) => m.routeId !== routeId),
          {
            routeId,
            harnessId,
            providerId: current.providerId,
            modelId: input.modelId,
            displayName: input.displayName ?? input.modelId,
            contextWindow: input.contextWindow ?? null,
            hidden: false,
            favorite: false,
            lastUsedAt: null,
            retired: false,
            provenance: 'user_override',
            capabilities: {
              images: input.inputModalities?.includes('image') ? 'supported' : 'unknown',
              tools: input.toolCalls ? 'supported' : 'unknown',
              reasoningEffort: (input.reasoningLevels?.length ?? 0) > 0 ? 'supported' : 'unknown',
              cacheControl: 'unknown',
              ...(input.maxOutputTokens !== undefined
                ? { maxOutputTokens: input.maxOutputTokens }
                : {}),
              ...(input.reasoningLevels !== undefined
                ? { reasoningLevels: [...input.reasoningLevels] }
                : {}),
              ...(input.inputModalities !== undefined
                ? { inputModalities: [...input.inputModalities] }
                : {}),
              ...(input.outputModalities !== undefined
                ? { outputModalities: [...input.outputModalities] }
                : {}),
              ...(input.imageGeneration !== undefined
                ? { imageGeneration: input.imageGeneration }
                : {}),
            },
          },
        ];
        return { provider: saved, models };
      },
      async removeProviderModel(input) {
        const current = providers.find((p) => p.providerId === input.providerId);
        if (!current) throw new Error('unknown_provider');
        const saved: ProviderRecord = {
          ...current,
          models: current.models.filter((m) => m.modelId !== input.modelId),
        };
        providers = providers.map((p) => (p.providerId === saved.providerId ? saved : p));
        models = models.filter(
          (m) => !(m.providerId === input.providerId && m.modelId === input.modelId),
        );
        return { provider: saved, models };
      },
      async probeProviderModels() {
        return {
          ok: true,
          errorCode: null,
          models: [
            { modelId: 'probed-model-1', displayName: 'Probed Model 1', contextWindow: 128_000 },
          ],
        };
      },
      async upsertProvider(input) {
        const useWiths =
          input.useWiths && input.useWiths.length > 0 ? [...input.useWiths] : [input.useWith];
        const created: ProviderRecord = {
          providerId: input.providerId ?? 'custom:new',
          displayName: input.displayName,
          kind: input.providerId === 'openrouter' ? 'builtin' : 'custom',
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
          useWith: useWiths[0] ?? input.useWith,
          useWiths,
          models: input.models,
          hasKey: providers.some(
            (provider) => provider.providerId === input.providerId && provider.hasKey,
          ),
        };
        providers = [...providers.filter((p) => p.providerId !== created.providerId), created];
        return { provider: created };
      },
      async deleteProvider(providerId) {
        const before = providers.length;
        providers = providers.filter((p) => p.providerId !== providerId);
        return { providerId, removed: providers.length < before };
      },
      async fetchProviderModels(providerId) {
        models = [
          ...models,
          {
            routeId: makeModelRouteId('direct-api', providerId, 'gpt-5-preview'),
            harnessId: 'direct-api',
            providerId,
            modelId: 'gpt-5-preview',
            displayName: 'GPT-5 Preview',
            contextWindow: 400_000,
            hidden: false,
            favorite: false,
            lastUsedAt: null,
            retired: false,
            provenance: 'discovered',
            capabilities: {
              images: 'supported',
              tools: 'supported',
              reasoningEffort: 'supported',
              cacheControl: 'unknown',
            },
          },
        ];
        return {
          diff: {
            providerId,
            fetchedAt: 200,
            ok: true,
            errorCode: null,
            added: ['gpt-5-preview'],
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
        const next = {
          ...found,
          hidden: input.hidden ?? found.hidden,
          favorite: input.favorite ?? found.favorite,
          lastUsedAt: input.lastUsedAt !== undefined ? input.lastUsedAt : found.lastUsedAt,
        };
        models = models.map((m) => (m.routeId === input.routeId ? next : m));
        return { model: next };
      },
      async testProvider(providerId) {
        return { providerId, ok: true, errorCode: null, message: null, latencyMs: 1 };
      },
      async setProviderKey(providerId) {
        providers = providers.map((provider) =>
          provider.providerId === providerId ? { ...provider, hasKey: true } : provider,
        );
        return true;
      },
      async removeProviderKey(providerId) {
        const existed = providers.some(
          (provider) => provider.providerId === providerId && provider.hasKey,
        );
        providers = providers.map((provider) =>
          provider.providerId === providerId ? { ...provider, hasKey: false } : provider,
        );
        return existed;
      },
      async hasProviderKey() {
        return false;
      },
      async probeHarnesses() {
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

describe('M6 ProvidersPanel UI and engine IPC', () => {
  test('grid lists every provider; a provider page shows its own models, auto-fills, toggles and removes models without selecting', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    const selectRoute = spyOn(session, 'selectRoute');
    const view = renderPanel({ session, locale: 'en' });

    const grid = within(view.getByRole('list', { name: 'Providers' }));
    // Active grid has the leading dashed "+ Add provider" card plus every effectively active canonical provider.
    const allIds = new Set(session.providers().map((p) => p.providerId));
    const expectedActiveCount = session.providers().filter((provider) => {
      const apiPeer = unifiedApiPeerId(provider.providerId);
      if (apiPeer && allIds.has(apiPeer)) return false;
      return provider.enabled && provider.available;
    }).length;
    expect(grid.getAllByRole('listitem')).toHaveLength(expectedActiveCount + 1);
    expect(grid.getByRole('button', { name: 'Add provider' })).toBeTruthy();

    // OpenAI shows its own models in clean cards with display name + mono model id.
    openCard(view, 'OpenAI');
    const openaiEl = view.getByRole('article', { name: 'OpenAI' });
    const openai = within(openaiEl);
    expect(openai.getByText('gpt-4.1-mini')).toBeTruthy();

    // Auto-Fill adds the discovered model and shows the diff on this provider's page.
    fireEvent.click(openai.getByRole('button', { name: 'Auto-Fill' }));
    await openai.findByText('Discovery for openai: +1 added, ~0 changed, -0 retired.');
    expect(openai.getByText('gpt-5-preview')).toBeTruthy();

    // Toggling a model switch stages a change and shows the floating Save Changes bar; saving persists hidden flag.
    const modelSwitch = openai.getByRole<HTMLButtonElement>('switch', {
      name: /Enable model GPT-4\.1 Mini/i,
    });
    await waitFor(() => expect(modelSwitch.disabled).toBe(false));
    fireEvent.click(modelSwitch);
    fireEvent.click(openai.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(
        fake.getModels().find((m) => m.providerId === 'openai' && m.modelId === 'gpt-4.1-mini')
          ?.hidden,
      ).toBe(true),
    );
    await waitFor(() =>
      expect(Boolean(openaiEl.querySelector('.ura-sticky-save-bar'))).toBe(false),
    );
    expect(selectRoute).not.toHaveBeenCalled();

    // Adding a custom model with capabilities via morphing Add model, and permanently removing an existing one via inline edit accordion.
    fireEvent.click(openai.getByRole('button', { name: 'Add model' }));
    fireEvent.input(openai.getByLabelText('Model ID'), { target: { value: 'gpt-custom-1' } });
    fireEvent.input(openai.getByLabelText('Max output tokens'), { target: { value: '65536' } });
    fireEvent.input(openai.getByRole('textbox', { name: 'Reasoning levels' }), {
      target: { value: 'low, medium, high' },
    });
    const addButtons = openai.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addButtons[addButtons.length - 1] as HTMLElement);
    fireEvent.click(openai.getByRole('button', { name: 'Edit model gpt-4.1-mini' }));
    fireEvent.click(openai.getByRole('button', { name: 'Remove model gpt-4.1-mini' }));
    fireEvent.click(openai.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => {
      const openaiModels = fake.getModels().filter((m) => m.providerId === 'openai');
      expect(openaiModels.some((m) => m.modelId === 'gpt-custom-1')).toBe(true);
      expect(openaiModels.some((m) => m.modelId === 'gpt-4.1-mini')).toBe(false);
    });
    // saveAll clears its drafts and `saving()` only after every engine call settles, and
    // useLeaveGuard's isBlocked silently ignores navigation while the save is in flight.
    // Wait for the save bar to go away before leaving the page.
    await waitFor(() =>
      expect(Boolean(openaiEl.querySelector('.ura-sticky-save-bar'))).toBe(false),
    );

    // Search narrows the grid to matching providers without a filter bar.
    backToGrid(view);
    expect(view.queryByRole('radiogroup', { name: 'Filter providers' })).toBeNull();
    fireEvent.input(view.getByRole('searchbox', { name: 'Search providers' }), {
      target: { value: 'Ollama' },
    });
    openCard(view, 'Ollama (Local)');
    await view.findByText('qwen2.5-coder:14b');
    expect(selectRoute).not.toHaveBeenCalled();
    session.dispose();
  });

  // shortcut: 29-target roster re-probe is slow on Windows; increase only if this nears 60 s.
  test('creates, edits inline with StickySaveBar, tests and deletes an endpoint', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    fireEvent.click(view.getByRole('button', { name: 'Custom endpoint' }));
    // Model list path field is removed.
    expect(view.queryByLabelText(/Model list path/i)).toBeNull();
    fireEvent.input(view.getByLabelText('Name'), { target: { value: 'Local vLLM' } });
    fireEvent.input(view.getByLabelText('Base URL'), {
      target: { value: 'http://127.0.0.1:8000' },
    });
    // Find Models probes and populates models right on the create screen.
    fireEvent.click(view.getByRole('button', { name: 'Find Models' }));
    await view.findByText('probed-model-1');
    fireEvent.click(view.getByRole('button', { name: 'Add model' }));
    fireEvent.input(view.getByLabelText('Model ID'), { target: { value: 'local-model' } });
    const addModelBtns = view.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addModelBtns[addModelBtns.length - 1] as HTMLElement);
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));

    // Saved: opens the new provider's Configure page.
    await view.findByRole('article', { name: 'Local vLLM' });
    expect(session.endpoints()[0]?.models.map((m) => m.modelId)).toEqual([
      'probed-model-1',
      'local-model',
    ]);

    const card = () => within(view.getByRole('article', { name: 'Local vLLM' }));
    // Edit name, multi-select OpenAI Codex alongside OpenCode, and enter API key, then save via StickySaveBar.
    fireEvent.input(card().getByLabelText('Name'), { target: { value: 'Local inference' } });
    fireEvent.click(card().getByRole('button', { name: /^OpenAI Codex/ }));
    const setKey = spyOn(session, 'setKey');
    const key = card().getByLabelText<HTMLInputElement>('API key');
    expect(key.type).toBe('password');
    expect(key.getAttribute('autocomplete')).toBe('off');
    expect(key.getAttribute('spellcheck')).toBe('false');
    fireEvent.input(key, { target: { value: 'fake-endpoint-key' } });
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));

    await view.findByRole('article', { name: 'Local inference' });
    const updatedCard = () => within(view.getByRole('article', { name: 'Local inference' }));
    await updatedCard().findByRole('button', { name: 'Replace' });
    expect(setKey).toHaveBeenCalledWith('custom:new', 'fake-endpoint-key');
    expect(session.endpoints()[0]?.useWiths).toEqual(['opencode', 'codex']);

    const testButton = () =>
      updatedCard().getByRole<HTMLButtonElement>('button', { name: 'Test Connection' });
    await waitFor(() => expect(testButton().disabled).toBe(false));
    fireEvent.click(testButton());
    await view.findByText('OK · 1 ms');
    fireEvent.click(updatedCard().getByRole('button', { name: 'More actions' }));
    fireEvent.click(view.getByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(session.endpoints()).toHaveLength(0));

    await view.findByRole('list', { name: 'Providers' });
    expect(view.queryByRole('list', { name: 'Official CLI harnesses' })).toBeNull();
    session.dispose();
  }, 60_000);

  test('saves an entered endpoint key after creating the endpoint', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const setKey = spyOn(session, 'setKey');
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    fireEvent.click(view.getByRole('button', { name: 'Custom endpoint' }));
    fireEvent.input(view.getByLabelText('Name'), { target: { value: 'Remote API' } });
    fireEvent.input(view.getByLabelText('Base URL'), {
      target: { value: 'https://inference.example' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Add model' }));
    fireEvent.input(view.getByLabelText('Model ID'), { target: { value: 'example-model' } });
    const addBtns = view.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addBtns[addBtns.length - 1] as HTMLElement);
    fireEvent.input(view.getByLabelText('API key'), { target: { value: 'fake-remote-key' } });
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));
    await view.findByRole('button', { name: 'Replace' });
    await setKey.mock.results[0]?.value;
    expect(setKey).toHaveBeenCalledWith('custom:new', 'fake-remote-key');
    session.dispose();
  });

  test('saves and removes the OpenRouter key via StickySaveBar', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    const setKey = spyOn(session, 'setKey');
    const removeKey = spyOn(session, 'removeKey');
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenRouter');
    const row = within(view.getByRole('article', { name: 'OpenRouter' }));
    fireEvent.input(row.getByLabelText('API key'), { target: { value: 'fake-openrouter-key' } });
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await row.findByRole('button', { name: 'Replace' });
    expect(setKey).toHaveBeenCalledWith('openrouter', 'fake-openrouter-key');
    // Wait for the whole save to settle (the panel is busy until it does).
    await waitFor(() =>
      expect(Boolean(view.container.querySelector('.ura-sticky-save-bar'))).toBe(false),
    );
    fireEvent.click(row.getByRole('button', { name: 'Replace' }));
    expect(row.getByLabelText<HTMLInputElement>('API key').value).toBe('');
    fireEvent.click(row.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(removeKey).toHaveBeenCalledWith('openrouter'));
    await row.findByLabelText('API key');
    session.dispose();
  });

  test('shows a localized key rejection inline without clearing the input', async () => {
    const { ipc } = createFakeProviderIpc();
    ipc.setProviderKey = async () => Promise.reject('invalid_key');
    const session = createProviderSession(ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenRouter');
    const row = within(view.getByRole('article', { name: 'OpenRouter' }));
    const input = row.getByLabelText<HTMLInputElement>('API key');
    fireEvent.input(input, { target: { value: 'bad key' } });
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    expect((await row.findByRole('alert')).textContent).toContain('Enter a valid API key');
    expect(input.value).toBe('bad key');
    expect(row.queryByText('Key saved')).toBeNull();
    session.dispose();
  });

  test('edits OpenRouter models, switches API style and multi-selects installed harnesses inline', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    await session.probeHarnesses();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenRouter');
    const rowEl = view.getByRole('article', { name: 'OpenRouter' });
    const row = within(rowEl);
    fireEvent.click(row.getByRole('button', { name: 'Add model' }));
    fireEvent.input(row.getByLabelText('Model ID'), {
      target: { value: 'anthropic/claude-example' },
    });
    const addBtns = row.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addBtns[addBtns.length - 1] as HTMLElement);
    fireEvent.click(row.getByRole('combobox', { name: 'API style' }));
    fireEvent.click(view.getByRole('option', { name: 'Anthropic' }));
    // Not-installed Claude Code is omitted from selection; installed OpenCode is shown.
    expect(row.queryByRole('button', { name: /^Claude Code/ })).toBeNull();
    fireEvent.click(row.getByRole('button', { name: /^OpenCode/ }));
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(session.providers().find((p) => p.providerId === 'openrouter')).toMatchObject({
        kind: 'builtin',
        apiStyle: 'anthropic',
      }),
    );
    expect(
      session
        .providers()
        .find((p) => p.providerId === 'openrouter')
        ?.models.some((m) => m.modelId === 'anthropic/claude-example'),
    ).toBe(true);
    await waitFor(() => expect(Boolean(rowEl.querySelector('.ura-sticky-save-bar'))).toBe(false));

    fireEvent.click(row.getByRole('button', { name: 'Edit model anthropic/claude-example' }));
    fireEvent.click(row.getByRole('button', { name: 'Remove model anthropic/claude-example' }));
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() =>
      expect(
        session
          .providers()
          .find((p) => p.providerId === 'openrouter')
          ?.models.some((m) => m.modelId === 'anthropic/claude-example'),
      ).toBe(false),
    );
    session.dispose();
  });

  test('re-filters installed target options when the API style changes and omits not-installed harnesses', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    fireEvent.click(view.getByRole('button', { name: 'Custom endpoint' }));
    const group = () => within(view.getByRole('group', { name: 'Assigned Harnesses' }));
    expect(group().queryByRole('button', { name: /^Direct \(no harness\)/ })).toBeNull();
    expect(group().getByRole('button', { name: /^OpenCode/ })).toBeTruthy();
    expect(group().getByRole('button', { name: /^OpenAI Codex/ })).toBeTruthy();
    fireEvent.click(view.getByRole('combobox', { name: 'API style' }));
    fireEvent.click(view.getByRole('option', { name: 'Anthropic' }));
    // Claude Code is not installed in the fixture, so it is omitted rather than shown disabled.
    expect(group().queryByRole('button', { name: /^Claude Code/ })).toBeNull();
    expect(group().queryByRole('button', { name: /^Direct \(no harness\)/ })).toBeNull();
    expect(group().queryByRole('button', { name: /^OpenAI Codex/ })).toBeNull();
    expect(group().getByRole('button', { name: /^OpenCode/ })).toBeTruthy();
    session.dispose();
  });

  test('createEngineIpc encodes/decodes M6 provider & harness probe commands', async () => {
    const calls: string[] = [];
    const ipc = createEngineIpc(async (_cmd, args) => {
      const raw = JSON.parse(String(args?.rawJson)) as { id: string; type: string };
      calls.push(raw.type);
      if (raw.type === 'provider.roster.get') {
        return encodeMessage({
          v: PROTOCOL_VERSION,
          id: raw.id,
          type: 'provider.roster',
          payload: { providers: [], models: [], harnesses: [] },
        });
      }
      return encodeMessage({
        v: PROTOCOL_VERSION,
        id: raw.id,
        type: 'harness.probe.result',
        payload: { harnesses: [] },
      });
    });

    expect(await ipc.getProviderRoster()).toEqual({ providers: [], models: [], harnesses: [] });
    expect(await ipc.probeHarnesses()).toEqual({ harnesses: [] });
    expect(calls).toEqual(['provider.roster.get', 'harness.probe']);
  });

  test('sends provider keys only to the dedicated Tauri command', async () => {
    const calls: unknown[] = [];
    const ipc = createEngineIpc(async (command, args) => {
      calls.push({ command, args });
      return true;
    });
    expect(await ipc.setProviderKey('openrouter', 'fake-router-key')).toBe(true);
    expect(calls).toEqual([
      { command: 'provider_key_store', args: { providerId: 'openrouter', key: 'fake-router-key' } },
    ]);
  });
});

describe('S5.1 Providers card grid and Add control', () => {
  test('renders one tall card per configured endpoint plus the leading dashed Add provider card', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    const allItems = Array.from(
      view.container.querySelectorAll<HTMLElement>('.ura-action-grid-item'),
    );
    // First item in Active grid is the dashed Add provider card; the rest are the provider records.
    const allIds = new Set(session.providers().map((p) => p.providerId));
    const canonical = session.providers().filter((p) => {
      const apiPeer = unifiedApiPeerId(p.providerId);
      if (apiPeer && allIds.has(apiPeer)) return false;
      return p.kind === 'custom' || p.enabled || p.hasKey;
    });
    expect(allItems).toHaveLength(canonical.length + 1);
    expect(allItems[0]?.querySelector('.ura-action-card-add')).not.toBeNull();
    const providerCards = allItems.slice(1);
    for (const provider of canonical) {
      const card = providerCards.find((el) => el.textContent?.includes(provider.displayName));
      if (!card) throw new Error(`no card for ${provider.displayName}`);
      expect(card.querySelector('.ura-provider-logo, .ura-provider-plug')).not.toBeNull();
      if (provider.accessMode === 'subscription' && provider.providerId !== 'opencode-go') {
        expect(card.textContent).toContain(provider.accountAlias);
      } else if (provider.baseUrl) {
        expect(card.textContent).toContain(provider.baseUrl);
      }
    }
    session.dispose();
  });

  test('shows no status or key text on a card that the record does not state', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    const cards = Array.from(
      view.container.querySelectorAll<HTMLElement>('.ura-action-grid-item'),
    ).slice(1);
    for (const card of cards) {
      expect(card.textContent).not.toMatch(/\b(connected|online|healthy|ready)\b/i);
      expect(card.textContent).not.toContain('Key saved');
      expect(card.textContent).not.toMatch(/no key/i);
    }
    session.dispose();
  });

  test('the card itself opens the provider with no Configure button, and toggling the card switch never navigates', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const enable = spyOn(
      session as unknown as {
        setProviderEnabled(providerId: string, enabled: boolean): Promise<ProviderRecord | null>;
      },
      'setProviderEnabled',
    );
    enable.mockImplementation(async () => null);
    const view = renderPanel({ session, locale: 'en' });

    const body = view.getAllByRole('button', { name: /^OpenAI(\s|$)/ })[0];
    if (!body) throw new Error('no OpenAI card');
    const item = body.closest<HTMLElement>('li');
    if (!item) throw new Error('no OpenAI list item');
    expect(body.querySelector('button')).toBeNull();
    expect(body.querySelector('.ura-action-card-footer')).toBeNull();

    const footer = item.querySelector<HTMLElement>('.ura-action-card-footer') as HTMLElement;
    expect(within(footer).queryByRole('button', { name: 'Configure' })).toBeNull();
    expect(footer.textContent).toMatch(/\d+ models/);

    fireEvent.click(within(item).getByRole('switch', { name: 'Disable: OpenAI' }));
    await waitFor(() => expect(enable).toHaveBeenCalled());
    expect(view.queryByRole('article', { name: 'OpenAI' })).toBeNull();

    openCard(view, 'OpenAI');
    expect(view.getByRole('article', { name: 'OpenAI' })).toBeTruthy();
    session.dispose();
  });

  test('places the Add provider card as a dashed outline button at the start of the Active grid', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    const grid = view.getByRole('list', { name: 'Providers' });
    const firstItem = grid.querySelector('li');
    const add = within(firstItem as HTMLElement).getByRole('button', { name: 'Add provider' });
    expect(add.classList.contains('ura-action-card-add')).toBe(true);
    session.dispose();
  });

  test('exposes the responsive grid hooks from ActionCardGrid: shared card grid classes, tall density and the one-column marker', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    const list = view.getByRole('list', { name: 'Providers' });
    expect(list.classList.contains('ura-choice-grid')).toBe(true);
    expect(list.classList.contains('ura-action-grid')).toBe(true);
    expect(list.classList.contains('ura-action-grid-tall')).toBe(true);
    expect(list.getAttribute('data-narrow-columns')).toBe('1');
    session.dispose();
  });
});

type EndpointInput = Parameters<ProviderSessionIpc['upsertProvider']>[0];

const ASSIGNED_HARNESSES = /^(Assigned Harnesses|Use with)$/;
const DIRECT = /^Direct \(no harness\)/;

function endpointInput(
  providerId: string,
  displayName: string,
  apiStyle: 'openai' | 'anthropic',
  useWith: string,
  baseUrl: string,
): EndpointInput {
  return {
    providerId,
    displayName,
    apiStyle,
    useWith,
    baseUrl,
    models: [{ modelId: 'local-model' }],
    modelsEndpoint: '/v1/models',
    enabled: true,
  } as EndpointInput;
}

async function loadWithEndpoints(): Promise<{
  readonly fake: ReturnType<typeof createFakeProviderIpc>;
  readonly session: ReturnType<typeof createProviderSession>;
}> {
  const fake = createFakeProviderIpc();
  await fake.ipc.upsertProvider(
    endpointInput(
      'custom:openai-local',
      'OpenAI local',
      'openai',
      'direct',
      'http://127.0.0.1:8000',
    ),
  );
  await fake.ipc.upsertProvider(
    endpointInput(
      'custom:anthropic-local',
      'Anthropic local',
      'anthropic',
      'opencode',
      'http://127.0.0.1:9000',
    ),
  );
  const session = createProviderSession(fake.ipc);
  await session.load();
  return { fake, session };
}

function expectBefore(first: Element, second: Element): void {
  expect(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
}

describe('S5.5 endpoint detail order and Assigned Harnesses', () => {
  test('the detail orders connection and auth, then Assigned Harnesses, then the models list', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI local');
    const card = within(view.getByRole('article', { name: 'OpenAI local' }));

    const baseUrl = card.getByDisplayValue('http://127.0.0.1:8000');
    const apiKey = card.getByLabelText('API key');
    const group = card.getByRole('group', { name: ASSIGNED_HARNESSES });
    const models = card.getByText(/^Models \(\d+\/\d+ enabled\)$/);
    expectBefore(apiKey, baseUrl);
    expectBefore(baseUrl, group);
    expectBefore(group, models);
    session.dispose();
  });

  test('Assigned Harnesses is a multi-select 3-column grid with logos, omitting not-installed harnesses', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI local');
    const card = within(view.getByRole('article', { name: 'OpenAI local' }));
    const groupEl = card.getByRole('group', { name: ASSIGNED_HARNESSES });
    expect(groupEl.classList.contains('ura-harness-select-grid')).toBe(true);
    const group = within(groupEl);

    const buttons = group.getAllByRole('button');
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    // Direct (no harness) and not-installed harnesses (e.g. Claude Code) are never offered.
    expect(group.queryByRole('button', { name: DIRECT })).toBeNull();
    expect(group.queryByRole('button', { name: /^Claude Code/ })).toBeNull();
    // Each harness card carries a logo mark.
    for (const btn of buttons) {
      expect(btn.querySelector('.ura-provider-logo, .ura-provider-plug')).not.toBeNull();
    }

    // Multi-select OpenCode and OpenAI Codex.
    const opencode = group.getByRole('button', { name: /^OpenCode/ });
    const codex = group.getByRole('button', { name: /^OpenAI Codex/ });
    fireEvent.click(opencode);
    fireEvent.click(codex);
    expect(opencode.getAttribute('aria-pressed')).toBe('true');
    expect(codex.getAttribute('aria-pressed')).toBe('true');
    session.dispose();
  });

  test('shows an empty state linking to Harnesses when no installed harness supports the provider', async () => {
    const fake = createFakeProviderIpc();
    const realGetRoster = fake.ipc.getProviderRoster;
    fake.ipc.getProviderRoster = async () => {
      const roster = await realGetRoster();
      return {
        ...roster,
        harnesses: roster.harnesses.map((entry) => ({
          ...entry,
          binaryPath: null,
          manifest: {
            ...entry.manifest,
            certification: {
              ...entry.manifest.certification,
              state: 'unavailable',
              verifiedVersion: null,
            },
          },
        })),
      };
    };
    const session = createProviderSession(fake.ipc);
    await session.load();
    let openedHarnesses = 0;
    const view = renderPanel({
      session,
      locale: 'en',
      onOpenHarnesses: () => {
        openedHarnesses += 1;
      },
    });
    openCard(view, 'Groq');
    const card = within(view.getByRole('article', { name: 'Groq' }));
    const alert = card.getByRole('alert');
    expect(alert.textContent).toContain('No harness is enabled');
    fireEvent.click(within(alert).getByRole('button', { name: 'Open Harnesses' }));
    expect(openedHarnesses).toBe(1);
    session.dispose();
  });

  test('built-in providers (e.g. Groq) can assign multiple installed harnesses and save via StickySaveBar', async () => {
    const { session } = await loadWithEndpoints();
    const setBindings = spyOn(session, 'setProviderBindings');
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'Groq');
    const card = within(view.getByRole('article', { name: 'Groq' }));
    const group = within(card.getByRole('group', { name: ASSIGNED_HARNESSES }));

    fireEvent.click(group.getByRole('button', { name: /^OpenCode/ }));
    fireEvent.click(group.getByRole('button', { name: /^OpenAI Codex/ }));
    // Staged until Save Changes is clicked!
    expect(setBindings).not.toHaveBeenCalled();
    fireEvent.click(card.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(setBindings).toHaveBeenCalledTimes(1));
    expect(setBindings).toHaveBeenCalledWith('groq', ['opencode', 'codex']);
    session.dispose();
  });

  test('toggling harnesses in Configure stages the change and a failed save keeps the staged choice', async () => {
    const { fake, session } = await loadWithEndpoints();
    const saveEndpoint = spyOn(session, 'saveEndpoint');
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI local');
    expect(saveEndpoint).not.toHaveBeenCalled();

    const card = within(view.getByRole('article', { name: 'OpenAI local' }));
    const group = within(card.getByRole('group', { name: ASSIGNED_HARNESSES }));
    const codex = group.getByRole('button', { name: /^OpenAI Codex/ });
    fireEvent.click(codex);
    expect(saveEndpoint).not.toHaveBeenCalled();
    expect(codex.getAttribute('aria-pressed')).toBe('true');

    fake.ipc.upsertProvider = async () => Promise.reject('network');
    fireEvent.click(card.getByRole('button', { name: 'Save Changes' }));
    await card.findByRole('alert');
    expect(saveEndpoint).toHaveBeenCalledTimes(1);
    expect(group.getByRole('button', { name: /^OpenAI Codex/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    session.dispose();
  });

  test('Duplicate in the overflow menu opens a pre-filled copy with a numbered name and saves a new custom endpoint', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI');
    const card = within(view.getByRole('article', { name: 'OpenAI' }));

    fireEvent.click(card.getByRole('button', { name: 'More actions' }));
    fireEvent.click(view.getByRole('menuitem', { name: 'Duplicate' }));
    const nameInput = view.getByLabelText<HTMLInputElement>('Name');
    expect(nameInput.value).toBe('OpenAI 2');
    expect(view.getByLabelText<HTMLInputElement>('Base URL').value).toBe('https://api.openai.com');

    fireEvent.input(nameInput, { target: { value: 'OpenAI Staging' } });
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));
    await view.findByRole('article', { name: 'OpenAI Staging' });
    expect(session.endpoints().some((p) => p.displayName === 'OpenAI Staging')).toBe(true);
    session.dispose();
  });

  test('the overflow menu opens from the keyboard and arrow keys move between its actions', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI');
    const trigger = within(view.getByRole('article', { name: 'OpenAI' })).getByRole('button', {
      name: 'More actions',
    });

    fireEvent.keyDown(trigger, { key: 'Enter' });
    const duplicate = view.getByRole('menuitem', { name: 'Duplicate' });
    await waitFor(() => expect(document.activeElement).toBe(duplicate));
    fireEvent.keyDown(duplicate, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(document.activeElement).toBe(view.getByRole('menuitem', { name: 'Remove from list' })),
    );
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    await waitFor(() => expect(view.queryByRole('menuitem', { name: 'Duplicate' })).toBeNull());
    session.dispose();
  });
});

describe('S5.8 Add provider catalog', () => {
  const UNAVAILABLE_BUILTINS = ['Amazon Bedrock', 'Google Vertex AI'];

  function openCatalog(view: ReturnType<typeof render>): void {
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
  }

  function catalogEntry(view: ReturnType<typeof render>, label: string): HTMLElement {
    const entry = view
      .getByText(label)
      .closest<HTMLElement>('button, li, article, [role="listitem"]');
    if (!entry) throw new Error(`no catalog entry for ${label}`);
    return entry;
  }

  test('+ Add opens Popular (7 presets + Custom endpoint), borderless Providers back button, type filter, and Show All', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCatalog(view);

    // Header back breadcrumb + All / API / OAuth SegmentedControl (no Local in catalog)
    expect(view.getByRole('button', { name: 'Providers' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'All' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'API' })).toBeTruthy();
    expect(view.getByRole('button', { name: 'OAuth' })).toBeTruthy();

    // Popular section shows Custom endpoint + the 7 unified popular presets
    const popularList = view.getByRole('list', { name: 'Popular' });
    expect(within(popularList).getByRole('button', { name: 'Custom endpoint' })).toBeTruthy();
    for (const name of [
      'OpenAI',
      'Anthropic',
      'Google',
      'xAI',
      'GitHub Copilot',
      'OpenCode Go',
      'OpenRouter',
    ]) {
      expect(within(popularList).getByText(name)).toBeTruthy();
    }

    // All Providers starts collapsed behind Show All (N) and excludes local endpoints & paired OAuth peers
    const allIds = new Set(session.providers().map((p) => p.providerId));
    const nonLocalCanonicalBuiltIns = session.providers().filter((provider) => {
      if (provider.kind === 'custom' || provider.accessMode === 'local') return false;
      const apiPeer = unifiedApiPeerId(provider.providerId);
      return !(apiPeer && allIds.has(apiPeer));
    });
    const showAllBtn = view.getByRole('button', {
      name: new RegExp(`Show all providers\\s*${nonLocalCanonicalBuiltIns.length}`),
    });
    expect(showAllBtn).toBeTruthy();
    expect(view.queryByText('Ollama (Local)')).toBeNull();
    expect(view.queryByText('LM Studio (Local)')).toBeNull();
    expect(view.getByRole('searchbox')).toBeTruthy();
    expect(view.queryByText(/install/i)).toBeNull();
    session.dispose();
  });

  test('typing in the catalog search filters by label, provider id, and hidden aliases, and type filter switches API/OAuth', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCatalog(view);
    const search = view.getByRole('searchbox');

    // Hidden alias search: "claude" matches unified Anthropic card
    fireEvent.input(search, { target: { value: 'claude' } });
    const allList = view.getByRole('list', { name: 'All Providers' });
    expect(within(allList).getByText('Anthropic')).toBeTruthy();

    // Hidden alias search: "chatgpt" matches unified OpenAI card
    fireEvent.input(search, { target: { value: 'chatgpt' } });
    expect(within(allList).getByText('OpenAI')).toBeTruthy();

    // Direct provider id / label match
    fireEvent.input(search, { target: { value: 'groq' } });
    expect(within(allList).getByText('Groq')).toBeTruthy();
    expect(within(allList).queryByText('OpenAI')).toBeNull();

    // Hidden alias search: "explabs" matches Experiential Labs API
    fireEvent.input(search, { target: { value: 'explabs' } });
    expect(within(allList).getByText('Experiential Labs API')).toBeTruthy();

    // Clear search and test OAuth & API filter rail (unified dual-mode vendors appear under both!)
    fireEvent.input(search, { target: { value: '' } });
    fireEvent.click(view.getByRole('button', { name: 'OAuth' }));
    const oauthList = view.getByRole('list', { name: 'All Providers' });
    expect(within(oauthList).getByText('Anthropic')).toBeTruthy();
    expect(within(oauthList).getByText('OpenCode Go')).toBeTruthy();
    expect(within(oauthList).getByText('GitHub Copilot')).toBeTruthy();
    expect(within(oauthList).queryByText('Groq')).toBeNull();

    fireEvent.click(view.getByRole('button', { name: 'API' }));
    const apiList = view.getByRole('list', { name: 'All Providers' });
    expect(within(apiList).getByText('Anthropic')).toBeTruthy();
    expect(within(apiList).getByText('OpenCode Go')).toBeTruthy();
    expect(within(apiList).getByText('Token Harbor API')).toBeTruthy();
    expect(within(apiList).getByText('OpenKodo API')).toBeTruthy();
    expect(within(apiList).getByText('Experiential Labs API')).toBeTruthy();
    expect(within(apiList).queryByText('GitHub Copilot')).toBeNull();
    session.dispose();
  });

  test('an entry the app cannot add has no add or install button', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCatalog(view);
    const search = view.getByRole('searchbox');

    for (const label of UNAVAILABLE_BUILTINS) {
      fireEvent.input(search, { target: { value: label } });
      const entry = catalogEntry(view, label);
      expect(within(entry).queryAllByRole('button', { name: /\b(add|install)\b/i })).toHaveLength(
        0,
      );
      expect(entry.textContent).not.toMatch(/\binstall/i);
    }
    session.dispose();
  });

  test('Custom endpoint opens the unified endpoint editor, and saving it calls saveEndpoint', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const saveEndpoint = spyOn(session, 'saveEndpoint');
    const view = renderPanel({ session, locale: 'en' });
    openCatalog(view);

    fireEvent.click(view.getByRole('button', { name: 'Custom endpoint' }));
    fireEvent.input(view.getByLabelText('Name'), { target: { value: 'Local vLLM' } });
    fireEvent.input(view.getByLabelText('Base URL'), {
      target: { value: 'http://127.0.0.1:8000' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Add model' }));
    fireEvent.input(view.getByLabelText('Model ID'), { target: { value: 'local-model' } });
    const addBtns = view.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addBtns[addBtns.length - 1] as HTMLElement);
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(saveEndpoint).toHaveBeenCalledTimes(1));
    expect(saveEndpoint.mock.calls[0]?.[0]).toMatchObject({
      displayName: 'Local vLLM',
      baseUrl: 'http://127.0.0.1:8000',
    });
    session.dispose();
  });

  test('a dirty Custom endpoint draft asks before leaving and passes Save & Continue callback', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const confirmed: Array<() => void> = [];
    const savers: Array<(() => Promise<boolean>) | undefined> = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <IndexTabsHost
          ariaLabel="Settings"
          tabs={[{ id: 'providers', label: 'Providers' }]}
          value="providers"
          onChange={() => {}}
          confirmLeave={(proceed, saveAndProceed) => {
            confirmed.push(proceed);
            savers.push(saveAndProceed);
          }}
        >
          <ProvidersPanel session={session} locale="en" />
        </IndexTabsHost>
      </PrimitiveI18nProvider>
    ));
    openCatalog(view);
    fireEvent.click(view.getByRole('button', { name: 'Custom endpoint' }));
    fireEvent.input(view.getByLabelText('Name'), { target: { value: 'Draft endpoint' } });

    // Stepping back from Custom endpoint (opened via Add provider) asks before leaving and returns to Add provider.
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    expect(confirmed).toHaveLength(1);
    expect(typeof savers[0]).toBe('function');
    expect(view.getByLabelText<HTMLInputElement>('Name').value).toBe('Draft endpoint');

    confirmed[0]?.();
    await view.findByRole('list', { name: 'Popular' });
    session.dispose();
  });

  test('opening a catalog entry navigates to its provider page and sends no request', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    const writes = [
      spyOn(fake.ipc, 'upsertProvider'),
      spyOn(fake.ipc, 'deleteProvider'),
      spyOn(fake.ipc, 'fetchProviderModels'),
      spyOn(fake.ipc, 'updateProviderModel'),
      spyOn(fake.ipc, 'setProviderKey'),
      spyOn(fake.ipc, 'testProvider'),
    ];
    const selectRoute = spyOn(session, 'selectRoute');
    const view = renderPanel({ session, locale: 'en' });
    openCatalog(view);

    // Built-in catalog uses the same tall card grid anatomy as the main Providers grid.
    const popularList = view.getByRole('list', { name: 'Popular' });
    expect(popularList.classList.contains('ura-action-grid-tall')).toBe(true);

    fireEvent.click(view.getByRole('button', { name: /Show All/i }));
    const allList = view.getByRole('list', { name: 'All Providers' });
    expect(allList.classList.contains('ura-action-grid-tall')).toBe(true);

    fireEvent.click(within(allList).getByText('Groq'));
    expect(view.getByRole('article', { name: 'Groq' })).toBeTruthy();
    for (const spy of writes) expect(spy).not.toHaveBeenCalled();
    expect(selectRoute).not.toHaveBeenCalled();
    session.dispose();
  });

  test('Remove from list hides a built-in provider from the grid and re-opening it from Add provider restores it', async () => {
    globalThis.localStorage?.removeItem('usagii.providers.removed.v1');
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    // Open Anthropic (unified card), verify header back breadcrumb + OAuth | API Key SegmentedControl, then remove from list
    openCard(view, 'Anthropic');
    const anthropicEl = view.getByRole('article', { name: 'Anthropic' });
    expect(view.getByRole('button', { name: 'Providers' })).toBeTruthy();
    expect(within(anthropicEl).getByRole('button', { name: 'OAuth' })).toBeTruthy();
    expect(within(anthropicEl).getByRole('button', { name: 'API Key' })).toBeTruthy();
    fireEvent.click(within(anthropicEl).getByRole('button', { name: 'More actions' }));
    fireEvent.click(view.getByRole('menuitem', { name: 'Remove from list' }));

    // Returned to grid and Anthropic is hidden
    expect(view.getByRole('list', { name: 'Providers' })).toBeTruthy();
    expect(view.queryByText('Anthropic')).toBeNull();

    // Re-add from Add provider Popular section; back steps to Add provider first, then Providers.
    openCatalog(view);
    fireEvent.click(within(view.getByRole('list', { name: 'Popular' })).getByText('Anthropic'));
    expect(view.getByRole('article', { name: 'Anthropic' })).toBeTruthy();
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    expect(view.getByRole('list', { name: 'Popular' })).toBeTruthy();
    backToGrid(view);
    expect(view.getByText('Anthropic')).toBeTruthy();
    globalThis.localStorage?.removeItem('usagii.providers.removed.v1');
    session.dispose();
  });
});

describe('S5.9 endpoint create targets the record the backend returned', () => {
  async function fillCreateForm(view: ReturnType<typeof render>, name: string): Promise<void> {
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    fireEvent.click(view.getByRole('button', { name: 'Custom endpoint' }));
    fireEvent.input(view.getByLabelText('Name'), { target: { value: name } });
    fireEvent.input(view.getByLabelText('Base URL'), {
      target: { value: 'http://127.0.0.1:8000' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Add model' }));
    fireEvent.input(view.getByLabelText('Model ID'), { target: { value: 'local-model' } });
    const addBtns = view.getAllByRole('button', { name: 'Add model' });
    fireEvent.click(addBtns[addBtns.length - 1] as HTMLElement);
  }

  test('a provider that lands during create does not receive the key; the key goes to the upserted id', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    const realUpsert = fake.ipc.upsertProvider;
    const realSetKey = fake.ipc.setProviderKey;
    const upsertPayloads: EndpointInput[] = [];
    const keyCalls: Array<readonly [string, string]> = [];
    fake.ipc.upsertProvider = async (input) => {
      upsertPayloads.push(input);
      if (input.providerId === undefined) {
        await realUpsert(
          endpointInput('custom:intruder', 'Intruder', 'openai', 'direct', 'http://127.0.0.1:9001'),
        );
      }
      return realUpsert(input);
    };
    fake.ipc.setProviderKey = async (providerId, key) => {
      keyCalls.push([providerId, key]);
      return realSetKey(providerId, key);
    };
    const view = renderPanel({ session, locale: 'en' });

    await fillCreateForm(view, 'Race endpoint');
    fireEvent.input(view.getByLabelText('API key'), {
      target: { value: 'fake-race-key' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));
    await view.findByRole('article', { name: 'Race endpoint' });

    expect(upsertPayloads.filter((input) => input.providerId === undefined)).toHaveLength(1);
    expect(keyCalls).toEqual([['custom:new', 'fake-race-key']]);
    const intruder = session.providers().find((p) => p.providerId === 'custom:intruder');
    expect(intruder?.hasKey).toBe(false);
    session.dispose();
  });

  test('a failed key save keeps the created endpoint; retrying the key updates it and creates nothing', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    const realUpsert = fake.ipc.upsertProvider;
    const realSetKey = fake.ipc.setProviderKey;
    const upsertPayloads: EndpointInput[] = [];
    const keyCalls: Array<readonly [string, string]> = [];
    let keyAttempts = 0;
    fake.ipc.upsertProvider = async (input) => {
      upsertPayloads.push(input);
      return realUpsert(input);
    };
    fake.ipc.setProviderKey = async (providerId, key) => {
      keyCalls.push([providerId, key]);
      keyAttempts += 1;
      return keyAttempts > 1 ? realSetKey(providerId, key) : false;
    };
    const view = renderPanel({ session, locale: 'en' });

    await fillCreateForm(view, 'Retry endpoint');
    fireEvent.input(view.getByLabelText('API key'), {
      target: { value: 'fake-retry-key' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));
    await view.findByRole('alert');
    expect(keyCalls).toEqual([['custom:new', 'fake-retry-key']]);

    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));
    await view.findByRole('article', { name: 'Retry endpoint' });

    expect(upsertPayloads).toHaveLength(2);
    expect(upsertPayloads[0]?.providerId).toBeUndefined();
    expect(upsertPayloads[1]?.providerId).toBe('custom:new');
    expect(keyCalls).toEqual([
      ['custom:new', 'fake-retry-key'],
      ['custom:new', 'fake-retry-key'],
    ]);
    expect(session.endpoints().filter((p) => p.displayName === 'Retry endpoint')).toHaveLength(1);
    session.dispose();
  });

  test('an unsupported_binding save shows the no-harnesses warning with Open Harnesses', async () => {
    const fake = createFakeProviderIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    fake.ipc.upsertProvider = async () => Promise.reject({ code: 'unsupported_binding' });
    let opened = 0;
    const view = renderPanel({
      session,
      locale: 'en',
      onOpenHarnesses: () => {
        opened += 1;
      },
    });

    await fillCreateForm(view, 'Unbound endpoint');
    fireEvent.click(view.getByRole('button', { name: 'Save Changes' }));
    await view.findByText(
      'No harness is enabled for this provider. Install or enable a harness to use models.',
    );
    expect(view.queryByText('Choose a target that supports this API style.')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Open Harnesses' }));
    expect(opened).toBe(1);
    session.dispose();
  });
});

describe('S6.3 provider cards, enable switch, Configure and model rows', () => {
  type EnableTarget = {
    setProviderEnabled(providerId: string, enabled: boolean): Promise<ProviderRecord | null>;
  };
  type Session = ReturnType<typeof createProviderSession>;

  function spyEnable(session: Session) {
    return spyOn(session as unknown as EnableTarget, 'setProviderEnabled');
  }

  function gridCard(view: ReturnType<typeof render>, label: string): HTMLElement {
    const name = new RegExp(`^${escapeRegExp(label)}(\\s|$)`);
    const button = view
      .getAllByRole('button', { name })
      .find((b) => b.classList.contains('ura-action-card'));
    const card = button?.closest<HTMLElement>('[role="listitem"], li');
    if (!card) throw new Error(`no grid card named ${label}`);
    return card;
  }

  function openTargetOf(card: HTMLElement): HTMLButtonElement {
    const target = card.querySelector<HTMLButtonElement>('button');
    if (!target) throw new Error('card has no open target');
    return target;
  }

  test('Active providers come first; unadded presets stay in catalog until added, then appear in Disabled when unavailable or error-locked', async () => {
    globalThis.localStorage?.removeItem('usagii.providers.added.v1');
    globalThis.localStorage?.removeItem('usagii.providers.removed.v1');
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    // Unadded disabled presets do not clutter the Disabled section by default.
    expect(view.queryByText('GitHub Copilot')).toBeNull();
    expect(view.queryByText('Amazon Bedrock')).toBeNull();

    // Manually adding GitHub Copilot from Add provider places it in Disabled with an error outline (uninstalled CLI).
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    fireEvent.click(
      within(view.getByRole('list', { name: 'Popular' })).getByText('GitHub Copilot'),
    );
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    backToGrid(view);

    const active = view.getByText(/^Active$/);
    const disabled = view.getByText(/^Disabled$/);
    expectBefore(active, disabled);
    const copilotCard = gridCard(view, 'GitHub Copilot');
    expectBefore(disabled, copilotCard);
    expect(copilotCard.querySelector('.ura-action-card-split')?.getAttribute('data-error')).toBe(
      'true',
    );
    const copilotSwitch = within(copilotCard).getByRole<HTMLInputElement>('switch');
    expect(copilotSwitch.disabled || copilotSwitch.getAttribute('aria-disabled') === 'true').toBe(
      true,
    );
    const openaiCard = gridCard(view, 'OpenAI');
    expectBefore(active, openaiCard);
    expectBefore(openaiCard, disabled);
    globalThis.localStorage?.removeItem('usagii.providers.added.v1');
    session.dispose();
  });

  test('an enabled subscription with a harness issue stays Active and can still be turned off', async () => {
    globalThis.localStorage?.removeItem('usagii.providers.added.v1');
    globalThis.localStorage?.removeItem('usagii.providers.removed.v1');
    const fake = createFakeProviderIpc();
    // GitHub Copilot is saved enabled, but the Copilot CLI is not installed in this fixture.
    await fake.ipc.setProviderEnabled('github-copilot', true);
    const session = createProviderSession(fake.ipc);
    await session.load();
    const enableSpy = spyEnable(session);
    const view = renderPanel({ session, locale: 'en' });

    const card = gridCard(view, 'GitHub Copilot');
    expectBefore(view.getByText(/^Active$/), card);
    const disabledHeading = view.queryByText(/^Disabled$/);
    if (disabledHeading) expectBefore(card, disabledHeading);
    expect(card.querySelector('.ura-action-card-split')?.getAttribute('data-error')).toBe('true');
    const toggle = within(card).getByRole<HTMLInputElement>('switch');
    expect(toggle.checked || toggle.getAttribute('aria-checked') === 'true').toBe(true);
    expect(toggle.disabled || toggle.getAttribute('aria-disabled') === 'true').toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(enableSpy).toHaveBeenCalledWith('github-copilot', false));
    enableSpy.mockRestore();
    session.dispose();
  });

  test('a disabled card stays focusable and opens its detail on activation', async () => {
    globalThis.localStorage?.removeItem('usagii.providers.added.v1');
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    // Add Amazon Bedrock from catalog so it sits in Disabled, then verify keyboard focus & activation.
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    fireEvent.input(view.getByRole('searchbox'), { target: { value: 'Amazon Bedrock' } });
    fireEvent.click(
      within(view.getByRole('list', { name: 'All Providers' })).getByText('Amazon Bedrock'),
    );
    fireEvent.click(view.getByRole('button', { name: 'Add provider' }));
    backToGrid(view);

    const target = openTargetOf(gridCard(view, 'Amazon Bedrock'));
    expect(target.disabled).toBe(false);
    expect(target.getAttribute('aria-disabled')).not.toBe('true');
    expect(target.tabIndex).toBeGreaterThanOrEqual(0);
    target.focus();
    expect(document.activeElement).toBe(target);

    fireEvent.click(target);
    expect(view.getAllByText('Unavailable (IAM auth outside policy)').length).toBeGreaterThan(0);
    globalThis.localStorage?.removeItem('usagii.providers.added.v1');
    session.dispose();
  });

  test('each card has one enable switch after its open target', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    const allIds = new Set(session.providers().map((p) => p.providerId));
    const canonical = session.providers().filter((p) => {
      const apiPeer = unifiedApiPeerId(p.providerId);
      if (apiPeer && allIds.has(apiPeer)) return false;
      return p.kind === 'custom' || p.enabled || p.hasKey;
    });
    for (const provider of canonical) {
      const card = gridCard(view, provider.displayName);
      const sw = within(card).getByRole('switch');
      const target = openTargetOf(card);
      expectBefore(target, sw);
      expect(target.contains(sw)).toBe(false);
    }
    session.dispose();
  });

  test('clicking the card switch calls setProviderEnabled once with the record id and the new value', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const enable = spyEnable(session);
    enable.mockImplementation(async () => null);
    const view = renderPanel({ session, locale: 'en' });

    fireEvent.click(within(gridCard(view, 'Groq')).getByRole('switch', { name: 'Disable: Groq' }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
    expect(enable.mock.calls[0]).toEqual(['groq', false]);
    session.dispose();
  });

  test('a rejected enable keeps the card switch state and shows the error', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const enable = spyEnable(session);
    enable.mockImplementation(async () => null);
    const view = renderPanel({ session, locale: 'en' });

    fireEvent.click(
      within(gridCard(view, 'OpenAI')).getByRole('switch', { name: 'Disable: OpenAI' }),
    );
    await view.findByRole('alert');
    expect(
      within(gridCard(view, 'OpenAI')).getByRole('switch', { name: 'Disable: OpenAI' }),
    ).toBeTruthy();
    session.dispose();
  });

  test('the monospace footer shows the access type left and "N models" right with no Configure button', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });

    const allIds = new Set(session.providers().map((p) => p.providerId));
    const canonical = session.providers().filter((p) => {
      const apiPeer = unifiedApiPeerId(p.providerId);
      if (apiPeer && allIds.has(apiPeer)) return false;
      return p.kind === 'custom' || p.enabled || p.hasKey;
    });
    for (const provider of canonical) {
      const footer = gridCard(view, provider.displayName).querySelector<HTMLElement>(
        '.ura-action-card-footer',
      );
      if (!footer) throw new Error(`no footer on ${provider.displayName}`);
      expect(footer.querySelector('.ura-provider-card-meta')).not.toBeNull();
      expect(footer.querySelector('.ura-provider-model-count')?.textContent).toMatch(
        /^\d+ models$/,
      );
      expect(within(footer).queryByRole('button', { name: 'Configure' })).toBeNull();
      expect(footer.textContent).not.toMatch(
        /\b(connected|online|healthy|ready|active|disabled|enabled)\b/i,
      );
    }
    session.dispose();
  });

  test('Configure stacks the connection and authentication fields before the models group, each label before its control', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenRouter');

    const article = view.getByRole('article', { name: 'OpenRouter' });
    const models = view.getByText(/^Models \(\d+\/\d+ enabled\)$/);
    const inputs = Array.from(article.querySelectorAll<HTMLInputElement>('input')).filter(
      (input) =>
        !input.closest('[hidden], [inert]') &&
        (input.type === 'text' || input.type === 'password' || input.type === 'url'),
    );
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expectBefore(input, models);
      const label =
        input.closest('label') ??
        (input.id ? article.querySelector(`label[for="${input.id}"]`) : null);
      expect(label).not.toBeNull();
      if (label) expectBefore(label, input);
    }
    session.dispose();
  });

  test('api_key direct records show an empty password field; Save Changes calls setKey and Remove + Save calls removeKey', async () => {
    const fake = createFakeProviderIpc();
    await fake.ipc.upsertProvider({
      ...endpointInput(
        'custom:anthropic-key',
        'Anthropic key',
        'anthropic',
        'opencode',
        'https://inference.example',
      ),
      accessMode: 'api_key',
    });
    const session = createProviderSession(fake.ipc);
    await session.load();
    const setKey = spyOn(session, 'setKey');
    const removeKey = spyOn(session, 'removeKey');
    const view = renderPanel({ session, locale: 'en' });

    openCard(view, 'Anthropic key');
    const row = within(view.getByRole('article', { name: 'Anthropic key' }));
    const field = row.getByLabelText<HTMLInputElement>('API key');
    expect(field.type).toBe('password');
    expect(field.value).toBe('');

    fireEvent.input(field, { target: { value: 'fake-anthropic-key' } });
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await row.findByRole('button', { name: 'Replace' });
    expect(setKey).toHaveBeenCalledWith('custom:anthropic-key', 'fake-anthropic-key');
    await setKey.mock.results[0]?.value;

    fireEvent.click(row.getByRole('button', { name: 'Remove' }));
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(removeKey).toHaveBeenCalledWith('custom:anthropic-key'));
    session.dispose();
  });

  test('after a saved key the key text is nowhere in the DOM and the field is empty or gone', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenRouter');
    const row = within(view.getByRole('article', { name: 'OpenRouter' }));

    fireEvent.input(row.getByLabelText('API key'), { target: { value: 'fake-openrouter-key' } });
    fireEvent.click(row.getByRole('button', { name: 'Save Changes' }));
    await row.findByRole('button', { name: 'Replace' });

    const field = row.queryByLabelText<HTMLInputElement>('API key');
    expect(field === null || field.value === '').toBe(true);
    expect(view.container.innerHTML).not.toContain('fake-openrouter-key');
    session.dispose();
  });

  test('a local endpoint shows no key input', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'Ollama (Local)');

    expect(view.queryByLabelText('API key')).toBeNull();
    session.dispose();
  });

  test('built-in identity is text and its URL is selectable but read-only', async () => {
    const session = createProviderSession(createFakeProviderIpc().ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI');

    const url = view.getByDisplayValue('https://api.openai.com') as HTMLInputElement;
    expect(url.readOnly || url.disabled).toBe(true);
    expect(url.disabled).toBe(false);
    expect(view.queryByDisplayValue('OpenAI')).toBeNull();
    expect(view.getByRole('article', { name: 'OpenAI' }).textContent).toContain('OpenAI');
    session.dispose();
  });

  test('each model row shows capability badges, an enable switch, and an inline Edit accordion with capabilities and bin remove', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI local');
    const card = within(view.getByRole('article', { name: 'OpenAI local' }));

    expect(card.getByText('Models (1/1 enabled)')).toBeTruthy();
    expect(card.getByText('local-model', { exact: true })).toBeTruthy();
    expect(card.getByRole('button', { name: 'Add model' })).toBeTruthy();

    // Open inline Edit accordion, edit context + max output + reasoning levels, and Save Model.
    fireEvent.click(card.getByRole('button', { name: 'Edit model local-model' }));
    expect(card.getByRole('button', { name: 'Remove model local-model' })).toBeTruthy();
    fireEvent.input(card.getByLabelText('Context window (optional)'), {
      target: { value: '1000000' },
    });
    fireEvent.input(card.getByLabelText('Max output tokens'), {
      target: { value: '65536' },
    });
    fireEvent.input(card.getByLabelText('Reasoning levels'), {
      target: { value: 'low, medium, high' },
    });
    fireEvent.click(card.getByRole('button', { name: 'Save Model' }));
    expect(card.getByText('1M ctx · 65.5K out')).toBeTruthy();
    expect(card.getByRole('img', { name: 'Reasoning levels' })).toBeTruthy();
    expect(card.getByRole('img', { name: 'Tool calls' })).toBeTruthy();
    session.dispose();
  });

  test('a typed reasoning level is kept when keyboard focus moves on to Save Model', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI local');
    const card = within(view.getByRole('article', { name: 'OpenAI local' }));

    fireEvent.click(card.getByRole('button', { name: 'Edit model local-model' }));
    const levels = card.getByLabelText('Reasoning levels');
    fireEvent.focus(levels);
    // No comma or Enter: the level stays a draft until focus leaves the field.
    fireEvent.input(levels, { target: { value: 'ultra' } });
    const save = card.getByRole('button', { name: 'Save Model' });
    fireEvent.focusOut(levels, { relatedTarget: save });
    fireEvent.click(save);
    expect(card.getByRole('img', { name: 'Reasoning levels' })).toBeTruthy();
    session.dispose();
  });

  test('model search stays visible while its query matches nothing, so it can be cleared', async () => {
    const fake = createFakeProviderIpc();
    await fake.ipc.upsertProvider(
      endpointInput('custom:many', 'Many models', 'openai', 'direct', 'http://127.0.0.1:8100'),
    );
    // The endpoint fixture carries one model; eight more make nine, just over the search threshold.
    const addModel = fake.ipc.addProviderModel;
    if (!addModel) throw new Error('fake IPC has no addProviderModel');
    for (let i = 1; i <= 8; i += 1) {
      await addModel({ providerId: 'custom:many', modelId: `zz-model-${i}` });
    }
    const session = createProviderSession(fake.ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'Many models');
    const cardEl = view.getByRole('article', { name: 'Many models' });
    const card = within(cardEl);

    fireEvent.input(card.getByPlaceholderText(/^Filter \d+ models/), {
      target: { value: 'zz-model-8' },
    });
    fireEvent.click(card.getByRole('button', { name: 'Edit model zz-model-8' }));
    fireEvent.click(card.getByRole('button', { name: 'Remove model zz-model-8' }));
    fireEvent.click(card.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(Boolean(cardEl.querySelector('.ura-sticky-save-bar'))).toBe(false));
    // Eight models remain but the query still filters them, so the field must stay to clear it.
    const search = card.getByPlaceholderText<HTMLInputElement>(/^Filter \d+ models/);
    expect(search.value).toBe('zz-model-8');
    fireEvent.input(search, { target: { value: '' } });
    expect(card.getByText('zz-model-1', { exact: true })).toBeTruthy();
    session.dispose();
  });

  test('a failed model visibility save shows an alert and keeps the staged draft', async () => {
    const fake = createFakeProviderIpc();
    fake.ipc.updateProviderModel = async () => Promise.reject('network');
    const session = createProviderSession(fake.ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI');
    const cardEl = view.getByRole('article', { name: 'OpenAI' });
    const card = within(cardEl);

    fireEvent.click(card.getByRole('switch', { name: /Enable model GPT-4\.1 mini/i }));
    fireEvent.click(card.getByRole('button', { name: 'Save Changes' }));
    await card.findByRole('alert');
    // Staged draft is retained on failure so Save Changes stays visible.
    expect(Boolean(cardEl.querySelector('.ura-sticky-save-bar'))).toBe(true);
    session.dispose();
  });

  test('Assigned Harnesses uses a multi-select grid of toggle buttons with no switches or radios', async () => {
    const { session } = await loadWithEndpoints();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenAI local');
    const group = within(
      within(view.getByRole('article', { name: 'OpenAI local' })).getByRole('group', {
        name: ASSIGNED_HARNESSES,
      }),
    );

    expect(group.getAllByRole('button').length).toBeGreaterThan(0);
    expect(group.queryAllByRole('switch')).toHaveLength(0);
    expect(group.queryAllByRole('radio')).toHaveLength(0);
    session.dispose();
  });

  test('built-in API/local providers expose Test action and subscription providers expose official CLI Connect + Re-check actions', async () => {
    const fake = createFakeProviderIpc();
    const testedIds: string[] = [];
    fake.ipc.testProvider = async (providerId) => {
      testedIds.push(providerId);
      return { providerId, ok: true, errorCode: null, message: null, latencyMs: 14 };
    };
    const session = createProviderSession(fake.ipc);
    await session.load();

    const commands: string[] = [];
    const view = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ProvidersPanel session={session} locale="en" onRunCommand={(cmd) => commands.push(cmd)} />
      </PrimitiveI18nProvider>
    ));

    openCard(view, 'Groq');
    const groqArticle = within(view.getByRole('article', { name: 'Groq' }));
    fireEvent.click(groqArticle.getByRole('button', { name: 'Test Connection' }));
    await waitFor(() => expect(testedIds).toEqual(['groq']));
    expect(groqArticle.queryByRole('button', { name: 'Delete Endpoint' })).toBeNull();
    view.unmount();
    session.dispose();

    const subViewSession = createProviderSession(fake.ipc);
    await subViewSession.load();
    const subView = render(() => (
      <PrimitiveI18nProvider i18n={createI18n('en')}>
        <ProvidersPanel
          session={subViewSession}
          locale="en"
          initialProviderId="chatgpt-subscription"
          onRunCommand={(cmd) => commands.push(cmd)}
        />
      </PrimitiveI18nProvider>
    ));
    const subArticle = within(subView.getByRole('article', { name: 'OpenAI' }));
    expect(subArticle.getByRole('button', { name: 'OAuth' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    expect(subArticle.queryByLabelText('API key')).toBeNull();
    // Official Harness section shows ONLY OpenAI Codex (never OpenCode) on the OpenAI OAuth tab.
    const officialGroup = within(subArticle.getByRole('group', { name: ASSIGNED_HARNESSES }));
    expect(officialGroup.getByRole('button', { name: /OpenAI Codex/ })).toBeTruthy();
    expect(officialGroup.queryByRole('button', { name: /OpenCode/ })).toBeNull();
    fireEvent.click(subArticle.getByRole('button', { name: 'Connect' }));
    expect(commands).toEqual(['codex login']);
    // Switching to the API Key tab unlocks API key input and multi-harness selection.
    fireEvent.click(subArticle.getByRole('button', { name: 'API Key' }));
    expect(subView.getByLabelText('API key')).toBeTruthy();
    subViewSession.dispose();
  });

  test('long model lists render the first 15 models initially with a skeleton loader sentinel', async () => {
    const fake = createFakeProviderIpc();
    const realGetRoster = fake.ipc.getProviderRoster;
    fake.ipc.getProviderRoster = async () => {
      const roster = await realGetRoster();
      return {
        ...roster,
        providers: roster.providers.map((p) =>
          p.providerId === 'openrouter'
            ? {
                ...p,
                models: Array.from({ length: 42 }, (_, i) => ({
                  modelId: `vendor/model-${i + 1}`,
                  displayName: `Vendor Model ${i + 1}`,
                })),
              }
            : p,
        ),
      };
    };
    const session = createProviderSession(fake.ipc);
    await session.load();
    const view = renderPanel({ session, locale: 'en' });
    openCard(view, 'OpenRouter');
    const article = view.getByRole('article', { name: 'OpenRouter' });
    const rows = article.querySelectorAll('.ura-model-card-item');
    expect(rows).toHaveLength(15);
    expect(article.querySelector('.ura-model-lazy-sentinel')).not.toBeNull();
    expect(article.querySelectorAll('.ura-model-skeleton').length).toBeGreaterThan(0);
    session.dispose();
  });
});
