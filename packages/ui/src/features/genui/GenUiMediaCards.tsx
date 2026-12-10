import type { JSX } from '@solidjs/web';
import { For } from 'solid-js';
import { cn } from '../../lib/cn';
import { MediaCard, type MediaCardProps } from '../../primitives/display/MediaCard';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export type GenUiMediaCardItem = Omit<MediaCardProps, 'onAction' | 'class'>;

export interface GenUiMediaCardsProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly layout?: 'carousel' | 'stack' | 'grid';
  readonly items: readonly GenUiMediaCardItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/**
 * Renders composable, content-agnostic `<MediaCard />` items (`overlay`, `split`, or `compact`)
 * embedded via `<EmbeddedSection />` in a horizontal strip, stack, or grid.
 */
export function GenUiMediaCards(props: GenUiMediaCardsProps): JSX.Element {
  const layoutClass = (): string => {
    switch (props.layout) {
      case 'carousel':
        return 'ura-genui-media-carousel';
      case 'grid':
        return 'ura-genui-media-grid';
      default:
        return 'ura-genui-media-stack';
    }
  };

  return (
    <EmbeddedSection title={props.title} subtitle={props.subtitle} onQuote={props.onQuote}>
      <div class={cn(layoutClass())}>
        <For each={props.items}>
          {(item) => (
            <MediaCard
              variant={item.variant ?? (props.layout === 'carousel' ? 'overlay' : 'split')}
              src={item.src}
              alt={item.alt}
              title={item.title}
              subtitle={item.subtitle}
              badge={item.badge}
              chips={item.chips}
              href={item.href}
            />
          )}
        </For>
      </div>
    </EmbeddedSection>
  );
}
