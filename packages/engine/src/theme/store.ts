import type { Database } from 'bun:sqlite';
import {
  type AppearanceSettings,
  type AppearanceState,
  appearanceSettingsSchema,
  appearanceStateSchema,
  BUILTIN_THEMES,
  builtinThemeForSlot,
  COLOR_TOKEN_VARS,
  DEFAULT_APPEARANCE_SETTINGS,
  evaluateThemeContrast,
  LOCKED_SAFETY_TOKENS,
  normalizeLegacyThemeId,
  type ThemeColorMap,
  type ThemeSlotKind,
  type ThemeSnapshot,
  themeSnapshotSchema,
} from '@usagii/shared';

const THEME_SLOT_KINDS: readonly ThemeSlotKind[] = ['light', 'dark', 'hc-light', 'hc-dark'];

function isThemeSlotKind(value: unknown): value is ThemeSlotKind {
  return typeof value === 'string' && (THEME_SLOT_KINDS as readonly string[]).includes(value);
}

/** Stable validation error codes thrown by {@link SqliteAppearanceStore} for caller input errors. */
export type AppearanceStoreErrorCode = 'invalid_settings' | 'invalid_theme';

/** Typed validation error distinguishing invalid caller input from internal worker failures. */
export class AppearanceStoreError extends Error {
  readonly code: AppearanceStoreErrorCode;

  constructor(code: AppearanceStoreErrorCode, message: string) {
    super(message);
    this.name = 'AppearanceStoreError';
    this.code = code;
  }
}

/** Persistence contract for per-profile appearance settings and imported theme snapshots. */
export interface AppearanceStore {
  getState(): AppearanceState;
  updateSettings(settings: AppearanceSettings): AppearanceState;
  putTheme(theme: ThemeSnapshot): ThemeSnapshot;
  deleteTheme(themeId: string): AppearanceState;
}

interface SettingsRow {
  settings_json: string;
}

interface ThemeSnapshotRow {
  theme_id: string;
  source_path: string;
  source_app: string;
  digest: string;
  snapshot_json: string;
}

function parseJson(raw: string, label: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new Error(`Persisted ${label} JSON is malformed`);
  }
}

function isCompatibleSlotKind(slot: 'light' | 'dark', slotKind: ThemeSlotKind): boolean {
  return slot === 'light'
    ? slotKind === 'light' || slotKind === 'hc-light'
    : slotKind === 'dark' || slotKind === 'hc-dark';
}

function isCompatibleSlotValue(
  slot: 'light' | 'dark',
  rawValue: AppearanceSettings['lightSlot'],
  themesById: ReadonlyMap<string, ThemeSnapshot>,
): boolean {
  const value = normalizeLegacyThemeId(rawValue);
  if (value === 'high-contrast') {
    return true;
  }
  if (slot === 'light' && value === 'usagii-warm-light') {
    return true;
  }
  if (slot === 'dark' && value === 'usagii-dark') {
    return true;
  }
  const theme = themesById.get(value);
  return theme !== undefined && isCompatibleSlotKind(slot, theme.slotKind);
}

/**
 * Upgrades a persisted snapshot written before a color token existed: fills only the tokens
 * missing from `tokens` with the matching built-in palette (`builtinThemeForSlot(slotKind)`),
 * never overwriting a stored color. Anything malformed is returned as-is for the schema to reject.
 */
function backfillMissingTokens(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;
  const record = raw as Record<string, unknown>;
  const slotKind = record.slotKind;
  const tokens = record.tokens;
  if (
    !isThemeSlotKind(slotKind) ||
    typeof tokens !== 'object' ||
    tokens === null ||
    Array.isArray(tokens)
  ) {
    return raw;
  }
  const stored = tokens as Record<string, unknown>;
  const builtin = BUILTIN_THEMES[builtinThemeForSlot(slotKind)];
  const missing = COLOR_TOKEN_VARS.filter((name) => !Object.hasOwn(stored, name));
  if (missing.length === 0) return raw;
  const filled: Record<string, unknown> = { ...stored };
  for (const name of missing) filled[name] = builtin[name];
  return { ...record, tokens: filled };
}

