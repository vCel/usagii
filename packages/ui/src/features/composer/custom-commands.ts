import { expandSlashCommandTemplate, type SlashCommandDef } from '@usagii/shared';
import type {
  SlashCommandGroup,
  SlashCommandRegistration,
  SlashCommandRegistry,
} from '../../registries/slashCommandRegistry';

export interface BindCustomSlashCommandsOptions {
  /** Sends the expanded template as a normal prompt (fresh turn, or steer/queue mid-stream). */
  readonly onSendPrompt: (prompt: string) => unknown;
  readonly groups: {
    readonly custom: SlashCommandGroup;
    readonly workflow: SlashCommandGroup;
  };
}

/** Converts one engine `SlashCommandDef` (custom `/command` or saved workflow) to a registration. */
export function customCommandRegistration(
  def: SlashCommandDef,
  options: BindCustomSlashCommandsOptions,
): SlashCommandRegistration {
  const hasArgs = (def.argumentsSchema?.length ?? 0) > 0 || def.template?.includes('$ARGUMENTS');
  return {
    id: `custom:${def.source}:${def.name}`,
    command: def.name,
    group: def.source === 'workflow' ? options.groups.workflow : options.groups.custom,
    glyph: def.source === 'workflow' ? '⇢' : '/',
    tone: 'accent',
    ...(def.description ? { description: () => def.description ?? '' } : {}),
    ...(hasArgs ? { acceptsArgs: true } : {}),
    ...(def.argumentsSchema?.length ? { argumentsSchema: def.argumentsSchema } : {}),
    run: ({ args, values }) => {
      const prompt = expandSlashCommandTemplate(def, {
        args,
        ...(values ? { values } : {}),
      }).trim();
      if (!prompt) return false;
      void options.onSendPrompt(prompt);
      return true;
    },
  };
}

/**
 * Registers custom `/commands` and saved workflows (from the engine's `loadSlashCommands`) into the
 * composer `/` registry. Commands with declared arguments open the inline `$ARGUMENTS` bar; the
 * expanded template goes out as a normal prompt. Returns a disposer removing exactly these entries.
 */
export function bindCustomSlashCommands(
  registry: SlashCommandRegistry,
  defs: readonly SlashCommandDef[],
  options: BindCustomSlashCommandsOptions,
): () => void {
  return registry.registerMany(defs.map((def) => customCommandRegistration(def, options)));
}
