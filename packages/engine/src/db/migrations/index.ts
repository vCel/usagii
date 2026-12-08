import type { Migration } from '../migrations';
import { m0001Initial } from './0001-initial';
import { m0002AppearanceAndThemes } from './0002-appearance-and-themes';
import { m0003EventJournal } from './0003-event-journal';
import { m0004DurableTurns } from './0004-durable-turns';
import { m0005ThreadOps } from './0005-thread-ops';
import { m0006AcpRuntime } from './0006-acp-runtime';
import { m0007Projects } from './0007-projects';
import { m0008ProviderRegistry } from './0008-provider-registry';
import { m0009ParallelFusion } from './0009-parallel-fusion';
import { m0010Extensibility } from './0010-extensibility';
import { m0011Automation } from './0011-automation';
import { m0012BrowserTabs } from './0012-browser-tabs';
import { m0013CustomEndpoints } from './0013-custom-endpoints';
import { m0014ContextAndCache } from './0014-context-and-cache';
import { m0015AhpSequences } from './0015-ahp-sequences';
import { m0016InstalledTools } from './0016-installed-tools';
import { m0017ProviderMultiBindings } from './0017-provider-multi-bindings';
import { m0018SubscriptionProviders } from './0018-subscription-providers';
import { m0019ProviderRemovedModels } from './0019-provider-removed-models';
import { m0020FixGroqApiUrl } from './0020-fix-groq-api-url';
import { m0021ContextSnapshots } from './0021-context-snapshots';
import { m0022QueuedFollowups } from './0022-queued-followups';
import { m0023Subagents } from './0023-subagents';
import { m0024EventPinningAndFts } from './0024-event-pinning-and-fts';
import { m0025SubagentSettings } from './0025-subagent-settings';
import { m0026SubagentEnabled } from './0026-subagent-enabled';
import { m0027UsageRailSettings } from './0027-usage-rail-settings';
import { m0028LegacyThemeIds } from './0028-legacy-theme-ids';
import { m0029DropDirectBindings } from './0029-drop-direct-bindings';
import { m0030TurnCheckpoints } from './0030-turn-checkpoints';
import { m0031CheckpointRewindProgress } from './0031-checkpoint-rewind-progress';
import { m0032CheckpointRewindSteps } from './0032-checkpoint-rewind-steps';
import { m0033CheckpointIgnoredAtCapture } from './0033-checkpoint-ignored-at-capture';
import { m0034ProjectSettings } from './0034-project-settings';

/** Every migration, in order. Append only; never edit a shipped migration. */
export const MIGRATIONS: readonly Migration[] = [
  m0001Initial,
  m0002AppearanceAndThemes,
  m0003EventJournal,
  m0004DurableTurns,
  m0005ThreadOps,
  m0006AcpRuntime,
  m0007Projects,
  m0008ProviderRegistry,
  m0009ParallelFusion,
  m0010Extensibility,
  m0011Automation,
  m0012BrowserTabs,
  m0013CustomEndpoints,
  m0014ContextAndCache,
  m0015AhpSequences,
  m0016InstalledTools,
  m0017ProviderMultiBindings,
  m0018SubscriptionProviders,
  m0019ProviderRemovedModels,
  m0020FixGroqApiUrl,
  m0021ContextSnapshots,
  m0022QueuedFollowups,
  m0023Subagents,
  m0024EventPinningAndFts,
  m0025SubagentSettings,
  m0026SubagentEnabled,
  m0027UsageRailSettings,
  m0028LegacyThemeIds,
  m0029DropDirectBindings,
  m0030TurnCheckpoints,
  m0031CheckpointRewindProgress,
  m0032CheckpointRewindSteps,
  m0033CheckpointIgnoredAtCapture,
  m0034ProjectSettings,
];
