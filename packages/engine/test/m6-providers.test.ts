import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  BUILTIN_PROVIDERS,
  type ModelRouteRecord,
  makeModelRouteId,
  PROTOCOL_VERSION,
  type ProviderRecord,
} from '@usagii/shared';
import { probeInstalledHarnesses } from '../src/acp/probe';
import { HarnessRegistry } from '../src/acp/registry';
import { openProfileDb } from '../src/db/open';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { fetchProviderModels, validateProviderEndpoint } from '../src/providers/discovery';
import { evaluateFallbackTransition, makeFallbackEdgeKey } from '../src/providers/fallback';
import { ProviderRegistryService } from '../src/providers/service';
import { normalizeProviderUsage } from '../src/providers/telemetry';

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const dir = mkdtempSync(join(scratchRoot, 'm6-providers-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function providerById(id: string): ProviderRecord {
  const found = BUILTIN_PROVIDERS.find((p) => p.providerId === id);
  if (!found) throw new Error(`missing builtin provider ${id}`);
  return found;
}

describe('M6 discovery, telemetry, fallback, and 29-target roster service', () => {
  test('OpenRouter discovery updates reasoning capability from supported parameters', async () => {
    const existing = await fetchProviderModels(providerById('openrouter'), {
      getCredential: () => 'sk-or-test',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () => JSON.stringify({ data: [{ id: 'vendor/legacy' }] }),
      }),
    });
    const outcome = await fetchProviderModels(providerById('openrouter'), {
      existingModels: existing.models,
      getCredential: () => 'sk-or-test',
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () =>
          JSON.stringify({
            data: [
              { id: 'vendor/legacy', supported_parameters: ['include_reasoning'] },
              { id: 'vendor/thinking', supported_parameters: ['reasoning'] },
              { id: 'vendor/chat', supported_parameters: ['tools'] },
              { id: 'vendor/unknown' },
            ],
          }),
      }),
    });
    expect(outcome.diff.changed).toEqual(['vendor/legacy']);
    expect(outcome.models.map((model) => model.capabilities.reasoningEffort)).toEqual([
      'supported',
      'supported',
      'unsupported',
      'unknown',
    ]);
  });

  test('validates documented origins, rejects cloud IAM / insecure URLs, and refuses redirects', async () => {
    expect(validateProviderEndpoint(providerById('bedrock'))).toBe('auth_outside_policy');
    expect(validateProviderEndpoint(providerById('vertex'))).toBe('auth_outside_policy');
    expect(
      validateProviderEndpoint({
        ...providerById('openai'),
        baseUrl: 'http://api.openai.com',
      }),
    ).toBe('https_required');
    expect(
      validateProviderEndpoint({
        ...providerById('ollama'),
        baseUrl: 'http://192.168.1.5:11434',
      }),
    ).toBe('local_loopback_required');

    const redirectAttempt = await fetchProviderModels(providerById('openai'), {
      getCredential: () => 'sk-test-1234',
      fetchFn: async (_url, init) => {
        expect(init.redirect).toBe('error');
        expect(init.headers.Authorization).toBe('Bearer sk-test-1234');
        return { ok: false, status: 302, bodyText: async () => '' };
      },
    });
    expect(redirectAttempt.diff.ok).toBe(false);
    expect(redirectAttempt.diff.errorCode).toBe('redirect_refused');
    expect(redirectAttempt.diff.preservedWorkingList).toBe(true);
  });

  test('paginates Anthropic & Google dialects, preserves hidden flags and overrides, and survives offline failure', async () => {
    const existing: ModelRouteRecord[] = [
      {
        routeId: makeModelRouteId('direct-api', 'anthropic', 'claude-hidden'),
        harnessId: 'direct-api',
        providerId: 'anthropic',
        modelId: 'claude-hidden',
        displayName: 'Custom Hidden Label',
        contextWindow: 200_000,
        hidden: true,
        favorite: true,
        lastUsedAt: 500,
        retired: false,
        provenance: 'user_override',
        capabilities: {
          images: 'supported',
          tools: 'supported',
          reasoningEffort: 'supported',
          cacheControl: 'supported',
        },
      },
      {
        routeId: makeModelRouteId('direct-api', 'anthropic', 'claude-old'),
        harnessId: 'direct-api',
        providerId: 'anthropic',
        modelId: 'claude-old',
        displayName: 'Old Claude',
        contextWindow: 100_000,
        hidden: false,
        favorite: false,
        lastUsedAt: null,
        retired: false,
        provenance: 'catalog',
        capabilities: {
          images: 'unknown',
          tools: 'supported',
          reasoningEffort: 'unknown',
          cacheControl: 'supported',
        },
      },
    ];

    const calls: string[] = [];
    const anthOutcome = await fetchProviderModels(providerById('anthropic'), {
      getCredential: () => 'sk-ant-123',
      existingModels: existing,
      fetchFn: async (url, init) => {
        calls.push(url);
        expect(init.headers['x-api-key']).toBe('sk-ant-123');
        if (!url.includes('after_id=')) {
          return {
            ok: true,
            status: 200,
            bodyText: async () =>
              JSON.stringify({
                data: [{ id: 'claude-hidden', display_name: 'Should Not Override' }],
                has_more: true,
                last_id: 'claude-hidden',
              }),
          };
        }
        return {
          ok: true,
          status: 200,
          bodyText: async () =>
            JSON.stringify({
              data: [{ id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' }],
              has_more: false,
            }),
        };
      },
    });
    expect(calls).toHaveLength(2);
    expect(anthOutcome.diff.ok).toBe(true);
    expect(anthOutcome.diff.added).toEqual(['claude-sonnet-4-5']);
    expect(anthOutcome.diff.retired).toEqual(['claude-old']);
    const hiddenRow = anthOutcome.models.find((m) => m.modelId === 'claude-hidden');
    expect(hiddenRow?.hidden).toBe(true);
    expect(hiddenRow?.favorite).toBe(true);
    expect(hiddenRow?.displayName).toBe('Custom Hidden Label');

    const googleOutcome = await fetchProviderModels(providerById('google'), {
      getCredential: () => 'goog-key',
      fetchFn: async (url, init) => {
        expect(init.headers['x-goog-api-key']).toBe('goog-key');
        if (!url.includes('pageToken=')) {
          return {
            ok: true,
            status: 200,
            bodyText: async () =>
              JSON.stringify({
                models: [
                  {
                    name: 'models/gemini-2.5-pro',
                    displayName: 'Gemini 2.5 Pro',
                    inputTokenLimit: 1048576,
                  },
                ],
                nextPageToken: 'p2',
              }),
          };
        }
        return {
          ok: true,
          status: 200,
          bodyText: async () =>
            JSON.stringify({
              models: [{ name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash' }],
            }),
        };
      },
    });
    expect(googleOutcome.diff.added).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash']);

    const ollamaOutcome = await fetchProviderModels(providerById('ollama'), {
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () => JSON.stringify({ models: [{ name: 'qwen2.5-coder:32b' }] }),
      }),
    });
    expect(ollamaOutcome.diff.added).toEqual(['qwen2.5-coder:32b']);

    const failedRateLimit = await fetchProviderModels(providerById('anthropic'), {
      getCredential: () => 'sk-ant-123',
      existingModels: existing,
      fetchFn: async () => ({ ok: false, status: 429, bodyText: async () => '' }),
    });
    expect(failedRateLimit.diff.ok).toBe(false);
    expect(failedRateLimit.diff.errorCode).toBe('rate_limited');
    expect(failedRateLimit.models).toEqual(existing);
  });

  test('normalizes inclusive vs exclusive input/cache tokens and separates subscription usage from API spend', () => {
    const openai = normalizeProviderUsage({
      billingClass: 'direct_api',
      accountingMode: 'inclusive_prompt',
      inputCount: 1000,
      cacheReadCount: 600,
      outputCount: 200,
      queueMs: 12,
      ttftMs: 140,
      activeGenMs: 2000,
      inputRatePerMillionUsd: 2,
      cacheReadRatePerMillionUsd: 0.5,
      outputRatePerMillionUsd: 8,
    });
    expect(openai.uncachedInputCount).toBe(400);
    expect(openai.totalInputCount).toBe(1000);
    expect(openai.liveTps).toBe(100);
    expect(openai.estimatedApiCostUsd).toBeCloseTo(0.0027, 6);

    const anthropic = normalizeProviderUsage({
      billingClass: 'direct_api',
      accountingMode: 'exclusive_input',
      inputCount: 400,
      cacheReadCount: 600,
      cacheWriteCount: 100,
      outputCount: 150,
    });
    expect(anthropic.uncachedInputCount).toBe(400);
    expect(anthropic.totalInputCount).toBe(1100);
    expect(anthropic.liveTps).toBeNull();
    expect(anthropic.tpsProvenance).toBe('unavailable');
    expect(anthropic.estimatedApiCostUsd).toBeNull();

    const sub = normalizeProviderUsage({
      billingClass: 'subscription',
      accountingMode: 'inclusive_prompt',
      inputCount: null,
      outputCount: 50,
      activeGenMs: 500,
      inputRatePerMillionUsd: 10,
      outputRatePerMillionUsd: 20,
    });
    expect(sub.uncachedInputCount).toBeNull();
    expect(sub.totalInputCount).toBeNull();
    expect(sub.estimatedApiCostUsd).toBeNull();
  });

  test('enforces fallback capability filtering, non-retryable halts, and billing/egress consent gating', () => {
    const mkRoute = (providerId: string, modelId: string, hidden = false): ModelRouteRecord => ({
      routeId: makeModelRouteId('direct-api', providerId, modelId),
      harnessId: 'direct-api',
      providerId,
      modelId,
      displayName: modelId,
      contextWindow: 128_000,
      hidden,
      favorite: false,
      lastUsedAt: null,
      retired: false,
      provenance: 'catalog',
      capabilities: {
        images: providerId === 'openai' ? 'supported' : 'unsupported',
        tools: 'supported',
        reasoningEffort: 'unknown',
        cacheControl: 'unknown',
      },
    });
    const current = {
      route: mkRoute('openai', 'gpt-4.1-mini'),
      billingClass: 'direct_api' as const,
      accountAlias: 'OpenAI Work',
      providerEnabled: true,
      providerAvailable: true,
    };
    const crossBilling = {
      route: mkRoute('openrouter', 'gpt-4.1-mini'),
      billingClass: 'direct_api' as const,
      accountAlias: 'OpenRouter Personal',
      providerEnabled: true,
      providerAvailable: true,
    };
    const deniedDecision = evaluateFallbackTransition({
      failureKind: 'permission_denied',
      current,
      orderedFallbacks: [crossBilling],
    });
    expect(deniedDecision.allowed).toBe(false);
    expect(deniedDecision.blockerReason).toBe('permission_denied');

    const consentNeeded = evaluateFallbackTransition({
      failureKind: 'rate_limited',
      current,
      orderedFallbacks: [crossBilling],
    });
    expect(consentNeeded.allowed).toBe(false);
    expect(consentNeeded.blockerReason).toBe('consent_required');

    const consented = evaluateFallbackTransition({
      failureKind: 'rate_limited',
      current,
      orderedFallbacks: [crossBilling],
      preauthorizedEdges: new Set([
        makeFallbackEdgeKey(current.route.routeId, crossBilling.route.routeId),
      ]),
    });
    expect(consented.allowed).toBe(true);
    expect(consented.nextRouteKey).toBe(crossBilling.route.routeId);
  });

  test('probes all 29 official targets honestly and persists custom providers & model flags in SQLite v8', async () => {
    const worker = new SqliteWorkerClient();
    const registry = new HarnessRegistry();
    await worker.open(join(dir, 'roster.db'));
    try {
      const service = new ProviderRegistryService({
        worker,
        registry,
        getCredential: (id) => (id === 'openai' ? 'sk-openai-live' : undefined),
        fetchFn: async () => ({
          ok: true,
          status: 200,
          bodyText: async () =>
            JSON.stringify({
              data: [{ id: 'gpt-5', display_name: 'GPT-5', context_length: 400000 }],
            }),
        }),
        probeOptions: {
          todayIso: () => '2026-11-22',
          resolveBinary: (_c, id) =>
            id === 'opencode'
              ? 'C:\\bin\\opencode.exe'
              : id === 'claude-code'
                ? 'C:\\bin\\claude.exe'
                : null,
          runVersion: async (p) => (p.includes('opencode') ? 'opencode 2.3.2' : 'claude 2.1.0'),
          checkAuth: async () => 'authenticated',
        },
      });

      const probed = await probeInstalledHarnesses(registry, {
        todayIso: () => '2026-11-22',
        resolveBinary: (_c, id) =>
          id === 'opencode'
            ? 'C:\\bin\\opencode.exe'
            : id === 'claude-code'
              ? 'C:\\bin\\claude.exe'
              : null,
        runVersion: async (p) => (p.includes('opencode') ? 'opencode 2.3.2' : 'claude 2.1.0'),
        checkAuth: async () => 'authenticated',
      });
      expect(probed).toHaveLength(29);
      expect(probed.find((o) => o.harnessId === 'opencode')?.state).toBe('available');
      expect(probed.find((o) => o.harnessId === 'claude-code')?.state).toBe('available');
      expect(probed.find((o) => o.harnessId === 'claude-code')?.blocker).toBeNull();
      expect(probed.find((o) => o.harnessId === 'claude-code')?.verifiedVersion).toBe('2.1.0');

      const probeMsg = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p1',
        type: 'harness.probe',
        payload: {},
      });
      expect(probeMsg.type).toBe('harness.probe.result');

      const upsertMsg = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p2',
        type: 'provider.upsert',
        payload: {
          providerId: 'custom:lm-vllm',
          displayName: 'Local vLLM',
          apiStyle: 'openai',
          useWith: 'opencode',
          models: [{ modelId: 'qwen2.5-coder:14b' }],
          compatibility: 'openai-compatible',
          baseUrl: 'http://127.0.0.1:8000',
          accessMode: 'local',
          accountAlias: 'GPU Box',
          enabled: true,
        },
      });
      expect(upsertMsg.type).toBe('provider.upsert.result');

      const fetchMsg = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p3',
        type: 'provider.models.fetch',
        payload: { providerId: 'openai' },
      });
      expect(fetchMsg.type).toBe('provider.models.fetch.result');
      if (fetchMsg.type === 'provider.models.fetch.result') {
        expect(fetchMsg.payload.diff.added).toContain('gpt-5');
      }

      const flagMsg = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p4',
        type: 'provider.model.update',
        payload: {
          routeId: makeModelRouteId('direct-api', 'openrouter', 'gpt-4.1-mini'),
          favorite: true,
          lastUsedAt: 9999,
        },
      });
      expect(flagMsg.type).toBe('provider.model.update.result');

      const delMsg = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p5',
        type: 'provider.delete',
        payload: { providerId: 'custom:lm-vllm' },
      });
      expect(delMsg.type).toBe('provider.delete.result');
      if (delMsg.type === 'provider.delete.result') {
        expect(delMsg.payload.removed).toBe(true);
      }

      const rosterMsg = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p6',
        type: 'provider.roster.get',
        payload: {},
      });
      expect(rosterMsg.type).toBe('provider.roster');
      if (rosterMsg.type === 'provider.roster') {
        expect(rosterMsg.payload.providers).toHaveLength(21);
        expect(rosterMsg.payload.harnesses).toHaveLength(29);
        const orRoute = rosterMsg.payload.models.find(
          (m) => m.routeId === makeModelRouteId('direct-api', 'openrouter', 'gpt-4.1-mini'),
        );
        expect(orRoute?.favorite).toBe(true);
      }
    } finally {
      await worker.close();
    }

    const opened = openProfileDb(join(dir, 'v8-rollback.db'));
    try {
      const { m0008ProviderRegistry } = await import('../src/db/migrations/0008-provider-registry');
      m0008ProviderRegistry.down(opened.db);
      expect(
        opened.db
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'provider_config'",
          )
          .get(),
      ).toBeNull();
    } finally {
      opened.db.close();
    }
  });
});
