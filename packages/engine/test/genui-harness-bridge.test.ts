import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  BUILTIN_HARNESS_MANIFESTS,
  DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS,
  type HarnessManifest,
  harnessAllowsBlockingMcpTools,
  harnessSupportsMcpTools,
  type Message,
} from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import { dialectForHarness } from '../src/acp/dialects';
import { HarnessRegistry, type LaunchResolution } from '../src/acp/registry';
import {
  AcpAdapter,
  type AcpAdapterOptions,
  type AcpElicitationRequest,
  type AcpElicitationResponse,
} from '../src/adapters/acp/acp-adapter';
import {
  formatCursorReply,
  formatGrokReply,
  formatQwenReply,
  parseCursorAskQuestion,
  parseGrokAskUserQuestion,
  parseQwenUserQuestion,
  questionsToElicitation,
  readNativeAnswers,
} from '../src/adapters/acp/native-questions';
import type { AdapterContract, AdapterEvent } from '../src/adapters/contract';
import { DiskBlobStore } from '../src/blobs/disk-store';
import type { AcpMcpServerEntry } from '../src/context/mcp-gate';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { compileGenUiCatalogBundle } from '../src/genui/catalog-compiler';
import {
  compileQuestionCard,
  decodeCardAnswer,
  type ElicitationCard,
  elicitationResponseFor,
  mapElicitationToCard,
  normalizeElicitationSchema,
} from '../src/genui/elicitation-mapper';
import { GenUiInteractionCoordinator } from '../src/genui/interaction-coordinator';
import { buildGenUiMcpTools, GENUI_SEMANTIC_TOOLS } from '../src/genui/semantic-tool-schemas';
import { GenUiToolBridge, resolveTurnGenUiRouting } from '../src/genui/tool-bridge';
import {
  type BridgeToolName,
  buildSpawnBridgeMcpEntry,
  createMcpSpawnBridgeHandler,
  type GenUiBridgeReply,
  parseBridgeTools,
  runMcpSpawnBridge,
  SUBAGENT_BRIDGE_PIPE_ENV,
  SUBAGENT_BRIDGE_SERVER_NAME,
  SUBAGENT_BRIDGE_TOKEN_ENV,
  SUBAGENT_BRIDGE_TOOLS_ENV,
} from '../src/orchestrator/mcp-spawn-bridge';
import { buildTurnMcpServersWithSubagentBridge } from '../src/orchestrator/subagent-gate';
import { EnginePipeServer } from '../src/pipe-server';
import {
  type DurableChatOptions,
  DurableChatService,
  type DurableInboundMessage,
} from '../src/turns/durable-chat';

// ------------------------------------------------------------------------------------ helpers

function cmd<T extends DurableInboundMessage['type']>(
  type: T,
  payload: Extract<DurableInboundMessage, { type: T }>['payload'],
): DurableInboundMessage {
  return { v: 1, id: randomUUID(), type, payload } as unknown as DurableInboundMessage;
}

async function waitFor<T>(probe: () => T | undefined, timeoutMs = 5_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value !== undefined) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
    await Bun.sleep(5);
  }
}

class Deferred<T = void> {
  readonly promise: Promise<T>;
  resolve!: (value: T) => void;
  constructor() {
    this.promise = new Promise<T>((r) => {
      this.resolve = r;
    });
  }
}

function manifestOf(harnessId: string): HarnessManifest {
  const manifest = BUILTIN_HARNESS_MANIFESTS.find((m) => m.harnessId === harnessId);
  if (!manifest) throw new Error(`missing manifest ${harnessId}`);
  return manifest;
}

function cardOf(message: string, schema: Record<string, unknown>): ElicitationCard {
  const card = mapElicitationToCard(message, schema);
  if (!card) throw new Error('expected a card');
  return card;
}

function formFields(card: ElicitationCard) {
  if (card.kind !== 'form') throw new Error('expected a Form card');
  return card.macro.props.fields;
}

// ------------------------------------------------------------ 1. elicitation mapper fixtures

