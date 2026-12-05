import { describe, expect, test } from 'bun:test';
import { PassThrough } from 'node:stream';
import { parseEngineArgs } from '../src/cli-args';
import {
  buildSpawnBridgeMcpEntry,
  buildSpawnSubagentMcpTool,
  createMcpSpawnBridgeHandler,
  MCP_SPAWN_BRIDGE_MAX_IN_FLIGHT_CALLS,
  MCP_SPAWN_BRIDGE_MAX_LINE_BYTES,
  runMcpSpawnBridge,
  SPAWN_SUBAGENT_MCP_TOOL,
  SUBAGENT_BRIDGE_MAX_PARALLEL_ENV,
  SUBAGENT_BRIDGE_PIPE_ENV,
  SUBAGENT_BRIDGE_SERVER_NAME,
  SUBAGENT_BRIDGE_TOKEN_ENV,
} from '../src/orchestrator/mcp-spawn-bridge';

describe('ACP stdio MCP spawn bridge (R7)', () => {
  test('parseEngineArgs recognizes --mcp-spawn-bridge without requiring --pipe', () => {
    const parsed = parseEngineArgs(['--mcp-spawn-bridge']);
    expect(parsed.mcpSpawnBridge).toBe(true);
    expect(parsed.pipeName).toBeUndefined();
    expect(parsed.version).toBe(false);
  });

  test('buildSpawnBridgeMcpEntry builds dev and standalone argv entries with env secrets', () => {
    const dev = buildSpawnBridgeMcpEntry({
      pipeName: '\\\\.\\pipe\\usagii-test',
      token: 'secret-tok-1234567890',
      standalone: false,
      execPath: 'C:/bun/bun.exe',
      mainEntryPath: 'C:/repo/packages/engine/src/main.ts',
    });
    expect(dev.name).toBe(SUBAGENT_BRIDGE_SERVER_NAME);
    expect(dev.command).toBe('C:/bun/bun.exe');
    expect(dev.args).toEqual(['C:/repo/packages/engine/src/main.ts', '--mcp-spawn-bridge']);
    expect(dev.env).toEqual({
      [SUBAGENT_BRIDGE_PIPE_ENV]: '\\\\.\\pipe\\usagii-test',
      [SUBAGENT_BRIDGE_TOKEN_ENV]: 'secret-tok-1234567890',
    });

    const exe = buildSpawnBridgeMcpEntry({
      pipeName: '\\\\.\\pipe\\usagii-test',
      token: 'secret-tok-1234567890',
      standalone: true,
      execPath: 'C:/app/usagii-engine.exe',
    });
    expect(exe.command).toBe('C:/app/usagii-engine.exe');
    expect(exe.args).toEqual(['--mcp-spawn-bridge']);
  });

  test('maxParallel (1..4) is carried in env and stated in the tool description', async () => {
    const entry = buildSpawnBridgeMcpEntry({
      pipeName: 'p',
      token: 't',
      maxParallel: 2,
      standalone: true,
      execPath: 'x',
    });
    expect(entry.env?.[SUBAGENT_BRIDGE_MAX_PARALLEL_ENV]).toBe('2');
    const invalid = buildSpawnBridgeMcpEntry({
      pipeName: 'p',
      token: 't',
      maxParallel: 9,
      standalone: true,
      execPath: 'x',
    });
    expect(invalid.env?.[SUBAGENT_BRIDGE_MAX_PARALLEL_ENV]).toBeUndefined();

    expect(SPAWN_SUBAGENT_MCP_TOOL.description).toContain('up to 4');
    expect(SPAWN_SUBAGENT_MCP_TOOL.description).toContain('Default to ONE worker');
    expect(SPAWN_SUBAGENT_MCP_TOOL.description).toContain('disjoint claimFilePaths');
    expect(SPAWN_SUBAGENT_MCP_TOOL.description).toContain('max_parallel_exceeded');
    expect(buildSpawnSubagentMcpTool(3).description).toContain('Max parallel workers: 3.');
    expect(buildSpawnSubagentMcpTool(1).description).toContain('1 (sequential only)');
    expect(buildSpawnSubagentMcpTool(3).inputSchema).toEqual(SPAWN_SUBAGENT_MCP_TOOL.inputSchema);

    const handle = createMcpSpawnBridgeHandler(
      async () => ({ ok: true, status: 'completed', summary: '' }),
      { maxParallel: 2 },
    );
    const listed = JSON.parse(
      (await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))) ?? '{}',
    ) as { result: { tools: Array<{ description: string }> } };
    expect(listed.result.tools[0]?.description).toContain('Max parallel workers: 2.');
  });

  test('MCP handler exposes strictly spawn_subagent and rejects any other tool or method', async () => {
    const received: unknown[] = [];
    const handle = createMcpSpawnBridgeHandler(async (req) => {
      received.push(req);
      return {
        ok: true,
        runId: 'sub-1',
        status: 'completed',
        summary: 'Mapped 2 call sites.',
        returnTokens: 12,
      };
    });

    const init = JSON.parse(
      (await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }))) ?? '',
    );
    expect(init.result.serverInfo.name).toBe(SUBAGENT_BRIDGE_SERVER_NAME);

    expect(
      await handle(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })),
    ).toBeNull();

    const list = JSON.parse(
      (await handle(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }))) ?? '',
    );
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['spawn_subagent']);

    const unknownTool = JSON.parse(
      (await handle(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'exec_shell', arguments: {} },
        }),
      )) ?? '',
    );
    expect(unknownTool.error.code).toBe(-32601);

    const okCall = JSON.parse(
      (await handle(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'spawn_subagent',
            arguments: {
              profileId: 'explore',
              task: 'Find warm switch sites',
              stepLabels: ['Scan', 'Summarize'],
            },
          },
        }),
      )) ?? '',
    );
    expect(okCall.result.isError).toBe(false);
    expect(okCall.result.content[0].text).toBe('Mapped 2 call sites.');
    expect(received).toHaveLength(1);
  });

  test('runMcpSpawnBridge processes newline-delimited JSON-RPC over stdio streams', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let collected = '';
    output.on('data', (chunk: Buffer) => {
      collected += chunk.toString('utf8');
    });

    const run = runMcpSpawnBridge({
      input,
      output,
      transport: async () => ({
        ok: true,
        runId: 'sub-stream-1',
        status: 'completed',
        summary: 'Done',
      }),
    });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })}\n`);
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'spawn_subagent', arguments: { profileId: 'explore', task: 'Check' } },
      })}\n`,
    );
    input.end();
    await run;

    const lines = collected
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0].result.tools).toHaveLength(1);
    expect(lines[1].result.content[0].text).toBe('Done');
  });
});

