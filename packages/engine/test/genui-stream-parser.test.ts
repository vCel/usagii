import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { UiSpecPatchSchema } from '@usagii/shared';
import { extractMcpUiResource, normalizeMcpUiToolResult } from '../src/genui/mcp-ui-resource';
import { GenerativeUiStreamTransformer } from '../src/genui/stream-parser';

describe('GenerativeUiStreamTransformer and MCP ui:// resource sanitizer', () => {
  const originalFetch = globalThis.fetch;
  let networkAttempts = 0;

  beforeEach(() => {
    networkAttempts = 0;
    globalThis.fetch = Object.assign(
      () => {
        networkAttempts += 1;
        throw new Error('stream parser must never access the network');
      },
      { preconnect: originalFetch.preconnect },
    );
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    expect(networkAttempts).toBe(0);
  });

  test('separates prose and ```spec JSONL across 1-char splits with zero fence or JSONL leakage', () => {
    const patches: unknown[] = [];
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-1',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: (patch) => patches.push(patch),
    });

    const input = [
      'Before prose.\n',
      '```spec\n',
      '{"op":"add","path":"/root","value":"main"}\n',
      '{"op":"add","path":"/elements/main","value":{"type":"Diagram","props":{"kind":"flowchart","code":"A-->B","unknownProp":true}}}\n',
      '```\n',
      'After prose.',
    ].join('');

    for (const ch of input) {
      transformer.push(ch);
    }
    transformer.flush();

    const joinedProse = prose.join('');
    expect(joinedProse).toContain('Before prose.');
    expect(joinedProse).toContain('After prose.');
    expect(joinedProse).not.toContain('```spec');
    expect(joinedProse).not.toContain('"op":"add"');
    expect(joinedProse).not.toContain('unknownProp');

    expect(patches.length).toBeGreaterThanOrEqual(2);
    const parsed = patches.map((p) => UiSpecPatchSchema.parse(p));
    expect(parsed.at(-1)?.isComplete).toBe(true);
    const elementPatch = parsed
      .flatMap((p) => p.patches)
      .find((op) => op.path === '/elements/main');
    expect(elementPatch).toEqual({
      op: 'add',
      path: '/elements/main',
      value: { type: 'Diagram', props: { kind: 'flowchart', code: 'A-->B' } },
    });
  });

  // The <10ms repair latency budget is measured in genui-stream-parser.integration.test.ts: a
  // wall-clock sample under the parallel core suite is flaky on shared CI runners (AGENTS.md §7).
  test('repairs malformed JSONL inside ```spec via local BAML SAP and strips unknown props', () => {
    const patches: unknown[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-2',
      sourceTier: 'frontier-spec',
      onProse: () => undefined,
      onPatch: (patch) => patches.push(patch),
    });

    const broken =
      '```spec\n{"type":"Diagram","props":{"kind":"flowchart","code":"A["Hello"]-->B","extra":"strip",}}\n```\n';
    transformer.push(broken);
    transformer.flush();

    const parsed = patches.map((p) => UiSpecPatchSchema.parse(p));
    expect(parsed.length).toBeGreaterThanOrEqual(1);
    const allOps = parsed.flatMap((p) => p.patches);
    expect(allOps).toContainEqual({ op: 'add', path: '/root', value: 'main' });
    expect(allOps).toContainEqual({
      op: 'add',
      path: '/elements/main',
      value: { type: 'Diagram', props: { kind: 'flowchart', code: 'A["Hello"]-->B' } },
    });
    expect(parsed.at(-1)?.isComplete).toBe(true);
  });

  test('terminates an all-invalid ```spec block with one empty isComplete frame and no prose leak', () => {
    const patches: unknown[] = [];
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-invalid',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: (patch) => patches.push(patch),
    });

    transformer.push(
      [
        'Before.',
        '```spec',
        '{"op":"explode","path":"/elements/x"}',
        '{"type":"NotAMacro","props":{}}',
        'not even json at all {{{',
        '```',
        'After.',
      ].join('\n'),
    );
    transformer.flush();

    const parsed = patches.map((p) => UiSpecPatchSchema.parse(p));
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({
      turnId: 'turn-invalid',
      blockId: 'genui-turn-invalid-1',
      isComplete: true,
      patches: [],
    });
    expect(prose.join('')).toBe('Before.\nAfter.');
  });

  test('rejects layout micro-primitives (Box, Row, Col, Text) inside ```spec without emitting invalid patches', () => {
    const patches: unknown[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-3',
      sourceTier: 'frontier-spec',
      onProse: () => undefined,
      onPatch: (patch) => patches.push(patch),
    });

    transformer.push(
      [
        '```spec',
        '{"op":"add","path":"/elements/bad1","value":{"type":"Box","props":{}}}',
        '{"op":"add","path":"/elements/bad2","value":{"type":"Row","props":{}}}',
        '{"op":"add","path":"/elements/bad3","value":{"type":"Col","props":{}}}',
        '{"op":"add","path":"/elements/bad4","value":{"type":"Text","props":{"text":"hi"}}}',
        '{"op":"add","path":"/elements/good","value":{"type":"KeyValueCard","props":{"items":[{"k":"env","v":"prod"}]}}}',
        '```',
      ].join('\n'),
    );
    transformer.flush();

    const parsed = patches.map((p) => UiSpecPatchSchema.parse(p));
    const allOps = parsed.flatMap((p) => p.patches);
    expect(allOps.some((op) => op.path.includes('bad'))).toBe(false);
    expect(allOps).toContainEqual({
      op: 'add',
      path: '/elements/good',
      value: { type: 'KeyValueCard', props: { items: [{ k: 'env', v: 'prod' }] } },
    });
  });

  test('strips raw HTML outside fenced code blocks while preserving normal code fences and inline code', () => {
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-4',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: () => undefined,
    });

    transformer.push(
      'Safe text <script>alert(1)</script><div onclick="x">bold</div> and `<span>kept</span>`.\n```ts\nconst el = "<div>code</div>";\n```\n',
    );
    transformer.flush();

    const out = prose.join('');
    expect(out).not.toContain('<script>');
    expect(out).not.toContain('alert(1)');
    expect(out).not.toContain('<div onclick');
    expect(out).toContain('Safe text');
    expect(out).toContain('bold');
    expect(out).toContain('`<span>kept</span>`');
    expect(out).toContain('const el = "<div>code</div>";');
  });

  test('stripping repeats until stable, so nested tags cannot re-form a tag', () => {
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-nested',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: () => undefined,
    });

    transformer.push(
      'A <scr<b>ipt>alert(1)</scr<b>ipt> B <img<b> src=x onerror=alert(2)> C <<i>iframe src=x></iframe> D\n',
    );
    transformer.flush();

    const out = prose.join('');
    expect(out).not.toMatch(/<\/?[a-zA-Z]/);
    expect(out).not.toContain('onerror=alert(2)>');
    expect(out).toContain('A ');
    expect(out).toContain(' D');
  });

  test('deeply nested tags are stripped in bounded time and plain comparisons survive', () => {
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-deep-nesting',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: () => undefined,
    });

    const depth = 50_000;
    const started = performance.now();
    transformer.push('plain x<y and a < b stay\n');
    transformer.push(`start ${'<a'.repeat(depth)}${'>'.repeat(depth)} end\n`);
    transformer.flush();
    const elapsed = performance.now() - started;

    const out = prose.join('');
    // A quadratic fixpoint loop needs ~50,000 full rescans here (tens of seconds).
    expect(elapsed).toBeLessThan(2_000);
    expect(out).not.toMatch(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/);
    // Text that stabilises within the pass budget keeps comparisons; only the adversarial line
    // falls back to dropping tag-opening `<` runs.
    expect(out).toContain('plain x<y and a < b stay');
    expect(out).toContain('start ');
    expect(out).toContain(' end');
  });

  test('unclosed dangerous openers and long tag attributes are stripped in linear time', () => {
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-unclosed-blocks',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: () => undefined,
    });

    const count = 50_000;
    const started = performance.now();
    // A lazy `[\s\S]*?</object>` rescans to the end for every unclosed opener (O(n²)).
    transformer.push(`a ${'<object>'.repeat(count)} b\n`);
    transformer.push(`c ${'<object>x</objec'.repeat(count)} d\n`);
    // `\s+[^<>]*` backtracks quadratically over a long run of spaces with no closing `>`.
    transformer.push(`e <a${' '.repeat(count)} f\n`);
    // Nesting past the pass budget, then a long `<` run with no tag-start character after it:
    // a greedy `<+(?=…)` fallback retries the run from every position (O(n²)).
    transformer.push(`g ${'<a'.repeat(4)}${'>'.repeat(4)}${'<'.repeat(count)} h\n`);
    transformer.push('keep <script>evil()</script> and <object data=x>gone</OBJECT > done\n');
    transformer.flush();
    const elapsed = performance.now() - started;

    const out = prose.join('');
    expect(elapsed).toBeLessThan(2_000);
    expect(out).not.toContain('<object');
    expect(out).not.toContain('evil');
    expect(out).not.toContain('gone');
    expect(out).toContain('keep  and  done');
    expect(out).toContain('a  b');
    expect(out).toContain(`${'<'.repeat(count)} h`);
  });

  test('strips unmatched block openers in bounded time while preserving prose', () => {
    const prose: string[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-unmatched-tags',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: () => undefined,
    });

    const line = `start ${'<embed>keep '.repeat(50_000)}<ScRiPt>remove</SCRIPT >end\n`;
    const started = performance.now();
    transformer.push(line);
    transformer.flush();

    expect(performance.now() - started).toBeLessThan(2_000);
    expect(prose.join('')).toBe(`start ${'keep '.repeat(50_000)}end\n`);
  });

  test('normalizes SEP-1865 MCP _meta.ui.resourceUri into a sandboxed descriptor without executing HTML', () => {
    const descriptor = extractMcpUiResource({
      _meta: { ui: { resourceUri: 'ui://github/pr-diff', html: '<script>evil()</script>' } },
    });
    expect(descriptor).toEqual({ resourceUri: 'ui://github/pr-diff', sandboxed: true });

    const patch = normalizeMcpUiToolResult({
      turnId: 'turn-5',
      blockId: 'mcp-blk-1',
      sourceTier: 'guided-tools',
      toolResult: {
        _meta: {
          ui: { resourceUri: 'ui://analytics/chart', html: '<iframe src="https://bad"></iframe>' },
        },
      },
    });
    expect(patch).not.toBeNull();
    const parsed = UiSpecPatchSchema.parse(patch);
    expect(parsed.isComplete).toBe(true);
    expect(parsed.patches).toEqual([
      {
        op: 'add',
        path: '/mcpResource',
        value: { resourceUri: 'ui://analytics/chart', sandboxed: true },
      },
    ]);
    expect(JSON.stringify(parsed)).not.toContain('<iframe');

    // Non-ui:// URIs are rejected cleanly.
    expect(
      extractMcpUiResource({ _meta: { ui: { resourceUri: 'https://evil.example/widget' } } }),
    ).toBeNull();
    expect(
      normalizeMcpUiToolResult({
        turnId: 'turn-5',
        blockId: 'mcp-blk-2',
        sourceTier: 'guided-tools',
        toolResult: { _meta: { ui: { resourceUri: 'javascript:alert(1)' } } },
      }),
    ).toBeNull();
  });

  test('handles oversized ```openui blocks without throwing and still closes the block cleanly', () => {
    const prose: string[] = [];
    const patches: ReturnType<typeof UiSpecPatchSchema.parse>[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-big-openui',
      sourceTier: 'frontier-spec',
      onProse: (text) => prose.push(text),
      onPatch: (patch) => patches.push(UiSpecPatchSchema.parse(patch)),
    });

    const bigLine = `row = Text("${'x'.repeat(20_000)}")`;
    expect(() => {
      transformer.push('Before.\n```openui\nroot = Stack([row])\n');
      for (let i = 0; i < 5; i += 1) {
        transformer.push(`${bigLine}\n`);
      }
      transformer.push('```\nAfter.\n');
      transformer.flush();
    }).not.toThrow();

    expect(prose.join('')).toContain('Before.');
    expect(prose.join('')).toContain('After.');
    const completed = patches.filter((p) => p.isComplete);
    expect(completed.length).toBe(1);
  });

  test('processes a 4,000-line ```openui block in bounded time while preserving final source', () => {
    const patches: ReturnType<typeof UiSpecPatchSchema.parse>[] = [];
    const transformer = new GenerativeUiStreamTransformer({
      turnId: 'turn-4k-openui',
      sourceTier: 'frontier-spec',
      onProse: () => undefined,
      onPatch: (patch) => patches.push(UiSpecPatchSchema.parse(patch)),
    });

    const lines = Array.from({ length: 4_000 }, () => '$a=1');
    const started = performance.now();
    transformer.push('```openui\n');
    for (const line of lines) {
      transformer.push(`${line}\n`);
    }
    transformer.push('```\n');
    transformer.flush();
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(2_000);
    const completed = patches.filter((p) => p.isComplete);
    expect(completed.length).toBe(1);
    const lastContent = patches[patches.length - 2];
    const finalOp = lastContent?.patches[0];
    expect(finalOp && 'value' in finalOp ? finalOp.value : '').toBe(lines.join('\n'));
  });
});
