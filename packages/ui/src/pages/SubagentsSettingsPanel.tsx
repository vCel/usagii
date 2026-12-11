import type { JSX } from '@solidjs/web';
import {
  AGENT_HOOK_DEFAULT_TIMEOUT_MS,
  AGENT_HOOK_MAX_RULES,
  type AgentHookAction,
  type AgentHookEvent,
  type AgentHookRule,
  type HarnessSummary,
  isSubagentInheritHarnessId,
  isSubagentProfileEnabled,
  type ModelRouteRecord,
  normalizeSubagentHarnessId,
  type ProviderRecord,
  SUBAGENT_COLOR_IDS,
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  SUBAGENT_ICON_IDS,
  SUBAGENT_INHERIT_HARNESS_ID,
  SUBAGENT_MAX_DESCRIPTION_CHARS,
  SUBAGENT_MAX_FALLBACK_MODELS,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  SUBAGENT_SHELL_TOOL_IDS,
  SUBAGENT_WRITE_TOOL_IDS,
  type SubagentColorId,
  type SubagentIconId,
  type SubagentModelRef,
  type SubagentProfile,
  type SubagentToolPolicy,
  USAGII_CANONICAL_TOOL_IDS,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { effortIdAt, effortIndexOf } from '../components/chat/composer/effort-levels';
import { HarnessIcon } from '../components/chat/composer/harness-icons';
import { ModelEffortCapsule } from '../components/chat/composer/ModelEffortCapsule';
import type { PickerHarness } from '../components/chat/composer/ModelHarnessStrip';
import {
  Badge,
  Input,
  Select,
  type SelectOption,
  Switch,
  Textarea,
} from '../components/primitives';
import { PrimitiveErrorNote, PrimitiveStatusNote } from '../components/primitives/shared';
import { translate } from '../i18n/catalog';
import type { SupportedLocale } from '../i18n/types';
import type { HarnessPickerPreferences } from '../lib/composer-preferences';
import {
  type CatalogModel,
  catalogWithHarnessDefault,
  type HarnessTab,
  harnessTabs,
  visibleHarnessTabs,
} from '../lib/model-catalog';
import {
  isBuiltInSubagentProfileId,
  type SubagentSettingsError,
  type SubagentSettingsSaveResult,
  type SubagentSettingsStore,
} from '../lib/subagent-settings';
import { DashedAddButton } from '../primitives/controls/DashedAddButton';
import { HoldToConfirmButton } from '../primitives/controls/HoldToConfirmButton';
import { IconButton } from '../primitives/controls/IconButton';
import { NumberStepper } from '../primitives/controls/NumberStepper';
import { PillButton } from '../primitives/controls/PillButton';
import { SegmentedControl } from '../primitives/controls/SegmentedControl';
import { PropertyGroup, PropertyIdentity, PropertyRow } from '../primitives/form';
import {
  Bot,
  ChevronDown,
  Code,
  Compass,
  Cpu,
  FlaskConical,
  GitPullRequest,
  Globe,
  Layers,
  ListChecks,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from '../primitives/icon';
import { ListDetailHost, type ListDetailItem } from '../primitives/list-detail';
import { GlassPopover } from '../primitives/overlay/GlassPopover';
import { ReorderList } from '../primitives/reorder/ReorderList';

type SubagentHarnessInfo = Pick<
  HarnessSummary,
  'harnessId' | 'displayName' | 'availability' | 'supportsEffort' | 'models'
>;

export interface SubagentsSettingsPanelProps {
  readonly store: SubagentSettingsStore;
  readonly locale: SupportedLocale;
  /** Full harness summaries (from `ChatSession.harnesses()`), used by the composer model picker. */
  readonly harnesses?: readonly SubagentHarnessInfo[];
  /** Composer harness picker order & hidden preferences so the model picker matches the composer 1:1. */
  readonly harnessPicker?: HarnessPickerPreferences;
  /** Legacy/lightweight harness label list; used when `harnesses` is omitted. */
  readonly availableHarnesses?: readonly { readonly id: string; readonly label: string }[];
  /** Registered models (`ProviderSession.models()`), shared with the composer model picker. */
  readonly registry?: readonly ModelRouteRecord[];
  /** Configured providers (`ProviderSession.providers()`), shared with the composer model picker. */
  readonly providers?: readonly ProviderRecord[];
  readonly onToggleFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onOpenHarnesses?: () => void;
  /**
   * Manual **Sync Repo Agents**: the shell scans `.usagii/agents` (+ foreign folders) and opens the
   * review-before-import preview. Absent = the button is hidden. Never called automatically.
   */
  readonly onSyncRepoAgents?: (origin: HTMLElement) => void;
  /** True while a scan runs (the button shows a busy state). */
  readonly syncBusy?: boolean;
}

const OVERVIEW_ID = '__overview__';
const MAX_PROFILES = 16;
const TEXT_COMMIT_DELAY_MS = 350;

const DEFAULT_HARNESS_ENTRIES: readonly { readonly id: string; readonly label: string }[] = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'opencode', label: 'OpenCode' },
  { id: 'gemini-cli', label: 'Gemini CLI' },
  { id: 'antigravity', label: 'Google Antigravity' },
  { id: 'pi', label: 'Pi' },
];

const DEFAULT_HARNESS_PICKER: HarnessPickerPreferences = { order: [], hidden: [] };

const HOOK_EVENTS: readonly AgentHookEvent[] = [
  'onBeforeToolCall',
  'onFileMutated',
  'onTurnCompleted',
];

const MUTATING_TOOLS = new Set<string>([...SUBAGENT_WRITE_TOOL_IDS, ...SUBAGENT_SHELL_TOOL_IDS]);

interface CanonicalToolInfo {
  readonly id: string;
  readonly group: 'read' | 'write' | 'verify';
  readonly desc: string;
}

const CANONICAL_TOOL_INFO: readonly CanonicalToolInfo[] = [
  { id: 'read_file', group: 'read', desc: 'Read workspace files' },
  { id: 'list_files', group: 'read', desc: 'List directory entries' },
  { id: 'grep_search', group: 'read', desc: 'Search file contents' },
  { id: 'ast_outline', group: 'read', desc: 'Inspect code symbols & outlines' },
  { id: 'git_diff', group: 'read', desc: 'View git diffs' },
  { id: 'git_log', group: 'read', desc: 'Inspect commit history' },
  { id: 'web_fetch', group: 'read', desc: 'Fetch external web pages' },
  { id: 'write_file', group: 'write', desc: 'Create or overwrite files' },
  { id: 'edit_file', group: 'write', desc: 'Apply targeted file edits' },
  { id: 'run_tests', group: 'verify', desc: 'Run project test suite' },
  { id: 'typecheck', group: 'verify', desc: 'Run static typechecker' },
  { id: 'run_command', group: 'verify', desc: 'Execute arbitrary shell commands' },
];

const CANONICAL_TOOL_MAP = new Map<string, CanonicalToolInfo>(
  CANONICAL_TOOL_INFO.map((entry) => [entry.id, entry]),
);

type ErrorKey =
  | 'subagents.settings.error.writeFailed'
  | 'subagents.settings.error.notReady'
  | 'subagents.settings.error.invalid';

const SAVE_RESULT_ERROR: Record<Exclude<SubagentSettingsSaveResult, 'saved'>, ErrorKey> = {
  not_ready: 'subagents.settings.error.notReady',
  save_failed: 'subagents.settings.error.writeFailed',
  invalid: 'subagents.settings.error.invalid',
};

const STORE_ERROR: Record<SubagentSettingsError, ErrorKey> = {
  write_failed: 'subagents.settings.error.writeFailed',
  sync_failed: 'subagents.settings.error.notReady',
};

const eventKey = (event: AgentHookEvent) => `subagents.settings.hooks.event.${event}` as const;
const actionKey = (action: AgentHookAction) => `subagents.settings.hooks.action.${action}` as const;

type TranslateFn = (
  key: Parameters<typeof translate>[1],
  params?: Parameters<typeof translate>[2],
) => string;

function defaultIconForProfile(
  profile: Pick<SubagentProfile, 'icon' | 'roleKind' | 'id'>,
): SubagentIconId {
  if (profile.icon) return profile.icon;
  const key = profile.roleKind ?? profile.id;
  if (key === 'explore') return 'compass';
  if (key === 'implement') return 'code';
  if (key === 'review') return 'pr';
  if (key === 'verify') return 'checks';
  return 'bot';
}

function defaultColorForProfile(
  profile: Pick<SubagentProfile, 'color' | 'roleKind' | 'id'>,
): SubagentColorId {
  if (profile.color) return profile.color;
  const key = profile.roleKind ?? profile.id;
  if (key === 'explore') return 'honey';
  if (key === 'implement') return 'sky';
  if (key === 'review') return 'violet';
  if (key === 'verify') return 'emerald';
  return 'slate';
}

