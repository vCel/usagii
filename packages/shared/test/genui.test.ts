import { describe, expect, test } from 'bun:test';
import {
  inferUiCapabilityTier,
  JsonPatchOpSchema,
  McpUiResourceDescriptorSchema,
  normalizeUiMacro,
  resolveUiCapabilityTier,
  UiActionResultSchema,
  UiCapabilityTierSchema,
  UiInteractionSubmitSchema,
  type UiMacro,
  UiMacroSchema,
  UiRenderModeSchema,
  UiSpecPatchSchema,
} from '../src';

const threadId = '00000000-0000-4000-8000-000000000001';
const turnId = '00000000-0000-4000-8000-000000000002';
const macros: UiMacro[] = [
  { type: 'Diagram', props: { kind: 'flowchart', code: 'A-->B' } },
  { type: 'Table', props: { cols: ['Name'], rows: [['Ada']], sortable: true } },
  { type: 'Choice', props: { q: 'Choose', opts: [{ id: 'a', label: 'A', desc: 'First' }] } },
  {
    type: 'Form',
    props: {
      title: 'Details',
      fields: [
        { name: 'name', label: 'Name', type: 'text', def: { nested: [1, true, null] } },
        { name: 'count', label: 'Count', type: 'number', def: 3 },
        { name: 'mode', label: 'Mode', type: 'select', opts: ['a', 'b'] },
        { name: 'enabled', label: 'Enabled', type: 'boolean', def: false },
      ],
    },
  },
  { type: 'Tabs', props: { items: [{ label: 'A', body: 'Content' }] } },
  { type: 'KeyValueCard', props: { title: 'Info', items: [{ k: 'Name', v: 'Ada' }] } },
];

