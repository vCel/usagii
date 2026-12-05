import { describe, expect, test } from 'bun:test';
import { hydrateStoredHandoffPacket } from '../src/acp/handoff';

describe('hydrateStoredHandoffPacket warm fields (D4)', () => {
  test('surfaces strategy and warmSessionId on a warm-session-delta packet', () => {
    const packetJson = JSON.stringify({
      version: 1,
      strategy: 'warm-session-delta',
      warmSessionReused: true,
      warmSessionId: 'sess-a',
      renderedReplay: '<warm_session_delta>changed file</warm_session_delta>',
      contextMessages: [],
    });

    const hydrated = hydrateStoredHandoffPacket(packetJson);
    expect(hydrated.renderedReplay).toContain('<warm_session_delta>');
    expect((hydrated as { strategy?: string }).strategy).toBe('warm-session-delta');
    expect((hydrated as { warmSessionId?: string }).warmSessionId).toBe('sess-a');
  });

  test('omits warmSessionId on a lean-snapshot-replay packet', () => {
    const packetJson = JSON.stringify({
      version: 1,
      strategy: 'lean-snapshot-replay',
      renderedReplay: '<lean_handoff>full snapshot</lean_handoff>',
      contextMessages: [{ role: 'user', content: 'hi' }],
    });

    const hydrated = hydrateStoredHandoffPacket(packetJson);
    expect((hydrated as { strategy?: string }).strategy).toBe('lean-snapshot-replay');
    expect((hydrated as { warmSessionId?: string }).warmSessionId).toBeUndefined();
  });

  test('returns empty replay and contextMessages on malformed JSON', () => {
    expect(hydrateStoredHandoffPacket('{not-valid-json')).toEqual({
      renderedReplay: '',
      contextMessages: [],
    });
  });
});
