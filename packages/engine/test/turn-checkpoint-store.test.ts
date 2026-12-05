import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorktreeBroker } from '../src/acp/worktree-broker';
import { createOpenRouterAdapter } from '../src/adapters/openrouter/adapter';
import { TurnCheckpointStore } from '../src/checkpoints/turn-checkpoint-store';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('TurnCheckpointStore & OpenRouterAdapter tool-boundary steer', () => {
  test('captures first-touch pre-edit snapshots via WorktreeBroker and rewinds without touching unrelated dirty files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-ckpt-'));
    tempDirs.push(root);

    const existingFile = join(root, 'src.ts');
    const unrelatedDirty = join(root, 'dirty.txt');
    const newFile = join(root, 'created.ts');
    writeFileSync(existingFile, 'export const v = 1;\n', 'utf8');
    writeFileSync(unrelatedDirty, 'keep me dirty\n', 'utf8');

    const store = new TurnCheckpointStore();
    const broker = new WorktreeBroker({
      worktreeRoot: root,
      authorizeMutation: async () => true,
      onBeforeWrite: (safePath) => {
        store.capturePreEdit({
          threadId: 'thread-1',
          turnId: 'turn-1',
          worktreeRoot: root,
          filePath: safePath,
        });
      },
    });

    // Mutate existing file twice in the same turn + create a brand-new file
    await broker.writeTextFile({ path: 'src.ts', content: 'export const v = 2;\n' });
    await broker.writeTextFile({ path: 'src.ts', content: 'export const v = 3;\n' });
    await broker.writeTextFile({ path: 'created.ts', content: 'export const added = true;\n' });

    expect(readFileSync(existingFile, 'utf8')).toBe('export const v = 3;\n');
    expect(existsSync(newFile)).toBe(true);
    expect(store.listTurnCheckpoints('thread-1', root)).toHaveLength(1);

    const res = store.rewindTurn({ threadId: 'thread-1', turnId: 'turn-1', worktreeRoot: root });
    expect(res.rewound).toBe(true);
    expect(res.restoredFiles).toEqual(['src.ts']);
    expect(res.removedFiles).toEqual(['created.ts']);

    expect(readFileSync(existingFile, 'utf8')).toBe('export const v = 1;\n');
    expect(existsSync(newFile)).toBe(false);
    expect(readFileSync(unrelatedDirty, 'utf8')).toBe('keep me dirty\n');

    const missing = store.rewindTurn({
      threadId: 'thread-1',
      turnId: 'turn-missing',
      worktreeRoot: root,
    });
    expect(missing).toEqual({ rewound: false, restoredFiles: [], removedFiles: [] });
  });

  test('a turn-created file that is now a directory is skipped with a reason, not deleted', () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-ckpt-dir-'));
    tempDirs.push(root);
    writeFileSync(join(root, 'src.ts'), 'v1', 'utf8');
    const store = new TurnCheckpointStore();
    for (const filePath of ['src.ts', 'created']) {
      store.capturePreEdit({ threadId: 't', turnId: 'turn-1', worktreeRoot: root, filePath });
    }
    writeFileSync(join(root, 'src.ts'), 'v2', 'utf8');
    mkdirSync(join(root, 'created'));
    writeFileSync(join(root, 'created', 'inner.txt'), 'keep', 'utf8');

    const res = store.rewindTurn({ threadId: 't', turnId: 'turn-1', worktreeRoot: root });
    expect(res.rewound).toBe(false);
    expect(res.restoredFiles).toEqual(['src.ts']);
    expect(res.removedFiles).toEqual([]);
    expect(res.skippedFiles).toEqual(['created']);
    expect(res.skippedReasons?.created).toContain('now_a_directory');
    expect(readFileSync(join(root, 'created', 'inner.txt'), 'utf8')).toBe('keep');
    expect(readFileSync(join(root, 'src.ts'), 'utf8')).toBe('v1');

    const ranged = store.rewindFromTurn({ threadId: 't', turnId: 'turn-1', worktreeRoot: root });
    expect(ranged.skippedFiles).toEqual(['created']);
    expect(ranged.skippedReasons?.created).toContain('now_a_directory');
  });

  test('hasTurnCheckpoint and rewindFromTurn restore earliest snapshot across multiple turns', async () => {
    const root = mkdtempSync(join(tmpdir(), 'usagii-ckpt-range-'));
    tempDirs.push(root);

    const fileA = join(root, 'a.ts');
    writeFileSync(fileA, 'v0\n', 'utf8');

    const store = new TurnCheckpointStore();
    store.capturePreEdit({
      threadId: 't-range',
      turnId: 'turn-1',
      worktreeRoot: root,
      filePath: fileA,
    });
    writeFileSync(fileA, 'v1\n', 'utf8');
    await new Promise((r) => setTimeout(r, 5));
    store.capturePreEdit({
      threadId: 't-range',
      turnId: 'turn-2',
      worktreeRoot: root,
      filePath: fileA,
    });
    writeFileSync(fileA, 'v2\n', 'utf8');

    expect(store.hasTurnCheckpoint('t-range', 'turn-1', root)).toBe(true);
    expect(store.hasTurnCheckpoint('t-range', 'turn-missing', root)).toBe(false);

    const convOnly = store.rewindFromTurn({
      threadId: 't-range',
      turnId: 'turn-1',
      worktreeRoot: root,
      scope: 'conversation',
    });
    expect(convOnly.rewound).toBe(true);
    expect(convOnly.turnsIncluded).toBe(2);
    expect(readFileSync(fileA, 'utf8')).toBe('v2\n');

    const both = store.rewindFromTurn({
      threadId: 't-range',
      turnId: 'turn-1',
      worktreeRoot: root,
      scope: 'both',
    });
    expect(both.rewound).toBe(true);
    expect(both.restoredFiles).toEqual(['a.ts']);
    expect(readFileSync(fileA, 'utf8')).toBe('v0\n');
  });

  test('OpenRouterAdapter injects drained steer notes at tool boundary without mutating static system prefix', async () => {
    const requestBodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    let callCount = 0;

    const sseResponse = (chunks: string[]) => ({
      ok: true,
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          const enc = new TextEncoder();
          for (const c of chunks) controller.enqueue(enc.encode(c));
          controller.close();
        },
      }),
    });

    const adapter = createOpenRouterAdapter({
      model: 'openai/gpt-4.1-mini',
      apiKey: () => 'sk-or-test',
      fetchImpl: async (_url, init) => {
        callCount += 1;
        requestBodies.push(
          JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: unknown }> },
        );
        if (callCount === 1) {
          return sseResponse([
            `data: ${JSON.stringify({
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_1',
                        function: { name: 'render_diagram', arguments: '{"title":"Flow"}' },
                      },
                    ],
                  },
                  finish_reason: 'tool_calls',
                },
              ],
            })}\n\n`,
            'data: [DONE]\n\n',
          ]);
        }
        return sseResponse([
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Steered answer.' }, finish_reason: 'stop' }],
          })}\n\n`,
          'data: [DONE]\n\n',
        ]);
      },
    });

    let steerDrained = false;
    const events: string[] = [];
    for await (const ev of adapter.start(
      { turnId: 'turn-steer-1', prompt: 'Draw flow', seed: 1 },
      {
        mode: 'build',
        instructions: 'STATIC_SYSTEM_PREFIX',
        genUiTools: [
          {
            type: 'function',
            function: {
              name: 'render_diagram',
              parameters: { type: 'object', properties: { title: { type: 'string' } } },
            },
          },
        ],
        executeSemanticTool: async () => ({ rendered: true }),
        drainSteerNotes: () => {
          if (steerDrained) return null;
          steerDrained = true;
          return '[Mid-stream steer 1]: Use horizontal layout';
        },
      },
    )) {
      if (ev.kind === 'text') events.push(ev.text);
    }

    expect(events.join('')).toBe('Steered answer.');
    expect(requestBodies).toHaveLength(2);
    // Prompt cache: system prefix in messages[0] is identical across rounds.
    expect(requestBodies[1]?.messages[0]).toEqual(requestBodies[0]?.messages[0]);
    // Steer note injected right after the tool response message.
    const msgs = requestBodies[1]?.messages ?? [];
    const last = msgs[msgs.length - 1];
    expect(last).toEqual({
      role: 'user',
      content: '[Mid-stream steer 1]: Use horizontal layout',
    });
  });
});
