import { describe, expect, test } from 'bun:test';
import { UiSpecPatchSchema } from '@usagii/shared';
import { GenerativeUiStreamTransformer } from '../src/genui/stream-parser';

// Measures the local BAML SAP repair latency against a wall-clock budget, so it runs in the
// serial integration suite (AGENTS.md section 7): under the parallel core suite a single sample
// was flaky on shared CI runners (54 ms and 135 ms against the 10 ms budget). The behavioural
// repair assertions stay in genui-stream-parser.test.ts. The budget applies to the median of
// several warm runs so one scheduler stall cannot fail it.

const BUDGET_MS = 10;
const RUNS = 9;

const BROKEN =
  '```spec\n{"type":"Diagram","props":{"kind":"flowchart","code":"A["Hello"]-->B","extra":"strip",}}\n```\n';

function repairOnce(turnId: string): { elapsedMs: number; patches: unknown[] } {
  const patches: unknown[] = [];
  const transformer = new GenerativeUiStreamTransformer({
    turnId,
    sourceTier: 'frontier-spec',
    onProse: () => undefined,
    onPatch: (patch) => patches.push(patch),
  });
  const started = performance.now();
  transformer.push(BROKEN);
  transformer.flush();
  return { elapsedMs: performance.now() - started, patches };
}

describe('GenerativeUiStreamTransformer BAML SAP repair latency (integration)', () => {
  test('repairs malformed ```spec JSONL in <10ms median over warm runs', () => {
    // Warm up the BAML native runtime so its cold require() is excluded.
    repairOnce('turn-warmup');

    const samples: number[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      const { elapsedMs, patches } = repairOnce(`turn-${i}`);
      samples.push(elapsedMs);
      const ops = patches.map((p) => UiSpecPatchSchema.parse(p)).flatMap((p) => p.patches);
      expect(ops).toContainEqual({
        op: 'add',
        path: '/elements/main',
        value: { type: 'Diagram', props: { kind: 'flowchart', code: 'A["Hello"]-->B' } },
      });
    }

    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)] ?? Number.POSITIVE_INFINITY;
    expect(median).toBeLessThan(BUDGET_MS);
  });
});
