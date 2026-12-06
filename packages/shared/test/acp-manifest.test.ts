import { describe, expect, test } from 'bun:test';
import {
  ACP_CERTIFIABLE_HARNESS_IDS,
  approvalDecisionSchema,
  BUILTIN_HARNESS_MANIFESTS,
  customAcpHarnessSchema,
  harnessManifestSchema,
  usageProvenanceSchema,
} from '../src';

const EXPECTED_HARNESS_IDS = [
  'gemini-cli',
  'opencode',
  'claude-code',
  'codex',
  'pi',
  'oh-my-pi',
  'hermes',
  'antigravity',
  'command-code',
  'cursor-agent',
  'copilot-cli',
  'grok-build',
  'kimi-code',
  'qwen-code',
  'goose',
  'aider',
  'codebuddy-code',
  'factory-droid',
  'mistral-vibe',
  'kilo',
  'cline',
  'kiro-cli',
  'amp',
  'qoder',
  'devin',
  'auggie',
  'junie',
  'blackbox',
  'deepseek-harness',
] as const;

describe('M3 ACP & M6 harness manifests and enums', () => {
  test('built-in 29-target manifests default to unavailable/uncertified and own auth exclusively', () => {
    expect(BUILTIN_HARNESS_MANIFESTS.map((m) => m.harnessId)).toEqual([...EXPECTED_HARNESS_IDS]);
    for (const m of BUILTIN_HARNESS_MANIFESTS) {
      expect(m.authOwner).toBe('officialBinary');
      expect(m.certification.state).toBe('unavailable');
      expect(m.certification.blocker).toBe(
        ACP_CERTIFIABLE_HARNESS_IDS.has(m.harnessId) ? 'uncertified_build' : 'route_undocumented',
      );
      expect(m.certification.verifiedVersion).toBeNull();
    }
  });

  test('rejects secret/token env var forwarding in manifests and custom harnesses', () => {
    for (const badEnv of [
      'OPENAI_API_KEY',
      'GEMINI_TOKEN',
      'CLAUDE_SECRET',
      'MY_PASSWORD',
      'AUTH_HEADER',
      'SESSION_COOKIE',
    ]) {
      expect(() =>
        customAcpHarnessSchema.parse({
          harnessId: 'custom:local-peer',
          displayName: 'Local Peer',
          command: 'peer.exe',
          args: ['--acp'],
          envAllowlist: [badEnv],
        }),
      ).toThrow();
    }
  });

  test('enforces fail-closed certification refinement and rejects shell metacharacters', () => {
    const base = BUILTIN_HARNESS_MANIFESTS[0];
    if (!base) throw new Error('expected gemini-cli manifest');

    expect(() =>
      harnessManifestSchema.parse({
        ...base,
        certification: {
          state: 'available',
          blocker: null,
          verifiedVersion: null,
          capabilityTestDate: '2026-11-22',
        },
      }),
    ).toThrow();

    expect(() =>
      harnessManifestSchema.parse({
        ...base,
        certification: {
          state: 'available',
          blocker: 'binary_not_found',
          verifiedVersion: '0.69.0',
          capabilityTestDate: '2026-11-22',
        },
      }),
    ).toThrow();

    expect(() =>
      customAcpHarnessSchema.parse({
        harnessId: 'custom:bad-cmd',
        displayName: 'Bad',
        command: 'cmd.exe & whoami',
        args: ['--acp'],
        envAllowlist: [],
      }),
    ).toThrow();

    expect(approvalDecisionSchema.options).toEqual([
      'reject_once',
      'allow_once',
      'allow_tool_in_thread',
    ]);
    expect(usageProvenanceSchema.options).toEqual(['reported', 'estimated', 'unavailable']);
  });

  test('custom harness args accept long absolute script paths up to 4096 chars', () => {
    const longPath = `C:\\${'a'.repeat(289)}\\peer.js`;
    expect(longPath.length).toBe(300);
    expect(() =>
      customAcpHarnessSchema.parse({
        harnessId: 'custom:long-path',
        displayName: 'Long Path',
        command: 'node.exe',
        args: [longPath],
        envAllowlist: [],
      }),
    ).not.toThrow();

    const tooLong = `C:\\${'a'.repeat(4094)}`;
    expect(tooLong.length).toBe(4097);
    expect(() =>
      customAcpHarnessSchema.parse({
        harnessId: 'custom:too-long',
        displayName: 'Too Long',
        command: 'node.exe',
        args: [tooLong],
        envAllowlist: [],
      }),
    ).toThrow();
  });

  test('built-in acpArgs and custom args accept [] and cap at 16 args', () => {
    const base = BUILTIN_HARNESS_MANIFESTS[0];
    if (!base) throw new Error('expected gemini-cli manifest');
    const args = (n: number) => Array.from({ length: n }, (_, i) => `--a${i}`);
    const custom = (a: string[]) => ({
      harnessId: 'custom:no-arg',
      displayName: 'No Arg',
      command: 'adapter-acp.exe',
      args: a,
      envAllowlist: [],
    });

    expect(harnessManifestSchema.safeParse({ ...base, acpArgs: [] }).success).toBe(true);
    expect(harnessManifestSchema.safeParse({ ...base, acpArgs: args(16) }).success).toBe(true);
    expect(harnessManifestSchema.safeParse({ ...base, acpArgs: args(17) }).success).toBe(false);

    expect(customAcpHarnessSchema.safeParse(custom([])).success).toBe(true);
    expect(customAcpHarnessSchema.safeParse(custom(args(16))).success).toBe(true);
    expect(customAcpHarnessSchema.safeParse(custom(args(17))).success).toBe(false);
  });
});
