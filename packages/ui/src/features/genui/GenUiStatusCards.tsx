import { For, type JSX, Show } from 'solid-js';
import { sanitizeExternalHref } from '../../lib/markdown';
import { ExternalLink } from '../../primitives/icon';
import type { GenUiVisualTone } from './GenUiArchitectureStack';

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
}

/**
 * Renders stacked comparison/status items with slim tone tags, summaries, bullets, and safe
 * allowlisted external links.
 */
export function GenUiStatusCards(props: GenUiStatusCardsProps): JSX.Element {
  return (
    <div class="ura-genui-surface">
      <Show when={props.title}>{(title) => <div class="ura-genui-title">{title()}</div>}</Show>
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
                    {(b) => (
                      <span class="ura-genui-tag" data-tone={item.tone ?? 'neutral'}>
                        {b()}
                      </span>
                    )}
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
    </div>
  );
}
