import type { JSX } from '@solidjs/web';
import { For, Show } from 'solid-js';
import { Badge } from '../../components/primitives';
import { sanitizeExternalHref } from '../../lib/markdown';
import { ExternalLink } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import { type GenUiVisualTone, toGenUiBadgeTone } from './GenUiArchitectureStack';

export interface GenUiStatusCardItem {
  readonly title: string;
  readonly badge?: string;
  readonly tone?: GenUiVisualTone;
  readonly description?: string;
  readonly bullets?: readonly string[];
  readonly linkLabel?: string;
  readonly linkUrl?: string;
}

export interface GenUiStatusCardsProps {
  readonly title?: string;
  readonly items: readonly GenUiStatusCardItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders hairline-divided stacked comparison/status items embedded via `<EmbeddedSection />`
 * using canonical `<Badge />` tags and safe allowlisted external links (when `linkUrl` is present).
 */
export function GenUiStatusCards(props: GenUiStatusCardsProps): JSX.Element {
  return (
    <EmbeddedSection title={props.title} onQuote={props.onQuote}>
      <div class="ura-genui-status-list">
        <For each={props.items}>
          {(item) => {
            const safeHref = () => {
              const href = sanitizeExternalHref(item.linkUrl);
              // `#fragment` hrefs are same-document anchors, not external card links.
              return href && !href.startsWith('#') ? href : null;
            };
            return (
              <div class="ura-genui-status-item">
                <div class="ura-genui-status-head">
                  <span class="ura-genui-status-title">{item.title}</span>
                  <Show when={item.badge}>
                    {(b) => <Badge tone={toGenUiBadgeTone(item.tone)}>{b()}</Badge>}
                  </Show>
                </div>
                <Show when={item.description}>
                  {(desc) => <p class="ura-genui-status-desc m-0">{desc()}</p>}
                </Show>
                <Show when={item.bullets && item.bullets.length > 0}>
                  <ul class="ura-genui-status-bullets">
                    <For each={item.bullets}>{(b) => <li>{b}</li>}</For>
                  </ul>
                </Show>
                <Show when={safeHref()}>
                  {(href) => (
                    <a
                      class="ura-genui-status-link"
                      href={href()}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span>{item.linkLabel || href()}</span>
                      <ExternalLink class="w-3 h-3 shrink-0" aria-hidden="true" />
                    </a>
                  )}
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </EmbeddedSection>
  );
}