function renderSubagentGlyph(
  iconId: SubagentIconId,
  className = 'stroke-icon w-4 h-4',
): JSX.Element {
  switch (iconId) {
    case 'compass':
      return <Compass class={className} aria-hidden="true" />;
    case 'code':
      return <Code class={className} aria-hidden="true" />;
    case 'pr':
      return <GitPullRequest class={className} aria-hidden="true" />;
    case 'checks':
      return <ListChecks class={className} aria-hidden="true" />;
    case 'shield':
      return <ShieldCheck class={className} aria-hidden="true" />;
    case 'sparkles':
      return <Sparkles class={className} aria-hidden="true" />;
    case 'terminal':
      return <Terminal class={className} aria-hidden="true" />;
    case 'bug':
      return <FlaskConical class={className} aria-hidden="true" />;
    case 'database':
      return <Cpu class={className} aria-hidden="true" />;
    case 'layers':
      return <Layers class={className} aria-hidden="true" />;
    case 'globe':
      return <Globe class={className} aria-hidden="true" />;
    default:
      return <Bot class={className} aria-hidden="true" />;
  }
}

function resolveToolPolicies(profile: SubagentProfile): Record<string, SubagentToolPolicy> {
  return { ...profile.toolPolicies };
}

function nextCustomProfile(existing: readonly SubagentProfile[], t: TranslateFn): SubagentProfile {
  const used = new Set(existing.map((profile) => profile.id));
  let seq = 1;
  while (used.has(`custom-${String(seq)}`)) seq += 1;
  const baseName = t('subagents.settings.role.defaultName');
  return {
    id: `custom-${String(seq)}`,
    name: seq === 1 ? baseName : `${baseName} ${String(seq)}`,
    role: t('subagents.settings.role.defaultDescription'),
    icon: 'sparkles',
    color: 'amber',
    harnessId: SUBAGENT_INHERIT_HARNESS_ID,
    providerId: 'default',
    modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
    reasoningEffort: 'default',
    workspaceMode: 'read_only',
    toolPolicies: {
      read_file: 'allow',
      grep_search: 'allow',
      list_files: 'allow',
    },
    maxTurns: 10,
  };
}

/**
 * Settings → Subagents panel.
 * Composes strictly from `<ListDetailHost />`, `<PropertyIdentity />`, `<PropertyGroup />`,
 * `<PropertyRow />`, `<ModelEffortCapsule />`, `<ReorderList />`, `<SegmentedControl />`,
 * `<HoldToConfirmButton />`, `<GlassPopover />`, `<Textarea />`, `<Switch />`, `<NumberStepper />`,
 * `<PillButton />`, `<IconButton />`, `<Select />`, `<Input />`, and `<Badge />`.
 */
