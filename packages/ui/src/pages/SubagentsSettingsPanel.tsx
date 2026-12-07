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
  SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
  SUBAGENT_INHERIT_HARNESS_ID,
  SUBAGENT_MAX_DESCRIPTION_CHARS,
  SUBAGENT_MAX_FALLBACK_MODELS,
  SUBAGENT_MAX_INSTRUCTIONS_CHARS,
  SUBAGENT_MAX_SWARM_CONCURRENCY,
  SUBAGENT_MIN_SWARM_CONCURRENCY,
  type SubagentModelRef,
  type SubagentProfile,
} from '@usagii/shared';
import { createMemo, createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js';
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
import {
  type CatalogModel,
  catalogWithHarnessDefault,
  type HarnessTab,
  harnessTabs,
} from '../lib/model-catalog';
import {
  isBuiltInSubagentProfileId,
  type SubagentSettingsError,
  type SubagentSettingsSaveResult,
  type SubagentSettingsStore,
} from '../lib/subagent-settings';
import { IconButton } from '../primitives/controls/IconButton';
import { NumberStepper } from '../primitives/controls/NumberStepper';
import { PillButton } from '../primitives/controls/PillButton';
import { TagChipInput } from '../primitives/controls/TagChipInput';
import { PropertyGroup, PropertyIdentity, PropertyRow } from '../primitives/form';
import {
  Bot,
  Code,
  Compass,
  GitPullRequest,
  ListChecks,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
  X,
} from '../primitives/icon';
import { ListDetailHost, type ListDetailItem } from '../primitives/list-detail';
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
  /** Legacy/lightweight harness label list; used when `harnesses` is omitted. */
  readonly availableHarnesses?: readonly { readonly id: string; readonly label: string }[];
  /** Registered models (`ProviderSession.models()`), shared with the composer model picker. */
  readonly registry?: readonly ModelRouteRecord[];
  /** Configured providers (`ProviderSession.providers()`), shared with the composer model picker. */
  readonly providers?: readonly ProviderRecord[];
  readonly onToggleFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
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

const HOOK_EVENTS: readonly AgentHookEvent[] = [
  'onBeforeToolCall',
  'onFileMutated',
  'onTurnCompleted',
];
const HOOK_ACTIONS: readonly AgentHookAction[] = ['block', 'command', 'auto-fix'];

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

function roleIcon(roleKind: SubagentProfile['roleKind'], id: string): JSX.Element {
  const key = roleKind ?? id;
  if (key === 'explore') return <Compass class="stroke-icon" aria-hidden="true" />;
  if (key === 'implement') return <Code class="stroke-icon" aria-hidden="true" />;
  if (key === 'review') return <GitPullRequest class="stroke-icon" aria-hidden="true" />;
  if (key === 'verify') return <ListChecks class="stroke-icon" aria-hidden="true" />;
  return <Bot class="stroke-icon" aria-hidden="true" />;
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
    harnessId: SUBAGENT_INHERIT_HARNESS_ID,
    providerId: 'default',
    modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
    reasoningEffort: 'default',
    workspaceMode: 'read_only',
    allowedTools: ['read_file', 'grep_search', 'list_files'],
    maxTurns: 10,
  };
}

/**
 * Settings → Subagents panel.
 * Composes strictly from `<ListDetailHost />`, `<PropertyIdentity />`, `<PropertyGroup />`,
 * `<PropertyRow />`, `<ModelEffortCapsule />`, `<ReorderList />`, `<TagChipInput />`, `<Textarea />`,
 * `<Switch />`, `<NumberStepper />`, `<PillButton />`, `<IconButton />`, `<Select />`, `<Input />`,
 * `<Badge />` and the shared status/error notes on Warm Usagi semantic tokens.
 * - Left list (`VerticalTabList variant="index"`): **General › Overview** (Enable Subagents,
 *   Max Parallel Workers, Sync Repo Agents) followed by **Roles** + a **New subagent** action row.
 * - Right detail: Overview or the selected role's full editor (About: Name & Description; Model:
 *   composer model/effort capsule + reorderable Fallback models; Behavior: Max steps, Workspace,
 *   Instructions; Tools: TagChipInput; Hooks).
 * - Setting ids: `subagents.enabled`, `subagents.maxConcurrency`.
 */
