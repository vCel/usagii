import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  BUILTIN_HARNESS_MANIFESTS,
  type HarnessSessionConfigEntry,
  type Message,
  PROTOCOL_VERSION,
  type ProviderRecord,
} from '@usagii/shared';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type { AdapterContract, AdapterEvent, TurnInput } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { currentSchemaVersion, runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { PrivateKeyPipeServer } from '../src/ipc/private-key-server';
import type { DiscoveryFetchFn } from '../src/providers/discovery';
import {
  buildEndpointLaunch,
  chatCompletionsUrl,
  defaultModelsEndpoint,
  isBindingSupported,
  newCustomProviderId,
  validateEndpointUrl,
} from '../src/providers/endpoint';
import { ProviderKeyStore } from '../src/providers/key-store';
import {
  type ProviderInboundMessage,
  ProviderRegistryService,
  type ProviderTestFetchFn,
} from '../src/providers/service';
import { DurableChatService, type DurableInboundMessage } from '../src/turns/durable-chat';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const CERT = {
  state: 'available' as const,
  blocker: null,
  verifiedVersion: '9.0.0',
  capabilityTestDate: '2026-11-24',
};
const KEY = 'sk-endpoint-secret-0001';

function manifest(id: string) {
  const found = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === id);
  if (!found) throw new Error(`missing manifest ${id}`);
  return found;
}

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function launchProvider(baseUrl: string, apiStyle: ProviderRecord['apiStyle']) {
  return { providerId: 'custom:acme', displayName: 'Acme', models: [], baseUrl, apiStyle };
}

describe('endpoint helpers', () => {
  test('buildEndpointLaunch maps the verified Claude Code env and nothing else', () => {
    const launch = buildEndpointLaunch(
      manifest('claude-code'),
      launchProvider('https://llm.acme.example/anthropic/', 'anthropic'),
      KEY,
      'claude-sonnet-4-5',
    );
    expect(launch).toEqual({
      env: {
        ANTHROPIC_BASE_URL: 'https://llm.acme.example/anthropic',
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: KEY,
        ANTHROPIC_MODEL: 'claude-sonnet-4-5',
      },
      args: [],
    });
  });

  test('buildEndpointLaunch maps Codex via OPENAI_API_KEY plus openai_base_url in CODEX_CONFIG', () => {
    const launch = buildEndpointLaunch(
      manifest('codex'),
      launchProvider('https://llm.acme.example/v1', 'openai'),
      KEY,
      'gpt-x',
    );
    // codex-acp ignores `-c` at ACP startup; it reads the session config from CODEX_CONFIG.
    expect(launch?.env).toEqual({
      OPENAI_API_KEY: KEY,
      CODEX_CONFIG: JSON.stringify({ openai_base_url: 'https://llm.acme.example/v1' }),
    });
    expect(launch?.args).toEqual([]);
  });

  test('OpenCode config selects a qualified model and keeps the key in a separate process env variable', () => {
    const launch = buildEndpointLaunch(
      manifest('opencode'),
      {
        providerId: 'custom:acme',
        displayName: 'Acme',
        baseUrl: 'https://llm.acme.example/v1/',
        apiStyle: 'openai',
        models: [{ modelId: 'vendor/model', displayName: 'Model' }, { modelId: 'other' }],
      },
      KEY,
      'vendor/model',
      'medium',
    );
    expect(launch?.args).toEqual([]);
    expect(launch?.env.USAGII_ENDPOINT_API_KEY).toBe(KEY);
    const content = launch?.env.OPENCODE_CONFIG_CONTENT ?? '';
    expect(content).not.toContain(KEY);
    expect(JSON.parse(content)).toEqual({
      model: 'usagii-custom-acme/vendor/model',
      providers: {
        'usagii-custom-acme': {
          name: 'Acme',
          env: ['USAGII_ENDPOINT_API_KEY'],
          package: '@opencode/ai/providers/openai-compatible',
          settings: {
            baseURL: 'https://llm.acme.example/v1',
            apiKey: '{env:USAGII_ENDPOINT_API_KEY}',
          },
          models: {
            'vendor/model': { name: 'Model', settings: { reasoningEffort: 'medium' } },
            other: { name: 'other' },
          },
        },
      },
    });
  });

  test('buildEndpointLaunch refuses harnesses without a mapping or with a style mismatch', () => {
    expect(
      buildEndpointLaunch(
        manifest('gemini-cli'),
        launchProvider('https://x.example', 'openai'),
        KEY,
        'm',
      ),
    ).toBeNull();
    expect(
      buildEndpointLaunch(
        manifest('claude-code'),
        launchProvider('https://x.example', 'openai'),
        KEY,
        'm',
      ),
    ).toBeNull();
    // Keyless (loopback) endpoints add no credential variable.
    expect(
      buildEndpointLaunch(
        manifest('codex'),
        launchProvider('http://127.0.0.1:8000/v1', 'openai'),
        undefined,
        'm',
      )?.env,
    ).toEqual({ CODEX_CONFIG: JSON.stringify({ openai_base_url: 'http://127.0.0.1:8000/v1' }) });
  });

  test('binding rules: direct is rejected and harnesses need a declared mapping', () => {
    const manifests = BUILTIN_HARNESS_MANIFESTS;
    expect(isBindingSupported(manifests, 'openai', 'direct')).toBe(false);
    expect(isBindingSupported(manifests, 'anthropic', 'direct')).toBe(false);
    expect(isBindingSupported(manifests, 'anthropic', 'claude-code')).toBe(true);
    expect(isBindingSupported(manifests, 'openai', 'claude-code')).toBe(false);
    expect(isBindingSupported(manifests, 'openai', 'codex')).toBe(true);
    expect(isBindingSupported(manifests, 'openai', 'opencode')).toBe(true);
    expect(isBindingSupported(manifests, 'anthropic', 'opencode')).toBe(true);
    expect(isBindingSupported(manifests, 'openai', 'does-not-exist')).toBe(false);
  });

  test('url validation allows https and loopback http only, without credentials', () => {
    expect(validateEndpointUrl('https://llm.acme.example/v1')).toBeNull();
    expect(validateEndpointUrl('http://127.0.0.1:8000')).toBeNull();
    expect(validateEndpointUrl('http://localhost:11434/v1')).toBeNull();
    expect(validateEndpointUrl('http://llm.acme.example')).toBe('https_required');
    expect(validateEndpointUrl('ftp://llm.acme.example')).toBe('invalid_endpoint');
    expect(validateEndpointUrl('https://user:pw@llm.acme.example')).toBe('invalid_endpoint');
    expect(validateEndpointUrl('https://llm.acme.example/v1?key=abc')).toBe('invalid_endpoint');
    expect(validateEndpointUrl('not a url')).toBe('invalid_endpoint');
  });

  test('chat-completions url, models endpoint and generated ids', () => {
    expect(chatCompletionsUrl('https://api.x.ai/v1')).toBe('https://api.x.ai/v1/chat/completions');
    expect(chatCompletionsUrl('https://llm.acme.example')).toBe(
      'https://llm.acme.example/v1/chat/completions',
    );
    expect(chatCompletionsUrl('https://h.example/openai/v1/')).toBe(
      'https://h.example/openai/v1/chat/completions',
    );
    expect(chatCompletionsUrl('https://h.example/v1/chat/completions')).toBe(
      'https://h.example/v1/chat/completions',
    );
    expect(defaultModelsEndpoint('https://h.example')).toBe('/v1/models');
    expect(defaultModelsEndpoint('https://h.example/openai/v1')).toBe('/openai/v1/models');
    expect(newCustomProviderId('Acme Claude!', new Set())).toBe('custom:acme-claude');
    expect(newCustomProviderId('Acme Claude', new Set(['custom:acme-claude']))).toBe(
      'custom:acme-claude-2',
    );
    expect(newCustomProviderId('???', new Set())).toBe('custom:endpoint');
  });
});

