import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import type { BadgeTone } from '../../components/primitives/Badge';
import { ArrowDown, ArrowUpDown } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export type GenUiVisualTone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'error';

/** Maps GenUI visual tones to canonical {@link BadgeTone} values. */
export function toGenUiBadgeTone(tone: GenUiVisualTone | undefined): BadgeTone {
  switch (tone) {
    case 'info':
      return 'info';
    case 'success':
      return 'success';
    case 'warning':
    case 'accent':
      return 'warning';
    case 'error':
      return 'error';
    default:
      return 'neutral';
  }
}

export interface GenUiArchitectureColumn {
  readonly title: string;
  readonly subtitle?: string;
  readonly tone?: GenUiVisualTone;
}

export interface GenUiArchitectureLayer {
  readonly title: string;
  readonly subtitle?: string;
  readonly tone?: GenUiVisualTone;
  readonly chips?: readonly string[];
  readonly bullets?: readonly string[];
  readonly columns?: readonly GenUiArchitectureColumn[];
  readonly connector?: 'down' | 'both' | 'none';
}

export interface GenUiArchitectureStackProps {
  readonly title?: string;
  readonly layers: readonly GenUiArchitectureLayer[];
  readonly caption?: string;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders an informational layered architecture / flow stack embedded via `<EmbeddedSection />`
 * with quiet hairline layers, optional chip lists, bullet lists, side-by-side column splits, and
 * directional connectors.
 */
export function GenUiArchitectureStack(props: GenUiArchitectureStackProps): JSX.Element {
  return (
    <EmbeddedSection title={props.title} caption={props.caption} onQuote={props.onQuote}>
      <div class="ura-genui-arch-stack">
        <For each={props.layers}>
          {(layer, index) => {
            const hasNext = () => index() < props.layers.length - 1;
            const connector = () => layer.connector ?? 'down';
            return (
              <>
                <Show
                  when={layer.columns && layer.columns.length > 0}
                  fallback={
                    <div class="ura-genui-arch-layer" data-tone={layer.tone ?? 'neutral'}>
                      <div class="ura-genui-arch-layer-title">{layer.title}</div>
                      <Show when={layer.subtitle}>
                        {(sub) => <div class="ura-genui-arch-layer-sub">{sub()}</div>}
                      </Show>
                      <Show when={layer.chips && layer.chips.length > 0}>
                        <div class="ura-genui-arch-chips">
                          <For each={layer.chips}>
                            {(chip) => <span class="ura-genui-arch-chip">{chip}</span>}
                          </For>
                        </div>
                      </Show>
                      <Show when={layer.bullets && layer.bullets.length > 0}>
                        <ul class="ura-genui-arch-bullets">
                          <For each={layer.bullets}>{(b) => <li>{b}</li>}</For>
                        </ul>
                      </Show>
                    </div>
                  }
                >
                  <div class="ura-genui-arch-cols">
                    <For each={layer.columns}>
                      {(col) => (
                        <div
                          class="ura-genui-arch-layer"
                          data-tone={col.tone ?? layer.tone ?? 'neutral'}
                        >
                          <div class="ura-genui-arch-layer-title">{col.title}</div>
                          <Show when={col.subtitle}>
                            {(sub) => <div class="ura-genui-arch-layer-sub">{sub()}</div>}
                          </Show>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={hasNext() && connector() !== 'none'}>
                  <div class="ura-genui-arch-conn" aria-hidden="true">
                    {connector() === 'both' ? <ArrowUpDown /> : <ArrowDown />}
                  </div>
                </Show>
              </>
            );
          }}
        </For>
      </div>
    </EmbeddedSection>
  );
}
