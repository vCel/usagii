import type { JSX } from '@solidjs/web';

export interface ComposerContextRingProps {
  readonly label: string;
  readonly circumference: number;
  readonly dashOffset: number;
}

/** Compact circular SVG meter showing estimated context-window utilization. */
export function ComposerContextRing(props: ComposerContextRingProps): JSX.Element {
  return (
    <span role="img" aria-label={props.label} data-tooltip={props.label} class="ura-cmp-pill">
      <svg viewBox="0 0 24 24" class="ura-chat-context-ring" aria-hidden="true">
        <circle
          cx="12"
          cy="12"
          r="8"
          fill="none"
          class="text-element-fill-selected"
          stroke="currentColor"
          stroke-width="2.5"
        />
        <circle
          cx="12"
          cy="12"
          r="8"
          fill="none"
          class="text-accent-fg"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-dasharray={String(props.circumference)}
          stroke-dashoffset={String(props.dashOffset)}
          transform="rotate(-90 12 12)"
        />
      </svg>
    </span>
  );
}
