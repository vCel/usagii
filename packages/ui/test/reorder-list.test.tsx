import './setup-dom';
import { describe, expect, mock, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { ReorderList } from '../src/primitives';

interface DemoItem {
  readonly id: string;
  readonly label: string;
}

const ITEMS: readonly DemoItem[] = [
  { id: 'alpha', label: 'Alpha' },
  { id: 'beta', label: 'Beta' },
  { id: 'gamma', label: 'Gamma' },
];

const ITEM_TOPS: Record<string, number> = {
  alpha: 0,
  beta: 48,
  gamma: 96,
};

function stubItemLayout(): () => void {
  const proto = HTMLElement.prototype;
  const height = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  const top = Object.getOwnPropertyDescriptor(proto, 'offsetTop');

  Object.defineProperty(proto, 'offsetHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute('data-reorder-item-id') ? 40 : 0;
    },
  });
  Object.defineProperty(proto, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
      return ITEM_TOPS[this.getAttribute('data-reorder-item-id') ?? ''] ?? 0;
    },
  });

  return () => {
    if (height) {
      Object.defineProperty(proto, 'offsetHeight', height);
    } else {
      Reflect.deleteProperty(proto, 'offsetHeight');
    }
    if (top) {
      Object.defineProperty(proto, 'offsetTop', top);
    } else {
      Reflect.deleteProperty(proto, 'offsetTop');
    }
  };
}

function mountList(options?: { readonly disabled?: boolean }) {
  const onReorder = mock(
    (_nextIds: readonly string[], _movedId: string, _fromIndex: number, _toIndex: number) => {},
  );

  const view = render(() => (
    <ReorderList<DemoItem>
      items={ITEMS}
      getId={(item) => item.id}
      onReorder={onReorder}
      renderItem={(item) => <span>{item.label}</span>}
      dragHandleLabel={(item) => `Drag to reorder ${item.label}`}
      moveUpLabel={(item) => `Move ${item.label} up`}
      moveDownLabel={(item) => `Move ${item.label} down`}
      disabled={options?.disabled}
      ariaLabel="Demo reorder list"
    />
  ));

  return { view, onReorder };
}

