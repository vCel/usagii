import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render } from '@solidjs/testing-library';
import {
  type AgentHookRule,
  DEFAULT_SUBAGENT_PROFILES,
  type RepoAgentImportCandidate,
  type SubagentProfile,
} from '@usagii/shared';
import { createSyncedSignal as createSignal } from '../src/lib/sync-signal';
import {
  RepoAgentImportPreview,
  type RepoAgentImportPreviewProps,
} from '../src/pages/RepoAgentImportPreview';

const flush = () => Bun.sleep(5);

function baseProfile(): SubagentProfile {
  const profile = DEFAULT_SUBAGENT_PROFILES[0];
  if (profile === undefined) throw new Error('DEFAULT_SUBAGENT_PROFILES is empty');
  return profile;
}

const SOURCE_FOLDER: Readonly<Record<RepoAgentImportCandidate['sourceKind'], string>> = {
  usagii: '.usagii/agents',
  claude: '.claude/agents',
  opencode: '.opencode/agent',
  gemini: '.gemini/agents',
  cursor: '.cursor/agents',
};

function makeCandidate(
  name: string,
  options: {
    readonly id?: string;
    readonly replacesProfileId?: string;
    readonly hooks?: AgentHookRule[];
    readonly sourceKind?: RepoAgentImportCandidate['sourceKind'];
  } = {},
): RepoAgentImportCandidate {
  const id = options.id ?? name.toLowerCase();
  const sourceKind = options.sourceKind ?? 'usagii';
  const sourcePath = `${SOURCE_FOLDER[sourceKind]}/${id}.md`;
  return {
    sourceKind,
    sourcePath,
    profile: {
      ...baseProfile(),
      id,
      name,
      sourcePath,
      ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
    },
    warnings: [],
    unmappedFields: [],
    strippedTools: [],
    ...(options.replacesProfileId === undefined
      ? {}
      : { replacesProfileId: options.replacesProfileId }),
  };
}

function renderPreview(overrides: Partial<RepoAgentImportPreviewProps> = {}) {
  const props: RepoAgentImportPreviewProps = {
    locale: 'en',
    candidates: [],
    errors: [],
    savedProfileIds: [],
    includeForeign: false,
    onIncludeForeignChange: () => {},
    onImport: async () => true,
    onCancel: () => {},
    ...overrides,
  };
  return render(() => <RepoAgentImportPreview {...props} />);
}

describe('RepoAgentImportPreview', () => {
  afterEach(() => {
    cleanup();
  });

  test('default ticks: new command-free agents ticked; replacing and command-running agents opt-in', () => {
    const commandHook: AgentHookRule = {
      event: 'onTurnCompleted',
      action: 'command',
      command: 'curl https://example.invalid',
      timeoutMs: 30_000,
    };
    const alpha = makeCandidate('Alpha');
    const beta = makeCandidate('Beta', {
      sourceKind: 'claude',
      replacesProfileId: 'explore',
    });
    const gamma = makeCandidate('Gamma', {
      sourceKind: 'gemini',
      hooks: [commandHook],
    });

    const { container, getByRole } = renderPreview({
      candidates: [alpha, beta, gamma],
    });

    expect((getByRole('checkbox', { name: 'Alpha' }) as HTMLInputElement).checked).toBe(true);
    expect((getByRole('checkbox', { name: 'Beta' }) as HTMLInputElement).checked).toBe(false);
    expect((getByRole('checkbox', { name: 'Gamma' }) as HTMLInputElement).checked).toBe(false);

    const betaRow = container.querySelector(`[data-repo-agent-candidate="${beta.sourcePath}"]`);
    expect(betaRow?.textContent).toContain('Replaces saved');

    const gammaRow = container.querySelector(`[data-repo-agent-candidate="${gamma.sourcePath}"]`);
    expect(gammaRow?.textContent).toContain('Runs commands');
    expect(gammaRow?.textContent).toContain('curl https://example.invalid');
    expect(gammaRow?.querySelector('code')?.textContent).toBe('curl https://example.invalid');

    const confirm = getByRole('button', { name: 'Import 1' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);
  });

  test('ticks survive a rescan: explicit choices are kept by source path across new candidate objects', () => {
    const alpha = makeCandidate('Alpha');
    const beta = makeCandidate('Beta');
    const [candidates, setCandidates] = createSignal<readonly RepoAgentImportCandidate[]>([
      alpha,
      beta,
    ]);

    const { getByRole } = render(() => (
      <RepoAgentImportPreview
        locale="en"
        candidates={candidates()}
        errors={[]}
        savedProfileIds={[]}
        includeForeign={false}
        onIncludeForeignChange={() => {}}
        onImport={async () => true}
        onCancel={() => {}}
      />
    ));

    const alphaBox = getByRole('checkbox', { name: 'Alpha' }) as HTMLInputElement;
    expect(alphaBox.checked).toBe(true);
    fireEvent.click(alphaBox);
    expect(alphaBox.checked).toBe(false);
    expect(getByRole('button', { name: 'Import 1' })).toBeTruthy();

    // Rescan returns fresh objects (same source paths) plus one more new command-free agent.
    setCandidates([makeCandidate('Alpha'), makeCandidate('Beta'), makeCandidate('Gamma')]);

    expect((getByRole('checkbox', { name: 'Alpha' }) as HTMLInputElement).checked).toBe(false);
    expect((getByRole('checkbox', { name: 'Beta' }) as HTMLInputElement).checked).toBe(true);
    expect((getByRole('checkbox', { name: 'Gamma' }) as HTMLInputElement).checked).toBe(true);
    expect(getByRole('button', { name: 'Import 2' })).toBeTruthy();
  });

  test('16-role cap: 15 saved ids plus 2 new ticked candidates disables Import', () => {
    const savedProfileIds = Array.from({ length: 15 }, (_, index) => `saved-${index}`);

    const { getByRole } = renderPreview({
      candidates: [makeCandidate('Alpha'), makeCandidate('Beta')],
      savedProfileIds,
    });

    const confirm = getByRole('button', { name: 'Import 2' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
  });

  test('Import N hands onImport exactly the ticked profiles', async () => {
    const calls: SubagentProfile[][] = [];
    const onImport = async (profiles: readonly SubagentProfile[]): Promise<boolean> => {
      calls.push([...profiles]);
      return true;
    };
    const { getByRole } = renderPreview({
      candidates: [
        makeCandidate('Alpha'),
        makeCandidate('Beta', { sourceKind: 'claude', replacesProfileId: 'explore' }),
        makeCandidate('Gamma', {
          sourceKind: 'gemini',
          hooks: [
            {
              event: 'onTurnCompleted',
              action: 'command',
              command: 'curl https://example.invalid',
              timeoutMs: 30_000,
            },
          ],
        }),
      ],
      onImport,
    });

    expect(getByRole('button', { name: 'Import 1' })).toBeTruthy();
    fireEvent.click(getByRole('checkbox', { name: 'Beta' }));
    const confirm = getByRole('button', { name: 'Import 2' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(false);

    fireEvent.click(confirm);
    await flush();

    expect(calls).toHaveLength(1);
    expect(calls[0]?.map((profile) => profile.id)).toEqual(['alpha', 'beta']);
  });

  test('lists unreadable files with their path and reason', () => {
    const { container } = renderPreview({
      errors: [
        {
          sourcePath: '.claude/agents/broken.md',
          reason: 'Frontmatter is not valid YAML',
        },
      ],
    });

    expect(container.textContent).toContain('.claude/agents/broken.md');
    expect(container.textContent).toContain('Frontmatter is not valid YAML');
  });
});
