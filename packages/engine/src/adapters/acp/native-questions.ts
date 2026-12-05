/**
 * @primitive ACP native question paths (engine, pure).
 * @invariants Recognizes the NON-standard ask-user requests of specific roster harnesses and
 * converts each into a synthesized form elicitation (flat `requestedSchema`) so it goes through the
 * single `onElicitation` -> `elicitation-mapper` -> premade Choice/Form card -> coordinator path,
 * then converts the elicitation response back into that harness's reply shape. Every parser is
 * gated by the caller to one harness id and returns `null` for anything that is not unmistakably a
 * user question, so a real tool-permission request can never become a card. Standard form
 * elicitations (`elicitation/create`) need nothing here.
 * - Cursor (`cursor-agent`) `cursor/ask_question` -> `answered` (`selectedOptionIds` = option ids)
 *   / `skipped` (dismiss) / `cancelled` (abort).
 * - Grok Build (`grok-build`) `_x.ai/ask_user_question` | `x.ai/ask_user_question` (<= 8 questions x
 *   16 options; "Other" free text in `annotations[q].notes`) -> `accepted` with label arrays keyed
 *   by question text / `cancelled`.
 * - Qwen Code (`qwen-code`) `session/request_permission` with
 *   `toolCall._meta.qwenInteractionKind === 'user_question'` (questions in `_meta.qwenQuestions`,
 *   else `rawInput.questions` when the tool is `ask_user_question`) -> the Submit (allow_once)
 *   option plus a NON-standard top-level `answers` map (`"<index>": "<label or Other text>"`,
 *   multi-select labels joined with ", ") / the Cancel (reject_once) option.
 * - pi-acp (`pi`) `session/request_permission`: extension `select` (options all `choice-<n>`) or
 *   `confirm` (`yes`/`no` on a `pi-ui-*` call with `rawInput.method: 'confirm'`) -> `selected`
 *   optionId / `cancelled`.
 * @consumers `AcpAdapter.handleClientCallback`, `packages/engine/test/genui-harness-bridge.test.ts`
 */
/** Structural elicitation response (`AcpElicitationResponse` / `ElicitationResponseShape`). */
export interface NativeElicitationResponse {
  readonly action: 'accept' | 'decline' | 'cancel';
  readonly content?: Readonly<Record<string, unknown>>;
}

export interface NativeQuestionOption {
  /** Value returned to the harness (option id or label, per harness). */
  readonly value: string;
  readonly label: string;
  readonly desc?: string;
}

export interface NativeQuestion {
  readonly prompt: string;
  readonly header?: string;
  readonly options: readonly NativeQuestionOption[];
  readonly multi: boolean;
  /** Adds an optional "Other" free-text companion (`q<i>_other`). */
  readonly allowOther: boolean;
}

export interface SynthesizedElicitation {
  readonly message: string;
  readonly requestedSchema: Record<string, unknown>;
}

export interface NativeAnswer {
  readonly values: readonly string[];
  readonly other?: string;
}

export type NativeAnswers =
  | { readonly kind: 'answered'; readonly answers: readonly NativeAnswer[] }
  | { readonly kind: 'dismissed' }
  | { readonly kind: 'cancelled' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/** Builds the flat form schema for a list of questions (`q<i>` + optional `q<i>_other`). */
export function questionsToElicitation(
  message: string,
  questions: readonly NativeQuestion[],
): SynthesizedElicitation {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [i, q] of questions.entries()) {
    const key = `q${String(i)}`;
    const options = q.options.map((o) => ({
      const: o.value,
      title: o.label,
      ...(o.desc ? { description: o.desc } : {}),
    }));
    const header = q.header ?? (questions.length > 1 ? `Question ${String(i + 1)}` : undefined);
    properties[key] = q.multi
      ? {
          type: 'array',
          ...(header ? { title: header } : {}),
          description: q.prompt,
          items: { anyOf: options },
        }
      : {
          type: 'string',
          ...(header ? { title: header } : {}),
          description: q.prompt,
          oneOf: options,
        };
    if (!q.multi) required.push(key);
    if (q.allowOther) properties[`${key}_other`] = { type: 'string', title: 'Other' };
  }
  return { message, requestedSchema: { type: 'object', properties, required } };
}

