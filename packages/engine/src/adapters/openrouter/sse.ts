/**
 * Minimal SSE boundary for the direct-key adapter. Incremental UTF-8 decoding
 * is fatal (invalid scalars reject), frames are bounded, and only `data:` lines
 * are surfaced. No provider values or keys appear in diagnostics.
 */

export const MAX_EVENT_BYTES = 64 * 1024;
export const MAX_AGGREGATE_BYTES = 8 * 1024 * 1024;

export class SseError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'SseError';
    this.code = code;
  }
}

/** Fatal incremental UTF-8 decoder: never yields a partial or invalid scalar. */
export class Utf8Decoder {
  private pending = new Uint8Array(0);

  push(chunk: Uint8Array): string {
    const merged = new Uint8Array(this.pending.length + chunk.length);
    merged.set(this.pending, 0);
    merged.set(chunk, this.pending.length);
    // Hold back the largest trailing prefix that could be an incomplete scalar.
    for (let hold = 0; hold <= 3 && hold <= merged.length; hold++) {
      const complete = merged.subarray(0, merged.length - hold);
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(complete);
        this.pending = merged.subarray(merged.length - hold);
        return text;
      } catch {
        // Try holding back one more trailing byte.
      }
    }
    throw new SseError('malformed_frame');
  }

  finish(): string {
    if (this.pending.length === 0) return '';
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(this.pending);
    } catch {
      throw new SseError('malformed_frame');
    }
  }
}

/**
 * Splits an SSE byte stream into frames. A frame is terminated by a blank line.
 * Only `data:` payload lines are returned; comments and other fields are ignored.
 */
export class SseFrameParser {
  private decoder = new Utf8Decoder();
  private buffer = '';
  private dataLines: string[] = [];
  private aggregate = 0;

  push(chunk: Uint8Array): string[] {
    this.aggregate += chunk.length;
    if (this.aggregate > MAX_AGGREGATE_BYTES) throw new SseError('frame_too_large');
    const text = this.decoder.push(chunk);
    return this.consume(text);
  }

  finish(): string[] {
    const tail = this.decoder.finish();
    const out = this.consume(tail);
    if (this.dataLines.length > 0) out.push(this.takeFrame());
    return out;
  }

  private consume(text: string): string[] {
    this.buffer += text;
    if (Buffer.byteLength(this.buffer, 'utf8') > MAX_EVENT_BYTES) {
      throw new SseError('frame_too_large');
    }
    const frames: string[] = [];
    let idx = this.buffer.indexOf('\n');
    while (idx !== -1) {
      const rawLine = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line === '') {
        if (this.dataLines.length > 0) frames.push(this.takeFrame());
      } else if (line.startsWith('data:')) {
        this.dataLines.push(line.slice(5).trimStart());
      }
      idx = this.buffer.indexOf('\n');
    }
    return frames;
  }

  private takeFrame(): string {
    const frame = this.dataLines.join('\n');
    this.dataLines = [];
    return frame;
  }
}
