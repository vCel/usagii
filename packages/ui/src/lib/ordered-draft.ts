import {
  type BlobMediaType,
  type ComposerMentionKind,
  type ComposerTriggerPrefix,
  serializeUserTurnEnvelope,
} from '@usagii/shared';

/**
 * Pure ordered-part composer document model (M2 R9: Ordered Parts, Async Image Slot
 * Reservation, Undo/Redo, and Forge References).
 */

export type DraftPart =
  | { readonly id: string; readonly kind: 'text'; readonly text: string }
  | {
      readonly id: string;
      readonly kind: 'image';
      readonly slotId: string;
      readonly status: 'pending' | 'ready' | 'error';
      readonly label: string;
      readonly digest?: string;
      readonly mediaType?: BlobMediaType;
      readonly width?: number;
      readonly height?: number;
      readonly errorCode?: string;
    }
  | {
      readonly id: string;
      readonly kind: 'forge_ref';
      readonly refId: string;
      readonly label: string;
      readonly kindTag: 'issue' | 'pr' | 'file' | 'session';
    }
  | MentionDraftPart;

/**
 * Atomic inline mention pill from the 5-trigger composer grammar (`@`, `$`, `#`, `!`). Serialized
 * into the user turn envelope by {@link toPlainPrompt}; `Backspace` unwraps it to raw `ref` text.
 */
export interface MentionDraftPart {
  readonly id: string;
  readonly kind: 'mention';
  readonly prefix: ComposerTriggerPrefix;
  readonly mentionKind: ComposerMentionKind;
  /** Canonical raw token, e.g. `!file:src/a.ts`. */
  readonly ref: string;
  readonly label: string;
  /** `gpt-tokenizer` count once the engine resolved the context. */
  readonly tokenCount?: number;
  /** Secrets masked (`{{API_KEY_<hash>}}`) in the resolved content. */
  readonly secretWarnings?: number;
  /** Resolved, already-masked content (absent = the engine expands the bare ref on send). */
  readonly content?: string;
}

export type WireMessagePartDescriptor =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly kind: 'image';
      readonly digest: string;
      readonly mediaType: BlobMediaType;
      readonly width: number;
      readonly height: number;
      readonly label: string;
    }
  | {
      readonly kind: 'forge_ref';
      readonly refId: string;
      readonly label: string;
      readonly resourceKind: 'issue' | 'pr';
      readonly caret: number;
    };

export interface DraftPosition {
  readonly partIndex: number;
  readonly offset?: number;
}

export interface OrderedDraftState {
  readonly parts: readonly DraftPart[];
  readonly undoStack: ReadonlyArray<readonly DraftPart[]>;
  readonly redoStack: ReadonlyArray<readonly DraftPart[]>;
  readonly nextSeq: number;
}

/**
 * Process-wide instance counter for mention pills. `nextSeq` restarts at 1 when a draft is cleared
 * after a send, so a pill id built from it alone could be reused by the next pill, and a late
 * resolution for the sent pill would land on the new one.
 */
let mentionInstanceSeq = 0;

function nextId(state: OrderedDraftState, prefix: string): { id: string; nextSeq: number } {
  return {
    id: `${prefix}-${state.nextSeq}`,
    nextSeq: state.nextSeq + 1,
  };
}

function normalizeParts(
  parts: readonly DraftPart[],
  nextSeqStart: number,
): {
  parts: DraftPart[];
  nextSeq: number;
} {
  const merged: DraftPart[] = [];
  let seq = nextSeqStart;

  for (const part of parts) {
    if (part.kind === 'text') {
      if (part.text.length === 0) {
        continue;
      }
      const prev = merged[merged.length - 1];
      if (prev && prev.kind === 'text') {
        merged[merged.length - 1] = {
          id: prev.id,
          kind: 'text',
          text: `${prev.text}${part.text}`,
        };
      } else {
        merged.push(part.id ? part : { id: `part-${seq++}`, kind: 'text', text: part.text });
      }
      continue;
    }
    merged.push(part);
  }

  return { parts: merged, nextSeq: seq };
}

