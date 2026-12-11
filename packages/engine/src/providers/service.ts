import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  allowedHarnessesForSubscription,
  type CustomProviderUpsert,
  type EndpointModel,
  endpointModelSchema,
  type HarnessManifest,
  type HarnessRosterEntry,
  type Message,
  type ModelRouteRecord,
  OPENROUTER_BASE_URLS,
  OPENROUTER_MODELS_ENDPOINT,
  PROTOCOL_VERSION,
  type ProviderRecord,
  type ProviderTestResult,
} from '@usagii/shared';
import {
  type ProbeHarnessesOptions,
  type ProbeOutcome,
  probeInstalledHarnesses,
} from '../acp/probe';
import type { HarnessRegistry } from '../acp/registry';
import { OPENROUTER_MODEL } from '../adapters/openrouter/adapter';
import type { LocalCache } from '../cache/local-cache';
import { DbError } from '../db/errors';
import type { StoredHarnessCertificationRow } from '../db/provider-store';
import type { SqliteWorkerClient } from '../db/worker-client';
import {
  buildDiscoveryHeaders,
  type DiscoveryFetchFn,
  fetchProviderModels,
  validateProviderEndpoint,
} from './discovery';
import {
  anthropicMessagesUrl,
  chatCompletionsUrl,
  defaultModelsEndpoint,
  isBindingSupported,
  isLocalEndpoint,
  newCustomProviderId,
  validateEndpointUrl,
} from './endpoint';
import { OPENROUTER_PROVIDER_ID, type ProviderKeyStore } from './key-store';

export type ProviderInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'provider.roster.get'
      | 'provider.upsert'
      | 'provider.enable'
      | 'provider.bindings.set'
      | 'provider.delete'
      | 'provider.models.fetch'
      | 'provider.models.probe'
      | 'provider.model.add'
      | 'provider.model.remove'
      | 'provider.model.update'
      | 'provider.test'
      | 'harness.probe';
  }
>;

export const PROVIDER_INBOUND_TYPES = new Set<string>([
  'provider.roster.get',
  'provider.upsert',
  'provider.enable',
  'provider.bindings.set',
  'provider.delete',
  'provider.models.fetch',
  'provider.models.probe',
  'provider.model.add',
  'provider.model.remove',
  'provider.model.update',
  'provider.test',
  'harness.probe',
]);

export class ProviderServiceError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'ProviderServiceError';
    this.code = code;
  }
}

const ADAPTER_MODE_BY_HARNESS: Readonly<Record<string, HarnessRosterEntry['adapterMode']>> = {
  'gemini-cli': 'acp',
  opencode: 'acp',
  'claude-code': 'structured_cli',
  codex: 'structured_cli',
  pi: 'rpc',
  'oh-my-pi': 'rpc',
  hermes: 'structured_cli',
  antigravity: 'acp',
  'command-code': 'structured_cli',
  'cursor-agent': 'structured_cli',
  'copilot-cli': 'acp',
  'grok-build': 'pty',
  'kimi-code': 'acp',
  'qwen-code': 'acp',
  goose: 'structured_cli',
  aider: 'pty',
  'codebuddy-code': 'acp',
  'factory-droid': 'acp',
  'mistral-vibe': 'acp',
  kilo: 'acp',
  cline: 'acp',
  'kiro-cli': 'acp',
  amp: 'acp',
  qoder: 'acp',
  devin: 'acp',
  auggie: 'acp',
  junie: 'acp',
  blackbox: 'acp',
  'deepseek-harness': 'acp',
};

export interface ProviderTestFetchResponse {
  readonly ok: boolean;
  readonly status: number;
}

export type ProviderTestFetchFn = (
  url: string,
  init: {
    readonly method: 'POST';
    readonly headers: Readonly<Record<string, string>>;
    readonly body: string;
    readonly redirect: 'error';
    readonly signal?: AbortSignal;
  },
) => Promise<ProviderTestFetchResponse>;