describe('ProviderKeyStore and the private provider-key frame', () => {
  test('keeps keys per provider and zeroes replaced and removed copies', () => {
    const store = new ProviderKeyStore();
    const first = bytes('first-key');
    expect(store.set('custom:a', first)).toBe(true);
    first.fill(0); // the store keeps its own copy
    expect(store.get('custom:a')).toBe('first-key');
    expect(store.set('custom:b', bytes('b-key'))).toBe(true);
    expect(store.set('custom:a', bytes('second'))).toBe(true);
    expect(store.get('custom:a')).toBe('second');
    expect(store.get('custom:b')).toBe('b-key');
    expect(store.has('custom:c')).toBe(false);
    expect(store.remove('custom:a')).toBe(true);
    expect(store.remove('custom:a')).toBe(false);
    expect(store.has('custom:b')).toBe(true);
    expect(store.set('', bytes('x'))).toBe(false);
    expect(store.set('custom:z', new Uint8Array(0))).toBe(false);
    store.clear();
    expect(store.has('custom:b')).toBe(false);
  });

  function frame(op: number, id: string, key: string): Buffer {
    const idBytes = Buffer.from(id);
    const keyBytes = Buffer.from(key);
    return Buffer.concat([
      Buffer.from([2, op, idBytes.length]),
      idBytes,
      Buffer.from([keyBytes.length & 0xff, keyBytes.length >> 8]),
      keyBytes,
    ]);
  }

  async function exchange(pipe: string, payload: Buffer): Promise<number> {
    return new Promise((resolveStatus, reject) => {
      const socket = net.connect(`${pipe}-private-v1`);
      socket.once('error', reject);
      socket.once('data', (chunk) => {
        resolveStatus(Buffer.from(chunk)[0] ?? 255);
        socket.destroy();
      });
      socket.write(payload);
    });
  }

  test('the private pipe installs and removes provider keys and still accepts the v1 frame', async () => {
    const store = new ProviderKeyStore();
    const staged: Array<{ ref: string; value: string }> = [];
    const pipe = `\\\\.\\pipe\\usagii-ce-${randomUUID()}`;
    const server = new PrivateKeyPipeServer({
      pipeName: pipe,
      onKey: (b) => store.set('openrouter', b),
      onProviderKey: (f) => {
        if (f.op === 'stage-genui' && f.key) {
          staged.push({ ref: f.providerId, value: new TextDecoder().decode(f.key) });
          return true;
        }
        if (f.op === 'set' && f.key) return store.set(f.providerId, f.key);
        store.remove(f.providerId);
        return true;
      },
    });
    await server.listen();
    try {
      expect(await exchange(pipe, frame(1, 'custom:acme', KEY))).toBe(0);
      expect(store.get('custom:acme')).toBe(KEY);
      // Replace, then remove (remove carries an empty key).
      expect(await exchange(pipe, frame(1, 'custom:acme', 'sk-second'))).toBe(0);
      expect(store.get('custom:acme')).toBe('sk-second');
      expect(await exchange(pipe, frame(2, 'custom:acme', ''))).toBe(0);
      expect(store.has('custom:acme')).toBe(false);
      // Legacy v1 frame installs the OpenRouter key.
      const v1 = Buffer.concat([Buffer.from([1, 6, 0]), Buffer.from('sk-or-')]);
      expect(await exchange(pipe, v1)).toBe(0);
      expect(store.get('openrouter')).toBe('sk-or-');
      const ref = 'genui:0123456789abcdef0123456789abcdef';
      expect(await exchange(pipe, frame(3, ref, KEY))).toBe(0);
      expect(staged).toEqual([{ ref, value: KEY }]);
      expect(store.has(ref)).toBe(false);
      // Invalid provider ID, invalid GenUI reference, unknown op, or invalid key data.
      expect(await exchange(pipe, frame(1, 'Bad Id', KEY))).toBe(1);
      expect(await exchange(pipe, frame(3, 'custom:acme', KEY))).toBe(1);
      expect(await exchange(pipe, frame(4, ref, KEY))).toBe(1);
      expect(await exchange(pipe, frame(1, 'custom:acme', 'has space'))).toBe(1);
      expect(await exchange(pipe, frame(2, 'custom:acme', 'k'))).toBe(1);
      expect(store.has('custom:acme')).toBe(false);
    } finally {
      await server.close();
    }
  });
});

