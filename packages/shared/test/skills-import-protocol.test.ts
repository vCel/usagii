import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  MAX_LISTED_SKILLS,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  ProtocolError,
  SKILLS_IMPORT_MESSAGE_TYPES,
} from '../src/index';

const fixture: { messageTypes: string[] } = await Bun.file(
  new URL('../fixtures/protocol-v1.json', import.meta.url),
).json();

const skill = {
  contentHash: 'a'.repeat(64),
  name: 'code-review',
  description: 'Review diffs',
  primaryPath: 'C:\\repo\\.claude\\skills\\code-review\\SKILL.md',
  badge: 'Shared',
  harnessOrigins: ['claude', 'codex'],
  sources: [
    {
      path: 'C:\\repo\\.claude\\skills\\code-review\\SKILL.md',
      scope: 'worktree',
      origin: 'claude',
    },
  ],
};

function frame(type: string, payload: unknown) {
  return { v: PROTOCOL_VERSION, id: 'm-1', type, payload };
}

function expectRejected(raw: unknown): void {
  expect(() => decodeMessage(raw)).toThrow(ProtocolError);
}

describe('skills.list / projects.importExternal contract', () => {
  test('frames are appended to MESSAGE_TYPES and the shared compat fixture', () => {
    for (const type of SKILLS_IMPORT_MESSAGE_TYPES) {
      expect(MESSAGE_TYPES).toContain(type);
      expect(fixture.messageTypes).toContain(type);
    }
    // Distinct from the M4 single-folder import.
    expect(MESSAGE_TYPES).toContain('project.import');
  });

  test('accepts valid requests and responses', () => {
    expect(decodeMessage(frame('skills.list', {})).type).toBe('skills.list');
    expect(decodeMessage(frame('skills.list', { worktreeRoot: '/home/me/repo' })).type).toBe(
      'skills.list',
    );
    expect(
      decodeMessage(frame('skills.list.result', { skills: [skill], truncated: false })).type,
    ).toBe('skills.list.result');
    expect(decodeMessage(frame('projects.importExternal', {})).type).toBe(
      'projects.importExternal',
    );
    expect(
      decodeMessage(
        frame('projects.importExternal.result', {
          projectsImported: 1,
          threadsImported: 2,
          turnsImported: 3,
          skippedDuplicates: 0,
        }),
      ).type,
    ).toBe('projects.importExternal.result');
  });

  test('projects.importExternal never accepts paths or smuggled keys', () => {
    expectRejected(frame('projects.importExternal', { claudeDir: '/etc' }));
    expectRejected(frame('projects.importExternal', { apiKey: 'sk-secret' }));
  });

  test('skill summaries are strict: no bodies, valid hashes, bounded fields', () => {
    expectRejected(
      frame('skills.list.result', { skills: [{ ...skill, content: 'body' }], truncated: false }),
    );
    expectRejected(
      frame('skills.list.result', { skills: [{ ...skill, contentHash: 'abc' }], truncated: false }),
    );
    expectRejected(
      frame('skills.list.result', {
        skills: [{ ...skill, name: 'x'.repeat(129) }],
        truncated: false,
      }),
    );
    expectRejected(
      frame('skills.list.result', { skills: [{ ...skill, badge: 'Global' }], truncated: false }),
    );
    expectRejected(
      frame('skills.list.result', { skills: [{ ...skill, sources: [] }], truncated: false }),
    );
    expectRejected(frame('skills.list.result', { skills: [skill] }));
    expectRejected(
      frame('skills.list.result', {
        skills: Array.from({ length: MAX_LISTED_SKILLS + 1 }, () => skill),
        truncated: true,
      }),
    );
  });

  test('worktreeRoot rejects empty and control-character paths', () => {
    expectRejected(frame('skills.list', { worktreeRoot: '' }));
    expectRejected(frame('skills.list', { worktreeRoot: '/repo\nrm -rf' }));
    expectRejected(frame('skills.list', { worktreeRoot: 'x'.repeat(1025) }));
  });

  test('negative or fractional import counts are rejected', () => {
    const base = {
      projectsImported: 0,
      threadsImported: 0,
      turnsImported: 0,
      skippedDuplicates: 0,
    };
    expectRejected(frame('projects.importExternal.result', { ...base, turnsImported: -1 }));
    expectRejected(frame('projects.importExternal.result', { ...base, projectsImported: 1.5 }));
  });
});
