import type { JSX } from '@solidjs/web';
import { cn } from '../../lib/cn';
import { ChevronLeft } from '../icon';

export interface SubpageBackButtonProps {
  /** Label of the parent view being returned to (e.g. "Providers"). */
  readonly label: string;
  readonly onClick: () => void;
  readonly class?: string;
}

/**
 * @primitive SubpageBackButton
 * @invariants
 * - Reusable borderless ghost pill (`9999px`) with a leading `<ChevronLeft />` icon and parent-page
 *   label for returning from any settings or workspace sub-page.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers ProvidersPanel (Add Provider & Custom Endpoint sub-pages), planned Extensions & Subagents sub-pages.
 */
export function SubpageBackButton(props: SubpageBackButtonProps): JSX.Element {
  return (
    <button
      type="button"
      class={cn('ura-subpage-back-btn ura-pressable', props.class)}
      onClick={() => props.onClick()}
    >
      <ChevronLeft class="stroke-icon w-3.5 h-3.5" aria-hidden="true" />
      <span>{props.label}</span>
    </button>
  );
}
