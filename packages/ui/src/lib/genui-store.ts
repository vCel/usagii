/**
 * @primitive GenUiStore
 * @invariants
 * - Pure, immutable RFC 6902 patch accumulator for `UiSpecPatch` wire payloads and `UiActionResult` settlements.
 * - Rejects `__proto__`, `prototype`, and `constructor` pointer segments; validates every macro written to
 *   `/elements` or `/elements/*` via `normalizeUiMacro` so micro-primitives can never enter UI state.
 * - Local non-blocking patches are restricted strictly to `/state` or `/state/*`.
 * - Zero SolidJS/DOM/engine imports; deterministic and safe to run in any unit test or hydration pass.
 * @consumers `chat-session.ts`, `GenUiBlock.tsx`, `Timeline.tsx`, `genui-store.test.ts`
 */
import {
  type JsonPatchOp,
  normalizeUiMacro,
  type UiActionRejectionCode,
  type UiActionResultWirePayload,
  type UiCapabilityTier,
  type UiMacro,
  type UiSpecPatchWirePayload,
} from '@usagii/shared';

export type GenUiBlockStatus =
  | 'streaming'
  | 'ready'
  | 'submitting'
  | 'submitted'
  | 'rejected'
  | 'aborted';

export interface GenUiDocument {
  readonly root: string | null;
  readonly elements: Readonly<Record<string, UiMacro>>;
  readonly state: Readonly<Record<string, unknown>>;
}

export interface GenUiChildSubmissionState {
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly transportError?: boolean;
}

export interface GenUiBlockState extends GenUiDocument {
  readonly blockId: string;
  readonly turnId: string;
  readonly threadId: string;
  readonly sourceTier: UiCapabilityTier;
  readonly isComplete: boolean;
  readonly status: GenUiBlockStatus;
  readonly submittedValue?: unknown;
  readonly rejectionCode?: UiActionRejectionCode;
  readonly transportError?: boolean;
  readonly localSaveError?: boolean;
  readonly childSubmissions?: Readonly<Record<string, GenUiChildSubmissionState>>;
  readonly appliedFrameIds?: readonly string[];
}

export function extractSubmittedComponentKey(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const raw = (value as Record<string, unknown>).componentKey;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const UNSAFE_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_FRAME_ID_HISTORY = 64;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function decodePointer(pointer: string): readonly string[] | null {
  if (pointer === '') return [];
  if (!pointer.startsWith('/')) return null;
  const parts = pointer.slice(1).split('/');
  const decoded: string[] = [];
  for (const part of parts) {
    if (/~(?![01])/.test(part)) return null;
    const seg = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (UNSAFE_SEGMENTS.has(seg)) return null;
    decoded.push(seg);
  }
  return decoded;
}

function getAtPath(
  root: unknown,
  segments: readonly string[],
): { readonly found: boolean; readonly value: unknown } {
  let cursor: unknown = root;
  for (const seg of segments) {
    if (Array.isArray(cursor)) {
      const idx = Number(seg);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length || String(idx) !== seg) {
        return { found: false, value: undefined };
      }
      cursor = cursor[idx];
    } else if (isPlainRecord(cursor)) {
      if (!Object.hasOwn(cursor, seg)) {
        return { found: false, value: undefined };
      }
      cursor = cursor[seg];
    } else {
      return { found: false, value: undefined };
    }
  }
  return { found: true, value: cursor };
}

function cloneShallowContainer(container: unknown): Record<string, unknown> | unknown[] {
  if (Array.isArray(container)) return [...container];
  if (isPlainRecord(container)) return { ...container };
  return {};
}