describe('shared GenUI contracts', () => {
  test('keeps exactly three tiers and render modes', () => {
    expect(UiCapabilityTierSchema.options).toEqual([
      'frontier-spec',
      'guided-tools',
      'markdown-only',
    ]);
    expect(UiRenderModeSchema.options).toEqual(['auto', 'cards', 'text-only']);
  });

  for (const macro of macros) {
    test(`round-trips compact ${macro.type} and separates strict wire from model normalization`, () => {
      expect(UiMacroSchema.parse(macro)).toEqual(macro);
      const candidate = { ...macro, extra: true, props: { ...macro.props, style: 'fixed' } };
      expect(UiMacroSchema.safeParse(candidate).success).toBe(false);
      expect(normalizeUiMacro(candidate)).toEqual(macro);
    });
  }

  test('keeps Choice allowCustomAnswer through model normalization', () => {
    const opts = [{ id: 'a', label: 'A' }];
    for (const allowCustomAnswer of [true, false]) {
      expect(
        normalizeUiMacro({ type: 'Choice', props: { q: 'Choose', opts, allowCustomAnswer } }),
      ).toEqual({ type: 'Choice', props: { q: 'Choose', opts, allowCustomAnswer } });
    }
    expect(normalizeUiMacro({ type: 'Choice', props: { q: 'Choose', opts } })).toEqual({
      type: 'Choice',
      props: { q: 'Choose', opts },
    });
  });

  test('rejects micro-primitives, invalid fields and duplicate input identifiers', () => {
    for (const type of ['Box', 'Row', 'Col', 'Text', 'McpUiResource']) {
      expect(() => normalizeUiMacro({ type, props: {} })).toThrow();
    }
    expect(
      UiMacroSchema.safeParse({ type: 'Table', props: { cols: ['A'], rows: [['x', 'y']] } })
        .success,
    ).toBe(false);
    expect(
      UiMacroSchema.safeParse({ type: 'Diagram', props: { kind: 'html', code: 'x' } }).success,
    ).toBe(false);
    expect(
      UiMacroSchema.safeParse({
        type: 'Choice',
        props: {
          q: '?',
          opts: [
            { id: 'a', label: 'A' },
            { id: 'a', label: 'B' },
          ],
        },
      }).success,
    ).toBe(false);
    expect(
      UiMacroSchema.safeParse({
        type: 'Form',
        props: { title: 'x', fields: [{ name: 'password', label: 'x', type: 'text' }] },
      }).success,
    ).toBe(false);
  });

  test('infers provider/model tiers without mistaking quantization or MoE for parameter size', () => {
    for (const model of ['gpt-6', 'claude-sonnet-4-5', 'claude-opus-4.6', 'gemini-3-pro']) {
      expect(inferUiCapabilityTier('api', model)).toBe('frontier-spec');
    }
    for (const model of ['glm-5', 'deepseek-v3', 'kimi-k2', 'qwen3-235b']) {
      expect(inferUiCapabilityTier('api', model)).toBe('guided-tools');
    }
    expect(inferUiCapabilityTier('ollama', 'qwen3-8b-q4')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('lmstudio', 'model-31b-q8')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('local', 'model-32b')).toBe('guided-tools');
    expect(inferUiCapabilityTier('local', 'mixtral-8x7b')).toBe('guided-tools');
    expect(inferUiCapabilityTier('local', 'unknown-q4')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('unknown', 'unknown')).toBe('frontier-spec');
    expect(inferUiCapabilityTier('acp', 'baidu/ernie-5.5-flash-preview:free')).toBe(
      'frontier-spec',
    );
    const metadata = { providerId: 'local', modelId: 'model-8b', uiTier: 'frontier-spec' as const };
    expect(resolveUiCapabilityTier(metadata)).toBe('frontier-spec');
    expect(metadata.uiTier).toBe('frontier-spec');
  });

  test('validates each RFC 6902 operation and rejects unsafe pointers', () => {
    for (const op of ['add', 'replace', 'test']) {
      expect(
        JsonPatchOpSchema.safeParse({ op, path: '/elements/a~1b/props/title', value: 'x' }).success,
      ).toBe(true);
      expect(JsonPatchOpSchema.safeParse({ op, path: '/x' }).success).toBe(false);
    }
    expect(JsonPatchOpSchema.parse({ op: 'remove', path: '/x' })).toEqual({
      op: 'remove',
      path: '/x',
    });
    for (const op of ['move', 'copy']) {
      expect(JsonPatchOpSchema.safeParse({ op, path: '/x', from: '/y' }).success).toBe(true);
      expect(JsonPatchOpSchema.safeParse({ op, path: '/x' }).success).toBe(false);
    }
    for (const path of ['x', '/x~2', '/__proto__/x', '/constructor/prototype']) {
      expect(JsonPatchOpSchema.safeParse({ op: 'add', path, value: true }).success).toBe(false);
    }
  });

  test('keeps submit and local actions distinct and requires correct routing IDs', () => {
    const base = { threadId, turnId, blockId: 'block-1', actionId: 'action-1' };
    expect(
      UiInteractionSubmitSchema.parse({
        ...base,
        interaction: { kind: 'submit', value: { name: 'Ada' } },
      }).interaction.kind,
    ).toBe('submit');
    expect(
      UiInteractionSubmitSchema.parse({
        ...base,
        interaction: { kind: 'local', patches: [{ op: 'add', path: '/state/tab', value: 'a' }] },
      }).interaction.kind,
    ).toBe('local');
    expect(
      UiInteractionSubmitSchema.safeParse({
        ...base,
        threadId: 'wrong',
        interaction: { kind: 'submit', value: 'a' },
      }).success,
    ).toBe(false);
    expect(
      UiInteractionSubmitSchema.safeParse({
        ...base,
        interaction: { kind: 'submit', value: 'a', toolName: 'other' },
      }).success,
    ).toBe(false);
  });

  test('rejects nonfinite, deep, cyclic, oversized and secret/prototype-bearing JSON', () => {
    const submit = (value: unknown) =>
      UiInteractionSubmitSchema.safeParse({
        threadId,
        turnId,
        blockId: 'b',
        actionId: 'a',
        interaction: { kind: 'submit', value },
      }).success;
    let deep: unknown = true;
    for (let index = 0; index < 10; index += 1) deep = [deep];
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    for (const value of [
      NaN,
      Infinity,
      undefined,
      1n,
      new Date(),
      deep,
      cyclic,
      'x'.repeat(65_537),
      { apiKey: 'do-not-carry' },
      JSON.parse('{"__proto__":{"x":1}}'),
    ])
      expect(submit(value)).toBe(false);
    expect(submit({ name: 'Ada', count: 2, active: true, nested: [null] })).toBe(true);
  });

  test('normalizes action result correlation without allowing rejection detail on success', () => {
    const base = { type: 'ui_action_result', turnId: 'turn', blockId: 'b', actionId: 'a' };
    expect(UiActionResultSchema.safeParse({ ...base, status: 'ok' }).success).toBe(true);
    expect(
      UiActionResultSchema.safeParse({ ...base, status: 'rejected', code: 'stale_action' }).success,
    ).toBe(true);
    expect(
      UiActionResultSchema.safeParse({ ...base, status: 'ok', code: 'stale_action' }).success,
    ).toBe(false);
    expect(
      UiActionResultSchema.safeParse({ ...base, status: 'rejected', code: 'raw-provider-error' })
        .success,
    ).toBe(false);
  });

  test('patch events and sandbox resource descriptors are independent of macro types', () => {
    expect(
      UiSpecPatchSchema.safeParse({
        type: 'ui_spec_patch',
        turnId: 'turn',
        blockId: 'b',
        sourceTier: 'frontier-spec',
        patches: [{ op: 'add', path: '/root', value: 'main' }],
        isComplete: false,
      }).success,
    ).toBe(true);
    expect(
      McpUiResourceDescriptorSchema.parse({ resourceUri: 'ui://server/card', sandboxed: true })
        .sandboxed,
    ).toBe(true);
    for (const resourceUri of [
      'https://evil.test',
      'ui://',
      'ui://a:b@server/card',
      'ui://server/card#script',
    ]) {
      expect(
        McpUiResourceDescriptorSchema.safeParse({ resourceUri, sandboxed: true }).success,
      ).toBe(false);
    }
  });
});
