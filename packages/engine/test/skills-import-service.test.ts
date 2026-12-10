import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decodeMessage,
  encodeMessage,
  MAX_LISTED_SKILLS,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import { createProjectStore } from '../src/db/project-store';
import type { ProjectImportSummary } from '../src/import/project-importer';
import {
  SKILLS_IMPORT_INBOUND_TYPES,
  type SkillsImportInboundMessage,
  SkillsImportService,
} from '../src/ipc/skills-import-service';
import { EnginePipeServer } from '../src/pipe-server';
import type { AggregatedSkill } from '../src/skills/skill-aggregator';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFile(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Encodes the request and decodes the reply through the shared Zod contract, as the pipe does. */
async function roundTrip(service: SkillsImportService, request: Message): Promise<Message> {
  const inbound = decodeMessage(encodeMessage(request));
  expect(SKILLS_IMPORT_INBOUND_TYPES.has(inbound.type)).toBe(true);
  const reply = await service.handleCommand(inbound as SkillsImportInboundMessage);
  return decodeMessage(encodeMessage(reply));
}

function noDb(): Database {
  throw new Error('openImportDb must not be called for skills.list');
}

function skillsListRequest(worktreeRoot?: string): Message {
  return {
    v: PROTOCOL_VERSION,
    id: 'req-skills',
    type: 'skills.list',
    payload: worktreeRoot === undefined ? {} : { worktreeRoot },
  };
}

const importRequest: Message = {
  v: PROTOCOL_VERSION,
  id: 'req-import',
  type: 'projects.importExternal',
  payload: {},
};

describe('SkillsImportService: skills.list', () => {
  test('lists deduplicated skills across all six roots with source badges and no bodies', async () => {
    const home = makeTempDir('usagii-skills-home-');
    const worktree = makeTempDir('usagii-skills-wt-');
    const shared = '---\nname: code-review\ndescription: Review diffs\n---\n\nCheck edge cases.';
    writeFile(join(worktree, '.claude/skills/code-review/SKILL.md'), shared);
    writeFile(
      join(worktree, '.codex/skills/code-review/SKILL.md'),
      shared.replaceAll('\n', '\r\n'),
    );
    writeFile(join(worktree, '.opencode/skills/code-review/SKILL.md'), shared);
    writeFile(
      join(worktree, '.usagii/skills/release/SKILL.md'),
      '---\nname: release\ndescription: Cut a release\n---\n\nTag it.',
    );
    writeFile(
      join(worktree, '.agents/skills/triage/SKILL.md'),
      '---\nname: triage\n---\n\nLabel issues.',
    );
    writeFile(
      join(worktree, '.cursor/skills/cursor-only/SKILL.md'),
      '---\nname: cursor-only\ndescription: Cursor rule\n---\n\nCursor body.',
    );
    writeFile(
      join(home, '.usagii/skills/global/SKILL.md'),
      '---\nname: global\ndescription: Global skill\n---\n\nEverywhere.',
    );

    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: noDb,
      userHomeDir: home,
    });
    const reply = await roundTrip(service, skillsListRequest(worktree));
    if (reply.type !== 'skills.list.result') throw new Error(`unexpected ${reply.type}`);

    expect(reply.id).toBe('req-skills');
    expect(reply.payload.truncated).toBe(false);
    const byName = new Map(reply.payload.skills.map((skill) => [skill.name, skill]));
    expect([...byName.keys()].sort()).toEqual([
      'code-review',
      'cursor-only',
      'global',
      'release',
      'triage',
    ]);

    const review = byName.get('code-review');
    expect(review?.badge).toBe('Shared');
    expect(review?.sources.length).toBe(3);
    expect(review?.harnessOrigins).toEqual(['claude', 'codex', 'opencode']);
    expect(review?.description).toBe('Review diffs');

    expect(byName.get('release')?.badge).toBe('Shared');
    expect(byName.get('release')?.sources[0]?.origin).toBe('usagii');
    expect(byName.get('release')?.sources[0]?.scope).toBe('worktree');
    expect(byName.get('triage')?.badge).toBe('Shared');
    expect(byName.get('cursor-only')?.badge).toBe('Local');
    expect(byName.get('global')?.sources[0]?.scope).toBe('user');

    // Skill bodies never cross the wire.
    expect(JSON.stringify(reply)).not.toContain('Check edge cases');
  });

  test('without worktreeRoot only user roots are scanned', async () => {
    const home = makeTempDir('usagii-skills-home-');
    writeFile(join(home, '.claude/skills/mine/SKILL.md'), '---\nname: mine\n---\n\nBody.');
    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: noDb,
      userHomeDir: home,
    });
    const reply = await roundTrip(service, skillsListRequest());
    if (reply.type !== 'skills.list.result') throw new Error(`unexpected ${reply.type}`);
    expect(reply.payload.skills.map((skill) => skill.name)).toEqual(['mine']);
    expect(reply.payload.skills[0]?.badge).toBe('Local');
  });

  test('rejects a relative worktreeRoot with an invalid_path error frame', async () => {
    let aggregated = false;
    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: noDb,
      aggregate: () => {
        aggregated = true;
        return [];
      },
    });
    const reply = await roundTrip(service, skillsListRequest('relative/repo'));
    expect(reply.type).toBe('error');
    if (reply.type === 'error') expect(reply.payload.code).toBe('invalid_path');
    expect(aggregated).toBe(false);
  });

  test('caps the list, clamps names and drops entries whose paths cannot be sent', async () => {
    const fake = (index: number, overrides: Partial<AggregatedSkill> = {}): AggregatedSkill => ({
      contentHash: index.toString(16).padStart(64, '0'),
      name: `skill-${index}`,
      description: 'd',
      content: 'body',
      primaryPath: `/skills/${index}/SKILL.md`,
      badge: 'Local',
      sources: [
        {
          path: `/skills/${index}/SKILL.md`,
          scope: 'user',
          origin: 'claude',
          rootDir: '/skills',
        },
      ],
      harnessOrigins: ['claude'],
      ...overrides,
    });
    const skills: AggregatedSkill[] = [
      fake(0, { name: `${'x'.repeat(300)}`, description: 'y'.repeat(5000) }),
      fake(1, { primaryPath: '/bad\npath/SKILL.md' }),
    ];
    for (let i = 2; i < MAX_LISTED_SKILLS + 10; i += 1) skills.push(fake(i));

    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: noDb,
      aggregate: () => skills,
    });
    const reply = await roundTrip(service, skillsListRequest());
    if (reply.type !== 'skills.list.result') throw new Error(`unexpected ${reply.type}`);
    expect(reply.payload.skills.length).toBe(MAX_LISTED_SKILLS);
    expect(reply.payload.truncated).toBe(true);
    expect(reply.payload.skills[0]?.name.length).toBe(128);
    expect(reply.payload.skills[0]?.description.length).toBe(1024);
    expect(reply.payload.skills.some((skill) => skill.name === 'skill-1')).toBe(false);
  });
});

