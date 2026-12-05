import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  type HarnessSummary,
  type ModelRouteRecord,
  type ProviderRecord,
} from '@usagii/shared';
import {
  harnessTabs,
  missingKey,
  modelCatalog,
  visibleHarnessTabs,
} from '../src/lib/model-catalog';

const geminiModel = {
  modelId: 'gemini-pro',
  displayName: 'Gemini Pro',
  provider: 'Google',
  default: true,
};

const gemini = {
  harnessId: 'gemini-cli',
  displayName: 'Gemini CLI',
  availability: 'available',
  blocker: null,
  verifiedVersion: '1.0',
  enforceableReadOnly: false,
  isCustom: false,
  supportsModel: true,
  supportsEffort: false,
  customEndpointStyles: [],
  models: [geminiModel],
} satisfies HarnessSummary;

describe('composer model catalog', () => {
  test('fake and ACP models use route-scoped local favorites', () => {
    const isLocalFavorite = (id: string, target: { harnessId?: string | null }) =>
      id === 'fake-v1' || target.harnessId === 'gemini-cli';
    expect(modelCatalog({ route: 'fake', isLocalFavorite })).toEqual([
      {
        modelId: 'fake-v1',
        displayName: 'Fake v1',
        provider: 'Local',
        default: true,
        favorite: true,
        reasoningEffort: 'unsupported',
      },
    ]);
    const acp = { route: 'acp', harnesses: [gemini], isLocalFavorite } as const;
    expect(modelCatalog({ ...acp, harnessId: 'gemini-cli' })).toEqual([
      { ...geminiModel, favorite: true, reasoningEffort: 'unsupported' },
    ]);
    expect(modelCatalog({ ...acp, harnessId: 'unknown' })).toEqual([]);
  });

  test('saved OpenRouter models appear only on their assigned harness tab', () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    if (!base) throw new Error('Missing OpenRouter seed');
    const models = BUILTIN_PROVIDER_MODELS;
    const unbound = { ...base, models: [{ modelId: 'acme/model' }], hasKey: true };
    // Not bound to any harness: shown nowhere (there is no direct route any more).
    expect(
      modelCatalog({ route: 'acp', harnessId: 'opencode', models, providers: [unbound] }),
    ).toEqual([]);
    const providers = [{ ...unbound, useWith: 'opencode' }];
    expect(modelCatalog({ route: 'acp', harnessId: 'opencode', providers })).toContainEqual(
      expect.objectContaining({ modelId: 'acme/model', providerId: 'openrouter', needsKey: false }),
    );
    expect(
      modelCatalog({ route: 'acp', harnessId: 'gemini-cli', harnesses: [gemini], providers }),
    ).toEqual([{ ...geminiModel, favorite: false, reasoningEffort: 'unsupported' }]);
  });

  test('a built-in API provider bound to a harness lists registry routes, skipping hidden and retired ones and honouring favorites', () => {
    const openai = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openai');
    const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openai');
    if (!openai || !seed) throw new Error('Missing OpenAI seed');
    const route = (modelId: string, patch: Partial<ModelRouteRecord> = {}): ModelRouteRecord => ({
      ...seed,
      routeId: `${seed.routeId}:${modelId}` as ModelRouteRecord['routeId'],
      modelId,
      displayName: modelId,
      ...patch,
    });
    const models = [
      route('visible'),
      route('starred', { favorite: true }),
      route('hidden', { hidden: true }),
      route('retired', { retired: true }),
      route('local-star'),
      { ...route('other-provider'), providerId: 'anthropic' },
    ];
    const providers = [{ ...openai, useWith: 'opencode', hasKey: true }];
    const catalog = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      models,
      providers,
      isLocalFavorite: (id, target) => id === 'local-star' && target.harnessId === 'opencode',
    });
    expect(catalog.map((m) => [m.modelId, m.favorite])).toEqual([
      ['visible', false],
      ['starred', true],
      ['local-star', true],
    ]);
    expect(catalog[1]).toMatchObject({
      providerId: 'openai',
      routeId: `${seed.routeId}:starred`,
      needsKey: false,
    });
    // Same provider, other harness tab: nothing.
    expect(
      modelCatalog({
        route: 'acp',
        harnessId: 'gemini-cli',
        harnesses: [gemini],
        models,
        providers,
      }).filter((m) => m.providerId),
    ).toEqual([]);
    // Without a key and with no saved models, the provider is skipped entirely.
    expect(
      modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models,
        providers: [{ ...openai, useWith: 'opencode', hasKey: false }],
      }),
    ).toEqual([]);
  });

  test('known OpenRouter capability takes precedence over manually added endpoint models', () => {
    const base = BUILTIN_PROVIDERS.find((p) => p.providerId === 'openrouter');
    const seed = BUILTIN_PROVIDER_MODELS.find((m) => m.providerId === 'openrouter');
    if (!base || !seed) throw new Error('Missing OpenRouter seed');
    const providers = [
      {
        ...base,
        useWith: 'opencode',
        models: [{ modelId: 'acme/plain' }, { modelId: 'acme/unknown' }],
        hasKey: true,
      },
    ];
    const models: ModelRouteRecord[] = [
      {
        ...seed,
        modelId: 'acme/plain',
        capabilities: { ...seed.capabilities, reasoningEffort: 'unsupported' },
      },
      {
        ...seed,
        modelId: 'acme/unknown',
        capabilities: { ...seed.capabilities, reasoningEffort: 'unknown' },
      },
    ];
    const catalog = modelCatalog({
      route: 'acp',
      harnessId: 'opencode',
      providers,
      models,
    });
    expect(catalog.map((model) => model.reasoningEffort)).toEqual(['unsupported', 'supported']);
  });

  describe('custom endpoint groups', () => {
    function endpoint(overrides: Partial<ProviderRecord>): ProviderRecord {
      const base = BUILTIN_PROVIDERS[0] as ProviderRecord;
      return {
        ...base,
        providerId: 'custom:acme',
        displayName: 'Acme',
        kind: 'custom',
        compatibility: 'openai-compatible',
        accessMode: 'api_key',
        apiStyle: 'openai',
        useWith: 'opencode',
        hasKey: true,
        models: [{ modelId: 'acme-fast' }, { modelId: 'acme-big', displayName: 'Acme Big' }],
        ...overrides,
      };
    }

    test('legacy direct endpoints are not shown on any harness tab', () => {
      const providers = [
        endpoint({ useWith: 'direct' }),
        endpoint({ providerId: 'custom:other', useWith: 'gemini-cli' }),
      ];
      expect(
        modelCatalog({
          route: 'acp',
          harnessId: 'opencode',
          models: BUILTIN_PROVIDER_MODELS,
          providers,
        }),
      ).toEqual([]);
      const onGemini = modelCatalog({
        route: 'acp',
        harnessId: 'gemini-cli',
        harnesses: [gemini],
        models: BUILTIN_PROVIDER_MODELS,
        providers,
      });
      expect(onGemini.filter((m) => m.providerId).map((m) => m.providerId)).toEqual([
        'custom:other',
        'custom:other',
      ]);
    });

    test('harness-bound endpoints appear only on that harness tab, after its built-in models', () => {
      const providers = [
        endpoint({ providerId: 'custom:g', displayName: 'Gem GW', useWith: 'gemini-cli' }),
      ];
      const onHarness = modelCatalog({
        route: 'acp',
        harnessId: 'gemini-cli',
        harnesses: [gemini],
        providers,
      });
      expect(onHarness.map((m) => m.modelId)).toEqual(['gemini-pro', 'acme-fast', 'acme-big']);
      expect(onHarness[1]).toMatchObject({
        providerId: 'custom:g',
        provider: 'Gem GW',
        reasoningEffort: 'supported',
      });
      expect(
        modelCatalog({ route: 'acp', harnessId: 'other', harnesses: [gemini], providers }),
      ).toEqual([]);
    });

    test('changing useWith moves the models to the other harness tab (A3)', () => {
      const catalogFor = (useWith: string) => ({
        opencode: modelCatalog({
          route: 'acp',
          harnessId: 'opencode',
          models: BUILTIN_PROVIDER_MODELS,
          providers: [endpoint({ useWith })],
        }).filter((m) => m.providerId),
        gemini: modelCatalog({
          route: 'acp',
          harnessId: 'gemini-cli',
          harnesses: [gemini],
          providers: [endpoint({ useWith })],
        }).filter((m) => m.providerId),
      });
      expect(catalogFor('opencode').opencode).toHaveLength(2);
      expect(catalogFor('opencode').gemini).toHaveLength(0);
      expect(catalogFor('gemini-cli').opencode).toHaveLength(0);
      expect(catalogFor('gemini-cli').gemini).toHaveLength(2);
    });

    test('disabled endpoints are hidden; rows without a key are flagged unless local', () => {
      const hidden = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [endpoint({ enabled: false })],
      });
      expect(hidden).toEqual([]);
      const noKey = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [endpoint({ hasKey: false })],
      });
      expect(noKey.map((m) => m.needsKey)).toEqual([true, true]);
      const local = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [endpoint({ hasKey: false, accessMode: 'local' })],
      });
      expect(local.map((m) => m.needsKey)).toEqual([false, false]);
    });

    test('same model id on two endpoints stays two rows with distinct providerIds', () => {
      const rows = modelCatalog({
        route: 'acp',
        harnessId: 'opencode',
        models: [],
        providers: [
          endpoint({ providerId: 'custom:a', displayName: 'A' }),
          endpoint({ providerId: 'custom:b', displayName: 'B' }),
        ],
      }).filter((m) => m.modelId === 'acme-fast');
      expect(rows.map((m) => m.providerId)).toEqual(['custom:a', 'custom:b']);
    });
  });

  describe('missingKey (composer note, D6)', () => {
    const acme = (patch: Partial<ProviderRecord> = {}): ProviderRecord => ({
      ...(BUILTIN_PROVIDERS[0] as ProviderRecord),
      providerId: 'custom:acme',
      displayName: 'Acme',
      kind: 'custom',
      accessMode: 'api_key',
      hasKey: false,
      ...patch,
    });
    const openrouter = BUILTIN_PROVIDERS.find(
      (p) => p.providerId === 'openrouter',
    ) as ProviderRecord;

    test('fake and key-free harness routes never need a key', () => {
      expect(missingKey({ route: 'fake', providers: [acme()] })).toBeNull();
      expect(missingKey({ route: 'acp', providers: [acme()] })).toBeNull();
    });

    test('OpenRouter bound to an ACP harness reports missing key until saved', () => {
      expect(
        missingKey({ route: 'acp', providerId: 'openrouter', providers: [openrouter] }),
      ).toEqual({
        providerId: 'openrouter',
        label: 'OpenRouter',
      });
      expect(
        missingKey({
          route: 'acp',
          providerId: 'openrouter',
          providers: [{ ...openrouter, hasKey: true }],
        }),
      ).toBeNull();
    });

    test('a selected endpoint reports its own missing key', () => {
      expect(missingKey({ route: 'acp', providerId: 'custom:acme', providers: [acme()] })).toEqual({
        providerId: 'custom:acme',
        label: 'Acme',
      });
      expect(
        missingKey({
          route: 'acp',
          providerId: 'custom:acme',
          providers: [acme({ hasKey: true })],
        }),
      ).toBeNull();
      expect(
        missingKey({
          route: 'acp',
          providerId: 'custom:acme',
          providers: [acme({ accessMode: 'local' })],
        }),
      ).toBeNull();
      // Unknown endpoint ids are the engine's problem (not_found), not a key note.
      expect(missingKey({ route: 'acp', providerId: 'custom:gone', providers: [] })).toBeNull();
    });
  });

  test('lists fake and every ACP harness, including unavailable ones (never OpenRouter direct)', () => {
    expect(
      harnessTabs([gemini, { ...gemini, harnessId: 'other', availability: 'unavailable' }]),
    ).toEqual([
      { id: 'fake', name: 'Fake', route: 'fake', available: true },
      {
        id: 'gemini-cli',
        name: 'Gemini CLI',
        route: 'acp',
        harnessId: 'gemini-cli',
        available: true,
      },
      { id: 'other', name: 'Gemini CLI', route: 'acp', harnessId: 'other', available: false },
    ]);
  });

  test('the picker follows saved order, appends new harnesses and always keeps the in-use tab', () => {
    const tabs = harnessTabs([
      gemini,
      { ...gemini, harnessId: 'new' },
      { ...gemini, harnessId: 'blocked', availability: 'unavailable' },
      { ...gemini, harnessId: 'offline', availability: 'unavailable' },
    ]);
    const preferences = { order: ['blocked', 'gemini-cli', 'fake'], hidden: ['blocked', 'fake'] };
    const visible = visibleHarnessTabs(tabs, preferences, 'blocked');
    expect(visible.map(({ id, available }) => [id, available])).toEqual([
      ['blocked', false],
      ['gemini-cli', true],
      ['new', true],
    ]);
    expect(visibleHarnessTabs(tabs, preferences, 'fake').map((tab) => tab.id)).toEqual([
      'gemini-cli',
      'fake',
      'new',
    ]);
  });
});
