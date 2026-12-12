import type { JSX } from '@solidjs/web';
import {
  allowedHarnessesForSubscription,
  type CustomProviderUpsert,
  type EndpointModel,
  endpointModelSchema,
  type ModelModality,
  type ModelRouteRecord,
  type ProviderApiStyle,
  type ProviderRecord,
  providerBindingsOf,
} from '@usagii/shared';
import { createEffect, createMemo, createSignal, createUniqueId, For, flush, Show } from 'solid-js';
import { Badge, Button, Input, Select } from '../components/primitives';
import { Switch } from '../components/primitives/Switch';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import { HarnessLogo } from '../lib/HarnessLogo';
import { InlineAlert } from '../primitives/controls';
import { PropertyGroup, PropertyRow, StickySaveBar } from '../primitives/form';
import {
  Brain,
  Check,
  ChevronDown,
  FileText,
  Image as ImageIcon,
  Pencil,
  Plus,
  Sparkles,
  Trash2 as Trash,
  Type as TypeIcon,
  Video,
  Volume2,
  Wrench,
  X,
} from '../primitives/icon';
import { Collapse, createFlipList } from '../primitives/motion';
import { GlassPopover } from '../primitives/overlay';
import { useLeaveGuard } from '../primitives/tabs';
import type { ProvidersPanelProps } from './ProvidersPanel';

const CAPTION = 'm-0 text-caption text-fg-secondary';
const ACTIONS = 'flex flex-wrap items-center gap-2';
const ALL_MODALITIES: readonly ModelModality[] = ['text', 'image', 'audio', 'video', 'pdf'];
const PRESET_REASONING_LEVELS: readonly string[] = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

type Translate = ReturnType<typeof usePrimitiveTranslate>;

export function endpointError(t: Translate, code: string | null | undefined): string {
  switch (code) {
    case 'https_required':
      return t('providers.endpoint.httpsRequired');
    case 'invalid_endpoint':
      return t('providers.endpoint.invalidEndpoint');
    case 'unsupported_binding':
      return t('providers.endpoint.unsupportedBinding');
    case 'unknown_provider':
      return t('providers.endpoint.unknownProvider');
    case 'key_required':
      return t('chat.error.keyRequired');
    case 'unauthorized':
      return t('providers.endpoint.unauthorized');
    case 'not_found':
      return t('providers.endpoint.notFound');
    case 'rate_limited':
      return t('providers.endpoint.rateLimited');
    case 'server_error':
      return t('providers.endpoint.serverError');
    case 'timeout':
      return t('providers.endpoint.timeout');
    case 'network':
      return t('providers.endpoint.network');
    case 'unsupported':
      return t('providers.endpoint.unsupported');
    case 'invalid_key':
      return t('providers.endpoint.invalidKey');
    case 'key_save_failed':
      return t('providers.endpoint.keySaveFailed');
    case 'key_install_failed':
      return t('providers.endpoint.keyInstallFailed');
    case 'key_remove_failed':
      return t('providers.endpoint.keyRemoveFailed');
    default:
      return t('providers.endpoint.failed');
  }
}

export function validateBaseUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (value.length > 256 || url.username || url.password || url.search || url.hash) {
      return 'invalid_endpoint';
    }
    if (url.protocol === 'https:') return;
    if (url.protocol === 'http:') {
      return ['localhost', '127.0.0.1'].includes(url.hostname) ? undefined : 'https_required';
    }
  } catch {
    return 'invalid_endpoint';
  }
  return 'invalid_endpoint';
}

export function formatContextWindow(tokens: number | null | undefined): string | null {
  if (tokens === null || tokens === undefined || tokens <= 0) return null;
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    const formatted = m.toFixed(1).replace(/\.0$/, '');
    return `${formatted}M`;
  }
  if (tokens >= 1_000) {
    const k = tokens / 1_000;
    const formatted = k >= 100 ? `${Math.round(k)}` : k.toFixed(1).replace(/\.0$/, '');
    return `${formatted}K`;
  }
  return `${tokens}`;
}

function parseTokenCount(raw: string): number | null {
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized.endsWith('m')) {
    const val = Number.parseFloat(normalized.slice(0, -1));
    if (Number.isFinite(val) && val > 0) return Math.round(val * 1_000_000);
  } else if (normalized.endsWith('k')) {
    const val = Number.parseFloat(normalized.slice(0, -1));
    if (Number.isFinite(val) && val > 0) return Math.round(val * 1_000);
  } else {
    const val = Number.parseInt(normalized, 10);
    if (Number.isFinite(val) && val > 0) return val;
  }
  return null;
}

function parseReasoningLevels(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part, idx, arr) => part.length > 0 && arr.indexOf(part) === idx)
    .slice(0, 16);
}

export function duplicateDisplayName(
  sourceName: string,
  existing: readonly ProviderRecord[],
): string {
  const taken = new Set(existing.map((p) => p.displayName.trim().toLowerCase()));
  const base = sourceName.replace(/\s+\d+$/, '').trim() || sourceName.trim();
  let n = 2;
  let candidate = `${base} ${n}`;
  while (taken.has(candidate.toLowerCase())) {
    n += 1;
    candidate = `${base} ${n}`;
  }
  return candidate.slice(0, 80);
}

/** Providers whose endpoint, name, URL and protocol can be edited in Settings (custom endpoints and OpenRouter). */
export function isEditableProvider(provider: ProviderRecord): boolean {
  return provider.kind === 'custom' || provider.providerId === 'openrouter';
}

export interface SelectableHarnessOption {
  readonly id: string;
  readonly label: string;
}

/**
 * Installed harnesses that can be assigned to a provider for the given API style.
 * Filters out harnesses that are not installed so users only pick working targets.
 * For consumer subscriptions, strictly restricts to the vendor's official CLI allowlist.
 */
export function installedHarnessOptions(
  props: ProvidersPanelProps,
  _t: Translate,
  style: ProviderApiStyle,
  forSubscription = false,
  providerId?: string,
): SelectableHarnessOption[] {
  const out: SelectableHarnessOption[] = [];
  const seen = new Set<string>();
  if (forSubscription) {
    const allowed = providerId ? allowedHarnessesForSubscription(providerId) : [];
    for (const h of props.session.harnesses()) {
      const id = h.manifest.harnessId;
      if (allowed.length > 0 && !allowed.includes(id)) continue;
      const installed =
        h.manifest.certification.state === 'available' ||
        Boolean(h.binaryPath) ||
        Boolean(h.manifest.certification.verifiedVersion);
      if (!installed) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: h.manifest.displayName });
    }
    return out;
  }
  const targets = props.session.bindingTargets(style);
  for (const target of targets) {
    if (seen.has(target.id)) continue;
    if (target.unavailable === 'notInstalled') continue;
    seen.add(target.id);
    out.push({ id: target.id, label: target.label });
  }
  return out;
}

