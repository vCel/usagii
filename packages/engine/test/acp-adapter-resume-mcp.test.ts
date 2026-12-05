import { afterEach, describe, expect, test } from 'bun:test';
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
    envAllowlist: ['MOCK_ACP_RECORD_FILE'],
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

async function runTurn(adapter: AcpAdapter): Promise<void> {
  for await (const _ev of adapter.start(
    { turnId: 't', prompt: 'hi', seed: 1 },
    { mode: 'build' },
  )) {
    // drain
  }
  await adapter.settle();
}

describe('AcpAdapter mcpServers on session resume (bridge token freshness)', () => {
  test('session/load carries the CURRENT turn mcpServers (fresh bridge token), like session/new', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-resume-mcp-'));
    tempDirs.push(dir);
    const recordFile = join(dir, 'record.ndjson');
    const env = { ...process.env, MOCK_ACP_RECORD_FILE: recordFile };

    const first = new AcpAdapter({
      launch: makeLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-resume-mcp',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      baseEnv: env,
      mcpServers: [bridgeEntry('token-turn-1')],
    });
    try {
      await runTurn(first);
    } finally {
      await first.dispose();
    }

    const second = new AcpAdapter({
      launch: makeLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-resume-mcp',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      baseEnv: env,
      resumeSessionId: 'rec-sess-new',
      mcpServers: [bridgeEntry('token-turn-2')],
    });
    try {
      await runTurn(second);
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
    expect(records.map((r) => r.method)).toEqual(['session/new', 'session/load']);
    expect(records[0]?.params.mcpServers?.[0]?.env?.USAGII_SUBAGENT_BRIDGE_TOKEN).toBe(
      'token-turn-1',
    );
    expect(records[1]?.params.mcpServers?.[0]?.env?.USAGII_SUBAGENT_BRIDGE_TOKEN).toBe(
      'token-turn-2',
    );
  });
});
