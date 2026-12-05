import { afterEach, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import { CommitGraph } from '../src/primitives/display/CommitGraph';

afterEach(cleanup);

test('renders multi-lane bezier commit graph with branch ref pills and click callback', () => {
  let clicked = '';
  const view = render(() => (
    <CommitGraph
      title="feat/fluid-reasoning"
      items={[
        {
          id: 'aaaa1111',
          shortId: 'aaaa111',
          title: 'Merge branch',
          author: 'Alice',
          timeLabel: 'now',
          parents: ['bbbb2222', 'cccc3333'],
          refs: ['feat/fluid-reasoning'],
        },
        {
          id: 'bbbb2222',
          shortId: 'bbbb222',
          title: 'Mainline fix',
          author: 'Main',
          timeLabel: '5m',
          parents: ['dddd4444'],
          refs: ['main'],
        },
        {
          id: 'cccc3333',
          shortId: 'cccc333',
          title: 'Feature commit',
          author: 'Alice',
          timeLabel: '10m',
          parents: ['dddd4444'],
        },
        {
          id: 'dddd4444',
          shortId: 'dddd444',
          title: 'Base commit',
          author: 'Main',
          timeLabel: '1h',
        },
      ]}
      onSelectCommit={(id) => {
        clicked = id;
      }}
    />
  ));

  expect(view.container.querySelectorAll('.ura-cg-node').length).toBe(4);
  expect(view.container.querySelectorAll('.ura-cg-edge').length).toBe(4);
  expect(view.container.querySelectorAll('.ura-cg-ref').length).toBe(2);

  fireEvent.click(view.getByText('Feature commit'));
  expect(clicked).toBe('cccc3333');
});

test('compact mode hides author column for narrow inspector surfaces', () => {
  const view = render(() => (
    <CommitGraph
      compact
      items={[
        {
          id: '1111aaaa',
          shortId: '1111aaa',
          title: 'Compact row',
          author: 'Alice',
          timeLabel: '2m',
        },
      ]}
    />
  ));

  expect(view.container.querySelector('.ura-cg-card')?.getAttribute('data-compact')).toBe('true');
  expect(view.container.querySelector('.ura-cg-author')).toBeNull();
  expect(view.getByText('Compact row')).toBeTruthy();
  expect(view.queryByRole('button')).toBeNull();
});

test('deduplicates redundant remote-tracking refs and caps compact refs to one pill', () => {
  const view = render(() => (
    <CommitGraph
      compact
      items={[
        {
          id: '1111aaaa',
          shortId: '1111aaa',
          title: 'Merge branch fix',
          author: 'Alice',
          timeLabel: '3m',
          refs: ['main', 'origin/main'],
        },
        {
          id: '2222bbbb',
          shortId: '2222bbb',
          title: 'Remote only commit',
          author: 'Alice',
          timeLabel: '10m',
          refs: ['origin/release'],
        },
        {
          id: '3333cccc',
          shortId: '3333ccc',
          title: 'Multi-branch commit',
          author: 'Alice',
          timeLabel: '15m',
          refs: ['feat/one', 'feat/two'],
        },
      ]}
    />
  ));

  const rows = view.container.querySelectorAll('.ura-cg-row');
  expect(rows[0]?.querySelectorAll('.ura-cg-ref').length).toBe(1);
  expect(rows[0]?.querySelector('.ura-cg-ref')?.textContent).toBe('main');
  expect(rows[0]?.getAttribute('title')).toBe('Merge branch fix (main, origin/main)');

  expect(rows[1]?.querySelectorAll('.ura-cg-ref').length).toBe(1);
  expect(rows[1]?.querySelector('.ura-cg-ref')?.textContent).toBe('origin/release');

  expect(rows[2]?.querySelectorAll('.ura-cg-ref').length).toBe(1);
  expect(rows[2]?.querySelector('.ura-cg-ref')?.textContent).toBe('feat/one');
});
