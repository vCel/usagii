import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRoot } from 'solid-js';
import { createEngineIpc } from '../src/lib/engine-ipc';
import { createWorkspaceSession } from '../src/lib/workspace-session';

const THREAD_UUID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const INDEX_V1 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const INDEX_V2 = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function captureInvoke() {
  const frames: Array<{ type: string; payload: Record<string, unknown> }> = [];
  const invoke = async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'engine_send' && typeof args?.rawJson === 'string') {
      const parsed = JSON.parse(args.rawJson) as {
        id: string;
        type: string;
        payload: Record<string, unknown>;
      };
      frames.push({ type: parsed.type, payload: parsed.payload });
      if (parsed.type === 'project.list') {
        return JSON.stringify({
          v: 1,
          id: parsed.id,
          type: 'project.list.result',
          payload: {
            projects: [
              {
                projectId: 'proj-1',
                name: 'usagii',
                rootPath: 'C:\\repo',
                envKind: 'windows',
                distro: null,
                defaultBranch: 'main',
                createdAt: 1,
                updatedAt: 1,
              },
            ],
            activeProjectId: 'proj-1',
          },
        });
      }
      if (parsed.type === 'git.status') {
        return JSON.stringify({
          v: 1,
          id: parsed.id,
          type: 'git.status.result',
          payload: {
            repoPath: 'C:\\repo',
            branch: 'main',
            ahead: 0,
            behind: 0,
            staged: [],
            unstaged: [],
            untracked: [],
            indexVersion: INDEX_V1,
          },
        });
      }
      if (parsed.type === 'git.diff') {
        return JSON.stringify({
          v: 1,
          id: parsed.id,
          type: 'git.diff.result',
          payload: { repoPath: 'C:\\repo', staged: false, files: [], indexVersion: INDEX_V1 },
        });
      }
      if (parsed.type === 'explorer.list') {
        return JSON.stringify({
          v: 1,
          id: parsed.id,
          type: 'explorer.list.result',
          payload: { rootPath: 'C:\\repo', relPath: '', entries: [] },
        });
      }
      if (parsed.type === 'git.hunk.apply') {
        return JSON.stringify({
          v: 1,
          id: parsed.id,
          type: 'git.mutation.result',
          payload: { applied: true, stale: false, indexVersion: INDEX_V2, oid: null },
        });
      }
    }
    throw new Error(`unexpected invoke: ${cmd}`);
  };
  return { invoke, frames };
}

describe('workspace-session thread-scoped hunk revert (R4, S1.11)', () => {
  test('applyHunk includes threadId only when provided', async () => {
    const { invoke, frames } = captureInvoke();
    const ipc = createEngineIpc(invoke);

    await createRoot(async (dispose) => {
      try {
        const session = createWorkspaceSession(ipc);
        await session.load();

        const apply = session.applyHunk as (
          mode: 'revert_hunk',
          filePath: string,
          hunkPatch?: string,
          threadId?: string,
        ) => Promise<void>;

        await apply('revert_hunk', 'src/a.ts', '@@ -1,1 +1,1 @@\n-a\n+b\n', THREAD_UUID);
        await apply('revert_hunk', 'src/b.ts', '@@ -1,1 +1,1 @@\n-c\n+d\n');

        const hunks = frames.filter((f) => f.type === 'git.hunk.apply');
        expect(hunks).toHaveLength(2);
        expect(hunks[0]?.payload.threadId).toBe(THREAD_UUID);
        expect(Object.hasOwn(hunks[1]?.payload ?? {}, 'threadId')).toBe(false);
      } finally {
        dispose();
      }
    });
  });

  test('InspectorContent passes activeThreadId to applyHunk while GitWorkspace does not', () => {
    const inspectorSrc = readFileSync(
      resolve(import.meta.dir, '../src/features/inspector/ProjectChangesAccordion.tsx'),
      'utf8',
    );
    const gitWorkspaceSrc = readFileSync(
      resolve(import.meta.dir, '../src/pages/GitWorkspace.tsx'),
      'utf8',
    );

    const inspectorCalls = inspectorSrc.match(/applyHunk\([\s\S]*?\)/g) ?? [];
    expect(inspectorCalls.length).toBeGreaterThan(0);
    expect(inspectorCalls.some((c) => c.includes('activeThreadId'))).toBe(true);

    const gitWorkspaceCalls = gitWorkspaceSrc.match(/applyHunk\([\s\S]*?\)/g) ?? [];
    expect(gitWorkspaceCalls.length).toBeGreaterThan(0);
    expect(gitWorkspaceCalls.every((c) => !c.includes('ThreadId') && !c.includes('threadId'))).toBe(
      true,
    );
  });
});