/** Warning shown when no installed harness can carry a provider, with an Open Harnesses action. */
function NoHarnessesAlert(props: ProvidersPanelProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  return (
    <InlineAlert
      tone="warning"
      message={t('providers.binding.noHarnesses')}
      action={
        props.onOpenHarnesses ? (
          <Button variant="secondary" size="sm" onClick={() => props.onOpenHarnesses?.()}>
            {t('providers.binding.openHarnesses')}
          </Button>
        ) : undefined
      }
    />
  );
}

/**
 * 3-column multi-select grid of installed harnesses with logos. Shared by built-in providers,
 * subscription providers, custom endpoints, and the Create/Duplicate Custom Endpoint page.
 */
export function AssignedHarnessesGrid(
  props: ProvidersPanelProps & {
    readonly style: ProviderApiStyle;
    readonly selected: readonly string[];
    readonly providerId?: string;
    readonly forSubscription?: boolean;
    readonly disabled?: boolean;
    readonly onChange: (next: readonly string[]) => void;
  },
): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const options = createMemo(() =>
    installedHarnessOptions(
      props,
      t,
      props.style,
      props.forSubscription,
      props.forSubscription ? props.providerId : undefined,
    ),
  );
  const optionIds = createMemo(() => options().map((o) => o.id));
  const optionMap = createMemo(() => new Map(options().map((o) => [o.id, o])));

  function toggle(id: string): void {
    if (props.disabled || props.forSubscription) return;
    const current = props.selected;
    if (current.includes(id)) {
      if (current.length <= 1) return;
      props.onChange(current.filter((item) => item !== id));
    } else {
      props.onChange([...current, id]);
    }
  }

  const hintText = (): string => {
    const first = options()[0];
    if (props.forSubscription && first) {
      return t('providers.subscription.exclusiveHint', { harness: first.label });
    }
    return t('providers.binding.multiHint');
  };

  return (
    <Show when={optionIds().length > 0} fallback={<NoHarnessesAlert {...props} />}>
      <div class="flex flex-col gap-3">
        <p class={CAPTION}>{hintText()}</p>
        <fieldset
          aria-label={t('providers.endpoint.assignedHarnesses')}
          class="ura-harness-select-grid border-0 m-0 p-0"
        >
          <For each={optionIds()}>
            {(optionId) => {
              const label = () => optionMap().get(optionId)?.label ?? optionId;
              const isSelected = () =>
                props.forSubscription ? true : props.selected.includes(optionId);
              return (
                <button
                  type="button"
                  aria-pressed={isSelected() ? 'true' : 'false'}
                  disabled={props.disabled || props.forSubscription}
                  class="ura-harness-select-card"
                  data-selected={isSelected() ? 'true' : undefined}
                  onClick={() => toggle(optionId)}
                >
                  <HarnessLogo harnessId={optionId} compact />
                  <span class="ura-harness-select-copy">
                    <span class="ura-harness-select-label">{label()}</span>
                    <Show when={props.forSubscription}>
                      <span class="ura-harness-select-sub">
                        {t('providers.subscription.exclusiveTag')}
                      </span>
                    </Show>
                  </span>
                  <span class="ura-harness-select-mark" aria-hidden="true">
                    <Show
                      when={isSelected()}
                      fallback={<Plus class="stroke-icon w-3 h-3" aria-hidden="true" />}
                    >
                      <Check class="stroke-icon w-3 h-3" aria-hidden="true" />
                    </Show>
                  </span>
                </button>
              );
            }}
          </For>
        </fieldset>
      </div>
    </Show>
  );
}

export interface UnifiedModelItem {
  readonly modelId: string;
  readonly displayName: string;
  readonly contextWindow: number | null;
  readonly maxOutputTokens?: number | null;
  readonly reasoningLevels?: readonly string[];
  readonly inputModalities?: readonly ModelModality[];
  readonly outputModalities?: readonly ModelModality[];
  readonly imageGeneration?: boolean;
  readonly toolCalls?: boolean;
  readonly enabled: boolean;
  readonly routeId?: string;
}

export function toEndpointModel(item: UnifiedModelItem): EndpointModel {
  return {
    modelId: item.modelId,
    ...(item.displayName && item.displayName !== item.modelId
      ? { displayName: item.displayName }
      : {}),
    ...(item.contextWindow !== null ? { contextWindow: item.contextWindow } : {}),
    ...(item.maxOutputTokens !== undefined && item.maxOutputTokens !== null
      ? { maxOutputTokens: item.maxOutputTokens }
      : {}),
    ...(item.reasoningLevels !== undefined ? { reasoningLevels: [...item.reasoningLevels] } : {}),
    ...(item.inputModalities !== undefined ? { inputModalities: [...item.inputModalities] } : {}),
    ...(item.outputModalities !== undefined
      ? { outputModalities: [...item.outputModalities] }
      : {}),
    ...(item.imageGeneration !== undefined ? { imageGeneration: item.imageGeneration } : {}),
    ...(item.toolCalls !== undefined ? { toolCalls: item.toolCalls } : {}),
  };
}

function modalityLabel(t: Translate, m: ModelModality): string {
  switch (m) {
    case 'text':
      return t('providers.model.modalityText');
    case 'image':
      return t('providers.model.modalityImage');
    case 'audio':
      return t('providers.model.modalityAudio');
    case 'video':
      return t('providers.model.modalityVideo');
    case 'pdf':
      return t('providers.model.modalityPdf');
  }
}

function modalityIcon(mod: ModelModality): JSX.Element {
  switch (mod) {
    case 'text':
      return <TypeIcon class="stroke-icon w-3 h-3" aria-hidden="true" />;
    case 'image':
      return <ImageIcon class="stroke-icon w-3 h-3" aria-hidden="true" />;
    case 'audio':
      return <Volume2 class="stroke-icon w-3 h-3" aria-hidden="true" />;
    case 'video':
      return <Video class="stroke-icon w-3 h-3" aria-hidden="true" />;
    case 'pdf':
      return <FileText class="stroke-icon w-3 h-3" aria-hidden="true" />;
  }
}

/**
 * Tag / Chip multi-input for reasoning levels with a preset dropdown (`none` → `max`)
 * plus free-form custom level entry via Enter or comma.
 */