describe('elicitation mapper: real harness payload shapes -> premade cards', () => {
  test('enum-only (Hermes) => Choice; answer returns the const', () => {
    const card = cardOf('Pick a branch strategy', {
      type: 'object',
      properties: { answer: { type: 'string', enum: ['rebase', 'merge'] } },
      required: ['answer'],
    });
    expect(card.kind).toBe('choice');
    if (card.kind !== 'choice') return;
    expect(card.macro.props.q).toBe('Pick a branch strategy');
    expect(card.macro.props.opts.map((o) => [o.id, o.label])).toEqual([
      ['rebase', 'rebase'],
      ['merge', 'merge'],
    ]);
    expect(
      elicitationResponseFor(card, { kind: 'answered', answer: { choiceId: 'merge' } }),
    ).toEqual({ action: 'accept', content: { answer: 'merge' } });
  });

  test('Claude Code single question + question_0_custom => Form (select + Other text), desc kept', () => {
    const card = cardOf('Which auth method should we use?', {
      type: 'object',
      properties: {
        question_0: {
          type: 'string',
          title: 'Auth',
          oneOf: [
            { const: 'OAuth', title: 'OAuth', description: 'Delegated login' },
            { const: 'API key', title: 'API key', description: 'Static secret' },
          ],
        },
        question_0_custom: { type: 'string', title: 'Other' },
      },
    });
    const fields = formFields(card);
    expect(fields.map((f) => f.type)).toEqual(['select', 'text']);
    expect(fields[0]?.label).toBe('Auth');
    expect(fields[0]?.opts).toEqual(['OAuth', 'API key']);
    expect(fields[1]?.label).toBe('Other');
    expect(decodeCardAnswer(card, { values: { f0: 'API key', f1: '' } })).toEqual({
      question_0: 'API key',
    });
    expect(decodeCardAnswer(card, { values: { f0: 'OAuth', f1: 'SSO via Okta' } })).toEqual({
      question_0: 'OAuth',
      question_0_custom: 'SSO via Okta',
    });
  });

  test('Claude Code multi-question with multiSelect => Form; labels carry header + question; arrays of consts', () => {
    const card = cardOf('Answer the questions', {
      type: 'object',
      properties: {
        question_0: {
          type: 'string',
          title: 'Library',
          description: 'Which date library?',
          oneOf: [
            { const: 'dayjs', title: 'Day.js' },
            { const: 'luxon', title: 'Luxon' },
          ],
        },
        question_0_custom: { type: 'string', title: 'Other' },
        question_1: {
          type: 'array',
          title: 'Features',
          description: 'Which features?',
          items: {
            anyOf: [
              { const: 'tz', title: 'Time zones' },
              { const: 'i18n', title: 'Locales' },
            ],
          },
        },
        question_1_custom: { type: 'string', title: 'Other' },
      },
    });
    const fields = formFields(card);
    expect(fields.map((f) => [f.label, f.type])).toEqual([
      ['Library: Which date library?', 'select'],
      ['Library: Other', 'text'],
      ['Features: Which features?: Time zones', 'boolean'],
      ['Features: Which features?: Locales', 'boolean'],
      ['Features: Other', 'text'],
    ]);
    const content = decodeCardAnswer(card, {
      values: { f0: 'Luxon', f1: '', f2_0: true, f2_1: true, f3: 'week numbers' },
    });
    expect(content).toEqual({
      question_0: 'luxon',
      question_1: ['tz', 'i18n'],
      question_1_custom: 'week numbers',
    });
  });

  test('OpenCode q0 + q0_custom: question text from description, header as label', () => {
    const q = normalizeElicitationSchema('Questions', {
      type: 'object',
      properties: {
        q0: {
          type: 'string',
          title: 'Deploy',
          description: 'Deploy now or later?',
          oneOf: [
            { const: 'Now', title: 'Now' },
            { const: 'Later', title: 'Later' },
          ],
        },
        q0_custom: { type: 'string', title: 'Deploy (other)' },
      },
      required: [],
    });
    expect(q?.fields.find((f) => f.key === 'q0_custom')).toMatchObject({ companionOf: 'q0' });
    const card = q ? compileQuestionCard(q) : null;
    if (!card) throw new Error('card');
    expect(formFields(card)[0]?.label).toBe('Deploy: Deploy now or later?');
    expect(decodeCardAnswer(card, { values: { f0: 'Later', f1: '' } })).toEqual({ q0: 'Later' });
  });

  test('Codex: required choice + required note => Form, note sent as typed (even empty)', () => {
    const card = cardOf('Codex needs your input to continue.', {
      type: 'object',
      properties: {
        db: {
          type: 'string',
          description: 'Which database?',
          oneOf: [
            { const: 'pg', title: 'Postgres' },
            { const: '__other__', title: 'Other' },
          ],
        },
        'db[note]': { type: 'string', title: 'Note', _meta: { codex: { role: 'user_note' } } },
      },
      required: ['db', 'db[note]'],
      _meta: { codex: { autoResolutionMs: 120000 } },
    });
    // A required note is not an unconstrained optional companion: it stays a normal field.
    const fields = formFields(card);
    expect(fields.map((f) => f.type)).toEqual(['select', 'text']);
    expect(decodeCardAnswer(card, { values: { f0: 'Postgres', f1: '' } })).toEqual({
      db: 'pg',
      'db[note]': '',
    });
  });

  test("Codex isSecret (field or request _meta) => null (today's cancel)", () => {
    const schema = {
      type: 'object',
      properties: { token_value: { type: 'string', _meta: { codex: { isSecret: true } } } },
    };
    expect(mapElicitationToCard('Enter value', schema)).toBeNull();
    expect(
      mapElicitationToCard(
        'Enter value',
        { type: 'object', properties: { v: { type: 'string' } } },
        { codex: { isSecret: true } },
      ),
    ).toBeNull();
  });

  test('Droid option_N + other sentinel + question_N_other: other needs text, non-other drops it', () => {
    const card = cardOf('Droid asks', {
      type: 'object',
      properties: {
        question_1: {
          type: 'string',
          title: 'Mode',
          oneOf: [
            { const: 'option_1', title: 'Fast' },
            { const: 'option_2', title: 'Safe' },
            { const: 'other', title: 'Other' },
          ],
        },
        question_1_other: { type: 'string', title: 'Other' },
      },
      required: ['question_1'],
    });
    expect(decodeCardAnswer(card, { values: { f0: 'Other', f1: '' } })).toBeNull();
    expect(decodeCardAnswer(card, { values: { f0: 'Other', f1: 'Custom' } })).toEqual({
      question_1: 'other',
      question_1_other: 'Custom',
    });
    expect(decodeCardAnswer(card, { values: { f0: 'Fast', f1: 'ignored' } })).toEqual({
      question_1: 'option_1',
    });
  });

  test('Antigravity q1_other with numeric-string consts: consts returned, never titles', () => {
    const card = cardOf('Pick', {
      type: 'object',
      properties: {
        q1: {
          type: 'string',
          title: 'Plan',
          oneOf: [
            { const: '1', title: 'Small' },
            { const: '2', title: 'Large' },
          ],
        },
        q1_other: { type: 'string', title: 'Other' },
      },
    });
    expect(decodeCardAnswer(card, { values: { f0: 'Large', f1: '' } })).toEqual({ q1: '2' });
  });

  test('oh-my-pi q1__other + defaults prefill (number/boolean/select), number typed', () => {
    const card = cardOf('Configure', {
      type: 'object',
      properties: {
        q1: {
          type: 'string',
          title: 'Runner',
          enum: ['bun', 'node'],
          default: 'node',
        },
        q1__other: { type: 'string', title: 'Other' },
        retries: { type: 'integer', title: 'Retries', default: 3, minimum: 0, maximum: 9 },
        verbose: { type: 'boolean', title: 'Verbose', default: true },
      },
      required: ['retries'],
    });
    const fields = formFields(card);
    expect(fields.map((f) => [f.type, f.def])).toEqual([
      ['select', 'node'],
      ['text', undefined],
      ['number', 3],
      ['boolean', true],
    ]);
    expect(decodeCardAnswer(card, { values: { f0: 'bun', f1: '', f2: 4, f3: false } })).toEqual({
      q1: 'bun',
      retries: 4,
      verbose: false,
    });
    // Integer + bounds enforced (the card stays open on a bad value).
    expect(
      decodeCardAnswer(card, { values: { f0: 'bun', f1: '', f2: 4.5, f3: false } }),
    ).toBeNull();
    expect(decodeCardAnswer(card, { values: { f0: 'bun', f1: '', f2: 12, f3: false } })).toBeNull();
  });

  test('Kimi-style required multi-select with minItems:1 rejects an empty pick', () => {
    const card = cardOf('Choose', {
      type: 'object',
      properties: {
        langs: { type: 'array', minItems: 1, items: { type: 'string', enum: ['ts', 'rs'] } },
      },
      required: ['langs'],
    });
    expect(decodeCardAnswer(card, { values: { f0_0: false, f0_1: false } })).toBeNull();
    expect(decodeCardAnswer(card, { values: { f0_0: false, f0_1: true } })).toEqual({
      langs: ['rs'],
    });
  });

  test('number fields carry exclusive bounds and multipleOf (bound-equal / non-multiple rejected)', () => {
    const schema = {
      type: 'object',
      properties: {
        ratio: {
          type: 'number',
          title: 'Ratio',
          exclusiveMinimum: 0,
          exclusiveMaximum: 1,
          multipleOf: 0.25,
        },
      },
      required: ['ratio'],
    };
    const field = normalizeElicitationSchema('Configure', schema)?.fields[0];
    expect(field).toMatchObject({
      kind: 'number',
      exclusiveMinimum: 0,
      exclusiveMaximum: 1,
      multipleOf: 0.25,
    });
    const card = cardOf('Configure', schema);
    expect(decodeCardAnswer(card, { values: { f0: 0 } })).toBeNull();
    expect(decodeCardAnswer(card, { values: { f0: 1 } })).toBeNull();
    expect(decodeCardAnswer(card, { values: { f0: 0.3 } })).toBeNull();
    expect(decodeCardAnswer(card, { values: { f0: 0.75 } })).toEqual({ ratio: 0.75 });
  });

  test('optional multi-select with minItems:1 and no picks is omitted; required still needs picks', () => {
    const optional = cardOf('Choose', {
      type: 'object',
      properties: {
        langs: {
          type: 'array',
          minItems: 1,
          title: 'Languages',
          items: { type: 'string', enum: ['ts', 'rs'] },
        },
        note: { type: 'string', title: 'Note' },
      },
    });
    expect(decodeCardAnswer(optional, { values: { f0_0: false, f0_1: false, f1: '' } })).toEqual(
      {},
    );
    expect(decodeCardAnswer(optional, { values: { f0_0: true, f0_1: false, f1: '' } })).toEqual({
      langs: ['ts'],
    });
    const required = cardOf('Choose', {
      type: 'object',
      properties: {
        langs: { type: 'array', minItems: 1, items: { type: 'string', enum: ['ts', 'rs'] } },
      },
      required: ['langs'],
    });
    expect(decodeCardAnswer(required, { values: { f0_0: false, f0_1: false } })).toBeNull();
  });

  test('unsupported schemas => null (nested object, object arrays, unknown type, secrets)', () => {
    const nested = { type: 'object', properties: { a: { type: 'object', properties: {} } } };
    const objArray = {
      type: 'object',
      properties: { a: { type: 'array', items: { type: 'object' } } },
    };
    const unknown = { type: 'object', properties: { a: { type: 'null' } } };
    const secret = { type: 'object', properties: { apiKey: { type: 'string' } } };
    const password = {
      type: 'object',
      properties: { pin: { type: 'string', format: 'password' } },
    };
    for (const schema of [nested, objArray, unknown, secret, password]) {
      expect(mapElicitationToCard('m', schema)).toBeNull();
    }
    expect(mapElicitationToCard('m', { type: 'object', properties: {} })).toBeNull();
  });

  test('decline vs cancel: dismiss => decline, abort => cancel, undecodable answer => cancel', () => {
    const card = cardOf('Pick', {
      type: 'object',
      properties: { a: { type: 'string', enum: ['x', 'y'] } },
    });
    expect(elicitationResponseFor(card, { kind: 'dismissed' })).toEqual({ action: 'decline' });
    expect(elicitationResponseFor(card, { kind: 'aborted' })).toEqual({ action: 'cancel' });
    expect(elicitationResponseFor(card, { kind: 'answered', answer: { choiceId: 'zzz' } })).toEqual(
      { action: 'cancel' },
    );
  });
});

// ------------------------------------------------------- 2. native question payload mappers

