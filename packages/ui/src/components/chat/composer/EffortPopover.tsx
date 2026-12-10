import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { ComposerPopover } from './ComposerPopover';
import { EffortSlider, type EffortSliderProps } from './EffortSlider';
import {
  clampEffortIndex,
  EFFORT_LEVELS,
  EFFORT_MAX_INDEX,
  effortIdAt,
  effortMeta,
} from './effort-levels';

export interface EffortPopoverProps extends EffortSliderProps {
  open: boolean;
  onClose: () => void;
  anchor?: () => HTMLElement | undefined;
  id?: string;
  align?: 'start' | 'end';
  placement?: 'up' | 'down';
  showShortcut?: boolean;
}

export function EffortPopover(props: EffortPopoverProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const meta = () => effortMeta(effortIdAt(props.value));
  return (
    <ComposerPopover
      open={props.open}
      onClose={props.onClose}
      anchor={props.anchor}
      id={props.id}
      align={props.align}
      placement={props.placement}
      role="dialog"
      label={t('chat.composer.effort.label')}
      class="ura-cmp-effort-pop"
      focusFirst={(surface) => surface.querySelector<HTMLElement>('[role="slider"]')?.focus()}
    >
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-baseline gap-2">
          <span class="ura-cmp-effort-title">{t('chat.composer.effort.label')}</span>
          <Show when={meta()} keyed>
            {(level) => (
              <span class={`ura-cmp-effort-level ${level.toneClass}`}>{t(level.labelKey)}</span>
            )}
          </Show>
        </div>
        <Show when={props.showShortcut !== false}>
          <kbd class="ura-cmp-kbd">{t('chat.composer.effort.shortcut')}</kbd>
        </Show>
      </div>
      <EffortSlider value={props.value} onChange={props.onChange} />
      <div class="ura-effort-ticks">
        <For each={EFFORT_LEVELS}>
          {(level, index) => (
            <button
              type="button"
              class="ura-effort-tick"
              style={{ '--ura-effort-dot': index() / EFFORT_MAX_INDEX }}
              aria-label={t(level.labelKey)}
              aria-current={index() === clampEffortIndex(props.value) ? 'true' : 'false'}
              onClick={() => props.onChange(index())}
            >
              {t(level.tickKey)}
            </button>
          )}
        </For>
      </div>
    </ComposerPopover>
  );
}
