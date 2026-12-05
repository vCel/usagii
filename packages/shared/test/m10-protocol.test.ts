import { describe, expect, test } from 'bun:test';
import {
  decodeMessage,
  encodeMessage,
  M10_MESSAGE_TYPES,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  ProtocolError,
} from '../src/index';

describe('M10 protocol v1', () => {
  test('declares 10 M10 wire types and round-trips status, backup, update & benchmark frames', () => {
    expect(M10_MESSAGE_TYPES).toHaveLength(10);
    for (const typeName of M10_MESSAGE_TYPES) {
      expect<readonly string[]>(MESSAGE_TYPES).toContain(typeName);
    }

    const digest = 'a'.repeat(64);
    const validFrames: unknown[] = [
      { v: PROTOCOL_VERSION, id: 'q1', type: 'qualification.status', payload: {} },
      {
        v: PROTOCOL_VERSION,
        id: 'q2',
        type: 'qualification.status.result',
        payload: {
          schemaVersion: 11,
          protocolVersion: 1,
          backups: [
            {
              backupId: 'bk-1',
              filePath: 'C:/usagii/bk-1.sqlite',
              schemaVersion: 11,
              sha256: digest,
              byteLength: 4096,
              createdAt: 1000,
              verified: true,
            },
          ],
          updateState: {
            updateId: 'upd-1',
            targetVersion: '0.2.0',
            protocolVersion: 1,
            artifactSha256: digest,
            status: 'staged',
            blocker: null,
            activeJobCount: 0,
            stagedPath: 'C:/usagii/updates/upd-1.bin',
            updatedAt: 2000,
          },
          latestBenchmark: {
            benchmarkId: 'bench-1',
            runtimeVersion: 'bun-1.4.0',
            platform: 'win32',
            arch: 'x64',
            corpusDocs: 500,
            warmFtsMs: 0.42,
            coldFtsMs: 1.85,
            cjkChineseHits: 3,
            cjkJapaneseHits: 3,
            streamP50Ms: 0.12,
            streamP95Ms: 0.35,
            streamP99Ms: 0.48,
            ipcBytes: 24576,
            queuePeak: 64,
            measuredAt: 3000,
          },
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'q3',
        type: 'backup.create',
        payload: { backupId: 'bk-1', targetDir: 'C:/usagii/backups', minFreeBytes: 1024 },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'q4',
        type: 'backup.restore',
        payload: {
          backupId: 'bk-1',
          targetDbPath: 'C:/usagii/restored.db',
          currentSchemaVersion: 11,
          allowCleanTarget: false,
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'q5',
        type: 'update.stage',
        payload: {
          updateId: 'upd-1',
          targetVersion: '0.2.0',
          protocolVersion: 1,
          artifactBytesBase64: 'dGVzdA==',
          artifactSha256: digest,
          signatureBase64: 'c2ln',
          publicKeyPem: '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----',
          activeJobCount: 0,
          deferUntilDrain: false,
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'q6',
        type: 'benchmark.run',
        payload: {
          benchmarkId: 'bench-1',
          corpusDocs: 500,
          streamCount: 6,
          tokensPerStream: 100,
        },
      },
    ];

    for (const frame of validFrames) {
      const decoded = decodeMessage(frame);
      expect(decodeMessage(encodeMessage(decoded))).toEqual(decoded);
    }
  });

  test('rejects unknown fields, credential smuggling, and malformed digests on M10 frames', () => {
    const invalidFrames: unknown[] = [
      {
        v: PROTOCOL_VERSION,
        id: 'bad-1',
        type: 'qualification.status',
        payload: { apiKey: 'secret' },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'bad-2',
        type: 'update.stage',
        payload: {
          updateId: 'upd-1',
          targetVersion: '0.2.0',
          protocolVersion: 1,
          artifactBytesBase64: 'dGVzdA==',
          artifactSha256: 'not-a-sha256',
          signatureBase64: 'c2ln',
          publicKeyPem: 'key',
          activeJobCount: 0,
          deferUntilDrain: false,
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'bad-3',
        type: 'benchmark.run',
        payload: {
          benchmarkId: 'bench-1',
          corpusDocs: 1,
          streamCount: 6,
          tokensPerStream: 100,
        },
      },
    ];

    for (const frame of invalidFrames) {
      expect(() => decodeMessage(frame)).toThrow(ProtocolError);
    }
  });
});