function ReasoningChipInput(props: {
  readonly label: string;
  readonly values: readonly string[];
  readonly disabled: boolean;
  readonly onChange: (next: readonly string[]) => void;
}): JSX.Element {
  const inputId = createUniqueId();
  const flipRef = createFlipList({ spring: 'soft' });
  const [draft, setDraft] = createSignal('');
  const [open, setOpen] = createSignal(false);
  const [anchorEl, setAnchorEl] = createSignal<HTMLElement | undefined>(undefined);
  let inputRef: HTMLInputElement | undefined;

  const suggestions = createMemo(() => {
    const q = draft().trim().toLowerCase();
    return PRESET_REASONING_LEVELS.filter(
      (level) => !props.values.includes(level) && (!q || level.includes(q)),
    );
  });

  const addLevel = (raw: string): void => {
    const parts = parseReasoningLevels(raw);
    if (parts.length === 0) return;
    const next = [...props.values];
    for (const part of parts) {
      if (!next.includes(part) && next.length < 16) next.push(part);
    }
    props.onChange(next);
    setDraft('');
  };

  const removeLevel = (level: string): void => {
    if (props.disabled) return;
    props.onChange(props.values.filter((item) => item !== level));
  };

  const closeAndCommit = (): void => {
    if (draft().trim()) addLevel(draft());
    setOpen(false);
  };

  const showPopover = () => open() && (suggestions().length > 0 || draft().trim().length > 0);

  return (
    <div class="ura-chip-field">
      <label for={inputId} class="text-body font-label text-fg-primary">
        {props.label}
      </label>
      <div
        ref={(el) => {
          setAnchorEl(el);
        }}
        class="ura-chip-input-wrap"
        onFocusOut={(event) => {
          // Keyboard focus leaving both the field and its portalled preset list commits the typed
          // level, so tabbing to Save and pressing it keeps a custom level.
          const next = event.relatedTarget;
          if (next instanceof Node && event.currentTarget.contains(next)) return;
          if (next instanceof Element && next.closest('.ura-chip-glass-popover')) return;
          if (open() || draft().trim()) closeAndCommit();
        }}
      >
        <div ref={flipRef} class="ura-chip-input-box" data-focused={open() ? 'true' : undefined}>
          <For each={props.values}>
            {(level) => (
              <span class="ura-chip-pill" data-flip-item>
                <span>{level}</span>
                <button
                  type="button"
                  class="ura-chip-pill-remove"
                  aria-label={`Remove ${level}`}
                  disabled={props.disabled}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => removeLevel(level)}
                >
                  <X class="stroke-icon w-3 h-3" aria-hidden="true" />
                </button>
              </span>
            )}
          </For>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            class="ura-chip-text-input"
            placeholder={props.values.length === 0 ? 'Add level...' : 'Add...'}
            value={draft()}
            disabled={props.disabled}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onInput={(event) => {
              const val = event.currentTarget.value;
              setOpen(true);
              if (val.includes(',')) {
                addLevel(val);
              } else {
                setDraft(val);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                const firstSuggestion = suggestions()[0];
                if (draft().trim()) addLevel(draft());
                else if (firstSuggestion) addLevel(firstSuggestion);
              } else if (
                event.key === 'Backspace' &&
                draft().length === 0 &&
                props.values.length > 0
              ) {
                const last = props.values[props.values.length - 1];
                if (last) removeLevel(last);
              } else if (event.key === 'Escape') {
                event.stopPropagation();
                closeAndCommit();
              }
            }}
          />
          <button
            type="button"
            class="ura-chip-chevron-btn"
            aria-label="Toggle presets"
            aria-expanded={open() ? 'true' : 'false'}
            disabled={props.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (open()) {
                closeAndCommit();
              } else {
                setOpen(true);
                inputRef?.focus();
              }
            }}
          >
            <ChevronDown
              class="ura-harness-chevron stroke-icon w-3 h-3"
              data-open={open() ? 'true' : undefined}
              aria-hidden="true"
            />
          </button>
        </div>

        <GlassPopover
          open={showPopover()}
          onClose={closeAndCommit}
          anchorEl={anchorEl}
          align="start"
          placement="down"
          originBloom
          shadow
          role="listbox"
          ariaLabel={props.label}
          class="ura-chip-glass-popover"
        >
          <div class="ura-chip-dropdown-list">
            <For each={suggestions()}>
              {(preset) => (
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  class="ura-chip-dropdown-item"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => addLevel(preset)}
                >
                  <span>{preset}</span>
                  <Plus class="stroke-icon w-3 h-3" aria-hidden="true" />
                </button>
              )}
            </For>
            <Show
              when={
                draft().trim().length > 0 &&
                !PRESET_REASONING_LEVELS.includes(draft().trim().toLowerCase()) &&
                !props.values.includes(draft().trim())
              }
            >
              <button
                type="button"
                role="option"
                aria-selected="false"
                class="ura-chip-dropdown-item ura-chip-dropdown-custom"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => addLevel(draft())}
              >
                <span>{`Add "${draft().trim()}"`}</span>
                <Plus class="stroke-icon w-3 h-3" aria-hidden="true" />
              </button>
            </Show>
          </div>
        </GlassPopover>
      </div>
    </div>
  );
}

/**
 * Shared model specification fields used by both `+ Add Model` and the Edit Model popover:
 * Model ID, Model name, Context window, Max output tokens, Reasoning levels chip multi-input,
 * Input & Output capability toggle buttons with icons, Image generation model, and Tool calls.
 */
