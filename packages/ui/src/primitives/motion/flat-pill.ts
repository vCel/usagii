import type { JSX } from '@solidjs/web';

/**
 * @primitive Flat pill thumb geometry
 * @invariants Width and horizontal center can move without changing height or scaling the pill.
 * @consumers DetentSlider; reusable by a future RangeSlider.
 */
export function flatPillThumbStyle(
  diameter: string,
  center: string,
  widthRatio: string,
): JSX.CSSProperties {
  return {
    height: diameter,
    width: `calc(${diameter} * ${widthRatio})`,
    left: center,
    transform: 'translate(-50%, -50%)',
  };
}