function pushUndoSnapshot(
  state: OrderedDraftState,
  nextParts: readonly DraftPart[],
  nextSeq: number,
): OrderedDraftState {
  const normalized = normalizeParts(nextParts, nextSeq);
  return {
    parts: normalized.parts,
    undoStack: [...state.undoStack, state.parts],
    redoStack: [],
    nextSeq: normalized.nextSeq,
  };
}

function insertPartAtPosition(
  state: OrderedDraftState,
  inserted: DraftPart,
  pos?: DraftPosition,
): OrderedDraftState {
  const current = [...state.parts];
  if (current.length === 0) {
    return pushUndoSnapshot(state, [inserted], state.nextSeq);
  }

  const rawIndex = pos ? Math.max(0, Math.min(pos.partIndex, current.length)) : current.length;
  if (rawIndex === current.length) {
    return pushUndoSnapshot(state, [...current, inserted], state.nextSeq);
  }

  const target = current[rawIndex];
  let seq = state.nextSeq;

  if (target && target.kind === 'text') {
    const rawOffset = pos?.offset ?? target.text.length;
    const offset = Math.max(0, Math.min(rawOffset, target.text.length));
    const replacement: DraftPart[] = [];
    if (offset > 0) {
      replacement.push({ id: target.id, kind: 'text', text: target.text.slice(0, offset) });
    }
    replacement.push(inserted);
    if (offset < target.text.length) {
      const tailId = offset === 0 ? target.id : `text-${seq++}`;
      replacement.push({ id: tailId, kind: 'text', text: target.text.slice(offset) });
    }
    current.splice(rawIndex, 1, ...replacement);
    return pushUndoSnapshot(state, current, seq);
  }

  const afterTarget = (pos?.offset ?? 0) > 0;
  const insertIndex = afterTarget ? rawIndex + 1 : rawIndex;
  current.splice(insertIndex, 0, inserted);
  return pushUndoSnapshot(state, current, seq);
}

/** Creates an empty ordered-part draft (or seeded with initial plain text). */
export function createOrderedDraft(initialText = ''): OrderedDraftState {
  if (!initialText) {
    return { parts: [], undoStack: [], redoStack: [], nextSeq: 1 };
  }
  return {
    parts: [{ id: 'text-1', kind: 'text', text: initialText }],
    undoStack: [],
    redoStack: [],
    nextSeq: 2,
  };
}

/** Inserts text at `pos` (defaults to the end of the draft) and pushes an undo step. */
export function insertTextAt(
  state: OrderedDraftState,
  text: string,
  pos?: DraftPosition,
): OrderedDraftState {
  if (text.length === 0) {
    return state;
  }
  const { id, nextSeq } = nextId(state, 'text');
  return insertPartAtPosition({ ...state, nextSeq }, { id, kind: 'text', text }, pos);
}

/** Replaces the text contents of a specific text part (or appends/replaces whole single text). */
export function setTextPart(
  state: OrderedDraftState,
  partId: string,
  text: string,
): OrderedDraftState {
  const idx = state.parts.findIndex((p) => p.id === partId && p.kind === 'text');
  if (idx === -1) {
    return text.length > 0 ? insertTextAt(state, text) : state;
  }
  const existing = state.parts[idx];
  if (existing?.kind === 'text' && existing.text === text) {
    return state;
  }
  const next = state.parts.map((part, i) =>
    i === idx && part.kind === 'text' ? { ...part, text } : part,
  );
  return pushUndoSnapshot(state, next, state.nextSeq);
}

/**
 * Reserves an image placeholder slot at the exact caret position BEFORE async
 * decoding begins so out-of-order decode completion preserves visual paste order.
 */
export function reserveImageSlotAt(
  state: OrderedDraftState,
  input: { readonly slotId?: string; readonly label: string },
  pos?: DraftPosition,
): { readonly state: OrderedDraftState; readonly slotId: string } {
  const partGen = nextId(state, 'img');
  const slotId = input.slotId ?? `slot-${partGen.nextSeq - 1}`;
  const part: DraftPart = {
    id: partGen.id,
    kind: 'image',
    slotId,
    status: 'pending',
    label: input.label,
  };
  const nextState = insertPartAtPosition({ ...state, nextSeq: partGen.nextSeq }, part, pos);
  return { state: nextState, slotId };
}

