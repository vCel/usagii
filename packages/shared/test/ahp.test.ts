import { describe, expect, test } from 'bun:test';
import * as shared from '../src/index';

const THREAD_ID = '3f9d1c2e-8a4b-4c3d-9e2f-1a2b3c4d5e6f';
const ACTION_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const MAX_I64 = '9223372036854775807';
const OVER_I64 = '9223372036854775808';

const validSendTurn: shared.AhpSendTurnAction = {
  type: 'send_turn',
  clientActionId: ACTION_ID,
  threadId: THREAD_ID,
  prompt: 'fix the login timeout',
  harnessId: 'codex',
  modelId: 'org/model',
};
const validApproveGate: shared.AhpApproveGateAction = {
  type: 'approve_gate',
  clientActionId: ACTION_ID,
  threadId: THREAD_ID,
  gateId: 'gate-1',
  decision: 'allow_for_session',
};
const validAbortTurn: shared.AhpAbortTurnAction = {
  type: 'abort_turn',
  threadId: THREAD_ID,
  clientActionId: ACTION_ID,
};
const validToggleChecklist: shared.AhpToggleChecklistAction = {
  type: 'toggle_checklist',
  clientActionId: ACTION_ID,
  threadId: THREAD_ID,
  checklistItemId: 'item:1',
  completed: true,
};
const validActions: shared.AhpClientAction[] = [
  validSendTurn,
  validApproveGate,
  validAbortTurn,
  validToggleChecklist,
];

