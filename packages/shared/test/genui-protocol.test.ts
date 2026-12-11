import { describe, expect, test } from 'bun:test';
import {
  AGENT_EVENT_VERSION,
  agentEventSchema,
  decodeMessage,
  encodeMessage,
  MESSAGE_TYPES,
  ProtocolError,
} from '../src';
import { decodeDurableMessage, encodeDurableMessage } from '../src/turn-protocol';

const threadId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const turnId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('GenUI v1 IPC envelopes and normalized AgentEvent variants', () => {
  test('MESSAGE_TYPES includes the 3 GenUI wire types', () => {
    expect(MESSAGE_TYPES).toContain('ui_spec_patch');
    expect(MESSAGE_TYPES).toContain('ui_interaction_submit');
    expect(MESSAGE_TYPES).toContain('ui_action_result');
    expect(MESSAGE_TYPES.length).toBe(245);
  });

  test('root and durable decoders round-trip ui_spec_patch, ui_interaction_submit, and ui_action_result', () => {
    const patchMsg = {
      v: 1 as const,
      id: 'g-1',
      type: 'ui_spec_patch' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-1',
        sourceTier: 'frontier-spec' as const,
        patches: [
          { op: 'add' as const, path: '/root', value: 'main' },
          {
            op: 'add' as const,
            path: '/elements/main',
            value: { type: 'Diagram', props: { kind: 'flowchart', code: 'A-->B' } },
          },
        ],
        isComplete: true,
      },
    };
    const submitMsg = {
      v: 1 as const,
      id: 'g-2',
      type: 'ui_interaction_submit' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-1',
        actionId: 'act-1',
        interaction: { kind: 'submit' as const, value: { choiceId: 'opt-a' } },
      },
    };
    const localMsg = {
      v: 1 as const,
      id: 'g-3',
      type: 'ui_interaction_submit' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-2',
        actionId: 'act-2',
        interaction: {
          kind: 'local' as const,
          patches: [{ op: 'replace' as const, path: '/state/tab', value: 'summary' }],
        },
      },
    };
    const okResultMsg = {
      v: 1 as const,
      id: 'g-4',
      type: 'ui_action_result' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-1',
        actionId: 'act-1',
        status: 'ok' as const,
      },
    };
    const rejectedResultMsg = {
      v: 1 as const,
      id: 'g-5',
      type: 'ui_action_result' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-1',
        actionId: 'act-1',
        status: 'rejected' as const,
        code: 'stale_action' as const,
      },
    };

    for (const msg of [patchMsg, submitMsg, localMsg, okResultMsg, rejectedResultMsg]) {
      const encodedRoot = encodeMessage(msg);
      expect(decodeMessage(encodedRoot)).toEqual(msg);
      const encodedDurable = encodeDurableMessage(msg);
      expect(decodeDurableMessage(encodedDurable)).toEqual(msg);
    }
  });

  test('ordinary GenUI IPC serializes a private reference but refuses the old raw credential field', () => {
    const submit = {
      v: 1 as const,
      id: 'private-ref',
      type: 'ui_interaction_submit' as const,
      payload: {
        threadId,
        turnId,
        blockId: 'blk-1',
        actionId: 'act-1',
        interaction: {
          kind: 'submit' as const,
          value: { inputRef: 'genui:0123456789abcdef0123456789abcdef' },
        },
      },
    };
    expect(decodeMessage(encodeMessage(submit))).toEqual(submit);
    expect(() =>
      encodeMessage({
        ...submit,
        payload: {
          ...submit.payload,
          interaction: { kind: 'submit', value: { ephemeralValue: 'mock-value' } },
        },
      }),
    ).toThrow(ProtocolError);
  });

  test('rejects invalid versions, smuggled authority/secret fields, and malformed pointers with fixed diagnostics', () => {
    expect(() =>
      decodeMessage({
        v: 2,
        id: 'g-v2',
        type: 'ui_interaction_submit',
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          interaction: { kind: 'submit', value: 'a' },
        },
      }),
    ).toThrow(ProtocolError);

    const invalidFrames = [
      {
        v: 1,
        id: 'g-bad-1',
        type: 'ui_interaction_submit',
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          principal: 'SECRET',
          interaction: { kind: 'submit', value: 'a' },
        },
      },
      {
        v: 1,
        id: 'g-bad-2',
        type: 'ui_interaction_submit',
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          interaction: { kind: 'submit', value: { apiKey: 'SECRET' } },
        },
      },
      {
        v: 1,
        id: 'g-bad-3',
        type: 'ui_interaction_submit',
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          interaction: {
            kind: 'local',
            patches: [{ op: 'add', path: '/__proto__/polluted', value: true }],
          },
        },
      },
      {
        v: 1,
        id: 'g-bad-4',
        type: 'ui_action_result',
        payload: {
          threadId,
          turnId,
          blockId: 'blk-1',
          actionId: 'act-1',
          status: 'ok',
          code: 'stale_action',
        },
      },
    ];

    for (const frame of invalidFrames) {
      let caught: unknown;
      try {
        decodeMessage(frame);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ProtocolError);
      if (caught instanceof ProtocolError) {
        expect(caught.code).toBe('malformed');
        expect(caught.message).not.toContain('SECRET');
      }
    }
  });

  test('agentEventSchema supports ui_spec_patch and ui_action_result alongside existing 7 kinds', () => {
    const specEvent = {
      v: AGENT_EVENT_VERSION,
      kind: 'ui_spec_patch' as const,
      type: 'ui_spec_patch' as const,
      turnId: 'turn-1',
      blockId: 'blk-1',
      sourceTier: 'guided-tools' as const,
      patches: [{ op: 'add' as const, path: '/root', value: 'main' }],
      isComplete: true,
    };
    expect(agentEventSchema.parse(specEvent)).toEqual(specEvent);

    const actionOk = {
      v: AGENT_EVENT_VERSION,
      kind: 'ui_action_result',
      type: 'ui_action_result',
      turnId: 'turn-1',
      blockId: 'blk-1',
      actionId: 'act-1',
      status: 'ok',
    } as const;
    expect(agentEventSchema.parse(actionOk)).toEqual(actionOk);

    const actionRejected = {
      v: AGENT_EVENT_VERSION,
      kind: 'ui_action_result',
      type: 'ui_action_result',
      turnId: 'turn-1',
      blockId: 'blk-1',
      actionId: 'act-1',
      status: 'rejected',
      code: 'aborted',
    } as const;
    expect(agentEventSchema.parse(actionRejected)).toEqual(actionRejected);

    // Mismatched type/kind or unknown key is rejected.
    expect(
      agentEventSchema.safeParse({
        ...specEvent,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      agentEventSchema.safeParse({
        ...actionOk,
        code: 'stale_action',
      }).success,
    ).toBe(false);
  });
});
