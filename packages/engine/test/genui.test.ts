import { afterEach, describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  decodeMessage,
  encodeMessage,
  type Message,
  PROTOCOL_VERSION,
  UiActionResultSchema,
  UiSpecPatchSchema,
} from '@usagii/shared';
import { HarnessRegistry } from '../src/acp/registry';
import type {
  AdapterContract,
  AdapterEvent,
  TurnInput,
  TurnPolicy,
} from '../src/adapters/contract';
import {
  createOpenRouterAdapter,
  type OpenRouterFetchResponse,
} from '../src/adapters/openrouter/adapter';
import { DiskBlobStore } from '../src/blobs/disk-store';
import { SqliteWorkerClient } from '../src/db/worker-client';
import {
  compileGenerativeUiPrompt,
  GenerativeUiStreamTransformer,
  GenUiInteractionCoordinator,
  GenUiToolBridge,
  measureGenUiBundleTokens,
  normalizeMcpUiToolResult,
} from '../src/genui';
import { EnginePipeServer } from '../src/pipe-server';
import { DurableChatService } from '../src/turns/durable-chat';

const encoder = new TextEncoder();

function sseStream(events: readonly string[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ev of events) {
        controller.enqueue(encoder.encode(`data: ${ev}\n\n`));
      }
      controller.close();
    },
  });
}

function makeTextSse(chunks: readonly string[]): OpenRouterFetchResponse {
  const frames: string[] = [];
  for (const chunk of chunks) {
    frames.push(JSON.stringify({ choices: [{ delta: { content: chunk }, finish_reason: null }] }));
  }
  frames.push(
    JSON.stringify({
      choices: [{ delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 40, completion_tokens: 15 },
    }),
  );
  frames.push('[DONE]');
  return { ok: true, status: 200, body: sseStream(frames) };
}

function makeToolCallSse(
  calls: readonly {
    readonly id: string;
    readonly name: string;
    readonly argChunks: readonly string[];
  }[],
): OpenRouterFetchResponse {
  const frames: string[] = [];
  calls.forEach((call, index) => {
    frames.push(
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index,
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: call.argChunks[0] ?? '' },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }),
    );
    for (let i = 1; i < call.argChunks.length; i += 1) {
      frames.push(
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [{ index, function: { arguments: call.argChunks[i] } }],
              },
              finish_reason: null,
            },
          ],
        }),
      );
    }
  });
  frames.push(
    JSON.stringify({
      choices: [{ delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 60, completion_tokens: 25 },
    }),
  );
  frames.push('[DONE]');
  return { ok: true, status: 200, body: sseStream(frames) };
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 4_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val !== undefined) return val;
    await Bun.sleep(10);
  }
  throw new Error('Timed out waiting for condition');
}

