import { expect, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { IconPillMenu } from '../src/components/chat/composer/IconPillMenu';

test('the icon menu focuses the checked option, navigates and selects, then restores focus', () => {
  const [value, setValue] = createSignal('ask');
  const ui = render(() => (
    <IconPillMenu
      icon={<span />}
      label="Permissions"
      sectionLabel="Permissions"
      options={[
        { value: 'full', label: 'Full access', tone: 'amber' },
        { value: 'ask', label: 'Ask on writes', tone: 'sky' },
        { value: 'read_only', label: 'Read-only', tone: 'emerald' },
      ]}
      value={value()}
      onChange={setValue}
      placement="up"
      align="start"
    />
  ));
  const trigger = ui.getByRole('button', { name: 'Permissions' });
  fireEvent.click(trigger);
  expect(document.activeElement).toBe(ui.getByRole('menuitemradio', { name: 'Ask on writes' }));
  fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowDown' });
  const readOnly = ui.getByRole('menuitemradio', { name: 'Read-only' });
  expect(document.activeElement).toBe(readOnly);
  fireEvent.click(readOnly);
  expect(value()).toBe('read_only');
  expect(ui.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.keyDown(document.activeElement as HTMLElement, {
    key: 'Escape',
  });
  expect(ui.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(ui.queryByRole('menu')).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
