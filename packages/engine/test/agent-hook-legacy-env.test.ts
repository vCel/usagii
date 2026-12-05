import { describe, expect, test } from 'bun:test';
import { DEFAULT_SUBAGENT_PROFILES, type SubagentProfile } from '@usagii/shared';
import {
  AgentHookRunner,
  type HookCommandExecutor,
  withLegacyHookEnv,
} from '../src/orchestrator/agent-hook-runner';

function implementProfile(): SubagentProfile {
  const found = DEFAULT_SUBAGENT_PROFILES.find((p) => p.id === 'implement');
  if (!found) throw new Error('missing implement profile');
  return found;
}

describe('hook env pre-rename URAURA_* aliases', () => {
  test('withLegacyHookEnv mirrors USAGII_* keys and never overrides explicit URAURA_* keys', () => {
    expect(
      withLegacyHookEnv({
        USAGII_HOOK_EVENT: 'onTurnCompleted',
        OTHER: 'x',
        URAURA_HOOK_FILES: 'k',
      }),
    ).toEqual({
      USAGII_HOOK_EVENT: 'onTurnCompleted',
      URAURA_HOOK_EVENT: 'onTurnCompleted',
      OTHER: 'x',
      URAURA_HOOK_FILES: 'k',
    });
  });

  test('hook commands receive both USAGII_* and legacy URAURA_* variables', async () => {
    const calls: Array<Record<string, string>> = [];
    const executor: HookCommandExecutor = async (input) => {
      calls.push({ ...input.env });
      return { exitCode: 0, timedOut: false, output: '' };
    };
    const profile: SubagentProfile = {
      ...implementProfile(),
      hooks: [
        {
          event: 'onBeforeToolCall',
          matcher: 'edit*',
          action: 'command',
          command: 'legacy-script',
          timeoutMs: 1000,
        },
      ],
    };
    const runner = new AgentHookRunner({ profile, cwd: '/wt', executor });
    expect((await runner.beforeToolCall('edit_file')).allowed).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      USAGII_HOOK_EVENT: 'onBeforeToolCall',
      URAURA_HOOK_EVENT: 'onBeforeToolCall',
      USAGII_HOOK_TOOL: 'edit_file',
      URAURA_HOOK_TOOL: 'edit_file',
      USAGII_SUBAGENT_PROFILE: profile.id,
      URAURA_SUBAGENT_PROFILE: profile.id,
    });
  });
});
