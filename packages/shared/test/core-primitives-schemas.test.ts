import { describe, expect, test } from 'bun:test';
import {
  AGENT_EVENT_VERSION,
  agentEventSchema,
  authRouteSchema,
  BUILTIN_OPTIONAL_TOOLS,
  browserTestSuiteResultSchema,
  isDirectApiKeyRoute,
  isOfficialBinaryRoute,
  jitInstallBlockPayloadSchema,
  MOD_API_VERSION,
  modManifestSchema,
  optionalToolSpecSchema,
  pluginManifestSchema,
  subagentProfileSchema,
  subagentRunStateSchema,
} from '../src';

describe('Section 1 core protocol & data primitive schemas', () => {
  test('agentEventSchema validates all 7 discriminated union variants and rejects unknown keys', () => {
    const events = [
      {
        v: AGENT_EVENT_VERSION,
        kind: 'token_delta',
        turnId: 'turn-1',
        seq: 0,
        channel: 'text',
        text: 'hello',
      },
      {
        v: AGENT_EVENT_VERSION,
        kind: 'tool_call',
        turnId: 'turn-1',
        callId: 'call-1',
        toolName: 'read_file',
        inputSummary: 'src/index.ts',
      },
      {
        v: AGENT_EVENT_VERSION,
        kind: 'tool_result',
        turnId: 'turn-1',
        callId: 'call-1',
        toolName: 'read_file',
        ok: true,
        outputSummary: '42 lines',
        resourceUri: 'ui://inspector/file',
      },
      {
        v: AGENT_EVENT_VERSION,
        kind: 'file_diff',
        turnId: 'turn-1',
        filePath: 'src/app.ts',
        additions: 4,
        deletions: 1,
        patch: '@@ -1 +1 @@',
      },
      {
        v: AGENT_EVENT_VERSION,
        kind: 'subagent_update',
        turnId: 'turn-1',
        runId: 'run-1',
        profileId: 'reviewer',
        currentStep: 2,
        totalSteps: 5,
        status: 'running',
        summary: 'Scanning types',
      },
      {
        v: AGENT_EVENT_VERSION,
        kind: 'status_change',
        turnId: 'turn-1',
        status: 'running',
      },
      {
        v: AGENT_EVENT_VERSION,
        kind: 'error',
        turnId: 'turn-1',
        code: 'E_TIMEOUT',
        message: 'Timed out',
        recoverable: true,
      },
    ] as const;

    for (const event of events) {
      expect(agentEventSchema.safeParse(event).success).toBe(true);
    }

    const smuggledSecret = {
      v: AGENT_EVENT_VERSION,
      kind: 'error',
      code: 'E_AUTH',
      message: 'Failed',
      apiKey: 'sk-secret',
    };
    expect(agentEventSchema.safeParse(smuggledSecret).success).toBe(false);
  });

  test('authRouteSchema enforces disjoint OfficialBinaryRoute vs DirectApiKeyRoute', () => {
    const cliRoute = authRouteSchema.parse({
      kind: 'official_binary',
      harnessId: 'claude-code',
      binaryPath: 'claude',
      subscriptionTier: 'pro',
    });
    expect(isOfficialBinaryRoute(cliRoute)).toBe(true);
    expect(isDirectApiKeyRoute(cliRoute)).toBe(false);

    const apiRoute = authRouteSchema.parse({
      kind: 'direct_api_key',
      providerId: 'openrouter',
      credentialHandleId: 'vault-handle-1',
    });
    expect(isDirectApiKeyRoute(apiRoute)).toBe(true);
    expect(isOfficialBinaryRoute(apiRoute)).toBe(false);

    expect(
      authRouteSchema.safeParse({
        kind: 'official_binary',
        harnessId: 'claude-code',
        binaryPath: 'claude',
        credentialHandleId: 'mixed-field',
      }).success,
    ).toBe(false);
  });

  test('subagentProfileSchema & subagentRunStateSchema enforce harness locks and 5-step bounds', () => {
    const profile = subagentProfileSchema.parse({
      id: 'arch-reviewer',
      name: 'Arch Reviewer',
      role: 'Codebase Architecture Reviewer',
      harnessId: 'claude-code',
      providerId: 'anthropic',
      modelId: 'claude-sonnet',
      reasoningEffort: 'high',
      workspaceMode: 'read_only',
      toolPolicies: { read_file: 'allow', grep: 'inherit' },
      maxTurns: 8,
    });
    expect(profile.workspaceMode).toBe('read_only');

    const runState = subagentRunStateSchema.parse({
      runId: 'run-42',
      profileId: profile.id,
      status: 'running',
      currentStep: 3,
      steps: [
        { index: 1, label: 'Locate modules', status: 'completed' },
        { index: 2, label: 'Inspect boundaries', status: 'completed' },
        { index: 3, label: 'Verify invariants', status: 'running' },
      ],
    });
    expect(runState.totalSteps).toBe(5);
    expect(
      subagentRunStateSchema.safeParse({
        ...runState,
        currentStep: 6,
      }).success,
    ).toBe(false);
  });

  test('optionalToolSpecSchema, BUILTIN_OPTIONAL_TOOLS, browser automation schemas and plugin/mod manifests validate MOD_API_VERSION = 1', () => {
    expect(MOD_API_VERSION).toBe(1);

    const builtinPw = BUILTIN_OPTIONAL_TOOLS['playwright-core'];
    expect(builtinPw.sizeEstimateMb).toBe(13);
    expect(builtinPw.status).toBe('not_installed');

    const tool = optionalToolSpecSchema.parse({
      id: 'playwright-core',
      displayName: 'Playwright Core',
      description: 'Headless browser verification',
      status: 'not_installed',
      sizeEstimateMb: 13,
      capabilities: ['browser.navigate', 'browser.screenshot'],
    });
    expect(tool.status).toBe('not_installed');

    const jit = jitInstallBlockPayloadSchema.parse({
      toolId: 'playwright-core',
      displayName: 'Playwright Core',
      description: 'Optional CDP runner',
      requestedCapability: 'browser.playwright.run_test_suite',
      sizeEstimateMb: 13,
      status: 'not_installed',
    });
    expect(jit.sizeEstimateMb).toBe(13);

    const suiteRes = browserTestSuiteResultSchema.parse({
      passed: true,
      total: 2,
      passedCount: 2,
      failedCount: 0,
      durationMs: 42,
      driver: 'agent-browser',
      output: 'ok',
    });
    expect(suiteRes.driver).toBe('agent-browser');

    const plugin = pluginManifestSchema.parse({
      apiVersion: MOD_API_VERSION,
      id: 'usagii.git-lens',
      name: 'Git Lens',
      version: '0.1.0',
      scope: 'workspace',
      permissions: ['ui.right_pane', 'workspace.read'],
      entry: './dist/index.js',
    });
    expect(plugin.scope).toBe('workspace');

    const mod = modManifestSchema.parse({
      apiVersion: MOD_API_VERSION,
      id: 'usagii.compact-chat',
      name: 'Compact Chat Mod',
      version: '0.1.0',
      overrides: ['chat.message'],
      entry: './mod.js',
      disclaimerAcknowledged: true,
    });
    expect(mod.disclaimerAcknowledged).toBe(true);
  });
});
