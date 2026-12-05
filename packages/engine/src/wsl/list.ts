import { DISTRO_NAME } from './paths';

/**
 * Parses decoded `wsl.exe --list --quiet` output into distro names. Lines that are not valid
 * distro names (blank lines, localized messages) are dropped, so no header parsing is needed.
 */
export function parseDistroNames(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => DISTRO_NAME.test(line));
}
