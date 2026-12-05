import type {
  JsonPatchOp,
  McpUiResourceDescriptor,
  UiActionResult,
  UiInteractionSubmit,
  UiMacro,
  UiSpecPatch,
} from '../src/generative-ui';
import type { M6Message, NormalizedUsage, ProviderRecord } from '../src/m6-protocol';
import type {
  ForgeGrant,
  ForgeSnapshot,
  FusionSession,
  M7Message,
  ParallelRun,
} from '../src/m7-protocol';
import type {
  BlockEnvelope,
  ComputerUseGrant,
  ComputerUseLease,
  M8Message,
  McpServerRecord,
  PluginManifestRecord,
  VaultHandleRecord,
} from '../src/m8-protocol';
import type {
  AnnotationSendPreview,
  BaselineKey,
  DeviceDescriptor,
  E2ERunResult,
  FrozenAnnotationRecord,
  PreviewBrokerMessage,
} from '../src/preview-protocol';
import type { Message } from '../src/protocol';
import type { UsageRailSettings } from '../src/usage';

type Banned =
  | 'secret'
  | 'password'
  | 'passwd'
  | 'apikey'
  | 'api_key'
  | 'authorization'
  | 'credential'
  | 'cookie'
  | 'bearer'
  | 'accesstoken'
  | 'refreshtoken'
  | 'sessiontoken'
  | 'privatekey';

type DeepKeys<T> = T extends readonly (infer U)[]
  ? DeepKeys<U>
  : T extends object
    ? { [K in keyof T & string]: K | DeepKeys<T[K]> }[keyof T & string]
    : never;

type Offending<K extends string> = K extends string
  ? Lowercase<K> extends `${string}${Banned}${string}`
    ? K
    : Lowercase<K> extends 'token' | 'key'
      ? K
      : never
  : never;

type AssertNever<T extends never> = T;

/** Fails to compile if a protocol message has a secret-bearing key. */
export type NoSecretKeys = AssertNever<Offending<DeepKeys<Message>>>;
export type NoSecretKeysGenerativeUi = AssertNever<
  Offending<
    DeepKeys<
      | JsonPatchOp
      | McpUiResourceDescriptor
      | UiActionResult
      | UiInteractionSubmit
      | UiMacro
      | UiSpecPatch
    >
  >
>;

/** Fails to compile if any M5 preview/broker/annotation schema has a secret-bearing key. */
export type NoSecretKeysPreview = AssertNever<
  Offending<
    DeepKeys<
      | PreviewBrokerMessage
      | FrozenAnnotationRecord
      | AnnotationSendPreview
      | E2ERunResult
      | DeviceDescriptor
      | BaselineKey
      | M6Message
      | ProviderRecord
      | NormalizedUsage
      | M7Message
      | ParallelRun
      | FusionSession
      | ForgeGrant
      | ForgeSnapshot
      | M8Message
      | ComputerUseGrant
      | ComputerUseLease
      | VaultHandleRecord
      | McpServerRecord
      | PluginManifestRecord
      | BlockEnvelope
    >
  >
>;

/** Fails to compile if the usage rail preferences record grows a secret-bearing key. */
export type NoSecretKeysUsage = AssertNever<Offending<DeepKeys<UsageRailSettings>>>;

/** Self-check: the detector must flag a known secret key. */
export type DetectorWorks = AssertNever<Exclude<'apiKey' | 'token', Offending<'apiKey' | 'token'>>>;
