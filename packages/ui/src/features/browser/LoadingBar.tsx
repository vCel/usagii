import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';

/** Indicates an active navigation without implying a known completion percentage. */
export function LoadingBar(props: {
  readonly active: boolean;
  readonly label: string;
}): JSX.Element {
  return (
    <Show when={props.active}>
      <div role="progressbar" aria-label={props.label} class="h-1 w-full bg-accent-solid" />
    </Show>
  );
}
