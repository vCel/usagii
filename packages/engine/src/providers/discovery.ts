import {
  type FetchModelsDiff,
  type ModelCapabilities,
  type ModelRouteRecord,
  makeModelRouteId,
  type ProviderRecord,
} from '@usagii/shared';
import { OPENROUTER_PROVIDER_ID } from './key-store';

const MAX_PAGES = 10;
const MAX_PAYLOAD_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface DiscoveryFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly bodyText: () => Promise<string>;
}

export type DiscoveryFetchFn = (
  url: string,
  init: {
    readonly method: 'GET';
    readonly headers: Readonly<Record<string, string>>;
    readonly redirect: 'error';
    readonly signal?: AbortSignal;
  },
) => Promise<DiscoveryFetchResponse>;

export interface FetchProviderModelsOptions {
  readonly fetchFn?: DiscoveryFetchFn;
  readonly getCredential?: (providerId: string) => string | undefined;
  readonly existingModels?: readonly ModelRouteRecord[];
  readonly timeoutMs?: number;
  readonly now?: () => number;
  /** Permits probing public unauthenticated endpoints without forwarding any stored credential. */
  readonly allowUnauthenticated?: boolean;
}

export interface FetchProviderModelsOutcome {
  readonly diff: FetchModelsDiff;
  readonly models: ModelRouteRecord[];
}

interface DiscoveredEntry {
  readonly modelId: string;
  readonly displayName: string;
  readonly contextWindow: number | null;
  readonly capabilities: ModelCapabilities;
}

const UNKNOWN_CAPABILITIES: ModelCapabilities = {
  images: 'unknown',
  tools: 'unknown',
  reasoningEffort: 'unknown',
  cacheControl: 'unknown',
};

function defaultFetchFn(): DiscoveryFetchFn {
  return async (url, init) => {
    const res = await fetch(url, init);
    return {
      ok: res.ok,
      status: res.status,
      bodyText: () => res.text(),
    };
  };
}

function isAllowedLoopback(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '::1' || lower === '[::1]';
}

export function validateProviderEndpoint(provider: ProviderRecord): string | null {
  if (
    provider.accessMode === 'cloud_iam_unavailable' ||
    provider.accessMode === 'subscription' ||
    !provider.available
  ) {
    return 'auth_outside_policy';
  }
  let parsed: URL;
  try {
    parsed = new URL(provider.modelsEndpoint, provider.baseUrl);
  } catch {
    return 'invalid_endpoint';
  }
  const base = new URL(provider.baseUrl);
  if (parsed.origin !== base.origin) {
    return 'origin_mismatch';
  }
  if (provider.accessMode === 'local') {
    if (parsed.protocol !== 'http:' || !isAllowedLoopback(parsed.hostname)) {
      return 'local_loopback_required';
    }
    return null;
  }
  if (parsed.protocol !== 'https:') {
    return 'https_required';
  }
  return null;
}

export function buildDiscoveryHeaders(
  provider: ProviderRecord,
  credential: string | undefined,
): Record<string, string> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (!credential) {
    return headers;
  }
  if (provider.compatibility === 'anthropic' || provider.compatibility === 'anthropic-compatible') {
    headers['x-api-key'] = credential;
    headers['anthropic-version'] = '2023-06-01';
  } else if (provider.compatibility === 'google') {
    headers['x-goog-api-key'] = credential;
  } else {
    headers.Authorization = `Bearer ${credential}`;
  }
  return headers;
}

function positiveIntOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isInteger(val) && val > 0 ? val : null;
}