export function SubagentsSettingsPanel(props: SubagentsSettingsPanelProps): JSX.Element {
  const t: TranslateFn = (key, params) => translate(props.locale, key, params);
  const settings = () => props.store.settings();

  const harnessSummaries = createMemo<readonly SubagentHarnessInfo[]>(() => {
    if (props.harnesses && props.harnesses.length > 0) return props.harnesses;
    const entries =
      props.availableHarnesses && props.availableHarnesses.length > 0
        ? props.availableHarnesses.filter((entry) => !isSubagentInheritHarnessId(entry.id))
        : DEFAULT_HARNESS_ENTRIES;
    return entries.map((entry) => ({
      harnessId: entry.id,
      displayName: entry.label,
      availability: 'available',
      supportsEffort: true,
    }));
  });

  const harnessLabel = (harnessId: string): string => {
    const id = normalizeSubagentHarnessId(harnessId);
    if (isSubagentInheritHarnessId(id)) return t('subagents.settings.harness.inherit');
    return (
      harnessSummaries().find((entry) => entry.harnessId === id)?.displayName ??
      DEFAULT_HARNESS_ENTRIES.find((entry) => entry.id === id)?.label ??
      id
    );
  };

  const workspaceLabel = (mode: SubagentProfile['workspaceMode']): string =>
    mode === 'worktree'
      ? t('subagents.settings.workspace.worktree')
      : mode === 'read_only'
        ? t('subagents.settings.workspace.readOnly')
        : t('subagents.settings.workspace.inherit');

  const hydrated = (): boolean => props.store.hydrated();
  /** Only unhydrated loading locks editing; roles stay editable/renameable while global orchestration is off. */
  const overviewDependentDisabled = (): boolean => !hydrated() || !settings().enableSubagents;
  const roleEditorDisabled = (): boolean => !hydrated();

  const [actionError, setActionError] = createSignal<ErrorKey | null>(null);
  const track = (result: SubagentSettingsSaveResult): void => {
    setActionError(result === 'saved' ? null : SAVE_RESULT_ERROR[result]);
  };

  const errorKey = (): ErrorKey | null => {
    const local = actionError();
    if (local) return local;
    const storeError = props.store.lastError();
    return storeError ? STORE_ERROR[storeError] : null;
  };

  createEffect(
    () => undefined,
    () => {
      if (!props.store.hydrated()) void props.store.syncFromEngine();
    },
  );

  const profilesById = createMemo(() => {
    const map = new Map<string, SubagentProfile>();
    for (const profile of settings().profiles) map.set(profile.id, profile);
    return map;
  });

  const [pickedId, setPickedId] = createSignal<string>(OVERVIEW_ID);
  const selectedId = (): string => {
    const picked = pickedId();
    if (picked === OVERVIEW_ID || profilesById().has(picked)) return picked;
    return OVERVIEW_ID;
  };

  const listItems = createMemo<readonly ListDetailItem[]>(() => {
    const generalGroup = { id: 'general', label: t('subagents.settings.generalGroup') };
    const rolesGroup = { id: 'roles', label: t('subagents.settings.rolesHeading') };
    const items: ListDetailItem[] = [
      {
        id: OVERVIEW_ID,
        label: t('subagents.settings.overview.label'),
        icon: () => <SlidersHorizontal class="stroke-icon" aria-hidden="true" />,
        detail: settings().enableSubagents
          ? t('subagents.settings.overview.on')
          : t('subagents.settings.overview.off'),
        group: generalGroup,
      },
      ...settings().profiles.map((profile): ListDetailItem => {
        const iconId = defaultIconForProfile(profile);
        const colorId = defaultColorForProfile(profile);
        const statusLabel = isSubagentProfileEnabled(profile)
          ? t('subagents.settings.overview.on')
          : t('subagents.settings.overview.off');
        return {
          id: profile.id,
          label: profile.name,
          icon: () => (
            <span class="ura-role-tint ura-subagent-list-icon" data-role-color={colorId}>
              {renderSubagentGlyph(iconId, 'stroke-icon w-4 h-4')}
            </span>
          ),
          detail: profile.sourcePath
            ? `${t('subagents.settings.role.repoTag')} · ${statusLabel}`
            : statusLabel,
          group: rolesGroup,
        };
      }),
    ];
    return items;
  });

  const handleAddSubagent = (): void => {
    if (!hydrated() || settings().profiles.length >= MAX_PROFILES) return;
    const created = nextCustomProfile(settings().profiles, t);
    const result = props.store.addProfile(created);
    track(result);
    if (result === 'saved') setPickedId(created.id);
  };

  const handleDeleteSubagent = (profileId: string): boolean => {
    if (!hydrated() || isBuiltInSubagentProfileId(profileId)) return false;
    const result = props.store.removeProfile(profileId);
    track(result);
    if (result === 'saved' && pickedId() === profileId) setPickedId(OVERVIEW_ID);
    return result === 'saved';
  };

  const handleResetSubagent = (profileId: string): boolean => {
    if (!hydrated() || !isBuiltInSubagentProfileId(profileId) || !props.store.resetProfile) {
      return false;
    }
    const result = props.store.resetProfile(profileId);
    track(result);
    return result === 'saved';
  };

  const roleMeta = (profile: SubagentProfile): string => {
    const parts: string[] = [];
    if (isSubagentInheritHarnessId(profile.harnessId)) {
      parts.push(t('subagents.settings.harness.inherit'));
    } else {
      const modelText =
        profile.modelId === SUBAGENT_HARNESS_DEFAULT_MODEL_ID
          ? t('subagents.settings.model.placeholder')
          : profile.modelId;
      parts.push(harnessLabel(profile.harnessId), modelText);
    }
    parts.push(workspaceLabel(profile.workspaceMode));
    const hooks = profile.hooks?.length ?? 0;
    if (hooks > 0) parts.push(t('subagents.settings.role.hooks', { count: String(hooks) }));
    return parts.join(' · ');
  };

  let syncButton: HTMLElement | undefined;

  const renderOverview = (): JSX.Element => (
    <div class="flex flex-col gap-5" data-subagent-overview="true">
      <PropertyIdentity
        icon={<SlidersHorizontal class="stroke-icon" aria-hidden="true" />}
        title={t('subagents.settings.overview.label')}
        meta={t('subagents.settings.overview.meta', {
          status: settings().enableSubagents
            ? t('subagents.settings.overview.on')
            : t('subagents.settings.overview.off'),
          max: String(settings().maxConcurrency),
          count: String(settings().profiles.length),
        })}
      />

      <PropertyGroup label={t('subagents.settings.swarmHeading')}>
        <PropertyRow
          settingId="subagents.enabled"
          label={t('subagents.settings.enabled.label')}
          description={t('subagents.settings.enabled.description')}
        >
          <Switch
            id="subagents-enabled"
            ariaLabel={t('subagents.settings.enabled.label')}
            checked={settings().enableSubagents}
            disabled={!hydrated()}
            locale={props.locale}
            onChange={(checked) => {
              track(props.store.setEnabled(checked));
            }}
          />
        </PropertyRow>

        <PropertyRow
          settingId="subagents.maxConcurrency"
          label={t('subagents.settings.maxConcurrency.label')}
          description={t('subagents.settings.maxConcurrency.description')}
        >
          <NumberStepper
            id="subagents-max-concurrency"
            ariaLabel={t('subagents.settings.maxConcurrency.label')}
            value={settings().maxConcurrency}
            min={SUBAGENT_MIN_SWARM_CONCURRENCY}
            max={SUBAGENT_MAX_SWARM_CONCURRENCY}
            step={1}
            defaultValue={SUBAGENT_MAX_SWARM_CONCURRENCY}
            disabled={overviewDependentDisabled()}
            locale={props.locale}
            onChange={(next) => {
              track(props.store.setMaxConcurrency(next));
            }}
          />
        </PropertyRow>
      </PropertyGroup>

      <Show when={props.onSyncRepoAgents}>
        {(onSync) => (
          <PropertyGroup label={t('subagents.settings.repoAgents.heading')}>
            <PropertyRow
              label={t('subagents.settings.sync.label')}
              description={t('subagents.settings.repoAgents.description')}
              info={t('subagents.settings.repoAgents.info')}
            >
              <span ref={(el) => (syncButton = el)} class="inline-flex shrink-0">
                <PillButton
                  variant="secondary"
                  size="sm"
                  leadingIcon={<RefreshCw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                  loading={props.syncBusy === true}
                  loadingLabel={t('subagents.settings.sync.scanning')}
                  disabled={!hydrated() || props.syncBusy === true}
                  onClick={(event) => onSync()(syncButton ?? event.currentTarget)}
                >
                  {t('subagents.settings.sync.button')}
                </PillButton>
              </span>
            </PropertyRow>
          </PropertyGroup>
        )}
      </Show>
    </div>
  );

  return (
    <div class="flex flex-col gap-5" data-subagents-settings="true">
      <Show when={!hydrated() || errorKey()}>
        <div class="flex flex-col gap-2" data-subagents-settings-status="true">
          <Show when={!hydrated()}>
            <PrimitiveStatusNote loading text={t('subagents.settings.loading')} />
          </Show>
          <Show when={errorKey()}>{(key) => <PrimitiveErrorNote message={t(key())} />}</Show>
        </div>
      </Show>

      <ListDetailHost
        items={listItems()}
        selectedId={selectedId()}
        onSelect={setPickedId}
        middleTruncate
        listLabel={t('subagents.settings.rolesHeading')}
        backLabel={t('subagents.settings.rolesHeading')}
        addAction={{
          label: t('subagents.settings.role.add'),
          disabled: !hydrated() || settings().profiles.length >= MAX_PROFILES,
          onClick: handleAddSubagent,
        }}
        renderDetail={(id) =>
          id === OVERVIEW_ID ? (
            renderOverview()
          ) : (
            <Show when={profilesById().get(id)}>
              {(profile) => (
                <SubagentRoleEditor
                  profile={profile()}
                  meta={roleMeta(profile())}
                  locale={props.locale}
                  t={t}
                  disabled={roleEditorDisabled()}
                  canDelete={!isBuiltInSubagentProfileId(profile().id)}
                  harnesses={harnessSummaries()}
                  harnessPicker={props.harnessPicker ?? DEFAULT_HARNESS_PICKER}
                  registry={props.registry ?? []}
                  providers={props.providers ?? []}
                  onToggleFavorite={props.onToggleFavorite}
                  onAddProvider={props.onAddProvider}
                  onOpenHarnesses={props.onOpenHarnesses}
                  onPatch={(patch) => {
                    const result = props.store.updateProfile(profile().id, patch);
                    track(result);
                    return result === 'saved';
                  }}
                  onDelete={() => handleDeleteSubagent(profile().id)}
                  onReset={() => handleResetSubagent(profile().id)}
                />
              )}
            </Show>
          )
        }
      />
    </div>
  );
}

interface SubagentModelFieldProps {
  readonly harnessId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly effort?: SubagentProfile['reasoningEffort'];
  readonly surface?: 'field' | 'row';
  readonly harnesses: readonly SubagentHarnessInfo[];
  readonly harnessPicker: HarnessPickerPreferences;
  readonly registry: readonly ModelRouteRecord[];
  readonly providers: readonly ProviderRecord[];
  readonly disabled?: boolean;
  readonly t: TranslateFn;
  readonly onToggleFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onOpenHarnesses?: () => void;
  readonly onChange: (next: {
    readonly harnessId: string;
    readonly providerId: string;
    readonly modelId: string;
  }) => void;
  readonly onEffortChange?: (effort: SubagentProfile['reasoningEffort']) => void;
}

/**
 * Reuses the composer's `<ModelEffortCapsule />` + `visibleHarnessTabs` + `catalogWithHarnessDefault`
 * so the picker displays ONLY enabled harnesses in exact Composer order (with no synthetic Inherit tab).
 */
function SubagentModelField(props: SubagentModelFieldProps): JSX.Element {
  const t = props.t;
  const allAcpTabs = createMemo<readonly HarnessTab[]>(() =>
    harnessTabs(props.harnesses).filter((tab) => tab.route === 'acp'),
  );

  const resolvedHarnessId = (): string => {
    const normalized = normalizeSubagentHarnessId(props.harnessId);
    if (!isSubagentInheritHarnessId(normalized)) return normalized;
    const visible = visibleHarnessTabs(allAcpTabs(), props.harnessPicker, '');
    return visible[0]?.id ?? allAcpTabs()[0]?.id ?? 'claude-code';
  };

  const visibleTabs = createMemo<readonly HarnessTab[]>(() =>
    visibleHarnessTabs(allAcpTabs(), props.harnessPicker, resolvedHarnessId()),
  );

  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);
  const [browsedTabId, setBrowsedTabId] = createSignal(resolvedHarnessId());

  const activeTabId = (): string =>
    visibleTabs().some((tab) => tab.id === browsedTabId()) ? browsedTabId() : resolvedHarnessId();

  const tabById = (id: string): HarnessTab | undefined =>
    visibleTabs().find((tab) => tab.id === id) ?? allAcpTabs().find((tab) => tab.id === id);

  const catalogFor = (tab: HarnessTab | undefined): CatalogModel[] => {
    if (!tab) return [];
    return catalogWithHarnessDefault({
      tab,
      harnesses: props.harnesses,
      models: props.registry,
      providers: props.providers,
      defaultModelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
      defaultLabel: t('subagents.settings.model.placeholder'),
    });
  };

  const currentCatalog = createMemo(() => catalogFor(tabById(resolvedHarnessId())));
  const pickerModels = createMemo(() => {
    const tab = tabById(activeTabId());
    if (!tab?.available) return [];
    return tab.id === resolvedHarnessId() ? currentCatalog() : catalogFor(tab);
  });

  const pickerHarnesses = createMemo<readonly PickerHarness[]>(() =>
    visibleTabs().map((tab) => ({
      id: tab.id,
      name: tab.name,
      icon: <HarnessIcon id={tab.id} />,
      inUse: tab.id === resolvedHarnessId(),
      ...(tab.available ? {} : { unavailable: t('chat.composer.harnessUnavailable') }),
    })),
  );

  const isInheritValue = (): boolean =>
    isSubagentInheritHarnessId(normalizeSubagentHarnessId(props.harnessId));

  const displayName = (): string => {
    if (isInheritValue()) {
      return t('subagents.settings.harness.inherit');
    }
    const match = currentCatalog().find((model) => model.modelId === props.modelId);
    if (match) return match.displayName;
    if (props.modelId === SUBAGENT_HARNESS_DEFAULT_MODEL_ID) {
      return t('subagents.settings.model.placeholder');
    }
    return props.modelId;
  };

  const harnessDisplayName = (): string | undefined =>
    isInheritValue() ? undefined : (tabById(resolvedHarnessId())?.name ?? resolvedHarnessId());

  const effortDisabled = (): boolean => {
    if (!props.onEffortChange) return true;
    const match = currentCatalog().find((model) => model.modelId === props.modelId);
    return match?.reasoningEffort === 'unsupported';
  };

  return (
    <ModelEffortCapsule
      surface={props.surface ?? 'field'}
      harnessLabel={harnessDisplayName()}
      popoverPlacement="down"
      effortShortcut={false}
      disabled={props.disabled}
      harnesses={pickerHarnesses()}
      activeHarnessId={activeTabId()}
      onSelectTab={setBrowsedTabId}
      models={pickerModels()}
      selectedModelId={activeTabId() === resolvedHarnessId() ? props.modelId : undefined}
      selectedProviderId={
        activeTabId() === resolvedHarnessId() &&
        props.providerId !== resolvedHarnessId() &&
        props.providerId !== 'default'
          ? props.providerId
          : undefined
      }
      onSelectModel={(tabId, modelId, providerId) => {
        props.onChange({
          harnessId: tabId,
          providerId: providerId ?? tabId,
          modelId: modelId || SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
        });
      }}
      onToggleFavorite={(_harnessId, modelId, providerId) => {
        const match = pickerModels().find(
          (model) => model.modelId === modelId && model.providerId === providerId,
        );
        if (match?.routeId) props.onToggleFavorite?.(match.routeId);
      }}
      onAddProvider={() => {
        setPickerOpen(false);
        props.onAddProvider?.();
      }}
      onOpenHarnesses={
        props.onOpenHarnesses
          ? () => {
              setPickerOpen(false);
              props.onOpenHarnesses?.();
            }
          : undefined
      }
      modelName={displayName()}
      effort={effortIndexOf(props.effort ?? 'default')}
      onEffortChange={(index) => props.onEffortChange?.(effortIdAt(index))}
      effortDisabled={effortDisabled()}
      pickerOpen={pickerOpen()}
      effortOpen={effortOpen()}
      setPickerOpen={(open) => {
        if (open) setBrowsedTabId(resolvedHarnessId());
        setPickerOpen(open);
      }}
      setEffortOpen={setEffortOpen}
    />
  );
}

