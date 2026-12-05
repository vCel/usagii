import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { PaneTabBar } from '../src/primitives/tabs/PaneTabBar';

afterEach(cleanup);

test('shares the icon slot with a tabbable named close action and leaves pinned icons alone', () => {
  const closed: string[] = [];
  const { getByRole, getByTestId, queryByRole } = render(() => (
    <PaneTabBar
      ariaLabel="Pane tabs"
      tabs={[
        { id: 'log', kind: 'log', label: 'Log', icon: () => <span data-testid="log-icon" /> },
        { id: 'other', kind: 'log', label: 'Other' },
        {
          id: 'pinned',
          kind: 'pinned',
          label: 'Pinned',
          icon: () => <span />,
          closable: false,
        },
      ]}
      activeTabId="log"
      spawnEntries={[]}
      onSelectTab={() => {}}
      onCloseTab={(id) => closed.push(id)}
      onSpawn={() => {}}
    />
  ));
  const logTab = getByRole('tab', { name: 'Log' });
  const close = getByRole<HTMLButtonElement>('button', { name: 'Close Log' });
  expect(close.tabIndex).toBe(0);
  expect(close.matches('.ura-tab-close')).toBe(true);
  expect(logTab.firstElementChild).toBe(getByTestId('log-icon').closest('.ura-tab-icon-slot'));
  expect(close.parentElement).toBe(logTab.parentElement);
  expect(getByRole('tab', { name: 'Pinned' }).querySelector('.ura-tab-icon-slot')).not.toBeNull();
  expect(queryByRole('button', { name: 'Close Pinned' })).toBeNull();

  const middleClick = () =>
    new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true });
  fireEvent(getByRole('tab', { name: 'Pinned' }), middleClick());
  fireEvent(getByRole('tab', { name: 'Other' }), middleClick());
  fireEvent(close, middleClick());
  expect(closed).toEqual(['other', 'log']);
});
