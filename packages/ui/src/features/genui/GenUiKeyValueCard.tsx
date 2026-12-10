import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { parseInlineBadgeSegments, stripInlineBadgeMarkup } from '../../lib/inline-badges';
import { Check, Copy } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiKeyValueItem {
  readonly k: string;
  readonly v: string;
}

export interface GenUiKeyValueCardProps {
  readonly title?: string;
  readonly items: readonly GenUiKeyValueItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders a GenUI `KeyValueCard` macro embedded via `<EmbeddedSection />` with hairline-divided
 * rows and a one-click copy action.
 */
export function GenUiKeyValueCard(props: GenUiKeyValueCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [copied, setCopied] = createSignal(false);

  const handleCopy = (): void => {
    const serialized = props.items
      .map((item) => `${item.k}: ${stripInlineBadgeMarkup(item.v)}`)
      .join('\n');
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(serialized).then(
        () => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        },
        () => undefined,
      );
    }
  };

  return (
    <EmbeddedSection
      title={props.title}
      onQuote={props.onQuote}
      actions={
        <Show when={props.items.length > 0}>
          <Button size="xs" variant="ghost" onClick={handleCopy}>
            {copied() ? (
              <Check class="w-3 h-3 stroke-icon" aria-hidden="true" />
            ) : (
              <Copy class="w-3 h-3 stroke-icon" aria-hidden="true" />
            )}
            <span>{copied() ? t('genui.copied') : t('genui.copy')}</span>
          </Button>
        </Show>
      }
    >
      <Show
        when={props.items.length > 0}
        fallback={<p class="text-caption text-fg-muted m-0">{t('genui.kv.empty')}</p>}
      >
        <dl class="ura-genui-kv-list">
          <For each={props.items}>
            {(item) => {
              const segments = createMemo(() => parseInlineBadgeSegments(item.v));
              return (
                <div class="ura-genui-kv-row">
                  <dt class="ura-genui-kv-key font-code text-caption text-fg-muted">{item.k}</dt>
                  <dd class="ura-genui-kv-val font-ui text-body text-fg-primary m-0">
                    <Show when={item.v.includes(':badge[')} fallback={item.v}>
                      <For each={segments()}>
                        {(seg) =>
                          seg.kind === 'badge' ? (
                            <span
                              class="ura-inline-badge"
                              data-tone={seg.badge.tone}
                              data-variant={seg.badge.variant}
                              data-shape={seg.badge.shape}
                            >
                              {seg.badge.label}
                            </span>
                          ) : (
                            seg.text
                          )
                        }
                      </For>
                    </Show>
                  </dd>
                </div>
              );
            }}
          </For>
        </dl>
      </Show>
    </EmbeddedSection>
  );
}