function setAtPath(
  root: unknown,
  segments: readonly string[],
  value: unknown,
  mode: 'add' | 'replace',
): { readonly ok: boolean; readonly next: unknown } {
  if (segments.length === 0) {
    return { ok: true, next: value };
  }
  const [head, ...rest] = segments;
  if (head === undefined || UNSAFE_SEGMENTS.has(head)) {
    return { ok: false, next: root };
  }
  if (rest.length === 0) {
    if (Array.isArray(root)) {
      const next = [...root];
      if (head === '-' && mode === 'add') {
        next.push(value);
        return { ok: true, next };
      }
      const idx = Number(head);
      if (!Number.isInteger(idx) || idx < 0 || String(idx) !== head) {
        return { ok: false, next: root };
      }
      if (mode === 'add') {
        if (idx > next.length) return { ok: false, next: root };
        next.splice(idx, 0, value);
        return { ok: true, next };
      }
      if (idx >= next.length) return { ok: false, next: root };
      next[idx] = value;
      return { ok: true, next };
    }
    if (!isPlainRecord(root)) {
      return { ok: false, next: root };
    }
    if (mode === 'replace' && !Object.hasOwn(root, head)) {
      return { ok: false, next: root };
    }
    return { ok: true, next: { ...root, [head]: value } };
  }

  let child: unknown;
  if (Array.isArray(root)) {
    const idx = Number(head);
    if (!Number.isInteger(idx) || idx < 0 || idx >= root.length || String(idx) !== head) {
      return { ok: false, next: root };
    }
    child = root[idx];
  } else if (isPlainRecord(root)) {
    if (Object.hasOwn(root, head)) {
      child = root[head];
    } else if (mode === 'add') {
      child = {};
    } else {
      return { ok: false, next: root };
    }
  } else {
    return { ok: false, next: root };
  }

  const updated = setAtPath(child, rest, value, mode);
  if (!updated.ok) return { ok: false, next: root };

  if (Array.isArray(root)) {
    const next = [...root];
    next[Number(head)] = updated.next;
    return { ok: true, next };
  }
  const cloned = cloneShallowContainer(root) as Record<string, unknown>;
  cloned[head] = updated.next;
  return { ok: true, next: cloned };
}

function removeAtPath(
  root: unknown,
  segments: readonly string[],
): { readonly ok: boolean; readonly next: unknown } {
  if (segments.length === 0) return { ok: false, next: root };
  const [head, ...rest] = segments;
  if (head === undefined || UNSAFE_SEGMENTS.has(head)) return { ok: false, next: root };

  if (rest.length === 0) {
    if (Array.isArray(root)) {
      const idx = Number(head);
      if (!Number.isInteger(idx) || idx < 0 || idx >= root.length || String(idx) !== head) {
        return { ok: false, next: root };
      }
      const next = [...root];
      next.splice(idx, 1);
      return { ok: true, next };
    }
    if (!isPlainRecord(root) || !Object.hasOwn(root, head)) {
      return { ok: false, next: root };
    }
    const next = { ...root };
    delete next[head];
    return { ok: true, next };
  }

  const currentChild = Array.isArray(root)
    ? root[Number(head)]
    : isPlainRecord(root)
      ? root[head]
      : undefined;
  if (currentChild === undefined) return { ok: false, next: root };
  const updated = removeAtPath(currentChild, rest);
  if (!updated.ok) return { ok: false, next: root };
  if (Array.isArray(root)) {
    const next = [...root];
    next[Number(head)] = updated.next;
    return { ok: true, next };
  }
  return { ok: true, next: { ...(root as Record<string, unknown>), [head]: updated.next } };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, idx) => deepEqual(item, b[idx]));
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
  }
  return false;
}

function sanitizeDocument(raw: unknown, fallback: GenUiDocument): GenUiDocument {
  if (!isPlainRecord(raw)) return fallback;
  const root =
    typeof raw.root === 'string' && raw.root.trim().length > 0
      ? raw.root
      : raw.root === null
        ? null
        : fallback.root;

  const elements: Record<string, UiMacro> = {};
  if (isPlainRecord(raw.elements)) {
    for (const [key, val] of Object.entries(raw.elements)) {
      if (UNSAFE_SEGMENTS.has(key)) continue;
      try {
        elements[key] = normalizeUiMacro(val);
      } catch {
        // Ignore invalid or micro-primitive element candidates.
      }
    }
  }

  const state: Record<string, unknown> = isPlainRecord(raw.state) ? { ...raw.state } : {};
  return { root, elements, state };
}