describe('ReorderList', () => {
  test('reorders with ArrowUp and ArrowDown on the drag handle and ignores out-of-bounds keys', () => {
    const { view, onReorder } = mountList();
    const alphaHandle = view.getByRole('button', { name: 'Drag to reorder Alpha' });
    const gammaHandle = view.getByRole('button', { name: 'Drag to reorder Gamma' });

    fireEvent.keyDown(alphaHandle, { key: 'ArrowDown' });
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenLastCalledWith(['beta', 'alpha', 'gamma'], 'alpha', 0, 1);

    onReorder.mockClear();
    fireEvent.keyDown(alphaHandle, { key: 'ArrowUp' });
    fireEvent.keyDown(gammaHandle, { key: 'ArrowDown' });
    expect(onReorder).not.toHaveBeenCalled();
  });

  test('disables boundary move buttons and emits reordered ids for interior move clicks', () => {
    const { view, onReorder } = mountList();
    const moveAlphaUp = view.getByRole('button', { name: 'Move Alpha up' }) as HTMLButtonElement;
    const moveAlphaDown = view.getByRole('button', {
      name: 'Move Alpha down',
    }) as HTMLButtonElement;
    const moveGammaUp = view.getByRole('button', { name: 'Move Gamma up' }) as HTMLButtonElement;
    const moveGammaDown = view.getByRole('button', {
      name: 'Move Gamma down',
    }) as HTMLButtonElement;

    expect(moveAlphaUp.disabled).toBe(true);
    expect(moveGammaDown.disabled).toBe(true);
    expect(moveAlphaDown.disabled).toBe(false);
    expect(moveGammaUp.disabled).toBe(false);

    fireEvent.click(moveGammaUp);
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenLastCalledWith(['alpha', 'gamma', 'beta'], 'gamma', 2, 1);
  });

  test('reorders on pointer drag across neighbor midpoint and clears dragging state on pointerup', () => {
    const restoreLayout = stubItemLayout();
    try {
      const { view, onReorder } = mountList();
      const list = view.container.querySelector('ol');
      expect(list).not.toBeNull();
      if (!list) return;

      list.getBoundingClientRect = () => new window.DOMRect(0, 0, 320, 140);
      const alphaHandle = view.getByRole('button', { name: 'Drag to reorder Alpha' });

      fireEvent.pointerDown(alphaHandle, { button: 0, clientY: 20 });
      expect(
        view.container
          .querySelector('[data-dragging="true"]')
          ?.getAttribute('data-reorder-item-id'),
      ).toBe('alpha');

      fireEvent.pointerMove(window, { clientY: 75 });
      fireEvent.pointerUp(window);

      expect(onReorder).toHaveBeenCalledTimes(1);
      expect(onReorder).toHaveBeenLastCalledWith(['beta', 'alpha', 'gamma'], 'alpha', 0, 1);
      expect(view.container.querySelector('[data-dragging="true"]')).toBeNull();
    } finally {
      restoreLayout();
    }
  });

  test('keeps crossing midpoints consistently within one drag even before items re-render', () => {
    const restoreLayout = stubItemLayout();
    try {
      const { view, onReorder } = mountList();
      const list = view.container.querySelector('ol');
      expect(list).not.toBeNull();
      if (!list) return;

      list.getBoundingClientRect = () => new window.DOMRect(0, 0, 320, 140);
      const alphaHandle = view.getByRole('button', { name: 'Drag to reorder Alpha' });

      fireEvent.pointerDown(alphaHandle, { button: 0, clientY: 20 });
      // Past beta's midpoint (68), then past gamma's midpoint (116) without the parent
      // re-rendering `items` in between: the live in-drag order keeps the moves consistent.
      fireEvent.pointerMove(window, { clientY: 75 });
      fireEvent.pointerMove(window, { clientY: 120 });
      fireEvent.pointerUp(window);

      expect(onReorder).toHaveBeenCalledTimes(2);
      expect(onReorder).toHaveBeenNthCalledWith(1, ['beta', 'alpha', 'gamma'], 'alpha', 0, 1);
      expect(onReorder).toHaveBeenNthCalledWith(2, ['beta', 'gamma', 'alpha'], 'alpha', 1, 2);
      expect(view.container.querySelector('[data-dragging="true"]')).toBeNull();
    } finally {
      restoreLayout();
    }
  });

  test('suppresses keyboard, button, and pointer reordering when disabled', () => {
    const restoreLayout = stubItemLayout();
    try {
      const { view, onReorder } = mountList({ disabled: true });
      const alphaHandle = view.getByRole('button', {
        name: 'Drag to reorder Alpha',
      }) as HTMLButtonElement;
      const moveBetaUp = view.getByRole('button', { name: 'Move Beta up' }) as HTMLButtonElement;
      const moveBetaDown = view.getByRole('button', {
        name: 'Move Beta down',
      }) as HTMLButtonElement;

      expect(alphaHandle.disabled).toBe(true);
      expect(moveBetaUp.disabled).toBe(true);
      expect(moveBetaDown.disabled).toBe(true);

      fireEvent.keyDown(alphaHandle, { key: 'ArrowDown' });
      fireEvent.click(moveBetaUp);
      fireEvent.click(moveBetaDown);
      fireEvent.pointerDown(alphaHandle, { button: 0, clientY: 20 });
      fireEvent.pointerMove(window, { clientY: 75 });
      fireEvent.pointerUp(window);

      expect(onReorder).not.toHaveBeenCalled();
      expect(view.container.querySelector('[data-dragging="true"]')).toBeNull();
    } finally {
      restoreLayout();
    }
  });
});