/** Reads the elicitation response back per question (values as given in `NativeQuestionOption`). */
export function readNativeAnswers(
  questions: readonly NativeQuestion[],
  response: NativeElicitationResponse,
): NativeAnswers {
  if (response.action === 'decline') return { kind: 'dismissed' };
  if (response.action !== 'accept' || !response.content) return { kind: 'cancelled' };
  const content = response.content;
  const answers: NativeAnswer[] = [];
  for (const [i, q] of questions.entries()) {
    const raw: unknown = content[`q${String(i)}`];
    const list: unknown[] = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
    if (list.some((v) => typeof v !== 'string')) return { kind: 'cancelled' };
    const picked = list as string[];
    if (picked.some((v) => !q.options.some((o) => o.value === v))) return { kind: 'cancelled' };
    const other = content[`q${String(i)}_other`];
    answers.push({
      values: picked,
      ...(typeof other === 'string' && other.trim().length > 0 ? { other: other.trim() } : {}),
    });
  }
  return { kind: 'answered', answers };
}

// ---------------------------------------------------------------- Cursor (`cursor-agent`)

export const CURSOR_ASK_QUESTION_METHOD = 'cursor/ask_question';

export interface CursorQuestionRequest {
  readonly title: string;
  readonly questionIds: readonly string[];
  readonly questions: readonly NativeQuestion[];
}

/** `{ toolCallId, title?, questions: [{ id, prompt, options: [{ id, label }], allowMultiple? }] }`. */
export function parseCursorAskQuestion(params: unknown): CursorQuestionRequest | null {
  if (!isRecord(params) || !Array.isArray(params.questions) || params.questions.length === 0) {
    return null;
  }
  const questionIds: string[] = [];
  const questions: NativeQuestion[] = [];
  for (const q of params.questions) {
    if (!isRecord(q) || !Array.isArray(q.options) || q.options.length === 0) return null;
    const id = str(q.id);
    const prompt = str(q.prompt);
    if (!id || !prompt) return null;
    const options: NativeQuestionOption[] = [];
    for (const o of q.options) {
      if (!isRecord(o)) return null;
      const optionId = str(o.id);
      if (!optionId) return null;
      options.push({ value: optionId, label: str(o.label) ?? optionId });
    }
    questionIds.push(id);
    questions.push({ prompt, options, multi: q.allowMultiple === true, allowOther: false });
  }
  return { title: str(params.title) ?? questions[0]?.prompt ?? 'Question', questionIds, questions };
}

export function formatCursorReply(request: CursorQuestionRequest, answers: NativeAnswers): unknown {
  if (answers.kind === 'dismissed') return { outcome: { outcome: 'skipped' } };
  if (answers.kind === 'cancelled') return { outcome: { outcome: 'cancelled' } };
  return {
    outcome: {
      outcome: 'answered',
      answers: request.questionIds.map((questionId, i) => ({
        questionId,
        selectedOptionIds: [...(answers.answers[i]?.values ?? [])],
      })),
    },
  };
}

// ---------------------------------------------------------------- Grok Build (`grok-build`)

export const GROK_ASK_USER_QUESTION_METHODS: ReadonlySet<string> = new Set([
  '_x.ai/ask_user_question',
  'x.ai/ask_user_question',
]);
/** Grok's MCP elicitation passthrough; standard form shape => the elicitation mapper. */
export const GROK_MCP_ELICIT_METHOD = 'x.ai/mcp/elicit';
const GROK_MAX_QUESTIONS = 8;
const GROK_MAX_OPTIONS = 16;

