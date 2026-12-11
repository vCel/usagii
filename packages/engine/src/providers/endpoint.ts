import {
  type HarnessManifest,
  PROVIDER_USE_WITH_DIRECT,
  type ProviderApiStyle,
  type ProviderRecord,
  type ReasoningEffort,
} from '@usagii/shared';
import { compatibleReasoningEffort, openRouterReasoning } from '../adapters/openrouter/adapter';
import { OPENROUTER_PROVIDER_ID } from './key-store';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/** `https`, or `http` only for loopback; no embedded credentials. Returns an error code or null. */
export function validateEndpointUrl(baseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return 'invalid_endpoint';
  }
  if (url.username !== '' || url.password !== '' || url.hash !== '' || url.search !== '') {
    return 'invalid_endpoint';
  }
  if (url.protocol === 'https:') return null;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return null;
  return url.protocol === 'http:' ? 'https_required' : 'invalid_endpoint';
}

/** Loopback http endpoints are keyless-capable (Ollama, vLLM, LM Studio style servers). */
export function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === 'http:' && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * OpenAI-style chat-completions URL for a user supplied base URL. A bare origin gets `/v1`; a URL
 * that already carries a path (`.../v1`, `.../openai/v1`) gets `/chat/completions` appended.
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = trimSlash(url.pathname);
  if (path.endsWith('/chat/completions')) {
    url.pathname = path;
  } else if (path === '') {
    url.pathname = '/v1/chat/completions';
  } else {
    url.pathname = `${path}/chat/completions`;
  }
  return url.toString();
}

/** Anthropic Messages URL: `<base>/v1/messages` unless the base already ends in `/v1`. */
export function anthropicMessagesUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const path = trimSlash(url.pathname);
  if (path.endsWith('/messages')) {
    url.pathname = path;
  } else if (path.endsWith('/v1')) {
    url.pathname = `${path}/messages`;
  } else {
    url.pathname = `${path}/v1/messages`;
  }
  return url.toString();
}

/** Absolute path of the model list for a user base URL (.../v1 -> .../v1/models). */
export function defaultModelsEndpoint(baseUrl: string): string {
  const path = trimSlash(new URL(baseUrl).pathname);
  if (path.endsWith('/models')) return path;
  return path.endsWith('/v1') ? `${path}/models` : `${path}/v1/models`;
}

export interface EndpointLaunch {
  /** Variables for the launched harness process only (D4); never merged into the allowlist. */
  readonly env: Readonly<Record<string, string>>;
  /** Extra CLI args declared by the manifest mapping. */
  readonly args: readonly string[];
}

type LaunchProvider = Pick<
  ProviderRecord,
  'providerId' | 'displayName' | 'baseUrl' | 'apiStyle' | 'models'
>;
const OPENCODE_ENDPOINT_KEY = 'USAGII_ENDPOINT_API_KEY';

