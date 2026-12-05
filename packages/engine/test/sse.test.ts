import { describe, expect, test } from 'bun:test';
import {
  MAX_AGGREGATE_BYTES,
  MAX_EVENT_BYTES,
  SseError,
  SseFrameParser,
  Utf8Decoder,
} from '../src/adapters/openrouter/sse';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('SSE boundary helpers', () => {
  test('SseError carries a fixed code and name', () => {
    const err = new SseError('malformed_frame');
    expect(err.code).toBe('malformed_frame');
    expect(err.name).toBe('SseError');
    expect(err.message).toBe('malformed_frame');
    expect(err).toBeInstanceOf(Error);
  });

  test('Utf8Decoder.finish returns complete pending bytes and rejects invalid bytes', () => {
    const decoder = new Utf8Decoder();
    expect(decoder.finish()).toBe('');
    // Reach the successful pending-decode branch with complete pending bytes.
    (decoder as unknown as { pending: Uint8Array }).pending = enc('世');
    expect(decoder.finish()).toBe('世');
    const invalid = new Utf8Decoder();
    (invalid as unknown as { pending: Uint8Array }).pending = new Uint8Array([0xf0, 0x9f]);
    expect(() => invalid.finish()).toThrow(SseError);
  });

  test('Utf8Decoder.push rejects invalid UTF-8 with a fixed code', () => {
    const decoder = new Utf8Decoder();
    expect(() => decoder.push(new Uint8Array([0xff, 0xfe, 0xfd, 0xfc]))).toThrow(SseError);
  });

  test('SseFrameParser.finish emits a trailing data frame without a blank line', () => {
    const parser = new SseFrameParser();
    expect(parser.push(enc('data: first\n\n'))).toEqual(['first']);
    expect(parser.push(enc('data: trailing\n'))).toEqual([]);
    expect(parser.finish()).toEqual(['trailing']);
  });

  test('SseFrameParser ignores comments and non-data fields, joins multiline data', () => {
    const parser = new SseFrameParser();
    const frames = parser.push(enc(': comment\nevent: message\ndata: one\ndata: two\n\n'));
    expect(frames).toEqual(['one\ntwo']);
  });

  test('SseFrameParser enforces the per-event and aggregate caps with fixed codes', () => {
    const parser = new SseFrameParser();
    const huge = `data: ${'x'.repeat(MAX_EVENT_BYTES)}\n\n`;
    try {
      parser.push(enc(huge));
      throw new Error('expected cap rejection');
    } catch (error) {
      expect(error).toBeInstanceOf(SseError);
      expect((error as SseError).code).toBe('frame_too_large');
    }
    const aggregator = new SseFrameParser();
    const chunk = new Uint8Array(1024).fill(0x61);
    let caught: unknown;
    try {
      for (let i = 0; i <= MAX_AGGREGATE_BYTES / chunk.length; i++) {
        aggregator.push(chunk);
      }
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SseError);
    expect((caught as SseError).code).toBe('frame_too_large');
  });
});
