import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiStatRowItem {
  readonly value: string;
  readonly label: string;
  readonly delta?: string;
  readonly deltaDir?: 'up' | 'down' | 'flat';
}

export interface GenUiStatRowProps {
  readonly title?: string;
  readonly items: readonly GenUiStatRowItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders an informational flush KPI strip (`StatRow`) embedded via `<EmbeddedSection />` with
 * `1px` vertical hairline dividers, large `tabular-nums` figures, and inline semantic deltas.
 */
export function GenUiStatRow(props: GenUiStatRowProps): JSX.Element {
  return (
    <EmbeddedSection title={props.title} onQuote={props.onQuote}>
      <div class="ura-genui-stat-row">
        <For each={props.items}>
          {(item) => (
            <div class="ura-genui-stat-cell">
              <span class="ura-genui-stat-value">{item.value}</span>
              <span class="ura-genui-stat-sub">
                <span>{item.label}</span>
                <Show when={item.delta}>
                  {(delta) => (
                    <span class="ura-genui-stat-delta" data-dir={item.deltaDir ?? 'flat'}>
                      {delta()}
                    </span>
                  )}
                </Show>
              </span>
            </div>
          )}
        </For>
      </div>
    </EmbeddedSection>
  );
}
