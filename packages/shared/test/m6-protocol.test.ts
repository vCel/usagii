import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  decodeMessage,
  encodeMessage,
  harnessManifestSchema,
  makeModelRouteId,
  normalizedUsageSchema,
  ProtocolError,
  providerBindingsOf,
  providerRecordSchema,
} from '../src';

describe('M6 provider registry & harness roster protocol v1', () => {
  test('ships all 21 built-in providers, with Bedrock and Vertex unavailable', () => {
    expect(BUILTIN_PROVIDERS.map((p) => p.providerId)).toEqual([
      'anthropic',
      'openai',
      'google',
      'xai',
      'deepseek',
      'mistral',
      'groq',
      'openrouter',
      'ollama',
      'lmstudio',
      'claude-subscription',
      'chatgpt-subscription',
      'gemini-subscription',
      'grok-subscription',
      'github-copilot',
      'opencode-go',
      'tokenharbor',
      'openkodo',
      'experiential-labs',
      'bedrock',
      'vertex',
    ]);
    const bedrock = BUILTIN_PROVIDERS.find((p) => p.providerId === 'bedrock');
    const vertex = BUILTIN_PROVIDERS.find((p) => p.providerId === 'vertex');
    expect(bedrock?.available).toBe(false);
    expect(bedrock?.unavailableReason).toBe('auth_outside_policy');
    expect(vertex?.available).toBe(false);
    expect(vertex?.unavailableReason).toBe('auth_outside_policy');
  });

  test('disambiguates identical model IDs served via different providers by routeId', () => {
    const directOpenAi = BUILTIN_PROVIDER_MODELS.find(
      (m) => m.providerId === 'openai' && m.modelId === 'gpt-4.1-mini',
    );
    const openRouterOpenAi = BUILTIN_PROVIDER_MODELS.find(
      (m) => m.providerId === 'openrouter' && m.modelId === 'gpt-4.1-mini',
    );
    expect(directOpenAi).toBeDefined();
    expect(openRouterOpenAi).toBeDefined();
    expect(directOpenAi?.routeId).toBe(makeModelRouteId('direct-api', 'openai', 'gpt-4.1-mini'));
    expect(openRouterOpenAi?.routeId).toBe(
      makeModelRouteId('direct-api', 'openrouter', 'gpt-4.1-mini'),
    );
    expect(directOpenAi?.routeId).not.toBe(openRouterOpenAi?.routeId);
  });

  test('round-trips every M6 wire message and rejects unknown or secret-smuggling fields', () => {
    const samples = [
      { v: 1, id: 'm6-1', type: 'provider.roster.get', payload: {} },
      {
        v: 1,
        id: 'm6-2',
        type: 'provider.roster',
        payload: {
          providers: [...BUILTIN_PROVIDERS],
          models: [...BUILTIN_PROVIDER_MODELS],
          harnesses: [],
        },
      },
      {
        v: 1,
        id: 'm6-3',
        type: 'provider.upsert',
        payload: {
          providerId: 'custom:local-vllm',
          displayName: 'Local vLLM',
          apiStyle: 'openai',
          useWith: 'direct',
          baseUrl: 'http://127.0.0.1:8000',
          models: [{ modelId: 'qwen2.5-coder:14b', displayName: 'Qwen Coder' }],
          compatibility: 'openai-compatible',
          accessMode: 'local',
          accountAlias: 'Workstation',
          enabled: true,
        },
      },
      {
        v: 1,
        id: 'm6-3b',
        type: 'provider.upsert',
        payload: {
          displayName: 'Acme Claude',
          apiStyle: 'anthropic',
          useWith: 'claude-code',
          baseUrl: 'https://llm.acme.example/anthropic',
          models: [{ modelId: 'claude-sonnet-4-5' }],
        },
      },
      {
        v: 1,
        id: 'm6-3c',
        type: 'provider.test',
        payload: { providerId: 'custom:local-vllm', modelId: 'qwen2.5-coder:14b' },
      },
      {
        v: 1,
        id: 'm6-3d',
        type: 'provider.test.result',
        payload: {
          providerId: 'custom:local-vllm',
          ok: false,
          errorCode: 'unauthorized',
          message: 'The endpoint rejected the key.',
          latencyMs: 12,
        },
      },
      {
        v: 1,
        id: 'm6-4',
        type: 'provider.upsert.result',
        payload: { provider: BUILTIN_PROVIDERS[0] },
      },
      {
        v: 1,
        id: 'm6-5',
        type: 'provider.delete',
        payload: { providerId: 'custom:local-vllm' },
      },
      {
        v: 1,
        id: 'm6-6',
        type: 'provider.delete.result',
        payload: { providerId: 'custom:local-vllm', removed: true },
      },
      {
        v: 1,
        id: 'm6-7',
        type: 'provider.models.fetch',
        payload: { providerId: 'openai' },
      },
      {
        v: 1,
        id: 'm6-8',
        type: 'provider.models.fetch.result',
        payload: {
          diff: {
            providerId: 'openai',
            fetchedAt: 1000,
            ok: true,
            errorCode: null,
            added: ['gpt-5'],
            changed: [],
            retired: [],
            preservedWorkingList: false,
          },
          models: [BUILTIN_PROVIDER_MODELS[0]],
        },
      },
      {
        v: 1,
        id: 'm6-9',
        type: 'provider.model.update',
        payload: { routeId: 'direct-api::openai::gpt-4.1-mini', favorite: true, hidden: false },
      },
      {
        v: 1,
        id: 'm6-10',
        type: 'provider.model.update.result',
        payload: { model: BUILTIN_PROVIDER_MODELS[0] },
      },
      { v: 1, id: 'm6-11', type: 'harness.probe', payload: {} },
      { v: 1, id: 'm6-12', type: 'harness.probe.result', payload: { harnesses: [] } },
    ] as const;

    for (const raw of samples) {
      const decoded = decodeMessage(raw);
      expect(decodeMessage(encodeMessage(decoded))).toEqual(decoded);
    }

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'm6-bad',
        type: 'provider.upsert',
        payload: {
          providerId: 'custom:bad',
          displayName: 'Bad',
          apiStyle: 'openai',
          useWith: 'direct',
          baseUrl: 'https://example.com',
          models: [{ modelId: 'm1' }],
          apiKey: 'sk-secret',
        },
      }),
    ).toThrow(ProtocolError);
    expect(() =>
      decodeMessage({
        v: 1,
        id: 'm6-bad2',
        type: 'provider.upsert',
        payload: {
          displayName: 'No models',
          apiStyle: 'openai',
          useWith: 'direct',
          baseUrl: 'https://example.com',
          models: [],
        },
      }),
    ).toThrow(ProtocolError);
  });

  test('built-in providers default to expected bindings with no key and no endpoint models', () => {
    for (const provider of BUILTIN_PROVIDERS) {
      expect(provider.useWith).not.toBe('direct');
      if (provider.accessMode === 'subscription') {
        expect(providerBindingsOf(provider).length).toBe(1);
      } else {
        // API-key and local providers start unbound ("needs a harness"), never 'direct'.
        expect(provider.useWith).toBe('');
        expect(providerBindingsOf(provider)).toEqual([]);
      }
      expect(provider.hasKey).toBe(false);
      expect(provider.models).toEqual([]);
    }
  });

  test('provider records parse an unbound provider and normalize legacy direct bindings', () => {
    const base = {
      providerId: 'custom:acme',
      displayName: 'Acme',
      kind: 'custom',
      compatibility: 'openai-compatible',
      baseUrl: 'https://llm.acme.example/v1',
      modelsEndpoint: '/v1/models',
      accessMode: 'api_key',
      accountAlias: 'Acme',
      enabled: true,
      available: true,
      unavailableReason: null,
      updatedAt: 1,
    } as const;

    // No binding at all, and an explicit '' both parse as unbound.
    expect(providerRecordSchema.parse(base).useWith).toBe('');
    const empty = providerRecordSchema.parse({ ...base, useWith: '', useWiths: [] });
    expect(empty.useWith).toBe('');
    expect(providerBindingsOf(empty)).toEqual([]);

    // Old stored rows / IPC still carrying 'direct' parse (no crash) and drop it.
    const legacy = providerRecordSchema.parse({ ...base, useWith: 'direct' });
    expect(legacy.useWith).toBe('');
    expect(providerBindingsOf(legacy)).toEqual([]);
    const mixed = providerRecordSchema.parse({
      ...base,
      useWith: 'direct',
      useWiths: ['direct', 'opencode', 'opencode', 'codex'],
    });
    expect(mixed.useWiths).toEqual(['opencode', 'codex']);
    expect(providerBindingsOf(mixed)).toEqual(['opencode', 'codex']);

    // Real harness bindings are untouched.
    const bound = providerRecordSchema.parse({ ...base, useWith: 'codex', useWiths: ['codex'] });
    expect(bound.useWith).toBe('codex');
    expect(providerBindingsOf(bound)).toEqual(['codex']);
  });

  test('providerBindingsOf strips legacy direct even without a parse', () => {
    expect(providerBindingsOf({ useWith: 'direct' })).toEqual([]);
    expect(providerBindingsOf({ useWith: 'direct', useWiths: [] })).toEqual([]);
    expect(providerBindingsOf({ useWith: '', useWiths: [] })).toEqual([]);
    expect(
      providerBindingsOf({ useWith: 'claude-code', useWiths: ['direct', 'claude-code'] }),
    ).toEqual(['claude-code']);
  });

  test('Claude Code, Codex, and OpenCode declare verified custom endpoint mappings', () => {
    const byId = new Map(BUILTIN_HARNESS_MANIFESTS.map((m) => [m.harnessId, m]));
    expect(byId.get('claude-code')?.customEndpoint).toEqual({
      styles: ['anthropic'],
      env: {
        baseUrl: 'ANTHROPIC_BASE_URL',
        apiKey: 'ANTHROPIC_AUTH_TOKEN',
        model: 'ANTHROPIC_MODEL',
        clear: ['ANTHROPIC_API_KEY'],
      },
    });
    expect(byId.get('codex')?.customEndpoint?.styles).toEqual(['openai']);
    expect(byId.get('opencode')?.customEndpoint).toMatchObject({
      styles: ['openai', 'anthropic'],
      configContent: { kind: 'opencode' },
    });
    // The mapping lives outside envAllowlist, which must keep refusing secret-named variables.
    expect(
      harnessManifestSchema.safeParse({
        ...byId.get('claude-code'),
        envAllowlist: ['ANTHROPIC_AUTH_TOKEN'],
      }).success,
    ).toBe(false);

    expect(
      normalizedUsageSchema.parse({
        billingClass: 'subscription',
        uncachedInputCount: null,
        cacheReadCount: null,
        cacheWriteCount: null,
        outputCount: null,
        totalInputCount: null,
        queueMs: null,
        ttftMs: null,
        activeGenMs: null,
        liveTps: null,
        tpsProvenance: 'unavailable',
        estimatedApiCostUsd: null,
        pricingVersion: null,
      }).estimatedApiCostUsd,
    ).toBeNull();
  });

  test('provider.roster accepts OpenRouter preset (@) and alias (~) model IDs', () => {
    const baseModel = BUILTIN_PROVIDER_MODELS[0];
    expect(baseModel).toBeDefined();
    if (!baseModel) return;
    const msg = decodeMessage({
      v: 1,
      id: 'm6-openrouter-ids',
      type: 'provider.roster',
      payload: {
        providers: [],
        models: [
          { ...baseModel, providerId: 'openrouter', modelId: '@preset/first' },
          { ...baseModel, providerId: 'openrouter', modelId: '~anthropic/claude-opus-latest' },
          {
            ...baseModel,
            providerId: 'openrouter',
            modelId: '~deepseek/deepseek-flash-latest:tee',
          },
        ],
        harnesses: [],
      },
    });
    expect(decodeMessage(encodeMessage(msg))).toEqual(msg);
  });
});