describe('custom endpoint registry, turns, retry and launch env', () => {
  const dirs: string[] = [];
  const workers: SqliteWorkerClient[] = [];

  afterEach(async () => {
    while (workers.length > 0) await workers.pop()?.close();
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  interface Captured {
    readonly threadId: string;
    readonly harnessId: string;
    readonly args: readonly string[];
    readonly sessionConfig: readonly HarnessSessionConfigEntry[];
    readonly endpointEnv: Readonly<Record<string, string>> | undefined;
  }

  class DoneAdapter implements AdapterContract {
    async probe() {
      return {
        routeKind: 'officialBinary' as const,
        observableTurnEnd: true,
        toolIntents: false,
        enforceableReadOnly: false,
        modelSelection: true,
        systemPrefixControl: false,
        images: false,
        usage: false,
        nativeApprovals: false,
      };
    }
    start(_turn: TurnInput): AsyncIterable<AdapterEvent> {
      return (async function* () {
        yield { kind: 'text', text: 'ok', tokenIndex: 0 } as AdapterEvent;
        yield { kind: 'done', reason: 'completed' } as AdapterEvent;
      })();
    }
    async requestStop() {
      return { stopped: true, reason: 'requested' as const };
    }
    async settle() {
      return {
        outcome: 'completed' as const,
        observedEffects: [],
        usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' as const },
      };
    }
  }

  interface Fetched {
    readonly url: string;
    readonly body: Record<string, unknown>;
    readonly headers: Record<string, string>;
  }

  async function setup(testFetch?: ProviderTestFetchFn, fetchFn?: DiscoveryFetchFn) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-custom-endpoints-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const registry = new HarnessRegistry();
    registry.setCertification('claude-code', CERT, 'C:\\Tools\\claude.exe');
    registry.setCertification('codex', CERT, 'C:\\Tools\\codex.exe');
    registry.setCertification('opencode', CERT, 'C:\\Tools\\opencode.exe');
    const keyStore = new ProviderKeyStore();
    const fetched: Fetched[] = [];
    const launches: Captured[] = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-ce',
      profileId: 'profile-ce',
      flushIntervalMs: 20,
      registry,
      approvalMode: 'allow',
      defaultWorktreeRoot: dir,
      keyStore,
      fetchImpl: async (url, init) => {
        fetched.push({
          url,
          body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
          headers: (init?.headers ?? {}) as Record<string, string>,
        });
        return { ok: false, status: 500 };
      },
      acpAdapterFactory: (input) => {
        launches.push({
          threadId: input.threadId,
          harnessId: input.launch.manifest.harnessId,
          args: input.launch.args,
          sessionConfig: input.launch.sessionConfig ?? [],
          endpointEnv: input.endpointEnv,
        });
        return new DoneAdapter();
      },
    });
    const providers = new ProviderRegistryService({
      worker,
      registry,
      keyStore,
      testFetch,
      fetchFn,
    });
    const created = await chat.handleCommand(cmd('thread.create', { title: 'Endpoints' }));
    if (created.type !== 'thread.accepted') throw new Error('thread');
    return {
      chat,
      providers,
      keyStore,
      worker,
      fetched,
      launches,
      threadId: created.payload.threadId,
    };
  }

  function cmd(type: string, payload: Record<string, unknown>): DurableInboundMessage {
    return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
  }

  function pcmd(type: string, payload: Record<string, unknown>): ProviderInboundMessage {
    return {
      v: PROTOCOL_VERSION,
      id: randomUUID(),
      type,
      payload,
    } as unknown as ProviderInboundMessage;
  }

  async function upsert(
    providers: ProviderRegistryService,
    payload: Record<string, unknown>,
  ): Promise<ProviderRecord> {
    const reply = await providers.handleCommand(pcmd('provider.upsert', payload));
    if (reply.type !== 'provider.upsert.result') throw new Error(JSON.stringify(reply));
    return reply.payload.provider;
  }

  async function errorCode(reply: Message | Promise<Message>): Promise<string> {
    const msg = await reply;
    if (msg.type !== 'error') throw new Error(`expected error, got ${msg.type}`);
    return msg.payload.code;
  }

  async function waitIdle(chat: DurableChatService): Promise<void> {
    const internals = chat as unknown as { activeTurns: Map<string, unknown> };
    const start = Date.now();
    while (internals.activeTurns.size > 0) {
      if (Date.now() - start > 5_000) throw new Error('waitIdle timed out');
      await Bun.sleep(10);
    }
  }

  async function startedAgent(chat: DurableChatService, threadId: string, turnId: string) {
    const snap = (await chat.handleCommand(
      cmd('thread.open', { threadId, afterSeq: null, limit: 16 }),
    )) as unknown as {
      payload: { rows: Array<{ turnId: string | null; kind: string; payloadJson: string }> };
    };
    const row = snap.payload.rows.find((r) => r.turnId === turnId && r.kind === 'turn.started');
    return (JSON.parse(row?.payloadJson ?? '{}') as { agent?: Record<string, unknown> }).agent;
  }

  const direct = {
    displayName: 'Acme OpenAI',
    apiStyle: 'openai',
    useWith: 'opencode',
    baseUrl: 'https://llm.acme.example/v1',
    models: [{ modelId: 'acme-fast' }, { modelId: 'acme-big', displayName: 'Acme Big' }],
  } as const;

  test('OpenRouter persists its binding and editable models, and discovers through the fixed URL', async () => {
    const { providers, keyStore, chat, threadId, launches } = await setup(
      undefined,
      async (url, init) => {
        expect(url).toBe('https://openrouter.ai/api/v1/models');
        expect(init.headers.Authorization).toBe(`Bearer ${KEY}`);
        return {
          ok: true,
          status: 200,
          bodyText: async () =>
            JSON.stringify({
              data: [
                {
                  id: 'vendor/discovered',
                  name: 'Discovered',
                  supported_parameters: ['reasoning'],
                },
              ],
            }),
        };
      },
    );
    keyStore.set('openrouter', bytes(KEY));
    const updated = await upsert(providers, {
      ...direct,
      providerId: 'openrouter',
      displayName: 'not a rename',
      apiStyle: 'anthropic',
      useWith: 'opencode',
      baseUrl: 'https://untrusted.example',
      modelsEndpoint: '/untrusted',
      models: [{ modelId: 'vendor/manual' }],
    });
    expect(updated).toMatchObject({
      kind: 'builtin',
      displayName: 'OpenRouter',
      apiStyle: 'anthropic',
      useWith: 'opencode',
      baseUrl: 'https://openrouter.ai/api',
      modelsEndpoint: '/api/v1/models',
      hasKey: true,
    });
    const discovery = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: 'openrouter' }),
    );
    if (discovery.type !== 'provider.models.fetch.result') throw new Error('discovery');
    expect(discovery.payload.diff.ok).toBe(true);
    expect(
      discovery.payload.models.find((model) => model.modelId === 'vendor/discovered')?.capabilities
        .reasoningEffort,
    ).toBe('supported');
    const roster = await providers.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('roster');
    expect(roster.payload.providers.find((p) => p.providerId === 'openrouter')?.models).toEqual([
      { modelId: 'vendor/manual' },
      { modelId: 'vendor/discovered', displayName: 'Discovered' },
    ]);
    const reply = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'opencode',
        providerId: 'openrouter',
        modelId: 'vendor/discovered',
        effort: 'high',
      }),
    );
    expect(reply.type).toBe('thread.accepted');
    await waitIdle(chat);
    const env = launches[0]?.endpointEnv;
    expect(JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? '')).toMatchObject({
      model: 'usagii-openrouter/vendor/discovered',
      providers: {
        'usagii-openrouter': {
          package: '@opencode/ai/providers/anthropic-compatible',
          settings: { baseURL: 'https://openrouter.ai/api/v1' },
          headers: { Authorization: 'Bearer {env:USAGII_ENDPOINT_API_KEY}' },
        },
      },
    });
    expect(env?.USAGII_ENDPOINT_API_KEY).toBe(KEY);
    expect(env?.OPENCODE_CONFIG_CONTENT).not.toContain('reasoningEffort');
    expect(JSON.stringify(roster)).not.toContain(KEY);
  });

  test('upsert derives id/access mode, validates the binding and reports hasKey from memory', async () => {
    const { providers, keyStore } = await setup();
    const created = await upsert(providers, direct);
    expect(created.providerId).toBe('custom:acme-openai');
    expect(created.kind).toBe('custom');
    expect(created.accessMode).toBe('api_key');
    expect(created.compatibility).toBe('openai-compatible');
    expect(created.modelsEndpoint).toBe('/v1/models');
    expect(created.models.map((m) => m.modelId)).toEqual(['acme-fast', 'acme-big']);
    expect(created.hasKey).toBe(false);

    keyStore.set(created.providerId, bytes(KEY));
    const roster = await providers.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('roster');
    const listed = roster.payload.providers.find((p) => p.providerId === created.providerId);
    expect(listed?.hasKey).toBe(true);
    expect(JSON.stringify(roster.payload)).not.toContain(KEY);
    expect(roster.payload.providers.find((p) => p.providerId === 'openrouter')?.hasKey).toBe(false);

    // Update in place (same id), move it to Codex, which accepts OpenAI style.
    const moved = await upsert(providers, {
      ...direct,
      providerId: created.providerId,
      useWith: 'codex',
    });
    expect(moved.providerId).toBe(created.providerId);
    expect(moved.useWith).toBe('codex');
    expect(moved.hasKey).toBe(true);

    // Loopback http becomes a keyless-capable local endpoint.
    const local = await upsert(providers, {
      ...direct,
      displayName: 'Local vLLM',
      baseUrl: 'http://127.0.0.1:8000',
    });
    expect(local.accessMode).toBe('local');
  });

  test('upsert rejects insecure urls and unsupported bindings with fixed codes', async () => {
    const { providers } = await setup();
    const code = async (payload: Record<string, unknown>) =>
      errorCode(providers.handleCommand(pcmd('provider.upsert', payload)));
    expect(await code({ ...direct, baseUrl: 'http://llm.acme.example/v1' })).toBe('https_required');
    expect(await code({ ...direct, useWith: 'direct' })).toBe('unsupported_binding');
    expect(await code({ ...direct, apiStyle: 'anthropic', useWith: 'codex' })).toBe(
      'unsupported_binding',
    );
    expect(await code({ ...direct, useWith: 'gemini-cli' })).toBe('unsupported_binding');
    expect(await code({ ...direct, useWith: 'claude-code' })).toBe('unsupported_binding');
    expect(
      await code({ ...direct, providerId: 'custom:ghost-a', baseUrl: 'ftp://x.example' }),
    ).toBe('invalid_endpoint');
  });

  test('direct/openrouter route turns are rejected with harness_unavailable (a real harness is required)', async () => {
    const { chat, providers, keyStore, fetched, threadId } = await setup();
    const ep = await upsert(providers, direct);
    keyStore.set(ep.providerId, bytes(KEY));
    keyStore.set('openrouter', bytes('sk-or-builtin'));

    expect(
      await errorCode(
        chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'hello',
            presetId: 'builder',
            route: 'openrouter',
            modelId: 'acme-big',
            providerId: ep.providerId,
            effort: 'xhigh',
          }),
        ),
      ),
    ).toBe('harness_unavailable');

    expect(
      await errorCode(
        chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'hello',
            presetId: 'builder',
            route: 'openrouter',
            modelId: 'anthropic/claude-sonnet-4.5',
            providerId: 'openrouter',
            effort: 'default',
          }),
        ),
      ),
    ).toBe('harness_unavailable');
    expect(fetched).toHaveLength(0);
  });

  test('sends fail closed without a key, for stale ids, disabled endpoints and wrong bindings', async () => {
    const { chat, providers, keyStore, threadId, launches } = await setup();
    const ep = await upsert(providers, direct);
    const send = (payload: Record<string, unknown>) =>
      chat.handleCommand(
        cmd('thread.send', { threadId, prompt: 'x', presetId: 'builder', ...payload }),
      );

    expect(
      await errorCode(
        send({
          route: 'acp',
          harnessId: 'opencode',
          modelId: 'acme-fast',
          providerId: ep.providerId,
        }),
      ),
    ).toBe('key_required');
    keyStore.set(ep.providerId, bytes(KEY));
    expect(
      await errorCode(send({ route: 'acp', harnessId: 'opencode', providerId: 'custom:nope' })),
    ).toBe('not_found');
    // Bound to opencode, so a codex harness launch must not borrow it.
    expect(
      await errorCode(
        send({ route: 'acp', harnessId: 'codex', modelId: 'acme-fast', providerId: ep.providerId }),
      ),
    ).toBe('not_found');
    expect(await errorCode(send({ route: 'fake', providerId: ep.providerId }))).toBe('not_found');

    await upsert(providers, { ...direct, providerId: ep.providerId, enabled: false });
    expect(
      await errorCode(send({ route: 'acp', harnessId: 'opencode', providerId: ep.providerId })),
    ).toBe('not_found');
    expect(launches).toHaveLength(0);
  });

  test('an anthropic endpoint bound to Claude Code launches with the endpoint env for that turn only', async () => {
    const { chat, providers, keyStore, launches, threadId } = await setup();
    const ep = await upsert(providers, {
      displayName: 'Acme Claude',
      apiStyle: 'anthropic',
      useWith: 'claude-code',
      baseUrl: 'https://llm.acme.example/anthropic',
      models: [{ modelId: 'claude-sonnet-4-5' }],
    });
    keyStore.set(ep.providerId, bytes(KEY));

    const first = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'claude-sonnet-4-5',
        providerId: ep.providerId,
      }),
    );
    if (first.type !== 'thread.accepted') throw new Error(JSON.stringify(first));
    await waitIdle(chat);
    expect(launches[0]?.harnessId).toBe('claude-code');
    expect(launches[0]?.endpointEnv).toEqual({
      ANTHROPIC_BASE_URL: 'https://llm.acme.example/anthropic',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_AUTH_TOKEN: KEY,
      ANTHROPIC_MODEL: 'claude-sonnet-4-5',
    });
    // claude-agent-acp takes the model as an ACP session config option, not `--model`.
    expect(launches[0]?.sessionConfig).toContainEqual({
      configId: 'model',
      value: 'claude-sonnet-4-5',
    });
    expect(launches[0]?.args.join(' ')).not.toContain(KEY);
    const agent = await startedAgent(chat, threadId, first.payload.turnId ?? '');
    expect(agent?.providerId).toBe(ep.providerId);
    expect(JSON.stringify(agent)).not.toContain(KEY);

    // The next turn without an endpoint starts clean.
    await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'again',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'sonnet',
      }),
    );
    await waitIdle(chat);
    expect(launches[1]?.endpointEnv).toBeUndefined();

    // Removing the key stops further launches through the endpoint.
    keyStore.remove(ep.providerId);
    const blocked = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'no key',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        providerId: ep.providerId,
      }),
    );
    expect(await errorCode(blocked)).toBe('key_required');
    expect(launches).toHaveLength(2);
  });

  test('harness.list exposes which api styles each harness accepts', async () => {
    const { chat } = await setup();
    const reply = await chat.handleCommand(cmd('harness.list', {}));
    if (reply.type !== 'harness.list.result') throw new Error('list');
    const styles = (id: string) =>
      reply.payload.harnesses.find((h) => h.harnessId === id)?.customEndpointStyles;
    expect(styles('claude-code')).toEqual(['anthropic']);
    expect(styles('codex')).toEqual(['openai']);
    expect(styles('opencode')).toEqual(['openai', 'anthropic']);
  });

  test('provider.test sends a minimal request, maps failures and never echoes the key', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    let next: () => Promise<{ ok: boolean; status: number }> = async () => ({
      ok: true,
      status: 200,
    });
    const { providers, keyStore } = await setup(async (url, init) => {
      calls.push({ url, headers: { ...init.headers }, body: init.body });
      return next();
    });
    const ep = await upsert(providers, direct);
    const run = async (id: string, modelId?: string) => {
      const reply = await providers.handleCommand(
        pcmd('provider.test', modelId ? { providerId: id, modelId } : { providerId: id }),
      );
      if (reply.type !== 'provider.test.result') throw new Error(JSON.stringify(reply));
      return reply.payload;
    };

    const noKey = await run(ep.providerId);
    expect(noKey).toMatchObject({ ok: false, errorCode: 'key_required' });
    expect(calls).toHaveLength(0);

    keyStore.set(ep.providerId, bytes(KEY));
    const ok = await run(ep.providerId);
    expect(ok).toMatchObject({ ok: true, errorCode: null });
    expect(calls[0]?.url).toBe('https://llm.acme.example/v1/chat/completions');
    expect(calls[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(calls[0]?.body ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({ model: 'acme-fast', max_tokens: 1, stream: false });

    const failures: Array<[number, string]> = [
      [401, 'unauthorized'],
      [404, 'not_found'],
      [429, 'rate_limited'],
      [503, 'server_error'],
      [400, 'failed'],
    ];
    for (const [status, code] of failures) {
      next = async () => ({ ok: false, status });
      const res = await run(ep.providerId, 'acme-big');
      expect(res).toMatchObject({ ok: false, errorCode: code });
      expect(JSON.stringify(res)).not.toContain(KEY);
    }
    next = async () => {
      throw new DOMException('aborted', 'AbortError');
    };
    expect((await run(ep.providerId)).errorCode).toBe('timeout');
    next = async () => {
      throw new Error(`connect ECONNREFUSED while sending ${KEY}`);
    };
    const network = await run(ep.providerId);
    expect(network.errorCode).toBe('network');
    expect(JSON.stringify(network)).not.toContain(KEY);

    expect((await run('custom:missing')).errorCode).toBe('unknown_provider');
    expect((await run('openai')).errorCode).toBe('key_required');
    expect((await run('bedrock')).errorCode).toBe('unsupported');
    expect((await run('claude-subscription')).errorCode).toBe('unsupported');
  });

  test('provider.test probes built-in API and local providers against their actual vendor APIs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-builtin-test-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const keyStore = new ProviderKeyStore();
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const providers = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore,
      fetchFn: async (url, init) => {
        calls.push({ url, headers: { ...init.headers } });
        return { ok: true, status: 200, bodyText: async () => '{"data":[]}' };
      },
    });

    keyStore.set('anthropic', bytes('sk-ant-test'));
    keyStore.set('google', bytes('AIza-test'));
    keyStore.set('groq', bytes('gsk-test'));

    for (const id of ['anthropic', 'google', 'groq', 'ollama']) {
      const reply = await providers.handleCommand(pcmd('provider.test', { providerId: id }));
      if (reply.type !== 'provider.test.result') throw new Error(JSON.stringify(reply));
      expect(reply.payload.ok).toBe(true);
    }

    expect(calls.map((c) => c.url)).toEqual([
      'https://api.anthropic.com/v1/models',
      'https://generativelanguage.googleapis.com/v1beta/models',
      'https://api.groq.com/openai/v1/models',
      'http://127.0.0.1:11434/api/tags',
    ]);
    expect(calls[0]?.headers['x-api-key']).toBe('sk-ant-test');
    expect(calls[1]?.headers['x-goog-api-key']).toBe('AIza-test');
    expect(calls[2]?.headers.Authorization).toBe('Bearer gsk-test');
    expect(calls[3]?.headers.Authorization).toBeUndefined();
  });

  test('provider.test speaks Anthropic Messages for anthropic-style endpoints', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const { providers, keyStore } = await setup(async (url, init) => {
      calls.push({ url, headers: { ...init.headers }, body: init.body });
      return { ok: true, status: 200 };
    });
    const ep = await upsert(providers, {
      displayName: 'Acme Claude',
      apiStyle: 'anthropic',
      useWith: 'claude-code',
      baseUrl: 'https://llm.acme.example/anthropic',
      models: [{ modelId: 'claude-sonnet-4-5' }],
    });
    keyStore.set(ep.providerId, bytes(KEY));
    const reply = await providers.handleCommand(
      pcmd('provider.test', { providerId: ep.providerId }),
    );
    if (reply.type !== 'provider.test.result') throw new Error('test');
    expect(reply.payload.ok).toBe(true);
    expect(calls[0]?.url).toBe('https://llm.acme.example/anthropic/v1/messages');
    expect(calls[0]?.headers['x-api-key']).toBe(KEY);
    expect(calls[0]?.headers['anthropic-version']).toBe('2023-06-01');
    expect(JSON.parse(calls[0]?.body ?? '{}')).toMatchObject({
      model: 'claude-sonnet-4-5',
      max_tokens: 1,
    });
  });

  test('deleting an endpoint drops its key', async () => {
    const { providers, keyStore } = await setup();
    const ep = await upsert(providers, direct);
    keyStore.set(ep.providerId, bytes(KEY));
    const reply = await providers.handleCommand(
      pcmd('provider.delete', { providerId: ep.providerId }),
    );
    expect(reply.type).toBe('provider.delete.result');
    expect(keyStore.has(ep.providerId)).toBe(false);
  });

  test('a harness-bound endpoint key can be set, survives rebinding, clears, and is never persisted', async () => {
    const { chat, providers, worker, threadId, launches } = await setup();
    const ep = await upsert(providers, direct);
    expect(ep.useWith).toBe('opencode');
    const hasKey = async (svc: ProviderRegistryService) => {
      const roster = await svc.handleCommand(pcmd('provider.roster.get', {}));
      if (roster.type !== 'provider.roster') throw new Error('roster');
      return roster.payload.providers.find((p) => p.providerId === ep.providerId)?.hasKey;
    };

    // Set through the same entry point the private provider-key frame uses.
    expect(chat.installProviderKey(ep.providerId, bytes(KEY))).toBe(true);
    expect(chat.hasProviderKey(ep.providerId)).toBe(true);
    expect(await hasKey(providers)).toBe(true);

    // Rebinding to another real harness keeps the key and launches with it.
    const rebound = await providers.handleCommand(
      pcmd('provider.bindings.set', { providerId: ep.providerId, useWiths: ['codex'] }),
    );
    if (rebound.type !== 'provider.bindings.set.result') throw new Error(JSON.stringify(rebound));
    expect(rebound.payload.provider.useWith).toBe('codex');
    expect(rebound.payload.provider.hasKey).toBe(true);
    const sent = await chat.handleCommand(
      cmd('thread.send', {
        threadId,
        prompt: 'go',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'codex',
        modelId: 'acme-fast',
        providerId: ep.providerId,
      }),
    );
    if (sent.type !== 'thread.accepted') throw new Error(JSON.stringify(sent));
    await waitIdle(chat);
    expect(launches[0]?.harnessId).toBe('codex');
    expect(launches[0]?.endpointEnv?.OPENAI_API_KEY).toBe(KEY);

    // Clearing removes it everywhere and fails the next endpoint send closed.
    expect(chat.removeProviderKey(ep.providerId)).toBe(true);
    expect(await hasKey(providers)).toBe(false);
    expect(
      await errorCode(
        chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'again',
            presetId: 'builder',
            route: 'acp',
            harnessId: 'codex',
            providerId: ep.providerId,
          }),
        ),
      ),
    ).toBe('key_required');

    // Memory only: a key set now is not visible to a fresh key store over the same database.
    chat.installProviderKey(ep.providerId, bytes(KEY));
    const reopened = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore: new ProviderKeyStore(),
    });
    expect(await hasKey(reopened)).toBe(false);
    chat.clearAllKeys();
  });

  test('model discovery on a custom endpoint merges ids into its record and keeps manual ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-custom-endpoints-fetch-'));
    dirs.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    workers.push(worker);
    const keyStore = new ProviderKeyStore();
    const providers = new ProviderRegistryService({
      worker,
      registry: new HarnessRegistry(),
      keyStore,
      fetchFn: async () => ({
        ok: true,
        status: 200,
        bodyText: async () =>
          JSON.stringify({ data: [{ id: 'acme-fast' }, { id: 'acme-new', name: 'Acme New' }] }),
      }),
    });
    const ep = await upsert(providers, direct);
    keyStore.set(ep.providerId, bytes(KEY));
    const fetchedReply = await providers.handleCommand(
      pcmd('provider.models.fetch', { providerId: ep.providerId }),
    );
    expect(fetchedReply.type).toBe('provider.models.fetch.result');
    const roster = await providers.handleCommand(pcmd('provider.roster.get', {}));
    if (roster.type !== 'provider.roster') throw new Error('roster');
    const after = roster.payload.providers.find((p) => p.providerId === ep.providerId);
    expect(after?.models.map((m) => m.modelId)).toEqual(['acme-fast', 'acme-big', 'acme-new']);
    expect(after?.models.find((m) => m.modelId === 'acme-new')?.displayName).toBe('Acme New');
  });
});

