import {
  modelIdSchema,
  type PermissionLevel,
  permissionLevelSchema,
  type ReasoningEffort,
  reasoningEffortSchema,
} from '@usagii/shared';

/**
 * Routes the composer can target. The former direct `openrouter` route is gone: every turn runs
 * through a real harness (`acp`), or the local `fake` route. Historical turns may still carry
 * `openrouter`, but it is never a live composer target.
 */
export type ComposerRoute = 'fake' | 'acp';

export interface ComposerTarget {
  readonly route: ComposerRoute;
  readonly harnessId?: string | null;
}

const PROVIDER_ID_RE = /^[A-Za-z0-9._:+-]{1,64}$/;
/** Per-target keys for saved models/providers; legacy `openrouter` keys are dropped. */
const TARGET_KEY_RE = /^(fake|acp:.*)$/;

export function composerTargetKey({ route, harnessId }: ComposerTarget): string {
  return route === 'acp' ? `acp:${harnessId ?? ''}` : route;
}

export interface HarnessPickerPreferences {
  readonly order: readonly string[];
  readonly hidden: readonly string[];
}

const EMPTY_HARNESS_PICKER: HarnessPickerPreferences = { order: [], hidden: [] };

export interface SavedSessionModel {
  readonly route: ComposerRoute;
  readonly harnessId?: string | null;
  readonly modelId?: string | null;
  readonly providerId?: string | null;
}

export interface ComposerPreferences {
  readonly models: Readonly<Record<string, string>>;
  /** Custom endpoint the chosen model of a target belongs to; absent = built-in default. */
  readonly providers?: Readonly<Record<string, string>>;
  readonly favorites: Readonly<Record<string, true>>;
  readonly effort: ReasoningEffort | null;
  readonly permission: PermissionLevel | null;
  readonly harnessPicker: HarnessPickerPreferences;
  /** Last active route + harness so reopening Usagii resumes where you left off. */
  readonly lastTarget?: ComposerTarget;
  /** Optional explicit default route/harness/model for newly created sessions. */
  readonly defaultNewSession?: SavedSessionModel;
}

export interface ComposerStoragePort {
  load(): string | null;
  save(preferences: ComposerPreferences): void;
}

function entries(value: unknown): [string, unknown][] {
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value) : [];
}

function harnessIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((id) => typeof id === 'string' && PROVIDER_ID_RE.test(id)))];
}

function parseTarget(value: unknown): ComposerTarget | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  // The removed direct `openrouter` route is rejected here (see LEGACY_DIRECT_FALLBACK).
  if (obj.route !== 'fake' && obj.route !== 'acp') return undefined;
  const harnessId =
    typeof obj.harnessId === 'string' && PROVIDER_ID_RE.test(obj.harnessId)
      ? obj.harnessId
      : obj.harnessId === null
        ? null
        : undefined;
  return { route: obj.route, ...(harnessId !== undefined ? { harnessId } : {}) };
}

function parseSavedSessionModel(value: unknown): SavedSessionModel | undefined {
  const base = parseTarget(value);
  if (!base) return undefined;
  const obj = value as Record<string, unknown>;
  let modelId: string | null | undefined;
  if (obj.modelId === null) {
    modelId = null;
  } else if (obj.modelId !== undefined) {
    const parsedModel = modelIdSchema.safeParse(obj.modelId);
    if (!parsedModel.success) return undefined;
    modelId = parsedModel.data;
  }
  let providerId: string | null | undefined;
  if (obj.providerId === null) {
    providerId = null;
  } else if (obj.providerId !== undefined) {
    if (typeof obj.providerId !== 'string' || !PROVIDER_ID_RE.test(obj.providerId)) {
      return undefined;
    }
    providerId = obj.providerId;
  }
  return {
    ...base,
    ...(modelId !== undefined ? { modelId } : {}),
    ...(providerId !== undefined ? { providerId } : {}),
  };
}

/**
 * A saved last target on the removed direct `openrouter` route resumes on a harness with no
 * harness chosen yet: the chat session then auto-selects the first available harness and its
 * default model. Its old model/provider ids are dropped with the `openrouter` keys.
 */
const LEGACY_DIRECT_FALLBACK: ComposerTarget = { route: 'acp', harnessId: null };

function isLegacyDirectTarget(value: unknown): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    (value as Record<string, unknown>).route === 'openrouter'
  );
}

/** Local favorites are keyed `JSON.stringify([targetKey, modelId])`; drop removed-route targets. */
function isLegacyFavoriteKey(key: string): boolean {
  try {
    const parsed = JSON.parse(key) as unknown;
    return Array.isArray(parsed) && typeof parsed[0] === 'string' && !TARGET_KEY_RE.test(parsed[0]);
  } catch {
    return false;
  }
}

export function readComposerPreferences(port: ComposerStoragePort): ComposerPreferences {
  const empty = {
    models: {},
    favorites: {},
    effort: null,
    permission: null,
    harnessPicker: EMPTY_HARNESS_PICKER,
  };
  try {
    const raw = port.load();
    if (!raw) return empty;
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    const effort = reasoningEffortSchema.safeParse(value?.effort);
    const permission = permissionLevelSchema.safeParse(value?.permission);
    const harnessPicker = Object.fromEntries(entries(value?.harnessPicker));
    const models = entries(value?.models).flatMap(([key, id]) => {
      const parsed = modelIdSchema.safeParse(id);
      return parsed.success && TARGET_KEY_RE.test(key) ? [[key, parsed.data]] : [];
    });
    const providers = entries(value?.providers).flatMap(([key, id]) =>
      typeof id === 'string' && PROVIDER_ID_RE.test(id) && TARGET_KEY_RE.test(key)
        ? [[key, id]]
        : [],
    );
    const lastTarget = isLegacyDirectTarget(value?.lastTarget)
      ? LEGACY_DIRECT_FALLBACK
      : parseTarget(value?.lastTarget);
    const defaultNewSession = parseSavedSessionModel(value?.defaultNewSession);
    return {
      models: Object.fromEntries(models),
      ...(providers.length > 0 ? { providers: Object.fromEntries(providers) } : {}),
      favorites: Object.fromEntries(
        entries(value?.favorites).flatMap(([key, saved]) =>
          saved === true && !isLegacyFavoriteKey(key) ? [[key, true]] : [],
        ),
      ),
      effort: effort.success ? effort.data : null,
      permission: permission.success ? permission.data : null,
      harnessPicker: {
        order: harnessIds(harnessPicker.order),
        hidden: harnessIds(harnessPicker.hidden),
      },
      ...(lastTarget ? { lastTarget } : {}),
      ...(defaultNewSession ? { defaultNewSession } : {}),
    };
  } catch {
    return empty;
  }
}

export function createLocalStorageComposerPort(
  storage?: Pick<Storage, 'getItem' | 'setItem'>,
  workspaceId = 'default',
): ComposerStoragePort {
  const key = `usagii.composer.v1:${workspaceId}`;
  const resolveStorage = () =>
    storage ?? (typeof window === 'undefined' ? null : window.localStorage);
  return {
    load() {
      try {
        return resolveStorage()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    save(preferences) {
      try {
        resolveStorage()?.setItem(key, JSON.stringify(preferences));
      } catch {
        // Storage is optional (for example, in private mode).
      }
    },
  };
}