function sanitizeOpValueForPath(
  segments: readonly string[],
  rawValue: unknown,
): { readonly valid: boolean; readonly value: unknown } {
  if (segments.length === 1 && segments[0] === 'root') {
    return typeof rawValue === 'string' && rawValue.trim().length > 0
      ? { valid: true, value: rawValue }
      : { valid: false, value: rawValue };
  }
  if (segments.length === 1 && segments[0] === 'elements') {
    if (!isPlainRecord(rawValue)) return { valid: false, value: rawValue };
    const cleaned: Record<string, UiMacro> = {};
    for (const [key, val] of Object.entries(rawValue)) {
      if (UNSAFE_SEGMENTS.has(key)) continue;
      try {
        cleaned[key] = normalizeUiMacro(val);
      } catch {
        // Drop invalid elements.
      }
    }
    return { valid: true, value: cleaned };
  }
  if (segments.length === 2 && segments[0] === 'elements') {
    try {
      return { valid: true, value: normalizeUiMacro(rawValue) };
    } catch {
      return { valid: false, value: rawValue };
    }
  }
  if (segments[0] === 'state') {
    if (segments.length === 1 && !isPlainRecord(rawValue)) {
      return { valid: false, value: rawValue };
    }
    return { valid: true, value: rawValue };
  }
  return { valid: false, value: rawValue };
}

/** Pure immutable RFC 6902 patch applicator for GenUI block documents. */
export function applyJsonPatchOps(doc: GenUiDocument, ops: readonly JsonPatchOp[]): GenUiDocument {
  let current: GenUiDocument = {
    root: doc.root,
    elements: { ...doc.elements },
    state: { ...doc.state },
  };

  for (const op of ops) {
    const pathSegments = decodePointer(op.path);
    if (!pathSegments) continue;

    if (op.op === 'test') {
      const found = getAtPath(current, pathSegments);
      if (!found.found || !deepEqual(found.value, op.value)) {
        return doc;
      }
      continue;
    }

    if (op.op === 'add' || op.op === 'replace') {
      const checked = sanitizeOpValueForPath(pathSegments, op.value);
      if (!checked.valid) continue;
      const result = setAtPath(current, pathSegments, checked.value, op.op);
      if (result.ok) {
        current = sanitizeDocument(result.next, current);
      }
      continue;
    }

    if (op.op === 'remove') {
      const result = removeAtPath(current, pathSegments);
      if (result.ok) {
        current = sanitizeDocument(result.next, current);
      }
      continue;
    }

    if (op.op === 'move' || op.op === 'copy') {
      const fromSegments = decodePointer(op.from);
      if (!fromSegments) continue;
      const src = getAtPath(current, fromSegments);
      if (!src.found) continue;
      const checked = sanitizeOpValueForPath(pathSegments, src.value);
      if (!checked.valid) continue;
      let intermediate: unknown = current;
      if (op.op === 'move') {
        const removed = removeAtPath(intermediate, fromSegments);
        if (!removed.ok) continue;
        intermediate = removed.next;
      }
      const added = setAtPath(intermediate, pathSegments, checked.value, 'add');
      if (added.ok) {
        current = sanitizeDocument(added.next, current);
      }
    }
  }

  return current;
}

