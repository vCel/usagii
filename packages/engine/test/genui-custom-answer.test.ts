import { describe, expect, test } from 'bun:test';
import { CHOICE_CUSTOM_ANSWER_ID, MAX_INLINE_ATTACHMENT_DATA_URL_CHARS } from '@usagii/shared';
import {
  GenUiInteractionCoordinator,
  type PendingInteractiveMacro,
} from '../src/genui/interaction-coordinator';

const threadId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const turnId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const screenshot = {
  name: 'pasted-image.png',
  mimeType: 'image/png',
  sizeBytes: 12,
  dataUrl: 'data:image/png;base64,AAAA',
};

function choice(props: Partial<Extract<PendingInteractiveMacro, { type: 'Choice' }>['props']>) {
  return {
    type: 'Choice',
    props: {
      q: 'Pick a strategy',
      opts: [
        { id: 'a', label: 'Option A' },
        { id: 'b', label: 'Option B' },
      ],
      ...props,
    },
  } as PendingInteractiveMacro;
}

function setup(macro: PendingInteractiveMacro, blockId: string) {
  const coordinator = new GenUiInteractionCoordinator();
  const answer = coordinator.awaitInteraction({ threadId, turnId, blockId, macro });
  let seq = 0;
  const submit = (value: unknown) => {
    seq += 1;
    return coordinator.handleInteraction({
      threadId,
      turnId,
      blockId,
      actionId: `act-${blockId}-${seq}`,
      interaction: { kind: 'submit', value },
    } as Parameters<GenUiInteractionCoordinator['handleInteraction']>[0]);
  };
  return { answer, submit };
}

