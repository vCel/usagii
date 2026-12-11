/**
 * @primitive GenUI single-use interactive block coordinator & local state handler (engine service).
 * @invariants Correlates blocking `Choice` and `Form` submissions by `(threadId, turnId, blockId)`
 * with strict schema validation and single-use settlement (duplicates/late submits -> `stale_action`,
 * wrong turn -> `wrong_turn`, unknown block -> `not_found`, invalid payload -> `invalid_value`).
 * Non-blocking `local` state actions are single-use per `(threadId, turnId, blockId, actionId)`,
 * must resolve to a block the turn actually emitted, may only patch `/state` (never `/root` or
 * `/elements`), and settle immediately via `ui_action_result` (`ok`) without resolving blocking
 * tool calls or starting a new model turn.
 * Parent `AbortSignal` or `abortTurn` cancels pending awaits synchronously (`<250ms` SLA).
 * An optional per-block `validate` (ACP elicitation schemas) rejects otherwise well-typed answers
 * with `invalid_value` without settling, so the card stays open for a corrected submit.
 * Correlation bookkeeping is bounded so a long-lived sidecar cannot leak memory.
 * @consumers GenUiToolBridge, DurableChatService, EnginePipeServer, genui tests.
 */
import {
  CHOICE_CUSTOM_ANSWER_ID,
  type JsonPatchOp,
  MAX_CHOICE_CUSTOM_ANSWER_CHARS,
  MAX_INLINE_ATTACHMENT_DATA_URL_CHARS,
  MAX_INLINE_ATTACHMENTS,
  type UiActionRejectionCode,
  type UiActionResult,
  UiActionResultSchema,
  type UiInteractionSubmit,
  UiInteractionSubmitSchema,
  type UiMacro,
} from '@usagii/shared';

export type PendingInteractiveMacro = Extract<
  UiMacro,
  { type: 'Choice' | 'Form' | 'PagedPrompt' | 'SecretInput' }
>;

export interface GenUiInteractionCoordinatorOptions {
  readonly onActionResult?: (threadId: string, result: UiActionResult) => void;
}

interface PendingEntry {
  readonly threadId: string;
  readonly turnId: string;
  readonly blockId: string;
  readonly macro: PendingInteractiveMacro;
  /** Extra caller-side validation of the built-in-validated answer (false => `invalid_value`, stays pending). */
  readonly validate?: (answer: unknown) => boolean;
  settled: boolean;
  readonly resolve: (answer: unknown) => void;
  readonly cleanup: () => void;
}

/**
 * Local (non-blocking) actions may only mutate a block's ephemeral UI state. They can never
 * replace the rendered spec or its root, so a client cannot inject macros that skipped model
 * normalization.
 */
function isLocalStatePath(path: string): boolean {
  return path === '/state' || path.startsWith('/state/');
}

/** A local patch may not read from or write to anything outside the block's ephemeral state. */
function isLocalStatePatch(op: JsonPatchOp): boolean {
  if (!isLocalStatePath(op.path)) return false;
  if ((op.op === 'move' || op.op === 'copy') && !isLocalStatePath(op.from)) return false;
  return true;
}

/** Bounds bookkeeping maps so a long-lived sidecar cannot grow without limit. */
function trimOldest(collection: Map<string, unknown> | Set<string>, max: number): void {
  if (collection.size <= max) return;
  const oldest = collection.keys().next();
  if (!oldest.done) collection.delete(oldest.value);
}

function parseOptionalNote(
  rec: Record<string, unknown>,
): { readonly ok: true; readonly note?: string } | { readonly ok: false } {
  if (rec.note === undefined) return { ok: true };
  if (typeof rec.note !== 'string') return { ok: false };
  const trimmed = rec.note.trim();
  return trimmed.length > 0 ? { ok: true, note: trimmed } : { ok: true };
}

/** A file or image the user attached to an inline prompt (name, type and size; small files also inline their content). */
interface InlineAnswerAttachment {
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly dataUrl?: string;
}