/** Applies a `ui_spec_patch` wire payload onto an existing or new GenUI block state. */
export function applyUiSpecPatchToBlock(
  existing: GenUiBlockState | undefined,
  payload: UiSpecPatchWirePayload,
  frameId?: string,
): GenUiBlockState {
  if (frameId && existing?.appliedFrameIds?.includes(frameId)) {
    return existing;
  }

  const baseDoc: GenUiDocument = existing
    ? { root: existing.root, elements: existing.elements, state: existing.state }
    : { root: null, elements: {}, state: {} };

  const patched = applyJsonPatchOps(baseDoc, payload.patches);
  const isComplete = Boolean(existing?.isComplete || payload.isComplete);
  const prevStatus = existing?.status;
  const status: GenUiBlockStatus =
    prevStatus === 'submitted' || prevStatus === 'aborted' || prevStatus === 'submitting'
      ? prevStatus
      : isComplete
        ? 'ready'
        : 'streaming';

  const frameIds = frameId
    ? [...(existing?.appliedFrameIds ?? []), frameId].slice(-MAX_FRAME_ID_HISTORY)
    : existing?.appliedFrameIds;

  return {
    blockId: payload.blockId,
    turnId: payload.turnId,
    threadId: payload.threadId,
    sourceTier: payload.sourceTier,
    root: patched.root,
    elements: patched.elements,
    state: patched.state,
    isComplete,
    status,
    ...(existing?.submittedValue !== undefined ? { submittedValue: existing.submittedValue } : {}),
    ...(existing?.rejectionCode !== undefined ? { rejectionCode: existing.rejectionCode } : {}),
    ...(existing?.transportError ? { transportError: true } : {}),
    ...(existing?.localSaveError ? { localSaveError: true } : {}),
    ...(existing?.childSubmissions ? { childSubmissions: existing.childSubmissions } : {}),
    ...(frameIds ? { appliedFrameIds: frameIds } : {}),
  };
}

/** Applies a `ui_action_result` settlement to a block's (or scoped interactive child's) interaction state. */
export function applyUiActionResultToBlock(
  block: GenUiBlockState,
  result: UiActionResultWirePayload,
  submittedValue?: unknown,
  explicitComponentKey?: string,
): GenUiBlockState {
  const componentKey = explicitComponentKey ?? extractSubmittedComponentKey(submittedValue);
  if (componentKey) {
    const prevChild = block.childSubmissions?.[componentKey];
    let nextChild: GenUiChildSubmissionState;
    if (result.status === 'ok') {
      nextChild = {
        status: 'submitted',
        ...(submittedValue !== undefined ? { submittedValue } : {}),
        rejectionCode: undefined,
        transportError: undefined,
      };
    } else if (result.code === 'aborted') {
      nextChild = {
        status: 'aborted',
        rejectionCode: result.code,
        transportError: undefined,
      };
    } else {
      nextChild = {
        status: prevChild?.status === 'submitted' ? 'submitted' : 'rejected',
        ...(prevChild?.submittedValue !== undefined
          ? { submittedValue: prevChild.submittedValue }
          : {}),
        rejectionCode: result.code,
        transportError: undefined,
      };
    }
    return {
      ...block,
      childSubmissions: {
        ...(block.childSubmissions ?? {}),
        [componentKey]: nextChild,
      },
    };
  }

  if (result.status === 'ok') {
    return {
      ...block,
      status: 'submitted',
      ...(submittedValue !== undefined ? { submittedValue } : {}),
      rejectionCode: undefined,
      transportError: undefined,
    };
  }

  if (result.code === 'aborted') {
    return {
      ...block,
      status: 'aborted',
      rejectionCode: result.code,
      transportError: undefined,
    };
  }

  return {
    ...block,
    status: block.status === 'submitted' ? 'submitted' : 'rejected',
    rejectionCode: result.code,
    transportError: undefined,
  };
}

/** Marks an interactive submission as retryable after an IPC transport failure (not `stale_action`). */
export function applyUiTransportErrorToBlock(
  block: GenUiBlockState,
  componentKey?: string,
): GenUiBlockState {
  if (componentKey) {
    const prevChild = block.childSubmissions?.[componentKey];
    if (prevChild?.status === 'submitted') return block;
    return {
      ...block,
      childSubmissions: {
        ...(block.childSubmissions ?? {}),
        [componentKey]: {
          status: 'rejected',
          rejectionCode: undefined,
          transportError: true,
        },
      },
    };
  }
  if (block.status === 'submitted') return block;
  return {
    ...block,
    status: 'rejected',
    rejectionCode: undefined,
    transportError: true,
  };
}

