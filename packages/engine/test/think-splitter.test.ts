import { describe, expect, test } from 'bun:test';
import { ThinkTagSplitter } from '../src/turns/think-splitter';

describe('ThinkTagSplitter', () => {
  test('splits <think>...</think> across arbitrary chunk boundaries', () => {
    const prose: string[] = [];
    const thoughts: string[] = [];
    const splitter = new ThinkTagSplitter({
      onProse: (t) => prose.push(t),
      onThought: (t) => thoughts.push(t),
    });

    for (const ch of ['<th', 'ink>', 'Step 1. ', 'Step 2.', '</thi', 'nk>\n\nFinal answer.']) {
      splitter.push(ch);
    }
    splitter.flush();

    expect(thoughts.join('')).toBe('Step 1. Step 2.');
    expect(prose.join('').trim()).toBe('Final answer.');
  });

  test('passes normal prose with angle brackets through untouched', () => {
    const prose: string[] = [];
    const thoughts: string[] = [];
    const splitter = new ThinkTagSplitter({
      onProse: (t) => prose.push(t),
      onThought: (t) => thoughts.push(t),
    });

    splitter.push('Use Array<string> and <div>hello</div>.');
    splitter.flush();

    expect(thoughts.join('')).toBe('');
    expect(prose.join('')).toBe('Use Array<string> and <div>hello</div>.');
  });

  test('handles <thought> and <reasoning> case-insensitively and flushes unclosed tags as thought', () => {
    const prose: string[] = [];
    const thoughts: string[] = [];
    const splitter = new ThinkTagSplitter({
      onProse: (t) => prose.push(t),
      onThought: (t) => thoughts.push(t),
    });

    splitter.push('<REASONING>Internal plan');
    splitter.flush();

    expect(thoughts.join('')).toBe('Internal plan');
    expect(prose.join('')).toBe('');
  });
});
