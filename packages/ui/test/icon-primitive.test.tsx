import { describe, expect, test } from 'bun:test';
import { render } from '@solidjs/testing-library';
import type { JSX } from '@solidjs/web';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  History,
  RefreshCw,
  RotateCcw,
  RotateCw,
  type SemanticIconProps,
} from '../src/primitives/icon/icons';

function pathCount(Icon: (props: SemanticIconProps) => JSX.Element): number {
  const { container, unmount } = render(() => <Icon />);
  const count = container.querySelectorAll('path').length;
  unmount();
  return count;
}

function renderedMarkup(Icon: (props: SemanticIconProps) => JSX.Element): string {
  const { container, unmount } = render(() => <Icon />);
  const html = container.innerHTML;
  unmount();
  return html;
}

describe('semantic direction icon glyphs', () => {
  test('ArrowDown is a shafted arrow (2 paths) distinct from the ChevronDown chevron (1 path)', () => {
    expect(pathCount(ArrowDown)).toBe(2);
    expect(pathCount(ArrowUp)).toBe(2);
    expect(pathCount(ChevronDown)).toBe(1);
  });

  test('History, RefreshCw, RotateCcw, and RotateCw render distinct geometric arrow icons', () => {
    expect(pathCount(History)).toBe(3);
    expect(pathCount(RefreshCw)).toBe(3);
    expect(pathCount(RotateCcw)).toBe(2);
    expect(pathCount(RotateCw)).toBe(1);
    const markups = new Set([
      renderedMarkup(History),
      renderedMarkup(RefreshCw),
      renderedMarkup(RotateCcw),
      renderedMarkup(RotateCw),
    ]);
    expect(markups.size).toBe(4);
  });
});
