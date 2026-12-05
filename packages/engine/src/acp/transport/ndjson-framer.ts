/**
 * Adapted from Stably AI Orca (`stablyai/orca`, MIT License):
 * `src/main/acp/transport/acp-peer-limits.ts`, `acp-oversized-lines.ts`, and `main-process-ndjson-framer.ts`.
 */

import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { AcpFrameTooLargeError } from './errors';

/**
 * Default per-line cap. `JSON.parse` runs synchronously on the event loop, so a line this size is
 * the longest stall we accept per frame. Our own outbound frames stay far below it (file reads are
 * capped at 512 KiB, injected context at 32 KiB); a dialect that needs more sets `maxLineBytes`.
 */
export const ACP_DEFAULT_MAX_LINE_BYTES = 8 * 1024 * 1024;
/** Hard ceiling for any configured cap: just under the 32 MiB stdin line limit of ACP CLI peers. */
export const ACP_MAX_LINE_BYTES_CEILING = 31 * 1024 * 1024;

/** Clamps a configured per-line cap into `[1, ACP_MAX_LINE_BYTES_CEILING]`. */
export function resolveMaxLineBytes(configured: number | undefined): number {
  if (configured === undefined || !Number.isFinite(configured) || configured <= 0) {
    return ACP_DEFAULT_MAX_LINE_BYTES;
  }
  return Math.min(Math.floor(configured), ACP_MAX_LINE_BYTES_CEILING);
}
export const ACP_MAX_AGGREGATE_BYTES = 128 * 1024 * 1024;
export const ACP_PREFIX_CAPTURE_BYTES = 512;

export type NdjsonRejectedRecord =
  | {
      readonly kind: 'line-too-long';
      readonly observedBytes: number;
      readonly maxLineBytes: number;
      readonly prefix: string;
    }
  | { readonly kind: 'invalid-json'; readonly rawLength: number }
  | {
      readonly kind: 'aggregate-overflow';
      readonly observedBytes: number;
      readonly maxAggregateBytes: number;
    };

export type JsonRpcPrefixClassification =
  | { readonly kind: 'server-request'; readonly id: string | number; readonly method: string }
  | { readonly kind: 'response'; readonly id: number }
  | { readonly kind: 'response-unknown' }
  | { readonly kind: 'other' };

const METHOD_RE = /"method"\s*:\s*"([^"\\]{1,128})"/;
const NUM_ID_RE = /"id"\s*:\s*(\d+)/;
const STR_ID_RE = /"id"\s*:\s*"([^"\\]{1,128})"/;

export function classifyJsonRpcPrefix(prefix: string): JsonRpcPrefixClassification {
  const methodMatch = METHOD_RE.exec(prefix);
  const numIdMatch = NUM_ID_RE.exec(prefix);
  const strIdMatch = STR_ID_RE.exec(prefix);
  const hasResultOrError = /"(?:result|error)"\s*:/.test(prefix);

  if (methodMatch?.[1]) {
    if (numIdMatch?.[1]) {
      return { kind: 'server-request', id: Number(numIdMatch[1]), method: methodMatch[1] };
    }
    if (strIdMatch?.[1]) {
      return { kind: 'server-request', id: strIdMatch[1], method: methodMatch[1] };
    }
    return { kind: 'other' };
  }
  if (hasResultOrError || numIdMatch?.[1] || strIdMatch?.[1]) {
    if (numIdMatch?.[1]) {
      return { kind: 'response', id: Number(numIdMatch[1]) };
    }
    return { kind: 'response-unknown' };
  }
  return { kind: 'other' };
}

export function encodeNdjson(message: unknown, maxLineBytes = ACP_DEFAULT_MAX_LINE_BYTES): string {
  const serialized = `${JSON.stringify(message)}\n`;
  const byteLen = Buffer.byteLength(serialized, 'utf8');
  if (byteLen > maxLineBytes) {
    throw new AcpFrameTooLargeError('outbound', byteLen, maxLineBytes);
  }
  return serialized;
}

