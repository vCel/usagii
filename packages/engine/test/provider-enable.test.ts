import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Message, PROTOCOL_VERSION, type ProviderRecord } from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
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
  });
}

async function setup(): Promise<{ dir: string; providers: ProviderRegistryService }> {
  const dir = mkdtempSync(join(tmpdir(), 'usagii-provider-enable-'));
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

async function enable(
  providers: ProviderRegistryService,
  providerId: string,
  enabled: boolean,
): Promise<Message> {
  return providers.handleCommand(pcmd('provider.enable', { providerId, enabled }));
}

async function enabledRecord(
  providers: ProviderRegistryService,
  providerId: string,
): Promise<ProviderRecord> {
  const reply = await enable(providers, providerId, true);
  if (reply.type !== 'provider.enable.result') throw new Error(JSON.stringify(reply));
  return reply.payload.provider;
}

async function rosterById(
  providers: ProviderRegistryService,
): Promise<Map<string, ProviderRecord>> {
  const roster = await providers.handleCommand(pcmd('provider.roster.get', {}));
  if (roster.type !== 'provider.roster') throw new Error(JSON.stringify(roster));
  return new Map(roster.payload.providers.map((p) => [p.providerId, p]));
}

const direct = {
  displayName: 'Acme OpenAI',
  apiStyle: 'openai',
  useWith: 'opencode',
  baseUrl: 'https://llm.acme.example/v1',
  models: [{ modelId: 'acme-fast' }],
};

describe('provider.enable', () => {
  test('disabling a seeded built-in persists across a new service over the same database', async () => {
    const { dir, providers } = await setup();
    const reply = await enable(providers, 'openai', false);
    if (reply.type !== 'provider.enable.result') throw new Error(JSON.stringify(reply));
    expect(reply.payload.provider).toMatchObject({ providerId: 'openai', enabled: false });

    const reopened = await openService(dir);
    expect((await rosterById(reopened)).get('openai')?.enabled).toBe(false);
  });

  test('enabling a seeded built-in again persists the true value', async () => {
    const { dir, providers } = await setup();
    await enable(providers, 'openai', false);
    const restored = await enabledRecord(providers, 'openai');
    expect(restored.enabled).toBe(true);

    const reopened = await openService(dir);
    expect((await rosterById(reopened)).get('openai')?.enabled).toBe(true);
  });

  test('an id that is neither a seeded built-in nor a custom record returns unknown_provider and writes nothing', async () => {
    const { dir, providers } = await setup();
    const before = [...(await rosterById(providers)).keys()].sort();

    const reply = await enable(providers, 'custom:ghost', false);
    expect(reply.type).toBe('error');
    if (reply.type !== 'error') throw new Error(JSON.stringify(reply));
    expect(reply.payload.code).toBe('unknown_provider');

    const reopened = await openService(dir);
    const after = [...(await rosterById(reopened)).keys()].sort();
    expect(after).toEqual(before);
    expect(after).not.toContain('custom:ghost');
  });

  test('enabling and disabling a custom endpoint persists both ways', async () => {
    const { dir, providers } = await setup();
    const created = await providers.handleCommand(
      pcmd('provider.upsert', { ...direct, models: [{ modelId: 'acme-fast' }] }),
    );
    if (created.type !== 'provider.upsert.result') throw new Error(JSON.stringify(created));
    const id = created.payload.provider.providerId;

    const off = await enable(providers, id, false);
    if (off.type !== 'provider.enable.result') throw new Error(JSON.stringify(off));
    expect(off.payload.provider.enabled).toBe(false);
    expect((await rosterById(await openService(dir))).get(id)?.enabled).toBe(false);

    const on = await enable(providers, id, true);
    if (on.type !== 'provider.enable.result') throw new Error(JSON.stringify(on));
    expect(on.payload.provider.enabled).toBe(true);
    expect((await rosterById(await openService(dir))).get(id)?.enabled).toBe(true);
  });

  test('provider.upsert on a built-in ignores enabled and keeps its identity and base URL', async () => {
    const { providers } = await setup();
    const before = (await rosterById(providers)).get('openrouter');
    if (!before) throw new Error('openrouter missing');

    const reply = await providers.handleCommand(
      pcmd('provider.upsert', {
        ...direct,
        providerId: 'openrouter',
        enabled: !before.enabled,
        baseUrl: 'https://untrusted.example',
      }),
    );
    if (reply.type !== 'provider.upsert.result') throw new Error(JSON.stringify(reply));
    expect(reply.payload.provider).toMatchObject({
      providerId: 'openrouter',
      kind: 'builtin',
      enabled: before.enabled,
      baseUrl: before.baseUrl,
    });

    const rejected = await providers.handleCommand(
      pcmd('provider.upsert', { ...direct, providerId: 'openai', baseUrl: 'https://x.example/v1' }),
    );
    expect(rejected.type).toBe('error');
    if (rejected.type !== 'error') throw new Error(JSON.stringify(rejected));
    expect(rejected.payload.code).toBe('unknown_provider');
  });
});
