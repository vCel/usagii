import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';

/** Props for {@link OrbitalIconSpinner}. */
export interface OrbitalIconSpinnerProps {
  /** Whether the orbital kinetic arc is actively spinning around the icon. */
  readonly active: boolean;
  readonly class?: string;
  readonly children: JSX.Element;
}

/**
 * @primitive OrbitalIconSpinner
 * @invariants
 * - Wraps any icon child inside a `24×24px` container with a kinetic dual-arc SVG orbit when `active` is `true`.
 * - Uses only `--ura-*` CSS classes (`.ura-orbital-*`) — zero raw colors, lengths, or domain imports.
 * - Cleanly hides the orbital ring when `active` is `false`, leaving the centered icon calm for work contexts.
 * @consumers `ThinkingBlock`, future subagent/job status indicators
 */
export function OrbitalIconSpinner(props: OrbitalIconSpinnerProps): JSX.Element {
  return (
    <span
      class={cn('ura-orbital-spinner', props.class)}
      data-active={props.active ? 'true' : 'false'}
      aria-hidden="true"
    >
      <Show when={props.active}>
        <svg class="ura-orbital-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <circle class="ura-orbital-track" cx="12" cy="12" r="9.5" />
          <g class="ura-orbital-arc">
            <circle class="ura-orbital-dash" cx="12" cy="12" r="9.5" />
          </g>
          <g class="ura-orbital-dot-orbit">
            <circle class="ura-orbital-dot" cx="12" cy="2.5" r="1.35" />
          </g>
        </svg>
      </Show>
      <span class="ura-orbital-icon">{props.children}</span>
    </span>
  );
}
