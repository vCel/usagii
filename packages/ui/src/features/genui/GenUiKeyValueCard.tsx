import { createSignal, For, type JSX, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { Check, Copy } from '../../primitives/icon';

export interface GenUiKeyValueItem {
  readonly k: string;
  readonly v: string;
}

export interface GenUiKeyValueCardProps {
  readonly title?: string;
  readonly items: readonly GenUiKeyValueItem[];
}

/**
 * Renders a GenUI `KeyValueCard` macro inside `<CollapsibleCard />` with stacked `8px` rows
 * and a one-click copy action.
 */
export function GenUiKeyValueCard(props: GenUiKeyValueCardProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [copied, setCopied] = createSignal(false);

  const handleCopy = (): void => {
    const serialized = props.items.map((item) => `${item.k}: ${item.v}`).join('\n');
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
    <div class="ura-genui-surface">
      <Show when={props.title || props.items.length > 0}>
        <div class="ura-genui-header">
          <Show when={props.title} fallback={<span />}>
            {(title) => <span class="ura-genui-title">{title()}</span>}
          </Show>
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
        </div>
      </Show>
      <Show
        when={props.items.length > 0}
        fallback={<p class="text-caption text-fg-muted m-0">{t('genui.kv.empty')}</p>}
      >
        <dl class="ura-genui-kv-list">
          <For each={props.items}>
            {(item) => (
              <div class="ura-genui-kv-row">
                <dt class="ura-genui-kv-key font-code text-caption text-fg-muted">{item.k}</dt>
                <dd class="ura-genui-kv-val font-ui text-body text-fg-primary m-0">{item.v}</dd>
              </div>
            )}
          </For>
        </dl>
      </Show>
    </div>
  );
}
