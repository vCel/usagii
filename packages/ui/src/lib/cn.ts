import {
  type ConfigExtension,
  createCn,
  type DefaultClassGroupIds,
  type DefaultThemeGroupIds,
} from 'cn/config';

/**
 * Teaches `cn()` the design system's `@theme inline` scales and custom `@utility` classes from
 * `packages/ui/src/styles/index.css`.
 *
 * tailwind-merge semantics sort an unknown suffix into its prefix's catch-all group, so without
 * this `border-glass-hairline` (a width) reads as a border colour and is dropped by
 * `border-border-subtle`, `text-caption` (a size) is dropped by `text-fg-primary`, and `font-ui`
 * (a family) is dropped by `font-label` (a weight).
 *
 * Typed against the built-in group ids, so a misspelled id is a compile error instead of a
 * silently dead group. `test/cn.test.ts` fails when `index.css` gains a token or `@utility`
 * that is not listed here.
 */
export const CN_THEME_EXTENSION = {
  extend: {
    theme: {
      spacing: [
        'rail',
        'sidebar',
        'inspector',
        'composer-min',
        'composer-max',
        'chip-thumb',
        'message-max',
        'control-height',
        'control-padding-block',
        'control-padding-inline',
        'scrollbar-size',
        'hairline',
      ],
      radius: [
        'control',
        'pill',
        'field',
        'app',
        'panel',
        'card',
        'composer',
        'floating',
        'scrollbar',
      ],
      shadow: ['floating'],
      text: ['display', 'heading-size', 'heading', 'body', 'code', 'caption', 'cjk'],
      font: ['ui', 'code', 'zh-hans', 'zh-hant', 'ja'],
      'font-weight': ['label', 'display', 'heading'],
      blur: ['surface', 'safety', 'glass-floating'],
      ease: ['motion', 'spring', 'press'],
    },
    classGroups: {
      'border-w': [{ border: ['glass-hairline'] }],
      'outline-w': [{ outline: ['focus-width'] }],
      'outline-offset': [{ outline: ['focus-offset'] }],
      'backdrop-saturate': [{ 'backdrop-saturate': ['glass-floating'] }],
      duration: [{ duration: ['fast', 'base', 'spring', 'press'] }],
      scale: [{ scale: ['press'] }],
      'stroke-w': [{ stroke: ['icon'] }],
      'font-style': ['font-heading-accent'],
      'scrollbar-w': [{ scrollbar: ['ura', 'none'] }],
      'field-sizing': ['ura-autogrow'],
    },
  },
} as const satisfies ConfigExtension<DefaultClassGroupIds, DefaultThemeGroupIds>;

/**
 * Canonical Tailwind CSS class-name merger for `@usagii/ui`, powered by `shadcn-ui/cn`.
 *
 * Primitives use `cn()` so caller layout overrides (e.g. `mt-2`, `w-full`) merge cleanly
 * without breaking closed semantic variants or design-system tokens.
 */
export const cn = createCn<never, never>(CN_THEME_EXTENSION);

export type { ClassValue } from 'cn';