describe('SkillsImportService: projects.importExternal', () => {
  function seedClaudeHistory(home: string, repo: string): void {
    writeFile(
      join(home, '.claude/projects/demo/sess-1.jsonl'),
      [
        JSON.stringify({ type: 'user', cwd: repo, sessionId: 'c-1', content: 'Fix auth bug' }),
        JSON.stringify({ type: 'assistant', cwd: repo, sessionId: 'c-1', content: 'Patched' }),
      ].join('\n'),
    );
    // Decoy credential file that must never be imported.
    writeFile(join(home, '.claude/.credentials.json'), '{"oauthToken":"secret"}');
  }

  test('imports ~/.claude history into the SQLite registry idempotently and closes each connection', async () => {
    const home = makeTempDir('usagii-import-home-');
    const repo = join(home, 'repos', 'demo-app');
    seedClaudeHistory(home, repo);
    const dbPath = join(makeTempDir('usagii-import-db-'), 'profile.sqlite');
    const setup = new Database(dbPath, { strict: true });
    runMigrations(setup, MIGRATIONS);
    setup.close();

    let opened = 0;
    let closed = 0;
    const service = new SkillsImportService({
      principalId: 'principal-test',
      userHomeDir: home,
      now: () => 1_700_000_000_000,
      openImportDb: () => {
        opened += 1;
        const db = new Database(dbPath, { strict: true });
        const close = db.close.bind(db);
        db.close = (...args: Parameters<typeof db.close>) => {
          closed += 1;
          return close(...args);
        };
        return db;
      },
    });

    const first = await roundTrip(service, importRequest);
    if (first.type !== 'projects.importExternal.result')
      throw new Error(`unexpected ${first.type}`);
    expect(first.payload).toEqual({
      projectsImported: 1,
      threadsImported: 1,
      turnsImported: 1,
      skippedDuplicates: 0,
    });

    const second = await roundTrip(service, importRequest);
    if (second.type !== 'projects.importExternal.result') {
      throw new Error(`unexpected ${second.type}`);
    }
    expect(second.payload.projectsImported).toBe(0);
    expect(second.payload.threadsImported).toBe(0);
    expect(second.payload.turnsImported).toBe(0);
    expect(second.payload.skippedDuplicates).toBeGreaterThanOrEqual(2);
    expect(opened).toBe(2);
    expect(closed).toBe(2);

    const check = new Database(dbPath, { readonly: true });
    const projects = createProjectStore(check, () => 0).listProjects();
    expect(projects.map((project) => project.rootPath)).toEqual([repo]);
    check.close();
  });

  test('concurrent imports share one in-flight run', async () => {
    let opened = 0;
    let runs = 0;
    let release: (summary: ProjectImportSummary) => void = () => {};
    const service = new SkillsImportService({
      principalId: 'principal-test',
      userHomeDir: '/home/test',
      openImportDb: () => {
        opened += 1;
        return new Database(':memory:');
      },
      importProjects: (options) => {
        runs += 1;
        expect(options.claudeDir).toBe(join('/home/test', '.claude'));
        expect(options.codexDir).toBe(join('/home/test', '.codex'));
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });

    const a = roundTrip(service, importRequest);
    const b = roundTrip(service, { ...importRequest, id: 'req-import-2' });
    await Bun.sleep(0);
    release({ projectsImported: 3, threadsImported: 4, turnsImported: 5, skippedDuplicates: 0 });
    const [replyA, replyB] = await Promise.all([a, b]);
    expect(runs).toBe(1);
    expect(opened).toBe(1);
    expect(replyA.id).toBe('req-import');
    expect(replyB.id).toBe('req-import-2');
    expect(replyB.type === 'projects.importExternal.result' && replyB.payload.turnsImported).toBe(
      5,
    );

    // A later call starts a fresh run.
    const c = roundTrip(service, importRequest);
    await Bun.sleep(0);
    release({ projectsImported: 0, threadsImported: 0, turnsImported: 0, skippedDuplicates: 9 });
    await c;
    expect(runs).toBe(2);
  });

  test('a failing import closes its connection and propagates', async () => {
    let closed = false;
    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: () => {
        const db = new Database(':memory:');
        const close = db.close.bind(db);
        db.close = (...args: Parameters<typeof db.close>) => {
          closed = true;
          return close(...args);
        };
        return db;
      },
      importProjects: async () => {
        throw new Error('disk on fire at C:\\secret\\path');
      },
    });
    await expect(
      service.handleCommand(importRequest as SkillsImportInboundMessage),
    ).rejects.toThrow();
    expect(closed).toBe(true);
  });
});

