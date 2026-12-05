import { createUniqueId, type JSX } from 'solid-js';
import { Gauge } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { EffortPopover } from './EffortPopover';
import { effortIdAt, effortMeta } from './effort-levels';
import { HarnessIcon } from './harness-icons';
import { ModelPicker, type ModelPickerDataProps } from './ModelPicker';

export interface ModelEffortCapsuleProps extends ModelPickerDataProps {
  modelName?: string;
  effort: number;
  onEffortChange: (index: number) => void;
  effortDisabled?: boolean;
  pickerOpen: boolean;
  effortOpen: boolean;
  setPickerOpen: (open: boolean) => void;
  setEffortOpen: (open: boolean) => void;
  /**
   * `composer` (default): borderless buttons in the composer toolbar. `field`: one bordered pill
   * that sits as a form control (Settings › Subagents model rows).
   */
  surface?: 'composer' | 'field';
  /** Advertise the composer's Ctrl+T effort shortcut (default true; off outside the composer). */
  effortShortcut?: boolean;
  /** Disables both halves (e.g. while settings are still loading). */
  disabled?: boolean;
}

export function ModelEffortCapsule(props: ModelEffortCapsuleProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const pickerId = createUniqueId();
  const effortId = createUniqueId();
  let modelTrigger!: HTMLButtonElement;
  let effortTrigger!: HTMLButtonElement;
  const harness = () =>
    props.harnesses.find((item) => item.inUse) ??
    props.harnesses.find((item) => item.id === props.activeHarnessId);
  const modelName = () =>
    props.modelName ??
    props.models.find(
      (item) =>
        item.modelId === props.selectedModelId && item.providerId === props.selectedProviderId,
    )?.displayName;
  // Screen readers get "Model: X"; the visible tooltip is just the model's name.
  const modelLabel = () => {
    const name = modelName();
    return name
      ? t('chat.composer.model.trigger', { model: name })
      : t('chat.composer.model.label');
  };
  const modelTooltip = () => modelName() ?? t('chat.composer.model.label');
  const meta = () => effortMeta(effortIdAt(props.effort));
  const effortOff = () => props.effortDisabled === true || props.disabled === true;
  const shortcut = () => props.effortShortcut !== false && !effortOff();
  const openEffort = () => props.effortOpen && !effortOff();

  return (
    <div class="ura-cmp-capsule" data-surface={props.surface === 'field' ? 'field' : undefined}>
      <div class="ura-cmp-anchor ura-cmp-model-anchor">
        <button
          type="button"
          ref={modelTrigger}
          class="ura-cmp-capsule-btn"
          data-half="model"
          disabled={props.disabled}
          aria-haspopup="dialog"
          aria-expanded={props.pickerOpen}
          aria-controls={props.pickerOpen ? pickerId : undefined}
          aria-label={modelLabel()}
          title={modelTooltip()}
          onClick={() => {
            props.setEffortOpen(false);
            props.setPickerOpen(!props.pickerOpen);
          }}
        >
          <span class="ura-cmp-trigger-icon" aria-hidden="true">
            <HarnessIcon id={harness()?.id ?? ''} />
          </span>
          <span class="ura-cmp-capsule-model">{modelName() ?? t('chat.composer.model.label')}</span>
        </button>
        <ModelPicker
          id={pickerId}
          anchor={() => modelTrigger}
          harnesses={props.harnesses}
          activeHarnessId={props.activeHarnessId}
          models={props.models}
          selectedModelId={props.selectedModelId}
          selectedProviderId={props.selectedProviderId}
          onSelectTab={props.onSelectTab}
          onSelectModel={props.onSelectModel}
          onToggleFavorite={props.onToggleFavorite}
          onAddProvider={props.onAddProvider}
          onOpenHarnesses={props.onOpenHarnesses}
          open={props.pickerOpen}
          onClose={() => props.setPickerOpen(false)}
        />
      </div>
      <div class="ura-cmp-anchor">
        <button
          type="button"
          ref={effortTrigger}
          class="ura-cmp-capsule-btn"
          data-half="effort"
          disabled={effortOff()}
          aria-haspopup="dialog"
          aria-expanded={openEffort()}
          aria-controls={openEffort() ? effortId : undefined}
          aria-keyshortcuts={shortcut() ? 'Control+t' : undefined}
          aria-label={t('chat.composer.effort.trigger', { level: t(meta().labelKey) })}
          data-shortcut={shortcut() ? 'Ctrl+T' : undefined}
          data-tooltip={t(
            props.effortDisabled
              ? 'chat.composer.effort.unsupported'
              : 'chat.composer.effort.trigger',
            { level: t(meta().labelKey) },
          )}
          onClick={() => {
            props.setPickerOpen(false);
            props.setEffortOpen(!openEffort());
          }}
        >
          <span class={`ura-cmp-effort-label ${meta().toneClass}`}>{t(meta().labelKey)}</span>
          <span
            class={`ura-cmp-trigger-icon ura-cmp-effort-icon ${meta().toneClass}`}
            aria-hidden="true"
          >
            <Gauge />
          </span>
        </button>
        <EffortPopover
          id={effortId}
          anchor={() => effortTrigger}
          open={openEffort()}
          onClose={() => props.setEffortOpen(false)}
          value={props.effort}
          onChange={props.onEffortChange}
        />
      </div>
    </div>
  );
}
