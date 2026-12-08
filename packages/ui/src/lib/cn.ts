import { createCn } from 'cn/config';

/**
 * Canonical Tailwind CSS class-name merger for `@usagii/ui`, powered by `shadcn-ui/cn`.
 *
 * Primitives use `cn()` so caller layout overrides (e.g. `mt-2`, `w-full`) merge cleanly
 * without breaking closed semantic variants or design-system tokens.
 *
 * The merger is taught the `@theme inline` scales and custom `@utility` classes from
 * `packages/ui/src/styles/index.css`. Without this, tailwind-merge semantics classify
 * unknown suffixes by their prefix's catch-all group, so e.g. `border-glass-hairline`
 * (a width) is treated as a border colour and silently dropped by `border-border-subtle`,
 * `text-caption` (a size) is dropped by `text-fg-primary`, and `font-ui` (a family) is
 * dropped by `font-label` (a weight). Keep these lists in sync with `index.css`.
 */
export const cn = createCn({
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
    },
  },
});

export type { ClassValue } from 'cn';
