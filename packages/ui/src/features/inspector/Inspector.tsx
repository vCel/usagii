import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import { Show } from 'solid-js';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { InspectorContent, type InspectorSubagentItem } from './InspectorContent';
import { useInspectorNarrow } from './inspector-narrow';

export type { InspectorSubagentItem } from './InspectorContent';

export interface InspectorProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly open: boolean;
  readonly onOpenGit?: () => void;
  readonly subagents?: readonly InspectorSubagentItem[];
  readonly onFocusSubagent?: (id: string) => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
}

/** Docked 300px Inspector column for wide windows; narrow windows use `InspectorTitlebarButton` instead. */
export function Inspector(props: InspectorProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const narrow = useInspectorNarrow();

  return (
    <Show when={props.open && !narrow()}>
      {/* Outer column yields to a right pane sliding over it (`ura-inspector-reveal`); the inner panel keeps
          its full width so the pane covers it instead of squeezing it. */}
      <div class="ura-inspector-reveal shrink-0 flex flex-col min-h-0">
        <div class="ura-inspector-pane w-inspector min-w-inspector shrink-0 pr-3 pb-3 flex flex-col min-h-0 h-full bg-bg-canvas overflow-hidden">
          <aside
            aria-label={t('chat.inspector.heading')}
            class="h-fit max-h-full w-full min-w-0 flex flex-col overflow-y-auto overflow-x-hidden scrollbar-ura"
          >
            <InspectorContent
              session={props.session}
              workspaceSession={props.workspaceSession}
              onOpenGit={props.onOpenGit}
              subagents={props.subagents}
              onFocusSubagent={props.onFocusSubagent}
              subagentRuns={props.subagentRuns}
              subagentProfiles={props.subagentProfiles}
              activeSubagentSideChatId={props.activeSubagentSideChatId}
              onOpenSubagentSideChat={props.onOpenSubagentSideChat}
              onAbortSubagent={props.onAbortSubagent}
              onRetrySubagent={props.onRetrySubagent}
            />
          </aside>
        </div>
      </div>
    </Show>
  );
}