function ModelSpecFields(props: {
  readonly locale?: ProvidersPanelProps['locale'];
  readonly initial?: UnifiedModelItem;
  readonly lockModelId?: boolean;
  readonly busy: boolean;
  readonly submitLabel: string;
  readonly onSubmit: (entry: EndpointModel) => void;
  readonly onCancel?: () => void;
  readonly onDelete?: () => void;
}): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [modelId, setModelId] = createSignal(props.initial?.modelId ?? '');
  const [displayName, setDisplayName] = createSignal(
    props.initial && props.initial.displayName !== props.initial.modelId
      ? props.initial.displayName
      : '',
  );
  const [contextRaw, setContextRaw] = createSignal(
    props.initial?.contextWindow ? String(props.initial.contextWindow) : '',
  );
  const [outputRaw, setOutputRaw] = createSignal(
    props.initial?.maxOutputTokens ? String(props.initial.maxOutputTokens) : '',
  );
  const [reasoningLevels, setReasoningLevels] = createSignal<readonly string[]>(
    props.initial?.reasoningLevels ?? [],
  );
  const [inputMods, setInputMods] = createSignal<readonly ModelModality[]>(
    props.initial?.inputModalities ?? ['text'],
  );
  const [outputMods, setOutputMods] = createSignal<readonly ModelModality[]>(
    props.initial?.outputModalities ?? ['text'],
  );
  const [imageGen, setImageGen] = createSignal(Boolean(props.initial?.imageGeneration));
  const [toolCalls, setToolCalls] = createSignal(props.initial?.toolCalls ?? true);
  const [error, setError] = createSignal<string>();

  const toggleModality = (
    setter: (fn: (prev: readonly ModelModality[]) => readonly ModelModality[]) => void,
    mod: ModelModality,
  ): void => {
    setter((prev) => (prev.includes(mod) ? prev.filter((m) => m !== mod) : [...prev, mod]));
  };

  function handleSubmit(event: SubmitEvent): void {
    event.preventDefault();
    const rawId = modelId().trim();
    const rawName = displayName().trim();
    const ctx = parseTokenCount(contextRaw());
    const out = parseTokenCount(outputRaw());
    const parsed = endpointModelSchema.safeParse({
      modelId: rawId,
      ...(rawName ? { displayName: rawName } : {}),
      ...(ctx !== null ? { contextWindow: ctx } : { contextWindow: null }),
      ...(out !== null ? { maxOutputTokens: out } : { maxOutputTokens: null }),
      reasoningLevels: [...reasoningLevels()],
      inputModalities: [...inputMods()],
      outputModalities: [...outputMods()],
      imageGeneration: imageGen(),
      toolCalls: toolCalls(),
    });
    if (!parsed.success) {
      setError(t('providers.endpoint.invalidModel'));
      return;
    }
    setError(undefined);
    props.onSubmit(parsed.data);
  }

  return (
    <form class="ura-model-spec-form" onSubmit={handleSubmit}>
      <div class="ura-model-spec-grid">
        <Input
          label={t('providers.endpoint.modelId')}
          placeholder="claude-sonnet-4-5"
          value={modelId()}
          readOnly={props.lockModelId}
          disabled={props.busy}
          onInput={setModelId}
        />
        <Input
          label={t('providers.detail.modelName')}
          placeholder="Claude Sonnet 4.5"
          value={displayName()}
          disabled={props.busy}
          onInput={setDisplayName}
        />
        <Input
          label={t('providers.detail.modelContext')}
          placeholder="200000"
          value={contextRaw()}
          disabled={props.busy}
          onInput={setContextRaw}
        />
        <Input
          label={t('providers.model.maxOutput')}
          placeholder="65536"
          value={outputRaw()}
          disabled={props.busy}
          onInput={setOutputRaw}
        />
      </div>

      <ReasoningChipInput
        label={t('providers.model.reasoningLevels')}
        values={reasoningLevels()}
        disabled={props.busy}
        onChange={setReasoningLevels}
      />

      <div class="ura-model-cap-section">
        <span class="ura-model-cap-heading">{t('providers.model.modalities')}</span>
        <div class="ura-mod-card">
          <div class="ura-mod-row">
            <span class="ura-mod-row-label">{t('providers.model.input')}</span>
            <fieldset class="ura-mod-rail border-0 m-0" aria-label={t('providers.model.inputCaps')}>
              <For each={ALL_MODALITIES}>
                {(mod) => {
                  const active = () => inputMods().includes(mod);
                  return (
                    <button
                      type="button"
                      aria-pressed={active() ? 'true' : 'false'}
                      disabled={props.busy}
                      class="ura-mod-seg"
                      data-active={active() ? 'true' : undefined}
                      onClick={() => toggleModality(setInputMods, mod)}
                    >
                      {modalityIcon(mod)}
                      <span>{modalityLabel(t, mod)}</span>
                    </button>
                  );
                }}
              </For>
            </fieldset>
          </div>
          <div class="ura-mod-row">
            <span class="ura-mod-row-label">{t('providers.model.output')}</span>
            <fieldset
              class="ura-mod-rail border-0 m-0"
              aria-label={t('providers.model.outputCaps')}
            >
              <For each={ALL_MODALITIES}>
                {(mod) => {
                  const active = () => outputMods().includes(mod);
                  return (
                    <button
                      type="button"
                      aria-pressed={active() ? 'true' : 'false'}
                      disabled={props.busy}
                      class="ura-mod-seg"
                      data-active={active() ? 'true' : undefined}
                      onClick={() => toggleModality(setOutputMods, mod)}
                    >
                      {modalityIcon(mod)}
                      <span>{modalityLabel(t, mod)}</span>
                    </button>
                  );
                }}
              </For>
            </fieldset>
          </div>
        </div>
      </div>

      <div class="ura-cap-switch-grid">
        <div class="ura-cap-switch-row">
          <div class="ura-cap-switch-copy">
            <span class="ura-cap-switch-title">{t('providers.model.toolCalls')}</span>
            <span class="ura-cap-switch-sub">{t('providers.model.toolCallsSub')}</span>
          </div>
          <Switch
            ariaLabel={t('providers.model.toolCalls')}
            checked={toolCalls()}
            disabled={props.busy}
            locale={props.locale}
            onChange={setToolCalls}
          />
        </div>
        <div class="ura-cap-switch-row">
          <div class="ura-cap-switch-copy">
            <span class="ura-cap-switch-title">{t('providers.model.imageGen')}</span>
            <span class="ura-cap-switch-sub">{t('providers.model.imageGenSub')}</span>
          </div>
          <Switch
            ariaLabel={t('providers.model.imageGen')}
            checked={imageGen()}
            disabled={props.busy}
            locale={props.locale}
            onChange={setImageGen}
          />
        </div>
      </div>

      <Show when={error()}>
        {(err) => (
          <p role="alert" class="m-0 text-caption text-safety-error-fg">
            {err()}
          </p>
        )}
      </Show>

      <div class="ura-model-spec-footer">
        <Show when={props.onDelete} fallback={<span />}>
          {(onDel) => (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              class="ura-model-bin-btn"
              ariaLabel={
                props.initial
                  ? t('providers.endpoint.removeModel', { model: props.initial.modelId })
                  : t('providers.model.removeTooltip')
              }
              title={t('providers.model.removeTooltip')}
              disabled={props.busy}
              onClick={() => onDel()()}
            >
              <Trash class="stroke-icon w-4 h-4" aria-hidden="true" />
            </Button>
          )}
        </Show>
        <div class={ACTIONS}>
          <Show when={props.onCancel}>
            {(onCancel) => (
              <Button
                variant="secondary"
                size="sm"
                disabled={props.busy}
                onClick={() => onCancel()()}
              >
                {t('providers.endpoint.cancel')}
              </Button>
            )}
          </Show>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            disabled={props.busy || !modelId().trim()}
          >
            {props.submitLabel}
          </Button>
        </div>
      </div>
    </form>
  );
}

