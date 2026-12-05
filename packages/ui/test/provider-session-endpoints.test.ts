import { describe, expect, test } from 'bun:test';
import {
  BUILTIN_HARNESS_MANIFESTS,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  type CustomProviderUpsert,
  type HarnessRosterEntry,
  type ProviderRecord,
  type ProviderTestResult,
} from '@usagii/shared';
import type { ProviderSessionIpc } from '../src/lib/engine-ipc';
import { createProviderSession } from '../src/lib/provider-session';

const harnesses: HarnessRosterEntry[] = BUILTIN_HARNESS_MANIFESTS.map((manifest) => ({
  manifest,
  adapterMode: 'acp',
  osSupport: ['win32'],
  binaryPath: null,
  subscriptionLabel: 'Vendor-managed subscription',
}));

const draft: CustomProviderUpsert = {
  displayName: 'Acme Claude',
  apiStyle: 'anthropic',
  useWith: 'claude-code',
  baseUrl: 'https://llm.acme.example/anthropic',
  models: [{ modelId: 'claude-sonnet-4-5' }],
};

function fakeIpc() {
  let providers: ProviderRecord[] = [...BUILTIN_PROVIDERS];
  const calls = {
    upsert: [] as CustomProviderUpsert[],
    setKey: [] as Array<{ providerId: string; key: string }>,
    removeKey: [] as string[],
    test: [] as Array<{ providerId: string; modelId?: string }>,
    enable: [] as Array<{ providerId: string; enabled: boolean }>,
  };
  const keys = new Set<string>();
  let testResult: ProviderTestResult | Error = {
    providerId: 'x',
    ok: true,
    errorCode: null,
    message: null,
    latencyMs: 5,
  };
  let discovered: string[] = [];
  const withKeys = () => providers.map((p) => ({ ...p, hasKey: keys.has(p.providerId) }));
  const ipc: ProviderSessionIpc = {
    async getProviderRoster() {
      return { providers: withKeys(), models: [...BUILTIN_PROVIDER_MODELS], harnesses };
    },
    async upsertProvider(input) {
      calls.upsert.push(input);
      const record: ProviderRecord = {
        providerId: input.providerId ?? 'custom:acme-claude',
        displayName: input.displayName,
        kind: 'custom',
        compatibility:
          input.apiStyle === 'anthropic' ? 'anthropic-compatible' : 'openai-compatible',
        baseUrl: input.baseUrl,
        modelsEndpoint: '/v1/models',
        accessMode: 'api_key',
        accountAlias: input.displayName,
        enabled: true,
        available: true,
        unavailableReason: null,
        updatedAt: 1,
        apiStyle: input.apiStyle,
        useWith: input.useWith,
        models: input.models,
        hasKey: keys.has(input.providerId ?? 'custom:acme-claude'),
      };
      providers = [...providers.filter((p) => p.providerId !== record.providerId), record];
      return { provider: record };
    },
    async setProviderEnabled(providerId, enabled) {
      calls.enable.push({ providerId, enabled });
      const current = providers.find((p) => p.providerId === providerId);
      if (!current) return Promise.reject({ code: 'unknown_provider' });
      const record: ProviderRecord = { ...current, enabled, updatedAt: 2 };
      providers = providers.map((p) => (p.providerId === providerId ? record : p));
      return record;
    },
    async deleteProvider(providerId) {
      const before = providers.length;
      providers = providers.filter((p) => p.providerId !== providerId);
      keys.delete(providerId);
      return { providerId, removed: providers.length < before };
    },
    async fetchProviderModels(providerId) {
      providers = providers.map((p) =>
        p.providerId === providerId
          ? { ...p, models: [...p.models, ...discovered.map((modelId) => ({ modelId }))] }
          : p,
      );
      return {
        diff: {
          providerId,
          fetchedAt: 1,
          ok: true,
          errorCode: null,
          added: discovered,
          changed: [],
          retired: [],
          preservedWorkingList: false,
        },
        models: [],
      };
    },
    async updateProviderModel() {
      throw new Error('unused');
    },
    async probeHarnesses() {
      return { harnesses };
    },
    async testProvider(providerId, modelId) {
      calls.test.push(modelId === undefined ? { providerId } : { providerId, modelId });
      if (testResult instanceof Error) throw testResult;
      return { ...testResult, providerId };
    },
    async setProviderKey(providerId, key) {
      calls.setKey.push({ providerId, key });
      keys.add(providerId);
      return true;
    },
    async removeProviderKey(providerId) {
      calls.removeKey.push(providerId);
      return keys.delete(providerId);
    },
    async hasProviderKey(providerId) {
      return keys.has(providerId);
    },
  };
  return {
    ipc,
    calls,
    setTestResult(next: ProviderTestResult | Error) {
      testResult = next;
    },
    setDiscovered(ids: string[]) {
      discovered = ids;
    },
  };
}

