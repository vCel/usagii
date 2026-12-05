import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROTOCOL_VERSION, providerBindingsOf } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { ProviderKeyStore } from '../src/providers/key-store';
import { type ProviderInboundMessage, ProviderRegistryService } from '../src/providers/service';

const dirs: string[] = [];
const workers: SqliteWorkerClient[] = [];

afterEach(async () => {
  while (workers.length > 0) await workers.pop()?.close();
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

async function openService(dir: string): Promise<ProviderRegistryService> {
  const worker = new SqliteWorkerClient();
  await worker.open(join(dir, 'profile.sqlite'));
  workers.push(worker);
  return new ProviderRegistryService({
    worker,
    registry: new HarnessRegistry(),
    keyStore: new ProviderKeyStore(),
    fetchFn: async () => ({
      ok: true,
      status: 200,
      bodyText: async () =>
        JSON.stringify({
          data: [
            { id: 'qwen-local-7b', context_length: 32768 },
            { id: 'llama-3.3-70b', context_length: 131072 },
          ],
        }),
    }),
  });
}

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-provider-bindings-'));
  dirs.push(dir);
  return { dir, providers: await openService(dir) };
}

function pcmd(type: string, payload: Record<string, unknown>): ProviderInboundMessage {
  return {
    v: PROTOCOL_VERSION,
    id: randomUUID(),
    type,
    payload,
  } as unknown as ProviderInboundMessage;
}

describe('provider multi-harness bindings and model add/remove', () => {
  test('provider.bindings.set persists multiple harnesses on built-in and custom providers', async () => {
    const { dir, providers } = await setup();

    const builtInReply = await providers.handleCommand(
      pcmd('provider.bindings.set', {
        providerId: 'groq',
        useWiths: ['opencode', 'codex'],
      }),
    );
    expect(builtInReply.type).toBe('provider.bindings.set.result');
    if (builtInReply.type !== 'provider.bindings.set.result') throw new Error('expected result');
    expect(providerBindingsOf(builtInReply.payload.provider)).toEqual(['opencode', 'codex']);
    expect(builtInReply.payload.provider.useWith).toBe('opencode');

    // A legacy 'direct' binding is refused rather than silently stored.
    const legacy = await providers.handleCommand(
      pcmd('provider.bindings.set', { providerId: 'groq', useWiths: ['direct', 'opencode'] }),
    );
    expect(legacy.type).toBe('error');

    const created = await providers.handleCommand(
      pcmd('provider.upsert', {
        displayName: 'Local Proxy',
        apiStyle: 'openai',
        useWith: 'codex',
        useWiths: ['codex', 'opencode'],
        baseUrl: 'http://127.0.0.1:8080/v1',
        models: [{ modelId: 'proxy-1' }],
      }),
    );
    expect(created.type).toBe('provider.upsert.result');
    if (created.type !== 'provider.upsert.result') throw new Error('expected upsert result');
    expect(providerBindingsOf(created.payload.provider)).toEqual(['codex', 'opencode']);

    const reopened = await openService(dir);
    const roster = await reopened.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('expected roster');
    const groq = roster.payload.providers.find((p) => p.providerId === 'groq');
    const custom = roster.payload.providers.find(
      (p) => p.providerId === created.payload.provider.providerId,
    );
    expect(groq ? providerBindingsOf(groq) : []).toEqual(['opencode', 'codex']);
    expect(custom ? providerBindingsOf(custom) : []).toEqual(['codex', 'opencode']);
  });

  test('provider.model.add and provider.model.remove persist across reloads for API and local providers', async () => {
    const { dir, providers } = await setup();

    // Add a custom model with full capability metadata to built-in OpenAI (API)
    const added = await providers.handleCommand(
      pcmd('provider.model.add', {
        providerId: 'openai',
        modelId: 'gpt-custom-preview',
        displayName: 'GPT Custom Preview',
        contextWindow: 1_000_000,
        maxOutputTokens: 65_536,
        reasoningLevels: ['low', 'medium', 'high'],
        inputModalities: ['text', 'image', 'pdf'],
        outputModalities: ['text'],
        imageGeneration: false,
        toolCalls: true,
      }),
    );
    expect(added.type).toBe('provider.model.add.result');
    if (added.type !== 'provider.model.add.result') throw new Error('expected add result');
    expect(added.payload.provider.models.some((m) => m.modelId === 'gpt-custom-preview')).toBe(
      true,
    );
    const createdRoute = added.payload.models.find(
      (m) => m.providerId === 'openai' && m.modelId === 'gpt-custom-preview',
    );
    expect(createdRoute).toMatchObject({
      displayName: 'GPT Custom Preview',
      contextWindow: 1_000_000,
      capabilities: {
        images: 'supported',
        tools: 'supported',
        reasoningEffort: 'supported',
        maxOutputTokens: 65_536,
        reasoningLevels: ['low', 'medium', 'high'],
        inputModalities: ['text', 'image', 'pdf'],
        outputModalities: ['text'],
        imageGeneration: false,
      },
    });

    // Permanently remove seeded built-in model from OpenAI AND from Ollama (Local)
    const removedApi = await providers.handleCommand(
      pcmd('provider.model.remove', {
        providerId: 'openai',
        modelId: 'gpt-4.1-mini',
      }),
    );
    expect(removedApi.type).toBe('provider.model.remove.result');
    if (removedApi.type !== 'provider.model.remove.result') throw new Error('expected remove');
    expect(
      removedApi.payload.models.some(
        (m) => m.providerId === 'openai' && m.modelId === 'gpt-4.1-mini',
      ),
    ).toBe(false);

    const addedLocal = await providers.handleCommand(
      pcmd('provider.model.add', {
        providerId: 'ollama',
        modelId: 'deepseek-r1:14b',
      }),
    );
    expect(addedLocal.type).toBe('provider.model.add.result');

    const removedLocal = await providers.handleCommand(
      pcmd('provider.model.remove', {
        providerId: 'ollama',
        modelId: 'deepseek-r1:14b',
      }),
    );
    expect(removedLocal.type).toBe('provider.model.remove.result');

    // Reopen over the same SQLite DB: removed models stay gone (not resurrected by seedDefaults).
    const reopened = await openService(dir);
    const roster = await reopened.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('expected roster');
    expect(
      roster.payload.models.some((m) => m.providerId === 'openai' && m.modelId === 'gpt-4.1-mini'),
    ).toBe(false);
    expect(
      roster.payload.models.some(
        (m) => m.providerId === 'openai' && m.modelId === 'gpt-custom-preview',
      ),
    ).toBe(true);
    expect(
      roster.payload.models.some(
        (m) => m.providerId === 'ollama' && m.modelId === 'deepseek-r1:14b',
      ),
    ).toBe(false);
  });

  test('provider.models.probe discovers models from an unsaved custom endpoint URL without forwarding stored keys', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-probe-sec-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const keyStore = new ProviderKeyStore();
    keyStore.set('openai', new TextEncoder().encode('sk-secret-do-not-leak'));
    const seenHeaders: Array<Readonly<Record<string, string>>> = [];
    const providers = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore,
      fetchFn: async (_url, init) => {
        seenHeaders.push(init.headers);
        return {
          ok: true,
          status: 200,
          bodyText: async () =>
            JSON.stringify({
              data: [
                { id: 'qwen-local-7b', context_length: 32768 },
                { id: 'llama-3.3-70b', context_length: 131072 },
              ],
            }),
        };
      },
    });
    const reply = await providers.handleCommand(
      pcmd('provider.models.probe', {
        providerId: 'openai',
        baseUrl: 'https://public.example/v1',
        apiStyle: 'openai',
      }),
    );
    expect(reply.type).toBe('provider.models.probe.result');
    if (reply.type !== 'provider.models.probe.result') throw new Error('expected probe result');
    expect(reply.payload.ok).toBe(true);
    expect(reply.payload.models.map((m) => m.modelId)).toEqual(['qwen-local-7b', 'llama-3.3-70b']);
    expect(JSON.stringify(seenHeaders)).not.toContain('sk-secret-do-not-leak');
  });

  test('removed models stay excluded from subsequent discovery until explicitly re-added', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-tombstone-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const keyStore = new ProviderKeyStore();
    keyStore.set('openai', new TextEncoder().encode('sk-test'));
    const providers = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () =>
          JSON.stringify({
            data: [{ id: 'gpt-4.1-mini' }, { id: 'gpt-fresh-1' }],
          }),
      }),
    });

    // Permanently remove gpt-4.1-mini
    const removed = await providers.handleCommand(
      pcmd('provider.model.remove', { providerId: 'openai', modelId: 'gpt-4.1-mini' }),
    );
    expect(removed.type).toBe('provider.model.remove.result');

    // Run discovery returning both gpt-4.1-mini and gpt-fresh-1: tombstone keeps gpt-4.1-mini excluded!
    const fetched = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: 'openai' }),
    );
    expect(fetched.type).toBe('provider.models.fetch.result');
    if (fetched.type !== 'provider.models.fetch.result') throw new Error('expected fetch result');
    expect(
      fetched.payload.models.some((m) => m.providerId === 'openai' && m.modelId === 'gpt-4.1-mini'),
    ).toBe(false);
    expect(
      fetched.payload.models.some((m) => m.providerId === 'openai' && m.modelId === 'gpt-fresh-1'),
    ).toBe(true);

    // Explicitly re-adding gpt-4.1-mini clears the tombstone cleanly.
    const readded = await providers.handleCommand(
      pcmd('provider.model.add', { providerId: 'openai', modelId: 'gpt-4.1-mini' }),
    );
    expect(readded.type).toBe('provider.model.add.result');
    if (readded.type !== 'provider.model.add.result') throw new Error('expected add result');
    expect(
      readded.payload.models.some(
        (m) => m.providerId === 'openai' && m.modelId === 'gpt-4.1-mini' && !m.retired,
      ),
    ).toBe(true);
  });

  test('discovery retirement of a user-overridden model is distinct from explicit deletion', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-retire-vs-delete-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const keyStore = new ProviderKeyStore();
    keyStore.set('openai', new TextEncoder().encode('sk-test'));
    let catalog: Array<{ id: string }> = [{ id: 'gpt-other' }];
    const providers = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () => JSON.stringify({ data: catalog }),
      }),
    });

    // User adds custom model (provenance = user_override), then provider temporarily omits it.
    await providers.handleCommand(
      pcmd('provider.model.add', { providerId: 'openai', modelId: 'gpt-temp-omitted' }),
    );
    const firstFetch = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: 'openai' }),
    );
    expect(firstFetch.type).toBe('provider.models.fetch.result');

    // When the provider returns it again later, it is NOT tombstoned and comes back un-retired!
    catalog = [{ id: 'gpt-other' }, { id: 'gpt-temp-omitted' }];
    const secondFetch = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: 'openai' }),
    );
    expect(secondFetch.type).toBe('provider.models.fetch.result');
    if (secondFetch.type !== 'provider.models.fetch.result') throw new Error('expected fetch');
    expect(
      secondFetch.payload.models.some(
        (m) => m.providerId === 'openai' && m.modelId === 'gpt-temp-omitted' && !m.retired,
      ),
    ).toBe(true);
  });

  test('adding a 257th model rejects with model_limit_reached without writing a route', async () => {
    const { providers } = await setup();
    const models = Array.from({ length: 256 }, (_, i) => ({ modelId: `model-${i}` }));
    const created = await providers.handleCommand(
      pcmd('provider.upsert', {
        displayName: 'Full Endpoint',
        apiStyle: 'openai',
        useWith: 'opencode',
        baseUrl: 'http://127.0.0.1:8080/v1',
        models,
      }),
    );
    if (created.type !== 'provider.upsert.result') throw new Error('expected upsert result');
    const id = created.payload.provider.providerId;

    const overflow = await providers.handleCommand(
      pcmd('provider.model.add', { providerId: id, modelId: 'model-256' }),
    );
    expect(overflow.type).toBe('error');
    if (overflow.type !== 'error') throw new Error('expected error');
    expect(overflow.payload.code).toBe('model_limit_reached');

    const roster = await providers.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('expected roster');
    expect(
      roster.payload.models.some((m) => m.providerId === id && m.modelId === 'model-256'),
    ).toBe(false);
  });

  test('migration v19 migrates v18 explicit deletions non-destructively while preserving discovery-retired user overrides', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-v18-v19-'));
    dirs.push(dir);
    const dbPath = join(dir, 'profile.sqlite');

    // Create a v18 database containing both:
    // 1. An explicit v18 deletion (`legacy-deleted`, removed from provider_config.models_json).
    // 2. A discovery-retired user override (`temp-omitted`, still present in provider_config.models_json
    //    with custom display_name, context_window, and favorite flag).
    const db = new Database(dbPath);
    try {
      runMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 18),
      );
      db.query(
        `INSERT INTO provider_config (
           provider_id, kind, display_name, compatibility, base_url, models_endpoint,
           access_mode, account_alias, enabled, available, unavailable_reason, updated_at,
           api_style, use_with, use_withs_json, models_json
         ) VALUES (
           'openai', 'builtin', 'OpenAI', 'openai', 'https://api.openai.com/v1', '/models',
           'api_key', 'Default', 1, 1, NULL, 10,
           'openai', 'direct', '["direct"]', ?1
         )`,
      ).run(JSON.stringify([{ modelId: 'temp-omitted', displayName: 'My Custom Override' }]));

      db.query(
        `INSERT INTO provider_model (
           route_id, harness_id, provider_id, model_id, display_name, context_window,
           hidden, favorite, last_used_at, retired, provenance, capabilities_json, updated_at
         ) VALUES (?1, 'direct-api', 'openai', 'legacy-deleted', 'Legacy Deleted', NULL, 1, 0, NULL, 1, 'user_override', '{}', 42)`,
      ).run('direct-api::openai::legacy-deleted');

      db.query(
        `INSERT INTO provider_model (
           route_id, harness_id, provider_id, model_id, display_name, context_window,
           hidden, favorite, last_used_at, retired, provenance, capabilities_json, updated_at
         ) VALUES (?1, 'direct-api', 'openai', 'temp-omitted', 'My Custom Override', 128000, 0, 1, 99, 1, 'user_override', '{}', 50)`,
      ).run('direct-api::openai::temp-omitted');

      const applied = runMigrations(db, MIGRATIONS.slice(0, 19));
      expect(applied).toEqual([19]);
      expect(
        db
          .query<{ model_id: string }, []>('SELECT model_id FROM provider_removed_model')
          .all()
          .map((r) => r.model_id),
      ).toEqual(['legacy-deleted']);
      // Non-destructive: discovery-retired override retains its metadata and flags intact.
      const overrideRow = db
        .query<
          {
            display_name: string;
            context_window: number | null;
            favorite: number;
            retired: number;
          },
          []
        >(
          "SELECT display_name, context_window, favorite, retired FROM provider_model WHERE model_id = 'temp-omitted'",
        )
        .get();
      expect(overrideRow).toEqual({
        display_name: 'My Custom Override',
        context_window: 128000,
        favorite: 1,
        retired: 1,
      });
    } finally {
      db.close();
    }

    // Open the upgraded v19 database through ProviderRegistryService and run discovery returning both.
    const worker = new SqliteWorkerClient();
    await worker.open(dbPath);
    workers.push(worker);
    const keyStore = new ProviderKeyStore();
    keyStore.set('openai', new TextEncoder().encode('sk-test'));
    const providers = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () =>
          JSON.stringify({
            data: [{ id: 'legacy-deleted' }, { id: 'temp-omitted' }],
          }),
      }),
    });

    // Before fetch: listModels hides tombstoned legacy-deleted, keeps temp-omitted.
    const initial = await providers.handleCommand(pcmd('provider.roster.get', {}));
    if (initial.type !== 'provider.roster') throw new Error('expected roster');
    expect(initial.payload.models.some((m) => m.modelId === 'legacy-deleted')).toBe(false);

    // After fetch: legacy-deleted stays excluded; temp-omitted returns un-retired with its custom metadata & favorite flag!
    const fetched = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: 'openai' }),
    );
    expect(fetched.type).toBe('provider.models.fetch.result');
    if (fetched.type !== 'provider.models.fetch.result') throw new Error('expected fetch result');
    expect(fetched.payload.models.some((m) => m.modelId === 'legacy-deleted')).toBe(false);
    const restored = fetched.payload.models.find((m) => m.modelId === 'temp-omitted');
    expect(restored?.retired).toBe(false);
    expect(restored?.displayName).toBe('My Custom Override');
    expect(restored?.favorite).toBe(true);
  });

  test('deleting a custom provider clears its removal tombstones so a recreated provider discovers cleanly', async () => {
    const { providers } = await setup();
    const created = await providers.handleCommand(
      pcmd('provider.upsert', {
        displayName: 'Ephemeral Local',
        apiStyle: 'openai',
        useWith: 'opencode',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: [{ modelId: 'qwen-local-7b' }, { modelId: 'keep-me' }],
      }),
    );
    if (created.type !== 'provider.upsert.result') throw new Error('expected upsert');
    const id = created.payload.provider.providerId;

    await providers.handleCommand(
      pcmd('provider.model.remove', { providerId: id, modelId: 'qwen-local-7b' }),
    );
    await providers.handleCommand(pcmd('provider.delete', { providerId: id }));

    // Recreate with the exact same name (reusing the same custom:ephemeral-local provider id).
    const recreated = await providers.handleCommand(
      pcmd('provider.upsert', {
        displayName: 'Ephemeral Local',
        apiStyle: 'openai',
        useWith: 'opencode',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: [{ modelId: 'keep-me' }],
      }),
    );
    if (recreated.type !== 'provider.upsert.result') throw new Error('expected recreated');
    expect(recreated.payload.provider.providerId).toBe(id);

    const fetched = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: id }),
    );
    expect(fetched.type).toBe('provider.models.fetch.result');
    const roster = await providers.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('expected roster');
    const rec = roster.payload.providers.find((p) => p.providerId === id);
    expect(rec?.models.some((m) => m.modelId === 'qwen-local-7b')).toBe(true);
  });
});