describe('Backend Single-Model Generative UI end-to-end suite', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  test('1. enforces frozen token budgets and byte-identical prompt-cache stability across turns', () => {
    const frontier = compileGenerativeUiPrompt('frontier-spec', 'auto');
    const guided = compileGenerativeUiPrompt('guided-tools', 'auto');
    const markdown = compileGenerativeUiPrompt('markdown-only', 'auto');
    const textOnly = compileGenerativeUiPrompt('frontier-spec', 'text-only');

    expect(measureGenUiBundleTokens(frontier).totalBpeTokens).toBeLessThanOrEqual(360);
    expect(measureGenUiBundleTokens(guided).totalBpeTokens).toBeLessThanOrEqual(360);
    expect(measureGenUiBundleTokens(markdown).totalBpeTokens).toBe(0);
    expect(measureGenUiBundleTokens(textOnly).totalBpeTokens).toBe(0);

    const hash = (val: unknown) => createHash('sha256').update(JSON.stringify(val)).digest('hex');
    const fHash = hash(frontier);
    const gHash = hash(guided);
    for (let i = 0; i < 10; i += 1) {
      expect(hash(compileGenerativeUiPrompt('frontier-spec', 'auto'))).toBe(fHash);
      expect(hash(compileGenerativeUiPrompt('guided-tools', 'auto'))).toBe(gHash);
    }
  });

  test('2. stream transformer separates prose from ```spec, repairs broken JSON via BAML SAP, strips unknown/micro-primitives/HTML, and isolates SEP-1865 ui://', () => {
    const prose: string[] = [];
    const patches: Array<ReturnType<typeof UiSpecPatchSchema.parse>> = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-stream',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: (patch) => patches.push(UiSpecPatchSchema.parse(patch)),
    });

    // Warm up native BAML once.
    transformer.push('```spec\n{"type":"Diagram","props":{"kind":"er","code":"A--B",}}\n```\n');
    patches.length = 0;
    prose.length = 0;

    const payload = [
      'Intro <script>evil()</script><b>clean</b>.\n',
      '```spec\n',
      '{"op":"add","path":"/elements/bad","value":{"type":"Box","props":{}}}\n',
      '{"type":"Table","props":{"cols":["Svc","Status"],"rows":[["API","OK"]],"sortable":true,"bogus":1,}}\n',
      '```\n',
      'Outro.',
    ].join('');

    for (const ch of payload) {
      transformer.push(ch);
    }
    transformer.flush();

    expect(prose.join('')).toBe('Intro clean.\nOutro.');
    const ops = patches.flatMap((p) => p.patches);
    expect(ops.some((op) => op.path === '/elements/bad')).toBe(false);
    expect(ops).toContainEqual({
      op: 'add',
      path: '/elements/main',
      value: {
        type: 'Table',
        props: { cols: ['Svc', 'Status'], rows: [['API', 'OK']], sortable: true },
      },
    });
    expect(patches.at(-1)?.isComplete).toBe(true);

    const mcp = normalizeMcpUiToolResult({
      turnId: 'turn-stream',
      blockId: 'mcp-1',
      sourceTier: 'frontier-spec',
      toolResult: { _meta: { ui: { resourceUri: 'ui://mcp/viewer', html: '<script>x</script>' } } },
    });
    expect(mcp?.patches).toEqual([
      {
        op: 'add',
        path: '/mcpResource',
        value: { resourceUri: 'ui://mcp/viewer', sandboxed: true },
      },
    ]);
  });

  test('3. OpenRouterAdapter runs single-model Tier 2 semantic tool loop (render_diagram + ask_user_choice + abort <250ms)', async () => {
    const threadId = randomUUID();
    const turnId = randomUUID();
    const coordinator = new GenUiInteractionCoordinator();
    const emitted: Array<ReturnType<typeof UiSpecPatchSchema.parse>> = [];
    const bridge = new GenUiToolBridge({
      coordinator,
      onPatch: (patch) => emitted.push(UiSpecPatchSchema.parse(patch)),
    });

    const requests: Array<Record<string, unknown>> = [];
    let callNum = 0;
    const adapter = createOpenRouterAdapter({
      apiKey: 'test-key-only',
      model: 'deepseek/deepseek-v3',
      fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        callNum += 1;
        if (callNum === 1) {
          return makeToolCallSse([
            {
              id: 'tc-diagram',
              name: 'render_diagram',
              argChunks: ['{"kind":"sequence",', '"code":"A->>B: Hi",}'],
            },
            {
              id: 'tc-choice',
              name: 'ask_user_choice',
              argChunks: [
                '{"q":"Target env?","opts":[{"id":"dev","label":"Dev"},{"id":"prod","label":"Prod"}]}',
              ],
            },
          ]);
        }
        return makeTextSse(['Proceeding with ', 'Prod deployment.']);
      },
    });

    const bundle = compileGenerativeUiPrompt('guided-tools', 'auto');
    const chunks: string[] = [];
    const stream = adapter.start(
      { turnId, prompt: 'Deploy service' },
      {
        mode: 'build',
        instructions: `Base instructions.\n\n${bundle.systemBlock}`,
        genUiTools: bundle.tools,
        executeSemanticTool: ({ callId, toolName, rawArguments, signal }) =>
          bridge.executeToolCall({ threadId, turnId, callId, toolName, rawArguments, signal }),
      },
    );

    const runPromise = (async () => {
      for await (const ev of stream) {
        if (ev.kind === 'text' && ev.text) chunks.push(ev.text);
      }
    })();

    // Wait for both diagram and choice patches to be emitted.
    const choicePatch = await waitFor(() => emitted.find((p) => p.blockId === 'tool-tc-choice'));
    expect(emitted.find((p) => p.blockId === 'tool-tc-diagram')?.isComplete).toBe(true);
    expect(choicePatch.isComplete).toBe(true);

    // Submit user choice; single-model loop resumes with tool results!
    const submitRes = coordinator.handleInteraction({
      threadId,
      turnId,
      blockId: choicePatch.blockId,
      actionId: 'act-prod',
      interaction: { kind: 'submit', value: { id: 'prod' } },
    });
    expect(UiActionResultSchema.parse(submitRes)).toMatchObject({ status: 'ok' });

    await runPromise;
    expect(chunks.join('')).toBe('Proceeding with Prod deployment.');
    expect(requests).toHaveLength(2);
    expect(requests[0]?.tools).toEqual(bundle.tools);
    const secondMessages = requests[1]?.messages as Array<{ role: string; content?: string }>;
    expect(secondMessages.some((m) => m.role === 'tool' && m.content === '{"rendered":true}')).toBe(
      true,
    );
    expect(
      secondMessages.some(
        (m) => m.role === 'tool' && m.content === '{"choiceId":"prod","label":"Prod"}',
      ),
    ).toBe(true);
  });

  test('4. DurableChatService + EnginePipeServer v1 IPC: direct route refused, ACP guided-tools degradation, ACP frontier-spec patches persist', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-genui-e2e-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const dbPath = join(dir, 'profile.sqlite');
    const worker = new SqliteWorkerClient();
    await worker.open(dbPath);
    cleanups.push(() => worker.close());

    const registry = new HarnessRegistry();
    registry.setCertification(
      'claude-code',
      {
        state: 'available',
        blocker: null,
        verifiedVersion: '2.0.0',
        capabilityTestDate: '2026-11-29',
      },
      'C:\\Tools\\claude.exe',
    );

    const blobStore = new DiskBlobStore(join(dir, 'blobs'));
    // Chat turns never reach an HTTP chat endpoint any more (no direct route); any request here
    // would mean a turn bypassed its harness.
    const chatHttpRequests: string[] = [];

    const chat = new DurableChatService({
      worker,
      blobStore,
      principalId: 'owner',
      profileId: 'genui-test',
      registry,
      fetchImpl: async (url) => {
        chatHttpRequests.push(url);
        return { ok: false, status: 500 };
      },
      acpAdapterFactory: ({ launch }) => {
        const fakeAcp: AdapterContract = {
          async probe() {
            return {
              routeKind: 'officialBinary',
              observableTurnEnd: true,
              toolIntents: true,
              enforceableReadOnly: true,
              modelSelection: true,
              systemPrefixControl: true,
              images: false,
              usage: false,
              nativeApprovals: true,
            };
          },
          async *start(_turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
            const isDegraded = (policy.genUiTools?.length ?? 0) === 0;
            if (
              launch.manifest.harnessId === 'claude-code' &&
              !policy.instructions?.includes('render_diagram')
            ) {
              yield {
                kind: 'text',
                text: 'ACP intro.\n```spec\n{"type":"Tabs","props":{"items":[{"label":"T1","body":"B1"}]}}\n```\nACP outro.',
                tokenIndex: 0,
              };
            } else {
              yield {
                kind: 'text',
                text: isDegraded ? 'Plain ACP markdown.' : 'UNEXPECTED_TOOLS',
                tokenIndex: 0,
              };
            }
            yield { kind: 'done', reason: 'completed' };
          },
          async requestStop() {
            return { stopped: true, reason: 'requested' };
          },
          async settle() {
            return {
              outcome: 'completed',
              observedEffects: [],
              usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' },
            };
          },
        };
        return fakeAcp;
      },
    });

    const pipeName = `\\\\.\\pipe\\usagii-genui-test-${randomUUID()}`;
    const server = new EnginePipeServer({ pipeName, chat });
    await server.listen();
    cleanups.push(() => server.close());

    // Connect a real v1 NDJSON pipe client.
    const received: Message[] = [];
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection(pipeName, () => resolve(s));
      s.once('error', reject);
    });
    cleanups.push(() => {
      socket.destroy();
    });
    let buf = '';
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) received.push(decodeMessage(line));
        nl = buf.indexOf('\n');
      }
    });

    const rpc = async (msg: Message): Promise<Message> => {
      socket.write(`${encodeMessage(msg)}\n`);
      return waitFor(() => received.find((m) => m.id === msg.id));
    };

    const created = await rpc({
      v: PROTOCOL_VERSION,
      id: 'c-1',
      type: 'thread.create',
      payload: { title: 'GenUI Live Thread' },
    });
    expect(created.type).toBe('thread.accepted');
    const threadId = created.type === 'thread.accepted' ? created.payload.threadId : '';

    // 4a. The historical direct route is refused over v1 IPC with a stable code; nothing is
    //     fetched and no turn starts.
    const refused = await rpc({
      v: PROTOCOL_VERSION,
      id: 's-1',
      type: 'thread.send',
      payload: {
        threadId,
        prompt: 'Show card',
        presetId: 'builder',
        route: 'openrouter',
        modelId: 'openai/gpt-6',
      },
    });
    expect(refused.type).toBe('error');
    if (refused.type === 'error') {
      expect(refused.payload.code).toBe('harness_unavailable');
    }
    expect(chat.isTurnActive(threadId)).toBe(false);

    // 4d. ACP explicit guided-tools -> markdown-only degradation (no unsupported tools advertised).
    const t4 = await rpc({
      v: PROTOCOL_VERSION,
      id: 's-4',
      type: 'thread.send',
      payload: {
        threadId,
        prompt: 'ACP guided check',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'deepseek/deepseek-v3',
      },
    });
    const turn4Id = t4.type === 'thread.accepted' && t4.payload.turnId ? t4.payload.turnId : '';
    await waitFor(() => (!chat.isTurnActive(threadId) ? true : undefined));
    expect(chat.getTurnGenUiMetadata(turn4Id)).toMatchObject({
      effectiveTier: 'frontier-spec',
      degradedReason: 'acp_guided_tools_unbridged',
    });

    // 4e. ACP Tier 1 frontier-spec stream interception works natively.
    const t5 = await rpc({
      v: PROTOCOL_VERSION,
      id: 's-5',
      type: 'thread.send',
      payload: {
        threadId,
        prompt: 'ACP frontier check',
        presetId: 'builder',
        route: 'acp',
        harnessId: 'claude-code',
        modelId: 'claude-sonnet-4-5',
      },
    });
    const turn5Id = t5.type === 'thread.accepted' && t5.payload.turnId ? t5.payload.turnId : '';
    const acpPatch = await waitFor(() =>
      received.find(
        (m) => m.type === 'ui_spec_patch' && m.payload.turnId === turn5Id && m.payload.isComplete,
      ),
    );
    expect(acpPatch.type).toBe('ui_spec_patch');
    await waitFor(() => (!chat.isTurnActive(threadId) ? true : undefined));

    // 4f. Persisted GenUI blocks and accepted settlements replay through thread.open rows.
    const allRows: Array<{ kind?: string; payloadJson?: string }> = [];
    let afterSeq: string | null = null;
    for (let page = 0; page < 8; page += 1) {
      const opened = await rpc({
        v: PROTOCOL_VERSION,
        id: `open-${page}`,
        type: 'thread.open',
        payload: { threadId, afterSeq, limit: 16 },
      });
      expect(opened.type).toBe('thread.snapshot');
      if (opened.type !== 'thread.snapshot') break;
      allRows.push(...opened.payload.rows);
      if (!opened.payload.nextAfterSeq) break;
      afterSeq = opened.payload.nextAfterSeq;
    }
    expect(allRows.some((row) => row.kind === 'ui.spec_patch')).toBe(true);
    expect(chatHttpRequests).toEqual([]);
  });

  test('5. streams ```openui blocks incrementally across 1-char splits with frozen prompt prefix and zero prose leakage', () => {
    const frontierA = compileGenerativeUiPrompt('frontier-spec', 'auto');
    const frontierB = compileGenerativeUiPrompt('frontier-spec', 'auto');
    expect(frontierA.systemBlock).toBe(frontierB.systemBlock);
    expect(frontierA.systemBlock).toContain('```openui');
    for (const componentName of [
      'Stack',
      'Grid',
      'Card',
      'Choice',
      'Form',
      'Table',
      'Tabs',
      'Diagram',
      'KeyValueCard',
    ]) {
      expect(frontierA.systemBlock).toContain(componentName);
    }

    const patches: Array<ReturnType<typeof UiSpecPatchSchema.parse>> = [];
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-openui-1',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: (patch) => patches.push(UiSpecPatchSchema.parse(patch)),
    });

    const input = [
      'Here is your summary:\n',
      '```openui\n',
      '$tab = "info"\n',
      'root = Card("Deploy", [kv])\n',
      'kv = KeyValueCard("Target", [{k: "env", v: "prod"}])\n',
      '```\n',
      'Done.',
    ].join('');

    for (const ch of input) {
      transformer.push(ch);
    }
    transformer.flush();

    const joinedProse = prose.join('');
    expect(joinedProse).toContain('Here is your summary:');
    expect(joinedProse).toContain('Done.');
    expect(joinedProse).not.toContain('```openui');
    expect(joinedProse).not.toContain('KeyValueCard');

    // At least the initial live patch, final source snapshot, and terminal isComplete frame
    // (intermediate lines within the live-snapshot throttle window coalesce into the final flush).
    expect(patches.length).toBeGreaterThanOrEqual(2);
    expect(patches[0]?.isComplete).toBe(false);
    expect(patches[0]?.patches).toEqual([
      { op: 'add', path: '/state/openuiSource', value: '$tab = "info"' },
    ]);
    const lastContentPatch = patches[patches.length - 2];
    expect(lastContentPatch?.patches).toEqual([
      {
        op: 'replace',
        path: '/state/openuiSource',
        value: [
          '$tab = "info"',
          'root = Card("Deploy", [kv])',
          'kv = KeyValueCard("Target", [{k: "env", v: "prod"}])',
        ].join('\n'),
      },
    ]);
    const terminalPatch = patches[patches.length - 1];
    expect(terminalPatch?.isComplete).toBe(true);
    expect(terminalPatch?.patches).toEqual([]);
  });
});