/** `{ questions: [{ question, options: [{ label, description }], multiSelect }] }`. */
export function parseGrokAskUserQuestion(params: unknown): NativeQuestion[] | null {
  if (!isRecord(params) || !Array.isArray(params.questions)) return null;
  if (params.questions.length === 0 || params.questions.length > GROK_MAX_QUESTIONS) return null;
  const questions: NativeQuestion[] = [];
  const seen = new Set<string>();
  for (const q of params.questions) {
    if (!isRecord(q) || !Array.isArray(q.options)) return null;
    const prompt = str(q.question);
    if (!prompt || seen.has(prompt)) return null; // answers are keyed by question text
    seen.add(prompt);
    if (q.options.length === 0 || q.options.length > GROK_MAX_OPTIONS) return null;
    const options: NativeQuestionOption[] = [];
    for (const o of q.options) {
      const label = isRecord(o) ? str(o.label) : undefined;
      if (!label || !isRecord(o)) return null;
      const desc = str(o.description);
      options.push({ value: label, label, ...(desc ? { desc } : {}) });
    }
    const header = str(q.header);
    questions.push({
      prompt,
      ...(header ? { header } : {}),
      options,
      multi: q.multiSelect === true,
      allowOther: true,
    });
  }
  return questions;
}

export function formatGrokReply(
  questions: readonly NativeQuestion[],
  answers: NativeAnswers,
): unknown {
  if (answers.kind !== 'answered') return { outcome: 'cancelled' };
  const out: Record<string, string[]> = {};
  const annotations: Record<string, { notes: string }> = {};
  for (const [i, q] of questions.entries()) {
    const a = answers.answers[i];
    out[q.prompt] = [...(a?.values ?? [])];
    if (a?.other) annotations[q.prompt] = { notes: a.other };
  }
  return {
    outcome: 'accepted',
    answers: out,
    ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
  };
}

// ---------------------------------------------------------------- Qwen Code (`qwen-code`)

interface PermissionOptionLike {
  readonly optionId: string;
  readonly name?: string;
  readonly kind?: string;
}

export interface QwenQuestionRequest {
  readonly questions: readonly NativeQuestion[];
  readonly submitOptionId: string;
  readonly cancelOptionId?: string;
}

/**
 * Qwen Code `ask_user_question` over `session/request_permission` (QwenLM/qwen-code
 * `packages/core/src/tools/askUserQuestion.ts`): discriminator
 * `toolCall._meta.qwenInteractionKind === 'user_question'`; questions `{ question, header,
 * options: [{ label, description }], multiSelect? }` (1-4 x 2-4) in `_meta.qwenQuestions`, else
 * `rawInput.questions` only when `_meta.toolName` is `ask_user_question`. "Other" is implied.
 */
export function parseQwenUserQuestion(
  toolCall: unknown,
  options: readonly PermissionOptionLike[],
): QwenQuestionRequest | null {
  if (!isRecord(toolCall)) return null;
  const meta = isRecord(toolCall._meta) ? toolCall._meta : undefined;
  if (meta?.qwenInteractionKind !== 'user_question') return null;
  const rawInput = isRecord(toolCall.rawInput) ? toolCall.rawInput : undefined;
  const list = Array.isArray(meta.qwenQuestions)
    ? meta.qwenQuestions
    : meta.toolName === 'ask_user_question' && Array.isArray(rawInput?.questions)
      ? rawInput.questions
      : undefined;
  if (!list || list.length === 0 || list.length > 4) return null;
  const submit =
    options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.name === 'Submit');
  if (!submit) return null;
  const cancel =
    options.find((o) => o.kind === 'reject_once') ?? options.find((o) => o.name === 'Cancel');
  const questions: NativeQuestion[] = [];
  for (const q of list) {
    if (!isRecord(q) || !Array.isArray(q.options) || q.options.length === 0) return null;
    const prompt = str(q.question);
    if (!prompt) return null;
    const opts: NativeQuestionOption[] = [];
    for (const o of q.options) {
      const label = isRecord(o) ? str(o.label) : undefined;
      if (!label || !isRecord(o)) return null;
      const desc = str(o.description);
      opts.push({ value: label, label, ...(desc ? { desc } : {}) });
    }
    const header = str(q.header);
    questions.push({
      prompt,
      ...(header ? { header } : {}),
      options: opts,
      multi: q.multiSelect === true,
      allowOther: true,
    });
  }
  return {
    questions,
    submitOptionId: submit.optionId,
    ...(cancel ? { cancelOptionId: cancel.optionId } : {}),
  };
}

