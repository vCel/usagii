import { Dynamic, type JSX } from '@solidjs/web';
import { For, omit, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { computeOpticalOffset } from './optical-centroid';

/** Tuple structure exported by `@hugeicons/core-free-icons`. */
export type IconSvgElement = readonly (readonly [
  tag: string,
  attrs: Readonly<Record<string, string | number>>,
])[];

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

const CAMEL_CASE_SVG_ATTRS = new Set([
  'viewBox',
  'preserveAspectRatio',
  'gradientUnits',
  'gradientTransform',
  'patternUnits',
  'patternTransform',
  'clipPathUnits',
  'maskUnits',
  'maskContentUnits',
  'filterUnits',
  'primitiveUnits',
  'stdDeviation',
  'baseFrequency',
  'numOctaves',
  'pathLength',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
]);

function normalizeSvgAttrName(name: string): string {
  if (CAMEL_CASE_SVG_ATTRS.has(name) || name.includes('-') || name.includes(':')) {
    return name;
  }
  return name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`);
}

function mapSvgElementAttrs(
  raw: Readonly<Record<string, string | number>>,
  strokeWidth: number,
  color: string,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'key') continue;
    const attrName = normalizeSvgAttrName(key);
    if (attrName === 'stroke-width') {
      out[attrName] = strokeWidth;
    } else if (attrName === 'stroke' && value === 'currentColor') {
      out[attrName] = color;
    } else {
      out[attrName] = value;
    }
  }
  return out;
}

/**
 * @primitive Icon
 * @invariants
 * - Domain-free Solid 2.0 SVG renderer for `@hugeicons/core-free-icons` (`stroke-rounded`) using `color="currentColor"`, `display: block` (`.ura-icon-svg`), and default `strokeWidth={1.75}`.
 * - Optical centering nudges (`opticalOffset`) are isolated onto an outer wrapper `<span>` (`.ura-icon-optical-wrap`) via `--ura-icon-nudge-x` / `--ura-icon-nudge-y` so inner `<svg>` hover/active `translate3d(0, 0, 0) scale(...)` animations never overwrite or fight the optical offset.
 * - Sizing is controlled via CSS/Tailwind utility classes (`class="w-4 h-4"`, `size-3`, etc.) with zero hardcoded `#hex` literals.
 * - Zero `features/*`, `adapters/*`, or domain-schema imports.
 * @consumers All `primitives/*`, `components/*`, `features/*`, `pages/*`, and `AppShell.tsx`
 */
export function Icon(props: IconProps): JSX.Element {
  const rest = omit(props, 'icon', 'strokeWidth', 'color', 'opticalOffset', 'class', 'style');
  const resolvedOffset = (): IconOpticalOffset | undefined =>
    props.opticalOffset !== undefined ? props.opticalOffset : computeOpticalOffset(props.icon);
  const hasOpticalOffset = (): boolean => {
    const offset = resolvedOffset();
    return Boolean(offset && (offset.x || offset.y));
  };

  const wrapperStyle = (): JSX.CSSProperties => {
    const offset = resolvedOffset();
    const vars: Record<string, string> = {};
    if (offset?.x) vars['--ura-icon-nudge-x'] = `${offset.x}px`;
    if (offset?.y) vars['--ura-icon-nudge-y'] = `${offset.y}px`;
    return vars as JSX.CSSProperties;
  };

  const renderSvg = (): JSX.Element => {
    const color = () => props.color ?? 'currentColor';
    const strokeWidth = () => props.strokeWidth ?? 1.75;
    return (
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        color={color()}
        aria-hidden="true"
        class={cn('ura-icon-svg block', props.class)}
        style={props.style}
        {...rest}
      >
        <For each={props.icon}>
          {(entry) => (
            <Dynamic
              component={entry[0]}
              {...mapSvgElementAttrs(entry[1], strokeWidth(), color())}
            />
          )}
        </For>
      </svg>
    );
  };

  return (
    <Show when={hasOpticalOffset()} fallback={renderSvg()}>
      <span
        class="ura-icon-optical-wrap inline-flex items-center justify-center shrink-0"
        style={wrapperStyle()}
        data-optical-x={props.opticalOffset?.x ? String(props.opticalOffset.x) : undefined}
        data-optical-y={props.opticalOffset?.y ? String(props.opticalOffset.y) : undefined}
      >
        {renderSvg()}
      </span>
    </Show>
  );
}
