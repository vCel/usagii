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

/** Maximum snippet lines mounted in chat before truncating the preview (Copy still copies all). */
const DEFAULT_PREVIEW_LINES = 200;
const MAX_EXPANDED_LINES = 1000;

/**
 * Embedded GenUI `CodeSnippet` for code composed inside GenUI layouts (`Tabs`, `Card`, `Grid`)
 * with filename/language header, optional highlighted lines, one-click `Copy`, and `Quote`.
 */
export function GenUiCodeSnippet(props: GenUiCodeSnippetProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [copied, setCopied] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);

  const allLines = createMemo(() => props.code.replace(/\r\n/g, '\n').split('\n'));
  const lineLimit = createMemo(() => (expanded() ? MAX_EXPANDED_LINES : DEFAULT_PREVIEW_LINES));
  const visibleLines = createMemo(() => allLines().slice(0, lineLimit()));
  const hiddenLineCount = createMemo(() => Math.max(0, allLines().length - visibleLines().length));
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
            <For each={visibleLines()}>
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
        <Show when={hiddenLineCount() > 0}>
          <div class="flex items-center justify-between gap-2 px-3 py-1.5 border-t border-border-subtle text-caption text-fg-muted">
            <span>
              {`Showing ${visibleLines().length} of ${allLines().length} lines (${hiddenLineCount()} hidden) — Copy copies the full snippet.`}
            </span>
            <Show when={!expanded() && allLines().length > DEFAULT_PREVIEW_LINES}>
              <Button size="xs" variant="ghost" onClick={() => setExpanded(true)}>
                {allLines().length <= MAX_EXPANDED_LINES
                  ? `Show all ${allLines().length} lines`
                  : `Show first ${MAX_EXPANDED_LINES} lines`}
              </Button>
            </Show>
          </div>
        </Show>
      </div>
    </EmbeddedSection>
  );
}