const defaultTestFetch: ProviderTestFetchFn = async (url, init) => {
  const res = await fetch(url, init);
  // Drain nothing: the body is never read, so a provider echo can never reach a message.
  void res.body?.cancel().catch(() => undefined);
  return { ok: res.ok, status: res.status };
};

const TEST_TIMEOUT_MS = 15_000;

const TEST_MESSAGES: Readonly<Record<string, string>> = {
  key_required: 'Set an API key for this endpoint first.',
  unknown_provider: 'This endpoint no longer exists.',
  invalid_endpoint: 'The endpoint URL is not usable.',
  unauthorized: 'The endpoint rejected the key.',
  not_found: 'The endpoint or model was not found.',
  rate_limited: 'The endpoint is rate limiting requests.',
  server_error: 'The endpoint reported a server error.',
  timeout: 'The endpoint did not answer in time.',
  network: 'Could not reach the endpoint.',
  unsupported: 'This endpoint cannot be tested.',
  failed: 'The endpoint rejected the test request.',
};

function testFailure(
  providerId: string,
  errorCode: NonNullable<ProviderTestResult['errorCode']>,
  latencyMs: number | null,
): ProviderTestResult {
  return {
    providerId,
    ok: false,
    errorCode,
    message: TEST_MESSAGES[errorCode] ?? null,
    latencyMs,
  };
}

function statusToErrorCode(status: number): NonNullable<ProviderTestResult['errorCode']> {
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 404) return 'not_found';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  return 'failed';
}

function toSafeWireError(error: unknown): { code: string; message: string } {
  if (error instanceof ProviderServiceError || error instanceof DbError) {
    return { code: error.code, message: error.code };
  }
  return { code: 'worker_failed', message: 'provider registry operation failed' };
}

function adapterModeFor(harnessId: string): HarnessRosterEntry['adapterMode'] {
  if (harnessId.startsWith('custom:')) {
    return 'acp';
  }
  return ADAPTER_MODE_BY_HARNESS[harnessId] ?? 'pty';
}

function toRosterEntry(manifest: HarnessManifest, binaryPath: string | null): HarnessRosterEntry {
  const osSupport: ('win32' | 'wsl')[] = [];
  if (manifest.executableCandidates.win32.length > 0) osSupport.push('win32');
  if (manifest.executableCandidates.wsl.length > 0) osSupport.push('wsl');
  return {
    manifest,
    adapterMode: adapterModeFor(manifest.harnessId),
    osSupport: osSupport.length > 0 ? osSupport : ['win32'],
    binaryPath,
    subscriptionLabel: ACP_CERTIFIABLE_HARNESS_IDS.has(manifest.harnessId)
      ? 'Vendor-managed subscription (official binary)'
      : 'Vendor-managed subscription (official binary pending)',
  };
}

/**
 * Coordinates M6 SQLite provider/model registry persistence, explicit authenticated
 * model discovery, and 29-target official harness binary certification probing.
 *
 * `provider.enable` is the only path that changes `enabled` on a seeded built-in record;
 * `provider.upsert` ignores `enabled` for built-ins and never changes their identity or base URL.
 * A failed write leaves the stored record untouched.
 *
 * @primitive ProviderRegistryService
 * @invariants Built-in identity and base URL are fixed; `enabled` changes only via `provider.enable`; keys never enter a provider record.
 * @consumers Engine IPC provider handler; `DurableChatService` and `BackgroundCompactor` read the stored `enabled` value.
 */
export class ProviderRegistryService {
  private readonly worker: SqliteWorkerClient;
  private readonly registry: HarnessRegistry;
  private readonly fetchFn?: DiscoveryFetchFn;
  private readonly getCredential?: (providerId: string) => string | undefined;
  private readonly keyStore?: ProviderKeyStore;
  private readonly testFetch: ProviderTestFetchFn;
  private readonly probeOptions?: ProbeHarnessesOptions;
  private readonly binaryPaths = new Map<string, string | null>();
  private readonly now: () => number;
  private readonly localCache?: LocalCache;