describe('native question paths (pure)', () => {
  test('Cursor cursor/ask_question => answered / skipped / cancelled', () => {
    const request = parseCursorAskQuestion({
      toolCallId: 'tc-1',
      title: 'Setup',
      questions: [
        {
          id: 'q-lang',
          prompt: 'Language?',
          options: [
            { id: 'ts', label: 'TypeScript' },
            { id: 'rs', label: 'Rust' },
          ],
        },
        {
          id: 'q-ci',
          prompt: 'CI?',
          allowMultiple: true,
          options: [
            { id: 'gh', label: 'GitHub' },
            { id: 'gl', label: 'GitLab' },
          ],
        },
      ],
    });
    if (!request) throw new Error('parse');
    const synth = questionsToElicitation(request.title, request.questions);
    const card = cardOf(synth.message, synth.requestedSchema);
    const content = decodeCardAnswer(card, { values: { f0: 'Rust', f1_0: true, f1_1: true } });
    const answers = readNativeAnswers(request.questions, {
      action: 'accept',
      content: content ?? {},
    });
    expect(formatCursorReply(request, answers)).toEqual({
      outcome: {
        outcome: 'answered',
        answers: [
          { questionId: 'q-lang', selectedOptionIds: ['rs'] },
          { questionId: 'q-ci', selectedOptionIds: ['gh', 'gl'] },
        ],
      },
    });
    expect(
      formatCursorReply(request, readNativeAnswers(request.questions, { action: 'decline' })),
    ).toEqual({
      outcome: { outcome: 'skipped' },
    });
    expect(
      formatCursorReply(request, readNativeAnswers(request.questions, { action: 'cancel' })),
    ).toEqual({
      outcome: { outcome: 'cancelled' },
    });
  });

  test('Grok ask_user_question => accepted (labels keyed by question text, Other notes) / cancelled', () => {
    const questions = parseGrokAskUserQuestion({
      questions: [
        {
          question: 'Which runtime?',
          options: [
            { label: 'Bun', description: 'fast' },
            { label: 'Node', description: 'stable' },
          ],
          multiSelect: false,
        },
      ],
    });
    if (!questions) throw new Error('parse');
    const synth = questionsToElicitation('Questions', questions);
    const card = cardOf(synth.message, synth.requestedSchema);
    expect(card.kind).toBe('form'); // implied "Other" free text needs a Form
    const content = decodeCardAnswer(card, { values: { f0: 'Bun', f1: 'with workers' } });
    const answers = readNativeAnswers(questions, { action: 'accept', content: content ?? {} });
    expect(formatGrokReply(questions, answers)).toEqual({
      outcome: 'accepted',
      answers: { 'Which runtime?': ['Bun'] },
      annotations: { 'Which runtime?': { notes: 'with workers' } },
    });
    expect(formatGrokReply(questions, readNativeAnswers(questions, { action: 'decline' }))).toEqual(
      {
        outcome: 'cancelled',
      },
    );
    const tooMany = {
      questions: Array.from({ length: 9 }, (_, i) => ({
        question: `q${i}`,
        options: [{ label: 'a' }],
      })),
    };
    expect(parseGrokAskUserQuestion(tooMany)).toBeNull();
  });

  test('Qwen user_question => Submit option + answers map / Cancel option; real permission => null', () => {
    const options = [
      { optionId: 'proceed_once', name: 'Submit', kind: 'allow_once' },
      { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
    ];
    const toolCall = {
      toolCallId: 'tc-q',
      title: 'Please answer',
      _meta: {
        qwenInteractionKind: 'user_question',
        qwenQuestions: [
          {
            question: 'When?',
            header: 'Timing',
            options: [
              { label: 'Now', description: 'a' },
              { label: 'Later', description: 'b' },
            ],
          },
          {
            question: 'Which?',
            header: 'Parts',
            multiSelect: true,
            options: [
              { label: 'UI', description: 'a' },
              { label: 'API', description: 'b' },
            ],
          },
        ],
      },
    };
    const request = parseQwenUserQuestion(toolCall, options);
    if (!request) throw new Error('parse');
    const synth = questionsToElicitation('Please answer', request.questions);
    const card = cardOf(synth.message, synth.requestedSchema);
    const content = decodeCardAnswer(card, {
      values: { f0: 'Later', f1: '', f2_0: true, f2_1: true, f3: '' },
    });
    const answers = readNativeAnswers(request.questions, {
      action: 'accept',
      content: content ?? {},
    });
    expect(formatQwenReply(request, answers)).toEqual({
      outcome: { outcome: 'selected', optionId: 'proceed_once' },
      answers: { '0': 'Later', '1': 'UI, API' },
    });
    expect(
      formatQwenReply(request, readNativeAnswers(request.questions, { action: 'cancel' })),
    ).toEqual({
      outcome: { outcome: 'selected', optionId: 'cancel' },
    });
    // A real tool permission (no qwenInteractionKind) is never a question.
    expect(
      parseQwenUserQuestion({ toolCallId: 'x', title: 'Run npm test', kind: 'execute' }, options),
    ).toBeNull();
  });
});

// ------------------------------------------------------- 3. AcpAdapter-level client callbacks

interface FakeAgentScript {
  readonly requests: ReadonlyArray<{ readonly method: string; readonly params: unknown }>;
}

function createFakeSpawn(script: FakeAgentScript) {
  const state: { initCaps?: Record<string, unknown>; replies: unknown[] } = { replies: [] };
  const spawnImpl = ((_cmd: string, _args: readonly string[], _opts: unknown) => {
    const proc = new EventEmitter() as EventEmitter & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      pid: number;
      exitCode: number | null;
      kill: () => boolean;
    };
    proc.stdin = new PassThrough();
    proc.stdout = new PassThrough();
    proc.stderr = new PassThrough();
    proc.pid = 515151;
    proc.exitCode = null;
    proc.kill = () => {
      proc.exitCode = 0;
      proc.emit('exit', 0, null);
      return true;
    };
    let nextId = 7000;
    const pending = new Map<number, (res: unknown) => void>();
    const sendRequest = (method: string, params: unknown): Promise<unknown> =>
      new Promise((resolve) => {
        const id = nextId++;
        pending.set(id, resolve);
        proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    const reply = (id: number, result: unknown) =>
      proc.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
    let buf = '';
    proc.stdin.on('data', (chunk: Buffer) => {
      buf += chunk.toString('utf8');
      for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: unknown;
        };
        if (msg.id !== undefined && !msg.method) {
          pending.get(msg.id)?.({ result: msg.result, error: msg.error });
          pending.delete(msg.id);
          continue;
        }
        if (msg.id === undefined) continue;
        const id = msg.id;
        if (msg.method === 'initialize') {
          state.initCaps = msg.params?.clientCapabilities as Record<string, unknown>;
          reply(id, { protocolVersion: 1, agentCapabilities: {} });
        } else if (msg.method === 'session/new') {
          reply(id, { sessionId: 'sess-q' });
        } else if (msg.method === 'session/prompt') {
          void (async () => {
            for (const r of script.requests)
              state.replies.push(await sendRequest(r.method, r.params));
            reply(id, { stopReason: 'end_turn' });
          })();
        } else {
          reply(id, {});
        }
      }
    });
    return proc;
  }) as unknown as typeof import('node:child_process').spawn;
  return { spawnImpl, state };
}

function makeLaunch(harnessId: string): LaunchResolution {
  const manifest = manifestOf(harnessId);
  return {
    manifest,
    routeConfig: {
      kind: 'officialBinary',
      harnessId,
      binaryPath: manifest.executableCandidates.win32[0] ?? harnessId,
      loginOwner: 'vendor-cli',
    },
    binaryPath: manifest.executableCandidates.win32[0] ?? harnessId,
    args: manifest.acpArgs,
    envAllowlist: manifest.envAllowlist,
  };
}

async function runAdapter(input: {
  readonly harnessId: string;
  readonly requests: FakeAgentScript['requests'];
  readonly onElicitation?: AcpAdapterOptions['onElicitation'];
}) {
  const worktreeRoot = mkdtempSync(join(tmpdir(), 'usagii-genui-q-'));
  const { spawnImpl, state } = createFakeSpawn({ requests: input.requests });
  const adapter = new AcpAdapter({
    launch: makeLaunch(input.harnessId),
    dialect: dialectForHarness(input.harnessId),
    worktreeRoot,
    threadId: 'thread-q',
    approvals: new ApprovalPolicyEngine({ defaultMode: 'allow' }),
    spawnImpl,
    ...(input.onElicitation ? { onElicitation: input.onElicitation } : {}),
  });
  try {
    for await (const _ev of adapter.start({ turnId: 't1', prompt: 'go' }, { mode: 'build' })) {
      // drain
    }
  } finally {
    await adapter.dispose();
    rmSync(worktreeRoot, { recursive: true, force: true });
  }
  return state;
}

