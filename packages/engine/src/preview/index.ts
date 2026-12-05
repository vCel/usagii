export {
  computeBoundingNormalizedRect,
  cssSpaceToNormalized,
  extractStableLocators,
  type ImageAnnotationShape,
  imageToNormalized,
  normalizedToCssSpace,
  normalizedToImage,
  projectAnnotationShapeToCss,
  transformAnnotationShapeToNormalized,
} from './annotation-coords';
export {
  AnnotationStoreError,
  type AnnotationStoreErrorCode,
  buildAnnotationSendPreview,
  createProfileAnnotationStore,
  type ProfileAnnotationStore,
  type SaveAnnotationInput,
} from './annotation-store';
export {
  type ArtifactBlobPort,
  type BlobBytes,
  type BlobDescriptor,
  createDiskFsPort,
  createPreviewBlobPort,
  type FsPort,
  MAX_PREVIEW_BLOB_BYTES,
  PreviewBlobError,
  type PreviewBlobErrorCode,
} from './artifact-port';
export {
  assertPinnedBaselineKey,
  BaselineError,
  type BaselineErrorCode,
  BaselineStore,
  hashBaselineKey,
  measureStage,
  type StoredBaseline,
} from './baselines';
export {
  BrokerClient,
  BrokerClientError,
  type BrokerClientOptions,
  type BrokerLineTransport,
  createNamedPipeBrokerTransport,
} from './broker-client';
export { createBrokerCdpPage, type PreviewAutomationPage } from './cdp-session-adapter';
export {
  type DevServerLease,
  type DevServerLeasePort,
  InMemoryDevServerLeaseManager,
  PortCollisionError,
} from './dev-server-port';
export {
  applyDeviceWithContextPort,
  computeMixedDpiMetrics,
  DEVICE_PRESETS,
  type DevicePreset,
  type EmulationContextPort,
  getDevicePreset,
  type MixedDpiInput,
  type MixedDpiMetrics,
  requiresContextRecreation,
  rotateDeviceDescriptor,
} from './device-presets';
export {
  type E2ERunFlowInput,
  E2ERunner,
  E2ERunnerError,
  type E2ERunnerErrorCode,
  type E2ERunOutcome,
} from './e2e-runner';
export {
  type ChromiumSessionHandle,
  type LaunchChromiumOptions,
  launchPinnedChromiumTarget,
} from './playwright-controller';
export {
  CrossTalkError,
  PreviewQueueCoordinator,
  type QueueLane,
} from './queue-coordinator';
export {
  isAllowedPreviewOrigin,
  isLoopbackDebugEndpoint,
  type PreviewAttachment,
  PreviewRegistryError,
  type PreviewRegistryErrorCode,
  PreviewTargetRegistry,
  type RegisterChromiumInput,
  type RegisterWebView2Input,
} from './target-registry';
export {
  enforceRetentionPolicy,
  exportRedactedTrace,
  RedactionError,
  type RedactionErrorCode,
  redactRecord,
  redactSensitiveText,
  type StoredTraceEntry,
  TraceRecorder,
} from './trace-redaction';
