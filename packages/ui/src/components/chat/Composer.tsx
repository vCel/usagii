import type { JSX } from '@solidjs/web';
import type {
  ModelRouteRecord,
  PermissionLevel,
  ProviderRecord,
  SendQueueMode,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, Show } from 'solid-js';
import {
  formatQuotedReferencesForPrompt,
  type GenUiQuotedReference,
  GenUiReferencedTray,
} from '../../features/genui';
import type { ChatSession } from '../../lib/chat-session';
import type { ContextSession } from '../../lib/context-session';
import type { FilePickerFn } from '../../lib/file-picker';
import { isIMECompositionEvent } from '../../lib/ime';
import {
  type CatalogModel,
  catalogWithHarnessDefault,
  type HarnessTab,
  harnessTabs,
  missingKey,
  visibleHarnessTabs,
} from '../../lib/model-catalog';
import {
  canSendDraft,
  createOrderedDraft,
  type DraftPosition,
  hasPendingOrFailedImages,
  insertForgeRefAt,
  insertTextAt,
  type OrderedDraftState,
  redo,
  undo,
} from '../../lib/ordered-draft';
import { syncFlush, withoutSyncFlush } from '../../lib/sync-signal';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { InlineAlert } from '../../primitives/controls';
import { Ellipsis, ShieldCheck } from '../../primitives/icon';
import {
  type SlashCommandRegistry,
  slashCommandRegistry,
} from '../../registries/slashCommandRegistry';
import { Button } from '../primitives';
import { spawnToast, usePrimitiveTranslate } from '../primitives/shared';
import { ComposerAttachMenu } from './composer/ComposerAttachMenu';
import { ComposerContextRing } from './composer/ComposerContextRing';
import { ComposerDraftParts } from './composer/ComposerDraftParts';
import { ComposerSendButton } from './composer/ComposerSendButton';
import type { IconPillMenuGroup } from './composer/IconPillMenu';
import {
  type ComposerTone,
  effortIdAt,
  effortIndexOf,
  HarnessIcon,
  IconPillMenu,
  MicButton,
  ModelEffortCapsule,
  nextEffortLevel,
  type PickerHarness,
  useDictation,
} from './composer/index';
import { SLASH_MENU_ID, SlashCommandMenu, slashOptionId } from './composer/SlashCommandMenu';

/** Provider-registry hooks for the model picker (owned by the shell). */
export interface ComposerModelSource {
  readonly registry?: () => readonly ModelRouteRecord[];
  readonly providers?: () => readonly ProviderRecord[];
  readonly toggleRegistryFavorite?: (routeId: string) => void;
  readonly onAddProvider?: () => void;
  readonly onOpenHarnesses?: () => void;
}

export interface ComposerProps {
  readonly session: ChatSession;
  readonly models?: ComposerModelSource;
  readonly contextSession?: ContextSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly pickFile?: FilePickerFn;
  readonly activeTurnSendMode?: SendQueueMode;
  readonly onSendMidStream?: (
    mode: SendQueueMode,
    prompt: string,
  ) => Promise<boolean | undefined> | boolean | undefined;
  readonly onRewindTurn?: (turnId: string) => Promise<void> | void;
  /** Turns with captured pre-edit files (from `checkpoint.list`); unset = unknown, allow any. */
  readonly checkpointTurnIds?: ReadonlySet<string>;
  /** `/` command registry (default: the shared `slashCommandRegistry` singleton). */
  readonly slashCommands?: SlashCommandRegistry;
  /** Quoted GenUI block references docked above the composer input. */
  readonly quotedReferences?: readonly GenUiQuotedReference[];
  readonly onRemoveQuotedReference?: (id: string) => void;
  readonly onClearQuotedReferences?: () => void;
  /** Called with the exact reference IDs serialized into a send once that send is accepted. */
  readonly onConsumeQuotedReferences?: (ids: readonly string[]) => void;
}

/** Picker row for "let the harness use its own default"; sent as no modelId. */
const HARNESS_DEFAULT_MODEL = '__harness-default__';

const PERMISSION_TONES: Readonly<Record<PermissionLevel, ComposerTone>> = {
  full: 'amber',
  ask: 'sky',
  read_only: 'emerald',
};

const PRESET_TONES: Readonly<Record<string, ComposerTone>> = {
  builder: 'amber',
  planner: 'sky',
  reviewer: 'emerald',
};

/** Ctrl+T belongs to the browser while focus is inside the preview pane (spec Q4). */
function focusInBrowserPane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-split-tab="preview"]') !== null;
}

const CONTEXT_RING_CIRCUMFERENCE = 50.27;
const DEFAULT_CONTEXT_LIMIT = 200_000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${Math.round(tokens / 1000)}k`;
  }
  return String(tokens);
}

function formatReplayTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`;
  }
  return String(tokens);
}

