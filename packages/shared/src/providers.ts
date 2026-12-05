import { z } from 'zod';

/**
 * @primitive CachePolicySchema & resolveProviderCachePolicy
 * @invariants
 * - Pure shared Zod contract and deterministic per-provider prompt-cache TTL table (zero engine/UI imports).
 * - TTLs leave safety margin below vendor expiration windows (Anthropic 5m -> 4m 15s, Anthropic 1h -> 55m,
 *   OpenAI 25m / 11h, Gemini 45m, DeepSeek 12h, sticky OpenRouter 8m, local 0ms).
 * - Never carries API keys, OAuth tokens, or mutable runtime state.
 * @consumers `m6-protocol.ts`, `HandoffCompiler`, `BackgroundCompactor`, `DurableChatService`, Context Inspector
 */
export const CachePolicySchema = z.strictObject({
  /** Default conservative prompt-cache TTL in milliseconds. */
  ttlMs: z.int().nonnegative(),
  /** Optional extended prompt-cache TTL in milliseconds (e.g. Anthropic 1h = 55m, OpenAI 11h). */
  extendedTtlMs: z.int().nonnegative().optional(),
  /** Whether the provider accepts explicit cache-control breakpoints (`cache_control` / cachedContent). */
  supportsCacheControl: z.boolean(),
  /** Whether sticky upstream routing is required to hit the same cache shard (e.g. OpenRouter). */
  stickyRoutingRequired: z.boolean().optional(),
  /** Whether mid-window history mutations break server-side prompt caches (defer pruning until ceiling). */
  cacheSensitive: z.boolean().optional(),
});

export type CachePolicy = z.infer<typeof CachePolicySchema>;

export const ANTHROPIC_5M_CACHE_TTL_MS = (4 * 60 + 15) * 1_000; // 4m 15s (255,000 ms)
export const ANTHROPIC_1H_CACHE_TTL_MS = 55 * 60 * 1_000; // 55m (3,300,000 ms)
export const OPENAI_CACHE_TTL_MS = 25 * 60 * 1_000; // 25m (1,500,000 ms)
export const OPENAI_EXTENDED_CACHE_TTL_MS = 11 * 60 * 60 * 1_000; // 11h (39,600,000 ms)
export const GEMINI_CACHE_TTL_MS = 45 * 60 * 1_000; // 45m (2,700,000 ms)
export const DEEPSEEK_CACHE_TTL_MS = 12 * 60 * 60 * 1_000; // 12h (43,200,000 ms)
export const OPENROUTER_STICKY_CACHE_TTL_MS = 8 * 60 * 1_000; // 8m (480,000 ms)

const ANTHROPIC_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: ANTHROPIC_5M_CACHE_TTL_MS,
    extendedTtlMs: ANTHROPIC_1H_CACHE_TTL_MS,
    supportsCacheControl: true,
    cacheSensitive: true,
  }),
);

const OPENAI_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: OPENAI_CACHE_TTL_MS,
    extendedTtlMs: OPENAI_EXTENDED_CACHE_TTL_MS,
    supportsCacheControl: false,
    cacheSensitive: true,
  }),
);

const GOOGLE_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: GEMINI_CACHE_TTL_MS,
    supportsCacheControl: true,
    cacheSensitive: true,
  }),
);

const DEEPSEEK_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: DEEPSEEK_CACHE_TTL_MS,
    supportsCacheControl: false,
    cacheSensitive: true,
  }),
);

const OPENROUTER_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: OPENROUTER_STICKY_CACHE_TTL_MS,
    supportsCacheControl: true,
    stickyRoutingRequired: true,
    cacheSensitive: true,
  }),
);

const DEFAULT_REMOTE_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: 5 * 60 * 1_000,
    supportsCacheControl: false,
    cacheSensitive: false,
  }),
);

const LOCAL_POLICY: CachePolicy = Object.freeze(
  CachePolicySchema.parse({
    ttlMs: 0,
    supportsCacheControl: false,
    cacheSensitive: false,
  }),
);

