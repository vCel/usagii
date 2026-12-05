import { describe, expect, test } from 'bun:test';
import {
  AdapterConfigError,
  type DirectKeyRouteConfig,
  type LocalRouteConfig,
  type OfficialBinaryRouteConfig,
  parseRouteConfig,
  type RouteConfig,
} from '../src/adapters/config';
import type { AdapterContract } from '../src/adapters/contract';
import { createAdapter, type RegisteredAdapter } from '../src/adapters/factory';

describe('parseRouteConfig (disjoint auth routes)', () => {
  test('accepts a valid officialBinary route', () => {
    const parsed = parseRouteConfig({
      kind: 'officialBinary',
      harnessId: 'fake',
      binaryPath: 'fake-cli.exe',
      loginOwner: 'vendor-cli',
    });
    expect<RouteConfig>(parsed).toEqual({
      kind: 'officialBinary',
      harnessId: 'fake',
      binaryPath: 'fake-cli.exe',
      loginOwner: 'vendor-cli',
    });
  });

  test('accepts a valid directKey route (vault ref only, no raw secret)', () => {
    const parsed = parseRouteConfig({
      kind: 'directKey',
      providerId: 'openai',
      endpoint: 'https://api.openai.com/v1',
      modelId: 'gpt-4.1',
      vaultRef: 'vault:openai-default',
    });
    expect<DirectKeyRouteConfig>(parsed as DirectKeyRouteConfig).toEqual({
      kind: 'directKey',
      providerId: 'openai',
      endpoint: 'https://api.openai.com/v1',
      modelId: 'gpt-4.1',
      vaultRef: 'vault:openai-default',
    });
  });

  test('accepts a valid local route', () => {
    const parsed = parseRouteConfig({
      kind: 'local',
      providerId: 'ollama',
      endpoint: 'http://127.0.0.1:11434',
      modelId: 'qwen2.5-coder',
    });
    expect<LocalRouteConfig>(parsed as LocalRouteConfig).toEqual({
      kind: 'local',
      providerId: 'ollama',
      endpoint: 'http://127.0.0.1:11434',
      modelId: 'qwen2.5-coder',
    });
  });

  const mixedCases: Array<[string, unknown]> = [
    [
      'officialBinary with vaultRef',
      {
        kind: 'officialBinary',
        harnessId: 'fake',
        binaryPath: 'fake-cli.exe',
        loginOwner: 'vendor-cli',
        vaultRef: 'vault:key',
      },
    ],
    [
      'officialBinary with endpoint',
      {
        kind: 'officialBinary',
        harnessId: 'fake',
        binaryPath: 'fake-cli.exe',
        loginOwner: 'vendor-cli',
        endpoint: 'https://api.example.com',
      },
    ],
    [
      'directKey with binaryPath',
      {
        kind: 'directKey',
        providerId: 'openai',
        endpoint: 'https://api.openai.com/v1',
        modelId: 'gpt-4.1',
        vaultRef: 'vault:key',
        binaryPath: 'codex.exe',
      },
    ],
    [
      'local with vaultRef',
      {
        kind: 'local',
        providerId: 'ollama',
        endpoint: 'http://127.0.0.1:11434',
        modelId: 'llama',
        vaultRef: 'vault:key',
      },
    ],
    [
      'directKey with raw apiKey field',
      {
        kind: 'directKey',
        providerId: 'openai',
        endpoint: 'https://api.openai.com/v1',
        modelId: 'gpt-4.1',
        vaultRef: 'vault:key',
        apiKey: 'sk-not-allowed',
      },
    ],
    [
      'directKey with custom Authorization/Cookie headers',
      {
        kind: 'directKey',
        providerId: 'openai',
        endpoint: 'https://api.openai.com/v1',
        modelId: 'gpt-4.1',
        vaultRef: 'vault:key',
        headers: { Cookie: 'session=abc' },
      },
    ],
    [
      'unknown kind',
      {
        kind: 'proxy',
        endpoint: 'http://127.0.0.1:8080',
      },
    ],
  ];

  for (const [label, input] of mixedCases) {
    test(`rejects mixed or forbidden config: ${label}`, () => {
      expect(() => parseRouteConfig(input)).toThrow(AdapterConfigError);
    });
  }
});

describe('createAdapter factory', () => {
  test('throws AdapterConfigError before constructing any adapter on mixed config', () => {
    let called = false;
    const registry: Record<string, RegisteredAdapter> = {
      fake: () => {
        called = true;
        return {
          probe: () => Promise.reject(new Error('Unexpected probe')),
          start: () => {
            throw new Error('Unexpected start');
          },
          requestStop: () => Promise.reject(new Error('Unexpected stop')),
          settle: () => Promise.reject(new Error('Unexpected settle')),
        } satisfies AdapterContract;
      },
    };
    expect(() =>
      createAdapter(
        {
          kind: 'officialBinary',
          harnessId: 'fake',
          binaryPath: 'fake-cli.exe',
          loginOwner: 'vendor-cli',
          vaultRef: 'vault:nope',
        } as unknown as OfficialBinaryRouteConfig,
        registry,
      ),
    ).toThrow(AdapterConfigError);
    expect(called).toBe(false);
  });

  test('rejects unregistered route kind cleanly', () => {
    expect(() =>
      createAdapter(
        {
          kind: 'directKey',
          providerId: 'openai',
          endpoint: 'https://api.openai.com/v1',
          modelId: 'gpt-4.1',
          vaultRef: 'vault:openai',
        },
        {},
      ),
    ).toThrow(AdapterConfigError);
  });
});