function isLocalStatePointer(path: string): boolean {
  return path === '/state' || path.startsWith('/state/');
}

/** Applies non-blocking `/state` RFC 6902 patches locally for immediate UI feedback. */
export function applyLocalPatchesToBlock(
  block: GenUiBlockState,
  patches: readonly JsonPatchOp[],
): GenUiBlockState {
  const safeOps = patches.filter((op) => {
    if (!isLocalStatePointer(op.path)) return false;
    if ((op.op === 'move' || op.op === 'copy') && !isLocalStatePointer(op.from)) return false;
    return true;
  });
  if (safeOps.length === 0) return block;
  const nextDoc = applyJsonPatchOps(
    { root: block.root, elements: block.elements, state: block.state },
    safeOps,
  );
  return {
    ...block,
    state: nextDoc.state,
  };
}

/** Resolves the primary macro to render for a block. */
export function resolveRootMacro(block: GenUiBlockState): UiMacro | undefined {
  if (block.root && block.elements[block.root]) {
    return block.elements[block.root];
  }
  if (block.elements.main) {
    return block.elements.main;
  }
  const firstKey = Object.keys(block.elements)[0];
  return firstKey !== undefined ? block.elements[firstKey] : undefined;
}

/** Merges hydrated SQLite GenUI blocks with live streaming/settled blocks without losing local progress. */
export function mergeGenUiBlocks(
  hydrated: readonly GenUiBlockState[],
  live: readonly GenUiBlockState[],
): readonly GenUiBlockState[] {
  if (live.length === 0) return hydrated;
  if (hydrated.length === 0) return live;

  const byId = new Map<string, GenUiBlockState>();
  const order: string[] = [];

  for (const block of hydrated) {
    byId.set(block.blockId, block);
    order.push(block.blockId);
  }

  for (const liveBlock of live) {
    const prev = byId.get(liveBlock.blockId);
    if (!prev) {
      byId.set(liveBlock.blockId, liveBlock);
      order.push(liveBlock.blockId);
      continue;
    }
    const prevIsTerminal = prev.status === 'submitted' || prev.status === 'aborted';
    const liveIsTerminal = liveBlock.status === 'submitted' || liveBlock.status === 'aborted';
    const mergedElements =
      Object.keys(liveBlock.elements).length > 0 ? liveBlock.elements : prev.elements;
    const mergedState = { ...prev.state, ...liveBlock.state };
    const status = liveIsTerminal
      ? liveBlock.status
      : prevIsTerminal
        ? prev.status
        : liveBlock.status;

    const mergedChildSubmissions =
      prev.childSubmissions || liveBlock.childSubmissions
        ? { ...(prev.childSubmissions ?? {}), ...(liveBlock.childSubmissions ?? {}) }
        : undefined;

    byId.set(liveBlock.blockId, {
      ...prev,
      ...liveBlock,
      root: liveBlock.root ?? prev.root,
      elements: mergedElements,
      state: mergedState,
      isComplete: prev.isComplete || liveBlock.isComplete,
      status,
      submittedValue: liveBlock.submittedValue ?? prev.submittedValue,
      rejectionCode:
        status === 'submitted' ? undefined : (liveBlock.rejectionCode ?? prev.rejectionCode),
      ...(mergedChildSubmissions ? { childSubmissions: mergedChildSubmissions } : {}),
      ...(liveBlock.localSaveError !== undefined
        ? { localSaveError: liveBlock.localSaveError }
        : prev.localSaveError !== undefined
          ? { localSaveError: prev.localSaveError }
          : {}),
    });
  }

  return order
    .map((id) => byId.get(id))
    .filter((entry): entry is GenUiBlockState => entry !== undefined);
}
