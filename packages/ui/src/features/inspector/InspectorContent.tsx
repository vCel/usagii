import type { JSX } from '@solidjs/web';
import type { SubagentProfile, SubagentRunState } from '@usagii/shared';
import type { ChatSession } from '../../lib/chat-session';
import type { WorkspaceSession } from '../../lib/workspace-session';
import { ProjectDetailsCard } from './ProjectDetailsCard';
import { type InspectorSubagentItem, SubagentsListCard } from './SubagentsListCard';
import { TaskListCard } from './TaskListCard';

export type { InspectorSubagentItem } from './SubagentsListCard';

export interface InspectorContentProps {
  readonly session: ChatSession;
  readonly workspaceSession?: WorkspaceSession;
  readonly onOpenGit?: () => void;
  readonly onOpenHistory?: () => void;
  readonly subagents?: readonly InspectorSubagentItem[];
  readonly onFocusSubagent?: (id: string) => void;
  readonly subagentRuns?: readonly SubagentRunState[];
  readonly subagentProfiles?: readonly SubagentProfile[];
  readonly activeSubagentSideChatId?: string | null;
  readonly onOpenSubagentSideChat?: (runId: string) => void;
  readonly onAbortSubagent?: (run: SubagentRunState) => void;
  readonly onRetrySubagent?: (run: SubagentRunState) => void;
}

/** The Inspector's three cards (Project, Task list, Subagents), shared by the docked column and the titlebar popover. */
export function InspectorContent(props: InspectorContentProps): JSX.Element {
  return (
    <div class="ura-ctx-cards">
      <ProjectDetailsCard
        session={props.session}
        workspaceSession={props.workspaceSession}
        onOpenGit={props.onOpenGit}
        onOpenHistory={props.onOpenHistory}
      />
      <TaskListCard session={props.session} />
      <SubagentsListCard
        session={props.session}
        subagents={props.subagents}
        onFocusSubagent={props.onFocusSubagent}
        subagentRuns={props.subagentRuns}
        subagentProfiles={props.subagentProfiles}
        activeSubagentSideChatId={props.activeSubagentSideChatId}
        onOpenSubagentSideChat={props.onOpenSubagentSideChat}
        onAbortSubagent={props.onAbortSubagent}
        onRetrySubagent={props.onRetrySubagent}
      />
    </div>
  );
}