/** Elicitation stub answering through the real mapper, like `DurableChatService` does. */
function answeringElicitation(
  seen: AcpElicitationRequest[],
  answer: (card: ElicitationCard) => unknown,
): NonNullable<AcpAdapterOptions['onElicitation']> {
  return async (request) => {
    seen.push(request);
    const card = mapElicitationToCard(request.message, request.requestedSchema, request.meta);
    if (!card) return null;
    const value = answer(card);
    if (value === 'dismiss') return { action: 'decline' };
    if (value === 'abort') return { action: 'cancel' };
    return elicitationResponseFor(card, {
      kind: 'answered',
      answer: value,
    }) as AcpElicitationResponse;
  };
}

const resultOf = (reply: unknown) => (reply as { result?: unknown }).result;

describe('AcpAdapter: elicitation capability, standard and harness-native question paths', () => {
  test('advertises clientCapabilities.elicitation = { form: {} } (no url) when a handler is wired', async () => {
    const withHandler = await runAdapter({
      harnessId: 'claude-code',
      requests: [],
      onElicitation: async () => null,
    });
    expect(withHandler.initCaps?.elicitation).toEqual({ form: {} });
    const without = await runAdapter({ harnessId: 'claude-code', requests: [] });
    expect(without.initCaps?.elicitation).toBeUndefined();
  });

  test('elicitation/create form => accept with typed content; unsupported schema => cancel; url => cancel without calling the handler', async () => {
    const seen: AcpElicitationRequest[] = [];
    const state = await runAdapter({
      harnessId: 'claude-code',
      requests: [
        {
          method: 'elicitation/create',
          params: {
            sessionId: 'sess-q',
            toolCallId: 'tool-ask-1',
            mode: 'form',
            message: 'Pick one',
            requestedSchema: {
              type: 'object',
              properties: {
                question_0: {
                  type: 'string',
                  oneOf: [
                    { const: 'a', title: 'A' },
                    { const: 'b', title: 'B' },
                  ],
                },
              },
            },
          },
        },
        {
          method: 'elicitation/create',
          params: {
            sessionId: 'sess-q',
            mode: 'form',
            message: 'Nested',
            requestedSchema: { type: 'object', properties: { x: { type: 'object' } } },
          },
        },
        {
          method: 'elicitation/create',
          params: { sessionId: 'sess-q', mode: 'url', message: 'Login', elicitationId: 'e1' },
        },
      ],
      onElicitation: answeringElicitation(seen, () => ({ choiceId: 'b' })),
    });
    expect(resultOf(state.replies[0])).toEqual({ action: 'accept', content: { question_0: 'b' } });
    expect(resultOf(state.replies[1])).toEqual({ action: 'cancel' });
    expect(resultOf(state.replies[2])).toEqual({ action: 'cancel' });
    expect(seen).toHaveLength(2);
    expect(seen[0]?.toolCallId).toBe('tool-ask-1');
  });

  test('pi (pi-acp): choice-<n> select => Choice; selected optionId; dismiss => cancelled; confirm yes/no => Choice', async () => {
    const select = {
      sessionId: 'sess-q',
      toolCall: {
        toolCallId: 'pi-ui-7',
        title: 'Pick a model',
        kind: 'other',
        rawInput: { method: 'select' },
      },
      options: [
        { optionId: 'choice-0', name: 'Small', kind: 'allow_once' },
        { optionId: 'choice-1', name: 'Large', kind: 'allow_once' },
      ],
    };
    const confirm = {
      sessionId: 'sess-q',
      toolCall: {
        toolCallId: 'pi-ui-8',
        title: 'Proceed?',
        kind: 'other',
        rawInput: { method: 'confirm', message: 'Delete 3 files' },
      },
      options: [
        { optionId: 'yes', name: 'Yes', kind: 'allow_once' },
        { optionId: 'no', name: 'No', kind: 'reject_once' },
      ],
    };
    const seen: AcpElicitationRequest[] = [];
    const cards: ElicitationCard[] = [];
    const answers: unknown[] = [{ choiceId: 'choice-1' }, 'dismiss', { choiceId: 'no' }];
    const state = await runAdapter({
      harnessId: 'pi',
      requests: [
        { method: 'session/request_permission', params: select },
        { method: 'session/request_permission', params: select },
        { method: 'session/request_permission', params: confirm },
      ],
      onElicitation: answeringElicitation(seen, (card) => {
        cards.push(card);
        return answers.shift();
      }),
    });
    expect(cards[0]?.kind).toBe('choice');
    if (cards[0]?.kind === 'choice') {
      expect(cards[0].macro.props.q).toBe('Pick a model');
      expect(cards[0].macro.props.opts.map((o) => [o.id, o.label])).toEqual([
        ['choice-0', 'Small'],
        ['choice-1', 'Large'],
      ]);
    }
    expect(resultOf(state.replies[0])).toEqual({
      outcome: { outcome: 'selected', optionId: 'choice-1' },
    });
    expect(resultOf(state.replies[1])).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(resultOf(state.replies[2])).toEqual({
      outcome: { outcome: 'selected', optionId: 'no' },
    });
    if (cards[2]?.kind === 'choice')
      expect(cards[2].macro.props.q).toBe('Proceed?\n\nDelete 3 files');
  });

  test('negative: real tool permissions and non-gated harnesses keep the approval path / unknown method', async () => {
    const choiceIds = {
      sessionId: 'sess-q',
      toolCall: { toolCallId: 'tc-9', title: 'Pick', kind: 'other' },
      options: [
        { optionId: 'choice-0', name: 'A', kind: 'allow_once' },
        { optionId: 'choice-1', name: 'B', kind: 'allow_once' },
      ],
    };
    const realPermission = {
      sessionId: 'sess-q',
      toolCall: {
        toolCallId: 'tc-run',
        title: 'npm test',
        kind: 'execute',
        rawInput: { method: 'confirm' },
      },
      options: [
        { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    };
    const mixed = {
      ...choiceIds,
      options: [...choiceIds.options, { optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
    };
    const cursorAsk = {
      toolCallId: 'tc-c',
      questions: [{ id: 'q1', prompt: 'Lang?', options: [{ id: 'ts', label: 'TS' }] }],
    };
    const grokAsk = { questions: [{ question: 'Q?', options: [{ label: 'A' }] }] };
    for (const harnessId of ['pi', 'qwen-code', 'cursor-agent', 'grok-build']) {
      const seen: AcpElicitationRequest[] = [];
      const state = await runAdapter({
        harnessId,
        requests: [
          { method: 'session/request_permission', params: realPermission },
          ...(harnessId === 'pi' ? [{ method: 'session/request_permission', params: mixed }] : []),
        ],
        onElicitation: answeringElicitation(seen, () => ({ choiceId: 'x' })),
      });
      expect(seen).toHaveLength(0);
      expect(resultOf(state.replies[0])).toEqual({
        outcome: { outcome: 'selected', optionId: 'allow' },
      });
      if (harnessId === 'pi') {
        expect(resultOf(state.replies[1])).toMatchObject({ outcome: { outcome: 'selected' } });
      }
    }
    // Same choice-<n> ids on a non-pi harness: approval path, no card.
    const seen: AcpElicitationRequest[] = [];
    const other = await runAdapter({
      harnessId: 'opencode',
      requests: [
        { method: 'session/request_permission', params: choiceIds },
        { method: 'cursor/ask_question', params: cursorAsk },
        { method: '_x.ai/ask_user_question', params: grokAsk },
      ],
      onElicitation: answeringElicitation(seen, () => ({ choiceId: 'choice-0' })),
    });
    expect(seen).toHaveLength(0);
    expect(resultOf(other.replies[0])).toEqual({
      outcome: { outcome: 'selected', optionId: 'choice-0' },
    });
    expect((other.replies[1] as { error?: { code?: number } }).error?.code).toBe(-32601);
    expect((other.replies[2] as { error?: { code?: number } }).error?.code).toBe(-32601);
  });

  test('pi negative: choice- ids on a non-pi-ui tool call keep the approval path', async () => {
    const request = {
      sessionId: 'sess-q',
      toolCall: {
        toolCallId: 'tc-perm',
        title: 'Pick',
        kind: 'other',
        rawInput: { method: 'select' },
      },
      options: [
        { optionId: 'choice-0', name: 'A', kind: 'allow_once' },
        { optionId: 'choice-1', name: 'B', kind: 'allow_once' },
      ],
    };
    const seen: AcpElicitationRequest[] = [];
    const state = await runAdapter({
      harnessId: 'pi',
      requests: [{ method: 'session/request_permission', params: request }],
      onElicitation: answeringElicitation(seen, () => ({ choiceId: 'choice-0' })),
    });
    expect(seen).toHaveLength(0);
    expect(resultOf(state.replies[0])).toEqual({
      outcome: { outcome: 'selected', optionId: 'choice-0' },
    });
  });

  test('cursor-agent cursor/ask_question and grok-build ask_user_question / x.ai/mcp/elicit go through the cards', async () => {
    const seen: AcpElicitationRequest[] = [];
    const cursor = await runAdapter({
      harnessId: 'cursor-agent',
      requests: [
        {
          method: 'cursor/ask_question',
          params: {
            toolCallId: 'tc-c',
            title: 'Pick a language',
            questions: [
              {
                id: 'q1',
                prompt: 'Language?',
                options: [
                  { id: 'ts', label: 'TS' },
                  { id: 'rs', label: 'Rust' },
                ],
              },
            ],
          },
        },
      ],
      onElicitation: answeringElicitation(seen, () => ({ choiceId: 'rs' })),
    });
    expect(resultOf(cursor.replies[0])).toEqual({
      outcome: { outcome: 'answered', answers: [{ questionId: 'q1', selectedOptionIds: ['rs'] }] },
    });
    expect(seen[0]?.toolCallId).toBe('tc-c');

    const grok = await runAdapter({
      harnessId: 'grok-build',
      requests: [
        {
          method: '_x.ai/ask_user_question',
          params: {
            questions: [{ question: 'Runtime?', options: [{ label: 'Bun' }, { label: 'Node' }] }],
          },
        },
        {
          method: 'x.ai/mcp/elicit',
          params: {
            message: 'Pick',
            mode: 'form',
            requestedSchema: {
              type: 'object',
              properties: { a: { type: 'string', enum: ['x', 'y'] } },
            },
          },
        },
        {
          method: 'x.ai/ask_user_question',
          params: { questions: [{ question: 'Again?', options: [{ label: 'Yes' }] }] },
        },
      ],
      onElicitation: answeringElicitation([], (card) =>
        card.kind === 'choice'
          ? { choiceId: 'y' }
          : formFields(card)[0]?.label === 'Runtime?'
            ? { values: { f0: 'Node', f1: '' } }
            : 'abort',
      ),
    });
    expect(resultOf(grok.replies[0])).toEqual({
      outcome: 'accepted',
      answers: { 'Runtime?': ['Node'] },
    });
    expect(resultOf(grok.replies[1])).toEqual({ action: 'accept', content: { a: 'y' } });
    expect(resultOf(grok.replies[2])).toEqual({ outcome: 'cancelled' });
  });

  test('qwen-code user_question permission => Submit + answers; abort => Cancel option', async () => {
    const params = {
      sessionId: 'sess-q',
      toolCall: {
        toolCallId: 'tc-qw',
        title: 'Please answer the following question(s):',
        kind: 'think',
        _meta: {
          qwenInteractionKind: 'user_question',
          qwenQuestions: [
            {
              question: 'When?',
              header: 'Timing',
              options: [
                { label: 'Now', description: 'a' },
                { label: 'Later', description: 'b' },
              ],
            },
          ],
        },
      },
      options: [
        { optionId: 'proceed_once', name: 'Submit', kind: 'allow_once' },
        { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
      ],
    };
    const answers: unknown[] = [{ values: { f0: 'Now', f1: '' } }, 'abort'];
    const state = await runAdapter({
      harnessId: 'qwen-code',
      requests: [
        { method: 'session/request_permission', params },
        { method: 'session/request_permission', params },
      ],
      onElicitation: answeringElicitation([], () => answers.shift()),
    });
    expect(resultOf(state.replies[0])).toEqual({
      outcome: { outcome: 'selected', optionId: 'proceed_once' },
      answers: { '0': 'Now' },
    });
    expect(resultOf(state.replies[1])).toEqual({
      outcome: { outcome: 'selected', optionId: 'cancel' },
    });
  });
});

// ------------------------------------------------------------ 4. MCP bridge tools (handler)

describe('usagii-subagents MCP bridge: GenUI tools', () => {
  const spawnTransport = async () => ({ ok: true, status: 'completed' as const, summary: 'ok' });

  async function listNames(tools?: readonly BridgeToolName[]) {
    const handle = createMcpSpawnBridgeHandler(spawnTransport, tools ? { tools } : undefined);
    const res = JSON.parse(
      (await handle(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }))) ?? '{}',
    ) as { result: { tools: Array<{ name: string; inputSchema: unknown }> } };
    return res.result.tools;
  }

  test('tools/list respects the subagent / GenUI flags and reuses the catalog schemas', async () => {
    expect((await listNames()).map((t) => t.name)).toEqual(['spawn_subagent']);
    const genUi = await listNames(['ask_user_choice', 'request_user_form', 'render_diagram']);
    expect(genUi.map((t) => t.name)).toEqual([
      'ask_user_choice',
      'request_user_form',
      'render_diagram',
    ]);
    for (const [i, tool] of genUi.entries()) {
      expect(tool.inputSchema).toEqual(GENUI_SEMANTIC_TOOLS[i]?.function.parameters);
      // Same frozen object, never a copy, on both the MCP and the catalog side.
      expect(buildGenUiMcpTools()[i]?.inputSchema).toBe(
        GENUI_SEMANTIC_TOOLS[i]?.function.parameters,
      );
      expect(compileGenUiCatalogBundle('guided-tools', 'auto').tools[i]).toBe(
        GENUI_SEMANTIC_TOOLS[i],
      );
    }
    expect((await listNames(['render_diagram', 'spawn_subagent'])).map((t) => t.name)).toEqual([
      'spawn_subagent',
      'render_diagram',
    ]);
    expect(await listNames([])).toEqual([]);
    expect(parseBridgeTools(undefined)).toEqual(['spawn_subagent']);
    expect(parseBridgeTools('render_diagram,exec_shell,ask_user_choice')).toEqual([
      'ask_user_choice',
      'render_diagram',
    ]);
    // A GenUI-only bridge rejects spawn_subagent.
    const handle = createMcpSpawnBridgeHandler(spawnTransport, { tools: ['render_diagram'] });
    const spawn = JSON.parse(
      (await handle(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'spawn_subagent', arguments: { profileId: 'explore', task: 't' } },
        }),
      )) ?? '{}',
    ) as { error?: { code: number } };
    expect(spawn.error?.code).toBe(-32601);
  });

  test('blocking call sends notifications/progress with the progressToken; notifications/cancelled aborts and suppresses the response', async () => {
    const notified: string[] = [];
    let seenSignal: AbortSignal | undefined;
    const handle = createMcpSpawnBridgeHandler(spawnTransport, {
      tools: ['ask_user_choice'],
      progressIntervalMs: 10,
      notify: (line) => notified.push(line),
      genUiTransport: (_req, signal) =>
        new Promise<GenUiBridgeReply>((resolve) => {
          seenSignal = signal;
          signal.addEventListener('abort', () =>
            resolve({ ok: false, status: 'cancelled', errorCode: 'client_cancelled' }),
          );
        }),
    });
    const call = handle(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 'call-1',
        method: 'tools/call',
        params: {
          name: 'ask_user_choice',
          arguments: { q: 'Pick', opts: [{ id: 'a', label: 'A' }] },
          _meta: { progressToken: 'pt-1' },
        },
      }),
    );
    await waitFor(() => (notified.length >= 2 ? true : undefined));
    const progress = notified.map(
      (l) =>
        JSON.parse(l) as { method: string; params: { progressToken: string; progress: number } },
    );
    expect(progress[0]?.method).toBe('notifications/progress');
    expect(progress[0]?.params.progressToken).toBe('pt-1');
    expect((progress[1]?.params.progress ?? 0) > (progress[0]?.params.progress ?? 0)).toBe(true);
    expect(
      await handle(
        JSON.stringify({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: 'call-1' },
        }),
      ),
    ).toBeNull();
    expect(await call).toBeNull();
    expect(seenSignal?.aborted).toBe(true);
    const settled = notified.length;
    await Bun.sleep(30);
    expect(notified.length).toBe(settled); // progress stops once the call settles
  });

  test('render_diagram resolves immediately; results map answered / cancelled without fabrication', async () => {
    const replies: Record<string, GenUiBridgeReply> = {
      render_diagram: { ok: true, status: 'rendered' },
      ask_user_choice: { ok: false, status: 'cancelled', errorCode: 'turn_aborted' },
      request_user_form: { ok: true, status: 'answered', answer: { values: { port: 1 } } },
    };
    const handle = createMcpSpawnBridgeHandler(spawnTransport, {
      tools: ['ask_user_choice', 'request_user_form', 'render_diagram'],
      genUiTransport: async (req) => replies[req.tool] as GenUiBridgeReply,
    });
    const call = async (name: string) =>
      JSON.parse(
        (await handle(
          JSON.stringify({
            jsonrpc: '2.0',
            id: name,
            method: 'tools/call',
            params: { name, arguments: {} },
          }),
        )) ?? '{}',
      ) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect((await call('render_diagram')).result).toMatchObject({
      isError: false,
      content: [{ text: '{"rendered":true}' }],
    });
    const cancelled = (await call('ask_user_choice')).result;
    expect(cancelled.isError).toBe(true);
    expect(JSON.parse(cancelled.content[0]?.text ?? '{}')).toEqual({
      cancelled: true,
      reason: 'turn_aborted',
    });
    expect((await call('request_user_form')).result).toMatchObject({
      isError: false,
      content: [{ text: '{"values":{"port":1}}' }],
    });
  });

  test('gate: bridge injected for subagents OR GenUI tools; token scoped to the listed tools', () => {
    let minted = 0;
    const mintToken = () => {
      minted += 1;
      return 't'.repeat(64);
    };
    const base: AcpMcpServerEntry[] = [];
    const none = buildTurnMcpServersWithSubagentBridge({
      enabled: false,
      genUiTools: [],
      pipeName: 'p',
      distro: undefined,
      base,
      maxParallel: 2,
      mintToken,
    });
    expect(none.token).toBeUndefined();
    expect(minted).toBe(0);
    const genUiOnly = buildTurnMcpServersWithSubagentBridge({
      enabled: false,
      genUiTools: ['ask_user_choice', 'request_user_form', 'render_diagram'],
      pipeName: 'p',
      distro: undefined,
      base,
      maxParallel: 2,
      mintToken,
    });
    expect(genUiOnly.tools).toEqual(['ask_user_choice', 'request_user_form', 'render_diagram']);
    expect(genUiOnly.servers[0]?.env?.[SUBAGENT_BRIDGE_TOOLS_ENV]).toBe(
      'ask_user_choice,request_user_form,render_diagram',
    );
    const both = buildTurnMcpServersWithSubagentBridge({
      enabled: true,
      genUiTools: ['render_diagram'],
      pipeName: 'p',
      distro: undefined,
      base,
      maxParallel: 2,
      mintToken,
    });
    expect(both.tools).toEqual(['spawn_subagent', 'render_diagram']);
    const wsl = buildTurnMcpServersWithSubagentBridge({
      enabled: true,
      genUiTools: ['render_diagram'],
      pipeName: 'p',
      distro: 'Ubuntu',
      base,
      maxParallel: 2,
      mintToken,
    });
    const noPipe = buildTurnMcpServersWithSubagentBridge({
      enabled: true,
      genUiTools: ['render_diagram'],
      pipeName: undefined,
      distro: undefined,
      base,
      maxParallel: 2,
      mintToken,
    });
    expect(wsl.token).toBeUndefined();
    expect(noPipe.token).toBeUndefined();
    // Legacy callers (no tools) keep the exact pre-GenUI env.
    expect(
      buildSpawnBridgeMcpEntry({ pipeName: 'p', token: 't', standalone: true, execPath: 'x' }).env,
    ).toEqual({
      [SUBAGENT_BRIDGE_PIPE_ENV]: 'p',
      [SUBAGENT_BRIDGE_TOKEN_ENV]: 't',
    });
  });
});

