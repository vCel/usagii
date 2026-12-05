/**
 * @primitive GenUI elicitation mapper (engine, pure).
 * @invariants Maps an ACP form elicitation (`elicitation/create`, `mode: "form"`, flat
 * `requestedSchema` of primitives and enums) onto the EXISTING premade `Choice` / `Form` GenUI
 * macros the UI already renders, and maps the user's validated card answer back to a typed
 * `{ action: 'accept', content }`. This is the native-question path for every ACP harness whose
 * ask-user tool is surfaced as a form elicitation (Claude Code, OpenCode, Codex, oh-my-pi, Goose,
 * Hermes, Droid, Antigravity, Kimi, Vibe, Copilot, ...) and, through synthesized schemas, for the
 * harness-specific question methods (`native-questions.ts`). Data-driven: a new harness needs no
 * code here. Stages share one normalized model (`NormalizedQuestion`):
 * - `normalizeElicitationSchema` -> `NormalizedQuestion | null` (null = unsupported: nested
 *   objects, arrays other than enum multi-select, unknown types, secret fields (secret-looking
 *   keys/titles, `format: password`, `writeOnly`, `_meta.codex.isSecret`), too many
 *   fields/options). Callers then keep today's behaviour. Options come from `oneOf`/`anyOf`
 *   `{ const, title?, description? }` or a plain `enum` (labels = the value; `enumNames` is never
 *   relied on); multi-select is `{ type: 'array', items: <options> }`.
 * - Companion "other" fields (`question_<n>_custom`, `q<n>_custom`, `q<n>_other`, `q<n>__other`,
 *   `<key>__other`, `question_<n>_other`, Codex `<key>[note]` / `_meta.codex.role: user_note`) fold
 *   into their choice only when they are unconstrained optional strings.
 * - `compileQuestionCard` -> `ElicitationCard`: a lone single-select field => `Choice` (stable
 *   option ids = the const when it is a plain identifier, else `o<i>`; option `desc` from the
 *   option description); anything else (incl. any companion, which needs free text) => `Form`
 *   (`select` / `text` / `number` / `boolean`; a multi-select is one boolean per option labelled
 *   `<question>: <option>`). `default`s prefill but only count once submitted. Question text:
 *   field `description`, then field `title`, then `message`. Field names are synthetic (`f0`,
 *   `f0_1`), values map back by table, never by label guessing.
 * - `decodeCardAnswer` validates against the schema (required, enum membership, integer,
 *   min/max and exclusive bounds, `multipleOf`, length, pattern, `minItems`/`maxItems`; an
 *   optional multi-select with no picks is omitted, a required one still needs them; picking an
 *   `other` sentinel needs non-empty companion text, and a non-sentinel pick drops the
 *   companion) and returns content with the `const`s (never titles), arrays for multi-select,
 *   numbers and booleans, or `null` (the card stays open with `invalid_value`).
 * - `elicitationResponseFor`: answered => `accept`, user dismissal => `decline`, turn
 *   abort/stop => `cancel`. Never fabricates an answer.
 * @consumers `DurableChatService` (ACP `onElicitation` handler), `native-questions.ts`,
 * `packages/engine/test/genui-harness-bridge.test.ts`
 */
import { normalizeUiMacro, type UiMacro } from '@usagii/shared';

export type ElicitationValue = string | number | boolean;

export interface NormalizedOption {
  readonly value: ElicitationValue;
  readonly label: string;
  readonly desc?: string;
}

interface FieldBase {
  /** Original schema property key (content key on accept). */
  readonly key: string;
  /** Short header (`title`), or the key when untitled. */
  readonly title: string;
  readonly titled: boolean;
  /** Longer question text (`description`), when present. */
  readonly question?: string;
  readonly required: boolean;
}

