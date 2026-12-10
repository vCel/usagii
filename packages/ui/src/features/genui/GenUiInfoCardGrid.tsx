import type { JSX } from '@solidjs/web';
import { InfoCardGrid, type InfoCardItem } from '../../primitives/display/InfoCardGrid';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';

export interface GenUiInfoCardGridProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly chips?: readonly string[];
  readonly items: readonly InfoCardItem[];
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

/** Renders an informational tile grid (`InfoCardGrid`) embedded via `<EmbeddedSection />`. */
export function GenUiInfoCardGrid(props: GenUiInfoCardGridProps): JSX.Element {
  return (
    <EmbeddedSection title={props.title} subtitle={props.subtitle} onQuote={props.onQuote}>
      <InfoCardGrid chips={props.chips} items={props.items} />
    </EmbeddedSection>
  );
}