export function Composer(props: ComposerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [activePos, setActivePos] = createSignal<DraftPosition | undefined>(undefined);
  const [ctrlHeld, setCtrlHeld] = createSignal(false);
  const defaultMidStreamMode = (): SendQueueMode => props.activeTurnSendMode ?? 'steer';
  const alternateMidStreamMode = (): SendQueueMode =>
    defaultMidStreamMode() === 'steer' ? 'queue' : 'steer';
  const effectiveMidStreamMode = (): SendQueueMode =>
    ctrlHeld() ? alternateMidStreamMode() : defaultMidStreamMode();

  const draft = () => props.session.currentDraft();
  const isMultiPartDraft = (): boolean => {
    const parts = draft().parts;
    return parts.length > 1 || (parts.length === 1 && parts[0]?.kind !== 'text');
  };
  const singleTextPart = () => {
    const parts = draft().parts;
    return parts.length === 1 && parts[0]?.kind === 'text' ? parts[0] : null;
  };
  const activeOpenTurn = () =>
    props.session.activeThread()?.turns.find((turn) => turn.status === 'open') ?? null;

  const providers = () => props.models?.providers?.() ?? [];
  const currentMissingKey = () =>
    missingKey({
      route: props.session.route(),
      providerId: props.session.providerId(),
      providers: providers(),
    });
  const availableHarnesses = () =>
    props.session.harnesses().filter((h) => h.availability === 'available');
  const selectedAvailableHarness = () =>
    availableHarnesses().find((h) => h.harnessId === props.session.selectedHarnessId()) ?? null;
  const noHarnessEnabled = () =>
    props.session.route() !== 'fake' && availableHarnesses().length === 0;
  const isAcpUnavailable = () =>
    props.session.route() === 'acp' && selectedAvailableHarness() === null;
  const canSendCurrent = () => canSendDraft(draft()) && !isAcpUnavailable();

  createEffect(
    () => {
      const ctx = props.contextSession;
      if (!ctx) return null;
      const thread = props.session.activeThread();
      if (!thread || thread.turns.length === 0) return { ctx, request: null };
      const lastTurn = thread.turns.at(-1);
      const handoff = lastTurn?.handoffs.at(-1);
      const currentRoute = handoff?.targetRoute ?? lastTurn?.route;
      const currentHarnessId = handoff ? handoff.targetHarnessId : lastTurn?.harnessId;
      const targetRoute = props.session.route();
      const targetHarnessId = targetRoute === 'acp' ? props.session.selectedHarnessId() : null;
      if (
        !currentRoute ||
        (currentRoute === targetRoute &&
          (targetRoute !== 'acp' || currentHarnessId === targetHarnessId))
      ) {
        return { ctx, request: null };
      }
      const modelId = props.session.modelId();
      const providerId = props.session.providerId();
      const replayMode = props.session.switchReplayOverride();
      return {
        ctx,
        request: {
          threadId: thread.threadId,
          targetRoute,
          targetHarnessId: targetHarnessId ?? null,
          ...(modelId ? { targetModelId: modelId ?? undefined } : {}),
          ...(providerId ? { targetProviderId: providerId ?? undefined } : {}),
          ...(replayMode ? { replayMode: replayMode ?? undefined } : {}),
        },
      };
    },
    (preflight) => {
      if (!preflight) return;
      if (!preflight.request) {
        preflight.ctx.clearPreflight();
        return;
      }
      void preflight.ctx.computePreflight(preflight.request);
    },
  );

  // ---- Model picker / effort (spec R4, R5) ----
  const [pickerOpen, setPickerOpen] = createSignal(false);
  const [effortOpen, setEffortOpen] = createSignal(false);
  const tabs = createMemo<readonly HarnessTab[]>(() => harnessTabs(props.session.harnesses()));
  const currentTabId = (): string =>
    props.session.route() === 'acp'
      ? (props.session.selectedHarnessId() ?? '')
      : props.session.route();
  const [browsedTabId, setPickerTabId] = createSignal(currentTabId());
  const visibleTabs = createMemo(() =>
    visibleHarnessTabs(tabs(), props.session.harnessPicker(), currentTabId()),
  );
  const pickerTabId = () =>
    visibleTabs().some((tab) => tab.id === browsedTabId()) ? browsedTabId() : currentTabId();
  const tabById = (id: string) => tabs().find((tab) => tab.id === id);
  const catalogFor = (tab: HarnessTab | undefined): CatalogModel[] =>
    tab
      ? catalogWithHarnessDefault({
          tab,
          harnesses: props.session.harnesses(),
          models: props.models?.registry?.() ?? [],
          providers: providers(),
          defaultModelId: HARNESS_DEFAULT_MODEL,
          defaultLabel: t('chat.composer.model.default'),
          isLocalFavorite: (id, target) => props.session.isLocalFavorite(id, target),
        })
      : [];
  const currentCatalog = createMemo(() => catalogFor(tabById(currentTabId())));
  const currentModelId = (): string | undefined =>
    props.session.modelId() ??
    currentCatalog().find((model) => model.default)?.modelId ??
    currentCatalog()[0]?.modelId;
  const currentModel = () =>
    currentCatalog().find(
      (model) =>
        model.modelId === currentModelId() &&
        (model.providerId ?? null) === props.session.providerId(),
    );
  const effortDisabled = () => currentModel()?.reasoningEffort === 'unsupported';
  const draftPlainText = (): string =>
    draft()
      .parts.map((p) => (p.kind === 'text' ? p.text : ''))
      .join('')
      .trim();
  const isRewindCommand = (): boolean => draftPlainText() === '/rewind';

  // ---- `/` command menu (registry-driven; `/rewind` is the built-in entry) ----
  const slashRegistry = (): SlashCommandRegistry => props.slashCommands ?? slashCommandRegistry;
  createEffect(
    () => (props.onRewindTurn ? slashRegistry() : null),
    (registry) => {
      if (!registry) return;
      return registry.register({
        id: 'rewind',
        command: 'rewind',
        group: { id: 'commands', label: () => t('slash.group.commands'), order: 0 },
        glyph: '↺',
        description: () => t('slash.rewind.description'),
        run: () => runRewindCommand(),
      });
    },
  );
  /** Raw text of a single-text draft (the menu only opens for a bare `/token`). */
  const rawDraftText = (): string => (isMultiPartDraft() ? '' : (singleTextPart()?.text ?? ''));
  const slashMatches = createMemo(() => slashRegistry().match(rawDraftText()) ?? []);
  const [slashIndex, setSlashIndex] = createSignal(0);
  /** Text the menu was dismissed for (Escape); it reopens once the text changes. */
  const [slashDismissedFor, setSlashDismissedFor] = createSignal<string | null>(null);
  const slashMenuOpen = (): boolean =>
    slashMatches().length > 0 && slashDismissedFor() !== rawDraftText();
  createEffect(slashMatches, () => {
    // Typing re-ranks the list: start from the top again.
    setSlashIndex(0);
  });
  let composerShell: HTMLDivElement | undefined;

  const clearDraftText = (): void => {
    props.session.updateCurrentDraft(() => createOrderedDraft(''));
  };
  /** Completes the draft to `/<command> ` (keeps the caret ready for arguments). */
  const completeSlashCommand = (index: number): void => {
    const match = slashMatches()[index];
    if (!match || match.entry.disabled) return;
    props.session.updateCurrentDraft(() => createOrderedDraft(`/${match.entry.command} `));
  };
  /**
   * Runs the registered command the whole draft invokes (other than `/rewind`, which keeps its
   * own guarded path). Returns true when handled; the draft is then cleared.
   */
  const runRegisteredCommand = (): boolean => {
    const text = draftPlainText();
    const resolved = slashRegistry().resolve(text);
    if (!resolved || resolved.entry.id === 'rewind' || !resolved.entry.run) return false;
    const result = resolved.entry.run({ args: resolved.args, text });
    if (result === false) return false;
    // A command never goes out as a prompt, even with attachments; those stay in the draft.
    if (isMultiPartDraft()) {
      props.session.updateCurrentDraft((prev) => {
        const kept = prev.parts.filter((p) => p.kind !== 'text');
        return kept.length === 0
          ? createOrderedDraft('')
          : { ...prev, parts: kept, undoStack: [...prev.undoStack, prev.parts], redoStack: [] };
      });
    } else {
      clearDraftText();
    }
    return true;
  };
  /** Picks a menu row: commands that take arguments complete; the rest run at once. */
  const pickSlashCommand = (index: number): void => {
    const match = slashMatches()[index];
    if (!match || match.entry.disabled) return;
    if (match.entry.acceptsArgs) {
      completeSlashCommand(index);
      return;
    }
    if (match.entry.id === 'rewind') {
      runRewindCommand();
      return;
    }
    const result = match.entry.run?.({ args: '', text: `/${match.entry.command}` });
    if (result !== false) clearDraftText();
  };
  /** Menu keyboard handling; returns true when the key was consumed. */
  const handleSlashMenuKey = (event: KeyboardEvent): boolean => {
    if (!slashMenuOpen()) return false;
    const count = slashMatches().length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setSlashIndex((i) => (i + step + count) % count);
      return true;
    }
    if (event.key === 'Tab' && !event.shiftKey) {
      event.preventDefault();
      completeSlashCommand(slashIndex());
      return true;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      setSlashDismissedFor(rawDraftText());
      return true;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      const match = slashMatches()[slashIndex()];
      // Exact, runnable, argument-free command typed out: let the normal Enter path run it.
      if (!match || (!match.entry.acceptsArgs && slashRegistry().resolve(draftPlainText()))) {
        return false;
      }
      event.preventDefault();
      pickSlashCommand(slashIndex());
      return true;
    }
    return false;
  };
  // In-flight guard: Enter key-repeat or a double click must not enqueue the same text twice.
  const [midStreamSending, setMidStreamSending] = createSignal(false);
  const sendMidStreamDraft = async (mode: SendQueueMode): Promise<void> => {
    // The send button and Enter share this path, so `/rewind` is caught here too.
    if (isRewindCommand() && props.onRewindTurn) {
      runRewindCommand();
      return;
    }
    // Registered `/` commands (e.g. `/spawn:<role>`) never go out as steer/queue prompts.
    if (runRegisteredCommand()) return;
    if (midStreamSending()) return;
    const text = draftPlainText();
    if (!text) return;
    // Resolve the draft's thread before awaiting: a thread switch mid-flight must not edit
    // another thread's draft.
    const threadId = props.session.activeThreadId();
    setMidStreamSending(true);
    try {
      const ok = await props.onSendMidStream?.(mode, text);
      if (ok !== false) {
        // Queued/steer items carry text only; attachments (images, forge refs) stay in the
        // draft so they are not silently dropped and can go with the next regular send. Text
        // is cleared only if it is still exactly what was sent (edits made meanwhile survive).
        const clearSent = (prev: OrderedDraftState): OrderedDraftState => {
          const current = prev.parts
            .map((p) => (p.kind === 'text' ? p.text : ''))
            .join('')
            .trim();
          if (current !== text) return prev;
          const kept = prev.parts.filter((p) => p.kind !== 'text');
          if (kept.length === 0) return createOrderedDraft('');
          return {
            ...prev,
            parts: kept,
            undoStack: [...prev.undoStack, prev.parts],
            redoStack: [],
          };
        };
        if (props.session.updateDraftForThread) {
          props.session.updateDraftForThread(threadId, clearSent);
        } else {
          props.session.updateCurrentDraft(clearSent);
        }
      }
    } finally {
      setMidStreamSending(false);
    }
  };
  /** `/rewind` targets the latest settled (completed or stopped) turn, never an open one. */
  const runRewindCommand = (): boolean => {
    if (!props.onRewindTurn) return false;
    if (activeOpenTurn()) {
      // The engine refuses rewind while a turn runs; say so instead of opening a doomed confirm.
      spawnToast('info', t('chat.error.threadBusy'));
      return true;
    }
    const turns = props.session.activeThread()?.turns ?? [];
    // With the engine's checkpoint list, target the latest settled turn that has captured edits
    // (others would rewind nothing); without it, the latest settled turn.
    const captured = props.checkpointTurnIds;
    const target = [...turns]
      .reverse()
      .find((turn) => turn.status !== 'open' && (!captured || captured.has(turn.turnId)));
    if (!target) {
      // Handled either way: `/rewind` must never fall through and reach the agent as a prompt
      // (the Enter path never sent it; the Send button used to).
      spawnToast('info', t('chat.rewind.nothingCaptured'));
      props.session.updateCurrentDraft(() => createOrderedDraft(''));
      return true;
    }
    void props.onRewindTurn(target.turnId);
    props.session.updateCurrentDraft(() => createOrderedDraft(''));
    return true;
  };
  const sendDraft = async () => {
    if (isRewindCommand() && runRewindCommand()) return;
    if (runRegisteredCommand()) return;
    const activeThreadId = props.session.activeThreadId();
    const refs = (props.quotedReferences ?? []).filter(
      (ref) => ref.threadId === undefined || ref.threadId === activeThreadId,
    );
    if (refs.length === 0) {
      return props.session.sendCurrentDraft(effortDisabled() ? 'default' : undefined);
    }
    const sentIds = refs.map((ref) => ref.id);
    const previousDraft = props.session.currentDraft();
    const preamble = formatQuotedReferencesForPrompt(refs);
    let preparedDraft: OrderedDraftState | undefined;
    props.session.updateCurrentDraft((prev) => {
      const firstTextIdx = prev.parts.findIndex((p) => p.kind === 'text');
      const next: OrderedDraftState =
        firstTextIdx >= 0
          ? {
              ...prev,
              parts: prev.parts.map((part, idx) =>
                idx === firstTextIdx && part.kind === 'text'
                  ? { ...part, text: `${preamble}${part.text}` }
                  : part,
              ),
            }
          : {
              ...prev,
              parts: [
                { kind: 'text', id: `quote-preamble-${Date.now()}`, text: preamble },
                ...prev.parts,
              ],
            };
      preparedDraft = next;
      return next;
    });
    const outcome = await props.session.sendCurrentDraft(effortDisabled() ? 'default' : undefined);
    let accepted = outcome === 'accepted';
    const reconcileOriginatingDraft = (current: OrderedDraftState): OrderedDraftState => {
      const isCleared =
        current.parts.length === 0 ||
        current.parts.every((p) => p.kind === 'text' && p.text.trim().length === 0);
      if (outcome === undefined && isCleared) {
        accepted = true;
        return current;
      }
      if (accepted) return current;
      // Restore `previousDraft` only when the send was not accepted AND nothing else
      // (user typing, refresh, or hydration) modified `preparedDraft` in the meantime.
      return current === preparedDraft ? previousDraft : current;
    };
    if (props.session.updateDraftForThread) {
      props.session.updateDraftForThread(activeThreadId, reconcileOriginatingDraft);
    } else if (props.session.activeThreadId() === activeThreadId) {
      props.session.updateCurrentDraft(reconcileOriginatingDraft);
    }
    if (accepted || outcome === 'unknown') {
      props.onConsumeQuotedReferences?.(sentIds);
    }
  };
  const pickerModels = createMemo(() => {
    const tab = tabById(pickerTabId());
    if (!tab?.available) return [];
    // Same tab as the one in use: reuse its catalog instead of building it a second time.
    return tab.id === currentTabId() ? currentCatalog() : catalogFor(tab);
  });
  const pickerHarnesses = createMemo<readonly PickerHarness[]>(() =>
    visibleTabs().map((tab) => ({
      id: tab.id,
      name: tab.name,
      icon: <HarnessIcon id={tab.id} />,
      inUse: tab.id === currentTabId(),
      ...(tab.available ? {} : { unavailable: t('chat.composer.harnessUnavailable') }),
    })),
  );
  const selectModel = (tabId: string, modelId: string, providerId?: string): void => {
    const tab = tabById(tabId);
    if (!tab?.available) return;
    // Picking a model on another tab switches the route / harness for the next turn (R4g).
    const normalizedModelId = modelId === HARNESS_DEFAULT_MODEL ? null : modelId;
    // One batch: each session setter flushes on its own, which would let the provider-follow effect
    // below observe the new harness with the old provider and rebind mid-selection.
    withoutSyncFlush(() => {
      if (tab.route !== props.session.route()) props.session.setRoute(tab.route);
      if (tab.route === 'acp' && tab.harnessId) props.session.setSelectedHarnessId(tab.harnessId);
      props.session.setModelSelection(
        { modelId: normalizedModelId, providerId },
        {
          route: tab.route,
          harnessId: tab.harnessId ?? null,
        },
      );
      props.session.setDefaultNewSession?.({
        route: tab.route,
        harnessId: tab.route === 'acp' ? (tab.harnessId ?? null) : null,
        modelId: normalizedModelId,
        providerId: providerId ?? null,
      });
    });
    syncFlush();

    setPickerOpen(false);
  };
  // Follow the current endpoint if its binding changes in Settings.
  createEffect(
    () => {
      const provider = providers().find((entry) => entry.providerId === props.session.providerId());
      const modelId = props.session.modelId();
      if (
        !provider ||
        (provider.kind !== 'custom' && provider.providerId !== 'openrouter') ||
        modelId === null
      )
        return null;
      const tabId = provider.useWith;
      if (!tabId || tabId === 'direct') return null;
      if (tabId === currentTabId()) return null;
      return { tabId, modelId, providerId: provider.providerId };
    },
    (target) => {
      if (target) selectModel(target.tabId, target.modelId, target.providerId);
    },
  );
  const toggleFavorite = (tabId: string, modelId: string, providerId?: string): void => {
    const tab = tabById(tabId);
    if (!tab) return;
    const catalog = tab.id === pickerTabId() ? pickerModels() : catalogFor(tab);
    const model = catalog.find(
      (entry) => entry.modelId === modelId && entry.providerId === providerId,
    );
    if (!model) return;
    if (model.routeId && props.models?.toggleRegistryFavorite) {
      props.models.toggleRegistryFavorite(model.routeId);
      return;
    }
    props.session.setLocalFavorite(modelId, !model.favorite, {
      route: tab.route,
      harnessId: tab.harnessId ?? null,
    });
  };
  const readOnlyUnenforceable = (): boolean =>
    props.session.route() === 'acp' &&
    selectedAvailableHarness() !== null &&
    selectedAvailableHarness()?.enforceableReadOnly === false;
  type AgentPreset = ReturnType<ChatSession['preset']>;
  const permissionMenu: IconPillMenuGroup<PermissionLevel> = {
    get sectionLabel() {
      return t('chat.composer.permission.label');
    },
    get value() {
      // No explicit choice yet = the engine default (ask on writes).
      return props.session.permission() ?? 'ask';
    },
    get options() {
      return [
        {
          value: 'full',
          label: t('chat.composer.permission.full'),
          description: t('chat.composer.permission.fullDescription'),
          tone: 'amber',
        },
        {
          value: 'ask',
          label: t('chat.composer.permission.ask'),
          description: t('chat.composer.permission.askDescription'),
          tone: 'sky',
        },
        {
          value: 'read_only',
          label: t('chat.composer.permission.readOnly'),
          description: t('chat.composer.permission.readOnlyDescription'),
          tone: 'emerald',
          ...(readOnlyUnenforceable()
            ? { disabledReason: t('chat.composer.permission.readOnlyUnsupported') }
            : {}),
        },
      ] as const;
    },
    onChange: (value) => props.session.setPermission(value),
  };
  const presetMenu: IconPillMenuGroup<AgentPreset> = {
    get sectionLabel() {
      return t('chat.composer.presetLabel');
    },
    get value() {
      return props.session.preset();
    },
    get options() {
      return [
        { value: 'builder', label: t('chat.composer.preset.builder'), tone: 'amber' },
        {
          value: 'reviewer',
          label: t('chat.composer.preset.reviewer'),
          hint: t('chat.composer.mode.hintReview'),
          tone: 'emerald',
        },
      ] as const;
    },
    onChange: (value) => props.session.setPreset(value),
  };
  const overflowGroups: readonly IconPillMenuGroup<PermissionLevel | AgentPreset>[] = [
    permissionMenu,
    presetMenu,
  ];

  // Ctrl+T opens the effort popover, and steps to the next level while it is open (spec Q4).
  createEffect(
    () => undefined,
    () => {
      const onKeyDown = (event: KeyboardEvent): void => {
        if (isIMECompositionEvent(event)) return;
        const mod = event.ctrlKey || event.metaKey;
        if (!mod || event.shiftKey || event.altKey || event.key.toLowerCase() !== 't') return;
        if (focusInBrowserPane(event.target)) return;
        if (effortDisabled()) return;
        event.preventDefault();
        if (effortOpen()) {
          props.session.setEffort(nextEffortLevel(props.session.effort()));
        } else {
          setPickerOpen(false);
          setEffortOpen(true);
        }
      };
      document.addEventListener('keydown', onKeyDown);
      const onCtrlDown = (event: KeyboardEvent): void => {
        if (event.key === 'Control' || event.key === 'Meta') setCtrlHeld(true);
      };
      const onCtrlUp = (event: KeyboardEvent): void => {
        if (event.key === 'Control' || event.key === 'Meta') setCtrlHeld(false);
      };
      // A keyup that lands after the window lost focus (Alt+Tab) never arrives: reset on blur.
      const resetCtrl = (): void => {
        setCtrlHeld(false);
      };
      const onVisibility = (): void => {
        if (document.visibilityState !== 'visible') setCtrlHeld(false);
      };
      window.addEventListener('keydown', onCtrlDown);
      window.addEventListener('keyup', onCtrlUp);
      window.addEventListener('blur', resetCtrl);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        document.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keydown', onCtrlDown);
        window.removeEventListener('keyup', onCtrlUp);
        window.removeEventListener('blur', resetCtrl);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  );

  // ---- Dictation (R8): final transcripts go in at the caret, else at the end of the draft ----
  const dictation = useDictation((transcript) => {
    const text = transcript.trim();
    if (!text) return;
    props.session.updateCurrentDraft((prev) => {
      const pos = activePos();
      if (pos) return insertTextAt(prev, ` ${text}`, pos);
      const lastIndex = prev.parts.length - 1;
      const last = prev.parts[lastIndex];
      return last?.kind === 'text'
        ? insertTextAt(prev, last.text ? ` ${text}` : text, {
            partIndex: lastIndex,
            offset: last.text.length,
          })
        : insertTextAt(prev, text, { partIndex: prev.parts.length, offset: 0 });
    });
  });

  const contextStats = () => {
    const turns = props.session.activeThread()?.turns ?? [];
    let chars = 0;
    for (const turn of turns) {
      chars += turn.prompt.length + turn.assistantText.length + turn.thoughtText.length;
    }
    for (const part of draft().parts) {
      if (part.kind === 'text') {
        chars += part.text.length;
      }
    }
    const usedTokens = Math.max(1200, Math.round(chars / 4));
    const pct = Math.min(100, Math.max(1, Math.round((usedTokens / DEFAULT_CONTEXT_LIMIT) * 100)));
    const dashOffset = CONTEXT_RING_CIRCUMFERENCE * (1 - pct / 100);
    return { usedTokens, pct, dashOffset };
  };
  const contextLabel = () =>
    t('chat.composer.contextLabel', {
      used: formatCompactTokens(contextStats().usedTokens),
      limit: formatCompactTokens(DEFAULT_CONTEXT_LIMIT),
      pct: contextStats().pct,
    });

  const handleGlobalKeyDown = (event: KeyboardEvent): void => {
    if (isIMECompositionEvent(event)) {
      return;
    }
    if (handleSlashMenuKey(event)) return;
    const mod = event.ctrlKey || event.metaKey;
    if (mod && !event.shiftKey && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      props.session.updateCurrentDraft(undo);
      return;
    }
    if (
      (mod && event.key.toLowerCase() === 'y') ||
      (mod && event.shiftKey && event.key.toLowerCase() === 'z')
    ) {
      event.preventDefault();
      props.session.updateCurrentDraft(redo);
      return;
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
      // Slash commands are intercepted before the mid-stream branch so `/rewind` is never sent
      // to the agent as a steer/queue prompt. While a turn runs, the rewind confirm surfaces the
      // engine's `thread_busy` instead of silently queueing the text.
      if (isRewindCommand() && props.onRewindTurn) {
        event.preventDefault();
        runRewindCommand();
        return;
      }
      if (runRegisteredCommand()) {
        event.preventDefault();
        return;
      }
      if (activeOpenTurn() && canSendDraft(draft())) {
        event.preventDefault();
        // Mid-stream sends carry text only: an image-only draft waits for the turn to end
        // (the send button is disabled in that state too).
        if (!draftPlainText()) return;
        const mode =
          event.ctrlKey || event.metaKey ? alternateMidStreamMode() : defaultMidStreamMode();
        void sendMidStreamDraft(mode);
        return;
      }
      if (!event.ctrlKey && !event.metaKey && canSendCurrent()) {
        event.preventDefault();
        void sendDraft();
      }
    }
  };

  const handlePaste = (event: ClipboardEvent, pos: DraftPosition): void => {
    const files = event.clipboardData?.files;
    if (!files || files.length === 0) return;
    const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
    let handled = false;
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      if (!file) continue;
      if (!(supported as readonly string[]).includes(file.type)) continue;
      handled = true;
      const mediaType = file.type as (typeof supported)[number];
      void props.session.attachImageAsync({
        mediaType,
        width: 120,
        height: 80,
        label: file.name || 'pasted.png',
        pos,
        readBase64: async () => bytesToBase64(new Uint8Array(await file.arrayBuffer())),
      });
    }
    if (handled) {
      event.preventDefault();
    }
  };

  let fileInputRef: HTMLInputElement | undefined;

  const hasGitRepo = (): boolean =>
    Boolean(props.workspaceSession?.activeWorktreePath() || props.workspaceSession?.gitStatus());
  const activeRepoBranch = (): string => props.workspaceSession?.gitStatus()?.branch ?? 'HEAD';
  const otherSessions = () => {
    const currentId = props.session.activeThreadId();
    return props.session.threads().filter((item) => item.threadId !== currentId);
  };

  const attachLocalFile = (file: globalThis.File): void => {
    const MAX_LOCAL_IMAGE_BYTES = 16 * 1024 * 1024;
    const supported = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;
    const isImage = supported.includes(file.type as (typeof supported)[number]);
    if (isImage && typeof FileReader !== 'undefined') {
      if (file.size > MAX_LOCAL_IMAGE_BYTES) {
        spawnToast('error', t('chat.composer.partFailed', { code: 'too_large' }));
        return;
      }
      const reader = new FileReader();
      reader.addEventListener('load', () => {
        if (typeof reader.result !== 'string') return;
        const comma = reader.result.indexOf(',');
        const contentBase64 = comma >= 0 ? reader.result.slice(comma + 1) : '';
        if (!contentBase64) return;
        void props.session.attachImageAsync({
          mediaType: file.type as (typeof supported)[number],
          width: 1,
          height: 1,
          contentBase64,
          label: file.name,
          pos: activePos(),
        });
      });
      reader.readAsDataURL(file);
      return;
    }
    props.session.updateCurrentDraft((prev) =>
      insertForgeRefAt(
        prev,
        { refId: `file:${file.name}`, label: file.name, kindTag: 'file' },
        activePos(),
      ),
    );
  };

  const handleAttachFileClick = async (): Promise<void> => {
    if (props.pickFile) {
      const picked = await props.pickFile(t('chat.composer.attachFile'), '*');
      if (!picked) return;
      const base = picked.split(/[\\/]/).pop() || picked;
      props.session.updateCurrentDraft((prev) =>
        insertForgeRefAt(
          prev,
          { refId: `file:${picked}`, label: base, kindTag: 'file' },
          activePos(),
        ),
      );
      return;
    }
    fileInputRef?.click();
  };

  return (
    <section data-composer="true" class="ura-chat-composer shrink-0">
      <Show
        when={
          props.contextSession?.preflight() &&
          props.contextSession.preflight()?.transitionKind === 'cross_provider' &&
          (props.contextSession.preflight()?.estimatedReplayTokens ?? 0) > 0
            ? props.contextSession.preflight()
            : null
        }
      >
        {(preflight) => {
          const modeLabel = () =>
            preflight().mode === 'lean'
              ? t('chat.composer.switchPill.toggleLean')
              : t('chat.composer.switchPill.toggleFull');
          const nextMode = () => (preflight().mode === 'lean' ? 'full' : 'lean');
          return (
            <div role="status" class="ura-chat-column ura-switch-pill">
              <span class="truncate">
                {t('chat.composer.switchPill.summary', {
                  tokens: formatReplayTokens(preflight().estimatedReplayTokens),
                  mode: modeLabel(),
                })}
              </span>
              <div class="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  class="ura-switch-pill-action"
                  onClick={() => props.session.setSwitchReplayOverride(nextMode())}
                >
                  {nextMode() === 'full'
                    ? t('chat.composer.switchPill.toggleFull')
                    : t('chat.composer.switchPill.toggleLean')}
                </button>
                <Show when={preflight().canCompactNow}>
                  <button
                    type="button"
                    class="ura-switch-pill-action"
                    disabled={props.contextSession?.compacting()}
                    onClick={() => {
                      const tid = props.session.activeThreadId();
                      if (tid) void props.contextSession?.compactThread(tid);
                    }}
                  >
                    {props.contextSession?.compacting()
                      ? t('chat.composer.switchPill.compacting')
                      : t('chat.composer.switchPill.compact')}
                  </button>
                </Show>
              </div>
            </div>
          );
        }}
      </Show>

      {/* No usable harness: a docked notice attached above the composer, never inside the input. */}
      <Show when={noHarnessEnabled()}>
        <div class="ura-chat-column ura-chat-composer-dock">
          <InlineAlert
            tone="warning"
            variant="docked"
            message={t('chat.composer.noHarnesses')}
            action={
              props.models?.onOpenHarnesses ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => props.models?.onOpenHarnesses?.()}
                >
                  {t('providers.binding.openHarnesses')}
                </Button>
              ) : undefined
            }
          />
        </div>
      </Show>

      {/* Docked GenUI referenced blocks tray directly above the composer shell. */}
      <Show when={(props.quotedReferences?.length ?? 0) > 0}>
        <div class="ura-chat-column ura-chat-composer-dock">
          <GenUiReferencedTray
            references={props.quotedReferences ?? []}
            onRemove={(id) => props.onRemoveQuotedReference?.(id)}
            onClearAll={() => props.onClearQuotedReferences?.()}
          />
        </div>
      </Show>

      {/* Floating composer (design guide 4.3): textarea on top, icon-pill toolbar below. */}
      <div class="ura-chat-column ura-chat-composer-shell" ref={(el) => (composerShell = el)}>
        <SlashCommandMenu
          open={slashMenuOpen()}
          matches={slashMatches()}
          activeIndex={slashIndex()}
          anchorEl={() => composerShell}
          onHover={setSlashIndex}
          onPick={pickSlashCommand}
          onClose={() => setSlashDismissedFor(rawDraftText())}
        />
        <ComposerDraftParts
          draft={draft()}
          isMultiPart={isMultiPartDraft()}
          singleText={singleTextPart()}
          onUpdateDraft={(updater) => props.session.updateCurrentDraft(updater)}
          onActivePosChange={setActivePos}
          onPaste={handlePaste}
          onKeyDown={handleGlobalKeyDown}
          commandMenu={{
            open: slashMenuOpen(),
            listboxId: SLASH_MENU_ID,
            activeOptionId: slashMatches().length > 0 ? slashOptionId(slashIndex()) : undefined,
          }}
        />

        <Show when={hasPendingOrFailedImages(draft())}>
          <p role="alert" class="ura-chat-composer-note text-safety-error-fg">
            {t('chat.composer.pendingImagesBlocked')}
          </p>
        </Show>

        <Show when={currentMissingKey()}>
          {(key) => (
            <div
              role="status"
              class="ura-chat-composer-note flex items-baseline gap-2 text-fg-muted"
            >
              <span class="truncate" title={t('chat.composer.missingKey', { label: key().label })}>
                {t('chat.composer.missingKey', { label: key().label })}
              </span>
              <Show when={props.models?.onAddProvider}>
                <button
                  type="button"
                  class="ura-chat-note-link"
                  onClick={() => props.models?.onAddProvider?.()}
                >
                  {t('chat.composer.openProviders')}
                </button>
              </Show>
            </div>
          )}
        </Show>

        <div class="ura-chat-composer-toolbar">
          {/* Left: pill dock (attach, permissions, colored agent mode). */}
          <div class="ura-chat-composer-actions ura-cmp-dock">
            {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: Solid 2.0 uses lowercase tabindex={-1} */}
            <input
              ref={fileInputRef}
              type="file"
              multiple
              class="sr-only"
              tabindex={-1}
              aria-hidden="true"
              onChange={(ev) => {
                const files = ev.currentTarget.files;
                if (!files) return;
                for (let i = 0; i < files.length; i += 1) {
                  const file = files.item(i);
                  if (file) attachLocalFile(file);
                }
                ev.currentTarget.value = '';
              }}
            />
            <ComposerAttachMenu
              otherSessions={otherSessions()}
              hasGitRepo={hasGitRepo()}
              activeRepoBranch={activeRepoBranch()}
              onAttachFileClick={handleAttachFileClick}
              onAttachSession={(item) => {
                props.session.updateCurrentDraft((prev) =>
                  insertForgeRefAt(
                    prev,
                    {
                      refId: `session:${item.threadId}`,
                      label: item.title,
                      kindTag: 'session',
                    },
                    activePos(),
                  ),
                );
              }}
              onAttachPr={() => {
                const branch = activeRepoBranch();
                props.session.updateCurrentDraft((prev) =>
                  insertForgeRefAt(
                    prev,
                    {
                      refId: `pr:${branch}`,
                      label: `${t('chat.composer.attachPr')} (${branch})`,
                      kindTag: 'pr',
                    },
                    activePos(),
                  ),
                );
              }}
            />

            <div class="ura-chat-composer-settings">
              <IconPillMenu<PermissionLevel>
                {...permissionMenu}
                icon={<ShieldCheck aria-hidden="true" />}
                iconTone={(value) => PERMISSION_TONES[value]}
                tintedTrigger
                label={permissionMenu.sectionLabel}
                placement="up"
                align="start"
              />
              <IconPillMenu<AgentPreset>
                {...presetMenu}
                icon={<span aria-hidden="true" />}
                iconTone={(value) => PRESET_TONES[value]}
                triggerMode="text"
                tintedTrigger
                label={presetMenu.sectionLabel}
                sectionLabel={t('chat.composer.mode.label')}
                placement="up"
                align="start"
              />
            </div>
            <div class="ura-chat-composer-overflow">
              <IconPillMenu
                groups={overflowGroups}
                icon={<Ellipsis aria-hidden="true" />}
                label={`${permissionMenu.sectionLabel} · ${presetMenu.sectionLabel}`}
                placement="up"
                align="start"
              />
            </div>
          </div>

          <div class="ura-chat-composer-controls">
            <ModelEffortCapsule
              harnesses={pickerHarnesses()}
              activeHarnessId={pickerTabId()}
              onSelectTab={setPickerTabId}
              models={pickerModels()}
              selectedModelId={pickerTabId() === currentTabId() ? currentModelId() : undefined}
              selectedProviderId={props.session.providerId() ?? undefined}
              onSelectModel={selectModel}
              onToggleFavorite={toggleFavorite}
              onAddProvider={() => {
                setPickerOpen(false);
                props.models?.onAddProvider?.();
              }}
              onOpenHarnesses={
                props.models?.onOpenHarnesses
                  ? () => {
                      setPickerOpen(false);
                      props.models?.onOpenHarnesses?.();
                    }
                  : undefined
              }
              modelName={currentModel()?.displayName}
              effort={effortIndexOf(props.session.effort())}
              onEffortChange={(index) => props.session.setEffort(effortIdAt(index))}
              effortDisabled={effortDisabled()}
              pickerOpen={pickerOpen()}
              effortOpen={effortOpen()}
              setPickerOpen={(open) => {
                if (open) setPickerTabId(currentTabId());
                setPickerOpen(open);
              }}
              setEffortOpen={setEffortOpen}
            />

            <ComposerContextRing
              label={contextLabel()}
              circumference={CONTEXT_RING_CIRCUMFERENCE}
              dashOffset={contextStats().dashOffset}
            />

            <MicButton dictation={dictation} />

            <ComposerSendButton
              activeOpenTurnId={activeOpenTurn()?.turnId ?? null}
              isAcpUnavailable={isAcpUnavailable()}
              canSendCurrent={canSendCurrent()}
              canSendMidStream={Boolean(draftPlainText()) && canSendDraft(draft())}
              effectiveMidStreamMode={effectiveMidStreamMode()}
              midStreamSending={midStreamSending()}
              onSendDraft={() => {
                void sendDraft();
              }}
              onStopActiveTurn={(turnId) => {
                void props.session.stopActiveTurn(turnId);
              }}
              onSendMidStream={(mode) => {
                void sendMidStreamDraft(mode);
              }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
