import { For, type JSX, Show } from 'solid-js';
import { ArrowDown, ArrowUpDown } from '../../primitives/icon';

export type GenUiVisualTone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'error';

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
}

/**
 * Renders a layered architecture / flow stack with tinted layer cards, optional chip lists,
 * bullet lists, side-by-side column splits, and directional connectors.
 */
export function GenUiArchitectureStack(props: GenUiArchitectureStackProps): JSX.Element {
  return (
    <div class="ura-genui-surface">
      <Show when={props.title}>{(title) => <div class="ura-genui-title">{title()}</div>}</Show>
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
      <Show when={props.caption}>{(cap) => <p class="ura-genui-caption m-0">{cap()}</p>}</Show>
    </div>
  );
}