function parsePage(
  provider: ProviderRecord,
  rawJson: unknown,
): { entries: DiscoveredEntry[]; nextCursorUrl: string | null } {
  if (typeof rawJson !== 'object' || rawJson === null) {
    throw new Error('malformed_payload');
  }
  const obj = rawJson as Record<string, unknown>;
  const entries: DiscoveredEntry[] = [];

  if (provider.compatibility === 'google') {
    const models = Array.isArray(obj.models) ? obj.models : [];
    for (const item of models) {
      if (typeof item !== 'object' || item === null) continue;
      const m = item as Record<string, unknown>;
      const rawName = typeof m.name === 'string' ? m.name : '';
      const modelId = rawName.replace(/^models\//, '');
      if (!modelId) continue;
      entries.push({
        modelId,
        displayName: typeof m.displayName === 'string' && m.displayName ? m.displayName : modelId,
        contextWindow: positiveIntOrNull(m.inputTokenLimit),
        capabilities: { ...UNKNOWN_CAPABILITIES },
      });
    }
    const nextToken =
      typeof obj.nextPageToken === 'string' && obj.nextPageToken.length > 0
        ? obj.nextPageToken
        : null;
    if (nextToken) {
      const nextUrl = new URL(provider.modelsEndpoint, provider.baseUrl);
      nextUrl.searchParams.set('pageToken', nextToken);
      return { entries, nextCursorUrl: nextUrl.toString() };
    }
    return { entries, nextCursorUrl: null };
  }

  if (provider.compatibility === 'ollama') {
    const models = Array.isArray(obj.models) ? obj.models : [];
    for (const item of models) {
      if (typeof item !== 'object' || item === null) continue;
      const m = item as Record<string, unknown>;
      const modelId =
        typeof m.model === 'string' ? m.model : typeof m.name === 'string' ? m.name : '';
      if (!modelId) continue;
      entries.push({
        modelId,
        displayName: typeof m.name === 'string' && m.name ? m.name : modelId,
        contextWindow: null,
        capabilities: { ...UNKNOWN_CAPABILITIES },
      });
    }
    return { entries, nextCursorUrl: null };
  }

  const data = Array.isArray(obj.data) ? obj.data : [];
  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue;
    const m = item as Record<string, unknown>;
    const modelId = typeof m.id === 'string' ? m.id : '';
    if (!modelId) continue;
    const displayName =
      typeof m.display_name === 'string' && m.display_name
        ? m.display_name
        : typeof m.name === 'string' && m.name
          ? m.name
          : modelId;
    const contextWindow =
      positiveIntOrNull(m.context_length) ??
      positiveIntOrNull(m.context_window) ??
      positiveIntOrNull(m.max_context_length);
    let reasoningEffort: ModelCapabilities['reasoningEffort'] = 'unknown';
    if (provider.providerId === OPENROUTER_PROVIDER_ID && Array.isArray(m.supported_parameters)) {
      reasoningEffort =
        m.supported_parameters.includes('reasoning') ||
        m.supported_parameters.includes('include_reasoning')
          ? 'supported'
          : 'unsupported';
    }
    entries.push({
      modelId,
      displayName,
      contextWindow,
      capabilities: {
        ...UNKNOWN_CAPABILITIES,
        reasoningEffort,
        cacheControl: provider.compatibility === 'anthropic' ? 'supported' : 'unknown',
      },
    });
  }

  const hasMore = obj.has_more === true;
  const lastId = typeof obj.last_id === 'string' && obj.last_id.length > 0 ? obj.last_id : null;
  if (hasMore && lastId) {
    const nextUrl = new URL(provider.modelsEndpoint, provider.baseUrl);
    nextUrl.searchParams.set('after_id', lastId);
    return { entries, nextCursorUrl: nextUrl.toString() };
  }
  return { entries, nextCursorUrl: null };
}

/**
 * Explicitly discovers models from a single provider's documented list endpoint.
 * Failed fetches preserve existing models untouched; hidden flags are never reset.
 */