export type NormalizedField =
  | (FieldBase & {
      readonly kind: 'text';
      readonly def?: string;
      readonly minLength?: number;
      readonly maxLength?: number;
      readonly pattern?: string;
      /** Key of the choice this optional free-text field annotates ("Other", note). */
      readonly companionOf?: string;
    })
  | (FieldBase & {
      readonly kind: 'number';
      readonly integer: boolean;
      readonly def?: number;
      readonly minimum?: number;
      readonly maximum?: number;
      readonly exclusiveMinimum?: number;
      readonly exclusiveMaximum?: number;
      readonly multipleOf?: number;
    })
  | (FieldBase & { readonly kind: 'boolean'; readonly def?: boolean })
  | (FieldBase & {
      readonly kind: 'single';
      readonly options: readonly NormalizedOption[];
      readonly def?: ElicitationValue;
    })
  | (FieldBase & {
      readonly kind: 'multi';
      readonly options: readonly NormalizedOption[];
      readonly minItems?: number;
      readonly maxItems?: number;
      readonly def?: readonly ElicitationValue[];
    });

/** Harness-neutral question model shared by ACP elicitations and native question payloads. */
export interface NormalizedQuestion {
  /** Elicitation `message`. */
  readonly message: string;
  /** Schema-level `title`, when present. */
  readonly title?: string;
  readonly fields: readonly NormalizedField[];
}

type ChoiceMacro = Extract<UiMacro, { type: 'Choice' }>;
type FormMacro = Extract<UiMacro, { type: 'Form' }>;

interface FormSlot {
  readonly field: NormalizedField;
  /** Synthetic form field name(s): one per field, or one per option for multi-select. */
  readonly names: readonly string[];
  /** Select label -> option (single choices). */
  readonly byLabel?: ReadonlyMap<string, NormalizedOption>;
}

export type ElicitationCard =
  | {
      readonly kind: 'choice';
      readonly macro: ChoiceMacro;
      readonly field: Extract<NormalizedField, { kind: 'single' }>;
      /** Option id -> option. */
      readonly byId: ReadonlyMap<string, NormalizedOption>;
    }
  | { readonly kind: 'form'; readonly macro: FormMacro; readonly slots: readonly FormSlot[] };

export type ElicitationOutcome =
  | { readonly kind: 'answered'; readonly answer: unknown }
  | { readonly kind: 'dismissed' }
  | { readonly kind: 'aborted' };

export type ElicitationContent = Record<string, ElicitationValue | ElicitationValue[]>;

export interface ElicitationResponseShape {
  readonly action: 'accept' | 'decline' | 'cancel';
  readonly content?: ElicitationContent;
}

const MAX_FORM_FIELDS = 64;
const MAX_OPTIONS = 128;
const SHORT_TEXT = 512;
const LONG_TEXT = 4096;
/** Option `const` that means "Other" (Droid): picking it requires companion text. */
const OTHER_SENTINEL = 'other';
/** Secret-looking keys/titles are never shown in a journaled card (mirrors the GenUI name guard). */
const SENSITIVE =
  /secret|password|passwd|apikey|api[_ -]?key|authorization|credential|cookie|bearer|access[_ -]?token|refresh[_ -]?token|session[_ -]?token|private[_ -]?key|^token$|^key$/i;
/** Option values usable verbatim as Choice option ids. */
const CHOICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** Companion key patterns; capture group 1 is the key of the choice they annotate. */
const COMPANION_PATTERNS: readonly RegExp[] = [
  /^(question_\d+)_custom$/, // Claude Code
  /^(q\d+)_custom$/, // OpenCode
  /^(question_\d+)_other$/, // Droid
  /^(q\d+)_other$/, // Antigravity (1-based)
  /^(.+)__other$/, // oh-my-pi `<key>__other`
  /^(.+)\[note\]$/, // Codex note
];

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function nonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function isValidPattern(pattern: string): boolean {
  try {
    return new RegExp(pattern, 'u').source.length > 0;
  } catch {
    return false;
  }
}

