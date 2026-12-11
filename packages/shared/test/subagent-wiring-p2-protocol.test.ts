import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeMessage, MESSAGE_TYPES } from '../src/protocol';

const THREAD_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TURN_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function sampleRun() {
  return {
    runId: 'run-1',
    profileId: 'explore',
    profileName: 'Explore',
    roleKind: 'explore',
    parentThreadId: THREAD_ID,
    parentTurnId: TURN_ID,
    executionMode: 'acp_subprocess',
    status: 'running',
    currentStep: 2,
    totalSteps: 5,
    steps: [
      { index: 1, label: 'Scan repo', status: 'completed' },
      { index: 2, label: 'Inspect routes', status: 'running' },
    ],
    activeToolActivity: 'Reading packages/engine/src/main.ts',
    nextStepLabel: 'Summarize findings',
    startedAt: 1_700_000_000_000,
  };
}

describe('Phase 2 subagent wire protocol (R10, R12)', () => {
  test('MESSAGE_TYPES includes the 7 subagent frames (249 total, incl. GenUI MCP bridge, turn.rewind.symbol, project settings, skills/import, and git branch/sync frames)', () => {
    expect(MESSAGE_TYPES.length).toBe(249);
    for (const kind of [
      'subagent.update',
      'subagent.list',
      'subagent.list.result',
      'subagent.abort',
      'subagent.abort.result',
      'subagent.spawn',
      'subagent.spawn.result',
    ] as const) {
      expect(MESSAGE_TYPES).toContain(kind);
    }
  });

  test('subagent.update validates strict run state payload', () => {
    const parsed = decodeMessage({
      v: 1,
      id: 'su-1',
      type: 'subagent.update',
      payload: {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        run: sampleRun(),
      },
    });
    expect(parsed.type).toBe('subagent.update');

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'su-2',
        type: 'subagent.update',
        payload: {
          threadId: 'not-a-uuid',
          turnId: TURN_ID,
          run: sampleRun(),
        },
      }),
    ).toThrow();
  });

  test('subagent.list and subagent.abort validate UUIDs and strict keys', () => {
    expect(
      decodeMessage({
        v: 1,
        id: 'sl-1',
        type: 'subagent.list',
        payload: { threadId: THREAD_ID },
      }).type,
    ).toBe('subagent.list');

    expect(
      decodeMessage({
        v: 1,
        id: 'sl-2',
        type: 'subagent.list',
        payload: { threadId: THREAD_ID, turnId: TURN_ID },
      }).type,
    ).toBe('subagent.list');

    expect(
      decodeMessage({
        v: 1,
        id: 'sa-1',
        type: 'subagent.abort',
        payload: { threadId: THREAD_ID, runId: 'run-1' },
      }).type,
    ).toBe('subagent.abort');

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'sa-bad',
        type: 'subagent.abort',
        payload: { threadId: THREAD_ID, runId: '   ' },
      }),
    ).toThrow();
  });

  test('subagent.spawn enforces token length and relative claimFilePaths', () => {
    const parsed = decodeMessage({
      v: 1,
      id: 'sp-1',
      type: 'subagent.spawn',
      payload: {
        token: TOKEN,
        profileId: 'implement',
        task: 'Update handler',
        stepLabels: ['Read', 'Edit', 'Test'],
        claimFilePaths: ['packages/engine/src/main.ts'],
      },
    });
    expect(parsed.type).toBe('subagent.spawn');

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'sp-bad-token',
        type: 'subagent.spawn',
        payload: { token: 'short', profileId: 'explore', task: 'Scan' },
      }),
    ).toThrow();

    expect(() =>
      decodeMessage({
        v: 1,
        id: 'sp-bad-path',
        type: 'subagent.spawn',
        payload: {
          token: TOKEN,
          profileId: 'implement',
          task: 'Escape',
          claimFilePaths: ['../etc/passwd'],
        },
      }),
    ).toThrow();
  });

  test('protocol-v1.json includes the Phase 2 subagent fixture cases', () => {
    const fixture = JSON.parse(
      readFileSync(resolve(import.meta.dir, '../fixtures/protocol-v1.json'), 'utf8'),
    ) as {
      messageTypes: string[];
      cases: Array<{ name: string; raw: string; expect: string }>;
    };
    expect(fixture.messageTypes.length).toBe(249);
    const byName = new Map(fixture.cases.map((c) => [c.name, c]));
    expect(byName.get('p2-subagent-update-001')?.expect).toBe('ok');
    expect(byName.get('p2-subagent-list-001')?.expect).toBe('ok');
    expect(byName.get('p2-subagent-abort-001')?.expect).toBe('ok');
    expect(byName.get('p2-subagent-spawn-001')?.expect).toBe('ok');
    expect(byName.get('p2-subagent-spawn-bad-path-002')?.expect).toBe('malformed');
  });
});
