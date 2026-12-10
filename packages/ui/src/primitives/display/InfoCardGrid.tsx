import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { cn } from '../../lib/cn';

/** Semantic tint for an {@link InfoCardItem} icon squircle. */
export type InfoCardTone = 'neutral' | 'accent' | 'info' | 'success' | 'warning' | 'error';

/** Single informational tile inside {@link InfoCardGrid}. */
export interface InfoCardItem {
  readonly title: string;
  readonly subtitle?: string;
  readonly metric?: string;
  readonly metricContext?: string;
  readonly tone?: InfoCardTone;
  readonly icon?: () => JSX.Element;
}

/** Props for {@link InfoCardGrid}. */
export interface InfoCardGridProps {
  /** Optional summary pill chips rendered above the grid. */
  readonly chips?: readonly string[];
  /** Informational tiles arranged in a responsive grid. */
  readonly items: readonly InfoCardItem[];
  /** Optional layout classes merged onto the outer wrapper via `cn()`. */
  readonly class?: string;
}

/**
 * @primitive InfoCardGrid
 * @invariants
 * - Renders an informational multi-column tile grid (2–3 columns collapsing cleanly on narrow widths)
 *   with optional top summary chips, tinted `28×28px` icon squircles, muted subtitles, and bottom
 *   `tabular-nums` metric figures.
 * - Purely informational (zero fake click handlers or hover lifts on static tiles).
 * - Uses `cn()` from `packages/ui/src/lib/cn.ts` exclusively (zero `classList`, zero feature imports).
 * @consumers `GenUiInfoCardGrid`, Release / Workspace Snapshot views, Inspector overview grids
 */
export function InfoCardGrid(props: InfoCardGridProps): JSX.Element {
  return (
    <div data-info-card-grid="true" class={cn('ura-info-grid-wrap', props.class)}>
      <Show when={props.chips && props.chips.length > 0}>
        <div class="ura-chip-strip">
          <For each={props.chips}>{(chip) => <span class="ura-info-chip">{chip}</span>}</For>
        </div>
      </Show>

      <div class="ura-info-grid">
        <For each={props.items}>
          {(item) => (
            <div class="ura-info-tile">
              <div class="ura-info-tile-top">
                <Show when={item.icon}>
                  {(renderIcon) => (
                    <span
                      class="ura-icon-squircle"
                      data-tone={item.tone ?? 'neutral'}
                      aria-hidden="true"
                    >
                      {renderIcon()()}
                    </span>
                  )}
                </Show>
                <div class="ura-info-tile-copy">
                  <div class="ura-info-tile-title">{item.title}</div>
                  <Show when={item.subtitle}>
                    {(sub) => <div class="ura-info-tile-sub">{sub()}</div>}
                  </Show>
                </div>
              </div>

              <Show when={item.metric || item.metricContext}>
                <div class="ura-info-tile-metric">
                  <Show when={item.metric}>
                    {(metric) => <strong class="ura-info-tile-metric-val">{metric()}</strong>}
                  </Show>
                  <Show when={item.metricContext}>
                    {(ctx) => <span class="ura-info-tile-metric-ctx">{ctx()}</span>}
                  </Show>
                </div>
              </Show>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
