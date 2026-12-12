/**
 * @primitive icon barrel
 * @invariants
 * - Re-exports the `<Icon />` primitive, {@link IconOpticalOffset}, and every semantic named icon component from `icons.tsx`.
 * - Zero imports from `features/*` or `adapters/*`; consumers import icons only through this barrel.
 * @consumers Features and components across `packages/ui`
 */
export { FileTypeIcon, type FileTypeIconProps } from './FileTypeIcon';
export { Icon, type IconOpticalOffset, type IconProps } from './Icon';
export * from './icons';