const ATTACHMENT_KEYS = new Set(['name', 'mimeType', 'sizeBytes', 'dataUrl']);

/**
 * Validates the optional `attachments` list sent by the inline attachment bar: at most
 * `MAX_INLINE_ATTACHMENTS` plain `{ name, mimeType, sizeBytes, dataUrl? }` records, where an inline
 * `dataUrl` must be a `data:` URL no longer than `MAX_INLINE_ATTACHMENT_DATA_URL_CHARS`.
 */
function parseOptionalAttachments(
  rec: Record<string, unknown>,
):
  | { readonly ok: true; readonly attachments?: readonly InlineAnswerAttachment[] }
  | { readonly ok: false } {
  if (rec.attachments === undefined) return { ok: true };
  if (!Array.isArray(rec.attachments) || rec.attachments.length > MAX_INLINE_ATTACHMENTS) {
    return { ok: false };
  }
  const attachments: InlineAnswerAttachment[] = [];
  for (const item of rec.attachments) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return { ok: false };
    const att = item as Record<string, unknown>;
    if (Object.keys(att).some((key) => !ATTACHMENT_KEYS.has(key))) return { ok: false };
    const { name, mimeType, sizeBytes, dataUrl } = att;
    if (typeof name !== 'string' || name.length === 0 || name.length > 512) return { ok: false };
    if (typeof mimeType !== 'string' || mimeType.length === 0 || mimeType.length > 255) {
      return { ok: false };
    }
    if (typeof sizeBytes !== 'number' || !Number.isInteger(sizeBytes) || sizeBytes < 0) {
      return { ok: false };
    }
    if (
      dataUrl !== undefined &&
      (typeof dataUrl !== 'string' ||
        !dataUrl.startsWith('data:') ||
        dataUrl.length > MAX_INLINE_ATTACHMENT_DATA_URL_CHARS)
    ) {
      return { ok: false };
    }
    attachments.push({ name, mimeType, sizeBytes, ...(dataUrl ? { dataUrl } : {}) });
  }
  return attachments.length > 0 ? { ok: true, attachments } : { ok: true };
}

/** Validates the optional free-text `customAnswer` of a `Choice` with `allowCustomAnswer`. */
function parseOptionalCustomAnswer(
  rec: Record<string, unknown>,
): { readonly ok: true; readonly customAnswer?: string } | { readonly ok: false } {
  if (rec.customAnswer === undefined) return { ok: true };
  if (typeof rec.customAnswer !== 'string') return { ok: false };
  const trimmed = rec.customAnswer.trim();
  if (trimmed.length > MAX_CHOICE_CUSTOM_ANSWER_CHARS) return { ok: false };
  return trimmed.length > 0 ? { ok: true, customAnswer: trimmed } : { ok: true };
}

function parseDismissal(rawValue: unknown): {
  readonly dismissed: true;
  readonly note?: string;
  readonly attachments?: readonly InlineAnswerAttachment[];
} | null {
  if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) return null;
  const rec = rawValue as Record<string, unknown>;
  if (rec.dismissed !== true) return null;
  for (const key of Object.keys(rec)) {
    if (key !== 'dismissed' && key !== 'note' && key !== 'attachments') return null;
  }
  const noteRes = parseOptionalNote(rec);
  if (!noteRes.ok) return null;
  const attRes = parseOptionalAttachments(rec);
  if (!attRes.ok) return null;
  return {
    dismissed: true,
    ...(noteRes.note ? { note: noteRes.note } : {}),
    ...(attRes.attachments ? { attachments: attRes.attachments } : {}),
  };
}