function isElicitationValue(value: unknown): value is ElicitationValue {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

/** `_meta.codex.<key>` of a schema node (Codex hints), else undefined. */
function codexMeta(node: Record<string, unknown>, key: string): unknown {
  const meta = node._meta;
  if (!isRecord(meta) || !isRecord(meta.codex)) return undefined;
  return meta.codex[key];
}

/** Plain `enum` or `oneOf`/`anyOf` of `{ const, title?, description? }`. */
function readOptions(schema: Record<string, unknown>): NormalizedOption[] | null | undefined {
  if (Array.isArray(schema.enum)) {
    const options: NormalizedOption[] = [];
    for (const value of schema.enum) {
      if (!isElicitationValue(value)) return null;
      options.push({ value, label: String(value) });
    }
    return options;
  }
  const variants = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : undefined;
  if (variants === undefined) return undefined;
  const options: NormalizedOption[] = [];
  for (const variant of variants) {
    if (!isRecord(variant) || !isElicitationValue(variant.const)) return null;
    const desc = nonEmptyString(variant.description);
    options.push({
      value: variant.const,
      label: nonEmptyString(variant.title) ?? String(variant.const),
      ...(desc ? { desc } : {}),
    });
  }
  return options;
}

function validOptionList(options: readonly NormalizedOption[]): boolean {
  if (options.length === 0 || options.length > MAX_OPTIONS) return false;
  return new Set(options.map((o) => JSON.stringify(o.value))).size === options.length;
}

function normalizeProperty(key: string, raw: unknown, required: boolean): NormalizedField | null {
  if (!isRecord(raw)) return null;
  const explicitTitle = nonEmptyString(raw.title);
  const title = explicitTitle ?? key;
  const question = nonEmptyString(raw.description);
  if (SENSITIVE.test(key) || SENSITIVE.test(title) || codexMeta(raw, 'isSecret') === true) {
    return null;
  }
  const base: FieldBase = {
    key,
    title,
    titled: explicitTitle !== undefined,
    ...(question ? { question } : {}),
    required,
  };

  const options = readOptions(raw);
  if (options === null) return null;
  if (options !== undefined) {
    if (!validOptionList(options)) return null;
    const def = isElicitationValue(raw.default) ? raw.default : undefined;
    return {
      ...base,
      kind: 'single',
      options,
      ...(def !== undefined && options.some((o) => o.value === def) ? { def } : {}),
    };
  }

  switch (raw.type) {
    case 'string': {
      if (raw.format === 'password' || raw.writeOnly === true) return null;
      const minLength = nonNegativeInt(raw.minLength);
      const maxLength = nonNegativeInt(raw.maxLength);
      const pattern = typeof raw.pattern === 'string' ? raw.pattern : undefined;
      if (pattern !== undefined && !isValidPattern(pattern)) return null;
      return {
        ...base,
        kind: 'text',
        ...(typeof raw.default === 'string' ? { def: raw.default } : {}),
        ...(minLength !== undefined ? { minLength } : {}),
        ...(maxLength !== undefined ? { maxLength } : {}),
        ...(pattern !== undefined ? { pattern } : {}),
        ...(codexMeta(raw, 'role') === 'user_note' ? { companionOf: '' } : {}),
      };
    }
    case 'number':
    case 'integer': {
      const def = finiteNumber(raw.default);
      const minimum = finiteNumber(raw.minimum);
      const maximum = finiteNumber(raw.maximum);
      const exclusiveMinimum = finiteNumber(raw.exclusiveMinimum);
      const exclusiveMaximum = finiteNumber(raw.exclusiveMaximum);
      const multipleOf = finiteNumber(raw.multipleOf);
      // JSON-schema `multipleOf` must be strictly positive: anything else cannot be mirrored.
      if (raw.multipleOf !== undefined && (multipleOf === undefined || multipleOf <= 0))
        return null;
      return {
        ...base,
        kind: 'number',
        integer: raw.type === 'integer',
        ...(def !== undefined ? { def } : {}),
        ...(minimum !== undefined ? { minimum } : {}),
        ...(maximum !== undefined ? { maximum } : {}),
        ...(exclusiveMinimum !== undefined ? { exclusiveMinimum } : {}),
        ...(exclusiveMaximum !== undefined ? { exclusiveMaximum } : {}),
        ...(multipleOf !== undefined ? { multipleOf } : {}),
      };
    }
    case 'boolean':
      return {
        ...base,
        kind: 'boolean',
        ...(typeof raw.default === 'boolean' ? { def: raw.default } : {}),
      };
    case 'array': {
      if (!isRecord(raw.items)) return null;
      const itemOptions = readOptions(raw.items);
      if (!itemOptions || !validOptionList(itemOptions)) return null;
      const minItems = nonNegativeInt(raw.minItems);
      const maxItems = nonNegativeInt(raw.maxItems);
      const def = Array.isArray(raw.default)
        ? raw.default.filter(
            (v): v is ElicitationValue =>
              isElicitationValue(v) && itemOptions.some((o) => o.value === v),
          )
        : undefined;
      return {
        ...base,
        kind: 'multi',
        options: itemOptions,
        ...(minItems !== undefined ? { minItems } : {}),
        ...(maxItems !== undefined ? { maxItems } : {}),
        ...(def !== undefined && def.length > 0 ? { def } : {}),
      };
    }
    default:
      return null;
  }
}

/** An optional string with no constraints: the only shape a companion may have. */
function isUnconstrainedOptionalText(field: NormalizedField): boolean {
  return (
    field.kind === 'text' &&
    !field.required &&
    field.minLength === undefined &&
    field.maxLength === undefined &&
    field.pattern === undefined
  );
}

/** Resolves which choice each companion annotates (name pattern or Codex `user_note` role). */
function linkCompanions(fields: readonly NormalizedField[]): NormalizedField[] {
  const choiceKeys = fields
    .filter((f) => f.kind === 'single' || f.kind === 'multi')
    .map((f) => f.key);
  return fields.map((field) => {
    if (field.kind !== 'text') return field;
    const { companionOf: _hint, ...plain } = field;
    if (!isUnconstrainedOptionalText(field)) return plain;
    for (const pattern of COMPANION_PATTERNS) {
      const base = pattern.exec(field.key)?.[1];
      if (base !== undefined && choiceKeys.includes(base)) return { ...plain, companionOf: base };
    }
    if (field.companionOf !== undefined) {
      // Codex `user_note`: the choice whose key prefixes the note, else the only choice.
      const owner =
        choiceKeys.find((k) => field.key.startsWith(k)) ??
        (choiceKeys.length === 1 ? choiceKeys[0] : undefined);
      if (owner !== undefined) return { ...plain, companionOf: owner };
    }
    return plain;
  });
}

/**
 * Normalizes a form elicitation `requestedSchema` (flat JSON-schema object) into the shared
 * question model. Returns `null` for anything the premade cards cannot represent faithfully, or
 * when the request/schema `_meta.codex.isSecret` marks it secret.
 */
export function normalizeElicitationSchema(
  message: string,
  requestedSchema: Readonly<Record<string, unknown>> | undefined,
  requestMeta?: Readonly<Record<string, unknown>>,
): NormalizedQuestion | null {
  if (!requestedSchema || !isRecord(requestedSchema)) return null;
  if (requestedSchema.type !== undefined && requestedSchema.type !== 'object') return null;
  if (codexMeta(requestedSchema, 'isSecret') === true) return null;
  if (requestMeta && codexMeta({ _meta: requestMeta }, 'isSecret') === true) return null;
  const properties = requestedSchema.properties;
  if (!isRecord(properties)) return null;
  const keys = Object.keys(properties);
  if (keys.length === 0) return null;
  const required = new Set(
    Array.isArray(requestedSchema.required)
      ? requestedSchema.required.filter((k): k is string => typeof k === 'string')
      : [],
  );
  const fields: NormalizedField[] = [];
  for (const key of keys) {
    const field = normalizeProperty(key, properties[key], required.has(key));
    if (!field) return null;
    fields.push(field);
  }
  const title = nonEmptyString(requestedSchema.title);
  return {
    message: message.trim() || 'Input requested',
    ...(title ? { title } : {}),
    fields: linkCompanions(fields),
  };
}

/** Question text: field `description`, then field `title`, then the elicitation `message`. */
function questionText(field: NormalizedField, message: string): string {
  if (field.question) return field.question;
  if (field.titled)
    return message && message !== field.title ? `${field.title}: ${message}` : field.title;
  return message;
}

function fieldLabel(
  field: NormalizedField,
  byKey: ReadonlyMap<string, NormalizedField>,
  multi: boolean,
): string {
  if (field.kind === 'text' && field.companionOf) {
    const owner = byKey.get(field.companionOf);
    const ownerName = owner ? (owner.titled ? owner.title : (owner.question ?? owner.key)) : '';
    const own = field.titled ? field.title : 'Other';
    return multi && ownerName ? `${ownerName}: ${own}` : own;
  }
  if (field.question && field.titled) return `${field.title}: ${field.question}`;
  return field.question ?? field.title;
}

/** Unique select labels: duplicates get a ` (n)` suffix so every label maps to one option. */
function uniqueLabels(options: readonly NormalizedOption[]): string[] {
  const seen = new Map<string, number>();
  return options.map((o) => {
    const base = clip(o.label, SHORT_TEXT - 6);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base} (${String(count)})`;
  });
}

function compileChoice(
  field: Extract<NormalizedField, { kind: 'single' }>,
  message: string,
): ElicitationCard | null {
  const q = clip(questionText(field, message), LONG_TEXT);
  const valueIds = field.options.every(
    (o) => typeof o.value === 'string' && CHOICE_ID.test(o.value),
  );
  // Stable ids: the option's own const when it is a plain identifier (pi-acp `choice-0`, Droid
  // `option_1`), else its index; the index form also covers consts the GenUI id guard rejects.
  for (const useValues of valueIds ? [true, false] : [false]) {
    const byId = new Map<string, NormalizedOption>();
    const opts = field.options.map((option, i) => {
      const id = useValues ? String(option.value) : `o${String(i)}`;
      byId.set(id, option);
      return {
        id,
        label: clip(option.label, SHORT_TEXT),
        ...(option.desc ? { desc: clip(option.desc, LONG_TEXT) } : {}),
      };
    });
    try {
      const macro = normalizeUiMacro({ type: 'Choice', props: { q, opts } });
      if (macro.type === 'Choice') return { kind: 'choice', macro, field, byId };
    } catch {
      // Try the index-id form next (or give up).
    }
  }
  return null;
}

/**
 * Compiles the shared question model into an existing premade card (`Choice` or `Form`), or
 * `null` when the result would not fit the card contracts (validated with `normalizeUiMacro`).
 */
export function compileQuestionCard(question: NormalizedQuestion): ElicitationCard | null {
  const [only] = question.fields;
  if (question.fields.length === 1 && only?.kind === 'single') {
    return compileChoice(only, question.message);
  }

  const byKey = new Map(question.fields.map((f) => [f.key, f]));
  const questionCount = question.fields.filter((f) => !(f.kind === 'text' && f.companionOf)).length;
  const multi = questionCount > 1;
  const slots: FormSlot[] = [];
  const formFields: Array<Record<string, unknown>> = [];
  for (const [i, field] of question.fields.entries()) {
    const name = `f${String(i)}`;
    const label = clip(fieldLabel(field, byKey, multi), SHORT_TEXT);
    switch (field.kind) {
      case 'text':
        formFields.push({
          name,
          label,
          type: 'text',
          ...(field.def !== undefined ? { def: field.def } : {}),
        });
        slots.push({ field, names: [name] });
        break;
      case 'number':
        formFields.push({
          name,
          label,
          type: 'number',
          ...(field.def !== undefined ? { def: field.def } : {}),
        });
        slots.push({ field, names: [name] });
        break;
      case 'boolean':
        formFields.push({ name, label, type: 'boolean', def: field.def ?? false });
        slots.push({ field, names: [name] });
        break;
      case 'single': {
        const labels = uniqueLabels(field.options);
        const byLabel = new Map<string, NormalizedOption>();
        for (const [j, option] of field.options.entries()) byLabel.set(labels[j] as string, option);
        const defIndex =
          field.def !== undefined ? field.options.findIndex((o) => o.value === field.def) : -1;
        formFields.push({
          name,
          label,
          type: 'select',
          opts: labels,
          ...(defIndex >= 0 ? { def: labels[defIndex] } : {}),
        });
        slots.push({ field, names: [name], byLabel });
        break;
      }
      case 'multi': {
        const names: string[] = [];
        for (const [j, option] of field.options.entries()) {
          const optName = `${name}_${String(j)}`;
          names.push(optName);
          formFields.push({
            name: optName,
            label: clip(`${label}: ${option.label}`, SHORT_TEXT),
            type: 'boolean',
            def: field.def?.some((v) => v === option.value) ?? false,
          });
        }
        slots.push({ field, names });
        break;
      }
    }
  }
  if (formFields.length === 0 || formFields.length > MAX_FORM_FIELDS) return null;
  const title = clip(question.title ?? question.message, SHORT_TEXT);
  try {
    const macro = normalizeUiMacro({ type: 'Form', props: { title, fields: formFields } });
    if (macro.type !== 'Form') return null;
    return { kind: 'form', macro, slots };
  } catch {
    return null;
  }
}

function textValid(field: Extract<NormalizedField, { kind: 'text' }>, value: string): boolean {
  if (field.minLength !== undefined && value.length < field.minLength) return false;
  if (field.maxLength !== undefined && value.length > field.maxLength) return false;
  if (field.pattern !== undefined && !new RegExp(field.pattern, 'u').test(value)) return false;
  return true;
}

/** `multipleOf` with a relative epsilon so `0.3 / 0.1` is accepted as 3. */
function multipleOfValid(value: number, step: number): boolean {
  const quotient = value / step;
  return Math.abs(quotient - Math.round(quotient)) <= 1e-9 * Math.max(1, Math.abs(quotient));
}

function hasOtherSentinel(field: NormalizedField | undefined): boolean {
  return (
    (field?.kind === 'single' || field?.kind === 'multi') &&
    field.options.some((o) => o.value === OTHER_SENTINEL)
  );
}

function pickedOther(value: ElicitationValue | ElicitationValue[] | undefined): boolean {
  return Array.isArray(value) ? value.includes(OTHER_SENTINEL) : value === OTHER_SENTINEL;
}

/**
 * Validates the coordinator's card answer (`{ choiceId, label }` for `Choice`, `{ values }` for
 * `Form`) against the original schema and returns typed `content`, or `null` when it violates the
 * schema (the caller rejects with `invalid_value` and the card stays open).
 */
export function decodeCardAnswer(
  card: ElicitationCard,
  answer: unknown,
): ElicitationContent | null {
  if (!isRecord(answer)) return null;
  if (card.kind === 'choice') {
    const id = typeof answer.choiceId === 'string' ? answer.choiceId : undefined;
    const option = id !== undefined ? card.byId.get(id) : undefined;
    return option ? { [card.field.key]: option.value } : null;
  }
  const values = answer.values;
  if (!isRecord(values)) return null;
  const content: ElicitationContent = {};
  const companions: Array<{ readonly owner: string; readonly key: string; readonly text: string }> =
    [];
  for (const slot of card.slots) {
    const field = slot.field;
    const [name] = slot.names;
    if (name === undefined) return null;
    const raw = values[name];
    switch (field.kind) {
      case 'text': {
        if (typeof raw !== 'string') return null;
        if (field.companionOf) {
          companions.push({ owner: field.companionOf, key: field.key, text: raw.trim() });
          break;
        }
        if (raw.length === 0 && !field.required) break;
        if (!textValid(field, raw)) return null;
        content[field.key] = raw;
        break;
      }
      case 'number': {
        if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
        if (field.integer && !Number.isInteger(raw)) return null;
        if (field.minimum !== undefined && raw < field.minimum) return null;
        if (field.maximum !== undefined && raw > field.maximum) return null;
        if (field.exclusiveMinimum !== undefined && raw <= field.exclusiveMinimum) return null;
        if (field.exclusiveMaximum !== undefined && raw >= field.exclusiveMaximum) return null;
        if (field.multipleOf !== undefined && !multipleOfValid(raw, field.multipleOf)) return null;
        content[field.key] = raw;
        break;
      }
      case 'boolean': {
        if (typeof raw !== 'boolean') return null;
        content[field.key] = raw;
        break;
      }
      case 'single': {
        const option = typeof raw === 'string' ? slot.byLabel?.get(raw) : undefined;
        if (!option) return null;
        content[field.key] = option.value;
        break;
      }
      case 'multi': {
        const picked: ElicitationValue[] = [];
        for (const [j, optName] of slot.names.entries()) {
          const flag = values[optName];
          if (typeof flag !== 'boolean') return null;
          const option = field.options[j];
          if (flag && option) picked.push(option.value);
        }
        // An optional empty pick is simply omitted (like optional text); a required one still
        // needs `minItems` picks (or one, when the schema sets no minimum).
        if (picked.length === 0 && !field.required) break;
        if (field.minItems !== undefined && picked.length < field.minItems) return null;
        if (field.maxItems !== undefined && picked.length > field.maxItems) return null;
        if (field.required && field.minItems === undefined && picked.length === 0) return null;
        content[field.key] = picked;
        break;
      }
    }
  }
  const byKey = new Map(card.slots.map((s) => [s.field.key, s.field]));
  for (const companion of companions) {
    const owner = byKey.get(companion.owner);
    if (hasOtherSentinel(owner)) {
      // Droid: the `other` sentinel needs companion text; any other pick drops it.
      const otherPicked = pickedOther(content[companion.owner]);
      if (otherPicked && companion.text.length === 0) return null;
      if (otherPicked) content[companion.key] = companion.text;
      continue;
    }
    if (companion.text.length > 0) content[companion.key] = companion.text;
  }
  return content;
}

/**
 * Maps how the card settled onto the ACP elicitation response: answered => `accept` with typed
 * content, user dismissal => `decline` (the agent is told the user skipped), turn abort/stop or an
 * answer that cannot be decoded => `cancel`. Never fabricates content.
 */
export function elicitationResponseFor(
  card: ElicitationCard,
  outcome: ElicitationOutcome,
): ElicitationResponseShape {
  if (outcome.kind === 'dismissed') return { action: 'decline' };
  if (outcome.kind === 'aborted') return { action: 'cancel' };
  const content = decodeCardAnswer(card, outcome.answer);
  return content ? { action: 'accept', content } : { action: 'cancel' };
}

/** Convenience: schema -> card in one step (`null` = unsupported, keep today's behaviour). */
export function mapElicitationToCard(
  message: string,
  requestedSchema: Readonly<Record<string, unknown>> | undefined,
  requestMeta?: Readonly<Record<string, unknown>>,
): ElicitationCard | null {
  const question = normalizeElicitationSchema(message, requestedSchema, requestMeta);
  return question ? compileQuestionCard(question) : null;
}
