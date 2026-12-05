import './setup-dom';
import { afterEach, describe, expect, test } from 'bun:test';
import { cleanup, fireEvent, render, waitFor } from '@solidjs/testing-library';
import type { ExternalAppEntry, ExternalAppId } from '@usagii/shared';
import { PrimitiveI18nProvider } from '../src/components/primitives';
import { FileExplorerPane } from '../src/features/explorer/FileExplorerPane';
import { createI18n } from '../src/i18n/catalog';
import type { WorkspaceSession } from '../src/lib/workspace-session';

afterEach(() => cleanup());

type OpenCall = readonly [relPath: string | undefined, appId: ExternalAppId | undefined];

function makeSession(options: {
  readonly apps: readonly ExternalAppEntry[];
  readonly defaultAppId: ExternalAppId | null;
  readonly calls: OpenCall[];
}): WorkspaceSession {
  return {
    activeWorktreePath: () => 'C:/repo/usagii',
    explorerRelPath: () => '',
    explorerEntries: () => [
      { name: 'README.md', relPath: 'README.md', isDir: false, sizeBytes: 42 },
    ],
    previewFile: () => ({
      relPath: 'README.md',
      isBinary: false,
      truncated: false,
      content: '# usagii',
    }),
    openExplorerDir: async () => {},
    openExplorerFile: async () => {},
    loadBlame: async () => {},
    externalApps: () => options.apps,
    defaultExternalAppId: () => options.defaultAppId,
    loadExternalApps: async () => {},
    openExternal: async (relPath?: string, appId?: ExternalAppId) => {
      options.calls.push([relPath, appId]);
      return true;
    },
  } as unknown as WorkspaceSession;
}

const VSCODE: ExternalAppEntry = { id: 'vscode', label: 'Visual Studio Code', category: 'ide' };
const CURSOR: ExternalAppEntry = { id: 'cursor', label: 'Cursor', category: 'ide' };
const FINDER: ExternalAppEntry = { id: 'file-explorer', label: 'Finder', category: 'explorer' };

function renderPane(session: WorkspaceSession, mode: 'preview' | 'sidebar') {
  const i18n = createI18n('en');
  return render(() => (
    <PrimitiveI18nProvider i18n={i18n}>
      <FileExplorerPane mode={mode} session={session} />
    </PrimitiveI18nProvider>
  ));
}

describe('FileExplorerPane external-app actions', () => {
  test('the primary Open button launches exactly the app its label names', async () => {
    const calls: OpenCall[] = [];
    // The session remembers Cursor although the engine's own default would be VS Code.
    const session = makeSession({ apps: [VSCODE, CURSOR], defaultAppId: 'cursor', calls });
    const view = renderPane(session, 'preview');

    fireEvent.click(view.getByRole('button', { name: /Open in Cursor/ }));
    await waitFor(() => expect(calls).toEqual([['README.md', 'cursor']]));
  });

  test('the file-manager button appears only when one was detected and uses its label', async () => {
    const calls: OpenCall[] = [];
    const without = renderPane(
      makeSession({ apps: [VSCODE], defaultAppId: 'vscode', calls }),
      'sidebar',
    );
    expect(without.queryByRole('button', { name: /Open in (File Explorer|Finder)/ })).toBeNull();
    cleanup();

    const withFinder = renderPane(
      makeSession({ apps: [VSCODE, FINDER], defaultAppId: 'vscode', calls }),
      'sidebar',
    );
    fireEvent.click(withFinder.getByRole('button', { name: 'Open in Finder' }));
    await waitFor(() => expect(calls).toEqual([[undefined, 'file-explorer']]));
  });
});
