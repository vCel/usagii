import {
  isSubagentInheritHarnessId,
  isSubagentProfileEnabled,
  parseSpawnSlashCommand,
  SPAWN_SLASH_NAMESPACE,
  type SubagentOrchestrationSettings,
  type SubagentProfile,
} from '@usagii/shared';
import { createEffect, onCleanup } from 'solid-js';
import type { ToastTone } from '../components/primitives/shared';
import type { CatalogKey, CatalogParams } from '../i18n/types';
import type { SlashCommandGroup, SlashCommandRegistry } from '../registries/slashCommandRegistry';

export interface SpawnSlashCommandOptions {
  readonly registry: SlashCommandRegistry;
  readonly settings: () => SubagentOrchestrationSettings;
  /** False until saved settings loaded; nothing is registered before that (no flash of stale roles). */
  readonly hydrated: () => boolean;
  readonly activeThreadId: () => string | null;
  readonly dispatch: (
    threadId: string,
    profileId: string,
    task: string,
  ) => Promise<{
    readonly ok: boolean;
    readonly status: 'started' | 'refused';
    readonly runId?: string;
    readonly summary?: string;
  }>;
  /** A dispatch started (e.g. to watch its approvals, which open without a running turn). */
  readonly onStarted?: (threadId: string, runId: string) => void;
  readonly harnessLabel: (harnessId: string) => string;
  readonly t: (key: CatalogKey, params?: CatalogParams) => string;
  readonly notify: (tone: ToastTone, message: string) => void;
}

/** Composer `/` group for subagent roles (after the built-in commands). */
export function spawnSlashGroup(t: SpawnSlashCommandOptions['t']): SlashCommandGroup {
  return { id: SPAWN_SLASH_NAMESPACE, label: () => t('slash.group.spawn'), order: 10 };
}

/** Starts the `/spawn:<role> <prompt>` run described by `text`; always handled (never sent as a prompt). */
export async function runSpawnSlashCommand(
  text: string,
  options: Pick<
    SpawnSlashCommandOptions,
    'settings' | 'activeThreadId' | 'dispatch' | 't' | 'notify' | 'onStarted'
  >,
): Promise<void> {
  const { t, notify } = options;
  const parsed = parseSpawnSlashCommand(text);
  if (!parsed) return;
  if (parsed.kind === 'error') {
    const role = /^\s*\/spawn:(\S*)/i.exec(text)?.[1] ?? '';
    notify(
      'info',
      parsed.reason === 'missing_prompt'
        ? t('slash.spawn.missingPrompt', { role })
        : t('slash.spawn.unknownRole', { role }),
    );
    return;
  }
  const profile = options
    .settings()
    .profiles.find((p) => p.id === parsed.roleId && isSubagentProfileEnabled(p));
  if (!profile) {
    notify('info', t('slash.spawn.unknownRole', { role: parsed.roleId }));
    return;
  }
  if (!isSubagentProfileEnabled(profile)) {
    notify(
      'warning',
      t('slash.spawn.refused', { name: profile.name, reason: 'Disabled in settings' }),
    );
    return;
  }
  const threadId = options.activeThreadId();
  if (!threadId) {
    notify('info', t('slash.spawn.noThread'));
    return;
  }
  try {
    const result = await options.dispatch(threadId, profile.id, parsed.prompt);
    if (result.status === 'started') {
      notify('success', t('slash.spawn.started', { name: profile.name }));
      if (result.runId) options.onStarted?.(threadId, result.runId);
    } else {
      notify(
        'warning',
        t('slash.spawn.refused', { name: profile.name, reason: result.summary ?? '' }),
      );
    }
  } catch {
    notify('error', t('slash.spawn.failed'));
  }
}

function roleGlyph(profile: SubagentProfile): string {
  return (profile.name.trim()[0] ?? profile.id[0] ?? '?').toUpperCase();
}

/**
 * @primitive bindSpawnSlashCommands
 * @invariants
 * - Registers one `/spawn:<role>` entry per enabled saved profile (built-in and imported; profiles
 *   switched off via `enabled: false` get no entry and read as unknown roles) in the composer
 *   `/` registry, only while `enableSubagents` is on and settings are hydrated, plus a hidden
 *   `spawn:` catch-all; while off it registers a single disabled `spawn:` hint row instead (typing
 *   `/spawn:x …` then only shows the hint). Never touches `@` mentions or top-level
 *   commands. Re-registers reactively when profiles change; disposes with the owner.
 * - Running an entry dispatches directly (`subagent.dispatch`) for the active thread and reports
 *   the outcome as a toast; the draft is always consumed (a `/spawn:` line is never sent to the
 *   parent agent as a prompt).
 * @consumers `AppShell.tsx`
 */
export function bindSpawnSlashCommands(options: SpawnSlashCommandOptions): void {
  const group = spawnSlashGroup(options.t);
  createEffect(() => {
    if (!options.hydrated()) return;
    const settings = options.settings();
    const dispose = settings.enableSubagents
      ? options.registry.registerMany([
          ...settings.profiles.filter(isSubagentProfileEnabled).map((profile) => ({
            id: `${SPAWN_SLASH_NAMESPACE}:${profile.id}`,
            command: `${SPAWN_SLASH_NAMESPACE}:${profile.id}`,
            group,
            glyph: roleGlyph(profile),
            tone: profile.sourcePath ? ('accent' as const) : ('neutral' as const),
            acceptsArgs: true,
            description: () => profile.role,
            detail: () =>
              isSubagentInheritHarnessId(profile.harnessId)
                ? options.t('subagents.settings.harness.inherit')
                : options.harnessLabel(profile.harnessId),
            run: ({ text }: { readonly text: string }) => runSpawnSlashCommand(text, options),
          })),
          // Catch-all: `/spawn:<unknown>` or a missing prompt is consumed with a hint, never sent.
          {
            id: `${SPAWN_SLASH_NAMESPACE}:*`,
            command: `${SPAWN_SLASH_NAMESPACE}:`,
            group,
            hidden: true,
            matchPrefix: true,
            run: ({ text }: { readonly text: string }) => runSpawnSlashCommand(text, options),
          },
        ])
      : options.registry.register({
          id: `${SPAWN_SLASH_NAMESPACE}:disabled`,
          command: `${SPAWN_SLASH_NAMESPACE}:`,
          group,
          glyph: '○',
          disabled: true,
          matchPrefix: true,
          description: () => options.t('slash.spawn.disabledHint'),
          run: () => {
            options.notify('info', options.t('slash.spawn.disabledHint'));
            return true;
          },
        });
    onCleanup(dispose);
  });
}
