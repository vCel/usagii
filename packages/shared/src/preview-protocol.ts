import { z } from 'zod';
import { ProtocolError } from './errors';

/** Wire protocol version for the isolated preview CDP broker. */
export const PREVIEW_BROKER_VERSION = 1;

/** Every preview broker v1 message discriminator; matches preview-broker-v1.json and Rust. */
export const PREVIEW_BROKER_MESSAGE_TYPES = [
  'broker.attach',
  'broker.attach.ack',
  'broker.detach',
  'broker.cdp.call',
  'broker.cdp.result',
  'broker.cdp.event',
  'broker.error',
] as const;

export type PreviewBrokerMessageType = (typeof PREVIEW_BROKER_MESSAGE_TYPES)[number];

/** Safe code-only error vocabulary for preview broker and automation boundaries. */
export const PREVIEW_BROKER_ERROR_CODES = [
  'automation_blocked',
  'already_attached',
  'unauthorized_peer',
  'forbidden_target',
  'unknown_target',
  'invalid_method',
  'cdp_failed',
  'malformed',
  'unsupported_version',
  'disconnected',
] as const;

export type PreviewBrokerErrorCode = (typeof PREVIEW_BROKER_ERROR_CODES)[number];

const messageIdSchema = z.string().min(1).max(64);
const targetIdSchema = z.string().min(1).max(64);
const sessionHandleSchema = z.string().min(1).max(64);
const attachNonceSchema = z.string().min(8).max(128);
const cdpMethodSchema = z
  .string()
  .min(3)
  .max(128)
  .regex(/^[A-Za-z0-9_]+\.[A-Za-z0-9_]+$/);
const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
const unitCoordSchema = z.number().finite().min(0).max(1);
const positiveIntSchema = z.int().positive();
const nonnegativeIntSchema = z.int().nonnegative();
const positiveFiniteSchema = z.number().finite().positive();

function brokerEnvelope<T extends PreviewBrokerMessageType, P extends z.ZodType>(
  type: T,
  payload: P,
) {
  return z.strictObject({
    v: z.literal(PREVIEW_BROKER_VERSION),
    id: messageIdSchema,
    type: z.literal(type),
    payload,
  });
}

export const previewBrokerMessageSchema = z.discriminatedUnion('type', [
  brokerEnvelope(
    'broker.attach',
    z.strictObject({
      targetId: targetIdSchema,
      sessionHandle: sessionHandleSchema,
      attachNonce: attachNonceSchema,
    }),
  ),
  brokerEnvelope(
    'broker.attach.ack',
    z.strictObject({
      targetId: targetIdSchema,
      sessionHandle: sessionHandleSchema,
      isolationVerdict: z.literal('proven'),
    }),
  ),
  brokerEnvelope(
    'broker.detach',
    z.strictObject({
      targetId: targetIdSchema,
      sessionHandle: sessionHandleSchema,
    }),
  ),
  brokerEnvelope(
    'broker.cdp.call',
    z.strictObject({
      targetId: targetIdSchema,
      sessionHandle: sessionHandleSchema,
      method: cdpMethodSchema,
      paramsJson: z.string().max(1_048_576),
    }),
  ),
  brokerEnvelope(
    'broker.cdp.result',
    z.strictObject({
      targetId: targetIdSchema,
      sessionHandle: sessionHandleSchema,
      resultJson: z.string().max(8_388_608),
    }),
  ),
  brokerEnvelope(
    'broker.cdp.event',
    z.strictObject({
      targetId: targetIdSchema,
      sessionHandle: sessionHandleSchema,
      method: cdpMethodSchema,
      paramsJson: z.string().max(2_097_152),
    }),
  ),
  brokerEnvelope(
    'broker.error',
    z.strictObject({
      code: z.enum(PREVIEW_BROKER_ERROR_CODES),
      message: z.string().min(1).max(512),
    }),
  ),
]);

export type PreviewBrokerMessage = z.infer<typeof previewBrokerMessageSchema>;

const FIXED_MALFORMED_MSG = 'malformed preview broker frame';

/** Parses and strictly validates one preview broker v1 frame without echoing payload values. */
export function decodePreviewBrokerMessage(raw: unknown): PreviewBrokerMessage {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new ProtocolError('malformed', FIXED_MALFORMED_MSG);
    }
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProtocolError('malformed', FIXED_MALFORMED_MSG);
  }
  const version = 'v' in value ? value.v : undefined;
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version !== PREVIEW_BROKER_VERSION
  ) {
    throw new ProtocolError('unsupported_version', 'unsupported preview broker version');
  }
  const parsed = previewBrokerMessageSchema.safeParse(value);
  if (!parsed.success) {
    throw new ProtocolError('malformed', FIXED_MALFORMED_MSG);
  }
  return parsed.data;
}