describe('AHP client actions', () => {
  test('declares the four action types and parses each pinned user example', () => {
    expect(shared.AHP_CLIENT_ACTION_TYPES).toEqual([
      'send_turn',
      'approve_gate',
      'abort_turn',
      'toggle_checklist',
    ]);
    expect(shared.AhpAbortTurnActionSchema.parse(validAbortTurn)).toEqual(validAbortTurn);
    const send = shared.AhpSendTurnActionSchema.parse(validSendTurn);
    expect(send.modelId).toBe('org/model');
    expect(send.harnessId).toBe('codex');
    expect(shared.AhpApproveGateActionSchema.parse(validApproveGate).gateId).toBe('gate-1');
    expect(shared.AhpToggleChecklistActionSchema.parse(validToggleChecklist).completed).toBe(true);
    const types = validActions.map((action) => shared.AhpClientActionSchema.parse(action).type);
    expect(types).toEqual(['send_turn', 'approve_gate', 'abort_turn', 'toggle_checklist']);
  });

  test('requires clientActionId on every accepted action', () => {
    for (const action of validActions) {
      const { clientActionId: _omitted, ...withoutActionId } = action;
      expect(shared.AhpClientActionSchema.safeParse(withoutActionId).success).toBe(false);
      expect(
        shared.AhpClientActionSchema.safeParse({
          ...action,
          clientActionId: 'a1b2c3d4-e5f6-4a7b-cc9d-0e1f2a3b4c5d',
        }).success,
      ).toBe(false);
    }
  });

  test('accepts plain string identifiers as specified', () => {
    expect(
      shared.AhpHandshakeRequestSchema.safeParse({
        clientType: 'tauri-desktop',
        clientId: 'window-primary',
      }).success,
    ).toBe(true);
    expect(
      shared.AhpHandshakeResponseSchema.safeParse({
        connectionId: 'conn-1',
        currentServerSeq: '5',
        oldestRetainedSeq: '0',
        needsFullReload: false,
      }).success,
    ).toBe(true);
    expect(
      shared.AhpApproveGateActionSchema.safeParse({ ...validApproveGate, gateId: 'gate-1' })
        .success,
    ).toBe(true);
    expect(
      shared.AhpSendTurnActionSchema.safeParse({
        ...validSendTurn,
        modelId: 'org/model',
        harnessId: 'codex',
      }).success,
    ).toBe(true);
    expect(
      shared.AhpToggleChecklistActionSchema.safeParse({
        ...validToggleChecklist,
        checklistItemId: 'item:1',
      }).success,
    ).toBe(true);
  });

  test('JSON round-trips every action frame unchanged', () => {
    for (const action of validActions) {
      const wire = JSON.parse(JSON.stringify(action));
      expect(shared.AhpClientActionSchema.safeParse(wire)).toEqual({ success: true, data: action });
    }
  });

  test('rejects blank prompts and hostile extra fields including nested secret values', () => {
    expect(shared.AhpSendTurnActionSchema.safeParse({ ...validSendTurn, prompt: '' }).success).toBe(
      false,
    );
    expect(
      shared.AhpSendTurnActionSchema.safeParse({ ...validSendTurn, prompt: '   ' }).success,
    ).toBe(false);
    expect(shared.AhpSendTurnActionSchema.safeParse({ ...validSendTurn, prompt: 42 }).success).toBe(
      false,
    );
    for (const action of validActions) {
      expect(shared.AhpClientActionSchema.safeParse({ ...action, apiKey: 'sk-test' }).success).toBe(
        false,
      );
      expect(
        shared.AhpClientActionSchema.safeParse({ ...action, nested: { apiKey: 'sk-test' } })
          .success,
      ).toBe(false);
      expect(
        shared.AhpClientActionSchema.safeParse({ ...action, credentials: { token: 'tok' } })
          .success,
      ).toBe(false);
      expect(
        shared.AhpClientActionSchema.safeParse({ ...action, prompt: { nested: 'object' } }).success,
      ).toBe(false);
    }
  });

  test('rejects malformed UUIDs, enum values, booleans and removed fields', () => {
    expect(
      shared.AhpClientActionSchema.safeParse({ ...validSendTurn, threadId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      shared.AhpClientActionSchema.safeParse({
        ...validAbortTurn,
        turnId: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
      }).success,
    ).toBe(false);
    expect(
      shared.AhpClientActionSchema.safeParse({ ...validApproveGate, decision: 'ALLOW' }).success,
    ).toBe(false);
    expect(
      shared.AhpClientActionSchema.safeParse({ ...validApproveGate, decision: 'allow_all' })
        .success,
    ).toBe(false);
    expect(
      shared.AhpClientActionSchema.safeParse({ ...validToggleChecklist, completed: 'true' })
        .success,
    ).toBe(false);
    expect(
      shared.AhpClientActionSchema.safeParse({ ...validToggleChecklist, checklistItemId: '' })
        .success,
    ).toBe(false);
    expect(
      shared.AhpClientActionSchema.safeParse({
        ...validToggleChecklist,
        checklistItemId: 'x'.repeat(65),
      }).success,
    ).toBe(false);
  });
});

describe('AHP handshake pair', () => {
  test('AhpHandshakeRequestSchema parses pinned examples with no required extra tag', () => {
    expect(shared.AHP_CLIENT_TYPES).toEqual(['tauri-desktop', 'mobile-web', 'bot']);
    expect(
      shared.AhpHandshakeRequestSchema.parse({
        clientType: 'tauri-desktop',
        clientId: 'window-primary',
      }),
    ).toEqual({
      clientType: 'tauri-desktop',
      clientId: 'window-primary',
    });
    for (const clientType of shared.AHP_CLIENT_TYPES) {
      expect(
        shared.AhpHandshakeRequestSchema.safeParse({
          clientType,
          clientId: 'window-primary',
          lastServerSeq: '0',
        }).success,
      ).toBe(true);
      expect(
        shared.AhpHandshakeRequestSchema.safeParse({
          clientType,
          clientId: 'window-primary',
          lastServerSeq: MAX_I64,
        }).success,
      ).toBe(true);
    }
    expect(
      shared.AhpHandshakeRequestSchema.safeParse({
        clientType: 'tauri-desktop',
        clientId: 'window-primary',
        v: 1,
      }).success,
    ).toBe(false);
    expect(
      shared.AhpHandshakeRequestSchema.safeParse({
        clientType: 'desktop',
        clientId: 'window-primary',
      }).success,
    ).toBe(false);
    expect(
      shared.AhpHandshakeRequestSchema.safeParse({ clientType: 'tauri-desktop', clientId: '' })
        .success,
    ).toBe(false);
    for (const bad of [
      '-1',
      '01',
      '1_000',
      '1e3',
      '+1',
      ' 1',
      '1.0',
      OVER_I64,
      '18446744073709551615',
      0,
      null,
    ]) {
      expect(
        shared.AhpHandshakeRequestSchema.safeParse({
          clientType: 'tauri-desktop',
          clientId: 'window-primary',
          lastServerSeq: bad,
        }).success,
      ).toBe(false);
    }
  });

  test('AhpHandshakeResponseSchema parses the pinned response with a string connectionId', () => {
    expect(
      shared.AhpHandshakeResponseSchema.parse({
        connectionId: 'conn-1',
        currentServerSeq: '5',
        oldestRetainedSeq: '0',
        needsFullReload: false,
      }),
    ).toEqual({
      connectionId: 'conn-1',
      currentServerSeq: '5',
      oldestRetainedSeq: '0',
      needsFullReload: false,
    });
    expect(
      shared.AhpHandshakeResponseSchema.safeParse({
        connectionId: 'conn-1',
        currentServerSeq: '0',
        oldestRetainedSeq: '0',
        needsFullReload: true,
      }).success,
    ).toBe(true);
    expect(
      shared.AhpHandshakeResponseSchema.safeParse({
        connectionId: 'conn-1',
        currentServerSeq: MAX_I64,
        oldestRetainedSeq: '0',
        needsFullReload: false,
      }).success,
    ).toBe(true);
    expect(
      shared.AhpHandshakeResponseSchema.safeParse({
        connectionId: 'conn-1',
        currentServerSeq: '5',
        oldestRetainedSeq: '0',
      }).success,
    ).toBe(false);
    expect(
      shared.AhpHandshakeResponseSchema.safeParse({
        connectionId: 'conn-1',
        currentServerSeq: '5',
        oldestRetainedSeq: '0',
        needsFullReload: false,
        extra: 1,
      }).success,
    ).toBe(false);
    expect(
      shared.AhpHandshakeResponseSchema.safeParse({
        connectionId: 'conn-1',
        currentServerSeq: OVER_I64,
        oldestRetainedSeq: '0',
        needsFullReload: false,
      }).success,
    ).toBe(false);
  });
});

describe('AHP server envelope', () => {
  const gateEnvelope: shared.AhpEnvelope<shared.AhpGateStatusPayload> = {
    serverSeq: '1',
    threadId: THREAD_ID,
    timestamp: 1_700_000_000_000,
    payload: { kind: 'gate.status', gateId: 'gate-1', status: 'pending' },
  };
  const ephemeralEnvelope: shared.AhpEnvelope<shared.AhpEphemeralStatusPayload> = {
    serverSeq: '2',
    threadId: THREAD_ID,
    timestamp: 1_700_000_000_000,
    payload: { kind: 'ephemeral.status', status: 'running' },
  };

  test('parses allowlisted gate and ephemeral status payloads', () => {
    expect(shared.AhpEnvelopeSchema.safeParse(gateEnvelope).success).toBe(true);
    expect(shared.AhpEnvelopeSchema.safeParse(ephemeralEnvelope).success).toBe(true);
    expect(shared.AhpPublicPayloadSchema.safeParse(gateEnvelope.payload).success).toBe(true);
    expect(shared.AhpPublicPayloadSchema.safeParse(ephemeralEnvelope.payload).success).toBe(true);
  });

  test('envelope sequences are strictly positive canonical int64 decimals', () => {
    expect(
      shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, serverSeq: MAX_I64 }).success,
    ).toBe(true);
    for (const bad of ['0', '-1', '01', OVER_I64, ' 1', '1.0', 1]) {
      expect(shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, serverSeq: bad }).success).toBe(
        false,
      );
    }
  });

  test('payload allowlist rejects raw passthrough and credential smuggling', () => {
    expect(
      shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, payload: 'raw string' }).success,
    ).toBe(false);
    expect(shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, payload: 42 }).success).toBe(
      false,
    );
    expect(shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, payload: {} }).success).toBe(
      false,
    );
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...gateEnvelope,
        payload: { kind: 'gate.status', gateId: 'gate-1', status: 'pending', token: 'tok' },
      }).success,
    ).toBe(false);
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...gateEnvelope,
        payload: { kind: 'ephemeral.status', status: 'running', promptEcho: 'secret prompt text' },
      }).success,
    ).toBe(false);
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...gateEnvelope,
        payload: { kind: 'mystery.kind', data: 'anything' },
      }).success,
    ).toBe(false);
  });

  test('envelope rejects malformed frames and hostile extra fields', () => {
    expect(shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, threadId: 'nope' }).success).toBe(
      false,
    );
    expect(shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, timestamp: -1 }).success).toBe(
      false,
    );
    expect(shared.AhpEnvelopeSchema.safeParse({ ...gateEnvelope, apiKey: 'sk-test' }).success).toBe(
      false,
    );
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...gateEnvelope,
        payload: { ...gateEnvelope.payload, nested: { apiKey: 'sk-test' } },
      }).success,
    ).toBe(false);
    expect(
      shared.AhpEnvelopeSchema.safeParse({ serverSeq: '1', threadId: THREAD_ID, timestamp: 0 })
        .success,
    ).toBe(false);
  });

  test('JSON round-trip preserves sequences above the JS safe integer range', () => {
    const bigEnvelope = { ...gateEnvelope, serverSeq: MAX_I64 };
    const wire = JSON.parse(JSON.stringify(bigEnvelope));
    const parsed = shared.AhpEnvelopeSchema.safeParse(wire);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.serverSeq).toBe(MAX_I64);
      expect(parsed.data).toEqual(bigEnvelope);
    }
  });
});

