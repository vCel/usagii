import {
  type AutoVerifyConfig,
  AutoVerifyConfigSchema,
  DEFAULT_AUTO_VERIFY_CONFIG,
} from '@usagii/shared';
import { type Accessor, createEffect, createSignal, on } from 'solid-js';
import type { ProjectSettingsIpc } from './engine-ipc';

/** Result of a save: `invalid` = rejected by the schema, `no_project` = no active workspace root. */
export type ProjectSettingsSaveResult = 'saved' | 'invalid' | 'no_project' | 'save_failed';

export interface ProjectSettingsStore {
  /** Active workspace root these settings belong to (`null` = no project open). */
  readonly rootPath: Accessor<string | null>;
  readonly autoVerify: Accessor<AutoVerifyConfig>;
  readonly hydrated: Accessor<boolean>;
  readonly loadFailed: Accessor<boolean>;
  readonly saveAutoVerify: (config: AutoVerifyConfig) => Promise<ProjectSettingsSaveResult>;
}

/**
 * Reactive per-project settings bound to the active workspace root (the thread worktree root the
 * engine keys `project.settings.*` by). Reloads whenever the root changes; without an IPC port it
 * keeps an in-memory copy so the Settings page still works in the browser dev build and tests.
 */
export function createProjectSettings(
  rootPath: Accessor<string | null>,
  ipc?: ProjectSettingsIpc,
): ProjectSettingsStore {
  const [autoVerify, setAutoVerify] = createSignal<AutoVerifyConfig>({
    ...DEFAULT_AUTO_VERIFY_CONFIG,
  });
  const [hydrated, setHydrated] = createSignal(!ipc);
  const [loadFailed, setLoadFailed] = createSignal(false);
  const memory = new Map<string, AutoVerifyConfig>();
  let generation = 0;

  createEffect(
    on(rootPath, (root) => {
      const gen = ++generation;
      setLoadFailed(false);
      if (!root) {
        setAutoVerify({ ...DEFAULT_AUTO_VERIFY_CONFIG });
        setHydrated(true);
        return;
      }
      if (!ipc) {
        setAutoVerify({ ...(memory.get(root) ?? DEFAULT_AUTO_VERIFY_CONFIG) });
        setHydrated(true);
        return;
      }
      setHydrated(false);
      ipc.getProjectSettings(root).then(
        (res) => {
          if (gen !== generation) return;
          setAutoVerify(res.autoVerify);
          setHydrated(true);
        },
        () => {
          if (gen !== generation) return;
          setAutoVerify({ ...DEFAULT_AUTO_VERIFY_CONFIG });
          setLoadFailed(true);
          setHydrated(true);
        },
      );
    }),
  );

  return {
    rootPath,
    autoVerify,
    hydrated,
    loadFailed,
    async saveAutoVerify(config) {
      const root = rootPath();
      if (!root) return 'no_project';
      const parsed = AutoVerifyConfigSchema.safeParse(config);
      if (!parsed.success) return 'invalid';
      if (!ipc) {
        memory.set(root, parsed.data);
        setAutoVerify(parsed.data);
        return 'saved';
      }
      try {
        const res = await ipc.setProjectSettings(root, parsed.data);
        if (rootPath() === root) setAutoVerify(res.autoVerify);
        return 'saved';
      } catch {
        return 'save_failed';
      }
    },
  };
}
