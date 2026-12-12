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
 * - Wraps any icon child inside a `28×28px` container with a kinetic dual-arc SVG orbit (`r="12.25"`, `14px` centered glyph for clear breathing room) when `active` is `true`.
 * - Uses only `--ura-*` CSS classes (`.ura-orbital-*`) — zero raw colors, lengths, or domain imports.
 * - Cleanly hides the orbital ring when `active` is `false`, leaving the centered icon calm for work contexts.
 * @consumers `ThinkingBlock` (`<BrainIcon />`), `AutoVerifyReceipt` (`<ShieldCheck />`), future subagent/job status indicators
 */
export function OrbitalIconSpinner(props: OrbitalIconSpinnerProps): JSX.Element {
  return (
    <span
      class={cn('ura-orbital-spinner', props.class)}
      data-active={props.active ? 'true' : 'false'}
      aria-hidden="true"
    >
      <Show when={props.active}>
        <svg class="ura-orbital-svg" viewBox="0 0 28 28" fill="none" aria-hidden="true">
          <circle class="ura-orbital-track" cx="14" cy="14" r="12.25" />
          <g class="ura-orbital-arc">
            <circle class="ura-orbital-dash" cx="14" cy="14" r="12.25" />
          </g>
          <g class="ura-orbital-dot-orbit">
            <circle class="ura-orbital-dot" cx="14" cy="1.75" r="1.3" />
          </g>
        </svg>
      </Show>
      <span class="ura-orbital-icon">{props.children}</span>
    </span>
  );
}