function validateInteractiveAnswer(
  macro: PendingInteractiveMacro,
  rawValue: unknown,
): { readonly ok: true; readonly answer: unknown } | { readonly ok: false } {
  const dismissal = parseDismissal(rawValue);
  if (dismissal) {
    return { ok: true, answer: dismissal };
  }

  if (macro.type === 'Choice') {
    if (typeof rawValue === 'object' && rawValue !== null && !Array.isArray(rawValue)) {
      const rec = rawValue as Record<string, unknown>;
      const noteRes = parseOptionalNote(rec);
      if (!noteRes.ok) return { ok: false };
      const attRes = parseOptionalAttachments(rec);
      if (!attRes.ok) return { ok: false };
      const customRes = parseOptionalCustomAnswer(rec);
      if (!customRes.ok) return { ok: false };
      const allowCustom = macro.props.allowCustomAnswer === true;
      // A custom answer is only accepted when the card offered "Other".
      if (customRes.customAnswer !== undefined && !allowCustom) return { ok: false };
      const extras = {
        ...(customRes.customAnswer !== undefined ? { customAnswer: customRes.customAnswer } : {}),
        ...(attRes.attachments ? { attachments: attRes.attachments } : {}),
        ...(noteRes.note ? { note: noteRes.note } : {}),
      };

      if (macro.props.multiple) {
        if (!Array.isArray(rec.choiceIds)) return { ok: false };
        const seen = new Set<string>();
        const choiceIds: string[] = [];
        const labels: string[] = [];
        for (const item of rec.choiceIds) {
          if (typeof item !== 'string') return { ok: false };
          const option = macro.props.opts.find((opt) => opt.id === item);
          if (!option) return { ok: false };
          if (!seen.has(option.id)) {
            seen.add(option.id);
            choiceIds.push(option.id);
            labels.push(option.label);
          }
        }
        // With "Other" ticked, a typed answer or an attached file alone is a valid pick.
        const hasCustomContent =
          allowCustom && (customRes.customAnswer !== undefined || attRes.attachments !== undefined);
        if (choiceIds.length === 0 && !hasCustomContent) return { ok: false };
        return { ok: true, answer: { choiceIds, labels, ...extras } };
      }

      const candidate = rec.id ?? rec.choiceId ?? rec.selected;
      if (typeof candidate !== 'string' || !candidate) return { ok: false };
      const option = macro.props.opts.find((opt) => opt.id === candidate);
      if (option) {
        // A custom answer only goes with the "Other" pick, never alongside a listed option.
        if (customRes.customAnswer !== undefined) return { ok: false };
        return { ok: true, answer: { choiceId: option.id, label: option.label, ...extras } };
      }
      if (candidate === CHOICE_CUSTOM_ANSWER_ID && allowCustom) {
        if (customRes.customAnswer === undefined && !attRes.attachments) return { ok: false };
        return {
          ok: true,
          answer: {
            choiceId: CHOICE_CUSTOM_ANSWER_ID,
            label: customRes.customAnswer ?? 'Other',
            ...extras,
          },
        };
      }
      return { ok: false };
    }

    if (!macro.props.multiple && typeof rawValue === 'string' && rawValue.length > 0) {
      const option = macro.props.opts.find((opt) => opt.id === rawValue);
      if (!option) return { ok: false };
      return { ok: true, answer: { choiceId: option.id, label: option.label } };
    }
    return { ok: false };
  }

  if (macro.type === 'PagedPrompt') {
    if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) {
      return { ok: false };
    }
    const rec = rawValue as Record<string, unknown>;
    const noteRes = parseOptionalNote(rec);
    if (!noteRes.ok) return { ok: false };
    if (typeof rec.answers !== 'object' || rec.answers === null || Array.isArray(rec.answers)) {
      return { ok: false };
    }
    const pageById = new Map(macro.props.pages.map((p) => [p.id, p]));
    const rawAnswers = rec.answers as Record<string, unknown>;
    const normalized: Record<string, string | string[]> = {};
    for (const [pageId, val] of Object.entries(rawAnswers)) {
      const page = pageById.get(pageId);
      if (!page) return { ok: false };
      if (typeof val === 'string') {
        normalized[pageId] = val;
      } else if (Array.isArray(val) && val.every((v) => typeof v === 'string')) {
        normalized[pageId] = [...val];
      } else {
        return { ok: false };
      }
    }
    let pageAttachments: Record<string, readonly InlineAnswerAttachment[]> | undefined;
    if (rec.attachments !== undefined) {
      if (
        typeof rec.attachments !== 'object' ||
        rec.attachments === null ||
        Array.isArray(rec.attachments)
      ) {
        return { ok: false };
      }
      pageAttachments = {};
      for (const [pageId, list] of Object.entries(rec.attachments as Record<string, unknown>)) {
        if (!pageById.has(pageId)) return { ok: false };
        const attRes = parseOptionalAttachments({ attachments: list });
        if (!attRes.ok) return { ok: false };
        if (attRes.attachments) pageAttachments[pageId] = attRes.attachments;
      }
      if (Object.keys(pageAttachments).length === 0) pageAttachments = undefined;
    }
    return {
      ok: true,
      answer: {
        answers: normalized,
        ...(pageAttachments ? { attachments: pageAttachments } : {}),
        ...(noteRes.note ? { note: noteRes.note } : {}),
      },
    };
  }

  if (macro.type === 'SecretInput') {
    if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) {
      return { ok: false };
    }
    const rec = rawValue as Record<string, unknown>;
    const noteRes = parseOptionalNote(rec);
    if (!noteRes.ok) return { ok: false };
    if (typeof rec.ephemeralValue !== 'string' || rec.ephemeralValue.trim().length === 0) {
      return { ok: false };
    }
    return {
      ok: true,
      answer: {
        ephemeralValue: rec.ephemeralValue,
        ...(typeof rec.maskedPreview === 'string' ? { maskedPreview: rec.maskedPreview } : {}),
        ...(typeof rec.envVar === 'string' ? { envVar: rec.envVar } : {}),
        ...(noteRes.note ? { note: noteRes.note } : {}),
      },
    };
  }

  // Form validation against declared field names and types.
  if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) {
    return { ok: false };
  }
  const rawRec = rawValue as Record<string, unknown>;
  const fieldByName = new Map(macro.props.fields.map((f) => [f.name, f]));

  let input: Record<string, unknown> = rawRec;
  let note: string | undefined;
  const rawKeys = Object.keys(rawRec);
  const isEnvelope =
    !fieldByName.has('values') &&
    typeof rawRec.values === 'object' &&
    rawRec.values !== null &&
    !Array.isArray(rawRec.values) &&
    rawKeys.every((k) => k === 'values' || k === 'note');
  if (isEnvelope) {
    const noteRes = parseOptionalNote(rawRec);
    if (!noteRes.ok) return { ok: false };
    note = noteRes.note;
    input = rawRec.values as Record<string, unknown>;
  }

  for (const key of Object.keys(input)) {
    if (!fieldByName.has(key)) return { ok: false };
  }
  const normalized: Record<string, unknown> = {};
  for (const field of macro.props.fields) {
    const val = input[field.name];
    if (val === undefined) {
      if (field.def !== undefined) {
        normalized[field.name] = field.def;
        continue;
      }
      return { ok: false };
    }
    if (
      (field.type === 'text' ||
        field.type === 'textarea' ||
        field.type === 'date' ||
        field.type === 'color') &&
      typeof val !== 'string'
    ) {
      return { ok: false };
    }
    if (
      (field.type === 'number' || field.type === 'stepper' || field.type === 'range') &&
      (typeof val !== 'number' || !Number.isFinite(val))
    ) {
      return { ok: false };
    }
    if ((field.type === 'boolean' || field.type === 'checkbox') && typeof val !== 'boolean') {
      return { ok: false };
    }
    if (field.type === 'select' || field.type === 'segmented') {
      if (typeof val !== 'string') return { ok: false };
      if (field.opts && field.opts.length > 0 && !field.opts.includes(val)) return { ok: false };
    }
    normalized[field.name] = val;
  }
  return { ok: true, answer: { values: normalized, ...(note ? { note } : {}) } };
}

