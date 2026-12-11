import { describe, expect, test } from 'bun:test';
import { ChartSchema, PagedPromptSchema } from '@usagii/shared';
import {
  applyJsonPatchOps,
  applyLocalPatchesToBlock,
  applyUiActionResultToBlock,
  applyUiSpecPatchToBlock,
  applyUiTransportErrorToBlock,
  type GenUiBlockState,
  mergeGenUiBlocks,
  resolveRootMacro,
} from '../src/lib/genui-store';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const TURN_ID = '22222222-2222-4222-8222-222222222222';

describe('GenUI RFC 6902 store', () => {
  test('applies add, replace, remove, move, copy, and test patches immutably', () => {
    const initial = { root: null, elements: {}, state: {} };
    const afterAdd = applyJsonPatchOps(initial, [
      { op: 'add', path: '/root', value: 'main' },
      {
        op: 'add',
        path: '/elements/main',
        value: {
          type: 'KeyValueCard',
          props: { title: 'Initial', items: [{ k: 'env', v: 'dev' }] },
        },
      },
      { op: 'add', path: '/state/tab', value: 0 },
    ]);

    expect(initial.root).toBeNull();
    expect(afterAdd.root).toBe('main');
    expect(afterAdd.elements.main?.type).toBe('KeyValueCard');
    expect(afterAdd.state.tab).toBe(0);

    const afterMutate = applyJsonPatchOps(afterAdd, [
      { op: 'test', path: '/state/tab', value: 0 },
      { op: 'replace', path: '/state/tab', value: 2 },
      { op: 'copy', path: '/state/tabCopy', from: '/state/tab' },
      { op: 'move', path: '/state/activeTab', from: '/state/tabCopy' },
      { op: 'remove', path: '/state/tab' },
    ]);

    expect(afterMutate.state.tab).toBeUndefined();
    expect(afterMutate.state.activeTab).toBe(2);

    const failedTest = applyJsonPatchOps(afterMutate, [
      { op: 'test', path: '/state/activeTab', value: 99 },
      { op: 'replace', path: '/state/activeTab', value: 5 },
    ]);
    expect(failedTest.state.activeTab).toBe(2);
  });

  test('rejects prototype pollution segments and micro-primitive components', () => {
    const doc = applyJsonPatchOps({ root: null, elements: {}, state: {} }, [
      {
        op: 'add',
        path: '/elements/__proto__',
        value: { type: 'KeyValueCard', props: { items: [] } },
      },
      { op: 'add', path: '/state/constructor', value: 'evil' },
      { op: 'add', path: '/elements/bad', value: { type: 'Box', props: { gap: 4 } } as never },
      {
        op: 'add',
        path: '/elements/good',
        value: { type: 'Tabs', props: { items: [{ label: 'One', body: 'Hello' }] } },
      },
    ]);

    expect(Object.keys(doc.elements)).toEqual(['good']);
    expect(Object.hasOwn(doc.state, 'constructor')).toBe(false);
  });

  test('deduplicates frameIds and tracks interaction settlement lifecycle', () => {
    const patch1 = applyUiSpecPatchToBlock(
      undefined,
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'blk-1',
        sourceTier: 'guided-tools',
        patches: [
          { op: 'add', path: '/root', value: 'main' },
          {
            op: 'add',
            path: '/elements/main',
            value: {
              type: 'Choice',
              props: {
                q: 'Pick one',
                opts: [
                  { id: 'a', label: 'Alpha' },
                  { id: 'b', label: 'Beta' },
                ],
              },
            },
          },
        ],
        isComplete: false,
      },
      'frame-1',
    );
    expect(patch1.status).toBe('streaming');
    expect(resolveRootMacro(patch1)?.type).toBe('Choice');

    // Duplicate frameId is a no-op returning exact same object reference
    const duplicate = applyUiSpecPatchToBlock(
      patch1,
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'blk-1',
        sourceTier: 'guided-tools',
        patches: [{ op: 'remove', path: '/elements/main' }],
        isComplete: true,
      },
      'frame-1',
    );
    expect(duplicate).toBe(patch1);

    const completed = applyUiSpecPatchToBlock(
      patch1,
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'blk-1',
        sourceTier: 'guided-tools',
        patches: [],
        isComplete: true,
      },
      'frame-2',
    );
    expect(completed.status).toBe('ready');

    const rejected = applyUiActionResultToBlock(completed, {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      blockId: 'blk-1',
      actionId: 'act-1',
      status: 'rejected',
      code: 'invalid_value',
    });
    expect(rejected.status).toBe('rejected');
    expect(rejected.rejectionCode).toBe('invalid_value');

    const submitted = applyUiActionResultToBlock(
      rejected,
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'blk-1',
        actionId: 'act-2',
        status: 'ok',
      },
      { choiceId: 'a' },
    );
    expect(submitted.status).toBe('submitted');
    expect(submitted.submittedValue).toEqual({ choiceId: 'a' });
    expect(submitted.rejectionCode).toBeUndefined();
  });

  test('applyLocalPatchesToBlock restricts edits to /state and mergeGenUiBlocks preserves terminal states', () => {
    const base: GenUiBlockState = {
      blockId: 'blk-t',
      turnId: TURN_ID,
      threadId: THREAD_ID,
      sourceTier: 'frontier-spec',
      root: 'main',
      elements: {
        main: {
          type: 'Tabs',
          props: {
            items: [
              { label: 'A', body: '1' },
              { label: 'B', body: '2' },
            ],
          },
        },
      },
      state: {},
      isComplete: true,
      status: 'ready',
    };

    const updated = applyLocalPatchesToBlock(base, [
      { op: 'add', path: '/state/activeTab', value: 1 },
      { op: 'replace', path: '/root', value: 'hijacked' },
    ]);
    expect(updated.root).toBe('main');
    expect(updated.state.activeTab).toBe(1);

    const hydrated: GenUiBlockState[] = [
      { ...base, status: 'submitted', submittedValue: { choiceId: 'a' } },
    ];
    const live: GenUiBlockState[] = [{ ...base, status: 'ready', state: { activeTab: 1 } }];
    const merged = mergeGenUiBlocks(hydrated, live);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.status).toBe('submitted');
    expect(merged[0]?.state.activeTab).toBe(1);
  });

  test('scopes child submissions by componentKey and keeps transport errors retryable', () => {
    const base = applyUiSpecPatchToBlock(undefined, {
      threadId: THREAD_ID,
      turnId: TURN_ID,
      blockId: 'blk-multi',
      sourceTier: 'frontier-spec',
      patches: [{ op: 'add', path: '/state/openuiSource', value: 'root = Stack([c1, c2])' }],
      isComplete: true,
    });

    const settledC1 = applyUiActionResultToBlock(
      base,
      {
        threadId: THREAD_ID,
        turnId: TURN_ID,
        blockId: 'blk-multi',
        actionId: 'a1',
        status: 'ok',
      },
      { componentKey: 'c1', choiceId: 'yes' },
    );
    expect(settledC1.status).toBe('ready');
    expect(settledC1.childSubmissions?.c1?.status).toBe('submitted');
    expect(settledC1.childSubmissions?.c2).toBeUndefined();

    const transportErr = applyUiTransportErrorToBlock(settledC1, 'c2');
    expect(transportErr.childSubmissions?.c2?.status).toBe('rejected');
    expect(transportErr.childSubmissions?.c2?.rejectionCode).toBeUndefined();
    expect(transportErr.childSubmissions?.c2?.transportError).toBe(true);
    expect(transportErr.childSubmissions?.c1?.status).toBe('submitted');
  });

  test('PagedPromptSchema rejects duplicate page IDs and ChartSchema rejects negative donut/radar values', () => {
    expect(
      PagedPromptSchema.safeParse({
        title: 'Dupes',
        pages: [
          { id: 'region', question: 'First?', kind: 'text' },
          { id: 'region', question: 'Second?', kind: 'text' },
        ],
      }).success,
    ).toBe(false);

    expect(
      ChartSchema.safeParse({
        kind: 'donut',
        labels: ['A', 'B'],
        series: [{ name: 'S', values: [10, -5] }],
      }).success,
    ).toBe(false);

    expect(
      ChartSchema.safeParse({
        kind: 'bar',
        labels: ['A', 'B'],
        series: [{ name: 'S', values: [10, -5] }],
      }).success,
    ).toBe(true);
  });
});
