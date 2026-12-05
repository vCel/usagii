import { expect, test } from 'bun:test';
import {
  groupThoughtChapters,
  mapThinkingSteps,
  parseThoughtSegments,
  visibleThinkingChips,
} from '../src/components/chat/thinking/thinking-steps';
import type { HydratedActivity } from '../src/lib/chat-session';

const tool = (
  id: string,
  toolKind: string,
  extra: Partial<Extract<HydratedActivity, { kind: 'tool' }>> = {},
): HydratedActivity => ({
  kind: 'tool',
  id,
  toolCallId: id,
  title: id,
  toolKind,
  status: 'completed',
  ...extra,
});

test('groups consecutive search and read calls but not across thought boundaries', () => {
  const steps = mapThinkingSteps(
    [
      tool('search', 'search', { query: 'Lisbon' }),
      tool('fetch', 'fetch', { urls: ['https://example.com/trips'] }),
      { kind: 'thought', id: 'thought', text: 'Compare options.\nFull reasoning.' },
      tool('read-1', 'read', { paths: ['src/a.ts'] }),
      tool('read-2', 'read', { paths: ['src/b.ts'] }),
      tool('fetch-2', 'fetch'),
    ],
    [],
    false,
  );
  expect(steps.map(({ kind }) => kind)).toEqual(['search', 'thought', 'read', 'search']);
  expect(steps[0]?.chips.map(({ label }) => label)).toEqual(['Lisbon', 'example.com/trips']);
  expect(steps[1]?.text).toBe('Compare options.\nFull reasoning.');
  expect(steps[2]?.chips.map(({ label }) => label)).toEqual(['a.ts', 'b.ts']);
});

test('coalesces consecutive thought chunks, splits paragraphs, and extracts bold headings', () => {
  const coalesced = mapThinkingSteps(
    [
      { kind: 'thought', id: 'th-1', text: 'Answer' },
      { kind: 'thought', id: 'th-2', text: ' as Builder.' },
    ],
    [],
    true,
  );
  expect(coalesced).toHaveLength(1);
  expect(coalesced[0]).toMatchObject({
    id: 'th-1',
    kind: 'thought',
    state: 'current',
    text: 'Answer as Builder.',
  });

  const paragraphs = mapThinkingSteps(
    [
      {
        kind: 'thought',
        id: 'th-multi',
        text: 'Para 1.\n\nPara 2.\n\n**Checking files**\nPara 3 body.',
      },
    ],
    [],
    true,
  );
  expect(paragraphs.map(({ state, text, detail }) => ({ state, text, detail }))).toEqual([
    { state: 'past', text: 'Para 1.', detail: undefined },
    { state: 'past', text: 'Para 2.', detail: undefined },
    { state: 'current', text: 'Checking files', detail: 'Para 3 body.' },
  ]);
});

test('prefers a running tool over the latest thought and flags failed tools', () => {
  const activity: HydratedActivity[] = [
    tool('failed', 'edit', { status: 'failed', paths: ['src/broken.ts'] }),
    tool('running', 'execute', { status: 'in_progress', command: 'bun test' }),
    { kind: 'thought', id: 'latest', text: 'Waiting for results.' },
  ];
  expect(mapThinkingSteps(activity, [], true).map(({ state }) => state)).toEqual([
    'failed',
    'current',
    'past',
  ]);
  expect(mapThinkingSteps(activity.slice(2), [], true)[0]?.state).toBe('current');
  expect(mapThinkingSteps(activity, [], false)[1]?.state).toBe('past');
});

test('marks non-zero execute exit codes as failed and extracts shell description', () => {
  const steps = mapThinkingSteps(
    [
      tool('sh-1', 'execute', {
        title: 'shell',
        status: 'completed',
        command: 'git status',
        description: 'Check repository status',
        exitCode: 1,
      }),
    ],
    [],
    false,
  );
  expect(steps[0]).toMatchObject({
    kind: 'execute',
    state: 'failed',
    failed: true,
    value: 'git status',
    description: 'Check repository status',
    exitCode: 1,
  });
});

test('shows the first four chips and counts the rest', () => {
  const chips = Array.from({ length: 7 }, (_, i) => ({ label: String(i), detail: String(i) }));
  expect(visibleThinkingChips(chips, false)).toEqual({ chips: chips.slice(0, 4), more: 3 });
  expect(visibleThinkingChips(chips, true)).toEqual({ chips, more: 0 });
});

test('heals mid-sentence line wraps like conductor\\n\\ntrack state. and groups long unheaded trails into chapters', () => {
  const segments = parseThoughtSegments(
    'Gather remote branches, recent commits, conductor\n\ntrack state.\n\nNext paragraph.',
  );
  expect(segments).toEqual([
    { body: 'Gather remote branches, recent commits, conductor track state.' },
    { body: 'Next paragraph.' },
  ]);

  const steps = mapThinkingSteps(
    [
      {
        kind: 'thought',
        id: 'th-1',
        text: 'One.\n\nTwo.\n\nThree.\n\nFour.',
      },
    ],
    [],
    false,
  );
  const chapters = groupThoughtChapters(steps);
  expect(chapters).toHaveLength(2);
  expect(chapters[0]?.steps).toHaveLength(3);
  expect(chapters[1]?.steps).toHaveLength(1);
});

test('grouped tools keep every outputRef deduped by digest, with the singular as first', () => {
  const refA = { digest: 'a'.repeat(64), byteLength: 20_000 };
  const refB = { digest: 'b'.repeat(64), byteLength: 30_000 };
  // Consecutive reads group into one step (executes intentionally split).
  const steps = mapThinkingSteps(
    [
      tool('read-1', 'read', { paths: ['src/a.ts'], outputRef: refA }),
      tool('read-2', 'read', { paths: ['src/b.ts'], outputRef: refB }),
      tool('read-3', 'read', { paths: ['src/c.ts'], outputRef: refA }),
    ],
    [],
    false,
  );
  expect(steps).toHaveLength(1);
  expect(steps[0]?.kind).toBe('read');
  expect(steps[0]?.toolCallCount).toBe(3);
  expect(steps[0]?.outputRefs).toEqual([refA, refB]);
  expect(steps[0]?.outputRef).toEqual(refA);
});

test('clears thought current state once a tool has run after it', () => {
  const steps = mapThinkingSteps(
    [
      { kind: 'thought', id: 'th-1', text: 'Planning.' },
      {
        kind: 'tool',
        id: 't-1',
        toolCallId: 'c1',
        title: 'shell',
        toolKind: 'execute',
        status: 'completed',
        command: 'git status',
      },
    ],
    [],
    true,
  );
  expect(steps.find((s) => s.kind === 'thought')?.state).toBe('past');
});
