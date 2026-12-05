import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { encode } from 'gpt-tokenizer';
import { TokenCounter } from '../src/context/tokenizer';
import {
  assembleStaticSystemPrefix,
  compileGenerativeUiPrompt,
  compileGenUiCatalogBundle,
  measureGenUiBundleTokens,
} from '../src/genui/catalog-compiler';

const tiers = ['frontier-spec', 'guided-tools', 'markdown-only'] as const;
const modes = ['auto', 'cards', 'text-only'] as const;
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

describe('GenUI frozen catalog budgets', () => {
  for (const tier of tiers) {
    for (const mode of modes) {
      test(`${tier}/${mode} fits its full serialized budget and stays immutable`, () => {
        const bundle = compileGenUiCatalogBundle(tier, mode);
        const disabled = tier === 'markdown-only' || mode === 'text-only';
        const promptTokens = encode(bundle.systemBlock).length;
        const toolTokens =
          bundle.tools.length === 0 ? 0 : encode(JSON.stringify(bundle.tools)).length;
        // Expanded 10-macro visual-first catalog with 1-line example fits under 360 BPE tokens.
        const budget = disabled ? 0 : 360;
        expect(promptTokens + toolTokens).toBeLessThanOrEqual(budget);
        expect(measureGenUiBundleTokens(bundle)).toEqual({
          promptBpeTokens: promptTokens,
          serializedToolsBpeTokens: toolTokens,
          totalBpeTokens: promptTokens + toolTokens,
        });
        expect(bundle.tools).toHaveLength(!disabled && tier === 'guided-tools' ? 3 : 0);
        if (disabled) {
          expect(bundle.systemBlock).toBe('');
        } else {
          expect(bundle.systemBlock.length).toBeGreaterThan(0);
        }
        if (!disabled && tier === 'frontier-spec') {
          expect(
            new TokenCounter().countTokens(bundle.systemBlock, 'anthropic'),
          ).toBeLessThanOrEqual(480);
          for (const macro of ['Diagram', 'Table', 'Choice', 'Form', 'Tabs', 'KeyValueCard']) {
            expect(bundle.systemBlock).toContain(macro);
          }
        }
        const before = digest(bundle);
        for (let turn = 0; turn < 20; turn += 1) {
          expect(digest(compileGenUiCatalogBundle(tier, mode))).toBe(before);
          expect(digest(compileGenerativeUiPrompt(tier, mode))).toBe(before);
        }
        expect(Object.isFrozen(bundle)).toBe(true);
        expect(Object.isFrozen(bundle.tools)).toBe(true);
      });
    }
  }

  test('guided schema bytes preserve every compact semantic parameter and mandatory rules', () => {
    const bundle = compileGenUiCatalogBundle('guided-tools', 'auto');
    const schemas = JSON.stringify(bundle.tools);
    for (const name of ['ask_user_choice', 'request_user_form', 'render_diagram']) {
      expect(schemas).toContain(name);
    }
    for (const field of [
      'q',
      'opts',
      'id',
      'label',
      'desc',
      'title',
      'fields',
      'name',
      'type',
      'def',
      'kind',
      'code',
      'text',
      'number',
      'select',
      'boolean',
      'flowchart',
      'sequence',
      'er',
    ]) {
      expect(schemas).toContain(`"${field}"`);
    }
    expect(bundle.systemBlock).toMatch(/must|required|always/i);
    expect(bundle.systemBlock).toMatch(/choice|choose/i);
    expect(bundle.systemBlock).toMatch(/form|fields/i);
    expect(bundle.systemBlock).toMatch(/diagram/i);
  });

  test('unbridged ACP never advertises tools that it cannot execute', () => {
    const bundle = compileGenUiCatalogBundle('guided-tools', 'cards', {
      routeSupportsSemanticTools: false,
    });
    expect(bundle.effectiveTier).toBe('frontier-spec');
    expect(bundle.degradedReason).toBe('acp_guided_tools_unbridged');
    expect(bundle.systemBlock.length).toBeGreaterThan(0);
    expect(bundle.tools).toEqual([]);
    expect(measureGenUiBundleTokens(bundle).totalBpeTokens).toBeGreaterThan(0);
  });

  test('static GenUI block follows instructions and precedes dynamic context', () => {
    const bundle = compileGenUiCatalogBundle('frontier-spec', 'auto');
    const prefix = assembleStaticSystemPrefix(['BASE', 'AGENTS', 'SKILLS'], bundle);
    expect(prefix).toBe(`BASE\n\nAGENTS\n\nSKILLS\n\n${bundle.systemBlock}`);
    for (const dynamic of ['TURN ONE', 'TURN TWO']) {
      const prompt = `${prefix}\n\n${dynamic}`;
      expect(prompt.indexOf(bundle.systemBlock)).toBeLessThan(prompt.indexOf(dynamic));
      expect(prompt.startsWith(prefix)).toBe(true);
    }
  });
});