describe('provider session: custom endpoints', () => {
  test('saveEndpoint creates and updates, returning the saved record', async () => {
    const fake = fakeIpc();
    const session = createProviderSession(fake.ipc);
    const created = await session.saveEndpoint(draft);
    expect(created).toMatchObject({ providerId: 'custom:acme-claude', useWith: 'claude-code' });
    expect(session.endpoints().map((p) => p.providerId)).toEqual(['custom:acme-claude']);

    const moved = await session.saveEndpoint({
      ...draft,
      providerId: 'custom:acme-claude',
      apiStyle: 'openai',
      useWith: 'codex',
    });
    expect(moved?.useWith).toBe('codex');
    expect(session.endpoints()).toHaveLength(1);
    expect(fake.calls.upsert[1]?.providerId).toBe('custom:acme-claude');
    session.dispose();
  });

  test('setKey saves the submitted key and refreshes hasKey, removeKey clears it', async () => {
    const fake = fakeIpc();
    const session = createProviderSession(fake.ipc);
    await session.saveEndpoint(draft);
    expect(session.endpoints()[0]?.hasKey).toBe(false);

    expect(await session.setKey('custom:acme-claude', 'fake-key')).toBe(true);
    expect(fake.calls.setKey).toEqual([{ providerId: 'custom:acme-claude', key: 'fake-key' }]);
    expect(session.endpoints()[0]?.hasKey).toBe(true);

    expect(await session.removeKey('custom:acme-claude')).toBe(true);
    expect(fake.calls.removeKey).toEqual(['custom:acme-claude']);
    expect(session.endpoints()[0]?.hasKey).toBe(false);
    session.dispose();
  });

  test('setKey reports safe error codes for rejected and failed saves', async () => {
    const fake = fakeIpc();
    const rejecting: ProviderSessionIpc = { ...fake.ipc, setProviderKey: async () => false };
    const a = createProviderSession(rejecting);
    expect(await a.setKey('custom:x', 'fake-key')).toBe(false);
    expect(a.errorCode()).toBe('key_save_failed');
    const failing: ProviderSessionIpc = {
      ...fake.ipc,
      setProviderKey: async () => {
        return Promise.reject('invalid_key');
      },
    };
    const b = createProviderSession(failing);
    expect(await b.setKey('custom:x', 'bad key')).toBe(false);
    expect(b.errorCode()).toBe('invalid_key');
    a.dispose();
    b.dispose();
  });

  test('testProvider records OK or the failure per endpoint and clears it when the endpoint changes', async () => {
    const fake = fakeIpc();
    const session = createProviderSession(fake.ipc);
    await session.saveEndpoint(draft);
    const ok = await session.testProvider('custom:acme-claude', 'claude-sonnet-4-5');
    expect(ok?.ok).toBe(true);
    expect(fake.calls.test).toEqual([
      { providerId: 'custom:acme-claude', modelId: 'claude-sonnet-4-5' },
    ]);
    expect(session.testResults()['custom:acme-claude']?.ok).toBe(true);
    expect(session.testingProviderId()).toBeNull();

    fake.setTestResult({
      providerId: 'custom:acme-claude',
      ok: false,
      errorCode: 'unauthorized',
      message: 'The endpoint rejected the key.',
      latencyMs: 9,
    });
    await session.testProvider('custom:acme-claude');
    expect(session.testResults()['custom:acme-claude']).toMatchObject({
      ok: false,
      errorCode: 'unauthorized',
    });

    await session.saveEndpoint({ ...draft, providerId: 'custom:acme-claude' });
    expect(session.testResults()['custom:acme-claude']).toBeUndefined();

    fake.setTestResult(new Error('ipc down'));
    expect(await session.testProvider('custom:acme-claude')).toBeNull();
    expect(session.errorCode()).toBe('worker_failed');
    session.dispose();
  });

  test('setProviderEnabled sends one typed request, returns the saved record and reports safe codes', async () => {
    const fake = fakeIpc();
    const session = createProviderSession(fake.ipc);
    await session.saveEndpoint(draft);

    const saved = await session.setProviderEnabled('custom:acme-claude', false);
    expect(saved).toMatchObject({ providerId: 'custom:acme-claude', enabled: false });
    expect(fake.calls.enable).toEqual([{ providerId: 'custom:acme-claude', enabled: false }]);
    expect(Object.keys(fake.calls.enable[0] ?? {}).sort()).toEqual(['enabled', 'providerId']);

    const rejecting = createProviderSession(fake.ipc);
    expect(await rejecting.setProviderEnabled('custom:ghost', true)).toBeNull();
    expect(rejecting.errorCode()).toBe('unknown_provider');

    const throwing = createProviderSession({
      ...fake.ipc,
      setProviderEnabled: async () => {
        throw new Error('ipc down');
      },
    });
    expect(await throwing.setProviderEnabled('custom:acme-claude', true)).toBeNull();
    expect(throwing.errorCode()).toBe('worker_failed');

    session.dispose();
    rejecting.dispose();
    throwing.dispose();
  });

  test('bindingTargets offers only real harnesses with a declared mapping (no direct)', async () => {
    const fake = fakeIpc();
    const session = createProviderSession(fake.ipc);
    await session.load();
    expect(session.bindingTargets('openai').map((t) => t.id)).toEqual(['opencode', 'codex']);
    expect(session.bindingTargets('anthropic').map((t) => t.id)).toEqual([
      'opencode',
      'claude-code',
    ]);
    expect(session.bindingTargets('anthropic').find((t) => t.id === 'claude-code')).toMatchObject({
      label: 'Claude Code',
      unavailable: 'notInstalled',
    });
    session.dispose();
  });

  test('fetchModels refreshes endpoint models and deleteEndpoint drops the endpoint', async () => {
    const fake = fakeIpc();
    const session = createProviderSession(fake.ipc);
    await session.saveEndpoint(draft);
    fake.setDiscovered(['claude-opus-4-1']);
    const diff = await session.fetchModels('custom:acme-claude');
    expect(diff?.ok).toBe(true);
    expect(session.endpoints()[0]?.models.map((m) => m.modelId)).toEqual([
      'claude-sonnet-4-5',
      'claude-opus-4-1',
    ]);
    await session.deleteEndpoint('custom:acme-claude');
    expect(session.endpoints()).toHaveLength(0);
    session.dispose();
  });
});
