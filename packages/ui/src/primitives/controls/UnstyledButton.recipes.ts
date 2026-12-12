import { POPOVER_ITEM_BASE_CLASS } from '../../components/primitives/shared';

/**
 * Closed recipes for {@link UnstyledButton}. Each recipe is a domain-free structural/visual role;
 * features choose a recipe by name and add only reactive state classes through `classList`.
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

/**
 * Recipe classes by variant. Lives in its own module so the component and its tests can share it
 * while features cannot reach it: features pick a recipe by name through `variant`, and
 * `test/unstyled-controls.test.tsx` fails if any `features/*` file imports this module.
 */
export const UNSTYLED_BUTTON_RECIPES: Readonly<Record<UnstyledButtonVariant, string>> = {
  'toolbar-icon': `ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary ${FOCUS_RING} disabled:cursor-not-allowed disabled:text-fg-disabled`,
  'toolbar-menu-trigger': `ura-browser-toolbar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary aria-expanded:bg-element-fill-selected aria-expanded:text-fg-primary ${FOCUS_RING}`,
  'cascade-menu-item': `ura-cascade-row ${POPOVER_ITEM_BASE_CLASS} hover:bg-element-fill-hover active:bg-element-fill-selected disabled:opacity-50 disabled:cursor-not-allowed`,
  'popover-item': `${POPOVER_ITEM_BASE_CLASS} bg-transparent text-fg-primary hover:bg-element-fill-hover`,
  'strip-tab': `ura-tab-select flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1 border-0 bg-transparent text-caption font-label text-fg-secondary aria-selected:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring`,
  'strip-tab-close': `ura-tab-close cursor-pointer border-0 bg-transparent text-fg-muted hover:bg-element-fill-hover hover:text-fg-primary focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring`,
  'pane-bar-icon': `ura-pane-bar-btn inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent text-fg-secondary hover:bg-element-fill-hover hover:text-fg-primary ${FOCUS_RING}`,
  'list-suggestion': `flex min-w-0 flex-1 cursor-pointer flex-col rounded-control border-0 bg-transparent px-3 py-1 text-left text-fg-primary hover:bg-element-fill-hover aria-selected:bg-element-fill-selected`,
  'compact-action': `inline-flex items-center justify-center rounded-control border-0 px-2 py-1 bg-element-fill-rest text-caption text-fg-primary hover:bg-element-fill-hover ${FOCUS_RING} cursor-pointer disabled:text-fg-disabled disabled:cursor-not-allowed`,
  'inline-picker-trigger': 'ura-ctx-branch-btn',
  'popover-option': `${POPOVER_ITEM_BASE_CLASS} ura-ctx-branch-option`,
  'popover-link': `${POPOVER_ITEM_BASE_CLASS} ura-ctx-branch-link`,
  'section-accordion-toggle': 'ura-ctx-changes-toggle',
  'file-row': 'ura-ctx-diff-file',
  'ghost-tile-trigger': `ura-usage-trigger w-control-height h-control-height inline-flex shrink-0 items-center justify-center rounded-control border border-solid border-transparent bg-transparent hover:bg-element-fill-hover aria-expanded:bg-element-fill-hover text-fg-primary cursor-pointer ${FOCUS_RING}`,
  'canvas-surface': `w-full p-2 rounded-control bg-bg-canvas border border-solid border-border-subtle ${FOCUS_RING}`,
};
