import { describe, expect, test } from 'bun:test';
import { decodeMessage, encodeMessage, type Message, PROTOCOL_VERSION } from '@usagii/shared';
import { AppearanceIpcError, createEngineIpc, type PayloadOf } from '../src/lib/engine-ipc';

/** Fake Tauri `engine_send`: decodes the request through the shared contract and replies like the engine. */
function fakeEngine(reply: (request: Message) => Message) {
  const seen: Message[] = [];
  const invoke = async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
    expect(cmd).toBe('engine_send');
    const request = decodeMessage(String(args?.rawJson));
    seen.push(request);
    return encodeMessage(reply(request));
  };
  return { ipc: createEngineIpc(invoke), seen };
}

const skills: PayloadOf<'skills.list.result'>['skills'] = [
  {
    contentHash: 'b'.repeat(64),
    name: 'code-review',
    description: 'Review diffs',
    primaryPath: '/repo/.claude/skills/code-review/SKILL.md',
    badge: 'Shared',
    harnessOrigins: ['claude', 'codex'],
    sources: [
      { path: '/repo/.claude/skills/code-review/SKILL.md', scope: 'worktree', origin: 'claude' },
      { path: '/repo/.codex/skills/code-review/SKILL.md', scope: 'worktree', origin: 'codex' },
    ],
  },
];

describe('createEngineIpc skills & external project import', () => {
  test('listSkills round-trips skills.list -> skills.list.result', async () => {
    const { ipc, seen } = fakeEngine((request) => ({
      v: PROTOCOL_VERSION,
      id: request.id,
      type: 'skills.list.result',
      payload: { skills, truncated: false },
    }));

    expect(await ipc.listSkills({ worktreeRoot: '/repo' })).toEqual({ skills, truncated: false });
    expect(await ipc.listSkills()).toEqual({ skills, truncated: false });
    expect(seen.map((m) => [m.type, m.payload])).toEqual([
      ['skills.list', { worktreeRoot: '/repo' }],
      ['skills.list', {}],
    ]);
  });

  test('importExternalProjects round-trips with an empty payload', async () => {
    const summary = {
      projectsImported: 2,
      threadsImported: 3,
      turnsImported: 7,
      skippedDuplicates: 1,
    };
    const { ipc, seen } = fakeEngine((request) => ({
      v: PROTOCOL_VERSION,
      id: request.id,
      type: 'projects.importExternal.result',
      payload: summary,
    }));
    expect(await ipc.importExternalProjects()).toEqual(summary);
    expect(seen[0]?.type).toBe('projects.importExternal');
    expect(seen[0]?.payload).toEqual({});
  });

  test('engine error frames surface as typed errors', async () => {
    const { ipc } = fakeEngine((request) => ({
      v: PROTOCOL_VERSION,
      id: request.id,
      type: 'error',
      payload: { code: 'invalid_path', message: 'worktreeRoot must be an absolute path.' },
    }));
    const failure = await ipc.listSkills({ worktreeRoot: 'relative' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(AppearanceIpcError);
    expect((failure as AppearanceIpcError).code).toBe('invalid_path');
  });

  test('a mismatched reply type is rejected as malformed', async () => {
    const { ipc } = fakeEngine((request) => ({
      v: PROTOCOL_VERSION,
      id: request.id,
      type: 'skills.list.result',
      payload: { skills: [], truncated: false },
    }));
    const failure = await ipc.importExternalProjects().catch((e: unknown) => e);
    expect((failure as AppearanceIpcError).code).toBe('malformed');
  });
});
