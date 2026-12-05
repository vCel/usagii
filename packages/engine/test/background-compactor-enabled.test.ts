import { describe, expect, test } from 'bun:test';
import type { ContextSettings, ProviderRecord } from '@usagii/shared';
import { BackgroundCompactor } from '../src/context/background-compactor';
import type { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';

type UtilityTarget = { readonly providerId: string; readonly endpoint: string } | null;

function openRouterRecord(enabled: boolean): ProviderRecord {
  return {
    providerId: 'openrouter',
    displayName: 'OpenRouter',
    kind: 'builtin',
    compatibility: 'openai-compatible',
    baseUrl: 'https://openrouter.ai/api',
    modelsEndpoint: '/api/v1/models',
    accessMode: 'api_key',
    accountAlias: 'OpenRouter',
    enabled,
    available: true,
    unavailableReason: null,
    updatedAt: 1,
    apiStyle: 'openai',
    useWith: 'direct',
    models: [],
    hasKey: false,
  } as unknown as ProviderRecord;
}

function compactorWith(providers: readonly ProviderRecord[], keyStore: ProviderKeyStore) {
  const worker = {
    providerOp: async (method: string) => (method === 'listProviders' ? providers : []),
  } as unknown as SqliteWorkerClient;
  return new BackgroundCompactor({
    worker,
    keyStore,
    localCache: {} as never,
    tokenCounter: {} as never,
    astLedger: {} as never,
    handoffCompiler: {} as never,
    readThreadRows: async () => [],
    getWorktreeRoot: async () => undefined,
  });
}

function resolveAuto(compactor: BackgroundCompactor): Promise<UtilityTarget> {
  const settings = { compactionModel: 'auto' } as unknown as ContextSettings;
  return (
    compactor as unknown as { resolveUtilityTarget(s: ContextSettings): Promise<UtilityTarget> }
  ).resolveUtilityTarget(settings);
}

describe('background compactor auto fallback honours the stored enabled flag', () => {
  test('a disabled built-in OpenRouter with a stored key is not chosen', async () => {
    const keyStore = new ProviderKeyStore();
    keyStore.set('openrouter', new TextEncoder().encode('sk-disabled'));
    const compactor = compactorWith([openRouterRecord(false)], keyStore);
    expect(await resolveAuto(compactor)).toBeNull();
  });

  test('an enabled built-in OpenRouter with a stored key is still the fallback', async () => {
    const keyStore = new ProviderKeyStore();
    keyStore.set('openrouter', new TextEncoder().encode('sk-enabled'));
    const compactor = compactorWith([openRouterRecord(true)], keyStore);
    expect(await resolveAuto(compactor)).toEqual({
      providerId: 'openrouter',
      endpoint: 'https://openrouter.ai/api/v1/chat/completions',
      modelId: 'anthropic/claude-haiku-4.5',
      apiKey: 'sk-enabled',
      keyOptional: false,
      verbatimModel: false,
    } as unknown as UtilityTarget);
  });

  test('without a stored OpenRouter key there is no fallback, enabled or not', async () => {
    const keyStore = new ProviderKeyStore();
    expect(await resolveAuto(compactorWith([openRouterRecord(true)], keyStore))).toBeNull();
    expect(await resolveAuto(compactorWith([openRouterRecord(false)], keyStore))).toBeNull();
  });
});
