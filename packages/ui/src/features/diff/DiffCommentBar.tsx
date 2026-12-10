import type { JSX } from '@solidjs/web';
import {
  DIFF_COMMENT_BATCH_CAP,
  type DiffLineComment,
  diffLineCommentBatchSchema,
} from '@usagii/shared';
import { createEffect } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { PillButton } from '../../primitives/controls/PillButton';
import { StickyActionBar } from '../../primitives/form/StickyActionBar';

/** Formats a validated batch of line comments into a structured chat review prompt. */
export function formatDiffCommentBatch(comments: readonly DiffLineComment[]): string {
  const parsed = diffLineCommentBatchSchema.safeParse(comments);
  if (!parsed.success) return '';
  const lines = parsed.data.map((comment) => {
    const sideNote = comment.side === 'deletions' ? ' (removed line)' : '';
    return `- \`${comment.filePath}:L${comment.lineNumber}\`${sideNote}: ${comment.body.trim()}`;
  });
  return `Please address these diff review comments:\n${lines.join('\n')}`;
}

export interface DiffCommentBarProps {
  /** Pending draft review comments (validated against `diffLineCommentBatchSchema`). */
  readonly comments: readonly DiffLineComment[];
  readonly busy?: boolean;
  /** Invoked with the validated batch when the user clicks Send or presses Ctrl+Enter. */
  readonly onSend: (comments: readonly DiffLineComment[]) => void;
  readonly onClear: () => void;
}

/**
 * Floating sticky bar for sending batched diff line comments to the active chat composer.
 * Built on the generic `<StickyActionBar />` primitive (`position: sticky`, never `fixed`).
 */
export function DiffCommentBar(props: DiffCommentBarProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const count = (): number => Math.min(props.comments.length, DIFF_COMMENT_BATCH_CAP);
  const canSend = (): boolean =>
    !props.busy && diffLineCommentBatchSchema.safeParse(props.comments).success;

  const submit = (): void => {
    if (!canSend()) return;
    const parsed = diffLineCommentBatchSchema.safeParse(props.comments);
    if (!parsed.success) return;
    props.onSend(parsed.data);
  };

  createEffect(
    () => count() > 0,
    (hasComments) => {
      if (!hasComments || typeof window === 'undefined') return;
      const onKeyDown = (event: KeyboardEvent): void => {
        // Enter that commits an IME composition must never send the batch.
        if (event.isComposing) return;
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && canSend()) {
          event.preventDefault();
          submit();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
      };
    },
  );

  const statusLabel = (): string =>
    count() === 1
      ? t('diff.walkthrough.commentCountOne')
      : t('diff.walkthrough.commentCountMany', { count: String(count()) });

  return (
    <StickyActionBar
      visible={count() > 0}
      compact
      label={statusLabel()}
      ariaLabel={t('diff.walkthrough.commentBarLabel')}
      actions={
        <>
          <PillButton
            variant="ghost"
            size="xs"
            disabled={props.busy}
            onClick={() => {
              props.onClear();
            }}
          >
            <span>{t('diff.walkthrough.clearComments')}</span>
          </PillButton>
          <PillButton variant="primary" size="xs" disabled={!canSend()} onClick={submit}>
            <span>{t('diff.walkthrough.sendComments')}</span>
            <kbd class="ura-kbd-on-accent">Ctrl+↵</kbd>
          </PillButton>
        </>
      }
    />
  );
}