  constructor(options: {
    readonly worker: SqliteWorkerClient;
    readonly registry: HarnessRegistry;
    readonly fetchFn?: DiscoveryFetchFn;
    readonly getCredential?: (providerId: string) => string | undefined;
    /** Memory-only keys; supplies `hasKey` and the credential for discovery and tests. */
    readonly keyStore?: ProviderKeyStore;
    /** Test seam for the `provider.test` probe request. */
    readonly testFetch?: ProviderTestFetchFn;
    readonly probeOptions?: ProbeHarnessesOptions;
    readonly now?: () => number;
    readonly localCache?: LocalCache;
  }) {
    this.worker = options.worker;
    this.registry = options.registry;
    this.fetchFn = options.fetchFn;
    this.keyStore = options.keyStore;
    this.testFetch = options.testFetch ?? defaultTestFetch;
    this.getCredential =
      options.getCredential ??
      (options.keyStore ? (id: string) => options.keyStore?.get(id) : undefined);
    this.probeOptions = options.probeOptions;
    this.now = options.now ?? Date.now;
    this.localCache = options.localCache;
  }

  async probeAndPersist(): Promise<HarnessRosterEntry[]> {
    const outcomes: ProbeOutcome[] = await probeInstalledHarnesses(
      this.registry,
      this.probeOptions,
    );
    const today = (this.probeOptions?.todayIso ?? (() => new Date().toISOString().slice(0, 10)))();
    for (const outcome of outcomes) {
      this.binaryPaths.set(outcome.harnessId, outcome.binaryPath);
      const manifest = this.registry.getManifest(outcome.harnessId);
      const capabilityTestDate =
        manifest?.certification.capabilityTestDate ?? (outcome.verifiedVersion ? today : null);
      await this.worker.providerOp<StoredHarnessCertificationRow>('upsertHarnessCertification', {
        harnessId: outcome.harnessId,
        state: outcome.state,
        blocker: outcome.blocker,
        verifiedVersion: outcome.verifiedVersion,
        capabilityTestDate,
        binaryPath: outcome.binaryPath,
        updatedAt: this.now(),
      });
    }
    return this.buildHarnessRoster(outcomes.map((o) => o.harnessId));
  }

  async handleCommand(msg: ProviderInboundMessage): Promise<Message> {
    try {
      return await this.dispatch(msg);
    } catch (error) {
      return {
        v: PROTOCOL_VERSION,
        id: msg.id,
        type: 'error',
        payload: toSafeWireError(error),
      };
    }
  }

  private async buildHarnessRoster(orderedIds?: readonly string[]): Promise<HarnessRosterEntry[]> {
    const stored = await this.worker.providerOp<StoredHarnessCertificationRow[]>(
      'listHarnessCertifications',
    );
    const storedById = new Map(stored.map((row) => [row.harnessId, row]));
    const manifests = this.registry.list();
    const manifestById = new Map(manifests.map((m) => [m.harnessId, m]));
    const ids = orderedIds ?? manifests.map((m) => m.harnessId);
    const entries: HarnessRosterEntry[] = [];
    for (const id of ids) {
      const m = manifestById.get(id);
      if (!m) continue;
      const persisted = storedById.get(id);
      const missingBinary = m.certification.blocker === 'binary_not_found';
      const binaryPath = missingBinary
        ? null
        : (this.binaryPaths.get(id) ?? persisted?.binaryPath ?? null);
      const mergedManifest: HarnessManifest =
        persisted &&
        !missingBinary &&
        m.certification.verifiedVersion === null &&
        m.certification.blocker !== null
          ? {
              ...m,
              certification: {
                state: persisted.state,
                blocker: persisted.blocker,
                verifiedVersion: persisted.verifiedVersion,
                capabilityTestDate: persisted.capabilityTestDate,
              },
            }
          : m;
      entries.push(toRosterEntry(mergedManifest, binaryPath));
    }
    return entries;
  }

  /** Providers from SQLite with the derived, read-only `hasKey` filled from memory. */
  private async listProviders(): Promise<ProviderRecord[]> {
    const rows = await this.worker.providerOp<ProviderRecord[]>('listProviders');
    return rows.map((p) => this.withHasKey(p));
  }

