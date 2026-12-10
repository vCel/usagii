import type { JSX } from '@solidjs/web';
import { renderSafeMarkdown } from '../../../lib/markdown';
import { isInstantMotion } from '../../../primitives/motion/animate';

export interface MarkdownReplyBodyProps {
  readonly turnId: string;
  readonly text: string;
  readonly ref?: (el: HTMLDivElement) => void;
}

/** Assistant markdown reply container with delegated code-block wrap and copy actions. */
export function MarkdownReplyBody(props: MarkdownReplyBodyProps): JSX.Element {
  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: delegates clicks for native button[data-code-action] inside rendered markdown */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: native button children handle keyboard activation */}
      <div
        ref={props.ref}
        data-passage-turn={props.turnId}
        data-passage-message={props.turnId}
        tabindex={-1}
        class="ura-markdown ura-chat-markdown select-text break-words"
        innerHTML={renderSafeMarkdown(props.text)}
        onClick={(event) => {
          const target = event.target;
          if (!(target instanceof Element)) return;
          const anchor = target.closest<HTMLAnchorElement>('a[href^="#"]');
          if (anchor) {
            // Same-document fragment links scroll within the chat instead of
            // opening externally or mutating the webview URL hash.
            event.preventDefault();
            const href = anchor.getAttribute('href') ?? '';
            if (/^#[A-Za-z0-9\-_.:]+$/.test(href)) {
              const id = href.slice(1);
              const scope = anchor.closest('[data-passage-turn]');
              const destination =
                scope?.querySelector(`[id="${id}"]`) ?? anchor.ownerDocument?.getElementById(id);
              destination?.scrollIntoView({
                behavior: isInstantMotion() ? 'auto' : 'smooth',
                block: 'start',
              });
            }
            return;
          }
          const btn = target.closest<HTMLButtonElement>('button[data-code-action]');
          if (!btn) return;
          const block = btn.closest<HTMLElement>('.ura-code-block');
          if (!block) return;
          const action = btn.getAttribute('data-code-action');
          if (action === 'wrap') {
            const next = block.getAttribute('data-wrapped') !== 'true';
            block.setAttribute('data-wrapped', next ? 'true' : 'false');
            btn.setAttribute('aria-pressed', next ? 'true' : 'false');
          } else if (action === 'copy') {
            const lines = Array.from(block.querySelectorAll<HTMLElement>('.ura-code-lc')).map(
              (el) => el.textContent ?? '',
            );
            const codeText =
              lines.length > 0
                ? lines.join('\n')
                : (block.querySelector('code')?.textContent ?? '');
            if (navigator.clipboard?.writeText) {
              void navigator.clipboard.writeText(codeText).then(
                () => {
                  btn.setAttribute('data-copied', 'true');
                  window.setTimeout(() => btn.removeAttribute('data-copied'), 1400);
                },
                () => undefined,
              );
            }
          }
        }}
      />
    </>
  );
}