export function SubagentsSettingsPanel(props: SubagentsSettingsPanelProps): JSX.Element {
  const t: TranslateFn = (key, params) => translate(props.locale, key, params);
  const settings = () => props.store.settings();

  /** Harness list for the model picker: prefers full `HarnessSummary[]`, falls back to defaults. */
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
  /** Enable is editable once saved settings are loaded; everything else also needs Enable on. */
  const dependentDisabled = (): boolean => !hydrated() || !settings().enableSubagents;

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

  onMount(() => {
    if (!props.store.hydrated()) void props.store.syncFromEngine();
  });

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
      ...settings().profiles.map(
        (profile): ListDetailItem => ({
          id: profile.id,
          label: profile.name,
          icon: () => roleIcon(profile.roleKind, profile.id),
          detail: !isSubagentProfileEnabled(profile)
            ? t('subagents.settings.overview.off')
            : profile.sourcePath
              ? t('subagents.settings.role.repoTag')
              : undefined,
          group: rolesGroup,
        }),
      ),
    ];
    return items;
  });

  const handleAddSubagent = (): void => {
    if (dependentDisabled() || settings().profiles.length >= MAX_PROFILES) return;
    const created = nextCustomProfile(settings().profiles, t);
    const result = props.store.addProfile(created);
    track(result);
    if (result === 'saved') setPickedId(created.id);
  };

  const handleDeleteSubagent = (profileId: string): void => {
    if (dependentDisabled() || isBuiltInSubagentProfileId(profileId)) return;
    const result = props.store.removeProfile(profileId);
    track(result);
    if (result === 'saved' && pickedId() === profileId) setPickedId(OVERVIEW_ID);
  };

  const roleMeta = (profile: SubagentProfile): string => {
    const modelText =
      isSubagentInheritHarnessId(profile.harnessId) ||
      profile.modelId === SUBAGENT_HARNESS_DEFAULT_MODEL_ID
        ? t('subagents.settings.model.placeholder')
        : profile.modelId;
    const parts = [
      harnessLabel(profile.harnessId),
      modelText,
      workspaceLabel(profile.workspaceMode),
    ];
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
            disabled={dependentDisabled()}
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
              <span ref={(el) => (syncButton = el)} class="inline-flex">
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
        listLabel={t('subagents.settings.rolesHeading')}
        backLabel={t('subagents.settings.rolesHeading')}
        addAction={{
          label: t('subagents.settings.role.add'),
          disabled: dependentDisabled() || settings().profiles.length >= MAX_PROFILES,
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
                  disabled={dependentDisabled()}
                  canDelete={!isBuiltInSubagentProfileId(profile().id)}
                  harnesses={harnessSummaries()}
                  registry={props.registry ?? []}
                  providers={props.providers ?? []}
                  onToggleFavorite={props.onToggleFavorite}
                  onAddProvider={props.onAddProvider}
                  onPatch={(patch) => track(props.store.updateProfile(profile().id, patch))}
                  onDelete={() => handleDeleteSubagent(profile().id)}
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
  readonly harnesses: readonly SubagentHarnessInfo[];
  readonly registry: readonly ModelRouteRecord[];
  readonly providers: readonly ProviderRecord[];
  readonly disabled?: boolean;
  readonly t: TranslateFn;
  readonly onToggleFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onChange: (next: {
    readonly harnessId: string;
    readonly providerId: string;
    readonly modelId: string;
  }) => void;
  readonly onEffortChange?: (effort: SubagentProfile['reasoningEffort']) => void;
}

/** Reuses the composer's `<ModelEffortCapsule />` + `catalogWithHarnessDefault` for a subagent model. */
function SubagentModelField(props: SubagentModelFieldProps): JSX.Element {
  const t = props.t;
  const currentTabId = (): string => normalizeSubagentHarnessId(props.harnessId);
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);
  const [browsedTabId, setBrowsedTabId] = createSignal(currentTabId());

  const tabs = createMemo<readonly HarnessTab[]>(() => {
    const acp = harnessTabs(props.harnesses).filter((tab) => tab.route === 'acp');
    const inheritTab: HarnessTab = {
      id: SUBAGENT_INHERIT_HARNESS_ID,
      name: t('subagents.settings.harness.inherit'),
      route: 'acp',
      harnessId: SUBAGENT_INHERIT_HARNESS_ID,
      available: true,
    };
    const list = [inheritTab, ...acp];
    const current = currentTabId();
    if (!list.some((tab) => tab.id === current)) {
      list.push({ id: current, name: current, route: 'acp', harnessId: current, available: true });
    }
    return list;
  });

  const activeTabId = (): string =>
    tabs().some((tab) => tab.id === browsedTabId()) ? browsedTabId() : currentTabId();

  const tabById = (id: string): HarnessTab | undefined => tabs().find((tab) => tab.id === id);

  const catalogFor = (tab: HarnessTab | undefined): CatalogModel[] => {
    if (!tab) return [];
    if (isSubagentInheritHarnessId(tab.id)) {
      return [
        {
          modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
          displayName: t('subagents.settings.harness.inherit'),
          provider: t('subagents.settings.harness.inherit'),
          favorite: false,
          default: true,
          reasoningEffort: 'unknown',
        },
      ];
    }
    return catalogWithHarnessDefault({
      tab,
      harnesses: props.harnesses,
      models: props.registry,
      providers: props.providers,
      defaultModelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
      defaultLabel: t('subagents.settings.model.placeholder'),
    });
  };

  const currentCatalog = createMemo(() => catalogFor(tabById(currentTabId())));
  const pickerModels = createMemo(() => {
    const tab = tabById(activeTabId());
    if (!tab?.available) return [];
    return tab.id === currentTabId() ? currentCatalog() : catalogFor(tab);
  });

  const pickerHarnesses = createMemo<readonly PickerHarness[]>(() =>
    tabs().map((tab) => ({
      id: tab.id,
      name: tab.name,
      icon: <HarnessIcon id={tab.id} />,
      inUse: tab.id === currentTabId(),
      ...(tab.available ? {} : { unavailable: t('chat.composer.harnessUnavailable') }),
    })),
  );

  const displayName = (): string => {
    const id = currentTabId();
    if (isSubagentInheritHarnessId(id)) return t('subagents.settings.harness.inherit');
    const match = currentCatalog().find((model) => model.modelId === props.modelId);
    if (match) return match.displayName;
    if (props.modelId === SUBAGENT_HARNESS_DEFAULT_MODEL_ID) {
      return `${tabById(id)?.name ?? id} · ${t('subagents.settings.model.placeholder')}`;
    }
    return props.modelId;
  };

  const effortDisabled = (): boolean => {
    if (!props.onEffortChange) return true;
    const match = currentCatalog().find((model) => model.modelId === props.modelId);
    return match?.reasoningEffort === 'unsupported';
  };

  return (
    <ModelEffortCapsule
      surface="field"
      effortShortcut={false}
      disabled={props.disabled}
      harnesses={pickerHarnesses()}
      activeHarnessId={activeTabId()}
      onSelectTab={setBrowsedTabId}
      models={pickerModels()}
      selectedModelId={activeTabId() === currentTabId() ? props.modelId : undefined}
      selectedProviderId={
        activeTabId() === currentTabId() &&
        props.providerId !== currentTabId() &&
        props.providerId !== 'default'
          ? props.providerId
          : undefined
      }
      onSelectModel={(tabId, modelId, providerId) => {
        if (isSubagentInheritHarnessId(tabId)) {
          props.onChange({
            harnessId: SUBAGENT_INHERIT_HARNESS_ID,
            providerId: 'default',
            modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
          });
          return;
        }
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
      modelName={displayName()}
      effort={effortIndexOf(props.effort ?? 'default')}
      onEffortChange={(index) => props.onEffortChange?.(effortIdAt(index))}
      effortDisabled={effortDisabled()}
      pickerOpen={pickerOpen()}
      effortOpen={effortOpen()}
      setPickerOpen={(open) => {
        if (open) setBrowsedTabId(currentTabId());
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
  readonly registry: readonly ModelRouteRecord[];
  readonly providers: readonly ProviderRecord[];
  readonly onToggleFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onPatch: (patch: ProfilePatch) => void;
  readonly onDelete: () => void;
}

/** Role detail (right side of the split): identity, status, about, model + fallbacks, behavior, tools, hooks. */
function SubagentRoleEditor(props: SubagentRoleEditorProps): JSX.Element {
  const t = props.t;
  const id = () => props.profile.id;

  // Debounced text drafts so typing never triggers a SQLite write per keystroke.
  const [nameDraft, setNameDraft] = createSignal(props.profile.name);
  const [descDraft, setDescDraft] = createSignal(props.profile.role);
  const [instructionsDraft, setInstructionsDraft] = createSignal(props.profile.instructions ?? '');

  let nameTimer: ReturnType<typeof setTimeout> | undefined;
  let descTimer: ReturnType<typeof setTimeout> | undefined;
  let instructionsTimer: ReturnType<typeof setTimeout> | undefined;

  const commitName = (raw: string): void => {
    const next = raw.trim();
    if (next.length > 0 && next !== props.profile.name) props.onPatch({ name: next });
  };
  const commitDesc = (raw: string): void => {
    const next = raw.trim().slice(0, SUBAGENT_MAX_DESCRIPTION_CHARS);
    if (next.length > 0 && next !== props.profile.role) props.onPatch({ role: next });
  };
  const commitInstructions = (raw: string): void => {
    const trimmed = raw.trim();
    const next = trimmed.length > 0 ? raw.slice(0, SUBAGENT_MAX_INSTRUCTIONS_CHARS) : undefined;
    if (next !== props.profile.instructions) props.onPatch({ instructions: next });
  };

  onCleanup(() => {
    if (nameTimer !== undefined) {
      clearTimeout(nameTimer);
      commitName(nameDraft());
    }
    if (descTimer !== undefined) {
      clearTimeout(descTimer);
      commitDesc(descDraft());
    }
    if (instructionsTimer !== undefined) {
      clearTimeout(instructionsTimer);
      commitInstructions(instructionsDraft());
    }
  });

  const workspaceOptions = (): SelectOption[] => [
    { value: 'read_only', label: t('subagents.settings.workspace.readOnly') },
    { value: 'worktree', label: t('subagents.settings.workspace.worktree') },
    { value: 'inherit', label: t('subagents.settings.workspace.inherit') },
  ];

  // Fallbacks: keyed by a stable per-entry id so ReorderList tracks rows across edits.
  const fallbacks = (): readonly SubagentModelRef[] => props.profile.fallbackModels ?? [];
  const fallbackItems = createMemo(() =>
    fallbacks().map((ref, index) => ({
      id: `${String(index)}:${ref.harnessId}:${ref.modelId}`,
      ref,
      index,
    })),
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
    const candidate =
      props.harnesses.find((h) => h.availability === 'available' && !usedHarnesses.has(h.harnessId))
        ?.harnessId ??
      props.harnesses[0]?.harnessId ??
      SUBAGENT_INHERIT_HARNESS_ID;
    setFallbacks([
      ...current,
      {
        harnessId: candidate,
        providerId: isSubagentInheritHarnessId(candidate) ? 'default' : candidate,
        modelId: SUBAGENT_HARNESS_DEFAULT_MODEL_ID,
      },
    ]);
  };

  // Hooks.
  const hooks = (): readonly AgentHookRule[] => props.profile.hooks ?? [];
  const setHooks = (next: readonly AgentHookRule[]): void => {
    props.onPatch({ hooks: next.length > 0 ? [...next] : undefined });
  };
  const [addingHook, setAddingHook] = createSignal(false);
  const [hookEvent, setHookEvent] = createSignal<AgentHookEvent>('onFileMutated');
  const [hookAction, setHookAction] = createSignal<AgentHookAction>('command');
  const [hookMatcher, setHookMatcher] = createSignal('');
  const [hookCommand, setHookCommand] = createSignal('');
  const [hookTimeoutSec, setHookTimeoutSec] = createSignal(AGENT_HOOK_DEFAULT_TIMEOUT_MS / 1000);
  const canAddHook = (): boolean => hookAction() === 'block' || hookCommand().trim() !== '';
  const resetHookForm = (): void => {
    setAddingHook(false);
    setHookMatcher('');
    setHookCommand('');
    setHookTimeoutSec(AGENT_HOOK_DEFAULT_TIMEOUT_MS / 1000);
  };
  const addHook = (): void => {
    if (!canAddHook()) return;
    const matcher = hookMatcher().trim();
    const command = hookCommand().trim();
    setHooks([
      ...hooks(),
      {
        event: hookEvent(),
        action: hookAction(),
        timeoutMs: hookTimeoutSec() * 1000,
        ...(matcher ? { matcher } : {}),
        ...(hookAction() !== 'block' && command ? { command } : {}),
      },
    ]);
    resetHookForm();
  };

  return (
    <div class="flex flex-col gap-5" data-subagent-role-editor={id()}>
      <PropertyIdentity
        icon={roleIcon(props.profile.roleKind, props.profile.id)}
        title={props.profile.name}
        meta={props.meta}
      >
        <Show when={props.canDelete}>
          <PillButton
            variant="destructive"
            size="xs"
            disabled={props.disabled}
            onClick={() => props.onDelete()}
          >
            {t('subagents.settings.role.delete')}
          </PillButton>
        </Show>
      </PropertyIdentity>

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
        </PropertyRow>
        <PropertyRow
          label={t('subagents.settings.about.descriptionLabel')}
          description={t('subagents.settings.about.descriptionHint')}
          layout="stacked"
        >
          <Input
            id={`subagent-profile-description-${id()}`}
            label={t('subagents.settings.about.descriptionLabel')}
            hideLabel
            value={descDraft()}
            placeholder={t('subagents.settings.about.descriptionPlaceholder')}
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
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('subagents.settings.model.heading')}>
        <PropertyRow
          label={t('subagents.settings.model.label')}
          description={t('subagents.settings.model.description')}
          info={t('subagents.settings.model.info')}
        >
          <div data-subagent-model-picker={id()}>
            <SubagentModelField
              harnessId={props.profile.harnessId}
              providerId={props.profile.providerId}
              modelId={props.profile.modelId}
              effort={props.profile.reasoningEffort}
              harnesses={props.harnesses}
              registry={props.registry}
              providers={props.providers}
              disabled={props.disabled}
              t={t}
              onToggleFavorite={props.onToggleFavorite}
              onAddProvider={props.onAddProvider}
              onChange={(next) => props.onPatch(next)}
              onEffortChange={(reasoningEffort) => props.onPatch({ reasoningEffort })}
            />
          </div>
        </PropertyRow>

        <PropertyRow
          label={t('subagents.settings.fallbacks.label')}
          description={t('subagents.settings.fallbacks.description')}
          layout="stacked"
        >
          <div class="flex flex-col gap-2" data-subagent-fallbacks={id()}>
            <Show when={fallbackItems().length > 0}>
              <ReorderList
                items={fallbackItems()}
                getId={(item) => item.id}
                showMoveButtons={false}
                disabled={props.disabled}
                ariaLabel={t('subagents.settings.fallbacks.label')}
                dragHandleLabel={(_item, index) =>
                  t('subagents.settings.fallbacks.reorder', { index: String(index + 1) })
                }
                moveUpLabel={(_item, index) =>
                  t('subagents.settings.fallbacks.moveUp', { index: String(index + 1) })
                }
                moveDownLabel={(_item, index) =>
                  t('subagents.settings.fallbacks.moveDown', { index: String(index + 1) })
                }
                onReorder={(nextIds) => {
                  const byId = new Map(fallbackItems().map((item) => [item.id, item.ref]));
                  const reordered = nextIds
                    .map((key) => byId.get(key))
                    .filter((ref): ref is SubagentModelRef => ref !== undefined);
                  setFallbacks(reordered);
                }}
                renderItem={(item, ctx) => (
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="text-caption text-fg-muted tabular-nums w-4">
                      {ctx.index() + 1}
                    </span>
                    <SubagentModelField
                      harnessId={item.ref.harnessId}
                      providerId={item.ref.providerId}
                      modelId={item.ref.modelId}
                      effort={item.ref.reasoningEffort ?? 'default'}
                      harnesses={props.harnesses}
                      registry={props.registry}
                      providers={props.providers}
                      disabled={props.disabled}
                      t={t}
                      onToggleFavorite={props.onToggleFavorite}
                      onAddProvider={props.onAddProvider}
                      onChange={(next) => {
                        const list = [...fallbacks()];
                        list[item.index] = {
                          ...next,
                          ...(item.ref.reasoningEffort
                            ? { reasoningEffort: item.ref.reasoningEffort }
                            : {}),
                        };
                        setFallbacks(list);
                      }}
                      onEffortChange={(reasoningEffort) => {
                        const list = [...fallbacks()];
                        list[item.index] = {
                          ...item.ref,
                          reasoningEffort,
                        };
                        setFallbacks(list);
                      }}
                    />
                  </div>
                )}
                trailing={(item) => (
                  <IconButton
                    variant="ghost"
                    size="xs"
                    ariaLabel={t('subagents.settings.fallbacks.remove')}
                    icon={<X class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                    disabled={props.disabled}
                    onClick={() => setFallbacks(fallbacks().filter((_, i) => i !== item.index))}
                  />
                )}
              />
            </Show>
            <Show when={fallbacks().length < SUBAGENT_MAX_FALLBACK_MODELS}>
              <div>
                <PillButton
                  variant="secondary"
                  size="xs"
                  leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
                  disabled={props.disabled}
                  onClick={addFallback}
                >
                  {t('subagents.settings.fallbacks.add')}
                </PillButton>
              </div>
            </Show>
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
            compact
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
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('subagents.settings.tools.groupHeading')}>
        <PropertyRow
          label={t('subagents.settings.tools.heading')}
          description={t('subagents.settings.tools.footnote')}
          layout="stacked"
        >
          <div data-subagent-tools={id()}>
            <TagChipInput
              ariaLabel={t('subagents.settings.tools.heading')}
              tags={props.profile.allowedTools}
              placeholder={t('subagents.settings.tools.placeholder')}
              disabled={props.disabled}
              removeTagLabel={(tool) => t('subagents.settings.tools.remove', { tool })}
              onChange={(nextTags) => props.onPatch({ allowedTools: [...nextTags] })}
            />
          </div>
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup
        label={t('subagents.settings.hooks.heading')}
        actions={
          <Show when={!addingHook() && hooks().length < AGENT_HOOK_MAX_RULES}>
            <PillButton
              variant="secondary"
              size="xs"
              leadingIcon={<Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />}
              disabled={props.disabled}
              onClick={() => setAddingHook(true)}
            >
              {t('subagents.settings.hooks.add')}
            </PillButton>
          </Show>
        }
      >
        <For
          each={hooks()}
          fallback={
            <Show when={!addingHook()}>
              <PropertyRow
                label={t('subagents.settings.hooks.empty')}
                description={t('subagents.settings.hooks.footnote')}
              >
                <span />
              </PropertyRow>
            </Show>
          }
        >
          {(hook, index) => (
            <PropertyRow
              label={
                <span class="inline-flex flex-wrap items-center gap-2">
                  <span>{t(eventKey(hook.event))}</span>
                  <span class="font-code text-code text-fg-muted">
                    {hook.matcher ?? t('subagents.settings.hooks.anyMatch')}
                  </span>
                  <Badge tone={hook.action === 'block' ? 'warning' : 'neutral'}>
                    {t(actionKey(hook.action))}
                  </Badge>
                </span>
              }
              description={
                hook.command ? (
                  <span class="font-code text-code">
                    {hook.command} · {Math.round(hook.timeoutMs / 1000)}s
                  </span>
                ) : undefined
              }
            >
              <IconButton
                variant="ghost"
                size="sm"
                ariaLabel={t('subagents.settings.hooks.remove')}
                icon={<Trash2 class="stroke-icon w-4 h-4" aria-hidden="true" />}
                disabled={props.disabled}
                onClick={() => setHooks(hooks().filter((_, i) => i !== index()))}
              />
            </PropertyRow>
          )}
        </For>
        <Show when={addingHook()}>
          <PropertyRow
            label={t('subagents.settings.hooks.add')}
            description={t('subagents.settings.hooks.footnote')}
            layout="stacked"
          >
            <div class="flex flex-col gap-3" data-subagent-hook-form={id()}>
              <div class="grid grid-cols-2 gap-3">
                <Select
                  id={`subagent-hook-event-${id()}`}
                  label={t('subagents.settings.hooks.eventLabel')}
                  compact
                  value={hookEvent()}
                  options={HOOK_EVENTS.map((event) => ({
                    value: event,
                    label: t(eventKey(event)),
                  }))}
                  locale={props.locale}
                  onChange={(event) => setHookEvent(event as AgentHookEvent)}
                />
                <Select
                  id={`subagent-hook-action-${id()}`}
                  label={t('subagents.settings.hooks.actionLabel')}
                  compact
                  value={hookAction()}
                  options={HOOK_ACTIONS.map((action) => ({
                    value: action,
                    label: t(actionKey(action)),
                  }))}
                  locale={props.locale}
                  onChange={(action) => setHookAction(action as AgentHookAction)}
                />
              </div>
              <Show when={hookEvent() !== 'onTurnCompleted'}>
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
              </Show>
              <Show when={hookAction() !== 'block'}>
                <div class="flex items-end gap-3">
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
                  <NumberStepper
                    id={`subagent-hook-timeout-${id()}`}
                    ariaLabel={t('subagents.settings.hooks.timeoutLabel')}
                    value={hookTimeoutSec()}
                    min={1}
                    max={600}
                    step={5}
                    unit="s"
                    locale={props.locale}
                    onChange={setHookTimeoutSec}
                  />
                </div>
              </Show>
              <div class="flex justify-end gap-2">
                <PillButton variant="secondary" size="sm" onClick={resetHookForm}>
                  {t('subagents.settings.hooks.cancel')}
                </PillButton>
                <PillButton
                  variant="primary"
                  size="sm"
                  disabled={props.disabled || !canAddHook()}
                  onClick={addHook}
                >
                  {t('subagents.settings.hooks.save')}
                </PillButton>
              </div>
            </div>
          </PropertyRow>
        </Show>
      </PropertyGroup>
    </div>
  );
}