const INITIAL_VISIBLE_MODELS = 15;
const LOAD_MORE_MODELS_STEP = 5;

/**
 * Unified Models section: header with `Auto-Fill` (`<Sparkles />`), inline filter search for large
 * lists, morphing dashed `+ Add model` container, progressive scroll lazy-loading (first 15, then
 * 5 at a time with shimmer skeleton rows), and inline `<Collapse />` edit accordions.
 */
export function ModelListSection(props: {
  readonly locale?: ProvidersPanelProps['locale'];
  readonly items: readonly UnifiedModelItem[];
  readonly busy: boolean;
  readonly readOnly?: boolean;
  readonly canFetch: boolean;
  readonly fetchLabelKey: 'providers.detail.autoFill' | 'providers.detail.findModels';
  readonly fetchDiffText?: string | null;
  readonly onFetch: () => void;
  readonly onToggleEnabled: (item: UnifiedModelItem, next: boolean) => void;
  readonly onAddModel: (entry: EndpointModel) => void;
  readonly onUpdateModel?: (entry: EndpointModel) => void;
  readonly onRemoveModel: (modelId: string) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [adding, setAdding] = createSignal(false);
  const [addVersion, setAddVersion] = createSignal(0);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [modelQuery, setModelQuery] = createSignal('');
  const [visibleCount, setVisibleCount] = createSignal(INITIAL_VISIBLE_MODELS);
  const [sentinelEl, setSentinelEl] = createSignal<HTMLDivElement | undefined>(undefined);

  const enabledCount = () => props.items.filter((m) => m.enabled).length;
  const itemMap = createMemo(() => new Map(props.items.map((m) => [m.modelId, m])));
  const filteredIds = createMemo(() => {
    const q = modelQuery().trim().toLowerCase();
    if (!q) return props.items.map((m) => m.modelId);
    return props.items
      .filter((m) => m.displayName.toLowerCase().includes(q) || m.modelId.toLowerCase().includes(q))
      .map((m) => m.modelId);
  });

  // Reset progressive batch window whenever search filter changes.
  createEffect(modelQuery, () => {
    setVisibleCount(INITIAL_VISIBLE_MODELS);
  });

  const visibleIds = createMemo(() => filteredIds().slice(0, visibleCount()));
  const remainingCount = () => Math.max(0, filteredIds().length - visibleIds().length);

  // Automatic scroll lazy-loading: first 15, then 5 at a time via IntersectionObserver.
  createEffect(
    () => ({ el: sentinelEl(), hasMore: remainingCount() > 0 }),
    ({ el, hasMore }) => {
      if (!el || !hasMore || typeof IntersectionObserver === 'undefined') return;
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          setVisibleCount((prev) => prev + LOAD_MORE_MODELS_STEP);
        },
        { rootMargin: '140px' },
      );
      observer.observe(el);
      return () => observer.disconnect();
    },
  );

  const heading = () =>
    t('providers.detail.modelsEnabled', {
      enabled: enabledCount(),
      total: props.items.length,
    });

  const ctxSummary = (item: UnifiedModelItem): string | null => {
    const ctx = formatContextWindow(item.contextWindow);
    const out = formatContextWindow(item.maxOutputTokens);
    if (ctx && out) return t('providers.model.ctxOut', { ctx, out });
    if (ctx) return t('providers.model.ctxOnly', { ctx });
    return null;
  };

  return (
    <PropertyGroup
      label={heading()}
      inset
      actions={
        <Show when={!props.readOnly && props.canFetch}>
          <Button
            variant="ghost"
            size="sm"
            locale={props.locale}
            disabled={props.busy}
            onClick={props.onFetch}
          >
            <Sparkles class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
            {t(props.fetchLabelKey)}
          </Button>
        </Show>
      }
    >
      <Show when={props.fetchDiffText}>
        {(text) => <p class="m-0 text-caption text-fg-secondary">{text()}</p>}
      </Show>

      {/* Stays while a query is active, so a query that now matches nothing can still be cleared. */}
      <Show when={props.items.length > 8 || modelQuery().length > 0}>
        <div class="ura-models-search">
          <Input
            label={t('providers.model.search', { count: props.items.length })}
            hideLabel
            placeholder={t('providers.model.search', { count: props.items.length })}
            value={modelQuery()}
            locale={props.locale}
            onInput={setModelQuery}
          />
        </div>
      </Show>

      <div class="ura-models-stack">
        <Show when={!props.readOnly}>
          <div class="ura-add-model-morph" data-open={adding() ? 'true' : undefined}>
            <button
              type="button"
              class="ura-add-model-trigger"
              disabled={props.busy}
              aria-expanded={adding() ? 'true' : 'false'}
              onClick={() => setAdding(true)}
            >
              <Plus class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
              <span>{t('providers.endpoint.addModel')}</span>
            </button>
            <Collapse open={adding()}>
              <Show when={adding()}>
                <div class="ura-model-add-form">
                  <Show when={addVersion() + 1} keyed>
                    {(_v) => (
                      <ModelSpecFields
                        locale={props.locale}
                        busy={props.busy}
                        submitLabel={t('providers.endpoint.addModel')}
                        onCancel={() => setAdding(false)}
                        onSubmit={(entry) => {
                          props.onAddModel(entry);
                          setAddVersion((v) => v + 1);
                          setAdding(false);
                        }}
                      />
                    )}
                  </Show>
                </div>
              </Show>
            </Collapse>
          </div>
        </Show>

        <Show
          when={filteredIds().length > 0}
          fallback={
            <p class={CAPTION}>
              {props.items.length === 0
                ? t('providers.detail.noModels')
                : t('providers.grid.empty')}
            </p>
          }
        >
          <ul class="ura-model-list" aria-label={t('providers.detail.models')}>
            <For each={visibleIds()}>
              {(modelId) => {
                const item = () => itemMap().get(modelId) as UnifiedModelItem;
                const summary = () => ctxSummary(item());
                const hasTools = () => Boolean(item().toolCalls);
                const hasReasoning = () => (item().reasoningLevels?.length ?? 0) > 0;
                const hasImage = () => item().inputModalities?.includes('image') === true;
                const hasAudio = () => item().inputModalities?.includes('audio') === true;
                const hasVideo = () => item().inputModalities?.includes('video') === true;
                const hasPdf = () => item().inputModalities?.includes('pdf') === true;
                const isEditing = () => !props.readOnly && editingId() === modelId;
                const panelId = createUniqueId();
                const toggleEdit = (): void => {
                  if (props.readOnly || props.busy) return;
                  setEditingId((prev) => (prev === modelId ? null : modelId));
                };

                return (
                  <li class="ura-model-card-item" data-open={isEditing() ? 'true' : undefined}>
                    <div class="ura-model-card-row">
                      <button
                        type="button"
                        class="ura-model-card-info"
                        disabled={props.readOnly}
                        aria-expanded={props.readOnly ? undefined : isEditing() ? 'true' : 'false'}
                        aria-controls={props.readOnly ? undefined : panelId}
                        onClick={toggleEdit}
                      >
                        <span class="ura-model-card-name">{item().displayName}</span>
                        <Show when={item().displayName !== modelId}>
                          <span class="ura-model-card-id">{modelId}</span>
                        </Show>
                      </button>

                      <div class="ura-model-card-caps">
                        <Show when={summary()}>
                          {(text) => <span class="ura-model-ctx-pill">{text()}</span>}
                        </Show>
                        <Show when={hasTools()}>
                          <span
                            role="img"
                            class="ura-model-cap-chip"
                            title={t('providers.model.toolCalls')}
                            aria-label={t('providers.model.toolCalls')}
                          >
                            <Wrench class="stroke-icon w-3 h-3" aria-hidden="true" />
                          </span>
                        </Show>
                        <Show when={hasReasoning()}>
                          <span
                            role="img"
                            class="ura-model-cap-chip"
                            title={t('providers.model.reasoningLevels')}
                            aria-label={t('providers.model.reasoningLevels')}
                          >
                            <Brain class="stroke-icon w-3 h-3" aria-hidden="true" />
                          </span>
                        </Show>
                        <Show when={hasImage()}>
                          <span
                            role="img"
                            class="ura-model-cap-chip"
                            title={t('providers.model.modalityImage')}
                            aria-label={t('providers.model.modalityImage')}
                          >
                            <ImageIcon class="stroke-icon w-3 h-3" aria-hidden="true" />
                          </span>
                        </Show>
                        <Show when={hasAudio()}>
                          <span
                            role="img"
                            class="ura-model-cap-chip"
                            title={t('providers.model.modalityAudio')}
                            aria-label={t('providers.model.modalityAudio')}
                          >
                            <Volume2 class="stroke-icon w-3 h-3" aria-hidden="true" />
                          </span>
                        </Show>
                        <Show when={hasVideo()}>
                          <span
                            role="img"
                            class="ura-model-cap-chip"
                            title={t('providers.model.modalityVideo')}
                            aria-label={t('providers.model.modalityVideo')}
                          >
                            <Video class="stroke-icon w-3 h-3" aria-hidden="true" />
                          </span>
                        </Show>
                        <Show when={hasPdf()}>
                          <span
                            role="img"
                            class="ura-model-cap-chip"
                            title={t('providers.model.modalityPdf')}
                            aria-label={t('providers.model.modalityPdf')}
                          >
                            <FileText class="stroke-icon w-3 h-3" aria-hidden="true" />
                          </span>
                        </Show>
                      </div>

                      <Show when={!props.readOnly}>
                        <div class="ura-model-card-controls">
                          <Switch
                            ariaLabel={t('providers.detail.modelEnabled', {
                              model: item().displayName,
                            })}
                            checked={item().enabled}
                            disabled={props.busy}
                            locale={props.locale}
                            onChange={(next) => props.onToggleEnabled(item(), next)}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            iconOnly
                            class="ura-model-edit-btn"
                            ariaLabel={t('providers.model.edit', { model: modelId })}
                            title={t('providers.model.edit', { model: modelId })}
                            ariaExpanded={isEditing()}
                            disabled={props.busy}
                            onClick={toggleEdit}
                          >
                            <Pencil class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </Show>
                    </div>

                    <Show when={!props.readOnly}>
                      <Collapse id={panelId} open={isEditing()} class="ura-divider-t">
                        <Show when={isEditing()}>
                          <div class="ura-model-edit-panel">
                            <ModelSpecFields
                              locale={props.locale}
                              initial={item()}
                              lockModelId
                              busy={props.busy}
                              submitLabel={t('providers.model.save')}
                              onSubmit={(entry) => {
                                (props.onUpdateModel ?? props.onAddModel)(entry);
                                setEditingId(null);
                              }}
                              onDelete={() => {
                                props.onRemoveModel(modelId);
                                setEditingId(null);
                              }}
                            />
                          </div>
                        </Show>
                      </Collapse>
                    </Show>
                  </li>
                );
              }}
            </For>
          </ul>

          <Show when={remainingCount() > 0}>
            <div
              ref={(el) => {
                setSentinelEl(el);
              }}
              class="ura-model-lazy-sentinel"
              aria-hidden="true"
            >
              <For each={Array.from({ length: Math.min(2, remainingCount()) })}>
                {() => (
                  <div class="ura-model-skeleton">
                    <div class="ura-model-skeleton-col">
                      <span class="ura-model-skeleton-bar ura-model-skeleton-title" />
                      <span class="ura-model-skeleton-bar ura-model-skeleton-id" />
                    </div>
                    <div class="ura-model-skeleton-right">
                      <span class="ura-model-skeleton-bar ura-model-skeleton-chip" />
                      <span class="ura-model-skeleton-bar ura-model-skeleton-switch" />
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </PropertyGroup>
  );
}

/**
 * Test connection for any available API-key or local provider, and Delete for custom endpoints.
 */
export function ProviderActions(
  props: ProvidersPanelProps & {
    readonly record: ProviderRecord;
    readonly busy: boolean;
  },
): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const [error, setError] = createSignal<string>();
  const providerId = (): string => props.record.providerId;
  const result = () => props.session.testResults()[providerId()];
  const canTest = (): boolean =>
    isEditableProvider(props.record) ||
    (props.record.available &&
      (props.record.accessMode === 'api_key' || props.record.accessMode === 'local'));

  return (
    <Show when={canTest()}>
      <section class="flex flex-col gap-2 mt-4">
        <div class={ACTIONS}>
          <Button
            variant="secondary"
            size="sm"
            disabled={props.busy}
            onClick={() => {
              void (async () => {
                setError(undefined);
                const tested = await props.session.testProvider(providerId());
                if (!tested) setError(endpointError(t, props.session.errorCode()));
              })();
            }}
          >
            {t(
              props.session.testingProviderId() === providerId()
                ? 'providers.endpoint.testing'
                : 'providers.endpoint.test',
            )}
          </Button>
          <Show when={props.record.kind === 'custom'}>
            <Button
              variant="destructive"
              size="sm"
              disabled={props.busy}
              onClick={() => {
                void (async () => {
                  setError(undefined);
                  await props.session.deleteEndpoint(providerId());
                  if (props.session.endpoints().some((item) => item.providerId === providerId())) {
                    setError(endpointError(t, props.session.errorCode()));
                  }
                })();
              }}
            >
              {t('providers.endpoint.delete')}
            </Button>
          </Show>
        </div>
        <Show when={error()}>
          <p role="alert" class="m-0 text-caption text-safety-error-fg">
            {error()}
          </p>
        </Show>
        <Show when={result()}>
          {(tested) => (
            <div role="status">
              <Badge tone={tested().ok ? 'success' : 'error'}>
                {tested().ok
                  ? tested().latencyMs === null
                    ? t('providers.endpoint.ok')
                    : t('providers.endpoint.okLatency', { latency: tested().latencyMs ?? 0 })
                  : endpointError(t, tested().errorCode)}
              </Badge>
            </div>
          )}
        </Show>
      </section>
    </Show>
  );
}