describe('GenUiToolBridge: already-aborted signal', () => {
  test('emits no patch and returns { aborted: true } for Choice, Form and Diagram', async () => {
    const patches: unknown[] = [];
    const bridge = new GenUiToolBridge({
      coordinator: new GenUiInteractionCoordinator(),
      onPatch: (patch) => patches.push(patch),
    });
    const controller = new AbortController();
    controller.abort();
    const calls = [
      ['ask_user_choice', '{"q":"Pick","opts":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}'],
      ['request_user_form', '{"title":"T","fields":[{"name":"n","label":"N","type":"text"}]}'],
      ['render_diagram', '{"kind":"flowchart","code":"A-->B"}'],
    ] as const;
    for (const [toolName, rawArguments] of calls) {
      const result = await bridge.executeToolCall({
        threadId: randomUUID(),
        turnId: randomUUID(),
        callId: `call-${toolName}`,
        toolName,
        rawArguments,
        signal: controller.signal,
      });
      expect(result).toEqual({ aborted: true });
    }
    expect(patches).toHaveLength(0);
  });
});

// ------------------------------------------------------------------------ 5. tier routing

describe('GenUI tier routing for ACP turns', () => {
  const guided = { providerId: 'acp', modelId: 'deepseek/deepseek-v3', route: 'acp' as const };

  test('guided-tools + mcpTools + pipe => semantic tools via MCP', () => {
    const r = resolveTurnGenUiRouting({
      ...guided,
      harnessMcpTools: true,
      harnessBlockingMcpTools: true,
      bridgeAvailable: true,
    });
    expect(r.bundle.effectiveTier).toBe('guided-tools');
    expect(r.bundle.degradedReason).toBeUndefined();
    expect(r.bundle.tools).toHaveLength(3);
    expect(r.bridgeTools).toEqual(['ask_user_choice', 'request_user_form', 'render_diagram']);
    expect(r.bundle.systemBlock).toContain('MCP prefix');
  });

  test('no pipe or mcpTools false => frontier-spec with acp_guided_tools_unbridged, no tools', () => {
    for (const flags of [
      { harnessMcpTools: true, harnessBlockingMcpTools: true, bridgeAvailable: false },
      { harnessMcpTools: false, harnessBlockingMcpTools: false, bridgeAvailable: true },
    ]) {
      const r = resolveTurnGenUiRouting({ ...guided, ...flags });
      expect(r.bundle.effectiveTier).toBe('frontier-spec');
      expect(r.bundle.degradedReason).toBe('acp_guided_tools_unbridged');
      expect(r.bundle.tools).toEqual([]);
      expect(r.bridgeTools).toEqual([]);
    }
  });

  test('short harness MCP timeout => degraded, but render_diagram is still offered', () => {
    const r = resolveTurnGenUiRouting({
      ...guided,
      harnessMcpTools: true,
      harnessBlockingMcpTools: false,
      bridgeAvailable: true,
    });
    expect(r.bundle.effectiveTier).toBe('frontier-spec');
    expect(r.bundle.degradedReason).toBe('acp_guided_tools_unbridged');
    expect(r.bridgeTools).toEqual(['render_diagram']);
  });

  test('frontier models and text-only get no GenUI MCP tools', () => {
    const frontier = resolveTurnGenUiRouting({
      providerId: 'acp',
      modelId: 'claude-sonnet-4-5',
      route: 'acp',
      harnessMcpTools: true,
      harnessBlockingMcpTools: true,
      bridgeAvailable: true,
    });
    expect(frontier.bundle.effectiveTier).toBe('frontier-spec');
    expect(frontier.bridgeTools).toEqual([]);
    const textOnly = resolveTurnGenUiRouting({
      ...guided,
      renderMode: 'text-only',
      harnessMcpTools: true,
      harnessBlockingMcpTools: true,
      bridgeAvailable: true,
    });
    expect(textOnly.bundle.effectiveTier).toBe('markdown-only');
    expect(textOnly.bridgeTools).toEqual([]);
  });

  test('manifest hints: data only (mcpTools default true, timeout threshold 600000)', () => {
    expect(harnessSupportsMcpTools(manifestOf('claude-code'))).toBe(true);
    expect(harnessSupportsMcpTools(manifestOf('pi'))).toBe(false);
    expect(harnessAllowsBlockingMcpTools(manifestOf('claude-code'))).toBe(true);
    expect(harnessAllowsBlockingMcpTools(manifestOf('gemini-cli'))).toBe(true);
    for (const id of ['codex', 'goose', 'hermes', 'grok-build', 'pi']) {
      expect(harnessAllowsBlockingMcpTools(manifestOf(id))).toBe(false);
    }
  });
});