  private withHasKey(provider: ProviderRecord): ProviderRecord {
    return { ...provider, hasKey: this.keyStore?.has(provider.providerId) ?? false };
  }

  private buildProviderRecord(
    input: CustomProviderUpsert,
    existing: readonly ProviderRecord[],
  ): ProviderRecord {
    const builtIn = input.providerId === OPENROUTER_PROVIDER_ID;
    const baseUrl = builtIn ? OPENROUTER_BASE_URLS[input.apiStyle] : input.baseUrl;
    const urlError = validateEndpointUrl(baseUrl);
    if (urlError) {
      throw new ProviderServiceError(urlError);
    }
    const rawBindings =
      input.useWiths && input.useWiths.length > 0 ? input.useWiths : [input.useWith];
    const useWiths = [...new Set(rawBindings)];
    const manifests = this.registry.list();
    for (const binding of useWiths) {
      if (!isBindingSupported(manifests, input.apiStyle, binding)) {
        throw new ProviderServiceError('unsupported_binding');
      }
    }
    const primaryUseWith = useWiths[0] ?? input.useWith;
    const prior = input.providerId
      ? existing.find((p) => p.providerId === input.providerId)
      : undefined;
    if ((builtIn && prior?.kind !== 'builtin') || (!builtIn && prior?.kind === 'builtin')) {
      throw new ProviderServiceError('unknown_provider');
    }
    const providerId =
      input.providerId ??
      newCustomProviderId(input.displayName, new Set(existing.map((p) => p.providerId)));
    const seen = new Set<string>();
    const models = input.models.filter((m) => {
      if (seen.has(m.modelId)) return false;
      seen.add(m.modelId);
      return true;
    });
    if (builtIn && prior) {
      return {
        ...prior,
        apiStyle: input.apiStyle,
        baseUrl,
        modelsEndpoint: OPENROUTER_MODELS_ENDPOINT,
        useWith: primaryUseWith,
        useWiths,
        models,
        updatedAt: this.now(),
      };
    }
    const candidate: ProviderRecord = {
      providerId,
      displayName: input.displayName,
      kind: 'custom',
      compatibility: input.apiStyle === 'anthropic' ? 'anthropic-compatible' : 'openai-compatible',
      baseUrl,
      modelsEndpoint: input.modelsEndpoint ?? defaultModelsEndpoint(baseUrl),
      accessMode: isLocalEndpoint(baseUrl) ? 'local' : 'api_key',
      accountAlias: input.accountAlias ?? input.displayName,
      enabled: input.enabled ?? true,
      available: true,
      unavailableReason: null,
      updatedAt: this.now(),
      apiStyle: input.apiStyle,
      useWith: primaryUseWith,
      useWiths,
      models,
      hasKey: false,
    };
    const err = validateProviderEndpoint(candidate);
    if (err) {
      throw new ProviderServiceError(err);
    }
    return candidate;
  }

