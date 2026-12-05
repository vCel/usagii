import { describe, expect, test } from 'bun:test';
import { ProtocolError } from '../src/errors';

interface FixtureCase {
  name: string;
  raw: string;
  expect: 'ok' | 'malformed' | 'unsupported_version';
  expectEnvelope: string;
}

interface BrokerFixture {
  protocolVersion: number;
  messageTypes: string[];
  cases: FixtureCase[];
}

interface PreviewProtocolModule {
  PREVIEW_BROKER_VERSION: number;
  PREVIEW_BROKER_MESSAGE_TYPES: readonly string[];
  PREVIEW_BROKER_ERROR_CODES: readonly string[];
  decodePreviewBrokerMessage(raw: unknown): {
    v: number;
    id: string;
    type: string;
    payload: Record<string, unknown>;
  };
  encodePreviewBrokerMessage(msg: unknown): string;
  deviceDescriptorSchema: {
    parse(input: unknown): unknown;
    safeParse(input: unknown): { success: boolean };
  };
  frozenFrameMetadataSchema: {
    parse(input: unknown): unknown;
    safeParse(input: unknown): { success: boolean };
  };
  annotationShapeSchema: {
    parse(input: unknown): unknown;
    safeParse(input: unknown): { success: boolean };
  };
  frozenAnnotationRecordSchema: {
    parse(input: unknown): unknown;
    safeParse(input: unknown): { success: boolean };
  };
  baselineKeySchema: {
    parse(input: unknown): unknown;
    safeParse(input: unknown): { success: boolean };
  };
  traceRetentionPolicySchema: {
    parse(input: unknown): unknown;
    safeParse(input: unknown): { success: boolean };
  };
}

const previewProtocolPath = '../src/preview-protocol';

async function loadPreviewProtocol(): Promise<PreviewProtocolModule> {
  return (await import(previewProtocolPath)) as PreviewProtocolModule;
}

const fixture: BrokerFixture = await Bun.file(
  new URL('../fixtures/preview-broker-v1.json', import.meta.url),
).json();

const EXPECTED_TYPES = [
  'broker.attach',
  'broker.attach.ack',
  'broker.detach',
  'broker.cdp.call',
  'broker.cdp.result',
  'broker.cdp.event',
  'broker.error',
] as const;

describe('S5.1 preview broker protocol & M5 schemas (RED until S5.5)', () => {
  test('fixture declares all 7 broker v1 message types and valid/negative cases', () => {
    expect(fixture.protocolVersion).toBe(1);
    expect([...fixture.messageTypes].sort()).toEqual([...EXPECTED_TYPES].sort());
    expect(fixture.cases.length).toBeGreaterThanOrEqual(16);
  });

  test('preview protocol module exports matching version, types and round-trips every fixture', async () => {
    const mod = await loadPreviewProtocol();
    expect(mod.PREVIEW_BROKER_VERSION).toBe(fixture.protocolVersion);
    expect([...mod.PREVIEW_BROKER_MESSAGE_TYPES].sort()).toEqual([...fixture.messageTypes].sort());

    for (const c of fixture.cases) {
      let outcome = 'ok';
      try {
        const parsed = mod.decodePreviewBrokerMessage(c.raw);
        expect(mod.decodePreviewBrokerMessage(mod.encodePreviewBrokerMessage(parsed))).toEqual(
          parsed,
        );
      } catch (err) {
        if (err instanceof ProtocolError) {
          outcome = err.code;
        } else {
          throw err;
        }
      }
      expect(outcome, `case ${c.name}`).toBe(c.expect);
    }
  });

  test('malformed broker frames never echo smuggled secret field names or values', async () => {
    const mod = await loadPreviewProtocol();
    for (const field of ['apiKey', 'token', 'secret', 'password', 'cookie', 'profile', 'actorId']) {
      const sentinel = `SENTINEL_${field}_9911`;
      const raw = JSON.stringify({
        v: 1,
        id: 'sec-1',
        type: 'broker.attach',
        payload: {
          targetId: 'preview-1',
          sessionHandle: 'sess-1',
          attachNonce: 'nonce-12345678',
          [field]: sentinel,
        },
      });
      let caught: unknown;
      try {
        mod.decodePreviewBrokerMessage(raw);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ProtocolError);
      const serialized = JSON.stringify(caught);
      const message = caught instanceof Error ? caught.message : '';
      expect(serialized).not.toContain(sentinel);
      expect(message).not.toContain(sentinel);
      expect(message).not.toContain(field);
    }
  });

  test('M5 domain schemas validate device descriptors, frozen frames, all 4 annotation tools, baselines and retention', async () => {
    const mod = await loadPreviewProtocol();

    expect(
      mod.deviceDescriptorSchema.safeParse({
        presetId: 'android-pixel-emulated',
        labelKey: 'preview.device.androidPixel',
        viewportWidth: 412,
        viewportHeight: 915,
        deviceScaleFactor: 2.625,
        userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile',
        orientation: 'portrait',
        hasTouch: true,
        isMobile: true,
        certificationNotice: 'emulated_not_real_device',
      }).success,
    ).toBe(true);

    expect(
      mod.deviceDescriptorSchema.safeParse({
        presetId: 'bad',
        labelKey: 'preview.device.bad',
        viewportWidth: 0,
        viewportHeight: 800,
        deviceScaleFactor: 1,
        userAgent: 'UA',
        orientation: 'portrait',
        hasTouch: false,
        isMobile: false,
      }).success,
    ).toBe(false);

    expect(
      mod.frozenFrameMetadataSchema.safeParse({
        targetId: 'preview-1',
        frameId: 'frame-main',
        navigationGeneration: 4,
        pageUrl: 'http://127.0.0.1:4173/dashboard',
        viewportWidthCss: 1280,
        viewportHeightCss: 720,
        imageWidthPx: 2560,
        imageHeightPx: 1440,
        scrollX: 0,
        scrollY: 180,
        zoom: 1.25,
        deviceScaleFactor: 2,
        hostDpiScale: 1.5,
        screenshotHash: 'a'.repeat(64),
        capturedAt: 1_763_000_000_000,
      }).success,
    ).toBe(true);

    for (const shape of [
      { tool: 'box', rect: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 } },
      {
        tool: 'freehand',
        points: [
          { x: 0.1, y: 0.1 },
          { x: 0.2, y: 0.25 },
        ],
      },
      { tool: 'arrow', from: { x: 0.2, y: 0.2 }, to: { x: 0.7, y: 0.8 } },
      { tool: 'text', at: { x: 0.4, y: 0.5 }, label: 'Button misaligned' },
    ]) {
      expect(mod.annotationShapeSchema.safeParse(shape).success).toBe(true);
    }

    expect(
      mod.annotationShapeSchema.safeParse({
        tool: 'box',
        rect: { x: 1.5, y: 0, width: 0.2, height: 0.2 },
      }).success,
    ).toBe(false);

    expect(
      mod.baselineKeySchema.safeParse({
        browserKind: 'chromium',
        browserBuild: '153.0.8010.12',
        viewportWidth: 1280,
        viewportHeight: 720,
        deviceScaleFactor: 1,
        fontSetDigest: 'b'.repeat(64),
        commitSha: 'e3c3934abcdef',
      }).success,
    ).toBe(true);

    expect(
      mod.traceRetentionPolicySchema.safeParse({
        maxAgeMs: 7 * 24 * 60 * 60 * 1000,
        maxTracesPerProfile: 25,
        maxTotalBytes: 64 * 1024 * 1024,
        requireRedactedBeforeExport: true,
      }).success,
    ).toBe(true);
  });
});
