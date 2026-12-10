import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { ProgressBar } from '../../primitives/display/ProgressBar';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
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
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders informational labeled horizontal percentage/allocation bars embedded via
 * `<EmbeddedSection />` and `<ProgressBar />` (zero inline styles in features).
 */
export function GenUiMetricBars(props: GenUiMetricBarsProps): JSX.Element {
  return (
    <EmbeddedSection title={props.title} caption={props.caption} onQuote={props.onQuote}>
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
                <ProgressBar value={pct()} tone={item.tone ?? 'info'} ariaLabel={item.label} />
              </div>
            );
          }}
        </For>
      </div>
    </EmbeddedSection>
  );
}