// ------------------------------------------------- 6. DurableChatService end to end (pipe)

type TurnScript = (ctx: {
  readonly mcpServers?: readonly AcpMcpServerEntry[];
  readonly onElicitation?: AcpAdapterOptions['onElicitation'];
}) => AsyncGenerator<AdapterEvent>;

interface McpLine {
  readonly id?: unknown;
  readonly method?: string;
  readonly result?: { isError: boolean; content: Array<{ text: string }> };
  readonly error?: unknown;
}

function startMcpClient(entry: AcpMcpServerEntry) {
  const env = entry.env ?? {};
  const input = new PassThrough();
  const output = new PassThrough();
  const lines: McpLine[] = [];
  let buf = '';
  output.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8');
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) lines.push(JSON.parse(line) as McpLine);
    }
  });
  const run = runMcpSpawnBridge({
    input,
    output,
    pipeName: env[SUBAGENT_BRIDGE_PIPE_ENV],
    token: env[SUBAGENT_BRIDGE_TOKEN_ENV],
    tools: parseBridgeTools(env[SUBAGENT_BRIDGE_TOOLS_ENV]),
  });
  const write = (msg: Record<string, unknown>) =>
    input.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);
  return {
    lines,
    write,
    request: async (id: number, method: string, params?: unknown): Promise<McpLine> => {
      write({ id, method, ...(params !== undefined ? { params } : {}) });
      return waitFor(() => lines.find((l) => l.id === id), 8_000);
    },
    end: async () => {
      input.end();
      await run;
    },
  };
}

