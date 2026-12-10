import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { type DetentOption, DetentSlider } from '../../../primitives/controls/DetentSlider';
import { usePrimitiveTranslate } from '../../primitives/shared';
import { clampEffortIndex, EFFORT_LEVELS, effortIdAt, effortMeta } from './effort-levels';

export interface EffortSliderProps {
  value: number;
  onChange: (index: number) => void;
}

/**
 * Composer reasoning-effort slider backed by the generic `<DetentSlider />` primitive.
 */
export function EffortSlider(props: EffortSliderProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const index = () => clampEffortIndex(props.value);
  const meta = () => effortMeta(effortIdAt(index()));

  const options = (): readonly DetentOption[] =>
    EFFORT_LEVELS.map((level) => ({
      id: level.id,
      label: t(level.labelKey),
    }));

  const tone = () => {
    const id = meta().id;
    return id === 'default' ||
      id === 'low' ||
      id === 'medium' ||
      id === 'high' ||
      id === 'xhigh' ||
      id === 'max'
      ? id
      : 'default';
  };

  return (
    <Show when={options().length > 0}>
      <DetentSlider
        ariaLabel={t('chat.composer.effort.label')}
        options={options()}
        value={index()}
        tone={tone()}
        sparkles={meta().sparkles}
        hideTicks
        onChange={props.onChange}
      />
    </Show>
  );
}
