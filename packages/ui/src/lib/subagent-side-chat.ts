/** Minimal right-pane shape needed to decide where the subagent Side Chat tab goes. */
export interface SideChatPaneLike {
  readonly id: string;
  readonly tabs: readonly { readonly id: string; readonly kind: string }[];
}

export type SubagentSideChatPlacement =
  | { readonly action: 'select'; readonly paneId: string; readonly tabId: string }
  | { readonly action: 'spawn-tab'; readonly paneId: string }
  | { readonly action: 'open-split' };

/**
 * Decides how to surface the `'subagent-chat'` right-pane tab: focus an existing tab, add a tab to
 * the first open right pane (the `+` menu path, never replacing that pane's root tab), or open a
 * new split only when no right pane exists. Never adds a pane, so `MAX_RIGHT_PANES` holds.
 */
export function resolveSubagentSideChatPlacement(
  panes: readonly SideChatPaneLike[],
): SubagentSideChatPlacement {
  for (const pane of panes) {
    const existing = pane.tabs.find((tab) => tab.kind === 'subagent-chat');
    if (existing) return { action: 'select', paneId: pane.id, tabId: existing.id };
  }
  const first = panes[0];
  if (first) return { action: 'spawn-tab', paneId: first.id };
  return { action: 'open-split' };
}