  private async runProviderTest(
    target: ProviderRecord | undefined,
    requestedModel: string | undefined,
  ): Promise<ProviderTestResult> {
    if (!target) return testFailure('unknown', 'unknown_provider', null);
    const id = target.providerId;
    const isOpenRouter = id === OPENROUTER_PROVIDER_ID;

    if (
      target.kind === 'builtin' &&
      !isOpenRouter &&
      (target.accessMode === 'cloud_iam_unavailable' ||
        target.accessMode === 'subscription' ||
        !target.available)
    ) {
      return testFailure(id, 'unsupported', null);
    }

    // Built-in API-key & local providers validate credentials + reachability via a zero-token GET to their real vendor models endpoint.
    if (target.kind === 'builtin' && !isOpenRouter) {
      const endpointErr = validateProviderEndpoint(target);
      if (endpointErr) return testFailure(id, 'invalid_endpoint', null);
      const key = this.keyStore?.get(id);
      if (target.accessMode === 'api_key' && !key) return testFailure(id, 'key_required', null);

      const url = new URL(target.modelsEndpoint, target.baseUrl).toString();
      const headers = buildDiscoveryHeaders(target, key);
      const started = this.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
      try {
        const res = this.fetchFn
          ? await this.fetchFn(url, {
              method: 'GET',
              headers,
              redirect: 'error',
              signal: controller.signal,
            })
          : await (async () => {
              const r = await fetch(url, {
                method: 'GET',
                headers,
                redirect: 'error',
                signal: controller.signal,
              });
              void r.body?.cancel().catch(() => undefined);
              return { ok: r.ok, status: r.status };
            })();
        const latencyMs = Math.max(0, this.now() - started);
        if (res.ok) {
          return { providerId: id, ok: true, errorCode: null, message: null, latencyMs };
        }
        return testFailure(id, statusToErrorCode(res.status), latencyMs);
      } catch (error) {
        const text = error instanceof Error ? `${error.name} ${error.message}`.toLowerCase() : '';
        const latencyMs = Math.max(0, this.now() - started);
        if (text.includes('abort') || text.includes('timeout')) {
          return testFailure(id, 'timeout', latencyMs);
        }
        if (text.includes('redirect')) return testFailure(id, 'failed', latencyMs);
        return testFailure(id, 'network', latencyMs);
      } finally {
        clearTimeout(timer);
      }
    }

    if (!isOpenRouter && validateEndpointUrl(target.baseUrl) !== null) {
      return testFailure(id, 'invalid_endpoint', null);
    }
    const key = this.keyStore?.get(id);
    if (!key && !isLocalEndpoint(target.baseUrl)) return testFailure(id, 'key_required', null);
    const model =
      requestedModel ?? target.models[0]?.modelId ?? (isOpenRouter ? OPENROUTER_MODEL : '');
    if (!model) return testFailure(id, 'unsupported', null);

    const anthropic = target.apiStyle === 'anthropic';
    const url = anthropic
      ? anthropicMessagesUrl(target.baseUrl)
      : chatCompletionsUrl(target.baseUrl);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (key) {
      headers.Authorization = `Bearer ${key}`;
      if (anthropic && !isOpenRouter) headers['x-api-key'] = key;
    }
    if (anthropic) headers['anthropic-version'] = '2023-06-01';
    const body = JSON.stringify({
      model,
      max_tokens: 1,
      messages: [{ role: 'user', content: 'ping' }],
      ...(anthropic ? {} : { stream: false }),
    });

    const started = this.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    try {
      const res = await this.testFetch(url, {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        signal: controller.signal,
      });
      const latencyMs = Math.max(0, this.now() - started);
      if (res.ok) {
        return { providerId: id, ok: true, errorCode: null, message: null, latencyMs };
      }
      return testFailure(id, statusToErrorCode(res.status), latencyMs);
    } catch (error) {
      const text = error instanceof Error ? `${error.name} ${error.message}`.toLowerCase() : '';
      const latencyMs = Math.max(0, this.now() - started);
      if (text.includes('abort') || text.includes('timeout')) {
        return testFailure(id, 'timeout', latencyMs);
      }
      if (text.includes('redirect')) return testFailure(id, 'failed', latencyMs);
      return testFailure(id, 'network', latencyMs);
    } finally {
      clearTimeout(timer);
    }
  }

  private async dispatch(msg: ProviderInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'provider.roster.get': {
        const [providers, models, harnesses] = await Promise.all([
          this.listProviders(),
          this.worker.providerOp<ModelRouteRecord[]>('listModels'),
          this.buildHarnessRoster(),
        ]);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.roster',
          payload: { providers, models, harnesses },
        };
      }