describe('AcpAdapter per-launch endpoint env', () => {
  const tempDirs: string[] = [];
  afterEach(async () => {
    // The mock peer can hold its cwd for a moment after exit on Windows; cleanup is best effort.
    for (const dir of tempDirs.splice(0)) {
      for (let attempt = 0; attempt < 20 && existsSync(dir); attempt++) {
        try {
          rmSync(dir, { recursive: true, force: true });
        } catch {
          await Bun.sleep(100);
        }
      }
    }
  });

  function mockLaunch(): LaunchResolution {
    const registry = new HarnessRegistry();
    registry.upsertCustomHarness({
      harnessId: 'custom:mock',
      displayName: 'Mock ACP',
      command: process.execPath,
      args: ['run', PEER_SCRIPT],
      envAllowlist: ['MOCK_ACP_MODE'],
    });
    registry.setCertification('custom:mock', CERT);
    return registry.resolveLaunchable('custom:mock');
  }

  async function launchEnv(
    baseEnv: Record<string, string>,
    endpointEnv?: Record<string, string>,
  ): Promise<Record<string, string | undefined>> {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-endpoint-env-'));
    tempDirs.push(dir);
    let captured: Record<string, string | undefined> = {};
    const spy = ((
      command: string,
      args: readonly string[],
      options: { env?: NodeJS.ProcessEnv },
    ) => {
      captured = { ...(options.env ?? {}) };
      return spawn(command, [...args], options as never);
    }) as unknown as typeof spawn;
    const approvals = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const adapter = new AcpAdapter({
      launch: mockLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-env',
      approvals,
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'tool_and_plan', ...baseEnv } as Record<
        string,
        string
      >,
      spawnImpl: spy,
      ...(endpointEnv ? { endpointEnv } : {}),
    });
    for await (const ev of adapter.start(
      { turnId: 'turn-env', prompt: 'TRIGGER_TOOL_AND_PLAN', seed: 1 },
      { mode: 'build' },
    )) {
      if (ev.kind === 'approval_requested') approvals.resolveRequest(ev.requestId, 'allow_once');
    }
    await adapter.settle();
    return captured;
  }

  const INHERITED = {
    ANTHROPIC_AUTH_TOKEN: 'inherited-token',
    OPENAI_API_KEY: 'inherited-openai',
    MY_SECRET_THING: 'inherited-secret',
    USAGII_ENDPOINT_API_KEY: 'inherited-endpoint',
  };

  test('applies the overlay to the launched process and keeps the secret blocklist for inherited env', async () => {
    const env = await launchEnv(INHERITED, {
      ANTHROPIC_BASE_URL: 'https://llm.acme.example/anthropic',
      ANTHROPIC_AUTH_TOKEN: KEY,
      ANTHROPIC_MODEL: 'claude-sonnet-4-5',
    });
    expect(env.ANTHROPIC_BASE_URL).toBe('https://llm.acme.example/anthropic');
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe(KEY);
    expect(env.ANTHROPIC_MODEL).toBe('claude-sonnet-4-5');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.MY_SECRET_THING).toBeUndefined();
    expect(env.MOCK_ACP_MODE).toBe('tool_and_plan');
  });

  test('without an overlay nothing secret-named is forwarded, even if the engine env has it', async () => {
    const env = await launchEnv(INHERITED);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.MY_SECRET_THING).toBeUndefined();
    expect(env.USAGII_ENDPOINT_API_KEY).toBeUndefined();
  });

  test('OpenCode gets its endpoint key and config only from the per-launch overlay', async () => {
    const launch = buildEndpointLaunch(
      manifest('opencode'),
      launchProvider('https://llm.acme.example/v1', 'openai'),
      KEY,
      'example/model',
    );
    const env = await launchEnv(INHERITED, launch?.env);
    expect(env.USAGII_ENDPOINT_API_KEY).toBe(KEY);
    expect(env.OPENCODE_CONFIG_CONTENT).toContain('usagii-custom-acme/example/model');
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain(KEY);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.MY_SECRET_THING).toBeUndefined();
  });
});

