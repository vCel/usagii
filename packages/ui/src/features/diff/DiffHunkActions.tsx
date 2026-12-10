import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { IconButton } from '../../primitives/controls/IconButton';
import { PillButton } from '../../primitives/controls/PillButton';
import { MessageSquare, RotateCcw } from '../../primitives/icon';

export function formatHunkReference(filePath: string, startLine: number, endLine?: number): string {
  const safeStart = Math.max(1, Math.trunc(startLine));
  if (endLine !== undefined && endLine > safeStart) {
    return `${filePath}:L${safeStart}-L${Math.trunc(endLine)}`;
  }
  return `${filePath}:L${safeStart}`;
}

export interface DiffHunkActionsProps {
  readonly filePath: string;
  readonly startLine: number;
  readonly endLine?: number;
  readonly disabled?: boolean;
  /** Render quiet `24×24px` icon-only triggers (ideal for dense Inspector hunk rows). */
  readonly compact?: boolean;
  readonly onRevert?: () => void;
  readonly onAskFix?: (reference: string) => void;
}

/**
 * @primitive DiffHunkActions
 * @invariants
 * - Formats canonical `file:Lstart-Lend` hunk references via `formatHunkReference`.
 * - Renders `9999px` `<PillButton size="xs" />` actions by default, or compact `24×24px` `<IconButton size="xs" />` triggers when `compact` is set, with zero raw `<button>` or hex/px literals.
 * @consumers `InlineDiffBlock`, `GitWorkspace`, `InspectorContent`
 */
export function DiffHunkActions(props: DiffHunkActionsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const reference = (): string =>
    formatHunkReference(props.filePath, props.startLine, props.endLine);

  return (
    <div class="inline-flex items-center gap-1">
      <Show when={props.onRevert}>
        {(onRevert) => (
          <Show
            when={props.compact}
            fallback={
              <PillButton
                variant="destructive"
                size="xs"
                disabled={props.disabled}
                onClick={() => {
                  onRevert()();
                }}
              >
                <RotateCcw class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{t('diff.hunk.revert')}</span>
              </PillButton>
            }
          >
            <IconButton
              ariaLabel={t('diff.hunk.revert')}
              title={t('diff.hunk.revert')}
              variant="ghost"
              size="xs"
              radius="row"
              disabled={props.disabled}
              icon={<RotateCcw class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
              onClick={() => {
                onRevert()();
              }}
            />
          </Show>
        )}
      </Show>
      <Show when={props.onAskFix}>
        {(onAskFix) => (
          <Show
            when={props.compact}
            fallback={
              <PillButton
                variant="secondary"
                size="xs"
                disabled={props.disabled}
                onClick={() => {
                  onAskFix()(reference());
                }}
              >
                <MessageSquare class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{t('diff.hunk.askFix')}</span>
              </PillButton>
            }
          >
            <IconButton
              ariaLabel={t('diff.hunk.askFix')}
              title={t('diff.hunk.askFix')}
              variant="ghost"
              size="xs"
              radius="row"
              disabled={props.disabled}
              icon={<MessageSquare class="stroke-icon w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
              onClick={() => {
                onAskFix()(reference());
              }}
            />
          </Show>
        )}
      </Show>
    </div>
  );
}
