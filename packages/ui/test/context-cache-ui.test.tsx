import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import {
  type ContextSettings,
  type ContextStats,
  DEFAULT_CONTEXT_SETTINGS,
  type SwitchPreflight,
} from '@usagii/shared';
import { createSignal } from 'solid-js';
import { createNoopChatIpc } from '../src/AppShell';
import { Composer } from '../src/components/chat/Composer';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { createI18n } from '../src/i18n/catalog';
import { createChatSession } from '../src/lib/chat-session';
import { createContextSession } from '../src/lib/context-session';
import type { ContextSessionIpc } from '../src/lib/engine-ipc';
import { createUsageRailSettings } from '../src/lib/usage-rail-settings';
import { ContextCachePanel } from '../src/pages/ContextCachePanel';
import { UsageSettingsPanel } from '../src/pages/UsageSettingsPanel';

afterEach(() => {
  cleanup();
});

function createFakeContextIpc(initialStats?: Partial<ContextStats>): ContextSessionIpc {
  let settings: ContextSettings = { ...DEFAULT_CONTEXT_SETTINGS };
  let stats: ContextStats = {
    totalEntries: 4,
    totalTokensSaved: 18_450,
    compactionCheckpoints: 1,
    byNamespace: [
      { namespace: 'handoff_pruning', entries: 2, tokensSaved: 15_000 },
      { namespace: 'ast_outline', entries: 2, tokensSaved: 3_450 },
    ],
    ...initialStats,
  };
  let preflightMode: 'lean' | 'full' = 'lean';

  return {
    async getContextSettings() {
      return { settings };
    },
    async updateContextSettings(next) {
      settings = next;
      return { settings };
    },
    async getContextStats() {
      return stats;
    },
    async clearContextCache() {
      stats = { totalEntries: 0, totalTokensSaved: 0, compactionCheckpoints: 0, byNamespace: [] };
      return stats;
    },
    async preflightSwitch(input): Promise<SwitchPreflight> {
      preflightMode = input.replayMode ?? settings.switchReplayMode;
      return {
        threadId: input.threadId,
        transitionKind: 'cross_provider',
        mode: preflightMode,
        budgetTokens: settings.switchBudgetTokens,
        estimatedReplayTokens: preflightMode === 'lean' ? 11_400 : 48_000,
        rawHistoryTokens: 48_000,
        tokensSavedEstimate: preflightMode === 'lean' ? 36_600 : 0,
        hasCompactionCheckpoint: false,
        uncompactedTokens: 20_000,
        canCompactNow: true,
        astFileCount: 3,
      };
    },
    async runCompaction(threadId) {
      stats = {
        ...stats,
        compactionCheckpoints: stats.compactionCheckpoints + 1,
        totalTokensSaved: stats.totalTokensSaved + 5_000,
      };
      return {
        threadId,
        compacted: true,
        checkpointId: 'chk-ui-1',
        summaryTokens: 900,
        sourceTokens: 5_900,
      };
    },
  };
}

describe('Phase 4 UI: ContextCachePanel, Composer pre-flight pill & UsageLimitRings', () => {
  test('ContextCachePanel renders settings, updates switch mode/compactor, and clears cache', async () => {
    const i18n = createI18n('en');
    const ipc = createFakeContextIpc();
    const session = createContextSession(ipc);

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <ContextCachePanel session={session} />
      </PrimitiveI18nProvider>
    ));

    await waitFor(() => {
      expect(view.getByText(/18\.4k tokens saved/i)).toBeTruthy();
    });
    expect(view.getByText('handoff_pruning')).toBeTruthy();

    // Switch default mode from Lean Switch to Full Replay
    const fullBtn = view.getByRole('button', { name: 'Full Replay' });
    fireEvent.click(fullBtn);
    await waitFor(() => {
      expect(session.settings().switchReplayMode).toBe('full');
    });

    // Clear cache
    const clearBtn = view.getByRole('button', { name: 'Clear cache' });
    fireEvent.click(clearBtn);
    await waitFor(() => {
      expect(view.getByText(/No cached outlines/i)).toBeTruthy();
    });
  });

  test('Composer displays pre-flight switch pill on cross-provider target change with Lean/Full toggle and Compact button', async () => {
    const i18n = createI18n('en');
    const threadId = '11111111-1111-4111-8111-111111111111';
    const baseChatIpc = createNoopChatIpc();
    const chatIpc = {
      ...baseChatIpc,
      async listThreads() {
        return {
          items: [
            {
              threadId,
              title: 'Switch test',
              archived: false,
              pinned: false,
              updatedAt: 1,
              activeTurnId: null,
            },
          ],
          nextCursor: null,
        };
      },
      async openThread() {
        return {
          threadId,
          title: 'Switch test',
          archived: false,
          pinned: false,
          rows: [
            {
              seq: '1',
              eventId: 'ev-1',
              turnId: '22222222-2222-4222-8222-222222222222',
              kind: 'turn.started',
              presetId: 'builder' as const,
              presetVersion: 1,
              createdAt: 1,
              payloadJson: JSON.stringify({
                prompt: 'hi',
                agent: { route: 'fake', harnessId: null },
              }),
            },
            {
              seq: '2',
              eventId: 'ev-2',
              turnId: '22222222-2222-4222-8222-222222222222',
              kind: 'turn.ended',
              presetId: 'builder' as const,
              presetVersion: 1,
              createdAt: 2,
              payloadJson: JSON.stringify({ status: 'completed', needsReview: false }),
            },
          ],
          nextAfterSeq: null,
        };
      },
    };
    const chatSession = createChatSession(chatIpc);
    await chatSession.load();
    await chatSession.selectThread(threadId);
    // Change composer target to a harness (different from thread's last turn route 'fake')
    chatSession.setRoute('acp');

    const contextSession = createContextSession(createFakeContextIpc());

    const view = render(() => (
      <PrimitiveI18nProvider i18n={i18n}>
        <Composer session={chatSession} contextSession={contextSession} />
      </PrimitiveI18nProvider>
    ));

    await waitFor(() => {
      expect(view.getByText(/11\.4k uncached replay/i)).toBeTruthy();
    });

    // Toggle to Full Replay
    const toggleBtn = view.getByRole('button', { name: 'Full Replay' });
    fireEvent.click(toggleBtn);
    await waitFor(() => {
      expect(view.getByText(/48\.0k uncached replay/i)).toBeTruthy();
    });

    // Click Compact
    const compactBtn = view.getByRole('button', { name: 'Compact' });
    fireEvent.click(compactBtn);
    await waitFor(() => {
      expect(contextSession.lastCompaction()?.compacted).toBe(true);
    });
  });

  test('UsageSettingsPanel shows local cache tokens saved apart from provider meters', () => {
    const [saved] = createSignal(24_600);
    const view = render(() => (
      <UsageSettingsPanel
        store={createUsageRailSettings()}
        sources={() => []}
        tokensSaved={saved}
        locale="en"
      />
    ));
    expect(view.getByText('Local cache savings')).toBeTruthy();
    expect(view.getByText('24,600 tokens')).toBeTruthy();
    expect(view.getByText('No usage sources connected yet.')).toBeTruthy();
  });
});
