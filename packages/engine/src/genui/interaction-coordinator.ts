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
  type JsonPatchOp,
  type UiActionRejectionCode,
  type UiActionResult,
  UiActionResultSchema,
  type UiInteractionSubmit,
  UiInteractionSubmitSchema,
  type UiMacro,
} from '@usagii/shared';
import { GENUI_INPUT_REF_RE } from '../ipc/private-key';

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

function parseDismissal(
  rawValue: unknown,
): { readonly dismissed: true; readonly note?: string } | null {
  if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) return null;
  const rec = rawValue as Record<string, unknown>;
  if (rec.dismissed !== true) return null;
  for (const key of Object.keys(rec)) {
    if (key !== 'dismissed' && key !== 'note') return null;
  }
  const noteRes = parseOptionalNote(rec);
  if (!noteRes.ok) return null;
  return { dismissed: true, ...(noteRes.note ? { note: noteRes.note } : {}) };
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

      if (macro.props.multiple) {
        if (!Array.isArray(rec.choiceIds) || rec.choiceIds.length === 0) return { ok: false };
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
        return {
          ok: true,
          answer: { choiceIds, labels, ...(noteRes.note ? { note: noteRes.note } : {}) },
        };
      }

      const candidate = rec.id ?? rec.choiceId ?? rec.selected;
      if (typeof candidate !== 'string' || !candidate) return { ok: false };
      const option = macro.props.opts.find((opt) => opt.id === candidate);
      if (!option) return { ok: false };
      return {
        ok: true,
        answer: {
          choiceId: option.id,
          label: option.label,
          ...(noteRes.note ? { note: noteRes.note } : {}),
        },
      };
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
    return {
      ok: true,
      answer: { answers: normalized, ...(noteRes.note ? { note: noteRes.note } : {}) },
    };
  }

  if (macro.type === 'SecretInput') {
    if (typeof rawValue !== 'object' || rawValue === null || Array.isArray(rawValue)) {
      return { ok: false };
    }
    const rec = rawValue as Record<string, unknown>;
    const noteRes = parseOptionalNote(rec);
    if (!noteRes.ok) return { ok: false };
    if (typeof rec.inputRef !== 'string') {
      return { ok: false };
    }
    return {
      ok: true,
      answer: {
        redacted: true,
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

export interface EphemeralSecretEntry {
  readonly envVar?: string;
  readonly value: string;
  readonly receivedAt: number;
}

export interface HandleInteractionOutcome {
  readonly result: UiActionResult;
  readonly deliveredToWaiter: boolean;
  readonly finishPersistence?: (persisted: boolean) => void;
}

/**
 * Strips legacy raw credentials and private references from a submission before durable
 * persistence so secrets never enter SQLite `event_log` or thread context.
 */
export function redactSecretSubmission(value: unknown): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return value;
  }
  const rec = value as Record<string, unknown>;
  if (!Object.hasOwn(rec, 'ephemeralValue') && !Object.hasOwn(rec, 'inputRef')) {
    return value;
  }
  const copy: Record<string, unknown> = { ...rec, redacted: true };
  delete copy.ephemeralValue;
  delete copy.inputRef;
  return copy;
}

function extractComponentKey(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = (value as Record<string, unknown>).componentKey;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 128 ? trimmed : null;
}

/**
 * @primitive GenUiInteractionCoordinator
 * @invariants Blocking waiters resolve once; streamed settlements commit after durable append.
 * Private credential references are short-lived and redeemed once in engine memory.
 * @consumers DurableChatService, GenUiToolBridge
 */
export class GenUiInteractionCoordinator {
  private readonly onActionResult?: (threadId: string, result: UiActionResult) => void;
  private readonly pendingByBlock = new Map<string, PendingEntry>();
  private readonly settledBlocks = new Set<string>();
  private readonly persistingBlocks = new Set<string>();
  private readonly stagedSecrets = new Map<
    string,
    { bytes: Uint8Array; expiresAt: number; expiry: ReturnType<typeof setTimeout> }
  >();
  private readonly reservedSecrets = new Map<string, Uint8Array>();
  private readonly settledLocalActions = new Set<string>();
  private readonly knownBlocksByTurn = new Map<string, Set<string>>();
  private readonly ephemeralSecrets = new Map<
    string,
    Omit<EphemeralSecretEntry, 'value'> & {
      bytes: Uint8Array;
      expiry: ReturnType<typeof setTimeout>;
    }
  >();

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
    for (const key of this.ephemeralSecrets.keys()) {
      if (key.startsWith(`${threadId}:`)) {
        this.dropEphemeralSecret(key);
      }
    }
    return cancelled;
  }

  /** Takes a copy of a private-pipe submission until its one-shot reference is redeemed. */
  stageSecret(ref: string, bytes: Uint8Array): boolean {
    if (
      !GENUI_INPUT_REF_RE.test(ref) ||
      this.stagedSecrets.has(ref) ||
      this.reservedSecrets.has(ref) ||
      this.stagedSecrets.size + this.reservedSecrets.size >= 128
    ) {
      return false;
    }
    this.storeStagedSecret(ref, bytes.slice(), Date.now() + 60_000);
    return true;
  }

  private storeStagedSecret(ref: string, bytes: Uint8Array, expiresAt: number): void {
    const expiry = setTimeout(
      () => this.dropStagedSecret(ref),
      Math.max(0, expiresAt - Date.now()),
    );
    expiry.unref?.();
    this.stagedSecrets.set(ref, { bytes, expiry, expiresAt });
  }

  private dropStagedSecret(ref: string): void {
    const entry = this.stagedSecrets.get(ref);
    if (!entry) return;
    clearTimeout(entry.expiry);
    entry.bytes.fill(0);
    this.stagedSecrets.delete(ref);
  }

  private dropEphemeralSecret(key: string): void {
    const entry = this.ephemeralSecrets.get(key);
    if (!entry) return;
    clearTimeout(entry.expiry);
    entry.bytes.fill(0);
    this.ephemeralSecrets.delete(key);
  }

  clearSecrets(): void {
    for (const bytes of this.reservedSecrets.values()) bytes.fill(0);
    this.reservedSecrets.clear();
    for (const ref of this.stagedSecrets.keys()) this.dropStagedSecret(ref);
    for (const key of this.ephemeralSecrets.keys()) this.dropEphemeralSecret(key);
  }

  private takeStagedSecret(ref: string) {
    const entry = this.stagedSecrets.get(ref);
    if (!entry) throw new Error('Secret reference is no longer staged');
    clearTimeout(entry.expiry);
    this.stagedSecrets.delete(ref);
    return entry;
  }

  private installSecret(bytes: Uint8Array, blockKey: string, envVar: unknown): void {
    this.dropEphemeralSecret(blockKey);
    if (this.ephemeralSecrets.size >= 128) {
      const oldest = this.ephemeralSecrets.keys().next().value;
      if (oldest !== undefined) this.dropEphemeralSecret(oldest);
    }
    const expiry = setTimeout(() => this.dropEphemeralSecret(blockKey), 60_000);
    expiry.unref?.();
    this.ephemeralSecrets.set(blockKey, {
      ...(typeof envVar === 'string' && envVar.trim() ? { envVar: envVar.trim() } : {}),
      bytes,
      receivedAt: Date.now(),
      expiry,
    });
  }

  /** Consumes and deletes an in-memory ephemeral secret submitted for a streamed `SecretInput`. */
  takeEphemeralSecret(
    threadId: string,
    blockId: string,
    componentKey?: string | null,
  ): EphemeralSecretEntry | undefined {
    const key = componentKey ? `${threadId}:${blockId}:${componentKey}` : `${threadId}:${blockId}`;
    const entry = this.ephemeralSecrets.get(key);
    if (!entry) return undefined;
    try {
      return {
        envVar: entry.envVar,
        receivedAt: entry.receivedAt,
        value: new TextDecoder().decode(entry.bytes),
      };
    } finally {
      this.dropEphemeralSecret(key);
    }
  }

  /**
   * Handles an inbound client `ui_interaction_submit` frame.
   * - `local` interactions are single-use, must target a known block of that turn, may only patch
   *   `/state`, and settle `ok` without triggering a turn.
   * - `submit` interactions resolve the single-use matching `Choice`/`Form` awaiter once, or settle
   *   an interactive child of a known streamed block scoped by optional `componentKey`.
   */
  handleInteraction(rawSubmit: UiInteractionSubmit): UiActionResult {
    const outcome = this.handleInteractionDetailed(rawSubmit);
    outcome.finishPersistence?.(true);
    return outcome.result;
  }

  /** Like `handleInteraction`, also reporting whether a blocking tool waiter received the answer. */
  handleInteractionDetailed(rawSubmit: UiInteractionSubmit): HandleInteractionOutcome {
    const parsed = UiInteractionSubmitSchema.safeParse(rawSubmit);
    if (!parsed.success) {
      return {
        deliveredToWaiter: false,
        result: this.emitResult(rawSubmit.threadId, {
          type: 'ui_action_result',
          turnId: rawSubmit.turnId,
          blockId: rawSubmit.blockId,
          actionId: rawSubmit.actionId,
          status: 'rejected',
          code: 'invalid_value',
        }),
      };
    }

    const submit = parsed.data;
    const blockKey = `${submit.threadId}:${submit.blockId}`;

    if (submit.interaction.kind === 'local') {
      // Non-blocking local UI state changes never trigger a model turn or consume a blocking gate.
      const known = this.knownBlocksByTurn.get(`${submit.threadId}:${submit.turnId}`);
      const pending = this.pendingByBlock.get(blockKey);
      if (pending && pending.turnId !== submit.turnId) {
        return { deliveredToWaiter: false, result: this.reject(submit, 'wrong_turn') };
      }
      // A local action must target a block this turn actually produced: unknown turns/blocks are
      // `not_found`, including turns that produced no patches at all.
      if (!pending && !known?.has(submit.blockId)) {
        return { deliveredToWaiter: false, result: this.reject(submit, 'not_found') };
      }
      const localKey = `${submit.threadId}:${submit.turnId}:${submit.blockId}:${submit.actionId}`;
      if (this.settledLocalActions.has(localKey)) {
        return { deliveredToWaiter: false, result: this.reject(submit, 'stale_action') };
      }
      if (!submit.interaction.patches.every((op) => isLocalStatePatch(op))) {
        return { deliveredToWaiter: false, result: this.reject(submit, 'invalid_value') };
      }
      this.settledLocalActions.add(localKey);
      trimOldest(this.settledLocalActions, 2048);
      return {
        deliveredToWaiter: false,
        result: this.emitResult(submit.threadId, {
          type: 'ui_action_result',
          turnId: submit.turnId,
          blockId: submit.blockId,
          actionId: submit.actionId,
          status: 'ok',
        }),
      };
    }

    const submission = submit.interaction.value;
    const record =
      typeof submission === 'object' && submission !== null && !Array.isArray(submission)
        ? (submission as Record<string, unknown>)
        : undefined;
    const ref = record?.inputRef;
    if (
      ref !== undefined &&
      (typeof ref !== 'string' || !this.stagedSecrets.has(ref) || this.reservedSecrets.has(ref))
    ) {
      return { deliveredToWaiter: false, result: this.reject(submit, 'invalid_value') };
    }
    const entry = this.pendingByBlock.get(blockKey);
    if (!entry) {
      const componentKey = extractComponentKey(submit.interaction.value);
      const settlementKey = componentKey ? `${blockKey}:${componentKey}` : blockKey;
      if (this.settledBlocks.has(settlementKey) || this.persistingBlocks.has(settlementKey)) {
        return { deliveredToWaiter: false, result: this.reject(submit, 'stale_action') };
      }
      const known = this.knownBlocksByTurn.get(`${submit.threadId}:${submit.turnId}`);
      if (known?.has(submit.blockId)) {
        if (submit.interaction.value === undefined || submit.interaction.value === null) {
          return { deliveredToWaiter: false, result: this.reject(submit, 'invalid_value') };
        }
        this.persistingBlocks.add(settlementKey);
        const reserved = typeof ref === 'string' ? this.takeStagedSecret(ref) : undefined;
        if (typeof ref === 'string' && reserved) this.reservedSecrets.set(ref, reserved.bytes);
        const result: UiActionResult = {
          type: 'ui_action_result',
          turnId: submit.turnId,
          blockId: submit.blockId,
          actionId: submit.actionId,
          status: 'ok',
        };
        let finished = false;
        return {
          deliveredToWaiter: false,
          result,
          finishPersistence: (persisted) => {
            if (finished) return;
            finished = true;
            this.persistingBlocks.delete(settlementKey);
            if (typeof ref === 'string' && reserved) {
              if (this.reservedSecrets.get(ref) !== reserved.bytes) {
                if (persisted) throw new Error('Secret reservation was cleared');
                return;
              }
              this.reservedSecrets.delete(ref);
              if (persisted) this.installSecret(reserved.bytes, settlementKey, record?.envVar);
              else if (reserved.expiresAt > Date.now())
                this.storeStagedSecret(ref, reserved.bytes, reserved.expiresAt);
              else reserved.bytes.fill(0);
            }
            if (!persisted) return;
            this.settledBlocks.add(settlementKey);
            trimOldest(this.settledBlocks, 4096);
            this.emitResult(submit.threadId, result);
          },
        };
      }
      for (const [turnKey, blockIds] of this.knownBlocksByTurn) {
        if (turnKey.startsWith(`${submit.threadId}:`) && blockIds.has(submit.blockId)) {
          return { deliveredToWaiter: false, result: this.reject(submit, 'wrong_turn') };
        }
      }
      return { deliveredToWaiter: false, result: this.reject(submit, 'not_found') };
    }
    if (entry.turnId !== submit.turnId) {
      return { deliveredToWaiter: false, result: this.reject(submit, 'wrong_turn') };
    }
    if (entry.settled) {
      return { deliveredToWaiter: false, result: this.reject(submit, 'stale_action') };
    }

    if (entry.macro.type !== 'SecretInput' && ref !== undefined) {
      return { deliveredToWaiter: false, result: this.reject(submit, 'invalid_value') };
    }
    const validated = validateInteractiveAnswer(entry.macro, submit.interaction.value);
    if (!validated.ok) {
      return { deliveredToWaiter: false, result: this.reject(submit, 'invalid_value') };
    }
    if (entry.validate && !entry.validate(validated.answer)) {
      return { deliveredToWaiter: false, result: this.reject(submit, 'invalid_value') };
    }

    entry.settled = true;
    this.pendingByBlock.delete(blockKey);
    this.settledBlocks.add(blockKey);
    trimOldest(this.settledBlocks, 4096);
    entry.cleanup();
    if (typeof ref === 'string')
      this.installSecret(
        this.takeStagedSecret(ref).bytes,
        blockKey,
        entry.macro.type === 'SecretInput' ? entry.macro.props.envVar : undefined,
      );
    entry.resolve(validated.answer);

    return {
      deliveredToWaiter: true,
      result: this.emitResult(submit.threadId, {
        type: 'ui_action_result',
        turnId: submit.turnId,
        blockId: submit.blockId,
        actionId: submit.actionId,
        status: 'ok',
      }),
    };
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