describe('AhpEnvelope type compatibility', () => {
  test('narrowed AhpEnvelope<T> validates against the envelope schema', () => {
    const typed: shared.AhpEnvelope<shared.AhpGateStatusPayload> = {
      serverSeq: '7',
      threadId: THREAD_ID,
      timestamp: 1,
      payload: { kind: 'gate.status', gateId: 'gate-1', status: 'approved' },
    };
    expect(shared.AhpEnvelopeSchema.safeParse(typed).success).toBe(true);
    const widened: shared.AhpEnvelope = {
      ...typed,
      payload: { kind: 'ephemeral.status', status: 'settled' },
    };
    expect(shared.AhpEnvelopeSchema.safeParse(widened).success).toBe(true);
    expect(widened.payload.kind).toBe('ephemeral.status');
  });

  test('no parser bypasses the outbound payload allowlist', () => {
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        serverSeq: '1',
        threadId: THREAD_ID,
        timestamp: 0,
        payload: 'raw',
      }).success,
    ).toBe(false);
    expect(shared.AhpPublicPayloadSchema.safeParse('raw').success).toBe(false);
  });
});

describe('AHP ACK frames', () => {
  test('AhpAckStatusSchema is the ok|rejected status enum, not the ACK object', () => {
    expect(shared.AhpAckStatusSchema.options).toEqual(['ok', 'rejected']);
    expect(shared.AhpAckStatusSchema.safeParse('ok').success).toBe(true);
    expect(shared.AhpAckStatusSchema.safeParse('rejected').success).toBe(true);
    expect(shared.AhpAckStatusSchema.safeParse('partial').success).toBe(false);
    expect(shared.AhpAckStatusSchema.safeParse({ status: 'ok' }).success).toBe(false);
  });

  test('AhpAckSchema accepts ok and every exact error code', () => {
    expect(shared.AHP_ERROR_CODES).toEqual([
      'CONFLICT_STALE_ACTION',
      'MUTEX_LOCKED',
      'INVALID_PERMISSIONS',
      'THREAD_NOT_FOUND',
      'INTERNAL_ERROR',
    ]);
    expect(shared.AhpAckSchema.safeParse({ status: 'ok', clientActionId: ACTION_ID }).success).toBe(
      true,
    );
    for (const errorCode of shared.AHP_ERROR_CODES) {
      expect(
        shared.AhpAckSchema.safeParse({
          status: 'rejected',
          clientActionId: ACTION_ID,
          errorCode,
        }).success,
      ).toBe(true);
    }
  });

  test('errorReason is optional and closed to fixed safe messages', () => {
    expect(shared.AHP_ERROR_REASONS).toEqual([
      'stale action replay',
      'mutex contention',
      'insufficient permissions',
      'thread not found',
      'internal host error',
    ]);
    expect(
      shared.AhpAckSchema.safeParse({
        status: 'rejected',
        clientActionId: ACTION_ID,
        errorCode: 'THREAD_NOT_FOUND',
      }).success,
    ).toBe(true);
    for (const errorReason of shared.AHP_ERROR_REASONS) {
      expect(
        shared.AhpAckSchema.safeParse({
          status: 'rejected',
          clientActionId: ACTION_ID,
          errorCode: 'INTERNAL_ERROR',
          errorReason,
        }).success,
      ).toBe(true);
    }
    expect(
      shared.AhpAckSchema.safeParse({
        status: 'rejected',
        clientActionId: ACTION_ID,
        errorCode: 'THREAD_NOT_FOUND',
        errorReason: 'internal: leaked api key',
      }).success,
    ).toBe(false);
    expect(
      shared.AhpAckSchema.safeParse({
        status: 'rejected',
        clientActionId: ACTION_ID,
        errorCode: 'THREAD_NOT_FOUND',
        reason: 'secret internal reason',
      }).success,
    ).toBe(false);
    expect(
      shared.AhpAckSchema.safeParse({ status: 'rejected', clientActionId: ACTION_ID }).success,
    ).toBe(false);
    expect(
      shared.AhpAckSchema.safeParse({ status: 'partial', clientActionId: ACTION_ID }).success,
    ).toBe(false);
    expect(
      shared.AhpAckSchema.safeParse({
        status: 'ok',
        clientActionId: ACTION_ID,
        trace: { apiKey: 'sk-test' },
      }).success,
    ).toBe(false);
    expect(
      shared.AhpAckSchema.safeParse({ status: 'ok', clientActionId: 'not-a-uuid' }).success,
    ).toBe(false);
  });
});