function normalizeSnapshot(snapshot: ThemeSnapshot): ThemeSnapshot {
  const builtinTokens = BUILTIN_THEMES[builtinThemeForSlot(snapshot.slotKind)];
  const normalizedTokens: ThemeColorMap = { ...snapshot.tokens };
  for (const safetyVar of LOCKED_SAFETY_TOKENS) {
    normalizedTokens[safetyVar] = builtinTokens[safetyVar];
  }

  const normalized: ThemeSnapshot = {
    ...snapshot,
    tokens: normalizedTokens,
    tokenColors: snapshot.tokenColors.map((rule) => ({
      ...rule,
      ...(Array.isArray(rule.scope) ? { scope: [...rule.scope] } : {}),
      settings: { ...rule.settings },
    })),
    failingAaPairs: evaluateThemeContrast(normalizedTokens),
  };

  const checked = themeSnapshotSchema.safeParse(normalized);
  if (!checked.success) {
    throw new AppearanceStoreError('invalid_theme', 'Normalized theme snapshot failed validation');
  }
  return checked.data;
}

/**
 * Worker-side SQLite store for per-profile appearance settings and imported theme snapshots.
 * Validates all inputs before writing and all persisted rows before returning.
 * @primitive SqliteAppearanceStore
 * @invariants
 * - Every write and every persisted row is validated against the `@usagii/shared` schemas.
 * - A stored snapshot missing color tokens added after it was imported is upgraded on read: only
 *   the missing tokens are filled from the built-in palette for its `slotKind`; stored colors are
 *   never overwritten.
 * - Slot assignments that become incompatible (theme deleted or `slotKind` changed) reset to the
 *   built-in defaults in the same transaction.
 * @consumers `AppearanceService` (appearance worker), `packages/engine/test/appearance-store.test.ts`
 */
export class SqliteAppearanceStore implements AppearanceStore {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  /** Returns the validated appearance settings and imported theme snapshots sorted by `themeId`. */
  getState(): AppearanceState {
    return this.readValidatedState();
  }

  /** Replaces singleton appearance settings after validating schema and slot compatibility. */
  updateSettings(settings: AppearanceSettings): AppearanceState {
    const parsed = appearanceSettingsSchema.safeParse(settings);
    if (!parsed.success) {
      throw new AppearanceStoreError('invalid_settings', 'Invalid appearance settings');
    }
    const validated = parsed.data;

    return this.runInTransaction(() => {
      const themes = this.readThemes();
      const themesById = new Map(themes.map((theme) => [theme.themeId, theme]));
      if (
        !isCompatibleSlotValue('light', validated.lightSlot, themesById) ||
        !isCompatibleSlotValue('dark', validated.darkSlot, themesById)
      ) {
        throw new AppearanceStoreError(
          'invalid_settings',
          'Appearance slot references an unknown or incompatible theme',
        );
      }

      this.writeSettings(validated);
      return this.readValidatedState();
    });
  }

  /**
   * Upserts a validated, safety-normalized theme snapshot by `themeId` and atomically resets
   * any slot whose assignment became incompatible with the snapshot's new `slotKind`.
   */
  putTheme(theme: ThemeSnapshot): ThemeSnapshot {
    const parsed = themeSnapshotSchema.safeParse(theme);
    if (!parsed.success) {
      throw new AppearanceStoreError('invalid_theme', 'Invalid theme snapshot');
    }
    const normalized = normalizeSnapshot(parsed.data);

    return this.runInTransaction(() => {
      this.db.run(
        `INSERT INTO theme_snapshots (theme_id, source_path, source_app, digest, snapshot_json)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(theme_id) DO UPDATE SET
           source_path = excluded.source_path,
           source_app = excluded.source_app,
           digest = excluded.digest,
           snapshot_json = excluded.snapshot_json`,
        [
          normalized.themeId,
          normalized.sourcePath,
          normalized.sourceApp,
          normalized.digest,
          JSON.stringify(normalized),
        ],
      );

      const currentSettings = this.readSettings();
      const repairedLight =
        currentSettings.lightSlot === normalized.themeId &&
        !isCompatibleSlotKind('light', normalized.slotKind)
          ? DEFAULT_APPEARANCE_SETTINGS.lightSlot
          : currentSettings.lightSlot;
      const repairedDark =
        currentSettings.darkSlot === normalized.themeId &&
        !isCompatibleSlotKind('dark', normalized.slotKind)
          ? DEFAULT_APPEARANCE_SETTINGS.darkSlot
          : currentSettings.darkSlot;

      if (
        repairedLight !== currentSettings.lightSlot ||
        repairedDark !== currentSettings.darkSlot
      ) {
        this.writeSettings({
          ...currentSettings,
          lightSlot: repairedLight,
          darkSlot: repairedDark,
        });
      }

      const row = this.db
        .query<ThemeSnapshotRow, [string]>(
          `SELECT theme_id, source_path, source_app, digest, snapshot_json
           FROM theme_snapshots
           WHERE theme_id = ?1`,
        )
        .get(normalized.themeId);
      if (row === null) {
        throw new Error('Stored theme snapshot could not be read back');
      }
      return this.decodeThemeRow(row);
    });
  }

