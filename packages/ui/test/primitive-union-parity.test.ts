import { describe, expect, test } from 'bun:test';
import type { ButtonRadius, ButtonSize, ButtonVariant } from '../src/components/primitives/Button';
import type {
  IconButtonRadius,
  IconButtonSize,
  IconButtonVariant,
} from '../src/primitives/controls/IconButton';
import type {
  PillButtonProps,
  PillButtonRadius,
  PillButtonSize,
} from '../src/primitives/controls/PillButton';
import type { ModalShellLayout, ModalShellSize } from '../src/primitives/modal/ModalShell';
import type { ModalLayout, ModalSize } from '../src/registries/modalRegistry';

/**
 * Wrapper primitives keep their closed unions as local literals so `@shadcn/lint` can read the
 * variants statically. These checks run in `tsc`: if a union drifts from the one it wraps, the
 * matching tuple slot becomes `false` and assigning `true` to it is a type error.
 */
type Equals<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Subset<A, B> = [A] extends [B] ? true : false;

const parity: [
  Equals<IconButtonVariant, ButtonVariant>,
  Equals<IconButtonSize, ButtonSize>,
  Equals<IconButtonRadius, ButtonRadius>,
  Equals<NonNullable<PillButtonProps['variant']>, ButtonVariant>,
  Equals<PillButtonSize, ButtonSize>,
  // PillButton is locked to `radius="pill"`, a deliberate subset of Button's radii.
  Subset<PillButtonRadius, ButtonRadius>,
  Equals<ModalSize, ModalShellSize>,
  Equals<ModalLayout, ModalShellLayout>,
] = [true, true, true, true, true, true, true, true];

describe('wrapper primitive unions match the unions they wrap', () => {
  test('every parity check holds (enforced by tsc)', () => {
    expect(parity.every(Boolean)).toBe(true);
  });
});
