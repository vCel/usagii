import { describe, expect, test } from 'bun:test';
import type { TurnPolicy as AdapterTurnPolicy } from '../src/adapters/contract';

/**
 * S2.12 RED: the direct-key OpenRouter adapter does not exist yet. The future
 * factory is resolved through a string-variable dynamic import and exercised
 * through a local typed port with an injectable fetch and body, so TypeScript
 * stays green while bun test fails RED on the absent factory. No network, real
 * credentials, global mocks or sleep-based abort assertions are used.
 */

interface AdapterCapabilities {
  readonly routeKind: 'officialBinary' | 'directKey' | 'local';
  readonly observableTurnEnd: boolean;
  readonly toolIntents: boolean;
  readonly enforceableReadOnly: boolean;
  readonly modelSelection: boolean;
  readonly systemPrefixControl: boolean;
  readonly images: boolean;
  readonly usage: boolean;
  readonly nativeApprovals: boolean;
}
interface TurnInput {
  readonly turnId: string;
  readonly prompt: string;
  readonly seed?: number;
}
interface TurnPolicy {
  readonly mode: 'ask' | 'plan' | 'build' | 'review';
  readonly maxTokens?: number;
  readonly executeSemanticTool?: AdapterTurnPolicy['executeSemanticTool'];
}
type AdapterEvent =
  | { readonly kind: 'text'; readonly text: string; readonly tokenIndex: number }
  | { readonly kind: 'thought'; readonly text: string; readonly ordinal: number }
  | { readonly kind: 'done'; readonly reason: 'completed' | 'stopped' };
interface StopStatus {
  readonly stopped: boolean;
  readonly reason: 'requested' | 'already_done';
}
interface UsageReport {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly provenance: 'reported' | 'estimated' | 'unavailable';
}
interface SettleResult {
  readonly outcome: 'completed' | 'stopped';
  readonly observedEffects: readonly string[];
  readonly usage: UsageReport;
}
interface AdapterPort {
  probe(): Promise<AdapterCapabilities>;
  start(turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent>;
  requestStop(): Promise<StopStatus>;
  settle(): Promise<SettleResult>;
}

/** A request captured by the injected fetch. */
interface CapturedRequest {
  url: string;
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
    redirect?: string;
    [k: string]: unknown;
  };
}

/** A body whose chunks and abort can be driven deterministically by the test. */
interface FakeBody {
  stream: ReadableStream<Uint8Array>;
  enqueue(text: string): void;
  close(): void;
  error(e: unknown): void;
  aborted(): boolean;
}

interface FetchResponse {
  ok: boolean;
  status: number;
  headers: Record<string, string>;
  body: ReadableStream<Uint8Array> | null;
  json?: () => Promise<unknown>;
}

interface OpenRouterFactoryOptions {
  apiKey: string | (() => string | undefined);
  fetchImpl: (url: string, init?: Record<string, unknown>) => Promise<FetchResponse>;
  now?: () => number;
  timeoutMs?: number;
}

interface OpenRouterModule {
  createOpenRouterAdapter(options: OpenRouterFactoryOptions): AdapterPort;
  OPENROUTER_ENDPOINT: string;
  OPENROUTER_MODEL: string;
  BUILDER_INSTRUCTIONS: string;
  REVIEWER_INSTRUCTIONS: string;
}

const modulePath = '../src/adapters/openrouter/adapter';

async function loadFactory(): Promise<OpenRouterModule> {
  return (await import(modulePath)) as OpenRouterModule;
}

function makeBody(): FakeBody {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let aborted = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      aborted = true;
    },
  });
  const encoder = new TextEncoder();
  return {
    stream,
    enqueue(text) {
      controller?.enqueue(encoder.encode(text));
    },
    close() {
      controller?.close();
    },
    error(e) {
      controller?.error(e);
    },
    aborted() {
      return aborted;
    },
  };
}

function sseFrame(payload: string): string {
  return `data: ${payload}\n\n`;
}

function delta(text: string, _index: number): string {
  return sseFrame(
    JSON.stringify({
      choices: [{ delta: { content: text }, finish_reason: null, index: 0 }],
    }),
  );
}

