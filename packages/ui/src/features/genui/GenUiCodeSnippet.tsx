import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Show } from 'solid-js';
import { Badge, Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { Check, Copy } from '../../primitives/icon';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiCodeSnippetProps {
  readonly filename?: string;
  readonly language?: string;
  readonly code: string;
  readonly highlightLines?: readonly number[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Embedded GenUI `CodeSnippet` for code composed inside GenUI layouts (`Tabs`, `Card`, `Grid`)
 * with filename/language header, optional highlighted lines, one-click `Copy`, and `Quote`.
 */
export function GenUiCodeSnippet(props: GenUiCodeSnippetProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [copied, setCopied] = createSignal(false);

  const lines = createMemo(() => props.code.replace(/\r\n/g, '\n').split('\n'));
  const highlighted = createMemo(() => new Set(props.highlightLines ?? []));

  const handleCopy = (): void => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(props.code).then(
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
      title={
        props.filename ? <span class="font-code text-caption">{props.filename}</span> : undefined
      }
      badge={<Show when={props.language}>{(lang) => <Badge tone="neutral">{lang()}</Badge>}</Show>}
      onQuote={props.onQuote}
      actions={
        <Button size="xs" variant="ghost" onClick={handleCopy}>
          {copied() ? (
            <Check class="w-3 h-3 stroke-icon" aria-hidden="true" />
          ) : (
            <Copy class="w-3 h-3 stroke-icon" aria-hidden="true" />
          )}
          <span>{copied() ? t('genui.copied') : t('genui.copy')}</span>
        </Button>
      }
    >
      <div class="ura-genui-snippet-box">
        <SmartScrollArea viewportClass="overflow-x-auto">
          <div class="ura-genui-snippet-lines">
            <For each={lines()}>
              {(line, idx) => (
                <div
                  class="ura-genui-snippet-line"
                  data-highlighted={highlighted().has(idx() + 1) ? 'true' : undefined}
                >
                  <span class="ura-genui-snippet-ln" aria-hidden="true">
                    {idx() + 1}
                  </span>
                  <code class="ura-genui-snippet-code">{line || ' '}</code>
                </div>
              )}
            </For>
          </div>
        </SmartScrollArea>
      </div>
    </EmbeddedSection>
  );
}