/**
 * Create a new custom endpoint or duplicate an existing provider. Shares the exact Configure
 * layout (Connection & Auth, 3-column Assigned Harnesses grid, Models with Find Models + Add Model)
 * and uses the floating StickySaveBar + 3-button leave guard instead of raw bottom buttons.
 */
export function EndpointEditor(
  props: ProvidersPanelProps & {
    readonly template?: ProviderRecord;
    readonly templateRoutes?: readonly ModelRouteRecord[];
    readonly onSaved?: (saved: ProviderRecord) => void;
    readonly onClose: () => void;
  },
): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const initialName = props.template
    ? duplicateDisplayName(props.template.displayName, props.session.providers())
    : '';
  const initialStyle: ProviderApiStyle =
    props.template?.compatibility === 'anthropic'
      ? 'anthropic'
      : (props.template?.apiStyle ?? 'openai');
  const initialUrl = props.template?.baseUrl ?? '';
  const initialBindings: readonly string[] = props.template
    ? providerBindingsOf(props.template)
    : [];

  const seedModels = (): UnifiedModelItem[] => {
    if (!props.template) return [];
    const byId = new Map<string, UnifiedModelItem>();
    for (const m of props.template.models) {
      byId.set(m.modelId, {
        modelId: m.modelId,
        displayName: m.displayName ?? m.modelId,
        contextWindow: m.contextWindow ?? null,
        maxOutputTokens: m.maxOutputTokens ?? null,
        reasoningLevels: m.reasoningLevels,
        inputModalities: m.inputModalities,
        outputModalities: m.outputModalities,
        imageGeneration: m.imageGeneration,
        toolCalls: m.toolCalls,
        enabled: true,
      });
    }
    for (const route of props.templateRoutes ?? []) {
      if (route.retired || byId.has(route.modelId)) continue;
      const inputModalities: ModelModality[] = route.capabilities.inputModalities
        ? [...route.capabilities.inputModalities]
        : route.capabilities.images === 'supported'
          ? ['text', 'image']
          : ['text'];
      byId.set(route.modelId, {
        modelId: route.modelId,
        displayName: route.displayName,
        contextWindow: route.contextWindow,
        maxOutputTokens: route.capabilities.maxOutputTokens ?? null,
        reasoningLevels:
          route.capabilities.reasoningLevels ??
          (route.capabilities.reasoningEffort === 'supported' ? ['low', 'medium', 'high'] : []),
        inputModalities,
        outputModalities: route.capabilities.outputModalities ?? ['text'],
        imageGeneration: route.capabilities.imageGeneration ?? false,
        toolCalls: route.capabilities.tools === 'supported',
        enabled: !route.hidden,
      });
    }
    return [...byId.values()];
  };

  const [name, setName] = createSignal(initialName);
  const [style, setStyle] = createSignal<ProviderApiStyle>(initialStyle);
  const [bindings, setBindings] = createSignal<readonly string[]>([...initialBindings]);
  const [url, setUrl] = createSignal(initialUrl);
  const [models, setModels] = createSignal<UnifiedModelItem[]>(seedModels());
  const [key, setKey] = createSignal('');
  const [saving, setSaving] = createSignal(false);
  const [probing, setProbing] = createSignal(false);
  const [probeStatus, setProbeStatus] = createSignal<string | null>(null);
  const [errorText, setErrorText] = createSignal<string>();
  // Set when save fails because no harness can carry the endpoint; shows the shared
  // "no harnesses" warning with its Open Harnesses action instead of a plain error line.
  const [missingHarness, setMissingHarness] = createSignal(false);
  const error = errorText;
  const setError = (message: string | undefined): void => {
    setMissingHarness(false);
    setErrorText(message);
  };
  const showMissingHarness = (): void => {
    setErrorText(undefined);
    setMissingHarness(true);
  };
  const [createdRecord, setCreatedRecord] = createSignal<ProviderRecord | undefined>(undefined);

  const busy = () => props.session.busy() || saving() || probing();

  const isDirty = (): boolean =>
    Boolean(props.template) ||
    name().trim().length > 0 ||
    url().trim().length > 0 ||
    key().length > 0 ||
    models().length > 0 ||
    style() !== initialStyle ||
    bindings().join(',') !== initialBindings.join(',');

  async function save(): Promise<boolean> {
    if (busy()) return false;
    if (!name().trim() || name().trim().length > 80) {
      setError(t('providers.endpoint.invalidName'));
      return false;
    }
    const baseUrl = url().trim();
    const invalidUrl = validateBaseUrl(baseUrl);
    if (invalidUrl) {
      setError(endpointError(t, invalidUrl));
      return false;
    }
    const activeOptions = installedHarnessOptions(props, t, style());
    const validBindings = bindings().filter((id) => activeOptions.some((o) => o.id === id));
    const chosenBindings =
      validBindings.length > 0 ? validBindings : activeOptions[0] ? [activeOptions[0].id] : [];
    const primaryUseWith = chosenBindings[0];
    if (!primaryUseWith) {
      showMissingHarness();
      return false;
    }
    if (models().length === 0) {
      setError(t('providers.endpoint.invalidModel'));
      return false;
    }

    setError(undefined);
    setSaving(true);
    try {
      const existingCreated = createdRecord();
      const input: CustomProviderUpsert = {
        ...(existingCreated
          ? { providerId: existingCreated.providerId as CustomProviderUpsert['providerId'] }
          : {}),
        displayName: name().trim(),
        apiStyle: style(),
        useWith: primaryUseWith,
        useWiths: [...chosenBindings],
        baseUrl,
        models: models().map(toEndpointModel),
        enabled: true,
      };
      const saved = await props.session.saveEndpoint(input);
      if (!saved) {
        const code = props.session.errorCode();
        if (code === 'unsupported_binding') showMissingHarness();
        else setError(endpointError(t, code));
        return false;
      }
      setCreatedRecord(saved);
      if (key().trim()) {
        const stored = await props.session.setKey(saved.providerId, key());
        if (!stored) {
          setError(endpointError(t, props.session.errorCode() ?? 'key_save_failed'));
          return false;
        }
      }
      if (props.onSaved) props.onSaved(saved);
      else props.onClose();
      return true;
    } finally {
      flush(() => setSaving(false));
    }
  }

  async function findModels(): Promise<void> {
    if (busy()) return;
    const baseUrl = url().trim();
    const invalidUrl = validateBaseUrl(baseUrl);
    if (invalidUrl) {
      setError(endpointError(t, invalidUrl));
      return;
    }
    setError(undefined);
    setProbeStatus(null);
    setProbing(true);
    try {
      const discovered = await props.session.probeModels({
        baseUrl,
        apiStyle: style(),
      });
      if (!discovered) {
        setError(endpointError(t, props.session.errorCode()));
        return;
      }
      const existingIds = new Set(models().map((m) => m.modelId));
      const added: UnifiedModelItem[] = [];
      for (const m of discovered) {
        if (existingIds.has(m.modelId)) continue;
        existingIds.add(m.modelId);
        added.push({
          modelId: m.modelId,
          displayName: m.displayName ?? m.modelId,
          contextWindow: m.contextWindow ?? null,
          enabled: true,
        });
      }
      if (added.length > 0) {
        setModels((prev) => [...prev, ...added]);
      }
      setProbeStatus(t('providers.card.modelsCount', { count: discovered.length }));
    } finally {
      setProbing(false);
    }
  }

  const upsertDraftModel = (entry: EndpointModel): void => {
    const nextItem: UnifiedModelItem = {
      modelId: entry.modelId,
      displayName: entry.displayName ?? entry.modelId,
      contextWindow: entry.contextWindow ?? null,
      maxOutputTokens: entry.maxOutputTokens ?? null,
      reasoningLevels: entry.reasoningLevels,
      inputModalities: entry.inputModalities,
      outputModalities: entry.outputModalities,
      imageGeneration: entry.imageGeneration,
      toolCalls: entry.toolCalls,
      enabled: true,
    };
    setModels((prev) => {
      const idx = prev.findIndex((m) => m.modelId === entry.modelId);
      if (idx >= 0) {
        return prev.map((m, i) => (i === idx ? { ...nextItem, enabled: m.enabled } : m));
      }
      return [...prev, nextItem];
    });
  };

  useLeaveGuard(
    () => isDirty(),
    save,
    () => saving(),
  );

  return (
    <div class="ura-provider-form-body flex flex-col gap-6">
      <PropertyGroup label={t('providers.detail.connection')} inset>
        <PropertyRow layout="stacked" label={t('providers.endpoint.name')}>
          <Input
            label={t('providers.endpoint.name')}
            hideLabel
            placeholder={t('providers.custom.namePlaceholder')}
            value={name()}
            disabled={busy()}
            onInput={setName}
          />
        </PropertyRow>
        <PropertyRow layout="stacked" label={t('providers.endpoint.apiKey')}>
          <Input
            label={t('providers.endpoint.apiKey')}
            hideLabel
            type="password"
            autocomplete="off"
            spellcheck={false}
            value={key()}
            disabled={busy()}
            onInput={setKey}
          />
        </PropertyRow>
        <PropertyRow layout="stacked" label={t('providers.detail.baseUrl')}>
          <Input
            label={t('providers.detail.baseUrl')}
            hideLabel
            type="url"
            placeholder={t('providers.custom.urlPlaceholder')}
            value={url()}
            disabled={busy()}
            onInput={setUrl}
          />
        </PropertyRow>
        <PropertyRow layout="stacked" label={t('providers.detail.apiStyle')}>
          <Select<ProviderApiStyle>
            label={t('providers.detail.apiStyle')}
            hideLabel
            locale={props.locale}
            value={style()}
            disabled={busy()}
            options={[
              { value: 'openai', label: t('providers.endpoint.openai') },
              { value: 'anthropic', label: t('providers.endpoint.anthropic') },
            ]}
            onChange={(next) => {
              setStyle(next);
              const nextOpts = installedHarnessOptions(props, t, next);
              const kept = bindings().filter((id) => nextOpts.some((o) => o.id === id));
              if (kept.length === 0 && nextOpts[0]) {
                setBindings([nextOpts[0].id]);
              } else {
                setBindings(kept);
              }
            }}
          />
        </PropertyRow>
      </PropertyGroup>

      <PropertyGroup label={t('providers.endpoint.assignedHarnesses')} inset>
        <AssignedHarnessesGrid
          {...props}
          style={style()}
          selected={bindings()}
          disabled={busy()}
          onChange={setBindings}
        />
      </PropertyGroup>

      <ModelListSection
        locale={props.locale}
        items={models()}
        busy={busy()}
        canFetch={true}
        fetchLabelKey="providers.detail.findModels"
        fetchDiffText={probeStatus()}
        onFetch={() => void findModels()}
        onToggleEnabled={(item, next) =>
          setModels((prev) =>
            prev.map((m) => (m.modelId === item.modelId ? { ...m, enabled: next } : m)),
          )
        }
        onAddModel={upsertDraftModel}
        onUpdateModel={upsertDraftModel}
        onRemoveModel={(id) => setModels((prev) => prev.filter((m) => m.modelId !== id))}
      />

      <Show when={error()}>
        <p role="alert" class="m-0 text-caption text-safety-error-fg">
          {error()}
        </p>
      </Show>
      {/* With no installed harness at all, the harness grid above already shows this alert. */}
      <Show when={missingHarness() && installedHarnessOptions(props, t, style()).length > 0}>
        <NoHarnessesAlert {...props} />
      </Show>

      <StickySaveBar
        visible={isDirty()}
        label={t('settings.unsaved.barLabel')}
        discardLabel={t('settings.unsaved.discard')}
        saveLabel={t('settings.unsaved.saveChanges')}
        busy={busy()}
        locale={props.locale}
        onDiscard={props.onClose}
        onSave={() => void save()}
      />
    </div>
  );
}
