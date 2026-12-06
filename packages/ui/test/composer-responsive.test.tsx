import { expect, test } from 'bun:test';
import { fireEvent, render, within } from '@solidjs/testing-library';
import { Composer } from '../src/components/chat/Composer';
import { createChatSession } from '../src/lib/chat-session';
import { createEngineIpc } from '../src/lib/engine-ipc';

test('the composer and both toolbar groups use a single row at every width', async () => {
  // The Bun DOM does not perform layout or evaluate container queries.
  const css = await Bun.file(new URL('../src/styles/index.css', import.meta.url)).text();
  for (const group of ['toolbar', 'actions', 'controls']) {
    const rule = css.match(new RegExp(`\\.ura-chat-composer-${group} \\{([^}]+)\\}`))?.[1];
    expect(rule).toContain('display: flex;');
    expect(rule).toContain('flex-wrap: nowrap;');
  }
});

test('the compact settings menu names both groups and keeps their choices keyboard accessible', () => {
  Object.defineProperty(window, 'webkitSpeechRecognition', {
    configurable: true,
    value: class SpeechRecognitionStub {},
  });
  const chat = createChatSession(
    createEngineIpc(async () => {
      throw new Error('Unexpected engine request');
    }),
  );
  const view = render(() => <Composer session={chat} />);
  try {
    const more = view.getByRole('button', { name: 'Permissions · Agent preset' });
    fireEvent.keyDown(more, { key: 'ArrowDown' });
    const menu = within(view.getByRole('menu', { name: 'Permissions · Agent preset' }));
    const permissions = within(menu.getByRole('group', { name: 'Permissions' }));
    const presets = within(menu.getByRole('group', { name: 'Agent preset' }));
    expect(
      permissions.getByRole('menuitemradio', { name: 'Ask on writes', checked: true }),
    ).toBeTruthy();
    expect(presets.getByRole('menuitemradio', { name: 'Builder', checked: true })).toBeTruthy();
    expect(document.activeElement).toBe(
      permissions.getByRole('menuitemradio', { name: 'Full access' }),
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
    const reviewer = presets.getByRole('menuitemradio', { name: 'Reviewer' });
    expect(document.activeElement).toBe(reviewer);
    fireEvent.click(reviewer);
    expect(chat.preset()).toBe('reviewer');
    expect(view.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(more);

    fireEvent.keyDown(more, { key: 'ArrowDown' });
    fireEvent.click(view.getByRole('menuitemradio', { name: 'Read-only' }));
    expect(chat.permission()).toBe('read_only');
    expect(document.activeElement).toBe(more);
    for (const name of ['Attach context', 'Dictation', 'Send']) {
      expect(view.getByRole('button', { name })).toBeTruthy();
    }
  } finally {
    view.unmount();
    chat.dispose();
    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
  }
});