/** Built-in per-provider prompt-cache governance policies keyed by provider ID / family. */
export const BUILTIN_CACHE_POLICIES: Readonly<Record<string, CachePolicy>> = Object.freeze({
  anthropic: ANTHROPIC_POLICY,
  'claude-subscription': ANTHROPIC_POLICY,
  'anthropic-compatible': ANTHROPIC_POLICY,
  openai: OPENAI_POLICY,
  'chatgpt-subscription': OPENAI_POLICY,
  google: GOOGLE_POLICY,
  gemini: GOOGLE_POLICY,
  'gemini-subscription': GOOGLE_POLICY,
  deepseek: DEEPSEEK_POLICY,
  openrouter: OPENROUTER_POLICY,
  xai: DEFAULT_REMOTE_POLICY,
  mistral: DEFAULT_REMOTE_POLICY,
  groq: DEFAULT_REMOTE_POLICY,
  ollama: LOCAL_POLICY,
  lmstudio: LOCAL_POLICY,
  local: LOCAL_POLICY,
  bedrock: ANTHROPIC_POLICY,
  vertex: GOOGLE_POLICY,
});

export interface ResolveCachePolicyInput {
  readonly providerId?: string | null;
  readonly compatibility?: string | null;
  readonly harnessId?: string | null;
  readonly modelId?: string | null;
  readonly route?: string | null;
  /** When true, selects the provider's extended TTL (e.g. Anthropic 1h -> 55m, OpenAI -> 11h). */
  readonly extendedCache?: boolean;
}

function applyExtended(policy: CachePolicy, extendedCache?: boolean): CachePolicy {
  if (extendedCache && policy.extendedTtlMs !== undefined) {
    return {
      ...policy,
      ttlMs: policy.extendedTtlMs,
    };
  }
  return policy;
}

/**
 * Deterministically resolves the prompt-cache governance policy for a provider/model/harness tuple.
 */
export function resolveProviderCachePolicy(input: ResolveCachePolicyInput): CachePolicy {
  const provider = (input.providerId ?? '').trim().toLowerCase();
  const compat = (input.compatibility ?? '').trim().toLowerCase();
  const harness = (input.harnessId ?? '').trim().toLowerCase();
  const model = (input.modelId ?? '').trim().toLowerCase();
  const route = (input.route ?? '').trim().toLowerCase();

  if (route === 'fake') {
    return LOCAL_POLICY;
  }

  // OpenRouter requires sticky upstream routing regardless of underlying vendor slug.
  if (provider === 'openrouter' || compat === 'openrouter' || route === 'openrouter') {
    if (provider && provider !== 'openrouter' && BUILTIN_CACHE_POLICIES[provider]) {
      return applyExtended(BUILTIN_CACHE_POLICIES[provider], input.extendedCache);
    }
    return applyExtended(OPENROUTER_POLICY, input.extendedCache);
  }

  if (provider && BUILTIN_CACHE_POLICIES[provider]) {
    return applyExtended(BUILTIN_CACHE_POLICIES[provider], input.extendedCache);
  }

  if (compat && BUILTIN_CACHE_POLICIES[compat]) {
    return applyExtended(BUILTIN_CACHE_POLICIES[compat], input.extendedCache);
  }

  if (harness === 'claude-code' || model.includes('claude') || model.startsWith('anthropic/')) {
    return applyExtended(ANTHROPIC_POLICY, input.extendedCache);
  }
  if (
    harness === 'codex' ||
    model.startsWith('openai/') ||
    model.startsWith('gpt-') ||
    /^o[134](?:$|-)/.test(model)
  ) {
    return applyExtended(OPENAI_POLICY, input.extendedCache);
  }
  if (
    harness === 'gemini-cli' ||
    harness === 'astra' ||
    harness === 'antigravity' ||
    model.includes('gemini') ||
    model.startsWith('google/')
  ) {
    return applyExtended(GOOGLE_POLICY, input.extendedCache);
  }
  if (model.includes('deepseek')) {
    return applyExtended(DEEPSEEK_POLICY, input.extendedCache);
  }
  if (model.startsWith('ollama/') || provider.includes('local') || provider.includes('ollama')) {
    return LOCAL_POLICY;
  }

  return applyExtended(DEFAULT_REMOTE_POLICY, input.extendedCache);
}

/** Returns true when mid-window message pruning would invalidate a server-side prompt cache. */
export function isCacheSensitiveModel(input: ResolveCachePolicyInput): boolean {
  return resolveProviderCachePolicy(input).cacheSensitive === true;
}
