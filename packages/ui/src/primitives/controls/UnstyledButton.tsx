import type { JSX } from '@solidjs/web';
import { omit } from 'solid-js';
import { cn } from '../../lib/cn';
import { UNSTYLED_BUTTON_RECIPES, type UnstyledButtonVariant } from './UnstyledButton.recipes';

export type { UnstyledButtonVariant } from './UnstyledButton.recipes';

/**
 * Props for {@link UnstyledButton}: any native button attribute except `class` (styling comes from
 * the recipe), a recipe name, reactive state classes and a ref callback.
 */
export interface UnstyledButtonProps
  extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, 'class' | 'classList'> {
  readonly variant?: UnstyledButtonVariant;
  /** Conditional state classes, e.g. `{ 'ura-danger-item': true }`; kept reactive by the caller. */
  readonly classList?: Readonly<Record<string, boolean | undefined>>;
  readonly ref?: (el: HTMLButtonElement) => void;
}

/**
 * @primitive UnstyledButton
 * @invariants
 * - Native `<button>`; styling comes only from a closed `variant` recipe plus reactive state classes passed through `classList`. There is no `class` prop, so features cannot add layout or restyle classes.
 * - Recipe and `classList` classes merge through `cn()`, so a state class replaces the recipe class it conflicts with.
 * - Defaults to `type="button"` and forwards every other attribute, `ref` and event handler unchanged.
 * - Recipes live in `UnstyledButton.recipes.ts`, which features never import, and are verbatim copies of the classes each feature used, so no visual change.
 * - Zero `features/*` or `adapters/*` imports.
 * @consumers `features/browser/*`, `features/inspector/*`, `features/preview/AnnotationOverlay.tsx`, `features/usage/UsageLimitRings.tsx`
 */
export function UnstyledButton(props: UnstyledButtonProps): JSX.Element {
  // `classList` is folded into the reactive `class` expression: a separate `class` prop would
  // overwrite classes that a `classList` spread had already applied.
  const rest = omit(props, 'variant', 'classList', 'ref');
  return (
    <button
      type="button"
      {...rest}
      ref={props.ref}
      class={cn(props.variant && UNSTYLED_BUTTON_RECIPES[props.variant], props.classList)}
    />
  );
}