/** Validates and encodes a preview broker v1 frame. */
export function encodePreviewBrokerMessage(message: PreviewBrokerMessage): string {
  return JSON.stringify(decodePreviewBrokerMessage(message));
}

export const deviceDescriptorSchema = z.strictObject({
  presetId: z.string().min(1).max(64),
  labelKey: z.string().min(1).max(128),
  viewportWidth: z.int().min(160).max(7680),
  viewportHeight: z.int().min(160).max(4320),
  deviceScaleFactor: z.number().finite().min(0.5).max(6),
  userAgent: z.string().min(1).max(512),
  orientation: z.enum(['portrait', 'landscape']),
  hasTouch: z.boolean(),
  isMobile: z.boolean(),
  certificationNotice: z.literal('emulated_not_real_device').optional(),
});

export type DeviceDescriptor = z.infer<typeof deviceDescriptorSchema>;

export const frozenFrameMetadataSchema = z.strictObject({
  targetId: targetIdSchema,
  frameId: z.string().min(1).max(128),
  navigationGeneration: nonnegativeIntSchema,
  pageUrl: z.string().min(1).max(2048),
  viewportWidthCss: positiveFiniteSchema,
  viewportHeightCss: positiveFiniteSchema,
  imageWidthPx: positiveIntSchema,
  imageHeightPx: positiveIntSchema,
  scrollX: z.number().finite().min(0),
  scrollY: z.number().finite().min(0),
  zoom: z.number().finite().min(0.25).max(5),
  deviceScaleFactor: z.number().finite().min(0.5).max(6),
  hostDpiScale: z.number().finite().min(0.5).max(6),
  screenshotHash: sha256HexSchema,
  capturedAt: positiveIntSchema,
});

export type FrozenFrameMetadata = z.infer<typeof frozenFrameMetadataSchema>;

export const normalizedPointSchema = z.strictObject({
  x: unitCoordSchema,
  y: unitCoordSchema,
});

export type NormalizedPoint = z.infer<typeof normalizedPointSchema>;

export const normalizedRectSchema = z.strictObject({
  x: unitCoordSchema,
  y: unitCoordSchema,
  width: unitCoordSchema,
  height: unitCoordSchema,
});

export type NormalizedRect = z.infer<typeof normalizedRectSchema>;

export const annotationShapeSchema = z.discriminatedUnion('tool', [
  z.strictObject({
    tool: z.literal('box'),
    rect: normalizedRectSchema,
  }),
  z.strictObject({
    tool: z.literal('freehand'),
    points: z.array(normalizedPointSchema).min(2).max(2048),
  }),
  z.strictObject({
    tool: z.literal('arrow'),
    from: normalizedPointSchema,
    to: normalizedPointSchema,
  }),
  z.strictObject({
    tool: z.literal('text'),
    at: normalizedPointSchema,
    label: z.string().min(1).max(512),
  }),
]);

export type AnnotationShape = z.infer<typeof annotationShapeSchema>;

export const cssSpaceRectSchema = z.strictObject({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative(),
  height: z.number().finite().nonnegative(),
});

export type CssSpaceRect = z.infer<typeof cssSpaceRectSchema>;

export const locatorCandidateSchema = z.strictObject({
  locatorKind: z.enum(['testid', 'role-name', 'id', 'aria-label', 'css-path', 'text-exact']),
  selector: z.string().min(1).max(512),
  confidence: unitCoordSchema,
});

export type LocatorCandidate = z.infer<typeof locatorCandidateSchema>;

export const domAccessibilityNodeSchema = z.strictObject({
  nodeId: z.string().min(1).max(128),
  role: z.string().min(1).max(64),
  name: z.string().max(256),
  tagName: z.string().min(1).max(64),
  boundsCss: cssSpaceRectSchema,
  testId: z.string().max(128).optional(),
  domId: z.string().max(128).optional(),
  ariaLabel: z.string().max(256).optional(),
  textExcerpt: z.string().max(512).optional(),
});

export type DomAccessibilityNode = z.infer<typeof domAccessibilityNodeSchema>;

export const partAnchorSchema = z.strictObject({
  messageId: z.string().min(1).max(64),
  startOrdinal: nonnegativeIntSchema,
  endOrdinal: nonnegativeIntSchema,
});

export type PartAnchor = z.infer<typeof partAnchorSchema>;

