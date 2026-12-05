import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/solid-js';
import { type JSX, Show, splitProps } from 'solid-js';
import { cn } from '../../lib/cn';

/** Optical sub-pixel nudge (`px`) applied to asymmetric or directional SVG glyphs. */
export interface IconOpticalOffset {
  readonly x?: number;
  readonly y?: number;
}

/** Props for {@link Icon}. */
export interface IconProps extends Omit<JSX.SvgSVGAttributes<SVGSVGElement>, 'children'> {
  readonly icon: IconSvgElement;
  readonly strokeWidth?: number;
  readonly color?: string;
  /** Optional optical balance nudge (`0.5px–1.5px`) for directional or bottom-heavy glyphs. */
  readonly opticalOffset?: IconOpticalOffset;
}

/**
 * @primitive Icon
 * @invariants
 * - Domain-free SolidJS wrapper around `@hugeicons/solid-js` (`stroke-rounded`) using `color="currentColor"`, `display: block` (`.ura-icon-svg`), and default `strokeWidth={1.75}`.
 * - Optical centering nudges (`opticalOffset`) are isolated onto an outer wrapper `<span>` (`.ura-icon-optical-wrap`) via `--ura-icon-nudge-x` / `--ura-icon-nudge-y` so inner `<svg>` hover/active `translate3d(0, 0, 0) scale(...)` animations never overwrite or fight the optical offset.
 * - Sizing is controlled via CSS/Tailwind utility classes (`class="w-4 h-4"`, `size-3`, etc.) with zero hardcoded `#hex` literals.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers All `primitives/*`, `components/*`, `features/*`, `pages/*`, and `AppShell.tsx`
 */
export function Icon(props: IconProps): JSX.Element {
  const [local, rest] = splitProps(props, [
    'icon',
    'strokeWidth',
    'color',
    'opticalOffset',
    'class',
    'style',
  ]);
  const hasOpticalOffset = (): boolean =>
    Boolean(local.opticalOffset && (local.opticalOffset.x || local.opticalOffset.y));

  const wrapperStyle = (): JSX.CSSProperties => {
    const vars: Record<string, string> = {};
    if (local.opticalOffset?.x) vars['--ura-icon-nudge-x'] = `${local.opticalOffset.x}px`;
    if (local.opticalOffset?.y) vars['--ura-icon-nudge-y'] = `${local.opticalOffset.y}px`;
    return vars as JSX.CSSProperties;
  };

  const renderSvg = (): JSX.Element => (
    <HugeiconsIcon
      icon={local.icon}
      color={local.color ?? 'currentColor'}
      strokeWidth={local.strokeWidth ?? 1.75}
      class={cn('ura-icon-svg block', local.class)}
      style={local.style}
      {...rest}
    />
  );

  return (
    <Show when={hasOpticalOffset()} fallback={renderSvg()}>
      <span
        class="ura-icon-optical-wrap inline-flex items-center justify-center shrink-0"
        style={wrapperStyle()}
        data-optical-x={local.opticalOffset?.x ? String(local.opticalOffset.x) : undefined}
        data-optical-y={local.opticalOffset?.y ? String(local.opticalOffset.y) : undefined}
      >
        {renderSvg()}
      </span>
    </Show>
  );
}