describe('GenUiInteractionCoordinator custom answers and attachments', () => {
  test('single Choice accepts the "Other" pick with a typed answer when allowCustomAnswer is on', async () => {
    const { answer, submit } = setup(choice({ allowCustomAnswer: true }), 'blk-other');
    expect(submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID })).toMatchObject({
      status: 'rejected',
      code: 'invalid_value',
    });
    expect(
      submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID, customAnswer: '  Use a canary rollout  ' }),
    ).toMatchObject({ status: 'ok' });
    expect(await answer).toEqual({
      choiceId: CHOICE_CUSTOM_ANSWER_ID,
      label: 'Use a canary rollout',
      customAnswer: 'Use a canary rollout',
    });
  });

  test('single Choice accepts "Other" with only an attached file', async () => {
    const { answer, submit } = setup(choice({ allowCustomAnswer: true }), 'blk-other-file');
    expect(submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID, attachments: [screenshot] })).toMatchObject({
      status: 'ok',
    });
    expect(await answer).toEqual({
      choiceId: CHOICE_CUSTOM_ANSWER_ID,
      label: 'Other',
      attachments: [screenshot],
    });
  });

  test('custom answers are rejected when the card did not offer "Other"', () => {
    const { submit } = setup(choice({}), 'blk-no-other');
    expect(
      submit({ choiceId: CHOICE_CUSTOM_ANSWER_ID, customAnswer: 'Something else' }),
    ).toMatchObject({ status: 'rejected', code: 'invalid_value' });
    expect(submit({ choiceId: 'a', customAnswer: 'Something else' })).toMatchObject({
      status: 'rejected',
      code: 'invalid_value',
    });
  });

  test('multi Choice accepts "Other" alone and alongside listed options', async () => {
    const first = setup(choice({ multiple: true, allowCustomAnswer: true }), 'blk-multi-other');
    expect(first.submit({ choiceIds: [] })).toMatchObject({ status: 'rejected' });
    expect(first.submit({ choiceIds: [], customAnswer: 'Tablet' })).toMatchObject({
      status: 'ok',
    });
    expect(await first.answer).toEqual({ choiceIds: [], labels: [], customAnswer: 'Tablet' });

    const second = setup(choice({ multiple: true, allowCustomAnswer: true }), 'blk-multi-mixed');
    expect(
      second.submit({ choiceIds: ['b'], customAnswer: 'Tablet', note: 'Both please' }),
    ).toMatchObject({ status: 'ok' });
    expect(await second.answer).toEqual({
      choiceIds: ['b'],
      labels: ['Option B'],
      customAnswer: 'Tablet',
      note: 'Both please',
    });
  });

  test('note attachments pass through on a listed pick and on Dismiss when the card offers files', async () => {
    const picked = setup(choice({ allowCustomAnswer: true }), 'blk-note-file');
    expect(
      picked.submit({ choiceId: 'a', note: 'See screenshot', attachments: [screenshot] }),
    ).toMatchObject({ status: 'ok' });
    expect(await picked.answer).toEqual({
      choiceId: 'a',
      label: 'Option A',
      attachments: [screenshot],
      note: 'See screenshot',
    });

    const dismissed = setup(choice({ allowCustomAnswer: true }), 'blk-dismiss-file');
    expect(dismissed.submit({ dismissed: true, attachments: [screenshot] })).toMatchObject({
      status: 'ok',
    });
    expect(await dismissed.answer).toEqual({ dismissed: true, attachments: [screenshot] });
  });

  test('files are rejected from a card that did not offer them', () => {
    const reject = { status: 'rejected', code: 'invalid_value' };
    const plain = setup(choice({}), 'blk-plain-files');
    expect(plain.submit({ choiceId: 'a', attachments: [screenshot] })).toMatchObject(reject);
    expect(plain.submit({ dismissed: true, attachments: [screenshot] })).toMatchObject(reject);
    expect(plain.submit({ choiceId: 'a', note: 'fine' })).toMatchObject({ status: 'ok' });

    const form = setup(
      {
        type: 'Form',
        props: { title: 'Details', fields: [{ name: 'n', label: 'Name', type: 'text' }] },
      } as PendingInteractiveMacro,
      'blk-form-files',
    );
    expect(form.submit({ dismissed: true, attachments: [screenshot] })).toMatchObject(reject);

    const paged = setup(
      {
        type: 'PagedPrompt',
        props: {
          title: 'Pick',
          pages: [{ id: 'p', question: 'Which?', kind: 'choice', opts: [{ id: 'x', label: 'X' }] }],
        },
      } as PendingInteractiveMacro,
      'blk-paged-choice-files',
    );
    expect(paged.submit({ answers: { p: 'x' }, attachments: { p: [screenshot] } })).toMatchObject(
      reject,
    );
  });

  test('a deferred submit for a known streamed block follows the same card rules', () => {
    const coordinator = new GenUiInteractionCoordinator();
    const blockId = 'blk-streamed';
    coordinator.registerKnownBlockPatch(threadId, turnId, blockId, [
      { op: 'add', path: '/root', value: 'main' },
      { op: 'add', path: '/elements/main', value: choice({}) },
    ]);
    let seq = 0;
    const submit = (value: unknown, id = blockId) => {
      seq += 1;
      return coordinator.handleInteraction({
        threadId,
        turnId,
        blockId: id,
        actionId: `act-deferred-${seq}`,
        interaction: { kind: 'submit', value },
      } as Parameters<GenUiInteractionCoordinator['handleInteraction']>[0]);
    };
    const reject = { status: 'rejected', code: 'invalid_value' };
    expect(submit({ choiceId: 'a', attachments: [screenshot] })).toMatchObject(reject);
    expect(submit({ choiceId: 'zzz' })).toMatchObject(reject);
    expect(submit({ choiceId: 'a' })).toMatchObject({ status: 'ok' });

    // A block whose macro is not known still gets the size and shape limits.
    coordinator.registerKnownBlock(threadId, turnId, 'blk-opaque');
    expect(submit({ customAnswer: 'x'.repeat(5000) }, 'blk-opaque')).toMatchObject(reject);
    expect(submit({ attachments: [{ name: 'x' }] }, 'blk-opaque')).toMatchObject(reject);
    expect(submit({ attachments: { page: [screenshot] } }, 'blk-opaque')).toMatchObject({
      status: 'ok',
    });
  });

  test('malformed or oversized attachments are rejected', () => {
    const { submit } = setup(choice({ allowCustomAnswer: true }), 'blk-bad-files');
    const reject = { status: 'rejected', code: 'invalid_value' };
    expect(submit({ choiceId: 'a', attachments: 'nope' })).toMatchObject(reject);
    expect(submit({ choiceId: 'a', attachments: [{ ...screenshot, extra: 1 }] })).toMatchObject(
      reject,
    );
    expect(
      submit({ choiceId: 'a', attachments: [{ ...screenshot, dataUrl: 'https://example.com' }] }),
    ).toMatchObject(reject);
    expect(
      submit({
        choiceId: 'a',
        attachments: [
          {
            ...screenshot,
            dataUrl: `data:image/png;base64,${'A'.repeat(MAX_INLINE_ATTACHMENT_DATA_URL_CHARS)}`,
          },
        ],
      }),
    ).toMatchObject(reject);
    expect(
      submit({ choiceId: 'a', attachments: Array.from({ length: 7 }, () => screenshot) }),
    ).toMatchObject(reject);
    expect(submit({ dismissed: true, attachments: [{ name: 'x' }] })).toMatchObject(reject);
  });

  test('PagedPrompt passes per-page attachments through and rejects unknown pages', async () => {
    const macro = {
      type: 'PagedPrompt',
      props: {
        title: 'Bug report',
        pages: [{ id: 'steps', question: 'What happened?', kind: 'text' }],
      },
    } as PendingInteractiveMacro;
    const { answer, submit } = setup(macro, 'blk-paged-files');
    expect(
      submit({ answers: { steps: 'It crashed' }, attachments: { other: [screenshot] } }),
    ).toMatchObject({ status: 'rejected', code: 'invalid_value' });
    expect(
      submit({ answers: { steps: 'It crashed' }, attachments: { steps: [screenshot] } }),
    ).toMatchObject({ status: 'ok' });
    expect(await answer).toEqual({
      answers: { steps: 'It crashed' },
      attachments: { steps: [screenshot] },
    });
  });
});