export const frozenAnnotationRecordSchema = z.strictObject({
  annotationId: z.string().min(1).max(64),
  sourceProfile: z.string().min(1).max(64),
  anchor: partAnchorSchema,
  frame: frozenFrameMetadataSchema,
  shapes: z.array(annotationShapeSchema).min(1).max(64),
  cssMapping: z.array(cssSpaceRectSchema).min(1).max(64),
  domSnapshotExcerpt: z.array(domAccessibilityNodeSchema).max(64),
  locatorCandidates: z.array(locatorCandidateSchema).max(32),
  noteText: z.string().max(2048),
  screenshotBlobDigest: sha256HexSchema,
  autoForwardToProvider: z.literal(false),
  createdAt: positiveIntSchema,
});

export type FrozenAnnotationRecord = z.infer<typeof frozenAnnotationRecordSchema>;

export const annotationSendPreviewSchema = z.strictObject({
  targetId: targetIdSchema,
  frameId: z.string().min(1).max(128),
  navigationGeneration: nonnegativeIntSchema,
  screenshotHash: sha256HexSchema,
  boundingRegionNorm: normalizedRectSchema,
  boundingRegionCss: cssSpaceRectSchema,
  shapeCount: positiveIntSchema,
  redactedText: z.string().max(2048),
  autoForwardToProvider: z.literal(false),
});

export type AnnotationSendPreview = z.infer<typeof annotationSendPreviewSchema>;

export const baselineKeySchema = z.strictObject({
  browserKind: z.enum(['webview2', 'chromium']),
  browserBuild: z.string().min(1).max(64),
  viewportWidth: positiveIntSchema,
  viewportHeight: positiveIntSchema,
  deviceScaleFactor: positiveFiniteSchema,
  fontSetDigest: sha256HexSchema,
  commitSha: z.string().regex(/^[0-9a-f]{7,40}$/),
});

export type BaselineKey = z.infer<typeof baselineKeySchema>;

export const runTimingsSchema = z.strictObject({
  totalMs: z.number().finite().nonnegative(),
  waitForBuildMs: z.number().finite().nonnegative(),
  emulationMs: z.number().finite().nonnegative(),
  navigateMs: z.number().finite().nonnegative(),
  actionsMs: z.number().finite().nonnegative(),
  captureMs: z.number().finite().nonnegative(),
});

export type RunTimings = z.infer<typeof runTimingsSchema>;

export const consoleFindingSchema = z.strictObject({
  level: z.enum(['log', 'info', 'warn', 'error']),
  text: z.string().max(4096),
  timestampMs: nonnegativeIntSchema,
});

export type ConsoleFinding = z.infer<typeof consoleFindingSchema>;

export const networkFindingSchema = z.strictObject({
  url: z.string().max(2048),
  method: z.string().min(1).max(16),
  status: z.int().min(0).max(599),
  failed: z.boolean(),
  durationMs: z.number().finite().nonnegative(),
});

export type NetworkFinding = z.infer<typeof networkFindingSchema>;

export const traceRetentionPolicySchema = z.strictObject({
  maxAgeMs: positiveIntSchema,
  maxTracesPerProfile: positiveIntSchema,
  maxTotalBytes: positiveIntSchema,
  requireRedactedBeforeExport: z.literal(true),
});

export type TraceRetentionPolicy = z.infer<typeof traceRetentionPolicySchema>;

export const e2eRunResultSchema = z.strictObject({
  runId: z.string().min(1).max(64),
  targetId: targetIdSchema,
  certificationKind: z.enum(['isolated_webview2_brokered', 'independent_chromium_fidelity']),
  diffRevision: z.string().min(1).max(64),
  buildRevision: z.string().min(1).max(64),
  baselineDigest: sha256HexSchema,
  passed: z.boolean(),
  beforeImageDigest: sha256HexSchema,
  afterImageDigest: sha256HexSchema,
  traceBlobDigest: sha256HexSchema,
  consoleFindings: z.array(consoleFindingSchema).max(512),
  networkFindings: z.array(networkFindingSchema).max(512),
  timings: runTimingsSchema,
  redacted: z.literal(true),
});

export type E2ERunResult = z.infer<typeof e2eRunResultSchema>;

export const previewTargetInfoSchema = z.strictObject({
  targetId: targetIdSchema,
  kind: z.enum(['isolated_webview2', 'pinned_chromium_independent']),
  label: z.string().min(1).max(128),
  url: z.string().min(1).max(2048),
  isolationVerdict: z.enum(['proven', 'blocked']),
  certificationKind: z.enum(['isolated_webview2_brokered', 'independent_chromium_fidelity']),
  isWebView2Certification: z.boolean(),
  isRealDeviceCertification: z.boolean(),
  disposableProfile: z.boolean(),
  attachedBy: z.string().min(1).max(64).nullable(),
});

export type PreviewTargetInfo = z.infer<typeof previewTargetInfoSchema>;