describe('real action event envelopes', () => {
  const envelopeFor = (payload: shared.AhpPublicPayload, serverSeq = '1') => ({
    serverSeq,
    threadId: THREAD_ID,
    timestamp: 1_700_000_000_000,
    payload,
  });

  test('send_turn success emits a started turn.status envelope that JSON round-trips', () => {
    const envelope = envelopeFor({ kind: 'turn.status', status: 'started' }, '3');
    const wire = JSON.parse(JSON.stringify(envelope));
    expect(shared.AhpEnvelopeSchema.safeParse(wire)).toEqual({ success: true, data: envelope });
  });

  test('abort_turn emits an aborted turn.status envelope', () => {
    const envelope = envelopeFor({ kind: 'turn.status', status: 'aborted' }, '4');
    expect(shared.AhpEnvelopeSchema.safeParse(envelope).success).toBe(true);
  });

  test('toggle_checklist emits a checklist.status envelope carrying only the item state', () => {
    const envelope = envelopeFor(
      { kind: 'checklist.status', checklistItemId: 'item:1', completed: true },
      '5',
    );
    const parsed = shared.AhpEnvelopeSchema.parse(envelope);
    expect(parsed.payload).toEqual({
      kind: 'checklist.status',
      checklistItemId: 'item:1',
      completed: true,
    });
    const wire = JSON.parse(JSON.stringify(envelope));
    expect(shared.AhpEnvelopeSchema.safeParse(wire)).toEqual({ success: true, data: envelope });
  });

  test('approve_gate emits a gate.status envelope and a turn can complete or abort', () => {
    expect(
      shared.AhpEnvelopeSchema.safeParse(
        envelopeFor({ kind: 'gate.status', gateId: 'gate-1', status: 'approved' }, '6'),
      ).success,
    ).toBe(true);
    expect(
      shared.AhpEnvelopeSchema.safeParse(
        envelopeFor({ kind: 'turn.status', status: 'completed' }, '7'),
      ).success,
    ).toBe(true);
  });

  test('a rejected ACK outcome is a minimal action.result envelope with no error text', () => {
    const envelope = envelopeFor({ kind: 'action.result' }, '8');
    const wire = JSON.parse(JSON.stringify(envelope));
    expect(shared.AhpEnvelopeSchema.safeParse(wire)).toEqual({ success: true, data: envelope });
    const ack = shared.AhpAckSchema.parse({
      status: 'rejected',
      clientActionId: ACTION_ID,
      errorCode: 'MUTEX_LOCKED',
    });
    expect(ack.status).toBe('rejected');
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...envelope,
        payload: { kind: 'action.result', error: 'boom' },
      }).success,
    ).toBe(false);
  });

  test('event payloads carry no secret fields', () => {
    const payloads: shared.AhpPublicPayload[] = [
      { kind: 'gate.status', gateId: 'gate-1', status: 'pending' },
      { kind: 'ephemeral.status', status: 'running' },
      { kind: 'turn.status', status: 'started' },
      { kind: 'checklist.status', checklistItemId: 'item:1', completed: false },
      { kind: 'action.result' },
    ];
    for (const payload of payloads) {
      expect(
        shared.AhpPublicPayloadSchema.safeParse({ ...payload, apiKey: 'sk-test' }).success,
      ).toBe(false);
      expect(
        shared.AhpPublicPayloadSchema.safeParse({ ...payload, nested: { apiKey: 'sk-test' } })
          .success,
      ).toBe(false);
      expect(
        shared.AhpPublicPayloadSchema.safeParse({ ...payload, promptEcho: 'secret prompt text' })
          .success,
      ).toBe(false);
      expect(shared.AhpPublicPayloadSchema.safeParse({ ...payload, token: 'tok' }).success).toBe(
        false,
      );
    }
  });
});

