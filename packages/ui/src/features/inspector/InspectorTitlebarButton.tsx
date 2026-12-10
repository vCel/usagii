import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { createEffect, createSignal, Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { ChromeIconButton } from '../../primitives/controls/ChromeIconButton';
import { SmartScrollArea } from '../../primitives/controls/SmartScrollArea';
import { ListTree } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import { InspectorContent, type InspectorSubagentItem } from './InspectorContent';
import { useInspectorNarrow } from './inspector-narrow';

export interface InspectorTitlebarButtonProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly subagents?: readonly InspectorSubagentItem[];
  readonly onOpenGit?: () => void;
  readonly onFocusSubagent?: (id: string) => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
}

/**
 * Narrow-window stand-in for the docked Inspector: a titlebar toggle whose popover shows the same content.
 * Renders nothing at or above the shared narrow breakpoint, so the docked column is the only Inspector there.
 */
export function InspectorTitlebarButton(props: InspectorTitlebarButtonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const narrow = useInspectorNarrow();
  const [open, setOpen] = createSignal(false);
  let buttonRef: HTMLButtonElement | undefined;

  createEffect(
    () => narrow(),
    (isNarrow) => {
      if (!isNarrow) {
        setOpen(false);
      }
    },
  );

  return (
    <Show when={narrow()}>
      <ChromeIconButton
        ref={(el) => {
          buttonRef = el;
        }}
        variant="toolbar"
        size="sm"
        ariaHasPopup="dialog"
        ariaExpanded={open()}
        pressed={open()}
        ariaLabel={t('shell.header.inspector')}
        title={t('shell.header.inspector')}
        onClick={() => setOpen((prev) => !prev)}
        icon={() => <ListTree class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />}
      />
      <GlassPopover
        open={open()}
        onClose={() => setOpen(false)}
        role="dialog"
        ariaLabel={t('chat.inspector.heading')}
        placement="down"
        align="end"
        originBloom
        anchorEl={() => buttonRef}
      >
        <div class="ura-inspector-popover ura-inspector-popover-scroll flex flex-col">
          <SmartScrollArea class="flex-1 min-h-0" viewportClass="pb-1">
            <InspectorContent
              session={props.session}
              workspaceSession={props.workspaceSession}
              onOpenGit={() => {
                setOpen(false);
                props.onOpenGit?.();
              }}
              subagents={props.subagents}
              onFocusSubagent={props.onFocusSubagent}
              subagentRuns={props.subagentRuns}
              subagentProfiles={props.subagentProfiles}
              activeSubagentSideChatId={props.activeSubagentSideChatId}
              onOpenSubagentSideChat={(runId) => {
                setOpen(false);
                props.onOpenSubagentSideChat?.(runId);
              }}
              onAbortSubagent={props.onAbortSubagent}
              onRetrySubagent={props.onRetrySubagent}
            />
          </SmartScrollArea>
        </div>
      </GlassPopover>
    </Show>
  );
}