function mapPartsStack(
  stack: ReadonlyArray<readonly DraftPart[]>,
  updater: (part: DraftPart) => DraftPart,
): ReadonlyArray<readonly DraftPart[]> {
  return stack.map((snapshot) => snapshot.map(updater));
}

/** Resolves a previously reserved image slot once decode + blob upload succeed. */
export function resolveImageSlot(
  state: OrderedDraftState,
  slotId: string,
  resolved: {
    readonly digest: string;
    readonly mediaType: BlobMediaType;
    readonly width: number;
    readonly height: number;
  },
): OrderedDraftState {
  const updater = (part: DraftPart): DraftPart =>
    part.kind === 'image' && part.slotId === slotId
      ? {
          id: part.id,
          kind: 'image',
          slotId: part.slotId,
          status: 'ready',
          label: part.label,
          digest: resolved.digest,
          mediaType: resolved.mediaType,
          width: resolved.width,
          height: resolved.height,
        }
      : part;

  return {
    ...state,
    parts: state.parts.map(updater),
    undoStack: mapPartsStack(state.undoStack, updater),
    redoStack: mapPartsStack(state.redoStack, updater),
  };
}

/** Marks a reserved image slot as failed so silent incomplete send is blocked. */
export function failImageSlot(
  state: OrderedDraftState,
  slotId: string,
  errorCode: string,
): OrderedDraftState {
  const updater = (part: DraftPart): DraftPart =>
    part.kind === 'image' && part.slotId === slotId
      ? {
          id: part.id,
          kind: 'image',
          slotId: part.slotId,
          status: 'error',
          label: part.label,
          errorCode,
        }
      : part;

  return {
    ...state,
    parts: state.parts.map(updater),
    undoStack: mapPartsStack(state.undoStack, updater),
    redoStack: mapPartsStack(state.redoStack, updater),
  };
}

/** Inserts an issue, pull-request, file, or session reference token at `pos`. */
export function insertForgeRefAt(
  state: OrderedDraftState,
  input: {
    readonly refId: string;
    readonly label: string;
    readonly kindTag: 'issue' | 'pr' | 'file' | 'session';
  },
  pos?: DraftPosition,
): OrderedDraftState {
  const { id, nextSeq } = nextId(state, 'ref');
  return insertPartAtPosition(
    { ...state, nextSeq },
    {
      id,
      kind: 'forge_ref',
      refId: input.refId,
      label: input.label,
      kindTag: input.kindTag,
    },
    pos,
  );
}

/**
 * Replaces `[start, end)` of the text part at `partIndex` (the typed `@exp` trigger) with an
 * atomic mention pill, splitting the text around it. A trailing space follows the pill so typing
 * continues naturally.
 */
export function insertMentionAt(
  state: OrderedDraftState,
  range: { readonly partIndex: number; readonly start: number; readonly end: number },
  mention: Omit<MentionDraftPart, 'id' | 'kind'>,
): OrderedDraftState {
  const target = state.parts[range.partIndex];
  const { id: seqId, nextSeq } = nextId(state, 'mention');
  mentionInstanceSeq += 1;
  const id = `${seqId}.${mentionInstanceSeq.toString(36)}`;
  const pill: MentionDraftPart = { id, kind: 'mention', ...mention };
  if (!target || target.kind !== 'text') {
    return insertPartAtPosition({ ...state, nextSeq }, pill, {
      partIndex: range.partIndex,
      offset: 0,
    });
  }
  const start = Math.max(0, Math.min(range.start, target.text.length));
  const end = Math.max(start, Math.min(range.end, target.text.length));
  let seq = nextSeq;
  const before = target.text.slice(0, start);
  const after = target.text.slice(end);
  const replacement: DraftPart[] = [];
  if (before) replacement.push({ id: target.id, kind: 'text', text: before });
  replacement.push(pill);
  replacement.push({
    id: before ? `text-${seq++}` : target.id,
    kind: 'text',
    text: after.startsWith(' ') ? after : ` ${after}`,
  });
  const parts = [...state.parts];
  parts.splice(range.partIndex, 1, ...replacement);
  return pushUndoSnapshot(state, parts, seq);
}

/**
 * Replaces the draft's text with `text` (one leading text part) and keeps every non-text part
 * (images, forge refs, mention pills) in order after it. Pushes an undo step.
 */