export interface NdjsonFramer {
  feed(chunk: Buffer | Uint8Array | string): void;
  takeTail(): string;
  reset(): void;
}

export interface NdjsonFramerLimits {
  readonly maxLineBytes?: number;
  readonly maxAggregateBytes?: number;
}

export function createIncrementalNdjsonFramer(
  onRecord: (record: unknown) => void,
  onRejected: (rejected: NdjsonRejectedRecord) => void,
  limits: NdjsonFramerLimits = {},
): NdjsonFramer {
  const maxLineBytes = resolveMaxLineBytes(limits.maxLineBytes);
  const maxAggregateBytes = limits.maxAggregateBytes ?? ACP_MAX_AGGREGATE_BYTES;

  let decoder = new StringDecoder('utf8');
  let buffered = '';
  let bufferedBytes = 0;
  let aggregateBytes = 0;
  let discardingLine = false;
  let discardBytes = 0;
  let discardPrefix = '';

  const emitLine = (rawLine: string): void => {
    const trimmed = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (trimmed.length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      onRejected({ kind: 'invalid-json', rawLength: Buffer.byteLength(trimmed, 'utf8') });
      return;
    }
    onRecord(parsed);
  };

  return {
    feed(chunk: Buffer | Uint8Array | string): void {
      const text = typeof chunk === 'string' ? chunk : decoder.write(Buffer.from(chunk));
      if (text.length === 0) return;

      let cursor = 0;
      while (cursor < text.length) {
        const nl = text.indexOf('\n', cursor);
        const end = nl === -1 ? text.length : nl;
        const segment = text.slice(cursor, end);
        const segmentBytes = Buffer.byteLength(segment, 'utf8');

        aggregateBytes += segmentBytes + (nl === -1 ? 0 : 1);
        if (aggregateBytes > maxAggregateBytes) {
          onRejected({
            kind: 'aggregate-overflow',
            observedBytes: aggregateBytes,
            maxAggregateBytes,
          });
          return;
        }

        if (discardingLine) {
          discardBytes += segmentBytes;
          if (nl !== -1) {
            onRejected({
              kind: 'line-too-long',
              observedBytes: discardBytes,
              maxLineBytes,
              prefix: discardPrefix,
            });
            discardingLine = false;
            discardBytes = 0;
            discardPrefix = '';
            aggregateBytes = 0;
          }
        } else if (bufferedBytes + segmentBytes > maxLineBytes) {
          const combined = buffered + segment;
          discardPrefix = combined.slice(0, ACP_PREFIX_CAPTURE_BYTES);
          discardBytes = bufferedBytes + segmentBytes;
          buffered = '';
          bufferedBytes = 0;
          if (nl !== -1) {
            onRejected({
              kind: 'line-too-long',
              observedBytes: discardBytes,
              maxLineBytes,
              prefix: discardPrefix,
            });
            discardBytes = 0;
            discardPrefix = '';
            aggregateBytes = 0;
          } else {
            discardingLine = true;
          }
        } else {
          buffered += segment;
          bufferedBytes += segmentBytes;
          if (nl !== -1) {
            const line = buffered;
            buffered = '';
            bufferedBytes = 0;
            aggregateBytes = 0;
            emitLine(line);
          }
        }

        if (nl === -1) break;
        cursor = nl + 1;
      }
    },

    takeTail(): string {
      const rest = buffered + decoder.end();
      buffered = '';
      bufferedBytes = 0;
      aggregateBytes = 0;
      discardingLine = false;
      discardBytes = 0;
      discardPrefix = '';
      return rest;
    },

    reset(): void {
      decoder = new StringDecoder('utf8');
      buffered = '';
      bufferedBytes = 0;
      aggregateBytes = 0;
      discardingLine = false;
      discardBytes = 0;
      discardPrefix = '';
    },
  };
}

export const acpRpcEnvelopeSchema = z.looseObject({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
export type AcpJsonRpcMessage = z.infer<typeof acpRpcEnvelopeSchema>;