export async function fetchProviderModels(
  provider: ProviderRecord,
  options: FetchProviderModelsOptions = {},
): Promise<FetchProviderModelsOutcome> {
  const now = options.now ?? Date.now;
  const existingForProvider = (options.existingModels ?? []).filter(
    (m) => m.providerId === provider.providerId,
  );

  const fail = (errorCode: string): FetchProviderModelsOutcome => ({
    diff: {
      providerId: provider.providerId,
      fetchedAt: now(),
      ok: false,
      errorCode,
      added: [],
      changed: [],
      retired: [],
      preservedWorkingList: true,
    },
    models: [...existingForProvider],
  });

  const endpointErr = validateProviderEndpoint(provider);
  if (endpointErr) {
    return fail(endpointErr);
  }

  const credential = options.getCredential?.(provider.providerId);
  if (provider.accessMode === 'api_key' && !credential && !options.allowUnauthenticated) {
    return fail('key_required');
  }

  const fetchFn = options.fetchFn ?? defaultFetchFn();
  const base = new URL(provider.baseUrl);
  const harnessId = provider.accessMode === 'local' ? 'local-api' : 'direct-api';
  const collected = new Map<string, DiscoveredEntry>();
  let nextUrl: string | null = new URL(provider.modelsEndpoint, provider.baseUrl).toString();
  let pageCount = 0;

  while (nextUrl !== null && pageCount < MAX_PAGES) {
    pageCount += 1;
    const parsedNext = new URL(nextUrl);
    if (parsedNext.origin !== base.origin) {
      return fail('origin_mismatch');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    try {
      const response = await fetchFn(parsedNext.toString(), {
        method: 'GET',
        headers: buildDiscoveryHeaders(provider, credential),
        redirect: 'error',
        signal: controller.signal,
      });
      if (response.status >= 300 && response.status < 400) {
        return fail('redirect_refused');
      }
      if (response.status === 401 || response.status === 403) {
        return fail('auth_failed');
      }
      if (response.status === 429) {
        return fail('rate_limited');
      }
      if (!response.ok) {
        return fail('fetch_failed');
      }
      const rawText = await response.bodyText();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_PAYLOAD_BYTES) {
        return fail('payload_too_large');
      }
      const parsedJson = JSON.parse(rawText) as unknown;
      const page = parsePage(provider, parsedJson);
      for (const entry of page.entries) {
        collected.set(entry.modelId, entry);
      }
      nextUrl = page.nextCursorUrl;
    } catch (error) {
      const msg = error instanceof Error ? error.message.toLowerCase() : '';
      if (msg.includes('redirect')) return fail('redirect_refused');
      if (msg.includes('abort')) return fail('timeout');
      if (msg.includes('malformed')) return fail('malformed_payload');
      return fail('network_offline');
    } finally {
      clearTimeout(timer);
    }
  }

  const existingById = new Map(existingForProvider.map((m) => [m.modelId, m]));
  const added: string[] = [];
  const changed: string[] = [];
  const retired: string[] = [];
  const nextModels: ModelRouteRecord[] = [];

  for (const [modelId, discovered] of collected) {
    const prior = existingById.get(modelId);
    if (!prior) {
      added.push(modelId);
      nextModels.push({
        routeId: makeModelRouteId(harnessId, provider.providerId, modelId),
        harnessId,
        providerId: provider.providerId,
        modelId,
        displayName: discovered.displayName,
        contextWindow: discovered.contextWindow,
        hidden: false,
        favorite: false,
        lastUsedAt: null,
        retired: false,
        provenance: 'discovered',
        capabilities: discovered.capabilities,
      });
      continue;
    }
    const displayName =
      prior.provenance === 'user_override' ? prior.displayName : discovered.displayName;
    const contextWindow = prior.contextWindow ?? discovered.contextWindow;
    const discoveredEffort = discovered.capabilities.reasoningEffort;
    const reasoningEffort =
      discoveredEffort === 'unknown' ? prior.capabilities.reasoningEffort : discoveredEffort;
    if (
      prior.displayName !== displayName ||
      prior.contextWindow !== contextWindow ||
      prior.capabilities.reasoningEffort !== reasoningEffort ||
      prior.retired
    ) {
      changed.push(modelId);
    }
    // Never restore hidden: true on re-discovery; preserve favorite, lastUsedAt, and overrides.
    nextModels.push({
      ...prior,
      displayName,
      contextWindow,
      capabilities: { ...prior.capabilities, reasoningEffort },
      retired: false,
      provenance: prior.provenance === 'user_override' ? 'user_override' : 'discovered',
    });
  }

  for (const prior of existingForProvider) {
    if (!collected.has(prior.modelId)) {
      if (!prior.retired) {
        retired.push(prior.modelId);
      }
      nextModels.push({
        ...prior,
        retired: true,
      });
    }
  }

  return {
    diff: {
      providerId: provider.providerId,
      fetchedAt: now(),
      ok: true,
      errorCode: null,
      added,
      changed,
      retired,
      preservedWorkingList: false,
    },
    models: nextModels,
  };
}