export class GenUiInteractionCoordinator {
  private readonly onActionResult?: (threadId: string, result: UiActionResult) => void;
  private readonly pendingByBlock = new Map<string, PendingEntry>();
  private readonly settledBlocks = new Set<string>();
  private readonly settledLocalActions = new Set<string>();
  private readonly knownBlocksByTurn = new Map<string, Set<string>>();

  constructor(options: GenUiInteractionCoordinatorOptions = {}) {
    this.onActionResult = options.onActionResult;
  }

  /** Records a non-blocking or active block ID so local state patches can correlate cleanly. */
  registerKnownBlock(threadId: string, turnId: string, blockId: string): void {
    const key = `${threadId}:${turnId}`;
    let set = this.knownBlocksByTurn.get(key);
    if (!set) {
      set = new Set();
      this.knownBlocksByTurn.set(key, set);
      trimOldest(this.knownBlocksByTurn, 512);
    }
    set.add(blockId);
  }

  /**
   * Registers a blocking interactive macro (`Choice` / `Form`) and returns a Promise resolving to
   * the user's validated structured answer, or `{ aborted: true }` immediately when `signal` aborts.
   */
  awaitInteraction(input: {
    readonly threadId: string;
    readonly turnId: string;
    readonly blockId: string;
    readonly macro: PendingInteractiveMacro;
    readonly signal?: AbortSignal;
    /**
     * Optional extra validation (e.g. an ACP elicitation's JSON schema). A rejected answer gets
     * `invalid_value` and the block stays pending so the user can correct and resubmit.
     */
    readonly validate?: (answer: unknown) => boolean;
  }): Promise<unknown> {
    this.registerKnownBlock(input.threadId, input.turnId, input.blockId);
    if (input.signal?.aborted) {
      this.settledBlocks.add(`${input.threadId}:${input.blockId}`);
      return Promise.resolve({ aborted: true });
    }

    const blockKey = `${input.threadId}:${input.blockId}`;
    return new Promise<unknown>((resolve) => {
      const onAbort = (): void => {
        if (entry.settled) return;
        entry.settled = true;
        this.pendingByBlock.delete(blockKey);
        this.settledBlocks.add(blockKey);
        entry.cleanup();
        resolve({ aborted: true });
      };

      const entry: PendingEntry = {
        threadId: input.threadId,
        turnId: input.turnId,
        blockId: input.blockId,
        macro: input.macro,
        ...(input.validate ? { validate: input.validate } : {}),
        settled: false,
        resolve,
        cleanup: () => {
          input.signal?.removeEventListener('abort', onAbort);
        },
      };

      this.pendingByBlock.set(blockKey, entry);
      input.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** Immediately cancels all pending interactive blocks for a thread (or specific turn) in <1ms. */
  abortTurn(threadId: string, turnId?: string): number {
    let cancelled = 0;
    for (const [blockKey, entry] of this.pendingByBlock) {
      if (entry.threadId !== threadId) continue;
      if (turnId !== undefined && entry.turnId !== turnId) continue;
      if (entry.settled) continue;
      entry.settled = true;
      this.pendingByBlock.delete(blockKey);
      this.settledBlocks.add(blockKey);
      entry.cleanup();
      entry.resolve({ aborted: true });
      cancelled += 1;
    }
    trimOldest(this.settledBlocks, 4096);
    return cancelled;
  }

  /**
   * Handles an inbound client `ui_interaction_submit` frame.
   * - `local` interactions are single-use, must target a known block of that turn, may only patch
   *   `/state`, and settle `ok` without triggering a turn.
   * - `submit` interactions resolve the single-use matching `Choice`/`Form` awaiter once.
   */
  handleInteraction(rawSubmit: UiInteractionSubmit): UiActionResult {
    const parsed = UiInteractionSubmitSchema.safeParse(rawSubmit);
    if (!parsed.success) {
      return this.emitResult(rawSubmit.threadId, {
        type: 'ui_action_result',
        turnId: rawSubmit.turnId,
        blockId: rawSubmit.blockId,
        actionId: rawSubmit.actionId,
        status: 'rejected',
        code: 'invalid_value',
      });
    }

    const submit = parsed.data;
    const blockKey = `${submit.threadId}:${submit.blockId}`;

    if (submit.interaction.kind === 'local') {
      // Non-blocking local UI state changes never trigger a model turn or consume a blocking gate.
      const known = this.knownBlocksByTurn.get(`${submit.threadId}:${submit.turnId}`);
      const pending = this.pendingByBlock.get(blockKey);
      if (pending && pending.turnId !== submit.turnId) {
        return this.reject(submit, 'wrong_turn');
      }
      // A local action must target a block this turn actually produced: unknown turns/blocks are
      // `not_found`, including turns that produced no patches at all.
      if (!pending && !known?.has(submit.blockId)) {
        return this.reject(submit, 'not_found');
      }
      const localKey = `${submit.threadId}:${submit.turnId}:${submit.blockId}:${submit.actionId}`;
      if (this.settledLocalActions.has(localKey)) {
        return this.reject(submit, 'stale_action');
      }
      if (!submit.interaction.patches.every((op) => isLocalStatePatch(op))) {
        return this.reject(submit, 'invalid_value');
      }
      this.settledLocalActions.add(localKey);
      trimOldest(this.settledLocalActions, 2048);
      return this.emitResult(submit.threadId, {
        type: 'ui_action_result',
        turnId: submit.turnId,
        blockId: submit.blockId,
        actionId: submit.actionId,
        status: 'ok',
      });
    }

    const entry = this.pendingByBlock.get(blockKey);
    if (!entry) {
      if (this.settledBlocks.has(blockKey)) {
        return this.reject(submit, 'stale_action');
      }
      const known = this.knownBlocksByTurn.get(`${submit.threadId}:${submit.turnId}`);
      if (known?.has(submit.blockId)) {
        if (submit.interaction.value === undefined || submit.interaction.value === null) {
          return this.reject(submit, 'invalid_value');
        }
        this.settledBlocks.add(blockKey);
        trimOldest(this.settledBlocks, 4096);
        return this.emitResult(submit.threadId, {
          type: 'ui_action_result',
          turnId: submit.turnId,
          blockId: submit.blockId,
          actionId: submit.actionId,
          status: 'ok',
        });
      }
      for (const [turnKey, blockIds] of this.knownBlocksByTurn) {
        if (turnKey.startsWith(`${submit.threadId}:`) && blockIds.has(submit.blockId)) {
          return this.reject(submit, 'wrong_turn');
        }
      }
      return this.reject(submit, 'not_found');
    }
    if (entry.turnId !== submit.turnId) {
      return this.reject(submit, 'wrong_turn');
    }
    if (entry.settled) {
      return this.reject(submit, 'stale_action');
    }

    const validated = validateInteractiveAnswer(entry.macro, submit.interaction.value);
    if (!validated.ok) {
      return this.reject(submit, 'invalid_value');
    }
    if (entry.validate && !entry.validate(validated.answer)) {
      return this.reject(submit, 'invalid_value');
    }

    entry.settled = true;
    this.pendingByBlock.delete(blockKey);
    this.settledBlocks.add(blockKey);
    trimOldest(this.settledBlocks, 4096);
    entry.cleanup();
    entry.resolve(validated.answer);

    return this.emitResult(submit.threadId, {
      type: 'ui_action_result',
      turnId: submit.turnId,
      blockId: submit.blockId,
      actionId: submit.actionId,
      status: 'ok',
    });
  }

  private reject(submit: UiInteractionSubmit, code: UiActionRejectionCode): UiActionResult {
    return this.emitResult(submit.threadId, {
      type: 'ui_action_result',
      turnId: submit.turnId,
      blockId: submit.blockId,
      actionId: submit.actionId,
      status: 'rejected',
      code,
    });
  }

  private emitResult(threadId: string, raw: UiActionResult): UiActionResult {
    const validated = UiActionResultSchema.parse(raw);
    this.onActionResult?.(threadId, validated);
    return validated;
  }
}
