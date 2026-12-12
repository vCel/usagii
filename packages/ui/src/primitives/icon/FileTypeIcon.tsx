import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { File } from './icons';

export interface FileTypeIconProps {
  /** Filename or workspace-relative file path whose extension determines the emblem. */
  readonly path: string;
  readonly class?: string;
}

interface ExtensionBadge {
  readonly label: string;
  readonly tone: 'info' | 'warning' | 'accent' | 'success' | 'error' | 'neutral';
}

function resolveExtensionBadge(path: string): ExtensionBadge | null {
  const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return null;
  const ext = base.slice(dot + 1);
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return { label: 'TS', tone: 'info' };
    case 'tsx':
      return { label: 'TX', tone: 'info' };
    case 'js':
    case 'mjs':
    case 'cjs':
      return { label: 'JS', tone: 'warning' };
    case 'jsx':
      return { label: 'JX', tone: 'warning' };
    case 'css':
    case 'scss':
    case 'less':
      return { label: '#', tone: 'accent' };
    case 'json':
    case 'jsonc':
    case 'toml':
    case 'yaml':
    case 'yml':
      return { label: '{}', tone: 'warning' };
    case 'md':
    case 'mdx':
      return { label: 'MD', tone: 'neutral' };
    case 'rs':
      return { label: 'RS', tone: 'error' };
    case 'py':
      return { label: 'PY', tone: 'success' };
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'ps1':
      return { label: '$_', tone: 'success' };
    case 'html':
    case 'htm':
    case 'svg':
    case 'xml':
      return { label: '<>', tone: 'accent' };
    default:
      return null;
  }
}

/**
 * @primitive FileTypeIcon
 * @invariants
 * - Maps common file extensions to a crisp `16×16px` theme-tokenized micro-emblem (`.ura-file-ext-icon`) using strictly `--ura-*` semantic tokens (zero hardcoded hex colors); falls back to Hugeicons `<File />` for unknown extensions.
 * - Purely decorative (`aria-hidden="true"`), zero imports from `features/*`, `adapters/*`, or domain schemas.
 * @consumers `ThinkingBlock`, `FileExplorerPane`, `GitWorkspace`, `InlineDiffBlock`
 */
export function FileTypeIcon(props: FileTypeIconProps): JSX.Element {
  const badge = () => resolveExtensionBadge(props.path);
  return (
    <Show
      when={badge()}
      fallback={<File class={cn('size-3.5 shrink-0 text-fg-muted', props.class)} aria-hidden="true" />}
    >
      {(b) => (
        <span
          class={cn('ura-file-ext-icon', props.class)}
          data-tone={b().tone}
          aria-hidden="true"
        >
          {b().label}
        </span>
      )}
    </Show>
  );
}
