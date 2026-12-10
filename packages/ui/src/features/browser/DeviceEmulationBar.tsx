import type { JSX } from '@solidjs/web';
import { createSignal } from 'solid-js';
import { SegmentedControl } from '../../components/primitives/SegmentedControl';
import { Select } from '../../components/primitives/Select';
import {
  UNIVERSAL_PILL_FIELD_CLASS,
  usePrimitiveTranslate,
} from '../../components/primitives/shared';
import type { CatalogKey, SupportedLocale } from '../../i18n/types';
import {
  PREVIEW_SIZE_MAX,
  PREVIEW_SIZE_MIN,
  type PreviewSession,
  RESPONSIVE_PREVIEW_ID,
  UI_DEVICE_PRESET_GROUPS,
} from '../../lib/preview-session';
import { PillButton } from '../../primitives/controls/PillButton';
import { UnstyledInput } from '../../primitives/controls/UnstyledInput';
import { Hand, Monitor, Moon, RotateCwSquare, Sun } from '../../primitives/icon';

type Scheme = 'system' | 'light' | 'dark';
type Dimension = 'width' | 'height';

/** Viewport controls for the browser pane. Built-in Select & SegmentedControl own dropdown & scheme styling. */
export function DeviceEmulationBar(props: {
  readonly id: string;
  readonly session: PreviewSession;
  readonly locale?: SupportedLocale;
  readonly paneSize?: { readonly width: number; readonly height: number };
  readonly fitScale: number;
  readonly disabled: boolean;
  readonly scheme: Scheme;
  readonly schemeDisabled: boolean;
  readonly onSchemeChange: (scheme: Scheme) => void;
}): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const device = () => props.session.device();
  const responsive = () => device().presetId === RESPONSIVE_PREVIEW_ID;
  const presetLabel = () => t(device().labelKey as CatalogKey);
  const dimension = (axis: Dimension) => {
    if (responsive() && props.paneSize) return props.paneSize[axis];
    return axis === 'width' ? device().viewportWidth : device().viewportHeight;
  };
  const presetOptions = () =>
    UI_DEVICE_PRESET_GROUPS.flatMap((group) =>
      group.presets.map((item) => ({
        value: item.presetId,
        label: t(item.labelKey as CatalogKey),
        group: t(group.labelKey),
        detail:
          item.presetId === RESPONSIVE_PREVIEW_ID
            ? t('preview.device.fitPane')
            : `${item.viewportWidth} × ${item.viewportHeight}`,
      })),
    );

  function SizeInput(input: { readonly axis: Dimension }): JSX.Element {
    const value = () => dimension(input.axis);
    const [draft, setDraft] = createSignal<string>();
    const reset = (field: HTMLInputElement) => {
      setDraft(undefined);
      field.value = String(value());
    };
    const commit = (field: HTMLInputElement) => {
      if (draft() !== undefined && field.valueAsNumber !== value()) {
        const other = dimension(input.axis === 'width' ? 'height' : 'width');
        const bounded = Math.max(PREVIEW_SIZE_MIN, Math.min(PREVIEW_SIZE_MAX, other));
        const measured = field.valueAsNumber;
        props.session.setDeviceSize(
          input.axis === 'width' ? measured : bounded,
          input.axis === 'height' ? measured : bounded,
        );
      }
      reset(field);
    };
    return (
      <UnstyledInput
        type="number"
        inputmode="numeric"
        min={PREVIEW_SIZE_MIN}
        max={PREVIEW_SIZE_MAX}
        step="1"
        aria-label={t(input.axis === 'width' ? 'preview.device.width' : 'preview.device.height')}
        disabled={props.disabled}
        variant="bare-numeric"
        value={draft() ?? value()}
        onInput={(event) => setDraft(event.currentTarget.value)}
        onBlur={(event) => commit(event.currentTarget)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            commit(event.currentTarget);
          } else if (event.key === 'Escape' && draft() !== undefined) {
            event.stopPropagation();
            reset(event.currentTarget);
          }
        }}
      />
    );
  }

  const schemeOptions = [
    { value: 'system', label: 'preview.device.schemeAuto', icon: Monitor },
    { value: 'light', label: 'preview.browser.themeLight', icon: Sun },
    { value: 'dark', label: 'preview.browser.themeDark', icon: Moon },
  ] as const;

  return (
    <div id={props.id} class="ura-emulation-bar ura-divider-b" data-device-emulation-bar="true">
      <div class="ura-emulation-preset">
        <Select
          compact
          hideLabel
          label={t('preview.device.label')}
          value={device().presetId}
          displayValue={presetLabel()}
          menuMinWidth={248}
          options={presetOptions()}
          disabled={props.disabled}
          locale={props.locale}
          onChange={(presetId) => props.session.selectDevice(presetId)}
        />
      </div>
      <div class={`ura-emulation-size ${UNIVERSAL_PILL_FIELD_CLASS} border-border-subtle`}>
        <SizeInput axis="width" />
        <span aria-hidden="true" class="text-caption text-fg-muted">
          ×
        </span>
        <SizeInput axis="height" />
      </div>
      <PillButton
        compact
        iconOnly
        variant="secondary"
        ariaLabel={t('preview.device.rotate')}
        title={t('preview.device.rotate')}
        disabled={props.disabled || responsive()}
        onClick={() => props.session.rotateDevice()}
      >
        <RotateCwSquare aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
      </PillButton>
      <PillButton
        compact
        iconOnly
        variant="secondary"
        ariaLabel={t('preview.device.touch')}
        title={t('preview.device.touch')}
        ariaPressed={device().hasTouch}
        disabled={props.disabled}
        onClick={() => props.session.toggleTouch()}
      >
        <Hand aria-hidden="true" class="size-3 shrink-0 stroke-icon" />
      </PillButton>
      <span
        class="ura-emulation-scale shrink-0 font-code text-caption text-fg-muted"
        title={t('preview.device.scale')}
      >
        <span class="sr-only">{t('preview.device.scale')} </span>
        {new Intl.NumberFormat(props.locale, { style: 'percent' }).format(props.fitScale)}
      </span>
      <div class="ura-emulation-scheme text-caption">
        <SegmentedControl<Scheme>
          compact
          ariaLabel={t('preview.browser.theme')}
          options={schemeOptions.map((option) => ({
            value: option.value,
            label: (
              <>
                <option.icon
                  aria-hidden="true"
                  class="ura-emulation-scheme-icon size-3 stroke-icon"
                />
                <span class="ura-emulation-scheme-label">{t(option.label)}</span>
              </>
            ),
          }))}
          value={props.scheme}
          disabled={props.disabled || props.schemeDisabled}
          onChange={props.onSchemeChange}
        />
      </div>
    </div>
  );
}