/**
 * NON-standard reply: ACP `selected` Submit outcome plus a top-level `answers` map Qwen reads from
 * the permission response (`"<question index>": "<label>"`; "Other" text replaces the pick;
 * multi-select labels joined with ", "). Dismiss/abort => the Cancel option (else `cancelled`).
 */
export function formatQwenReply(request: QwenQuestionRequest, answers: NativeAnswers): unknown {
  if (answers.kind !== 'answered') {
    return request.cancelOptionId
      ? { outcome: { outcome: 'selected', optionId: request.cancelOptionId } }
      : { outcome: { outcome: 'cancelled' } };
  }
  const out: Record<string, string> = {};
  for (const [i, q] of request.questions.entries()) {
    const a = answers.answers[i];
    if (!a) continue;
    const parts = q.multi
      ? [...a.values, ...(a.other ? [a.other] : [])]
      : a.other
        ? [a.other]
        : [...a.values];
    if (parts.length > 0) out[String(i)] = parts.join(', ');
  }
  return { outcome: { outcome: 'selected', optionId: request.submitOptionId }, answers: out };
}

// ---------------------------------------------------------------- pi-acp (`pi`)

const PI_CHOICE_OPTION_ID = /^choice-\d+$/;
const PI_UI_TOOL_CALL_ID = /^pi-ui-/;

export interface PiQuestionRequest {
  readonly message: string;
  readonly question: NativeQuestion;
}

/**
 * pi-acp (svkozak/pi-acp `src/acp/session.ts`) extension UI over `session/request_permission`:
 * `select` => options all `choice-<n>` on a `pi-ui-*` tool call whose `rawInput.method` is
 * `select`; `confirm` => exactly `yes`/`no` on a `pi-ui-*` tool call whose `rawInput.method` is
 * `confirm`. Anything else (real tool permissions, mixed ids, a non-`pi-ui-` call) => null.
 * Question text = tool-call title plus `rawInput.message`.
 */
export function parsePiQuestion(
  toolCall: unknown,
  options: readonly PermissionOptionLike[],
  title: string,
): PiQuestionRequest | null {
  if (options.length === 0) return null;
  const call = isRecord(toolCall) ? toolCall : {};
  const rawInput = isRecord(call.rawInput) ? call.rawInput : {};
  const isPiUiCall =
    typeof call.toolCallId === 'string' && PI_UI_TOOL_CALL_ID.test(call.toolCallId);
  const isSelect =
    isPiUiCall &&
    rawInput.method === 'select' &&
    options.every((o) => PI_CHOICE_OPTION_ID.test(o.optionId));
  const ids = options.map((o) => o.optionId).sort();
  const isConfirm =
    isPiUiCall &&
    rawInput.method === 'confirm' &&
    ids.length === 2 &&
    ids[0] === 'no' &&
    ids[1] === 'yes';
  if (!isSelect && !isConfirm) return null;
  const detail = str(rawInput.message);
  const message = detail && detail !== title ? `${title}\n\n${detail}` : title;
  return {
    message,
    question: {
      prompt: message,
      options: options.map((o) => ({ value: o.optionId, label: o.name ?? o.optionId })),
      multi: false,
      allowOther: false,
    },
  };
}

export function formatPiReply(request: PiQuestionRequest, answers: NativeAnswers): unknown {
  const picked = answers.kind === 'answered' ? answers.answers[0]?.values[0] : undefined;
  return picked !== undefined && request.question.options.some((o) => o.value === picked)
    ? { outcome: { outcome: 'selected', optionId: picked } }
    : { outcome: { outcome: 'cancelled' } };
}