  /**
   * Deletes an imported theme snapshot by `themeId` and atomically resets any slot referencing it
   * back to its built-in default. Deleting a nonexistent `themeId` is idempotent.
   */
  deleteTheme(themeId: string): AppearanceState {
    if (typeof themeId !== 'string' || themeId.length === 0) {
      throw new AppearanceStoreError(
        'invalid_theme',
        'Theme identifier must be a non-empty string',
      );
    }

    return this.runInTransaction(() => {
      this.db.run('DELETE FROM theme_snapshots WHERE theme_id = ?1', [themeId]);

      const currentSettings = this.readSettings();
      const repairedLight =
        currentSettings.lightSlot === themeId
          ? DEFAULT_APPEARANCE_SETTINGS.lightSlot
          : currentSettings.lightSlot;
      const repairedDark =
        currentSettings.darkSlot === themeId
          ? DEFAULT_APPEARANCE_SETTINGS.darkSlot
          : currentSettings.darkSlot;

      if (
        repairedLight !== currentSettings.lightSlot ||
        repairedDark !== currentSettings.darkSlot
      ) {
        this.writeSettings({
          ...currentSettings,
          lightSlot: repairedLight,
          darkSlot: repairedDark,
        });
      }

      return this.readValidatedState();
    });
  }

  private runInTransaction<T>(fn: () => T): T {
    try {
      return this.db.transaction(fn)();
    } catch (error) {
      if (error instanceof AppearanceStoreError) {
        throw error;
      }
      throw new Error('Appearance store transaction failed');
    }
  }

  private writeSettings(settings: AppearanceSettings): void {
    const checked = appearanceSettingsSchema.safeParse(settings);
    if (!checked.success) {
      throw new AppearanceStoreError('invalid_settings', 'Invalid appearance settings');
    }
    this.db.run('UPDATE appearance_settings SET settings_json = ?1 WHERE id = 1', [
      JSON.stringify(checked.data),
    ]);
  }

  private readSettings(): AppearanceSettings {
    const row = this.db
      .query<SettingsRow, []>('SELECT settings_json FROM appearance_settings WHERE id = 1')
      .get();
    if (row === null) {
      throw new Error('Persisted appearance settings row is missing');
    }
    const parsed = parseJson(row.settings_json, 'appearance settings');
    const checked = appearanceSettingsSchema.safeParse(parsed);
    if (!checked.success) {
      throw new Error('Persisted appearance settings failed validation');
    }
    return checked.data;
  }

  private decodeThemeRow(row: ThemeSnapshotRow): ThemeSnapshot {
    const parsed = backfillMissingTokens(parseJson(row.snapshot_json, 'theme snapshot'));
    const checked = themeSnapshotSchema.safeParse(parsed);
    if (!checked.success) {
      throw new Error('Persisted theme snapshot failed validation');
    }
    const snapshot = checked.data;
    if (
      snapshot.themeId !== row.theme_id ||
      snapshot.sourcePath !== row.source_path ||
      snapshot.sourceApp !== row.source_app ||
      snapshot.digest !== row.digest
    ) {
      throw new Error('Persisted theme snapshot metadata does not match row columns');
    }
    return snapshot;
  }

  private readThemes(): ThemeSnapshot[] {
    const rows = this.db
      .query<ThemeSnapshotRow, []>(
        `SELECT theme_id, source_path, source_app, digest, snapshot_json
         FROM theme_snapshots
         ORDER BY theme_id ASC`,
      )
      .all();
    return rows.map((row) => this.decodeThemeRow(row));
  }

  private readValidatedState(): AppearanceState {
    const settings = this.readSettings();
    const themes = this.readThemes();
    const checked = appearanceStateSchema.safeParse({ settings, themes });
    if (!checked.success) {
      throw new Error('Persisted appearance state failed validation');
    }
    return checked.data;
  }
}