describe('embedded acknowledgment in the envelope', () => {
  const rejectedAckEnvelope: shared.AhpEnvelope<shared.AhpActionResultPayload> = {
    serverSeq: '1',
    threadId: THREAD_ID,
    timestamp: 1,
    payload: { kind: 'action.result' },
    ack: { clientActionId: ACTION_ID, status: 'rejected', errorCode: 'MUTEX_LOCKED' },
  };

  test('parses the exact rejected-ACK envelope example', () => {
    expect(shared.AhpEnvelopeSchema.parse(rejectedAckEnvelope)).toEqual(rejectedAckEnvelope);
  });

  test('parses the ok ACK variant embedded in the same envelope', () => {
    const okAckEnvelope: shared.AhpEnvelope<shared.AhpActionResultPayload> = {
      serverSeq: '1',
      threadId: THREAD_ID,
      timestamp: 1,
      payload: { kind: 'action.result' },
      ack: { clientActionId: ACTION_ID, status: 'ok' },
    };
    expect(shared.AhpEnvelopeSchema.parse(okAckEnvelope)).toEqual(okAckEnvelope);
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...okAckEnvelope,
        ack: { clientActionId: ACTION_ID, status: 'ok', errorCode: 'MUTEX_LOCKED' },
      }).success,
    ).toBe(false);
  });

  test('JSON round-trip keeps the ack inside the same envelope', () => {
    const wire = JSON.parse(JSON.stringify(rejectedAckEnvelope));
    expect(shared.AhpEnvelopeSchema.safeParse(wire)).toEqual({
      success: true,
      data: rejectedAckEnvelope,
    });
  });

  test('ack is optional and requires a valid action UUID and closed codes', () => {
    const withoutAck: shared.AhpEnvelope<shared.AhpActionResultPayload> = {
      serverSeq: '1',
      threadId: THREAD_ID,
      timestamp: 1,
      payload: { kind: 'action.result' },
    };
    expect(shared.AhpEnvelopeSchema.parse(withoutAck)).toEqual(withoutAck);
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...withoutAck,
        ack: { clientActionId: 'not-a-uuid', status: 'ok' },
      }).success,
    ).toBe(false);
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...withoutAck,
        ack: { clientActionId: ACTION_ID, status: 'rejected', errorCode: 'BOGUS_CODE' },
      }).success,
    ).toBe(false);
    expect(
      shared.AhpEnvelopeSchema.safeParse({
        ...withoutAck,
        ack: { clientActionId: ACTION_ID, status: 'rejected' },
      }).success,
    ).toBe(false);
  });

  test('ack rejects unknown secret and error fields nested inside it', () => {
    const rejected = rejectedAckEnvelope.ack;
    const smuggledFields: Record<string, unknown>[] = [
      { apiKey: 'sk-test' },
      { nested: { apiKey: 'sk-test' } },
      { reason: 'secret internal reason' },
      { trace: { apiKey: 'sk-test' } },
    ];
    for (const smuggled of smuggledFields) {
      expect(
        shared.AhpEnvelopeSchema.safeParse({
          ...rejectedAckEnvelope,
          ack: { ...rejected, ...smuggled },
        }).success,
      ).toBe(false);
    }
  });
});