function findPatch(frames: Message[], turnId: string, macroType: string) {
  return frames.find(
    (m): m is Extract<Message, { type: 'ui_spec_patch' }> =>
      m.type === 'ui_spec_patch' &&
      m.payload.turnId === turnId &&
      m.payload.patches.some(
        (p) =>
          p.op === 'add' &&
          p.path === '/elements/main' &&
          (p.value as { type?: string }).type === macroType,
      ),
  );
}

describe('DurableChatService + EnginePipeServer: GenUI over the MCP bridge and ACP elicitations', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });

  async function setup(options?: { readonly envOverride?: boolean }) {
    const dir = mkdtempSync(join(tmpdir(), 'usagii-genui-bridge-'));
    cleanups.push(() => {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    });
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.sqlite'));
    cleanups.push(() => worker.close());
    const pipeName =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\usagii-genui-bridge-${randomUUID()}`
        : join(dir, 'engine.sock');
    const registry = new HarnessRegistry();
    const cert = {
      state: 'available' as const,
      blocker: null,
      verifiedVersion: '2.0.0',
      capabilityTestDate: '2026-12-06',
    };
    registry.setCertification('claude-code', cert, 'C:\\Tools\\claude.exe');
    registry.setCertification('codex', cert, 'C:\\Tools\\codex.exe');
    let script: TurnScript = async function* () {
      yield { kind: 'text', text: 'ok', tokenIndex: 0 };
    };
    const launches: Array<{ readonly mcpServers?: readonly AcpMcpServerEntry[] }> = [];
    const chat = new DurableChatService({
      worker,
      blobStore: new DiskBlobStore(join(dir, 'blobs')),
      principalId: 'principal-genui-bridge',
      profileId: 'profile-genui-bridge',
      flushIntervalMs: 20,
      registry,
      defaultWorktreeRoot: dir,
      subagentBridgePipeName: pipeName,
      subagentBridgeEnvOverride: options?.envOverride ?? false,
      acpAdapterFactory: (input) => {
        launches.push({ ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}) });
        const ctx = {
          ...(input.mcpServers ? { mcpServers: input.mcpServers } : {}),
          ...(input.onElicitation ? { onElicitation: input.onElicitation } : {}),
        };
        const turnScript = script;
        const adapter: AdapterContract = {
          async probe() {
            return {
              routeKind: 'officialBinary',
              observableTurnEnd: true,
              toolIntents: true,
              enforceableReadOnly: true,
              modelSelection: true,
              systemPrefixControl: true,
              images: false,
              usage: false,
              nativeApprovals: true,
            };
          },
          start: () => turnScript(ctx),
          async requestStop() {
            return { stopped: true, reason: 'requested' };
          },
          async settle() {
            return {
              outcome: 'completed',
              observedEffects: [],
              usage: { inputTokens: 0, outputTokens: 0, provenance: 'unavailable' },
            };
          },
        };
        return adapter;
      },
    } as DurableChatOptions);
    const server = new EnginePipeServer({ pipeName, chat });
    await server.listen();
    cleanups.push(() => server.close());
    // Subagents are on by default for never-saved settings; these tests exercise GenUI routing with
    // subagents off unless `envOverride` forces them on, so save an explicit off.
    await chat.handleCommand(
      cmd('subagents.settings.set', {
        settings: { ...DEFAULT_SUBAGENT_ORCHESTRATION_SETTINGS, enableSubagents: false },
      }),
    );
    const frames: Message[] = [];
    chat.subscribeGenUi((m) => frames.push(m));
    const created = await chat.handleCommand(cmd('thread.create', { title: 'GenUI bridge' }));
    if (created.type !== 'thread.accepted') throw new Error('thread');
    const threadId = created.payload.threadId;
    const internals = chat as unknown as { activeTurns: Map<string, unknown> };
    return {
      chat,
      frames,
      launches,
      threadId,
      setScript: (next: TurnScript) => {
        script = next;
      },
      send: async (modelId: string, harnessId = 'claude-code') => {
        const res = await chat.handleCommand(
          cmd('thread.send', {
            threadId,
            prompt: 'ask me',
            presetId: 'builder',
            route: 'acp',
            harnessId,
            modelId,
          }),
        );
        if (res.type !== 'thread.accepted' || !res.payload.turnId) {
          throw new Error(`send failed: ${JSON.stringify(res.payload)}`);
        }
        return res.payload.turnId;
      },
      submit: (turnId: string, blockId: string, value: unknown) =>
        chat.handleCommand(
          cmd('ui_interaction_submit', {
            threadId,
            turnId,
            blockId,
            actionId: `act-${randomUUID().slice(0, 8)}`,
            interaction: { kind: 'submit', value },
          } as never),
        ),
      idle: () => waitFor(() => (internals.activeTurns.size === 0 ? true : undefined), 8_000),
    };
  }

  const bridgeOf = (servers?: readonly AcpMcpServerEntry[]) => {
    const entry = servers?.find((s) => s.name === SUBAGENT_BRIDGE_SERVER_NAME);
    if (!entry) throw new Error('missing usagii-subagents bridge entry');
    return entry;
  };

  test('ask_user_choice / request_user_form round trip; render_diagram returns immediately', async () => {
    const t = await setup();
    const results: Record<string, McpLine> = {};
    t.setScript(async function* ({ mcpServers }) {
      const client = startMcpClient(bridgeOf(mcpServers));
      results.list = await client.request(1, 'tools/list');
      results.diagram = await client.request(2, 'tools/call', {
        name: 'render_diagram',
        arguments: { kind: 'flowchart', code: 'graph TD; A-->B' },
      });
      results.choice = await client.request(3, 'tools/call', {
        name: 'ask_user_choice',
        arguments: {
          q: 'Pick one',
          opts: [
            { id: 'a', label: 'Alpha' },
            { id: 'b', label: 'Beta' },
          ],
        },
      });
      results.form = await client.request(4, 'tools/call', {
        name: 'request_user_form',
        arguments: {
          title: 'Config',
          fields: [
            { name: 'port', label: 'Port', type: 'number' },
            { name: 'tls', label: 'TLS', type: 'boolean' },
          ],
        },
      });
      await client.end();
      yield { kind: 'text', text: 'done', tokenIndex: 0 };
    });
    const turnId = await t.send('deepseek/deepseek-v3');
    const choice = await waitFor(() => findPatch(t.frames, turnId, 'Choice'));
    expect(findPatch(t.frames, turnId, 'Diagram')).toBeDefined();
    const ack = await t.submit(turnId, choice.payload.blockId, { choiceId: 'b' });
    expect(ack).toMatchObject({ type: 'ui_action_result', payload: { status: 'ok' } });
    const form = await waitFor(() => findPatch(t.frames, turnId, 'Form'));
    await t.submit(turnId, form.payload.blockId, { port: 8080, tls: true });
    await t.idle();

    expect(t.chat.getTurnGenUiMetadata(turnId)).toEqual({ effectiveTier: 'guided-tools' });
    expect(bridgeOf(t.launches.at(-1)?.mcpServers).env?.[SUBAGENT_BRIDGE_TOOLS_ENV]).toBe(
      'ask_user_choice,request_user_form,render_diagram',
    );
    const list = results.list as unknown as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((x) => x.name)).toEqual([
      'ask_user_choice',
      'request_user_form',
      'render_diagram',
    ]);
    expect(results.diagram?.result).toMatchObject({
      isError: false,
      content: [{ text: '{"rendered":true}' }],
    });
    expect(JSON.parse(results.choice?.result?.content[0]?.text ?? '{}')).toEqual({
      choiceId: 'b',
      label: 'Beta',
    });
    expect(JSON.parse(results.form?.result?.content[0]?.text ?? '{}')).toEqual({
      values: { port: 8080, tls: true },
    });
  });

  test('turn abort cancels the pending card within 250ms and returns a cancelled tool result', async () => {
    const t = await setup();
    let result: McpLine | undefined;
    let settledAt = 0;
    t.setScript(async function* ({ mcpServers }) {
      const client = startMcpClient(bridgeOf(mcpServers));
      result = await client.request(1, 'tools/call', {
        name: 'ask_user_choice',
        arguments: { q: 'Wait', opts: [{ id: 'a', label: 'A' }] },
      });
      settledAt = Date.now();
      await client.end();
      yield { kind: 'text', text: 'stopped', tokenIndex: 0 };
    });
    const turnId = await t.send('deepseek/deepseek-v3');
    const choice = await waitFor(() => findPatch(t.frames, turnId, 'Choice'));
    const stoppedAt = Date.now();
    await t.chat.handleCommand(cmd('turn.stop', { threadId: t.threadId, turnId }));
    await t.idle();
    expect(result?.result?.isError).toBe(true);
    expect(JSON.parse(result?.result?.content[0]?.text ?? '{}')).toEqual({
      cancelled: true,
      reason: 'turn_aborted',
    });
    expect(settledAt - stoppedAt).toBeLessThan(250);
    const late = await t.submit(turnId, choice.payload.blockId, { choiceId: 'a' });
    expect(late).toMatchObject({ payload: { status: 'rejected', code: 'stale_action' } });
  });

  test('MCP notifications/cancelled drops the engine call and cancels the card (no fabricated answer)', async () => {
    const t = await setup();
    const cancelSent = new Deferred();
    const checked = new Deferred();
    let lines: McpLine[] = [];
    let diagram: McpLine | undefined;
    t.setScript(async function* ({ mcpServers }) {
      const client = startMcpClient(bridgeOf(mcpServers));
      lines = client.lines;
      client.write({
        id: 7,
        method: 'tools/call',
        params: {
          name: 'ask_user_choice',
          arguments: { q: 'Slow', opts: [{ id: 'a', label: 'A' }] },
        },
      });
      await waitFor(() => (t.frames.some((m) => m.type === 'ui_spec_patch') ? true : undefined));
      client.write({
        method: 'notifications/cancelled',
        params: { requestId: 7, reason: 'timeout' },
      });
      await Bun.sleep(150);
      cancelSent.resolve();
      await checked.promise;
      diagram = await client.request(8, 'tools/call', {
        name: 'render_diagram',
        arguments: { kind: 'sequence', code: 'sequenceDiagram\nA->>B: hi' },
      });
      await client.end();
      yield { kind: 'text', text: 'ok', tokenIndex: 0 };
    });
    const turnId = await t.send('deepseek/deepseek-v3');
    await cancelSent.promise;
    const choice = findPatch(t.frames, turnId, 'Choice');
    if (!choice) throw new Error('no choice patch');
    // The turn is still running, yet the card is already settled by the cancellation.
    const late = await t.submit(turnId, choice.payload.blockId, { choiceId: 'a' });
    expect(late).toMatchObject({ payload: { status: 'rejected', code: 'stale_action' } });
    checked.resolve();
    await t.idle();
    expect(lines.some((l) => l.id === 7)).toBe(false);
    expect(diagram?.result?.isError).toBe(false);
  });

  test('ACP form elicitation => premade card; schema-invalid submit stays open; accept typed; abort => cancel', async () => {
    const t = await setup();
    const responses: Array<AcpElicitationResponse | null> = [];
    const droid = {
      type: 'object',
      properties: {
        question_1: {
          type: 'string',
          title: 'Mode',
          oneOf: [
            { const: 'option_1', title: 'Fast' },
            { const: 'other', title: 'Other' },
          ],
        },
        question_1_other: { type: 'string', title: 'Other' },
      },
      required: ['question_1'],
    };
    const hermes = {
      type: 'object',
      properties: { answer: { type: 'string', enum: ['yes', 'no'] } },
      required: ['answer'],
    };
    t.setScript(async function* ({ onElicitation }) {
      if (!onElicitation) throw new Error('no elicitation handler wired');
      const signal = new AbortController().signal;
      responses.push(
        await onElicitation(
          { sessionId: 's', message: 'Droid asks', mode: 'form', requestedSchema: droid },
          signal,
        ),
      );
      responses.push(
        await onElicitation(
          { sessionId: 's', message: 'Continue?', mode: 'form', requestedSchema: hermes },
          signal,
        ),
      );
      yield { kind: 'text', text: 'ok', tokenIndex: 0 };
    });
    const turnId = await t.send('claude-sonnet-4-5');
    const form = await waitFor(() => findPatch(t.frames, turnId, 'Form'));
    expect(form.payload.blockId.startsWith('elicit-')).toBe(true);
    const invalid = await t.submit(turnId, form.payload.blockId, { f0: 'Other', f1: '' });
    expect(invalid).toMatchObject({ payload: { status: 'rejected', code: 'invalid_value' } });
    const ok = await t.submit(turnId, form.payload.blockId, { f0: 'Other', f1: 'Custom' });
    expect(ok).toMatchObject({ payload: { status: 'ok' } });
    await waitFor(() => findPatch(t.frames, turnId, 'Choice'));
    await t.chat.handleCommand(cmd('turn.stop', { threadId: t.threadId, turnId }));
    await t.idle();
    expect(responses).toEqual([
      { action: 'accept', content: { question_1: 'other', question_1_other: 'Custom' } },
      { action: 'cancel' },
    ]);
  });

  test('tool listing: subagents flag and GenUI routing decide the bridge and its tools', async () => {
    const off = await setup();
    await off.send('claude-sonnet-4-5');
    await off.idle();
    expect(
      off.launches.at(-1)?.mcpServers?.some((s) => s.name === SUBAGENT_BRIDGE_SERVER_NAME) ?? false,
    ).toBe(false);

    const codexTurn = await off.send('deepseek/deepseek-v3', 'codex');
    await off.idle();
    expect(off.chat.getTurnGenUiMetadata(codexTurn)).toEqual({
      effectiveTier: 'frontier-spec',
      degradedReason: 'acp_guided_tools_unbridged',
    });
    expect(bridgeOf(off.launches.at(-1)?.mcpServers).env?.[SUBAGENT_BRIDGE_TOOLS_ENV]).toBe(
      'render_diagram',
    );

    const on = await setup({ envOverride: true });
    await on.send('claude-sonnet-4-5');
    await on.idle();
    expect(bridgeOf(on.launches.at(-1)?.mcpServers).env?.[SUBAGENT_BRIDGE_TOOLS_ENV]).toBe(
      'spawn_subagent',
    );
    await on.send('deepseek/deepseek-v3');
    await on.idle();
    expect(bridgeOf(on.launches.at(-1)?.mcpServers).env?.[SUBAGENT_BRIDGE_TOOLS_ENV]).toBe(
      'spawn_subagent,ask_user_choice,request_user_form,render_diagram',
    );
  });
});