// `EnginePipeServer.listen()` applies an owner-only Windows DACL (kernel32), so the wire-level round trip
// only runs on Windows; the service-level tests above cover the same frames on every platform.
describe.skipIf(process.platform !== 'win32')('EnginePipeServer skills/import routing', () => {
  async function exchange(server: EnginePipeServer, pipe: string, raw: Message): Promise<Message> {
    await server.listen();
    try {
      const socket = net.createConnection(pipe);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', () => resolve());
        socket.once('error', reject);
      });
      const line = await new Promise<string>((resolve) => {
        let buffer = '';
        socket.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          const idx = buffer.indexOf('\n');
          if (idx !== -1) resolve(buffer.slice(0, idx));
        });
        socket.write(`${encodeMessage(raw)}\n`);
      });
      socket.destroy();
      return decodeMessage(line);
    } finally {
      await server.close();
    }
  }

  test('routes skills.list to the service and replies with skills.list.result', async () => {
    const pipe = `\\\\.\\pipe\\usagii-test-${randomUUID()}`;
    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: noDb,
      aggregate: () => [],
    });
    const reply = await exchange(
      new EnginePipeServer({ pipeName: pipe, skillsImport: service }),
      pipe,
      skillsListRequest(),
    );
    expect(reply.type).toBe('skills.list.result');
  });

  test('answers skills_import_unavailable when no service is registered', async () => {
    const pipe = `\\\\.\\pipe\\usagii-test-${randomUUID()}`;
    const reply = await exchange(new EnginePipeServer({ pipeName: pipe }), pipe, importRequest);
    expect(reply.type).toBe('error');
    if (reply.type === 'error') expect(reply.payload.code).toBe('skills_import_unavailable');
  });

  test('a throwing service answers worker_failed without leaking the message', async () => {
    const pipe = `\\\\.\\pipe\\usagii-test-${randomUUID()}`;
    const service = new SkillsImportService({
      principalId: 'principal-test',
      openImportDb: () => new Database(':memory:'),
      importProjects: async () => {
        throw new Error('C:\\secret\\path');
      },
    });
    const reply = await exchange(
      new EnginePipeServer({ pipeName: pipe, skillsImport: service }),
      pipe,
      importRequest,
    );
    expect(reply.type).toBe('error');
    if (reply.type === 'error') {
      expect(reply.payload.code).toBe('worker_failed');
      expect(reply.payload.message).not.toContain('secret');
    }
  });
});