describe('tidy public surface', () => {
  test('the required PascalCase surface is exported', () => {
    for (const name of [
      'AhpClientActionSchema',
      'AhpSendTurnActionSchema',
      'AhpApproveGateActionSchema',
      'AhpAbortTurnActionSchema',
      'AhpToggleChecklistActionSchema',
      'AhpAckSchema',
      'AhpAckStatusSchema',
      'AhpErrorCodeSchema',
      'AhpEnvelopeSchema',
      'AhpHandshakeRequestSchema',
      'AhpHandshakeResponseSchema',
      'AHP_CLIENT_ACTION_TYPES',
      'AHP_CLIENT_TYPES',
      'AHP_ERROR_CODES',
      'AHP_ERROR_REASONS',
    ]) {
      expect(typeof (shared as unknown as Record<string, unknown>)[name]).not.toBe('undefined');
    }
  });
});

describe('AHP sits beside the preserved v1 contract', () => {
  test('v1 protocol version and hello round-trip are unchanged', () => {
    expect(shared.PROTOCOL_VERSION).toBe(1);
    const hello = {
      v: shared.PROTOCOL_VERSION,
      id: 'm1',
      type: 'hello',
      payload: { client: 'shell' },
    } as const;
    const wire = shared.encodeMessage(hello);
    expect(shared.decodeMessage(wire)).toEqual(hello);
  });

  test('AHP action types stay outside the Rust-parity v1 MESSAGE_TYPES union', () => {
    for (const typeName of shared.AHP_CLIENT_ACTION_TYPES) {
      expect(shared.MESSAGE_TYPES).not.toContain(typeName);
    }
  });
});