function startBridge(
  options: Omit<Parameters<typeof runMcpSpawnBridge>[0] & object, 'input' | 'output'>,
) {
  const input = new PassThrough();
  const output = new PassThrough();
  let collected = '';
  output.on('data', (chunk: Buffer) => {
    collected += chunk.toString('utf8');
  });
  const run = runMcpSpawnBridge({ ...options, input, output });
  const lines = () =>
    collected
      .split('\n')
      .filter((l) => l.length > 0)
      .map((l) => JSON.parse(l));
  return { input, run, lines };
}

const callLine = (id: number, task: string) =>
  `${JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'spawn_subagent', arguments: { profileId: 'explore', task } },
  })}\n`;

describe('runMcpSpawnBridge concurrency and caps', () => {
  test('tools/call requests run concurrently: both start before either finishes', async () => {
    const started: string[] = [];
    const finished: string[] = [];
    const releases: Array<() => void> = [];
    const { input, run, lines } = startBridge({
      transport: (req) =>
        new Promise((resolveReply) => {
          started.push(req.task);
          releases.push(() => {
            finished.push(req.task);
            resolveReply({ ok: true, status: 'completed', summary: `done ${req.task}` });
          });
        }),
    });

    input.write(callLine(1, 'slow'));
    input.write(callLine(2, 'fast'));
    await Bun.sleep(20);
    expect(started).toEqual(['slow', 'fast']);
    expect(finished).toEqual([]);

    releases[1]?.();
    await Bun.sleep(10);
    releases[0]?.();
    input.end();
    await run;

    const out = lines();
    expect(out.map((l) => l.id)).toEqual([2, 1]);
    expect(out[0].result.content[0].text).toBe('done fast');
    expect(out[1].result.content[0].text).toBe('done slow');
  });

  test('a throwing handler yields an error for that id and does not block later lines', async () => {
    let calls = 0;
    const { input, run, lines } = startBridge({
      transport: async () => ({ ok: true, status: 'completed', summary: 'x' }),
      handler: async (line) => {
        calls += 1;
        const req = JSON.parse(line) as { id?: number };
        if (req.id === 1) throw new Error('boom');
        if (req.id === undefined) throw new Error('notification boom');
        return JSON.stringify({ jsonrpc: '2.0', id: req.id, result: {} });
      },
    });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })}\n`);
    input.end();
    await run;

    expect(calls).toBe(3);
    const out = lines();
    expect(out).toHaveLength(2);
    const byId = new Map(out.map((l) => [l.id, l]));
    expect(byId.get(1).error.code).toBe(-32603);
    expect(byId.get(2).result).toEqual({});
  });

  test('an oversize line is rejected with id null and later lines still work', async () => {
    const { input, run, lines } = startBridge({
      maxLineBytes: 256,
      transport: async () => ({ ok: true, status: 'completed', summary: 'ok' }),
    });

    // Oversize line delivered across several chunks so it must be discarded while streaming.
    input.write('{"jsonrpc":"2.0","id":9,"method":"tools/list","pad":"');
    input.write('x'.repeat(200));
    input.write('y'.repeat(200));
    input.write('"}\n');
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })}\n`);
    input.end();
    await run;

    const out = lines();
    expect(out).toHaveLength(2);
    expect(out[0].id).toBeNull();
    expect(out[0].error.code).toBe(-32600);
    expect(out[1].id).toBe(3);
    expect(out[1].result.tools).toHaveLength(1);
  });

  test('exceeding the in-flight tools/call cap returns an error result instead of hanging', async () => {
    const releases: Array<() => void> = [];
    let started = 0;
    const { input, run, lines } = startBridge({
      maxInFlightCalls: 2,
      transport: (req) =>
        new Promise((resolveReply) => {
          started += 1;
          releases.push(() =>
            resolveReply({ ok: true, status: 'completed', summary: `done ${req.task}` }),
          );
        }),
    });

    input.write(callLine(1, 'a'));
    input.write(callLine(2, 'b'));
    input.write(callLine(3, 'c'));
    await Bun.sleep(20);
    expect(started).toBe(2);
    let out = lines();
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe(3);
    expect(out[0].result.isError).toBe(true);

    for (const release of releases) release();
    input.end();
    await run;
    out = lines();
    expect(out.map((l) => Number(l.id)).sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  test('stdin end waits for in-flight calls to write before resolving', async () => {
    let release: (() => void) | undefined;
    const { input, run, lines } = startBridge({
      transport: () =>
        new Promise((resolveReply) => {
          release = () => resolveReply({ ok: true, status: 'completed', summary: 'late' });
        }),
    });
    input.write(callLine(1, 'late'));
    input.end();
    let resolved = false;
    void run.then(() => {
      resolved = true;
    });
    await Bun.sleep(20);
    expect(resolved).toBe(false);
    release?.();
    await run;
    expect(lines()[0].result.content[0].text).toBe('late');
  });

  test('exports default caps', () => {
    expect(MCP_SPAWN_BRIDGE_MAX_LINE_BYTES).toBe(1024 * 1024);
    expect(MCP_SPAWN_BRIDGE_MAX_IN_FLIGHT_CALLS).toBe(8);
  });
});