function terminal(reason: 'stop' | 'length'): string {
  return sseFrame(
    JSON.stringify({
      choices: [{ delta: {}, finish_reason: reason, index: 0 }],
      usage: { prompt_tokens: 12, completion_tokens: 7 },
    }),
  );
}

function makeFetch(opts: {
  body: FakeBody;
  captured: CapturedRequest[];
  status?: number;
  ok?: boolean;
  headers?: Record<string, string>;
}): (url: string, init?: Record<string, unknown>) => Promise<FetchResponse> {
  return async (url, init) => {
    opts.captured.push({ url, init: (init ?? {}) as CapturedRequest['init'] });
    return {
      ok: opts.ok ?? true,
      status: opts.status ?? 200,
      headers: opts.headers ?? { 'content-type': 'text/event-stream' },
      body: opts.body.stream,
    };
  };
}

const KEY = 'sk-probe-only-not-real';
const buildPolicy = { mode: 'build' as const };
const reviewPolicy = { mode: 'review' as const };

describe('S2.12 OpenRouter direct-key adapter (RED until S2.16)', () => {
  test('uses the fixed HTTPS endpoint and model with a Bearer-only header and no tools or redirects', async () => {
    const m = await loadFactory();
    const body = makeBody();
    const captured: CapturedRequest[] = [];
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: makeFetch({ body, captured }),
    });
    const running = adapter.start({ turnId: 't1', prompt: 'hello', seed: 1 }, buildPolicy);
    body.enqueue(terminal('stop') + 'data: [DONE]\n\n');
    body.close();
    for await (const _ev of running) {
      // drain
    }
    expect(m.OPENROUTER_ENDPOINT).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(m.OPENROUTER_MODEL).toBe('openai/gpt-4.1-mini');
    expect(captured).toHaveLength(1);
    const req = captured[0];
    expect(req?.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    const headers = req?.init.headers ?? {};
    expect(headers.Authorization ?? headers.authorization).toBe(`Bearer ${KEY}`);
    expect(
      Object.keys(headers).some((h) => /key|token/i.test(h) && !/authorization/i.test(h)),
    ).toBe(false);
    expect(req?.init.redirect).toBe('error');
    const parsed = JSON.parse((req?.init.body as string) ?? '{}');
    expect(parsed.model).toBe('openai/gpt-4.1-mini');
    expect(parsed.tools).toBeUndefined();
    expect(parsed.stream).toBe(true);
  });

  test('frozen Builder and Reviewer instruction messages are exact and role-ordered', async () => {
    const m = await loadFactory();
    for (const [policy, instructions] of [
      [buildPolicy, m.BUILDER_INSTRUCTIONS],
      [reviewPolicy, m.REVIEWER_INSTRUCTIONS],
    ] as const) {
      const body = makeBody();
      const captured: CapturedRequest[] = [];
      const adapter = m.createOpenRouterAdapter({
        apiKey: KEY,
        fetchImpl: makeFetch({ body, captured }),
      });
      const running = adapter.start({ turnId: 't1', prompt: 'hi', seed: 1 }, policy);
      body.enqueue(terminal('stop') + 'data: [DONE]\n\n');
      body.close();
      for await (const _ev of running) {
        // drain
      }
      const parsed = JSON.parse((captured[0]?.init.body as string) ?? '{}');
      expect(parsed.messages[0]).toEqual({ role: 'system', content: instructions });
      expect(parsed.messages.at(-1)).toEqual({ role: 'user', content: 'hi' });
    }
    expect(m.BUILDER_INSTRUCTIONS).toBe(
      'Answer as Builder. Provide practical implementation guidance in chat only.',
    );
    expect(m.REVIEWER_INSTRUCTIONS).toBe(
      'Answer as Reviewer. Review for defects and risks in chat only.',
    );
  });

  test('bounded conversation context retains newest whole turns within 32 KiB', async () => {
    const m = await loadFactory();
    const body = makeBody();
    const captured: CapturedRequest[] = [];
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: makeFetch({ body, captured }),
    });
    const context = Array.from({ length: 40 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `turn ${i} ${'x'.repeat(2000)}`,
    }));
    const running = adapter.start({ turnId: 't1', prompt: 'latest', seed: 1 }, {
      mode: 'build',
      context,
      uiAnswerDelta: ['just submitted'],
    } as TurnPolicy & { context: typeof context });
    body.enqueue(terminal('stop') + 'data: [DONE]\n\n');
    body.close();
    for await (const _ev of running) {
      // drain
    }
    const parsed = JSON.parse((captured[0]?.init.body as string) ?? '{}');
    const serialized = JSON.stringify(parsed.messages);
    expect(new TextEncoder().encode(serialized).length).toBeLessThanOrEqual(32 * 1024);
    expect(parsed.messages.slice(-2)).toEqual([
      { role: 'user', content: 'just submitted' },
      { role: 'user', content: 'latest' },
    ]);
  });

  test('split UTF-8 and SSE line/chunk boundaries yield ordered text and one completion', async () => {
    const m = await loadFactory();
    const body = makeBody();
    const captured: CapturedRequest[] = [];
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: makeFetch({ body, captured }),
    });
    const running = adapter.start({ turnId: 't1', prompt: 'hi', seed: 1 }, buildPolicy);
    const text = 'héllo 世界 🌊';
    const bytes = Array.from(new TextEncoder().encode(text));
    const frame = delta(text, 0) + terminal('stop') + 'data: [DONE]\n\n';
    const parts = [frame.slice(0, 7), frame.slice(7, 19), frame.slice(19, 40), frame.slice(40)];
    for (const p of parts) body.enqueue(p);
    body.close();
    const events: AdapterEvent[] = [];
    for await (const ev of running) events.push(ev);
    expect(
      events
        .filter((e) => e.kind === 'text')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).toBe(text);
    expect(events.filter((e) => e.kind === 'done')).toHaveLength(1);
    expect(bytes.length).toBeGreaterThan(0);
  });

  test('absent usage reports unavailable; reported counts stay exact', async () => {
    const m = await loadFactory();
    const run = async (withUsage: boolean): Promise<SettleResult> => {
      const body = makeBody();
      const captured: CapturedRequest[] = [];
      const adapter = m.createOpenRouterAdapter({
        apiKey: KEY,
        fetchImpl: makeFetch({ body, captured }),
      });
      const running = adapter.start({ turnId: 't1', prompt: 'hi', seed: 1 }, buildPolicy);
      const payload = withUsage
        ? {
            choices: [{ delta: {}, finish_reason: 'stop', index: 0 }],
            usage: { prompt_tokens: 12, completion_tokens: 7 },
          }
        : { choices: [{ delta: {}, finish_reason: 'stop', index: 0 }] };
      body.enqueue(sseFrame(JSON.stringify(payload)) + 'data: [DONE]\n\n');
      body.close();
      for await (const _ev of running) {
        // drain
      }
      return adapter.settle();
    };
    const without = await run(false);
    expect(without.usage.provenance).toBe('unavailable');
    const withUsage = await run(true);
    expect(withUsage.usage.provenance).toBe('reported');
    expect(withUsage.usage.inputTokens).toBe(12);
    expect(withUsage.usage.outputTokens).toBe(7);
  });

  test('missing key performs no request', async () => {
    const m = await loadFactory();
    const captured: CapturedRequest[] = [];
    const adapter = m.createOpenRouterAdapter({
      apiKey: () => undefined,
      fetchImpl: async (url, init) => {
        captured.push({ url, init: (init ?? {}) as CapturedRequest['init'] });
        return { ok: true, status: 200, headers: {}, body: makeBody().stream };
      },
    });
    await adapter.probe();
    expect(captured).toHaveLength(0);
  });

  for (const [name, response] of [
    ['401', { status: 401, ok: false }],
    ['403', { status: 403, ok: false }],
    ['429', { status: 429, ok: false }],
    ['redirect', { status: 302, ok: false, headers: { location: 'https://evil.example' } }],
  ] as const) {
    test(`${name} maps to a fixed safe code with no request body echoed`, async () => {
      const m = await loadFactory();
      let caught: unknown;
      const adapter = m.createOpenRouterAdapter({
        apiKey: KEY,
        fetchImpl: async () => ({
          ok: response.ok,
          status: response.status,
          headers: (response.headers ?? {}) as Record<string, string>,
          body: null,
        }),
      });
      try {
        for await (const _ev of adapter.start(
          { turnId: 't1', prompt: 'secret-prompt', seed: 1 },
          buildPolicy,
        )) {
          // drain
        }
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      const code = (caught as { code?: string })?.code;
      expect(code).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(JSON.stringify(caught)).not.toContain('secret-prompt');
      expect(JSON.stringify(caught)).not.toContain(KEY);
    });
  }

  for (const [name, payload] of [
    ['truncated', delta('partial', 0)],
    ['terminal-without-done', terminal('stop')],
    ['malformed', 'data: {not-json}\n\n'],
    ['oversized', delta('x'.repeat(20_000), 0)],
    ['provider-error', sseFrame(JSON.stringify({ error: { message: 'provider exploded' } }))],
  ] as const) {
    test(`${name} stream maps to a fixed safe code without leaking data`, async () => {
      const m = await loadFactory();
      const body = makeBody();
      const adapter = m.createOpenRouterAdapter({
        apiKey: KEY,
        fetchImpl: makeFetch({ body, captured: [] }),
      });
      const running = adapter.start({ turnId: 't1', prompt: 'private', seed: 1 }, buildPolicy);
      body.enqueue(payload);
      body.close();
      let caught: unknown;
      try {
        for await (const _ev of running) {
          // drain
        }
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeDefined();
      expect((caught as { code?: string })?.code).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(JSON.stringify(caught)).not.toContain('private');
    });
  }

  test('timeout maps to a fixed safe code without leaking the key', async () => {
    const m = await loadFactory();
    let abortSignal: AbortSignal | undefined;
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      timeoutMs: 1,
      now: () => 0,
      fetchImpl: async (_url, init) => {
        abortSignal = (init?.signal as AbortSignal) ?? undefined;
        return { ok: true, status: 200, headers: {}, body: makeBody().stream };
      },
    });
    let caught: unknown;
    try {
      for await (const _ev of adapter.start({ turnId: 't1', prompt: 'hi', seed: 1 }, buildPolicy)) {
        // drain (a body that never closes should time out)
      }
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(JSON.stringify(caught)).not.toContain(KEY);
    expect(abortSignal?.aborted).toBe(true);
  });

  test('stop aborts headers and a pending body read, settles once, and cannot leak a split credential sentinel', async () => {
    const m = await loadFactory();
    const body = makeBody();
    let requestSignal: AbortSignal | undefined;
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: async (_url, init) => {
        requestSignal = (init?.signal as AbortSignal) ?? undefined;
        return { ok: true, status: 200, headers: {}, body: body.stream };
      },
    });
    const events: AdapterEvent[] = [];
    const running = adapter.start({ turnId: 't1', prompt: 'hi', seed: 1 }, buildPolicy);
    const iter = running[Symbol.asyncIterator]();
    const first = await iter.next();
    events.push(first.value as AdapterEvent);
    const stop = await adapter.requestStop();
    expect(stop.stopped).toBe(true);
    const second = await iter.next();
    expect(second.done).toBe(true);
    expect(events.filter((e) => e.kind === 'done')).toHaveLength(0);
    expect(requestSignal?.aborted).toBe(true);
    expect(body.aborted()).toBe(true);
    const settled = await adapter.settle();
    const again = await adapter.settle();
    expect(settled).toEqual(again);
    expect(JSON.stringify(settled)).not.toContain(KEY);
    expect(JSON.stringify(events)).not.toContain(KEY);
  });

  test('probe reports the directKey capability shape and no second request is made', async () => {
    const m = await loadFactory();
    const body = makeBody();
    const captured: CapturedRequest[] = [];
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: makeFetch({ body, captured }),
    });
    const caps = await adapter.probe();
    expect(caps.routeKind).toBe('directKey');
    expect(caps.usage).toBe(true);
    expect(caps.systemPrefixControl).toBe(true);
    expect(caps.toolIntents).toBe(false);
    expect(captured).toHaveLength(0);
  });

  test('streams reasoning deltas as thought events without leaking credentials', async () => {
    const m = await loadFactory();
    const body = makeBody();
    const adapter = m.createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: makeFetch({ body, captured: [] }),
    });
    body.enqueue(
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: `Think ${KEY} ` } }] })}\n\n`,
    );
    body.enqueue(
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'step two' } }] })}\n\n`,
    );
    body.enqueue(delta('Answer.', 0));
    body.enqueue(terminal('stop'));
    body.enqueue('data: [DONE]\n\n');
    body.close();

    const events: AdapterEvent[] = [];
    for await (const ev of adapter.start(
      { turnId: 't-reason', prompt: 'hi', seed: 1 },
      buildPolicy,
    )) {
      events.push(ev);
    }

    const thought = events
      .filter((e): e is Extract<AdapterEvent, { kind: 'thought' }> => e.kind === 'thought')
      .map((e) => e.text)
      .join('');
    expect(thought).toBe('Think  step two');
    expect(thought).not.toContain(KEY);
    const text = events
      .filter((e): e is Extract<AdapterEvent, { kind: 'text' }> => e.kind === 'text')
      .map((e) => e.text)
      .join('');
    expect(text).toBe('Answer.');
  });

  test('emits the complete masked reasoning before executing a semantic tool', async () => {
    const { createOpenRouterAdapter } = await loadFactory();
    const first = makeBody();
    const second = makeBody();
    const rounds = [first, second];
    const adapter = createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: async (url, init) => {
        const body = rounds.shift();
        if (!body) throw new Error('unexpected request');
        return makeFetch({ body, captured: [] })(url, init);
      },
    });
    const credentialPrefix = KEY.slice(0, -4);
    first.enqueue(
      sseFrame(
        JSON.stringify({
          choices: [{ delta: { reasoning: `Check ${KEY} docs. ${credentialPrefix}` } }],
        }),
      ),
    );
    first.enqueue(
      sseFrame(
        JSON.stringify({
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call-1', function: { name: 'render_diagram', arguments: '{}' } },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        }),
      ),
    );
    first.enqueue(sseFrame('[DONE]'));
    first.close();
    second.enqueue(
      sseFrame(JSON.stringify({ choices: [{ delta: { reasoning: 'Review result.' } }] })),
    );
    second.enqueue(terminal('stop'));
    second.enqueue(sseFrame('[DONE]'));
    second.close();

    let reasoning = '';
    const ordinals: number[] = [];
    const toolBoundaries: string[] = [];
    for await (const event of adapter.start(
      { turnId: 't-tool-order', prompt: 'hi', seed: 1 },
      {
        ...buildPolicy,
        async executeSemanticTool() {
          toolBoundaries.push(reasoning);
          return { rendered: true };
        },
      },
    )) {
      if (event.kind === 'thought') {
        reasoning += event.text;
        ordinals.push(event.ordinal);
      }
    }

    expect(toolBoundaries).toEqual(['Check  docs. ']);
    expect(reasoning).toBe('Check  docs. Review result.');
    expect(ordinals).toEqual(ordinals.map((_, index) => index));
  });

  test.each(['stop', 'provider error'] as const)(
    'does not release held reasoning on %s before the tool round completes',
    async (termination) => {
      const { createOpenRouterAdapter } = await loadFactory();
      const body = makeBody();
      const adapter = createOpenRouterAdapter({
        apiKey: KEY,
        fetchImpl: makeFetch({ body, captured: [] }),
      });
      const reasoning = 'Checking the docs before running a semantic tool.';
      const prefix = KEY.slice(0, -4);
      body.enqueue(
        sseFrame(JSON.stringify({ choices: [{ delta: { reasoning: `${reasoning}${prefix}` } }] })),
      );
      const iterator = adapter
        .start({ turnId: 't-interrupted', prompt: 'hi', seed: 1 }, buildPolicy)
        [Symbol.asyncIterator]();
      expect((await iterator.next()).value).toMatchObject({ kind: 'text', text: '' });
      const chunk = await iterator.next();
      if (chunk.done || chunk.value.kind !== 'thought') throw new Error('expected reasoning');
      expect(reasoning.startsWith(chunk.value.text)).toBe(true);

      if (termination === 'stop') {
        await adapter.requestStop();
        expect((await iterator.next()).done).toBe(true);
      } else {
        body.enqueue(sseFrame(JSON.stringify({ error: { message: KEY } })));
        body.close();
        await expect(iterator.next()).rejects.toThrow('provider_error');
      }
    },
  );

  const toolRound = (body: FakeBody, calls: readonly unknown[]): void => {
    body.enqueue(
      sseFrame(
        JSON.stringify({
          choices: [{ delta: { tool_calls: calls }, finish_reason: 'tool_calls' }],
        }),
      ),
    );
    body.enqueue(sseFrame('[DONE]'));
    body.close();
  };

  test('fails with tool_rounds_exceeded instead of reporting completed after MAX_TOOL_ROUNDS', async () => {
    const { createOpenRouterAdapter } = await loadFactory();
    const adapter = createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: async (url, init) => {
        const body = makeBody();
        toolRound(body, [
          { index: 0, id: 'c', function: { name: 'render_diagram', arguments: '{}' } },
        ]);
        return makeFetch({ body, captured: [] })(url, init);
      },
    });
    const events: AdapterEvent[] = [];
    let caught: unknown;
    try {
      for await (const ev of adapter.start(
        { turnId: 't-rounds', prompt: 'hi', seed: 1 },
        { ...buildPolicy, executeSemanticTool: async () => ({ ok: true }) },
      )) {
        events.push(ev);
      }
    } catch (err) {
      caught = err;
    }
    expect(String((caught as Error | undefined)?.message)).toContain('tool_rounds_exceeded');
    expect(events.some((e) => e.kind === 'done')).toBe(false);
  });

  test('a slow consumer (backpressure) does not trip the idle timeout; a second start() is refused', async () => {
    const { createOpenRouterAdapter } = await loadFactory();
    const body = makeBody();
    const adapter = createOpenRouterAdapter({
      apiKey: KEY,
      timeoutMs: 60,
      fetchImpl: makeFetch({ body, captured: [] }),
    } as Parameters<typeof createOpenRouterAdapter>[0]);
    body.enqueue(sseFrame(JSON.stringify({ choices: [{ delta: { content: 'a' } }] })));
    body.enqueue(sseFrame(JSON.stringify({ choices: [{ delta: { content: 'b' } }] })));
    body.enqueue(terminal('stop'));
    body.enqueue(sseFrame('[DONE]'));
    body.close();
    const iterable = adapter.start({ turnId: 't-slow', prompt: 'hi', seed: 1 }, buildPolicy);
    expect(() => adapter.start({ turnId: 't-dup', prompt: 'hi', seed: 1 }, buildPolicy)).toThrow(
      'already_running',
    );
    const kinds: string[] = [];
    for await (const ev of iterable) {
      kinds.push(ev.kind);
      await Bun.sleep(150); // consumer is slower than the 60ms idle budget
    }
    expect(kinds[kinds.length - 1]).toBe('done');
  });

  test('caps streamed tool-call count and does not double resent names', async () => {
    const { createOpenRouterAdapter } = await loadFactory();
    const body = makeBody();
    const adapter = createOpenRouterAdapter({
      apiKey: KEY,
      fetchImpl: makeFetch({ body, captured: [] }),
    });
    toolRound(
      body,
      Array.from({ length: 40 }, (_, i) => ({
        index: i,
        id: `c${String(i)}`,
        function: { name: 'x', arguments: '{}' },
      })),
    );
    let caught: unknown;
    try {
      for await (const _ev of adapter.start(
        { turnId: 't-cap', prompt: 'hi', seed: 1 },
        { ...buildPolicy, executeSemanticTool: async () => ({ ok: true }) },
      )) {
        // drain
      }
    } catch (err) {
      caught = err;
    }
    expect(String((caught as Error | undefined)?.message)).toContain('tool_limit_exceeded');

    const mod = (await import('../src/adapters/openrouter/adapter')) as {
      mergeToolCallName: (a: string, b: string) => string;
    };
    expect(mod.mergeToolCallName('', 'render')).toBe('render');
    expect(mod.mergeToolCallName('render', 'render')).toBe('render');
    expect(mod.mergeToolCallName('ren', 'render')).toBe('render');
    expect(mod.mergeToolCallName('ren', 'der')).toBe('render');
  });
});