export function replaceDraftText(state: OrderedDraftState, text: string): OrderedDraftState {
  const kept = state.parts.filter((p) => p.kind !== 'text');
  if (kept.length === 0)
    return pushUndoSnapshot(
      state,
      text ? [{ id: `text-${state.nextSeq}`, kind: 'text', text }] : [],
      state.nextSeq + 1,
    );
  const { id, nextSeq } = nextId(state, 'text');
  const parts: DraftPart[] = text ? [{ id, kind: 'text', text }, ...kept] : kept;
  return pushUndoSnapshot(state, parts, nextSeq);
}

/** Records the engine's resolution of a pill (token count, masked-secret count, content). */
export function setMentionResolution(
  state: OrderedDraftState,
  partId: string,
  resolution: {
    readonly tokenCount: number;
    readonly secretWarnings: number;
    readonly content?: string;
  },
): OrderedDraftState {
  let changed = false;
  const parts = state.parts.map((part) => {
    if (part.id !== partId || part.kind !== 'mention') return part;
    changed = true;
    return {
      ...part,
      tokenCount: resolution.tokenCount,
      secretWarnings: resolution.secretWarnings,
      ...(resolution.content !== undefined ? { content: resolution.content } : {}),
    };
  });
  // Resolution is metadata, not an edit: no undo snapshot.
  return changed ? { ...state, parts } : state;
}

/**
 * Unwraps a mention pill back into raw `ref` text merged with its neighbours (`Backspace` on a
 * pill). Returns the new state and the caret position at the end of the unwrapped text.
 */
export function unwrapMentionPart(
  state: OrderedDraftState,
  partId: string,
): { readonly state: OrderedDraftState; readonly caret: DraftPosition | null } {
  const index = state.parts.findIndex((p) => p.id === partId);
  const part = state.parts[index];
  if (!part || part.kind !== 'mention') return { state, caret: null };
  const prev = state.parts[index - 1];
  const next = state.parts[index + 1];
  const prevText = prev?.kind === 'text' ? prev.text : '';
  const nextText = next?.kind === 'text' ? next.text : '';
  const start = prev?.kind === 'text' ? index - 1 : index;
  const count = 1 + (prev?.kind === 'text' ? 1 : 0) + (next?.kind === 'text' ? 1 : 0);
  const mergedId = prev?.kind === 'text' ? prev.id : next?.kind === 'text' ? next.id : part.id;
  const parts = [...state.parts];
  parts.splice(start, count, {
    id: mergedId,
    kind: 'text',
    text: `${prevText}${part.ref}${nextText}`,
  });
  return {
    state: pushUndoSnapshot(state, parts, state.nextSeq),
    caret: { partIndex: start, offset: prevText.length + part.ref.length },
  };
}

/** Mention pills of a draft, in order. */
export function draftMentions(state: OrderedDraftState): readonly MentionDraftPart[] {
  return state.parts.filter((p): p is MentionDraftPart => p.kind === 'mention');
}

/** Removes any part by ID and coalesces adjacent text parts cleanly. */
export function removePart(state: OrderedDraftState, partId: string): OrderedDraftState {
  const filtered = state.parts.filter((part) => part.id !== partId);
  if (filtered.length === state.parts.length) {
    return state;
  }
  return pushUndoSnapshot(state, filtered, state.nextSeq);
}

export function canUndo(state: OrderedDraftState): boolean {
  return state.undoStack.length > 0;
}

export function canRedo(state: OrderedDraftState): boolean {
  return state.redoStack.length > 0;
}

export function undo(state: OrderedDraftState): OrderedDraftState {
  const previous = state.undoStack[state.undoStack.length - 1];
  if (!previous) {
    return state;
  }
  return {
    ...state,
    parts: previous,
    undoStack: state.undoStack.slice(0, -1),
    redoStack: [state.parts, ...state.redoStack],
  };
}

export function redo(state: OrderedDraftState): OrderedDraftState {
  const [next, ...rest] = state.redoStack;
  if (!next) {
    return state;
  }
  return {
    ...state,
    parts: next,
    undoStack: [...state.undoStack, state.parts],
    redoStack: rest,
  };
}

