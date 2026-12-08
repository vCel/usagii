import { describe, expect, test } from 'bun:test';
import { cn } from '../src/lib/cn';

describe('cn() knows the @theme / @utility tokens', () => {
  test('a token width, size, family or outline utility survives a same-prefix colour', () => {
    const out = cn(
      'border-glass-hairline text-caption font-ui outline-focus-width outline-focus-offset',
      'border-border-subtle text-fg-primary font-label outline-safety-focus-ring',
    ).split(' ');
    for (const cls of [
      'border-glass-hairline',
      'border-border-subtle',
      'text-caption',
      'text-fg-primary',
      'font-ui',
      'font-label',
      'outline-focus-width',
      'outline-focus-offset',
      'outline-safety-focus-ring',
    ]) {
      expect(out).toContain(cls);
    }
  });

  test('tokens still conflict within their own group', () => {
    expect(cn('text-caption', 'text-body')).toBe('text-body');
    expect(cn('border-glass-hairline', 'border-2')).toBe('border-2');
    expect(cn('rounded-pill', 'rounded-floating')).toBe('rounded-floating');
    expect(cn('px-control-padding-inline', 'px-3')).toBe('px-3');
  });
});
