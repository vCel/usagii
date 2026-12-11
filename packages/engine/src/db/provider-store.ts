import type { Database } from 'bun:sqlite';
import {
  allowedHarnessesForSubscription,
  BUILTIN_PROVIDER_MODELS,
  BUILTIN_PROVIDERS,
  type EndpointModel,
  endpointModelSchema,
  type FetchModelsDiff,
  type HarnessBlockerCode,
  type ModelCapabilities,
  type ModelRouteRecord,
  makeModelRouteId,
  modelCapabilitiesSchema,
  OPENROUTER_BASE_URLS,
  OPENROUTER_MODELS_ENDPOINT,
  PROVIDER_USE_WITH_DIRECT,
  type ProviderRecord,
  providerBindingsOf,
  providerUseWithSchema,
  resolveProviderCachePolicy,
} from '@usagii/shared';
import { z } from 'zod';

interface ProviderRow {
  provider_id: string;
  display_name: string;
  kind: 'builtin' | 'custom';
  compatibility: ProviderRecord['compatibility'];
  base_url: string;
  models_endpoint: string;
  access_mode: ProviderRecord['accessMode'];
  account_alias: string;
  enabled: number;
  available: number;
  unavailable_reason: string | null;
  updated_at: number;
  api_style: ProviderRecord['apiStyle'];
  use_with: string;
  use_withs_json: string;
  models_json: string;
}

interface ModelRow {
  route_id: string;
  harness_id: string;
  provider_id: string;
  model_id: string;
  display_name: string;
  context_window: number | null;
  hidden: number;
  favorite: number;
  last_used_at: number | null;
  retired: number;
  provenance: ModelRouteRecord['provenance'];
  capabilities_json: string;
}

export interface StoredHarnessCertificationRow {
  readonly harnessId: string;
  readonly state: 'available' | 'unavailable';
  readonly blocker: HarnessBlockerCode | null;
  readonly verifiedVersion: string | null;
  readonly capabilityTestDate: string | null;
  readonly binaryPath: string | null;
  readonly updatedAt: number;
}