export function hasPendingOrFailedImages(state: OrderedDraftState): boolean {
  return state.parts.some(
    (part) => part.kind === 'image' && (part.status === 'pending' || part.status === 'error'),
  );
}

export function canSendDraft(state: OrderedDraftState): boolean {
  if (hasPendingOrFailedImages(state)) {
    return false;
  }
  return state.parts.some((part) => {
    if (part.kind === 'text') {
      return part.text.trim().length > 0;
    }
    return true;
  });
}

/**
 * Plain prompt for the user turn. Mention pills stay inline as their raw `ref` and are also
 * serialized into the user turn envelope (`<delegation_target>`, `<active_skill>`,
 * `<attached_context>`) ahead of the text; nothing goes into the system prompt.
 */
export function toPlainPrompt(state: OrderedDraftState): string {
  const segments: string[] = [];
  for (const part of state.parts) {
    if (part.kind === 'text') {
      segments.push(part.text);
    } else if (part.kind === 'image') {
      segments.push(`[image: ${part.label}]`);
    } else if (part.kind === 'mention') {
      segments.push(part.ref);
    } else {
      segments.push(`[${part.kindTag} ${part.refId}: ${part.label}]`);
    }
  }
  const prompt = segments.join('').trim();
  const mentions = draftMentions(state);
  if (!prompt || mentions.length === 0) return prompt;
  return serializeUserTurnEnvelope({
    prompt,
    pills: mentions.map((m) => ({
      prefix: m.prefix,
      kind: m.mentionKind,
      ref: m.ref,
      label: m.label,
      ...(m.tokenCount !== undefined ? { tokenCount: m.tokenCount } : {}),
      ...(m.content !== undefined ? { content: m.content } : {}),
    })),
  });
}

/**
 * Prompt for a mid-stream steer/queue send: text and mention pills only (images and forge refs
 * stay in the draft for the next regular send), with mentions in the user turn envelope.
 */
export function toMidStreamPrompt(state: OrderedDraftState): string {
  return toPlainPrompt({
    ...state,
    parts: state.parts.filter((p) => p.kind === 'text' || p.kind === 'mention'),
  });
}

/**
 * Identity of what a mid-stream send carries (text parts and mention pills by id and ref), without
 * resolution metadata: a pill that resolves after the send snapshot still counts as the same draft,
 * while a real edit (typed text, an added or removed pill) does not.
 */
export function midStreamDraftIdentity(state: OrderedDraftState): string {
  return JSON.stringify(
    state.parts.flatMap((p) =>
      p.kind === 'text' ? [['t', p.text]] : p.kind === 'mention' ? [['m', p.id, p.ref]] : [],
    ),
  );
}

export function toWireParts(state: OrderedDraftState): WireMessagePartDescriptor[] {
  if (hasPendingOrFailedImages(state)) {
    throw new Error('draft_has_incomplete_images');
  }
  const descriptors: WireMessagePartDescriptor[] = [];
  let caret = 0;

  for (const part of state.parts) {
    if (part.kind === 'text') {
      if (part.text.length > 0) {
        descriptors.push({ kind: 'text', text: part.text });
        caret += part.text.length;
      }
      continue;
    }
    if (part.kind === 'image') {
      if (!part.digest || !part.mediaType || !part.width || !part.height) {
        throw new Error('draft_image_missing_metadata');
      }
      descriptors.push({
        kind: 'image',
        digest: part.digest,
        mediaType: part.mediaType,
        width: part.width,
        height: part.height,
        label: part.label,
      });
      caret += `[image: ${part.label}]`.length;
      continue;
    }
    if (part.kind === 'mention') {
      // Display text only; the envelope rides in the prompt.
      descriptors.push({ kind: 'text', text: part.ref });
      caret += part.ref.length;
      continue;
    }
    if (part.kindTag === 'issue' || part.kindTag === 'pr') {
      descriptors.push({
        kind: 'forge_ref',
        refId: part.refId,
        label: part.label,
        resourceKind: part.kindTag,
        caret,
      });
    } else {
      descriptors.push({
        kind: 'text',
        text: `[${part.kindTag} ${part.refId}: ${part.label}]`,
      });
    }
    caret += `[${part.kindTag} ${part.refId}: ${part.label}]`.length;
  }

  return descriptors;
}
