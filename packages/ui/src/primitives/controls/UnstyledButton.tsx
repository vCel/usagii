import { type JSX, splitProps } from 'solid-js';
import { POPOVER_ITEM_BASE_CLASS } from '../../components/primitives/shared';

/**
 * Closed recipes for {@link UnstyledButton}. Each recipe is a domain-free structural/visual role;
 * features choose a recipe by name and never pass their own classes.
 */
export type UnstyledButtonVariant =
  | 'toolbar-icon'
  | 'toolbar-menu-trigger'
  | 'cascade-menu-item'
  | 'popover-item'
  | 'strip-tab'
  | 'strip-tab-close'
  | 'pane-bar-icon'
  | 'list-suggestion'
  | 'compact-action'
  | 'inline-picker-trigger'
  | 'popover-option'
  | 'popover-link'
  | 'section-accordion-toggle'
  | 'file-row'
  | 'ghost-tile-trigger'
  | 'canvas-surface';

const FOCUS_RING =
  'focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring';

const VARIANT_CLASS: Readonly<Record<UnstyledButtonVariant, string>> = {
  'toolbar-icon': `ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary ${FOCUS_RING} disabled:cursor-not-allowed disabled:text-fg-disabled`,
  'toolbar-menu-trigger': `ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-expanded:bg-element-fill-selected aria-expanded:text-fg-primary ${FOCUS_RING}`,
  'cascade-menu-item': `ura-cascade-row ${POPOVER_ITEM_BASE_CLASS} hover:bg-element-fill-hover active:bg-element-fill-selected disabled:opacity-50 disabled:cursor-not-allowed`,
  'popover-item': `${POPOVER_ITEM_BASE_CLASS} bg-transparent text-fg-primary hover:bg-element-fill-hover`,
  'strip-tab': `ura-tab-select flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 border-0 bg-transparent text-caption font-label text-fg-secondary aria-selected:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring`,
  'strip-tab-close': `ura-tab-close cursor-pointer border-0 bg-transparent text-fg-muted hover:bg-element-fill-hover hover:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring`,
  'pane-bar-icon': `ura-pane-bar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary ${FOCUS_RING}`,
  'list-suggestion': `flex min-w-0 flex-1 cursor-pointer flex-col rounded-control border-0 bg-transparent px-3 py-1 text-left text-fg-primary hover:bg-element-fill-hover aria-selected:bg-element-fill-selected`,
  'compact-action': `inline-flex items-center justify-center rounded-field border-0 px-2 py-1 bg-element-fill-rest text-caption text-fg-primary hover:bg-element-fill-hover ${FOCUS_RING} cursor-pointer disabled:text-fg-disabled disabled:cursor-not-allowed`,
  'inline-picker-trigger': 'ura-ctx-branch-btn',
  'popover-option': `${POPOVER_ITEM_BASE_CLASS} ura-ctx-branch-option`,
  'popover-link': `${POPOVER_ITEM_BASE_CLASS} ura-ctx-branch-link`,
  'section-accordion-toggle': 'ura-ctx-changes-toggle',
  'file-row': 'ura-ctx-diff-file',
  'ghost-tile-trigger': `ura-usage-trigger w-control-height h-control-height inline-flex shrink-0 items-center justify-center rounded-control border border-solid border-transparent bg-transparent hover:bg-element-fill-hover aria-expanded:bg-element-fill-hover text-fg-primary cursor-pointer ${FOCUS_RING}`,
  'canvas-surface': `w-full p-2 rounded-field bg-bg-canvas border border-solid border-border-subtle ${FOCUS_RING}`,
};

/** Props for {@link UnstyledButton}: any native button attribute, a recipe name and a ref callback. */
export interface UnstyledButtonProps extends JSX.ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: UnstyledButtonVariant;
  /** Conditional state classes, e.g. `{ 'ura-danger-item': true }`; kept reactive by the caller. */
  readonly classList?: Readonly<Record<string, boolean | undefined>>;
  readonly ref?: (el: HTMLButtonElement) => void;
}

/**
 * @primitive UnstyledButton
 * @invariants
 * - Native `<button>`; styling comes only from a closed `variant` recipe, so features never pass classes to it.
 * - Defaults to `type="button"` and forwards every attribute, `ref` and event handler unchanged.
 * - Recipes are verbatim copies of the classes each feature used, so no visual change.
 * - Zero `features/*` or `adapters/*` imports.
 * @consumers `features/browser/*`, `features/preview/AnnotationOverlay.tsx`, `features/usage/UsageLimitRings.tsx`
 */
export function UnstyledButton(props: UnstyledButtonProps): JSX.Element {
  // `classList` is folded into the reactive `class` expression: a separate `class` prop would
  // overwrite classes that a `classList` spread had already applied.
  const [local, rest] = splitProps(props, ['variant', 'classList', 'ref']);
  return (
    <button
      type="button"
      {...rest}
      ref={local.ref}
      class={joinClasses(
        local.variant ? VARIANT_CLASS[local.variant] : undefined,
        activeClasses(local.classList),
      )}
    />
  );
}

/**
 * Plain join, not `cn()`: tailwind-merge treats `text-fg-*` as a colour that overrides `text-caption`
 * (a font size) and would silently drop recipe classes.
 */
function joinClasses(...parts: ReadonlyArray<string | undefined>): string {
  return parts.filter((part) => part !== undefined && part !== '').join(' ');
}

function activeClasses(map: Readonly<Record<string, boolean | undefined>> | undefined): string {
  if (!map) return '';
  return Object.keys(map)
    .filter((name) => map[name])
    .join(' ');
}