function parseEndpointModels(raw: string): EndpointModel[] {
  try {
    const parsed = z.array(endpointModelSchema).max(256).safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

/**
 * Stored bindings as real harness ids only. Legacy `'direct'` (pre-v29 rows, or anything written
 * outside the migration) is stripped, so a direct-only row reads as unbound (`[]`) rather than
 * carrying a route the engine no longer has.
 */
function parseUseWiths(raw: string, fallback: string): string[] {
  let ids: readonly string[] = [fallback];
  try {
    const parsed = z.array(providerUseWithSchema).safeParse(JSON.parse(raw));
    if (parsed.success && parsed.data.length > 0) ids = parsed.data;
  } catch {
    // Fall back to primary use_with column.
  }
  return [...new Set(ids.filter((id) => id !== '' && id !== PROVIDER_USE_WITH_DIRECT))];
}

/**
 * A vendor subscription is read as bound to its official harness only
 * (`SUBSCRIPTION_ALLOWED_HARNESSES`). Rows saved before that rule may still name another
 * harness; dropping it here keeps the UI's selection, its model lists and the engine on the
 * same binding, matching what `provider.bindings.set` accepts for a subscription.
 */
function subscriptionUseWiths(
  providerId: string,
  accessMode: string,
  useWiths: readonly string[],
): string[] {
  const allowed = allowedHarnessesForSubscription(providerId);
  if (accessMode !== 'subscription' || allowed.length === 0) return [...useWiths];
  const kept = useWiths.filter((id) => allowed.includes(id));
  return kept.length > 0 ? kept : [...allowed];
}

function toProviderRecord(row: ProviderRow): ProviderRecord {
  const apiStyle =
    row.api_style === 'anthropic' || row.compatibility === 'anthropic' ? 'anthropic' : 'openai';
  const openRouter = row.provider_id === 'openrouter';
  const useWiths = subscriptionUseWiths(
    row.provider_id,
    row.access_mode,
    parseUseWiths(row.use_withs_json, row.use_with),
  );
  return {
    providerId: row.provider_id,
    displayName: row.display_name,
    kind: row.kind,
    compatibility: row.compatibility,
    baseUrl: openRouter ? OPENROUTER_BASE_URLS[apiStyle] : row.base_url,
    modelsEndpoint: openRouter ? OPENROUTER_MODELS_ENDPOINT : row.models_endpoint,
    accessMode: row.access_mode,
    accountAlias: row.account_alias,
    enabled: row.enabled === 1,
    available: row.available === 1,
    unavailableReason: row.unavailable_reason,
    updatedAt: row.updated_at,
    apiStyle,
    useWith: useWiths[0] ?? '',
    useWiths,
    models: parseEndpointModels(row.models_json),
    hasKey: false,
    cachePolicy: resolveProviderCachePolicy({
      providerId: row.provider_id,
      compatibility: row.compatibility,
    }),
  };
}

function toModelRecord(row: ModelRow): ModelRouteRecord {
  let caps: ModelCapabilities;
  try {
    caps = modelCapabilitiesSchema.parse(JSON.parse(row.capabilities_json));
  } catch {
    caps = {
      images: 'unknown',
      tools: 'unknown',
      reasoningEffort: 'unknown',
      cacheControl: 'unknown',
    };
  }
  return {
    routeId: row.route_id,
    harnessId: row.harness_id,
    providerId: row.provider_id,
    modelId: row.model_id,
    displayName: row.display_name,
    contextWindow: row.context_window,
    hidden: row.hidden === 1,
    favorite: row.favorite === 1,
    lastUsedAt: row.last_used_at,
    retired: row.retired === 1,
    provenance: row.provenance,
    capabilities: caps,
  };
}

export interface ProviderStore {
  seedDefaults(): void;
  listProviders(): ProviderRecord[];
  upsertProvider(record: ProviderRecord): ProviderRecord;
  deleteCustomProvider(input: { readonly providerId: string }): boolean;
  /** Changes only `enabled` and `updated_at`; null when no built-in or custom record has the id. */
  setProviderEnabled(input: {
    readonly providerId: string;
    readonly enabled: boolean;
  }): ProviderRecord | null;
  /** Updates assigned harnesses (`use_with` + `use_withs_json`) on any built-in or custom record. */
  setProviderBindings(input: {
    readonly providerId: string;
    readonly useWiths: readonly string[];
  }): ProviderRecord | null;
  /** Adds or updates a model and its capabilities in both `provider_config.models_json` and `provider_model`. */
  addProviderModel(input: {
    readonly providerId: string;
    readonly modelId: string;
    readonly displayName?: string;
    readonly contextWindow?: number | null;
    readonly maxOutputTokens?: number | null;
    readonly reasoningLevels?: readonly string[];
    readonly inputModalities?: readonly ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
    readonly outputModalities?: readonly ('text' | 'image' | 'audio' | 'video' | 'pdf')[];
    readonly imageGeneration?: boolean;
    readonly toolCalls?: boolean;
    readonly uiTier?: 'frontier-spec' | 'guided-tools' | 'markdown-only';
  }):
    | { readonly provider: ProviderRecord; readonly models: ModelRouteRecord[] }
    | { readonly limitExceeded: true }
    | null;
  /** Permanently removes a model from `provider_config.models_json` and `provider_model`, recording a deletion tombstone. */
  removeProviderModel(input: {
    readonly providerId: string;
    readonly modelId: string;
  }): { readonly provider: ProviderRecord; readonly models: ModelRouteRecord[] } | null;
  /**
   * Atomically applies a model-discovery outcome against live `provider_removed_model` tombstones
   * and current `provider_config` rows inside one SQLite transaction.
   */
  applyDiscoveredModels(input: {
    readonly providerId: string;
    readonly models: readonly ModelRouteRecord[];
    readonly diff: FetchModelsDiff;
    readonly updateConfigModels: boolean;
    readonly upsertRouteModels: boolean;
  }): { readonly diff: FetchModelsDiff; readonly models: ModelRouteRecord[] };
  listModels(): ModelRouteRecord[];
  upsertModels(records: readonly ModelRouteRecord[]): void;
  updateModelFlags(input: {
    readonly routeId: string;
    readonly hidden?: boolean;
    readonly favorite?: boolean;
    readonly lastUsedAt?: number | null;
  }): ModelRouteRecord | null;
  listHarnessCertifications(): StoredHarnessCertificationRow[];
  upsertHarnessCertification(input: StoredHarnessCertificationRow): StoredHarnessCertificationRow;
}

/**
 * Serialized SQLite store for M6 providers, route-disambiguated models, and harness certifications.
 */
export function createProviderStore(db: Database, now: () => number): ProviderStore {
  function upsertProviderRow(record: ProviderRecord, ts: number): ProviderRecord {
    const bindings = [...providerBindingsOf(record)];
    // `providerBindingsOf` already drops legacy 'direct'; an unbound provider stores ''.
    const primary = bindings[0] ?? '';
    db.query(
      `INSERT INTO provider_config (
         provider_id, display_name, kind, compatibility, base_url, models_endpoint,
         access_mode, account_alias, enabled, available, unavailable_reason, updated_at,
         api_style, use_with, use_withs_json, models_json
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16)
       ON CONFLICT(provider_id) DO UPDATE SET
         display_name = excluded.display_name,
         compatibility = excluded.compatibility,
         base_url = excluded.base_url,
         models_endpoint = excluded.models_endpoint,
         access_mode = excluded.access_mode,
         account_alias = excluded.account_alias,
         enabled = excluded.enabled,
         available = excluded.available,
         unavailable_reason = excluded.unavailable_reason,
         updated_at = excluded.updated_at,
         api_style = excluded.api_style,
         use_with = excluded.use_with,
         use_withs_json = excluded.use_withs_json,
         models_json = excluded.models_json`,
    ).run(
      record.providerId,
      record.displayName,
      record.kind,
      record.compatibility,
      record.baseUrl,
      record.modelsEndpoint,
      record.accessMode,
      record.accountAlias,
      record.enabled ? 1 : 0,
      record.available ? 1 : 0,
      record.unavailableReason,
      ts,
      record.apiStyle,
      primary,
      JSON.stringify(bindings),
      JSON.stringify(record.models),
    );
    return { ...record, useWith: primary, useWiths: bindings, updatedAt: ts };
  }

  function upsertModelRow(record: ModelRouteRecord, ts: number): void {
    db.query(
      `INSERT INTO provider_model (
         route_id, harness_id, provider_id, model_id, display_name, context_window,
         hidden, favorite, last_used_at, retired, provenance, capabilities_json, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
       ON CONFLICT(route_id) DO UPDATE SET
         display_name = excluded.display_name,
         context_window = excluded.context_window,
         hidden = excluded.hidden,
         favorite = excluded.favorite,
         last_used_at = excluded.last_used_at,
         retired = excluded.retired,
         provenance = excluded.provenance,
         capabilities_json = excluded.capabilities_json,
         updated_at = excluded.updated_at`,
    ).run(
      record.routeId,
      record.harnessId,
      record.providerId,
      record.modelId,
      record.displayName,
      record.contextWindow,
      record.hidden ? 1 : 0,
      record.favorite ? 1 : 0,
      record.lastUsedAt,
      record.retired ? 1 : 0,
      record.provenance,
      JSON.stringify(record.capabilities),
      ts,
    );
  }

  const PROVIDER_SELECT = `SELECT provider_id, display_name, kind, compatibility, base_url, models_endpoint,
                  access_mode, account_alias, enabled, available, unavailable_reason, updated_at,
                  api_style, use_with, use_withs_json, models_json
           FROM provider_config`;

  const DEFAULT_CAPS: ModelCapabilities = {
    images: 'unknown',
    tools: 'unknown',
    reasoningEffort: 'unknown',
    cacheControl: 'unknown',
  };

  return {
    seedDefaults() {
      const ts = now();
      const existingProviderIds = new Set(
        db
          .query<{ provider_id: string }, []>('SELECT provider_id FROM provider_config')
          .all()
          .map((r) => r.provider_id),
      );
      const newlySeededProviders = new Set<string>();
      for (const provider of BUILTIN_PROVIDERS) {
        if (!existingProviderIds.has(provider.providerId)) {
          upsertProviderRow(provider, ts);
          newlySeededProviders.add(provider.providerId);
        }
      }
      if (newlySeededProviders.size === 0) return;
      const existingRouteIds = new Set(
        db
          .query<{ route_id: string }, []>('SELECT route_id FROM provider_model')
          .all()
          .map((r) => r.route_id),
      );
      for (const model of BUILTIN_PROVIDER_MODELS) {
        if (newlySeededProviders.has(model.providerId) && !existingRouteIds.has(model.routeId)) {
          upsertModelRow(model, ts);
        }
      }
    },

    listProviders() {
      this.seedDefaults();
      const rows = db
        .query<ProviderRow, []>(
          `${PROVIDER_SELECT}
           ORDER BY CASE WHEN kind = 'builtin' THEN 0 ELSE 1 END, display_name ASC`,
        )
        .all();
      return rows.map(toProviderRecord);
    },

    upsertProvider(record) {
      this.seedDefaults();
      return upsertProviderRow(record, now());
    },

    deleteCustomProvider(input) {
      const existing = db
        .query<{ kind: string }, [string]>(
          'SELECT kind FROM provider_config WHERE provider_id = ?1',
        )
        .get(input.providerId);
      if (existing?.kind !== 'custom') {
        return false;
      }
      const commitDelete = db.transaction(() => {
        db.query('DELETE FROM provider_removed_model WHERE provider_id = ?1').run(input.providerId);
        db.query('DELETE FROM provider_model WHERE provider_id = ?1').run(input.providerId);
        db.query("DELETE FROM provider_config WHERE provider_id = ?1 AND kind = 'custom'").run(
          input.providerId,
        );
      });
      commitDelete();
      return true;
    },

    setProviderEnabled(input) {
      this.seedDefaults();
      const changed = db
        .query('UPDATE provider_config SET enabled = ?2, updated_at = ?3 WHERE provider_id = ?1')
        .run(input.providerId, input.enabled ? 1 : 0, now());
      if (changed.changes === 0) return null;
      const row = db
        .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
        .get(input.providerId);
      return row ? toProviderRecord(row) : null;
    },

    setProviderBindings(input) {
      this.seedDefaults();
      const deduped = [
        ...new Set(input.useWiths.filter((id) => id !== '' && id !== PROVIDER_USE_WITH_DIRECT)),
      ];
      const primary = deduped[0];
      if (!primary) return null;
      const changed = db
        .query(
          'UPDATE provider_config SET use_with = ?2, use_withs_json = ?3, updated_at = ?4 WHERE provider_id = ?1',
        )
        .run(input.providerId, primary, JSON.stringify(deduped), now());
      if (changed.changes === 0) return null;
      const row = db
        .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
        .get(input.providerId);
      return row ? toProviderRecord(row) : null;
    },

    addProviderModel(input) {
      this.seedDefaults();
      const row = db
        .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
        .get(input.providerId);
      if (!row) return null;
      const current = toProviderRecord(row);
      const ts = now();
      const entry: EndpointModel = {
        modelId: input.modelId,
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.contextWindow !== undefined ? { contextWindow: input.contextWindow } : {}),
        ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
        ...(input.reasoningLevels !== undefined
          ? { reasoningLevels: [...input.reasoningLevels] }
          : {}),
        ...(input.inputModalities !== undefined
          ? { inputModalities: [...input.inputModalities] }
          : {}),
        ...(input.outputModalities !== undefined
          ? { outputModalities: [...input.outputModalities] }
          : {}),
        ...(input.imageGeneration !== undefined ? { imageGeneration: input.imageGeneration } : {}),
        ...(input.toolCalls !== undefined ? { toolCalls: input.toolCalls } : {}),
        ...(input.uiTier !== undefined ? { uiTier: input.uiTier } : {}),
      };
      const existingIdx = current.models.findIndex((m) => m.modelId === input.modelId);
      if (existingIdx < 0 && current.models.length >= 256) {
        return { limitExceeded: true };
      }
      const nextModels: EndpointModel[] =
        existingIdx >= 0
          ? current.models.map((m, idx) => (idx === existingIdx ? entry : m))
          : [...current.models, entry];
      const harnessId = current.accessMode === 'local' ? 'local-api' : 'direct-api';
      const routeId = makeModelRouteId(harnessId, current.providerId, input.modelId);
      const existingRoute = db
        .query<ModelRow, [string]>(
          `SELECT route_id, harness_id, provider_id, model_id, display_name, context_window,
                  hidden, favorite, last_used_at, retired, provenance, capabilities_json
           FROM provider_model WHERE route_id = ?1`,
        )
        .get(routeId);
      const priorRoute = existingRoute ? toModelRecord(existingRoute) : null;
      const baseCaps = priorRoute?.capabilities ?? DEFAULT_CAPS;
      const nextCaps: ModelCapabilities = {
        ...baseCaps,
        ...(input.inputModalities !== undefined
          ? {
              images: input.inputModalities.includes('image') ? 'supported' : 'unsupported',
              inputModalities: [...input.inputModalities],
            }
          : {}),
        ...(input.outputModalities !== undefined
          ? { outputModalities: [...input.outputModalities] }
          : {}),
        ...(input.toolCalls !== undefined
          ? { tools: input.toolCalls ? 'supported' : 'unsupported' }
          : {}),
        ...(input.reasoningLevels !== undefined
          ? {
              reasoningEffort: input.reasoningLevels.length > 0 ? 'supported' : 'unsupported',
              reasoningLevels: [...input.reasoningLevels],
            }
          : {}),
        ...(input.maxOutputTokens !== undefined ? { maxOutputTokens: input.maxOutputTokens } : {}),
        ...(input.imageGeneration !== undefined ? { imageGeneration: input.imageGeneration } : {}),
      };
      const commitAdd = db.transaction(() => {
        db.query('DELETE FROM provider_removed_model WHERE provider_id = ?1 AND model_id = ?2').run(
          input.providerId,
          input.modelId,
        );
        db.query(
          'UPDATE provider_config SET models_json = ?2, updated_at = ?3 WHERE provider_id = ?1',
        ).run(input.providerId, JSON.stringify(nextModels), ts);
        upsertModelRow(
          {
            routeId,
            harnessId,
            providerId: current.providerId,
            modelId: input.modelId,
            displayName: input.displayName ?? priorRoute?.displayName ?? input.modelId,
            contextWindow:
              input.contextWindow !== undefined
                ? input.contextWindow
                : (priorRoute?.contextWindow ?? null),
            hidden: priorRoute?.retired ? false : (priorRoute?.hidden ?? false),
            favorite: priorRoute?.retired ? false : (priorRoute?.favorite ?? false),
            lastUsedAt: priorRoute?.lastUsedAt ?? null,
            retired: false,
            provenance: 'user_override',
            capabilities: nextCaps,
          },
          ts,
        );
      });
      commitAdd();
      const updatedRow = db
        .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
        .get(input.providerId);
      if (!updatedRow) return null;
      return { provider: toProviderRecord(updatedRow), models: this.listModels() };
    },

    removeProviderModel(input) {
      this.seedDefaults();
      const row = db
        .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
        .get(input.providerId);
      if (!row) return null;
      const current = toProviderRecord(row);
      const ts = now();
      const nextModels = current.models.filter((m) => m.modelId !== input.modelId);
      const commitRemove = db.transaction(() => {
        db.query(
          'UPDATE provider_config SET models_json = ?2, updated_at = ?3 WHERE provider_id = ?1',
        ).run(input.providerId, JSON.stringify(nextModels), ts);
        db.query('DELETE FROM provider_model WHERE provider_id = ?1 AND model_id = ?2').run(
          input.providerId,
          input.modelId,
        );
        db.query(
          `INSERT INTO provider_removed_model (provider_id, model_id, removed_at)
           VALUES (?1, ?2, ?3)
           ON CONFLICT(provider_id, model_id) DO UPDATE SET removed_at = excluded.removed_at`,
        ).run(input.providerId, input.modelId, ts);
      });
      commitRemove();
      const updatedRow = db
        .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
        .get(input.providerId);
      if (!updatedRow) return null;
      return { provider: toProviderRecord(updatedRow), models: this.listModels() };
    },

    applyDiscoveredModels(input) {
      this.seedDefaults();
      const ts = now();
      let filteredDiff = input.diff;
      const commitDiscovery = db.transaction(() => {
        const removedIds = new Set(
          db
            .query<{ model_id: string }, [string]>(
              'SELECT model_id FROM provider_removed_model WHERE provider_id = ?1',
            )
            .all(input.providerId)
            .map((r) => r.model_id),
        );
        const filteredModels = input.models.filter((m) => !removedIds.has(m.modelId));
        filteredDiff = {
          ...input.diff,
          added: input.diff.added.filter((id) => !removedIds.has(id)),
          changed: input.diff.changed.filter((id) => !removedIds.has(id)),
        };
        if (!filteredDiff.ok) return;

        if (input.updateConfigModels) {
          const latestRow = db
            .query<ProviderRow, [string]>(`${PROVIDER_SELECT} WHERE provider_id = ?1`)
            .get(input.providerId);
          if (latestRow) {
            const latest = toProviderRecord(latestRow);
            const known = new Set(latest.models.map((m) => m.modelId));
            const additions: EndpointModel[] = [];
            for (const m of filteredModels) {
              if (m.retired || known.has(m.modelId)) continue;
              const parsed = endpointModelSchema.safeParse({
                modelId: m.modelId,
                ...(m.displayName !== m.modelId ? { displayName: m.displayName } : {}),
              });
              if (parsed.success) additions.push(parsed.data);
            }
            const room = Math.max(0, 256 - latest.models.length);
            if (additions.length > 0 && room > 0) {
              const merged = [...latest.models, ...additions.slice(0, room)];
              db.query(
                'UPDATE provider_config SET models_json = ?2, updated_at = ?3 WHERE provider_id = ?1',
              ).run(input.providerId, JSON.stringify(merged), ts);
            }
          }
        }

        if (input.upsertRouteModels && filteredModels.length > 0) {
          for (const item of filteredModels) {
            upsertModelRow(item, ts);
          }
        }
      });
      commitDiscovery();
      return { diff: filteredDiff, models: this.listModels() };
    },

    listModels() {
      this.seedDefaults();
      const rows = db
        .query<ModelRow, []>(
          `SELECT route_id, harness_id, provider_id, model_id, display_name, context_window,
                  hidden, favorite, last_used_at, retired, provenance, capabilities_json
           FROM provider_model pm
           WHERE NOT EXISTS (
             SELECT 1 FROM provider_removed_model rm
             WHERE rm.provider_id = pm.provider_id AND rm.model_id = pm.model_id
           )
           ORDER BY favorite DESC, COALESCE(last_used_at, 0) DESC, provider_id ASC, model_id ASC`,
        )
        .all();
      return rows.map(toModelRecord);
    },

    upsertModels(records) {
      const ts = now();
      const tx = db.transaction((items: readonly ModelRouteRecord[]) => {
        for (const item of items) {
          upsertModelRow(item, ts);
        }
      });
      tx(records);
    },

    updateModelFlags(input) {
      const existing = db
        .query<ModelRow, [string]>(
          `SELECT route_id, harness_id, provider_id, model_id, display_name, context_window,
                  hidden, favorite, last_used_at, retired, provenance, capabilities_json
           FROM provider_model WHERE route_id = ?1`,
        )
        .get(input.routeId);
      if (!existing) {
        return null;
      }
      const current = toModelRecord(existing);
      const next: ModelRouteRecord = {
        ...current,
        hidden: input.hidden ?? current.hidden,
        favorite: input.favorite ?? current.favorite,
        lastUsedAt: input.lastUsedAt !== undefined ? input.lastUsedAt : current.lastUsedAt,
      };
      upsertModelRow(next, now());
      return next;
    },

    listHarnessCertifications() {
      const rows = db
        .query<
          {
            harness_id: string;
            state: 'available' | 'unavailable';
            blocker: HarnessBlockerCode | null;
            verified_version: string | null;
            capability_test_date: string | null;
            binary_path: string | null;
            updated_at: number;
          },
          []
        >(
          `SELECT harness_id, state, blocker, verified_version, capability_test_date, binary_path, updated_at
           FROM harness_certification ORDER BY harness_id ASC`,
        )
        .all();
      return rows.map((row) => ({
        harnessId: row.harness_id,
        state: row.state,
        blocker: row.blocker,
        verifiedVersion: row.verified_version,
        capabilityTestDate: row.capability_test_date,
        binaryPath: row.binary_path,
        updatedAt: row.updated_at,
      }));
    },

    upsertHarnessCertification(input) {
      const ts = now();
      db.query(
        `INSERT INTO harness_certification (
           harness_id, state, blocker, verified_version, capability_test_date, binary_path, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(harness_id) DO UPDATE SET
           state = excluded.state,
           blocker = excluded.blocker,
           verified_version = excluded.verified_version,
           capability_test_date = excluded.capability_test_date,
           binary_path = excluded.binary_path,
           updated_at = excluded.updated_at`,
      ).run(
        input.harnessId,
        input.state,
        input.blocker,
        input.verifiedVersion,
        input.capabilityTestDate,
        input.binaryPath,
        ts,
      );
      return { ...input, updatedAt: ts };
    },
  };
}
