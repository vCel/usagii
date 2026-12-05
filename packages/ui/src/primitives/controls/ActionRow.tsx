import { type JSX, splitProps } from 'solid-js';

/**
 * Density variant of {@link ActionRow}.
 */
export type ActionRowVariant = 'default' | 'compact';

/**
 * Props for {@link ActionRow}.
 */
export interface ActionRowProps {
  readonly variant?: ActionRowVariant;
  readonly ariaLabel?: string;
  readonly ariaPressed?: boolean;
  /** Id of a description (e.g. a `role="tooltip"` `<GlassPopover />`) shown for this row while open. */
  readonly ariaDescribedBy?: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly class?: string;
  readonly onClick?: JSX.EventHandlerUnion<HTMLButtonElement, MouseEvent>;
  readonly children?: JSX.Element;
  readonly [key: `data-${string}`]: string | undefined;
}

/**
 * @primitive ActionRow
 * @invariants
 * - Renders a single `<button type="button">` stacked list-row trigger with `8px` list-row radius (`.ura-action-row`).
 * - Supports `default` and `compact` densities plus `data-*` attribute forwarding directly onto the `<button>`.
 * - `ariaDescribedBy` forwards to `aria-describedby` so a hover/focus tooltip surface describes the row; `disabled`
 *   rows are native-disabled (unfocusable, unclickable).
 * - Zero `features/*`, `adapters/*`, or domain-schema imports; uses Warm Usagi tokens and `--ura-ease-expo-out`.
 * @consumers Chat Checklist (`ChatInlineBlocks.tsx`), File Explorer (`FileExplorerPane.tsx`), Command Palette / Search / Git file lists, `<SubagentInspectorCard />` segments / step rows / chips (`ariaDescribedBy` → step tooltip)
 */
export function ActionRow(props: ActionRowProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    'variant',
    'ariaLabel',
    'ariaPressed',
    'ariaDescribedBy',
    'disabled',
    'title',
    'class',
    'onClick',
    'children',
  ]);

  return (
    <button
      {...rest}
      type="button"
      title={local.title}
      disabled={Boolean(local.disabled)}
      aria-label={local.ariaLabel}
      aria-pressed={local.ariaPressed}
      aria-describedby={local.ariaDescribedBy}
      onClick={local.onClick}
      class={`ura-action-row ${local.variant === 'compact' ? 'ura-action-row-compact ' : ''}${local.class ?? ''}`}
    >
      {local.children}
    </button>
  );
}