describe('migration 0013 custom endpoints', () => {
  test('existing provider rows get openai/direct/no models and the migration rolls back', () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS.slice(0, 12));
    db.query(
      `INSERT INTO provider_config (
         provider_id, display_name, kind, compatibility, base_url, models_endpoint,
         access_mode, account_alias, enabled, available, unavailable_reason, updated_at
       ) VALUES ('custom:old', 'Old', 'custom', 'openai-compatible', 'http://127.0.0.1:1', '/v1/models', 'local', 'Old', 1, 1, NULL, 1)`,
    ).run();
    expect(currentSchemaVersion(db)).toBe(12);

    expect(runMigrations(db, MIGRATIONS.slice(0, 13))).toEqual([13]);
    const row = db
      .query<{ api_style: string; use_with: string; models_json: string }, []>(
        "SELECT api_style, use_with, models_json FROM provider_config WHERE provider_id = 'custom:old'",
      )
      .get();
    expect(row).toEqual({ api_style: 'openai', use_with: 'direct', models_json: '[]' });

    const v13 = MIGRATIONS[12];
    v13?.down(db);
    const cols = db
      .query<{ name: string }, []>("SELECT name FROM pragma_table_info('provider_config')")
      .all()
      .map((c) => c.name);
    expect(cols).not.toContain('api_style');
    expect(cols).not.toContain('use_with');
    expect(cols).not.toContain('models_json');
    db.close();
  });
});
