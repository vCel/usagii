import { For, type JSX, Show } from 'solid-js';
import type { GenUiVisualTone } from './GenUiArchitectureStack';

export interface GenUiMetricBarItem {
  readonly label: string;
  readonly value: number;
  readonly display?: string;
  readonly tone?: GenUiVisualTone;
}

export interface GenUiMetricBarsProps {
  readonly title?: string;
  readonly items: readonly GenUiMetricBarItem[];
  readonly caption?: string;
}

/**
 * Renders labeled horizontal percentage/allocation bars with right-aligned tabular figures and an
 * optional footnote caption.
 */
export function GenUiMetricBars(props: GenUiMetricBarsProps): JSX.Element {
  return (
    <div class="ura-genui-surface">
      <Show when={props.title}>{(title) => <div class="ura-genui-title">{title()}</div>}</Show>
      <div class="ura-genui-bars">
        <For each={props.items}>
          {(item) => {
            const pct = () => Math.max(0, Math.min(100, item.value));
            const displayValue = () => item.display ?? `${Math.round(pct())}%`;
            return (
              <div class="ura-genui-bar-row">
                <div class="ura-genui-bar-head">
                  <span class="ura-genui-bar-label">{item.label}</span>
                  <span class="ura-genui-bar-val">{displayValue()}</span>
                </div>
                <div class="ura-genui-bar-track" aria-hidden="true">
                  <div
                    class="ura-genui-bar-fill"
                    data-tone={item.tone ?? 'info'}
                    style={{ '--ura-genui-bar-w': `${pct()}%` }}
                  />
                </div>
              </div>
            );
          }}
        </For>
      </div>
      <Show when={props.caption}>{(cap) => <p class="ura-genui-caption m-0">{cap()}</p>}</Show>
    </div>
  );
}
