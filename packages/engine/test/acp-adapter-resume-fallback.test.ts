import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AcpAdapter, type AcpAdapterOptions } from '../src/acp/adapter';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { OPENCODE_ACP_DIALECT } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import type { AdapterEvent } from '../src/adapters/contract';

const PEER_SCRIPT = resolve(import.meta.dir, 'fixtures/mock-acp-peer.ts');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

function makeMockLaunch(): LaunchResolution {
  const registry = new HarnessRegistry();
  registry.upsertCustomHarness({
    harnessId: 'custom:mock',
    displayName: 'Mock ACP',
    command: process.execPath,
    args: ['run', PEER_SCRIPT],
    envAllowlist: ['MOCK_ACP_MODE'],
  });
  registry.setCertification('custom:mock', {
    state: 'available',
    blocker: null,
    verifiedVersion: '2.1.0',
    capabilityTestDate: '2026-11-22',
  });
  const base = registry.resolveLaunchable('custom:mock');
  return {
    ...base,
    manifest: { ...base.manifest, harnessId: 'opencode' },
  };
}

async function runOnePrompt(adapter: AcpAdapter, prompt: string): Promise<string> {
  const events: AdapterEvent[] = [];
  for await (const ev of adapter.start({ turnId: 'turn-1', prompt, seed: 1 }, { mode: 'build' })) {
    events.push(ev);
  }
  await adapter.settle();
  return events
    .filter((e): e is Extract<AdapterEvent, { kind: 'text' }> => e.kind === 'text')
    .map((e) => e.text)
    .join('');
}

describe('AcpAdapter onResumeFallback (D5)', () => {
  test('never calls onResumeFallback when session/load succeeds', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-fb-ok-'));
    tempDirs.push(dir);
    let calls = 0;
    const opts = {
      launch: makeMockLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-fb-1',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      resumeSessionId: 'sess-a',
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'standard' },
      onResumeFallback: async () => {
        calls += 1;
        return '<lean_fallback/>';
      },
    } as AcpAdapterOptions;

    const adapter = new AcpAdapter(opts);
    try {
      const reply = await runOnePrompt(adapter, 'hello world');
      expect(adapter.sessionId).toBe('sess-a');
      expect(calls).toBe(0);
      expect(reply).toBe('MockReply:hello world');
    } finally {
      await adapter.dispose();
    }
  });

  test('falls back to session/new and prepends callback text when session/load fails', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-fb-err-'));
    tempDirs.push(dir);
    let calls = 0;
    const opts = {
      launch: makeMockLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-fb-2',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      resumeSessionId: 'sess-a',
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'fail_session_load' },
      onResumeFallback: async () => {
        calls += 1;
        return '<lean_fallback>FULL SNAPSHOT</lean_fallback>';
      },
    } as AcpAdapterOptions;

    const adapter = new AcpAdapter(opts);
    try {
      const reply = await runOnePrompt(adapter, 'original prompt');
      expect(adapter.sessionId).toBe('mock-acp-sess-1');
      expect(calls).toBe(1);
      expect(reply.startsWith('MockReply:<lean_fallback>FULL SNAPSHOT</lean_fallback>')).toBe(true);
      expect(reply).toContain('original prompt');
    } finally {
      await adapter.dispose();
    }
  });

  test('failed warm resume injects only the lean fallback, never the stale warm-delta handoffPrefix', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-fb-delta-'));
    tempDirs.push(dir);
    const adapter = new AcpAdapter({
      launch: makeMockLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-fb-delta',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      resumeSessionId: 'sess-a',
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'fail_session_load' },
      onResumeFallback: async () => '<lean_fallback>FULL</lean_fallback>',
    } as AcpAdapterOptions);
    try {
      const events: AdapterEvent[] = [];
      for await (const ev of adapter.start(
        { turnId: 'turn-1', prompt: 'next prompt', seed: 1 },
        { mode: 'build', handoffPrefix: '<warm_delta>STALE</warm_delta>' },
      )) {
        events.push(ev);
      }
      await adapter.settle();
      const reply = events
        .filter((e): e is Extract<AdapterEvent, { kind: 'text' }> => e.kind === 'text')
        .map((e) => e.text)
        .join('');
      expect(reply).toContain('<lean_fallback>FULL</lean_fallback>');
      expect(reply).not.toContain('STALE');
      expect(reply).toContain('next prompt');
    } finally {
      await adapter.dispose();
    }
  });

  test('keeps the normal handoffPrefix when no resume was attempted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-fb-handoff-'));
    tempDirs.push(dir);
    const adapter = new AcpAdapter({
      launch: makeMockLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-fb-handoff',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'standard' },
    } as AcpAdapterOptions);
    try {
      const events: AdapterEvent[] = [];
      for await (const ev of adapter.start(
        { turnId: 'turn-1', prompt: 'p', seed: 1 },
        { mode: 'build', handoffPrefix: '<handoff>PACKET</handoff>' },
      )) {
        events.push(ev);
      }
      await adapter.settle();
      const reply = events
        .filter((e): e is Extract<AdapterEvent, { kind: 'text' }> => e.kind === 'text')
        .map((e) => e.text)
        .join('');
      expect(reply).toContain('<handoff>PACKET</handoff>');
    } finally {
      await adapter.dispose();
    }
  });

  test('leaves prompt unchanged when session/load fails and onResumeFallback returns null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-acp-fb-null-'));
    tempDirs.push(dir);
    let calls = 0;
    const opts = {
      launch: makeMockLaunch(),
      dialect: OPENCODE_ACP_DIALECT,
      worktreeRoot: dir,
      threadId: 'thread-fb-3',
      approvals: new ApprovalPolicyEngine({ defaultMode: 'ask' }),
      resumeSessionId: 'sess-a',
      baseEnv: { ...process.env, MOCK_ACP_MODE: 'fail_session_load' },
      onResumeFallback: async () => {
        calls += 1;
        return null;
      },
    } as AcpAdapterOptions;

    const adapter = new AcpAdapter(opts);
    try {
      const reply = await runOnePrompt(adapter, 'unchanged prompt');
      expect(adapter.sessionId).toBe('mock-acp-sess-1');
      expect(calls).toBe(1);
      expect(reply).toBe('MockReply:unchanged prompt');
    } finally {
      await adapter.dispose();
    }
  });
});
