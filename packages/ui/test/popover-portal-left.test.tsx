import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { PopoverPortal } from '../src/primitives/overlay/PopoverPortal';

function fakeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function renderLeftPopover(anchorLeft: number): HTMLElement {
  const anchor = document.createElement('button');
  anchor.getBoundingClientRect = () => fakeRect(anchorLeft, 300, 100, 20);
  document.body.appendChild(anchor);
  const [panel, setPanel] = createSignal<HTMLElement>();
  render(() => (
    <PopoverPortal open anchorEl={() => anchor} panelEl={panel} placement="left">
      <div
        data-testid="left-panel"
        ref={(el) => {
          el.getBoundingClientRect = () => fakeRect(0, 0, 200, 80);
          setPanel(el);
        }}
      />
    </PopoverPortal>
  ));
  const el = panel();
  if (!el) throw new Error('panel not mounted');
  return el;
}

describe('PopoverPortal placement="left"', () => {
  afterEach(() => {
    cleanup();
    for (const node of [...document.body.querySelectorAll('button')]) node.remove();
  });

  test('sits left of the anchor, vertically centred, with its origin on the facing (right) edge', () => {
    const panel = renderLeftPopover(600);
    // left = anchor.left (600) - offset (8) - panel width (200)
    expect(panel.style.left).toBe('392px');
    // top = anchor centre (310) - panel height / 2 (40)
    expect(panel.style.top).toBe('270px');
    expect(panel.getAttribute('data-placement')).toBe('left');
    expect(panel.hasAttribute('data-flipped')).toBe(false);
    expect(panel.style.transformOrigin).toBe('200px 40px');
  });

  test('flips to the anchor right edge when the left side is too narrow', () => {
    const panel = renderLeftPopover(50);
    // left = anchor.right (150) + offset (8)
    expect(panel.style.left).toBe('158px');
    expect(panel.getAttribute('data-placement')).toBe('left');
    expect(panel.getAttribute('data-flipped')).toBe('true');
    expect(panel.style.transformOrigin).toBe('0px 40px');
  });
});