describe('turn.status end reasons', () => {
  const envelope = (payload: unknown) => ({
    serverSeq: '1',
    threadId: THREAD_ID,
    timestamp: 1,
    payload,
  });

  test('aborted and completed turns carry an optional turnId and a closed end reason', () => {
    for (const endReason of shared.AHP_TURN_END_REASONS) {
      const frame = envelope({
        kind: 'turn.status',
        status: 'aborted',
        turnId: ACTION_ID,
        endReason,
      });
      expect(shared.AhpEnvelopeSchema.parse(JSON.parse(JSON.stringify(frame)))).toEqual(
        frame as shared.AhpEnvelope,
      );
    }
    expect(shared.AHP_TURN_END_REASONS).toEqual([
      'completed',
      'user_abort',
      'error',
      'interrupted',
    ]);
    expect(
      shared.AhpEnvelopeSchema.safeParse(envelope({ kind: 'turn.status', status: 'started' }))
        .success,
    ).toBe(true);
  });

  test('end reasons stay closed codes: no free text, no reason on started, UUID turn ids only', () => {
    const bad = [
      { kind: 'turn.status', status: 'aborted', endReason: 'expired key sk-live-123' },
      { kind: 'turn.status', status: 'aborted', endReason: 'error', message: 'stack trace' },
      { kind: 'turn.status', status: 'started', endReason: 'error' },
      { kind: 'turn.status', status: 'completed', turnId: 'turn-1' },
    ];
    for (const payload of bad) {
      expect(shared.AhpEnvelopeSchema.safeParse(envelope(payload)).success).toBe(false);
    }
  });
});
