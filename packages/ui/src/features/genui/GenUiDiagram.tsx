import { render as renderPele } from 'pele';
import { createMemo, createSignal, type JSX, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { Check, Code, Copy } from '../../primitives/icon';

export interface GenUiDiagramProps {
  readonly kind: 'flowchart' | 'sequence' | 'er';
  readonly code: string;
}

/**
 * Renders a `Diagram` macro via Pele (`obsidianmd/pele`, MIT) as a synchronous, CSS-variable-themed
 * SVG supporting every Mermaid 12.1 diagram type, with `Visual` / `Source` toggle and copyable
 * source. External images and links are disabled to preserve Usagii's zero-beacon security model.
 */
export function GenUiDiagram(props: GenUiDiagramProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [showSource, setShowSource] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  const renderedSvg = createMemo<string | null>(() => {
    const src = props.code.trim();
    if (!src) return null;
    try {
      const result = renderPele(src, { images: false, links: false });
      return result.svg;
    } catch {
      return null;
    }
  });

  const canRenderVisual = (): boolean => renderedSvg() !== null;

  const kindLabel = (): string => {
    switch (props.kind) {
      case 'sequence':
        return t('genui.diagram.sequence');
      case 'er':
        return t('genui.diagram.er');
      default:
        return t('genui.diagram.flowchart');
    }
  };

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
    <div class="ura-genui-surface">
      <div class="ura-genui-header">
        <span class="ura-genui-tag" data-tone="neutral">
          {kindLabel()}
        </span>
        <div class="flex items-center gap-1">
          <Show when={canRenderVisual()}>
            <Button size="xs" variant="ghost" onClick={() => setShowSource((prev) => !prev)}>
              <Code class="w-3 h-3 stroke-icon" aria-hidden="true" />
              <span>
                {showSource() ? t('genui.diagram.viewVisual') : t('genui.diagram.viewSource')}
              </span>
            </Button>
          </Show>
          <Button size="xs" variant="ghost" onClick={handleCopy}>
            {copied() ? (
              <Check class="w-3 h-3 stroke-icon" aria-hidden="true" />
            ) : (
              <Copy class="w-3 h-3 stroke-icon" aria-hidden="true" />
            )}
            <span>{copied() ? t('genui.copied') : t('genui.copy')}</span>
          </Button>
        </div>
      </div>

      <Show
        when={!showSource() && renderedSvg()}
        fallback={
          <pre class="ura-genui-code-block font-code text-caption text-fg-secondary">
            <code>{props.code}</code>
          </pre>
        }
      >
        {(svg) => (
          <div class="ura-genui-diagram-viewport">
            <SmartScrollArea viewportClass="overflow-x-auto">
              <div
                class="ura-genui-pele-host"
                role="img"
                aria-label={t('genui.diagram.ariaLabel', { kind: kindLabel() })}
                innerHTML={svg()}
              />
            </SmartScrollArea>
          </div>
        )}
      </Show>
    </div>
  );
}
