/**
 * Canonical Tailwind CSS class-name merger for `@usagii/ui`, powered by `shadcn-ui/cn`.
 *
 * Primitives use `cn()` so caller layout overrides (e.g. `mt-2`, `w-full`) merge cleanly
 * without breaking closed semantic variants or design-system tokens.
 */
export { type ClassValue, cn } from 'cn';