      case 'provider.upsert': {
        const record = this.buildProviderRecord(msg.payload, await this.listProviders());
        const saved = await this.worker.providerOp<ProviderRecord>('upsertProvider', record);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.upsert.result',
          payload: { provider: this.withHasKey(saved) },
        };
      }

      case 'provider.enable': {
        const saved = await this.worker.providerOp<ProviderRecord | null>('setProviderEnabled', {
          providerId: msg.payload.providerId,
          enabled: msg.payload.enabled,
        });
        if (!saved) throw new ProviderServiceError('unknown_provider');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.enable.result',
          payload: { provider: this.withHasKey(saved) },
        };
      }

      case 'provider.bindings.set': {
        const providers = await this.listProviders();
        const target = providers.find((p) => p.providerId === msg.payload.providerId);
        if (!target) throw new ProviderServiceError('unknown_provider');
        const effectiveStyle =
          target.compatibility === 'anthropic' || target.apiStyle === 'anthropic'
            ? 'anthropic'
            : 'openai';
        const manifests = this.registry.list();
        const manifestIds = new Set(manifests.map((m) => m.harnessId));
        const deduped = [...new Set(msg.payload.useWiths)];
        for (const binding of deduped) {
          if (target.accessMode === 'subscription') {
            const allowed = allowedHarnessesForSubscription(target.providerId);
            if (!manifestIds.has(binding) || (allowed.length > 0 && !allowed.includes(binding))) {
              throw new ProviderServiceError('unsupported_binding');
            }
            continue;
          }
          if (!isBindingSupported(manifests, effectiveStyle, binding)) {
            throw new ProviderServiceError('unsupported_binding');
          }
        }
        const saved = await this.worker.providerOp<ProviderRecord | null>('setProviderBindings', {
          providerId: target.providerId,
          useWiths: deduped,
        });
        if (!saved) throw new ProviderServiceError('unknown_provider');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.bindings.set.result',
          payload: { provider: this.withHasKey(saved) },
        };
      }

      case 'provider.models.probe': {
        const urlError = validateEndpointUrl(msg.payload.baseUrl);
        if (urlError) {
          return {
            v: PROTOCOL_VERSION,
            id: msg.id,
            type: 'provider.models.probe.result',
            payload: { ok: false, errorCode: urlError, models: [] },
          };
        }
        const probeProvider: ProviderRecord = {
          // Never reuse a stored providerId or credential for an unverified probe URL.
          providerId: 'custom:probe',
          displayName: 'Probe',
          kind: 'custom',
          compatibility:
            msg.payload.apiStyle === 'anthropic' ? 'anthropic-compatible' : 'openai-compatible',
          baseUrl: msg.payload.baseUrl,
          modelsEndpoint: defaultModelsEndpoint(msg.payload.baseUrl),
          accessMode: isLocalEndpoint(msg.payload.baseUrl) ? 'local' : 'api_key',
          accountAlias: 'Probe',
          enabled: true,
          available: true,
          unavailableReason: null,
          updatedAt: this.now(),
          apiStyle: msg.payload.apiStyle,
          // Unbound: a model-list probe never routes a turn, so it needs no harness.
          useWith: '',
          useWiths: [],
          models: [],
          hasKey: false,
        };
        const outcome = await fetchProviderModels(probeProvider, {
          fetchFn: this.fetchFn,
          getCredential: () => undefined,
          allowUnauthenticated: true,
          existingModels: [],
          now: this.now,
        });
        const models: EndpointModel[] = [];
        const seen = new Set<string>();
        for (const m of outcome.models) {
          if (m.retired || seen.has(m.modelId)) continue;
          const parsed = endpointModelSchema.safeParse({
            modelId: m.modelId,
            ...(m.displayName !== m.modelId ? { displayName: m.displayName } : {}),
            ...(m.contextWindow !== null ? { contextWindow: m.contextWindow } : {}),
          });
          if (parsed.success) {
            seen.add(m.modelId);
            models.push(parsed.data);
          }
          if (models.length >= 256) break;
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.models.probe.result',
          payload: {
            ok: outcome.diff.ok,
            errorCode: outcome.diff.errorCode,
            models,
          },
        };
      }

      case 'provider.model.add': {
        const res = await this.worker.providerOp<
          | { readonly provider: ProviderRecord; readonly models: ModelRouteRecord[] }
          | { readonly limitExceeded: true }
          | null
        >('addProviderModel', {
          providerId: msg.payload.providerId,
          modelId: msg.payload.modelId,
          displayName: msg.payload.displayName,
          contextWindow: msg.payload.contextWindow,
          maxOutputTokens: msg.payload.maxOutputTokens,
          reasoningLevels: msg.payload.reasoningLevels,
          inputModalities: msg.payload.inputModalities,
          outputModalities: msg.payload.outputModalities,
          imageGeneration: msg.payload.imageGeneration,
          toolCalls: msg.payload.toolCalls,
          uiTier: msg.payload.uiTier,
        });
        if (!res) throw new ProviderServiceError('unknown_provider');
        if ('limitExceeded' in res) throw new ProviderServiceError('model_limit_reached');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.model.add.result',
          payload: { provider: this.withHasKey(res.provider), models: res.models },
        };
      }

      case 'provider.model.remove': {
        const res = await this.worker.providerOp<{
          readonly provider: ProviderRecord;
          readonly models: ModelRouteRecord[];
        } | null>('removeProviderModel', {
          providerId: msg.payload.providerId,
          modelId: msg.payload.modelId,
        });
        if (!res) throw new ProviderServiceError('unknown_provider');
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.model.remove.result',
          payload: { provider: this.withHasKey(res.provider), models: res.models },
        };
      }

      case 'provider.delete': {
        const removed = await this.worker.providerOp<boolean>('deleteCustomProvider', {
          providerId: msg.payload.providerId,
        });
        if (removed) this.keyStore?.remove(msg.payload.providerId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.delete.result',
          payload: { providerId: msg.payload.providerId, removed },
        };
      }

      case 'provider.models.fetch': {
        const [providers, existingModels] = await Promise.all([
          this.listProviders(),
          this.worker.providerOp<ModelRouteRecord[]>('listModels'),
        ]);
        const target = providers.find((p) => p.providerId === msg.payload.providerId);
        if (!target) {
          throw new ProviderServiceError('unknown_provider');
        }
        const cacheKey = `models:${target.providerId}:${target.baseUrl}`;
        const computeFetch = () =>
          fetchProviderModels(target, {
            fetchFn: this.fetchFn,
            getCredential: this.getCredential,
            existingModels,
            now: this.now,
          });
        const outcome = this.localCache
          ? (
              await this.localCache.getOrCompute({
                key: cacheKey,
                namespace: 'models_catalog',
                ttlMs: 15 * 60 * 1000,
                estimateTokensSaved: (res) => (res.diff.ok ? res.models.length * 18 : 0),
                compute: computeFetch,
              })
            ).value
          : await computeFetch();
        const applied = await this.worker.providerOp<{
          readonly diff: typeof outcome.diff;
          readonly models: ModelRouteRecord[];
        }>('applyDiscoveredModels', {
          providerId: target.providerId,
          models: outcome.models,
          diff: outcome.diff,
          updateConfigModels:
            target.kind === 'custom' || target.providerId === OPENROUTER_PROVIDER_ID,
          upsertRouteModels: target.kind !== 'custom',
        });
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.models.fetch.result',
          payload: {
            diff: applied.diff,
            models: applied.models,
          },
        };
      }

      case 'provider.model.update': {
        const updated = await this.worker.providerOp<ModelRouteRecord | null>('updateModelFlags', {
          routeId: msg.payload.routeId,
          hidden: msg.payload.hidden,
          favorite: msg.payload.favorite,
          lastUsedAt: msg.payload.lastUsedAt,
        });
        if (!updated) {
          throw new ProviderServiceError('unknown_route');
        }
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.model.update.result',
          payload: { model: updated },
        };
      }

      case 'provider.test': {
        const providers = await this.listProviders();
        const target = providers.find((p) => p.providerId === msg.payload.providerId);
        const result = await this.runProviderTest(target, msg.payload.modelId);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'provider.test.result',
          payload: target ? result : { ...result, providerId: msg.payload.providerId },
        };
      }

      case 'harness.probe': {
        const harnesses = await this.probeAndPersist();
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'harness.probe.result',
          payload: { harnesses },
        };
      }
    }
  }
}
