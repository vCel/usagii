import { afterEach, describe, expect, test } from 'bun:test';
import { type SpawnOptions, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AcpAdapter } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-session-recorder.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function makeLaunch(): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:rec',
    displayName: 'Recorder ACP',
    command: process.execPath,
    args: ['run', PEER_SCRIPT],
    envAllowlist: ['MOCK_ACP_RECORD_FILE', 'MOCK_ACP_RESUME'],
  });
  registry.setCertification('custom:rec', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-12-03',
  });
  const base = registry.resolveLaunchable('custom:rec');
  return { ...base, manifest: { ...base.manifest, harnessId: 'opencode' } };
}

function bridgeEntry(token: string) {
  return {
    name: 'usagii-subagents',
    command: 'usagii-engine.exe',
    args: ['--mcp-spawn-bridge'],
    env: { USAGII_SUBAGENT_BRIDGE_TOKEN: token },
  };
}

async function runTurn(adapter: AcpAdapter): Promise<string> {
  let text = '';
  for await (const _ev of adapter.start(
    { turnId: 't', prompt: 'hi', seed: 1 },
    {
      mode: 'build',
      context: [{ role: 'user', content: 'History marker' }],
      uiAnswerDelta: ['Late answer marker'],
    },
  )) {
    if (_ev.kind === 'text') text += _ev.text;
  }
  await adapter.settle();
  return text;
}

describe('AcpAdapter mcpServers on session resume (bridge token freshness)', () => {
  test.each(['load', 'resume'])(
    'session/%s carries the current MCP servers and late UI answers',
    async (method) => {
      const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-resume-mcp-'));
      tempDirs.push(dir);
      const recordFile = join(dir, 'record.ndjson');
      const env = {
        ...process.env,
        MOCK_ACP_RECORD_FILE: recordFile,
        MOCK_ACP_RESUME: method === 'resume' ? '1' : '0',
      };
      // Exercise the ACP peer on this host even though the production path classifier is Windows/WSL.
      const spawnImpl = ((command: string, args: readonly string[], options: SpawnOptions) =>
        spawn(command, args, { ...options, cwd: dir })) as typeof spawn;

      const first = new AcpAdapter({
        launch: makeLaunch(),
        dialect: OPENCODE_ACP_DIALECT,
        worktreeRoot: 'C:\\fixture',
        spawnImpl,
        threadId: 'thread-resume-mcp',
        approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
        baseEnv: env,
        mcpServers: [bridgeEntry('token-turn-1')],
      });
      try {
        const text = await runTurn(first);
        expect(text).toContain('History marker');
        expect(text).toContain('<ui_responses>\nLate answer marker\n</ui_responses>');
      } finally {
        await first.dispose();
      }

      const second = new AcpAdapter({
        launch: makeLaunch(),
        dialect: OPENCODE_ACP_DIALECT,
        worktreeRoot: 'C:\\fixture',
        spawnImpl,
        threadId: 'thread-resume-mcp',
        approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
        baseEnv: env,
        resumeSessionId: 'rec-sess-new',
        mcpServers: [bridgeEntry('token-turn-2')],
      });
      try {
        const text = await runTurn(second);
        expect(text).not.toContain('History marker');
        expect(text).toContain('<ui_responses>\nLate answer marker\n</ui_responses>');
        expect(second.sessionId).toBe('rec-sess-new');
      } finally {
        await second.dispose();
      }

      const records = readFileSync(recordFile, 'utf8')
        .trim()
        .split('\n')
        .map(
          (l) =>
            JSON.parse(l) as {
              method: string;
              params: { mcpServers?: Array<{ env?: Record<string, string> }> };
            },
        );
      expect(records.map((r) => r.method)).toEqual(['session/new', `session/${method}`]);
      expect(records[0]?.params.mcpServers?.[0]?.env?.USAGII_SUBAGENT_BRIDGE_TOKEN).toBe(
        'token-turn-1',
      );
      expect(records[1]?.params.mcpServers?.[0]?.env?.USAGII_SUBAGENT_BRIDGE_TOKEN).toBe(
        'token-turn-2',
      );
    },
  );
});