type ProfilePatch = Parameters<SubagentSettingsStore['updateProfile']>[1];

interface SubagentRoleEditorProps {
  readonly profile: SubagentProfile;
  readonly meta: string;
  readonly locale: SupportedLocale;
  readonly t: TranslateFn;
  readonly disabled: boolean;
  readonly canDelete: boolean;
  readonly harnesses: readonly SubagentHarnessInfo[];
  readonly harnessPicker: HarnessPickerPreferences;
  readonly registry: readonly ModelRouteRecord[];
  readonly providers: readonly ProviderRecord[];
  readonly onToggleFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onOpenHarnesses?: () => void;
  readonly onPatch: (patch: ProfilePatch) => boolean;
  readonly onDelete: () => boolean;
  readonly onReset: () => boolean;
}

/** Role detail (right side of the split): identity, status, about, model + fallbacks, behavior, tool policies, hooks, danger zone. */
function SubagentRoleEditor(props: SubagentRoleEditorProps): JSX.Element {
  const t = props.t;
  const id = () => props.profile.id;

  const [nameDraft, setNameDraft] = createSignal(props.profile.name);
  const [descDraft, setDescDraft] = createSignal(props.profile.role);
  const [instructionsDraft, setInstructionsDraft] = createSignal(props.profile.instructions ?? '');
  const [nameEditing, setNameEditing] = createSignal(false);
  const [descEditing, setDescEditing] = createSignal(false);
  const [instEditing, setInstEditing] = createSignal(false);

  // Track the last seen profile snapshot while mounted so onCleanup never reads `props.profile`
  // during `<Show>` teardown (which throws `Stale read from <Show>` in Solid 2.0 when a custom
  // role is deleted). Pending debounced edits on a deleted role are intentionally discarded.
  let lastProfile: SubagentProfile = props.profile;
  let deleted = false;
  createEffect(
    () => props.profile,
    (p) => {
      lastProfile = p;
    },
  );

  // Sync drafts when profile changes externally (e.g. hydration or Restore defaults).
  createEffect(
    () => (nameEditing() ? null : props.profile.name),
    (incoming) => {
      if (incoming !== null) setNameDraft(incoming);
    },
  );
  createEffect(
    () => (descEditing() ? null : props.profile.role),
    (incoming) => {
      if (incoming !== null) setDescDraft(incoming);
    },
  );
  createEffect(
    () => (instEditing() ? null : (props.profile.instructions ?? '')),
    (incoming) => {
      if (incoming !== null) setInstructionsDraft(incoming);
    },
  );

  let nameTimer: ReturnType<typeof setTimeout> | undefined;
  let descTimer: ReturnType<typeof setTimeout> | undefined;
  let instructionsTimer: ReturnType<typeof setTimeout> | undefined;

  const commitName = (raw: string): void => {
    const next = raw.trim();
    if (next.length > 0 && next !== props.profile.name) {
      props.onPatch({ name: next });
    } else if (next.length === 0) {
      setNameDraft(props.profile.name);
    }
  };
  const commitDesc = (raw: string): void => {
    const next = raw.trim().slice(0, SUBAGENT_MAX_DESCRIPTION_CHARS);
    if (next.length > 0 && next !== props.profile.role) {
      props.onPatch({ role: next });
    } else if (next.length === 0) {
      setDescDraft(props.profile.role);
    }
  };
  const commitInstructions = (raw: string): void => {
    const trimmed = raw.trim();
    const next = trimmed.length > 0 ? raw.slice(0, SUBAGENT_MAX_INSTRUCTIONS_CHARS) : undefined;
    if (next !== props.profile.instructions) props.onPatch({ instructions: next });
  };

  // Unmount with debounced edits still pending: build the patch now from the last mounted snapshot
  // (never reading `props.profile`, which throws `Stale read from <Show>` when a role is deleted),
  // then commit it after disposal. Pending edits on a deleted role are discarded.
  onCleanup(() => {
    if (
      deleted ||
      (nameTimer === undefined && descTimer === undefined && instructionsTimer === undefined)
    ) {
      if (nameTimer !== undefined) clearTimeout(nameTimer);
      if (descTimer !== undefined) clearTimeout(descTimer);
      if (instructionsTimer !== undefined) clearTimeout(instructionsTimer);
      return;
    }
    const patch: Partial<SubagentProfile> = {};
    const profile = lastProfile;
    if (nameTimer !== undefined) {
      clearTimeout(nameTimer);
      const next = nameDraft().trim();
      if (next.length > 0 && next !== profile.name) patch.name = next;
    }
    if (descTimer !== undefined) {
      clearTimeout(descTimer);
      const next = descDraft().trim().slice(0, SUBAGENT_MAX_DESCRIPTION_CHARS);
      if (next.length > 0 && next !== profile.role) patch.role = next;
    }
    if (instructionsTimer !== undefined) {
      clearTimeout(instructionsTimer);
      const raw = instructionsDraft();
      const next =
        raw.trim().length > 0 ? raw.slice(0, SUBAGENT_MAX_INSTRUCTIONS_CHARS) : undefined;
      if (next !== profile.instructions) patch.instructions = next;
    }
    if (Object.keys(patch).length === 0) return;
    const onPatch = props.onPatch;
    queueMicrotask(() => onPatch(patch));
  });

  // Appearance popover (Icon & Color)
  const [appearanceOpen, setAppearanceOpen] = createSignal(false);
  const [appearanceAlign, setAppearanceAlign] = createSignal<'start' | 'end'>('end');
  let appearanceAnchor: HTMLElement | undefined;
  const activeIcon = (): SubagentIconId => defaultIconForProfile(props.profile);
  const activeColor = (): SubagentColorId => defaultColorForProfile(props.profile);
  const toggleAppearance = (anchor: HTMLElement, align: 'start' | 'end'): void => {
    if (appearanceOpen() && appearanceAnchor === anchor) {
      setAppearanceOpen(false);
      return;
    }
    appearanceAnchor = anchor;
    setAppearanceAlign(align);
    setAppearanceOpen(true);
  };

  // Model inheritance state (remembers last pinned concrete model when toggling Inherit off/on)
  const isInheriting = (): boolean => isSubagentInheritHarnessId(props.profile.harnessId);
  const firstEnabledHarness = (): string | null => {
    const acp = harnessTabs(props.harnesses).filter((tab) => tab.route === 'acp');
    const visible = visibleHarnessTabs(acp, props.harnessPicker, '');
    return (
      visible.find((tab) => tab.available)?.id ??
      acp.find((tab) => tab.available)?.id ??
      visible[0]?.id ??
      acp[0]?.id ??
      null
    );
  };
  const [lastPinnedModel, setLastPinnedModel] = createSignal<{
    readonly harnessId: string;
    readonly providerId: string;
    readonly modelId: string;
  } | null>(
    isInheriting()
      ? null
      : {
          harnessId: normalizeSubagentHarnessId(props.profile.harnessId),
          providerId: props.profile.providerId,
          modelId: props.profile.modelId,
        },
  );

  const handleInheritToggle = (inherit: boolean): void => {
    if (inherit) {
      if (!isInheriting()) {
        setLastPinnedModel({
          harnessId: normalizeSubagentHarnessId(props.profile.harnessId),
          providerId: props.profile.providerId,
          modelId: props.profile.modelId,
        });
      }
      props.onPatch({
        harnessId: SUBAGENT_INHERIT_HARNESS_ID,
        providerId: 'default',
        modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
      });
    } else {
      const pinned = lastPinnedModel();
      const targetHarness =
        pinned && !isSubagentInheritHarnessId(pinned.harnessId)
          ? pinned.harnessId
          : firstEnabledHarness();
      if (!targetHarness) return;
      props.onPatch({
        harnessId: targetHarness,
        providerId: pinned && pinned.providerId !== 'default' ? pinned.providerId : targetHarness,
        modelId: pinned?.modelId || SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
      });
    }
  };

  const workspaceOptions = (): SelectOption[] => [
    { value: 'read_only', label: t('subagents.settings.workspace.readOnly') },
    { value: 'worktree', label: t('subagents.settings.workspace.worktree') },
    { value: 'inherit', label: t('subagents.settings.workspace.inherit') },
  ];

  // Fallbacks — keyed by stable primitive slot IDs so editing reasoningEffort or modelId
  // updates the row in place without unmounting <SubagentModelField> (no spurious enter animation
  // and the effort popover stays open while scrubbing).
  const fallbacks = (): readonly SubagentModelRef[] => props.profile.fallbackModels ?? [];
  let nextFallbackSlotSeq = 0;
  const makeSlotId = (): string => {
    nextFallbackSlotSeq += 1;
    return `fb-${String(nextFallbackSlotSeq)}`;
  };
  const [fallbackSlotIds, setFallbackSlotIds] = createSignal<readonly string[]>(
    fallbacks().map(() => makeSlotId()),
  );
  createEffect(
    () => fallbacks().length,
    (targetLen) => {
      setFallbackSlotIds((prev) => {
        if (prev.length === targetLen) return prev;
        if (prev.length < targetLen) {
          return [...prev, ...Array.from({ length: targetLen - prev.length }, makeSlotId)];
        }
        return prev.slice(0, targetLen);
      });
    },
  );
  const setFallbacks = (next: readonly SubagentModelRef[]): void => {
    props.onPatch({ fallbackModels: next.length > 0 ? [...next] : undefined });
  };
  const addFallback = (): void => {
    const current = fallbacks();
    if (current.length >= SUBAGENT_MAX_FALLBACK_MODELS) return;
    const usedHarnesses = new Set([
      normalizeSubagentHarnessId(props.profile.harnessId),
      ...current.map((ref) => normalizeSubagentHarnessId(ref.harnessId)),
    ]);
    const acp = harnessTabs(props.harnesses).filter((tab) => tab.route === 'acp');
    const visible = visibleHarnessTabs(acp, props.harnessPicker, '');
    const candidate =
      visible.find((tab) => tab.available && !usedHarnesses.has(tab.id))?.id ??
      visible[0]?.id ??
      acp[0]?.id ??
      'claude-code';
    setFallbackSlotIds((prev) => [...prev, makeSlotId()]);
    setFallbacks([
      ...current,
      {
        harnessId: candidate,
        providerId: candidate,
        modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
      },
    ]);
  };

  // Per-tool Allow / Ask / Deny policy overrides (unlisted = Inherit)
  const toolPolicies = createMemo(() => resolveToolPolicies(props.profile));
  // Key the <For> list by primitive tool name strings so changing a tool's policy updates
  // its <SegmentedControl> in place (preserving the spring-gliding indicator animation).
  const toolPolicyNames = createMemo(() => Object.keys(toolPolicies()));
  const commitToolPolicies = (nextMap: Record<string, SubagentToolPolicy>): void => {
    props.onPatch({ toolPolicies: Object.keys(nextMap).length > 0 ? nextMap : undefined });
  };
  const setToolPolicy = (tool: string, policy: SubagentToolPolicy): void => {
    commitToolPolicies({ ...toolPolicies(), [tool]: policy });
  };
  const addToolRule = (toolName: string): void => {
    const trimmed = toolName.trim();
    if (!trimmed || Object.hasOwn(toolPolicies(), trimmed)) return;
    const isCanonicalReadOnly = CANONICAL_TOOL_MAP.has(trimmed) && !MUTATING_TOOLS.has(trimmed);
    setToolPolicy(trimmed, isCanonicalReadOnly ? 'allow' : 'ask');
    setToolPickerOpen(false);
  };
  const removeToolPolicy = (tool: string): void => {
    const next = { ...toolPolicies() };
    delete next[tool];
    commitToolPolicies(next);
  };

  const [toolPickerOpen, setToolPickerOpen] = createSignal(false);
  const [toolSearch, setToolSearch] = createSignal('');
  let addToolAnchor: HTMLElement | undefined;

  const availableTools = createMemo(() => {
    const existing = new Set(Object.keys(toolPolicies()));
    const needle = toolSearch().trim().toLowerCase();
    return USAGII_CANONICAL_TOOL_IDS.filter((toolId) => {
      if (existing.has(toolId)) return false;
      if (!needle) return true;
      const info = CANONICAL_TOOL_MAP.get(toolId);
      return (
        toolId.toLowerCase().includes(needle) ||
        (info?.desc.toLowerCase().includes(needle) ?? false)
      );
    });
  });

  // Hooks (add + edit in place; tracked by rule identity so resets, deletes, and failed reloads
  // never overwrite a different hook rule).
  const sameHookRule = (a: AgentHookRule, b: AgentHookRule): boolean =>
    a.event === b.event &&
    a.action === b.action &&
    a.timeoutMs === b.timeoutMs &&
    (a.matcher ?? '') === (b.matcher ?? '') &&
    (a.command ?? '') === (b.command ?? '');

  const findTargetHookIndex = (
    list: readonly AgentHookRule[],
    target: { readonly rule: AgentHookRule; readonly occurrence: number } | null,
  ): number => {
    if (!target) return -1;
    let seen = 0;
    let firstMatch = -1;
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      if (entry && sameHookRule(entry, target.rule)) {
        if (firstMatch < 0) firstMatch = i;
        if (seen === target.occurrence) return i;
        seen += 1;
      }
    }
    return firstMatch;
  };

  const hooks = (): readonly AgentHookRule[] => props.profile.hooks ?? [];
  const setHooks = (next: readonly AgentHookRule[]): boolean =>
    props.onPatch({ hooks: next.length > 0 ? [...next] : undefined });
  const [hookFormMode, setHookFormMode] = createSignal<'closed' | 'new' | 'edit'>('closed');
  const [editingHookTarget, setEditingHookTarget] = createSignal<{
    readonly rule: AgentHookRule;
    readonly occurrence: number;
  } | null>(null);
  const [hookEvent, setHookEvent] = createSignal<AgentHookEvent>('onFileMutated');
  const [hookAction, setHookAction] = createSignal<AgentHookAction>('command');
  const [hookMatcher, setHookMatcher] = createSignal('');
  const [hookCommand, setHookCommand] = createSignal('');
  const [hookTimeoutMs, setHookTimeoutMs] = createSignal(AGENT_HOOK_DEFAULT_TIMEOUT_MS);
  const [hookTimeoutSec, setHookTimeoutSec] = createSignal(AGENT_HOOK_DEFAULT_TIMEOUT_MS / 1000);
  const [hookTimeoutDirty, setHookTimeoutDirty] = createSignal(false);
  const canSaveHook = (): boolean => {
    const matcher = hookMatcher().trim();
    const command = hookCommand().trim();
    if (matcher.length > 256 || command.length > 512) return false;
    return hookAction() === 'block' || command !== '';
  };

  const resetHookForm = (): void => {
    setHookFormMode('closed');
    setEditingHookTarget(null);
    setHookMatcher('');
    setHookCommand('');
    setHookTimeoutMs(AGENT_HOOK_DEFAULT_TIMEOUT_MS);
    setHookTimeoutSec(AGENT_HOOK_DEFAULT_TIMEOUT_MS / 1000);
    setHookTimeoutDirty(false);
  };

  // Cancel open edit draft if the target rule disappears (e.g. Restore defaults or deleting the edited rule).
  createEffect(
    () => hookFormMode() === 'edit' && findTargetHookIndex(hooks(), editingHookTarget()) < 0,
    (targetGone) => {
      if (targetGone) resetHookForm();
    },
  );

  const openNewHookForm = (): void => {
    setHookFormMode('new');
    setEditingHookTarget(null);
    setHookEvent('onFileMutated');
    setHookAction('command');
    setHookMatcher('');
    setHookCommand('');
    setHookTimeoutMs(AGENT_HOOK_DEFAULT_TIMEOUT_MS);
    setHookTimeoutSec(AGENT_HOOK_DEFAULT_TIMEOUT_MS / 1000);
    setHookTimeoutDirty(false);
  };
  const openEditHookForm = (rule: AgentHookRule, idx: number): void => {
    const list = hooks();
    let occurrence = 0;
    for (let i = 0; i < idx; i += 1) {
      const prior = list[i];
      if (prior && sameHookRule(prior, rule)) occurrence += 1;
    }
    setEditingHookTarget({ rule, occurrence });
    setHookFormMode('edit');
    setHookEvent(rule.event);
    setHookAction(rule.action);
    setHookMatcher(rule.matcher ?? '');
    setHookCommand(rule.command ?? '');
    setHookTimeoutMs(rule.timeoutMs);
    setHookTimeoutSec(Math.max(1, Math.round(rule.timeoutMs / 1000)));
    setHookTimeoutDirty(false);
  };
  const saveHook = (): void => {
    if (!canSaveHook()) return;
    const matcher = hookMatcher().trim();
    const command = hookCommand().trim();
    const rule: AgentHookRule = {
      event: hookEvent(),
      action: hookAction(),
      timeoutMs: hookTimeoutDirty() ? hookTimeoutSec() * 1000 : hookTimeoutMs(),
      ...(matcher ? { matcher } : {}),
      ...(hookAction() !== 'block' && command ? { command } : {}),
    };
    let saved = false;
    if (hookFormMode() === 'edit') {
      const editIdx = findTargetHookIndex(hooks(), editingHookTarget());
      if (editIdx < 0) {
        resetHookForm();
        return;
      }
      const next = [...hooks()];
      next[editIdx] = rule;
      saved = setHooks(next);
    } else {
      saved = setHooks([...hooks(), rule]);
    }
    if (saved) resetHookForm();
  };

  const focusNameInput = (): void => {
    const el = document.getElementById(`subagent-profile-name-${id()}`) as HTMLInputElement | null;
    el?.focus();
    el?.select();
  };

  return (
    <div class="flex flex-col gap-5" data-subagent-role-editor={id()}>
      <PropertyIdentity
        iconInteractive
        icon={
          <button
            type="button"
            class="ura-role-tint ura-subagent-avatar-btn"
            data-role-color={activeColor()}
            aria-label={t('subagents.settings.appearance.trigger')}
            title={t('subagents.settings.appearance.trigger')}
            disabled={props.disabled}
            onClick={(event) => toggleAppearance(event.currentTarget, 'start')}
          >
            {renderSubagentGlyph(activeIcon(), 'stroke-icon w-5 h-5')}
          </button>
        }
        title={
          <span class="inline-flex items-center gap-2 min-w-0">
            <button
              type="button"
              class="ura-subagent-title-btn truncate"
              title={t('subagents.settings.about.nameLabel')}
              onClick={focusNameInput}
            >
              {props.profile.name}
            </button>
            <span class="ura-subagent-spawn-chip">/spawn:{props.profile.id}</span>
          </span>
        }
        meta={props.meta}
      />

      <GlassPopover
        open={appearanceOpen()}
        onClose={() => setAppearanceOpen(false)}
        anchorEl={() => appearanceAnchor}
        placement="down"
        align={appearanceAlign()}
        role="dialog"
        ariaLabel={t('subagents.settings.appearance.trigger')}
        class="ura-subagent-appearance-pop"
      >
        <div class="ura-subagent-appearance-body">
          <div class="flex flex-col gap-2">
            <span class="text-caption font-label text-fg-secondary">
              {t('subagents.settings.appearance.colorLabel')}
            </span>
            <fieldset
              class="ura-subagent-swatch-row border-0 p-0 m-0"
              aria-label={t('subagents.settings.appearance.colorLabel')}
            >
              <For each={SUBAGENT_COLOR_IDS}>
                {(colorId) => (
                  <button
                    type="button"
                    aria-label={colorId}
                    title={colorId}
                    aria-pressed={activeColor() === colorId ? 'true' : 'false'}
                    class="ura-role-tint ura-subagent-swatch"
                    data-role-color={colorId}
                    onClick={() => props.onPatch({ color: colorId })}
                  />
                )}
              </For>
            </fieldset>
          </div>
          <div class="flex flex-col gap-2">
            <span class="text-caption font-label text-fg-secondary">
              {t('subagents.settings.appearance.iconLabel')}
            </span>
            <fieldset
              class="ura-subagent-icon-grid border-0 p-0 m-0"
              aria-label={t('subagents.settings.appearance.iconLabel')}
            >
              <For each={SUBAGENT_ICON_IDS}>
                {(iconId) => (
                  <button
                    type="button"
                    aria-label={iconId}
                    aria-pressed={activeIcon() === iconId ? 'true' : 'false'}
                    class="ura-role-tint ura-subagent-icon-choice"
                    data-role-color={activeColor()}
                    onClick={() => props.onPatch({ icon: iconId })}
                  >
                    {renderSubagentGlyph(iconId, 'stroke-icon w-4 h-4')}
                  </button>
                )}
              </For>
            </fieldset>
          </div>
        </div>
      </GlassPopover>

      <PropertyGroup label={t('subagents.settings.role.statusHeading')}>
        <PropertyRow
          settingId={`subagents.profile.${id()}.enabled`}
          label={t('subagents.settings.role.enabled.label')}
          description={t('subagents.settings.role.enabled.description')}
        >
          <Switch
            id={`subagent-profile-enabled-${id()}`}
            ariaLabel={t('subagents.settings.role.enabled.label')}
            checked={isSubagentProfileEnabled(props.profile)}
            disabled={props.disabled}
            locale={props.locale}
            onChange={(checked) => {
              // Back on = drop the key (absent means enabled), so stored profiles stay minimal.
              props.onPatch({ enabled: checked ? undefined : false });
            }}
          />
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('subagents.settings.about.heading')}>
        <PropertyRow label={t('subagents.settings.about.nameLabel')} layout="stacked">
          <form
            onFocusIn={() => setNameEditing(true)}
            onFocusOut={() => {
              if (nameTimer !== undefined) {
                clearTimeout(nameTimer);
                nameTimer = undefined;
              }
              const draft = nameDraft();
              commitName(draft);
              setNameEditing(false);
            }}
            onSubmit={(event) => {
              event.preventDefault();
              if (nameTimer !== undefined) {
                clearTimeout(nameTimer);
                nameTimer = undefined;
              }
              commitName(nameDraft());
            }}
          >
            <Input
              id={`subagent-profile-name-${id()}`}
              label={t('subagents.settings.about.nameLabel')}
              hideLabel
              value={nameDraft()}
              disabled={props.disabled}
              locale={props.locale}
              onInput={(value) => {
                setNameDraft(value);
                if (nameTimer !== undefined) clearTimeout(nameTimer);
                nameTimer = setTimeout(() => {
                  nameTimer = undefined;
                  commitName(value);
                }, TEXT_COMMIT_DELAY_MS);
              }}
            />
          </form>
        </PropertyRow>
        <PropertyRow
          label={t('subagents.settings.about.descriptionLabel')}
          description={t('subagents.settings.about.descriptionHint')}
          layout="stacked"
        >
          <div
            class="ura-subagent-desc-textarea"
            onFocusIn={() => setDescEditing(true)}
            onFocusOut={() => {
              if (descTimer !== undefined) {
                clearTimeout(descTimer);
                descTimer = undefined;
              }
              const draft = descDraft();
              commitDesc(draft);
              setDescEditing(false);
            }}
          >
            <Textarea
              id={`subagent-profile-description-${id()}`}
              label={t('subagents.settings.about.descriptionLabel')}
              hideLabel
              value={descDraft()}
              placeholder={t('subagents.settings.about.descriptionPlaceholder')}
              maxLength={SUBAGENT_MAX_DESCRIPTION_CHARS}
              disabled={props.disabled}
              locale={props.locale}
              onInput={(value) => {
                const clipped = value.slice(0, SUBAGENT_MAX_DESCRIPTION_CHARS);
                setDescDraft(clipped);
                if (descTimer !== undefined) clearTimeout(descTimer);
                descTimer = setTimeout(() => {
                  descTimer = undefined;
                  commitDesc(clipped);
                }, TEXT_COMMIT_DELAY_MS);
              }}
            />
          </div>
        </PropertyRow>
        <PropertyRow
          label={t('subagents.settings.appearance.button')}
          description={t('subagents.settings.appearance.trigger')}
        >
          <button
            type="button"
            class="ura-subagent-appearance-field-btn"
            aria-haspopup="dialog"
            aria-expanded={appearanceOpen() && appearanceAlign() === 'end' ? 'true' : 'false'}
            aria-label={t('subagents.settings.appearance.button')}
            disabled={props.disabled}
            onClick={(event) => toggleAppearance(event.currentTarget, 'end')}
          >
            <span
              class="ura-role-tint ura-subagent-appearance-preview-tile"
              data-role-color={activeColor()}
              aria-hidden="true"
            >
              {renderSubagentGlyph(activeIcon(), 'stroke-icon w-3.5 h-3.5')}
            </span>
            <span class="ura-subagent-appearance-color-name">{activeColor()}</span>
            <ChevronDown
              class="ura-cmp-field-chevron stroke-icon"
              data-open={appearanceOpen() && appearanceAlign() === 'end' ? 'true' : 'false'}
              aria-hidden="true"
            />
          </button>
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('subagents.settings.model.heading')}>
        <PropertyRow
          label={t('subagents.settings.model.inheritLabel')}
          description={t('subagents.settings.model.inheritDescription')}
        >
          <Switch
            id={`subagent-profile-inherit-${id()}`}
            ariaLabel={t('subagents.settings.model.inheritLabel')}
            checked={isInheriting()}
            disabled={props.disabled}
            locale={props.locale}
            onChange={handleInheritToggle}
          />
        </PropertyRow>

        <PropertyRow
          label={t('subagents.settings.model.label')}
          description={
            isInheriting()
              ? t('subagents.settings.model.inheritedHint')
              : t('subagents.settings.model.description')
          }
          info={t('subagents.settings.model.info')}
          disabled={isInheriting()}
        >
          <div data-subagent-model-picker={id()}>
            <SubagentModelField
              surface="field"
              harnessId={
                isInheriting()
                  ? (lastPinnedModel()?.harnessId ?? SUBAGENT_INHERIT_HARNESS_ID)
                  : props.profile.harnessId
              }
              providerId={
                isInheriting()
                  ? (lastPinnedModel()?.providerId ?? 'default')
                  : props.profile.providerId
              }
              modelId={
                isInheriting()
                  ? (lastPinnedModel()?.modelId ?? SUBAGENT_HARNESS_DEFAULT_MODEL_ID)
                  : props.profile.modelId
              }
              effort={props.profile.reasoningEffort}
              harnesses={props.harnesses}
              harnessPicker={props.harnessPicker}
              registry={props.registry}
              providers={props.providers}
              disabled={props.disabled || isInheriting()}
              t={t}
              onToggleFavorite={props.onToggleFavorite}
              onAddProvider={props.onAddProvider}
              onOpenHarnesses={props.onOpenHarnesses}
              onChange={(next) => {
                setLastPinnedModel(next);
                props.onPatch(next);
              }}
              onEffortChange={(reasoningEffort) => props.onPatch({ reasoningEffort })}
            />
          </div>
        </PropertyRow>

        <PropertyRow
          label={
            <span class="inline-flex items-center gap-2">
              <span>{t('subagents.settings.fallbacks.label')}</span>
              <Badge tone={fallbacks().length >= SUBAGENT_MAX_FALLBACK_MODELS ? 'info' : 'neutral'}>
                <span class="tabular-nums">
                  {`${String(fallbacks().length)} / ${String(SUBAGENT_MAX_FALLBACK_MODELS)}`}
                </span>
              </Badge>
            </span>
          }
          description={t('subagents.settings.fallbacks.description')}
          layout="stacked"
        >
          <div class="flex flex-col gap-2 w-full" data-subagent-fallbacks={id()}>
            <Show when={fallbackSlotIds().length > 0}>
              <ReorderList<string>
                items={fallbackSlotIds()}
                getId={(slotId) => slotId}
                showMoveButtons={false}
                disabled={props.disabled}
                itemClass="ura-subagent-fallback-row"
                ariaLabel={t('subagents.settings.fallbacks.label')}
                dragHandleLabel={(_slotId, index) =>
                  t('subagents.settings.fallbacks.reorder', { index: String(index + 1) })
                }
                moveUpLabel={(_slotId, index) =>
                  t('subagents.settings.fallbacks.moveUp', { index: String(index + 1) })
                }
                moveDownLabel={(_slotId, index) =>
                  t('subagents.settings.fallbacks.moveDown', { index: String(index + 1) })
                }
                onReorder={(nextIds) => {
                  const prevIds = fallbackSlotIds();
                  const currentList = fallbacks();
                  const byId = new Map<string, SubagentModelRef>();
                  for (let i = 0; i < prevIds.length; i += 1) {
                    const slotId = prevIds[i];
                    const ref = currentList[i];
                    if (slotId && ref) byId.set(slotId, ref);
                  }
                  const reordered = nextIds
                    .map((key) => byId.get(key))
                    .filter((ref): ref is SubagentModelRef => ref !== undefined);
                  setFallbackSlotIds(nextIds);
                  setFallbacks(reordered);
                }}
                renderItem={(_slotId, ctx) => {
                  const currentRef = (): SubagentModelRef | undefined => fallbacks()[ctx.index()];
                  return (
                    <div class="flex items-center w-full h-full min-w-0">
                      <span class="ura-subagent-fallback-step">{ctx.index() + 1}</span>
                      <div class="flex-1 min-w-0 h-full">
                        <SubagentModelField
                          surface="row"
                          harnessId={currentRef()?.harnessId ?? SUBAGENT_INHERIT_HARNESS_ID}
                          providerId={currentRef()?.providerId ?? 'default'}
                          modelId={currentRef()?.modelId ?? SUBAGENT_HARNESS_DEFAULT_MODEL_ID}
                          effort={currentRef()?.reasoningEffort ?? 'default'}
                          harnesses={props.harnesses}
                          harnessPicker={props.harnessPicker}
                          registry={props.registry}
                          providers={props.providers}
                          disabled={props.disabled}
                          t={t}
                          onToggleFavorite={props.onToggleFavorite}
                          onAddProvider={props.onAddProvider}
                          onOpenHarnesses={props.onOpenHarnesses}
                          onChange={(next) => {
                            const idx = ctx.index();
                            const list = [...fallbacks()];
                            const existing = list[idx];
                            if (!existing) return;
                            list[idx] = {
                              ...next,
                              ...(existing.reasoningEffort
                                ? { reasoningEffort: existing.reasoningEffort }
                                : {}),
                            };
                            setFallbacks(list);
                          }}
                          onEffortChange={(reasoningEffort) => {
                            const idx = ctx.index();
                            const list = [...fallbacks()];
                            const existing = list[idx];
                            if (!existing) return;
                            list[idx] = {
                              ...existing,
                              reasoningEffort,
                            };
                            setFallbacks(list);
                          }}
                        />
                      </div>
                    </div>
                  );
                }}
                trailing={(_slotId, ctx) => (
                  <IconButton
                    variant="ghost"
                    size="sm"
                    ariaLabel={t('subagents.settings.fallbacks.remove')}
                    icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                    disabled={props.disabled}
                    onClick={() => {
                      const idx = ctx.index();
                      setFallbackSlotIds((prev) => prev.filter((_, i) => i !== idx));
                      setFallbacks(fallbacks().filter((_, i) => i !== idx));
                    }}
                  />
                )}
              />
            </Show>
            <DashedAddButton
              bare
              label={t('subagents.settings.fallbacks.add')}
              empty={fallbacks().length === 0}
              emptyTitle={t('subagents.settings.fallbacks.add')}
              emptyDescription={t('subagents.settings.fallbacks.description')}
              hidden={fallbacks().length >= SUBAGENT_MAX_FALLBACK_MODELS}
              disabled={props.disabled}
              onClick={addFallback}
            />
          </div>
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('subagents.settings.behavior.heading')}>
        <PropertyRow
          label={t('subagents.settings.maxSteps.label')}
          description={t('subagents.settings.maxSteps.description')}
        >
          <NumberStepper
            id={`subagent-profile-max-turns-${id()}`}
            ariaLabel={t('subagents.settings.maxSteps.label')}
            value={props.profile.maxTurns}
            min={1}
            max={100}
            step={1}
            disabled={props.disabled}
            locale={props.locale}
            onChange={(maxTurns) => props.onPatch({ maxTurns })}
          />
        </PropertyRow>
        <PropertyRow label={t('subagents.settings.workspace.label')}>
          <Select
            id={`subagent-profile-workspace-${id()}`}
            label={t('subagents.settings.workspace.label')}
            hideLabel
            value={props.profile.workspaceMode}
            options={workspaceOptions()}
            disabled={props.disabled}
            locale={props.locale}
            onChange={(mode) =>
              props.onPatch({ workspaceMode: mode as SubagentProfile['workspaceMode'] })
            }
          />
        </PropertyRow>
        <PropertyRow
          label={t('subagents.settings.instructions.label')}
          description={t('subagents.settings.instructions.description')}
          layout="stacked"
        >
          <div
            onFocusIn={() => setInstEditing(true)}
            onFocusOut={() => {
              if (instructionsTimer !== undefined) {
                clearTimeout(instructionsTimer);
                instructionsTimer = undefined;
              }
              const draft = instructionsDraft();
              commitInstructions(draft);
              setInstEditing(false);
            }}
          >
            <Textarea
              id={`subagent-profile-instructions-${id()}`}
              label={t('subagents.settings.instructions.label')}
              hideLabel
              mono
              value={instructionsDraft()}
              placeholder={t('subagents.settings.instructions.placeholder')}
              maxLength={SUBAGENT_MAX_INSTRUCTIONS_CHARS}
              disabled={props.disabled}
              locale={props.locale}
              onInput={(value) => {
                setInstructionsDraft(value);
                if (instructionsTimer !== undefined) clearTimeout(instructionsTimer);
                instructionsTimer = setTimeout(() => {
                  instructionsTimer = undefined;
                  commitInstructions(value);
                }, TEXT_COMMIT_DELAY_MS);
              }}
            />
          </div>
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup
        label={t('subagents.settings.tools.groupHeading')}
        info={t('subagents.settings.tools.inheritFootnote')}
      >
        <div data-subagent-tools={id()}>
          <For each={toolPolicyNames()}>
            {(toolName) => {
              const policy = (): SubagentToolPolicy => toolPolicies()[toolName] ?? 'allow';
              const info = CANONICAL_TOOL_MAP.get(toolName);
              const blockedByReadOnly = () =>
                props.profile.workspaceMode === 'read_only' &&
                MUTATING_TOOLS.has(toolName) &&
                policy() !== 'deny';
              return (
                <PropertyRow
                  label={
                    <span class="inline-flex items-center gap-2 min-w-0">
                      <span
                        class="ura-subagent-tool-dot"
                        data-policy={policy()}
                        aria-hidden="true"
                      />
                      <span class="font-code text-code">{toolName}</span>
                      <Show when={blockedByReadOnly()}>
                        <Badge tone="warning">
                          {t('subagents.settings.tools.readOnlyBlocked')}
                        </Badge>
                      </Show>
                    </span>
                  }
                  description={info?.desc ?? t('subagents.settings.tools.customDesc')}
                >
                  <div class="inline-flex items-center gap-2">
                    <SegmentedControl<SubagentToolPolicy>
                      ariaLabel={`${toolName} ${t('subagents.settings.tools.policyLabel')}`}
                      compact
                      value={policy()}
                      disabled={props.disabled}
                      options={[
                        { value: 'inherit', label: t('subagents.settings.tools.policy.inherit') },
                        { value: 'allow', label: t('subagents.settings.tools.policy.allow') },
                        { value: 'ask', label: t('subagents.settings.tools.policy.ask') },
                        { value: 'deny', label: t('subagents.settings.tools.policy.deny') },
                      ]}
                      onChange={(next) => setToolPolicy(toolName, next)}
                    />
                    <IconButton
                      variant="ghost"
                      size="sm"
                      ariaLabel={t('subagents.settings.tools.remove', { tool: toolName })}
                      icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                      disabled={props.disabled}
                      onClick={() => removeToolPolicy(toolName)}
                    />
                  </div>
                </PropertyRow>
              );
            }}
          </For>
          <DashedAddButton
            ref={(el) => (addToolAnchor = el)}
            label={t('subagents.settings.tools.addRule')}
            empty={toolPolicyNames().length === 0}
            emptyTitle={t('subagents.settings.tools.allInherit')}
            emptyDescription={t('subagents.settings.tools.inheritFootnote')}
            hidden={toolPolicyNames().length >= 128}
            disabled={props.disabled}
            onClick={() => {
              setToolSearch('');
              setToolPickerOpen((prev) => !prev);
            }}
          />
        </div>

        <GlassPopover
          open={toolPickerOpen()}
          onClose={() => setToolPickerOpen(false)}
          anchorEl={() => addToolAnchor}
          placement="up"
          align="start"
          role="dialog"
          ariaLabel={t('subagents.settings.tools.addRule')}
          class="ura-subagent-tool-pop"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              addToolRule(toolSearch());
            }}
          >
            <Input
              type="search"
              label={t('subagents.settings.tools.placeholder')}
              hideLabel
              value={toolSearch()}
              placeholder={t('subagents.settings.tools.placeholder')}
              clearable
              locale={props.locale}
              onInput={setToolSearch}
            />
          </form>
          <div class="ura-subagent-tool-pop-list">
            <Show
              when={
                toolSearch().trim().length > 0 &&
                !Object.hasOwn(toolPolicies(), toolSearch().trim()) &&
                !CANONICAL_TOOL_MAP.has(toolSearch().trim())
              }
            >
              <button
                type="button"
                class="ura-subagent-tool-pop-item"
                onClick={() => addToolRule(toolSearch())}
              >
                <span class="font-code text-code">{toolSearch().trim()}</span>
                <span class="text-caption text-accent-fg font-label">
                  {t('subagents.settings.tools.add')}
                </span>
              </button>
            </Show>
            <For each={availableTools()}>
              {(toolId) => {
                const info = CANONICAL_TOOL_MAP.get(toolId);
                return (
                  <button
                    type="button"
                    class="ura-subagent-tool-pop-item"
                    onClick={() => addToolRule(toolId)}
                  >
                    <span class="flex flex-col min-w-0">
                      <span class="font-code text-code">{toolId}</span>
                      <Show when={info}>
                        {(meta) => (
                          <span class="text-caption text-fg-muted truncate">{meta().desc}</span>
                        )}
                      </Show>
                    </span>
                    <Plus
                      class="stroke-icon w-3.5 h-3.5 text-fg-muted shrink-0"
                      aria-hidden="true"
                    />
                  </button>
                );
              }}
            </For>
          </div>
        </GlassPopover>
      </PropertyGroup>

      <PropertyGroup label={t('subagents.settings.hooks.heading')}>
        <For each={hooks()}>
          {(hook, index) => (
            <PropertyRow
              leading={<span class="ura-subagent-hook-step">{index() + 1}</span>}
              label={
                <span class="inline-flex flex-wrap items-center gap-2">
                  <span>{t(eventKey(hook.event))}</span>
                  <Show when={hook.matcher || hook.event !== 'onTurnCompleted'}>
                    <span class="ura-subagent-hook-glob">
                      {hook.matcher ?? t('subagents.settings.hooks.anyMatch')}
                    </span>
                  </Show>
                  <Badge tone={hook.action === 'block' ? 'warning' : 'neutral'}>
                    {t(actionKey(hook.action))}
                  </Badge>
                </span>
              }
              description={
                hook.command ? (
                  <span class="font-code text-code">
                    {`$ ${hook.command} · ${String(Math.round(hook.timeoutMs / 1000))}s`}
                  </span>
                ) : undefined
              }
            >
              <div class="inline-flex items-center gap-1">
                <IconButton
                  variant="ghost"
                  size="sm"
                  ariaLabel={t('subagents.settings.hooks.edit')}
                  icon={<Pencil class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                  disabled={props.disabled}
                  onClick={() => openEditHookForm(hook, index())}
                />
                <IconButton
                  variant="ghost"
                  size="sm"
                  ariaLabel={t('subagents.settings.hooks.remove')}
                  icon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
                  disabled={props.disabled}
                  onClick={() => {
                    const removedIdx = index();
                    setHooks(hooks().filter((_, i) => i !== removedIdx));
                  }}
                />
              </div>
            </PropertyRow>
          )}
        </For>

        <DashedAddButton
          label={t('subagents.settings.hooks.add')}
          empty={hooks().length === 0}
          emptyTitle={t('subagents.settings.hooks.empty')}
          emptyDescription={t('subagents.settings.hooks.footnote')}
          hidden={hookFormMode() !== 'closed' || hooks().length >= AGENT_HOOK_MAX_RULES}
          disabled={props.disabled}
          onClick={openNewHookForm}
        />

        <Show when={hookFormMode() !== 'closed'}>
          <div
            class="ura-subagent-hook-composer"
            data-subagent-hook-form={id()}
            data-has-items={hooks().length > 0 ? 'true' : 'false'}
          >
            <div class="ura-subagent-hook-top-grid">
              <Select
                id={`subagent-hook-event-${id()}`}
                label={t('subagents.settings.hooks.eventLabel')}
                value={hookEvent()}
                options={HOOK_EVENTS.map((event) => ({
                  value: event,
                  label: t(eventKey(event)),
                }))}
                locale={props.locale}
                onChange={(event) => setHookEvent(event as AgentHookEvent)}
              />
              <div class="ura-subagent-hook-field">
                <span class="ura-subagent-hook-field-label">
                  {t('subagents.settings.hooks.actionLabel')}
                </span>
                <SegmentedControl<AgentHookAction>
                  ariaLabel={t('subagents.settings.hooks.actionLabel')}
                  value={hookAction()}
                  options={[
                    { value: 'command', label: t(actionKey('command')) },
                    { value: 'auto-fix', label: t(actionKey('auto-fix')) },
                    { value: 'block', label: t(actionKey('block')) },
                  ]}
                  onChange={setHookAction}
                />
              </div>
            </div>
            <Input
              id={`subagent-hook-matcher-${id()}`}
              label={t('subagents.settings.hooks.matcherLabel')}
              value={hookMatcher()}
              placeholder={t('subagents.settings.hooks.matcherPlaceholder')}
              spellcheck={false}
              autocomplete="off"
              locale={props.locale}
              onInput={setHookMatcher}
            />
            <Show when={hookAction() !== 'block'}>
              <div class="ura-subagent-hook-cmd-row">
                <div class="min-w-0 flex-1">
                  <Input
                    id={`subagent-hook-command-${id()}`}
                    label={t('subagents.settings.hooks.commandLabel')}
                    value={hookCommand()}
                    spellcheck={false}
                    autocomplete="off"
                    required
                    locale={props.locale}
                    onInput={setHookCommand}
                  />
                </div>
                <div class="ura-subagent-hook-field">
                  <span class="ura-subagent-hook-field-label">
                    {t('subagents.settings.hooks.timeoutLabel')}
                  </span>
                  <NumberStepper
                    id={`subagent-hook-timeout-${id()}`}
                    ariaLabel={t('subagents.settings.hooks.timeoutLabel')}
                    value={hookTimeoutSec()}
                    min={1}
                    max={600}
                    step={5}
                    unit="s"
                    locale={props.locale}
                    onChange={(sec) => {
                      setHookTimeoutSec(sec);
                      setHookTimeoutDirty(true);
                    }}
                  />
                </div>
              </div>
            </Show>
            <div class="ura-subagent-hook-footer">
              <span class="text-caption text-fg-muted">
                {t('subagents.settings.hooks.footnote')}
              </span>
              <div class="flex items-center gap-2 shrink-0">
                <PillButton variant="secondary" size="sm" onClick={resetHookForm}>
                  {t('subagents.settings.hooks.cancel')}
                </PillButton>
                <PillButton
                  variant="primary"
                  size="sm"
                  disabled={props.disabled || !canSaveHook()}
                  onClick={saveHook}
                >
                  {t('subagents.settings.hooks.save')}
                </PillButton>
              </div>
            </div>
          </div>
        </Show>
      </PropertyGroup>

      <PropertyGroup
        label={
          props.canDelete
            ? t('subagents.settings.role.dangerHeading')
            : t('subagents.settings.role.defaultsHeading')
        }
      >
        <Show
          when={props.canDelete}
          fallback={
            <PropertyRow
              label={t('subagents.settings.role.resetLabel')}
              description={t('subagents.settings.role.resetDescription')}
            >
              <HoldToConfirmButton
                variant="secondary"
                label={t('subagents.settings.role.holdToReset')}
                holdingLabel={t('subagents.settings.role.keepHolding')}
                confirmedLabel={t('subagents.settings.role.resetDone')}
                icon={<RotateCcw class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                resetAfterMs={1200}
                disabled={props.disabled}
                onConfirm={() => props.onReset()}
              />
            </PropertyRow>
          }
        >
          <PropertyRow
            label={t('subagents.settings.role.deleteLabel')}
            description={t('subagents.settings.role.deleteDescription')}
          >
            <HoldToConfirmButton
              variant="destructive"
              label={t('subagents.settings.role.holdToDelete')}
              holdingLabel={t('subagents.settings.role.keepHolding')}
              confirmedLabel={t('subagents.settings.role.deleted')}
              icon={<Trash2 class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              disabled={props.disabled}
              onConfirm={() => {
                deleted = true;
                props.onDelete();
              }}
            />
          </PropertyRow>
        </Show>
      </PropertyGroup>
    </div>
  );
}
