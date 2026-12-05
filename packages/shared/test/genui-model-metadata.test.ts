import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  endpointModelSchema,
  harnessModelSchema,
  modelRouteRecordSchema,
  providerModelAddSchema,
  resolveUiCapabilityTier,
} from '../src';

const threadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('additive GenUI model metadata and renderMode', () => {
  test('endpointModelSchema accepts legacy records and optional uiTier overrides', () => {
    expect(endpointModelSchema.parse({ modelId: 'openai/gpt-6' })).toEqual({
      modelId: 'openai/gpt-6',
    });
    const withTier = endpointModelSchema.parse({
      modelId: 'local/tiny-7b',
      uiTier: 'guided-tools',
    });
    expect(withTier.uiTier).toBe('guided-tools');
    expect(
      resolveUiCapabilityTier({
        providerId: 'local',
        modelId: withTier.modelId,
        uiTier: withTier.uiTier,
      }),
    ).toBe('guided-tools');
    expect(
      endpointModelSchema.safeParse({ modelId: 'openai/gpt-6', uiTier: 'super-tier' }).success,
    ).toBe(false);
  });

  test('providerModelAddSchema accepts optional uiTier and rejects invalid tier', () => {
    const parsed = providerModelAddSchema.parse({
      providerId: 'custom:local',
      modelId: 'qwen3-8b',
      uiTier: 'frontier-spec',
    });
    expect(parsed.uiTier).toBe('frontier-spec');
    expect(
      providerModelAddSchema.safeParse({
        providerId: 'custom:local',
        modelId: 'qwen3-8b',
        uiTier: 'unknown',
      }).success,
    ).toBe(false);
  });

  test('harnessModelSchema and modelRouteRecordSchema accept legacy records and optional uiTier', () => {
    const harnessLegacy = harnessModelSchema.parse({
      modelId: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5',
      provider: 'anthropic',
    });
    expect(harnessLegacy.uiTier).toBeUndefined();
    const harnessOverride = harnessModelSchema.parse({
      modelId: 'claude-sonnet-4-5',
      displayName: 'Claude Sonnet 4.5',
      provider: 'anthropic',
      uiTier: 'markdown-only',
    });
    expect(harnessOverride.uiTier).toBe('markdown-only');
    expect(
      harnessModelSchema.safeParse({
        modelId: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        provider: 'anthropic',
        uiTier: 'invalid',
      }).success,
    ).toBe(false);

    const routeBase = {
      routeId: 'direct-api::openrouter::deepseek/deepseek-v3',
      harnessId: 'direct-api',
      providerId: 'openrouter',
      modelId: 'deepseek/deepseek-v3',
      displayName: 'DeepSeek V3',
      contextWindow: 128_000,
      hidden: false,
      favorite: false,
      lastUsedAt: null,
      retired: false,
      provenance: 'catalog' as const,
      capabilities: {
        images: 'unknown' as const,
        tools: 'supported' as const,
        reasoningEffort: 'unknown' as const,
        cacheControl: 'unknown' as const,
      },
    };
    expect(modelRouteRecordSchema.parse(routeBase).uiTier).toBeUndefined();
    const routeWithTier = modelRouteRecordSchema.parse({
      ...routeBase,
      uiTier: 'frontier-spec',
    });
    expect(routeWithTier.uiTier).toBe('frontier-spec');
    expect(resolveUiCapabilityTier(routeWithTier)).toBe('frontier-spec');
    expect(resolveUiCapabilityTier(routeBase)).toBe('guided-tools');
  });

  test('thread.send accepts absent and explicit renderMode values and rejects invalid values', () => {
    const legacy = decodeMessage({
      v: 1,
      id: 'ts-legacy',
      type: 'thread.send',
      payload: { threadId, prompt: 'hello', presetId: 'builder', route: 'fake' },
    });
    expect(legacy.type).toBe('thread.send');

    for (const renderMode of ['auto', 'cards', 'text-only'] as const) {
      const msg = decodeMessage({
        v: 1,
        id: `ts-${renderMode}`,
        type: 'thread.send',
        payload: { threadId, prompt: 'hello', presetId: 'builder', route: 'fake', renderMode },
      });
      expect(msg.type).toBe('thread.send');
      if (msg.type === 'thread.send') {
        expect(msg.payload.renderMode).toBe(renderMode);
      }
    }

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'ts-bad',
        type: 'thread.send',
        payload: {
          threadId,
          prompt: 'hello',
          presetId: 'builder',
          route: 'fake',
          renderMode: 'html',
        },
      }),
    ).toThrow();
  });
});