function buildOpenCodeLaunch(
  provider: LaunchProvider,
  apiKey: string | undefined,
  modelId: string | null,
  effort: ReasoningEffort | null | undefined,
): EndpointLaunch {
  const id = `usagii-${provider.providerId.replace(':', '-')}`;
  const anthropic = provider.apiStyle === 'anthropic';
  const base = trimSlash(provider.baseUrl);
  // OpenCode's Messages runtime appends /messages, not /v1/messages.
  const baseURL = anthropic && !base.endsWith('/v1') ? `${base}/v1` : base;
  const keyRef = `{env:${OPENCODE_ENDPOINT_KEY}}`;
  const models = new Map(provider.models.map((m) => [m.modelId, m.displayName ?? m.modelId]));
  if (modelId && !models.has(modelId)) models.set(modelId, modelId);
  const openRouter = provider.providerId === OPENROUTER_PROVIDER_ID;
  // OpenCode 2.3.2's OpenAI-compatible runtime forwards this setting. The Anthropic-compatible
  // runtime did not forward it in a request-body probe; leave its reasoning at the provider default.
  const reasoningEffort = !anthropic && !openRouter ? compatibleReasoningEffort(effort) : undefined;
  const reasoning = !anthropic && openRouter ? openRouterReasoning(effort) : undefined;
  return {
    args: [],
    env: {
      ...(apiKey ? { [OPENCODE_ENDPOINT_KEY]: apiKey } : {}),
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        ...(modelId ? { model: `${id}/${modelId}` } : {}),
        providers: {
          [id]: {
            name: provider.displayName,
            ...(apiKey ? { env: [OPENCODE_ENDPOINT_KEY] } : {}),
            package: anthropic
              ? '@opencode/ai/providers/anthropic-compatible'
              : '@opencode/ai/providers/openai-compatible',
            settings: { baseURL, ...(apiKey ? { apiKey: keyRef } : {}) },
            ...(anthropic && apiKey && openRouter
              ? { headers: { Authorization: `Bearer ${keyRef}` } }
              : {}),
            models: Object.fromEntries(
              Array.from(models, ([id, name]) => [
                id,
                {
                  name,
                  ...(id === modelId && reasoningEffort ? { settings: { reasoningEffort } } : {}),
                  ...(id === modelId && reasoning ? { body: { reasoning } } : {}),
                },
              ]),
            ),
          },
        },
      }),
    },
  };
}

/**
 * Builds the per-launch overlay for `manifest` pointed at `provider`. Returns null when the
 * manifest declares no mapping for the endpoint's style, so unverified harnesses are never
 * handed an endpoint.
 */
export function buildEndpointLaunch(
  manifest: HarnessManifest,
  provider: LaunchProvider,
  apiKey: string | undefined,
  modelId: string | null,
  effort?: ReasoningEffort | null,
): EndpointLaunch | null {
  const mapping = manifest.customEndpoint;
  if (!mapping?.styles.includes(provider.apiStyle)) return null;
  if ('configContent' in mapping) return buildOpenCodeLaunch(provider, apiKey, modelId, effort);
  const env: Record<string, string> = {};
  for (const name of mapping.env.clear ?? []) env[name] = '';
  if (mapping.env.baseUrl) env[mapping.env.baseUrl] = trimSlash(provider.baseUrl);
  if (apiKey) env[mapping.env.apiKey] = apiKey;
  if (mapping.env.model && modelId) env[mapping.env.model] = modelId;
  const args = (mapping.args?.baseUrl ?? []).map((arg) =>
    arg.split('{baseUrl}').join(trimSlash(provider.baseUrl)),
  );
  if (mapping.configJson) {
    env[mapping.configJson.env] = JSON.stringify({
      [mapping.configJson.baseUrlKey]: trimSlash(provider.baseUrl),
    });
  }
  return { env, args };
}

/** Harness ids that may be bound for `style`, from the manifests they declare. */
export function harnessesAcceptingStyle(
  manifests: readonly HarnessManifest[],
  style: ProviderApiStyle,
): string[] {
  return manifests
    .filter((m) => m.customEndpoint?.styles.includes(style) === true)
    .map((m) => m.harnessId);
}

/** A provider binding must target a real harness that declares support for `style`; `'direct'` is rejected. */
export function isBindingSupported(
  manifests: readonly HarnessManifest[],
  style: ProviderApiStyle,
  useWith: string,
): boolean {
  if (useWith === PROVIDER_USE_WITH_DIRECT) return false;
  return harnessesAcceptingStyle(manifests, style).includes(useWith);
}

/** `custom:<slug>` id for a new endpoint, unique among `existing`. */
export function newCustomProviderId(displayName: string, existing: ReadonlySet<string>): string {
  const slug =
    displayName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'endpoint';
  let candidate = `custom:${slug.length < 2 ? `${slug}x` : slug}`;
  let n = 2;
  while (existing.has(candidate)) {
    candidate = `custom:${slug}-${n}`;
    n += 1;
  }
  return candidate;
}
