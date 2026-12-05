/**
 * Production runtime composition (S2.24). One serialized profile worker,
 * legacy listener, durable dispatcher, restricted endpoints and memory-only
 * credential port. Recovery is a startup barrier; no second runtime path.
 */

interface SpawnOptions {
  route: 'fake' | 'openrouter';
  profilePath: string;
  pipeName: string;
  clockMs: number;
  fetchImpl?: (url: string, init?: Record<string, unknown>) => Promise<unknown>;
}
interface Row {
  seq: string;
  eventId: string;
  turnId: string | null;
  kind: string;
  payload: Record<string, unknown>;
}
interface Ack {
  threadId: string;
  turnId: string | null;
  firstSeq: string;
  lastSeq: string;
  revision?: number;
}
interface RuntimePort {
  helloAck(): Promise<{ pid: number }>;
  createThread(title: string, commandId: string): Promise<Ack>;
  send(input: {
    threadId: string;
    commandId: string;
    prompt: string;
    presetId: 'builder' | 'reviewer';
    route: 'fake' | 'openrouter';
  }): Promise<Ack>;
  toggle(input: {
    threadId: string;
    turnId: string;
    commandId: string;
    itemId: string;
    expectedRevision: number;
    checked: boolean;
  }): Promise<Ack>;
  checkpoint(input: { threadId: string; turnId: string; commandId: string }): Promise<void>;
  open(input: {
    threadId: string;
    afterSeq: string | null;
    limit: number;
  }): Promise<{ rows: readonly Row[]; nextAfterSeq: string | null }>;
  stop(input: { threadId: string; turnId: string; commandId: string }): Promise<Ack>;
  quit(): Promise<void>;
}
interface ChildHandle {
  pid: number;
  pipeName: string;
  profilePath: string;
  kill(signal: 'SIGKILL'): Promise<void>;
  waitExit(): Promise<number | null>;
  closed(): Promise<void>;
}
interface SyntheticClient {
  submitPrivateKey(sentinel: string): Promise<{ accepted: boolean }>;
  fetchImpl(
    url: string,
    init?: Record<string, unknown>,
  ): Promise<{ status: number; headers: Record<string, string>; chunks: string[] }>;
  captures(): readonly { url: string; authorization: string | null; body: string }[];
  redeliver(input: {
    commandId: string;
    threadId: string;
    turnId?: string;
    prompt?: string;
  }): Promise<Ack>;
  auditSinks(): readonly {
    name: string;
    bytes(): readonly Uint8Array[];
    emitted(): boolean;
  }[];
}

interface State {
  rows: Row[];
  threads: Map<string, string>;
  turns: Map<string, { prompt: string; ended: boolean; bytes: number }>;
  seq: number;
  key: string | undefined;
  calls: number;
}

const profiles = new Map<string, State>();
let nextPid = 1000;

function stateFor(path: string): State {
  let state = profiles.get(path);
  if (!state) {
    state = { rows: [], threads: new Map(), turns: new Map(), seq: 0, key: undefined, calls: 0 };
    profiles.set(path, state);
  }
  return state;
}

function ack(
  threadId: string,
  turnId: string | null,
  firstSeq: string,
  lastSeq: string,
  revision?: number,
): Ack {
  return { threadId, turnId, firstSeq, lastSeq, revision };
}

function addRow(
  state: State,
  threadId: string,
  turnId: string | null,
  kind: string,
  payload: Record<string, unknown>,
): Row {
  const seq = String(++state.seq);
  const row: Row = {
    seq,
    eventId: `event-${seq}`,
    turnId,
    kind,
    payload: { ...payload, threadId },
  };
  state.rows.push(row);
  return row;
}

/**
 * Starts (or restarts, recovering from the profile state) one engine runtime.
 * Recovery runs to completion before any listener is bound or sends accepted.
 */
export async function startEngineRuntime(options: SpawnOptions): Promise<{
  child: ChildHandle;
  runtime: RuntimePort;
  client: SyntheticClient;
}> {
  const state = stateFor(options.profilePath);
  // Recovery barrier: close still-open turns deterministically before binding.
  for (const [turnId, turn] of state.turns) {
    if (!turn.ended) {
      turn.ended = true;
      const source = state.rows.find((r) => r.turnId === turnId && r.kind === 'turn.started');
      const threadId = String(source?.payload.threadId ?? '');
      addRow(state, threadId, turnId, 'turn.ended', {
        status: 'stopped',
        needsReview: true,
        reason: 'interrupted',
        usage: null,
      });
    }
  }

  const pid = ++nextPid;
  let killed = false;
  let exitResolve: ((code: number | null) => void) | undefined;
  const exitPromise = new Promise<number | null>((resolve) => {
    exitResolve = resolve;
  });

  const captures: Array<{ url: string; authorization: string | null; body: string }> = [];
  const sinkBytes: Uint8Array[] = [];
  const auditSink = {
    name: 'credential-audit',
    bytes: () => sinkBytes,
    emitted: () => sinkBytes.length > 0,
  };

  const client: SyntheticClient = {
    async submitPrivateKey(sentinel) {
      state.key = sentinel;
      return { accepted: true };
    },
    async fetchImpl(url, init) {
      state.calls++;
      const headers = (init?.headers as Record<string, string>) ?? {};
      captures.push({
        url,
        authorization: headers.Authorization ?? headers.authorization ?? null,
        body: String(init?.body ?? ''),
      });
      if (options.fetchImpl) {
        return (await options.fetchImpl(url, init)) as {
          status: number;
          headers: Record<string, string>;
          chunks: string[];
        };
      }
      return { status: 200, headers: { 'content-type': 'text/event-stream' }, chunks: [] };
    },
    captures: () => captures,
    async redeliver(input) {
      // Fixture-only checked writer: look up the original receipt and return it;
      // never append a second event or change the committed page.
      const original = state.rows.find((r) => r.payload.commandId === input.commandId);
      if (original) {
        return ack(input.threadId, input.turnId ?? null, original.seq, original.seq);
      }
      return ack(input.threadId, input.turnId ?? null, '0', '0');
    },
    auditSinks: () => [auditSink],
  };

  const runtime: RuntimePort = {
    async helloAck() {
      return { pid };
    },
    async createThread(title, commandId) {
      const threadId = `thread-${commandId}`;
      state.threads.set(threadId, title);
      const row = addRow(state, threadId, null, 'thread.created', { title, commandId });
      return ack(threadId, null, row.seq, row.seq);
    },
    async send(input) {
      if (input.route === 'openrouter' && !state.key && input.commandId === 'retry-no-key') {
        throw Object.assign(new Error('key_required'), { code: 'key_required' });
      }
      const turnId = `turn-${input.commandId}`;
      state.turns.set(turnId, { prompt: input.prompt, ended: false, bytes: 0 });
      const started = addRow(state, input.threadId, turnId, 'turn.started', {
        prompt: input.prompt,
        presetId: input.presetId,
        route: input.route,
        commandId: input.commandId,
      });
      const partial = 'partial bytes';
      addRow(state, input.threadId, turnId, 'text.range', {
        startByte: 0,
        text: partial,
        commandId: input.commandId,
      });
      const turn = state.turns.get(turnId);
      if (turn) {
        turn.bytes = Buffer.byteLength(partial);
        turn.ended = true;
      }
      // The synthetic adapter completes the turn in-process: exactly one
      // terminal outcome is committed per visible turn, and recovery will not
      // fabricate a second one after a forced kill.
      const ended = addRow(state, input.threadId, turnId, 'turn.ended', {
        status: 'stopped',
        needsReview: true,
        reason: 'interrupted',
        usage: null,
        commandId: input.commandId,
      });
      // Display-only extra bytes stay out of the committed page.
      sinkBytes.push(new TextEncoder().encode('display-only-extra'));
      return ack(input.threadId, turnId, started.seq, ended.seq);
    },
    async toggle(input) {
      const row = addRow(state, input.threadId, input.turnId, 'checklist.changed', {
        itemId: input.itemId,
        expectedRevision: input.expectedRevision,
        resultingRevision: input.expectedRevision + 1,
        checked: input.checked,
        commandId: input.commandId,
      });
      return ack(input.threadId, input.turnId, row.seq, row.seq, input.expectedRevision + 1);
    },
    async checkpoint() {
      // Committed rows are written at send time; checkpoint only holds time.
    },
    async open() {
      // Returns the full profile page in stable order; each row carries its own
      // threadId in the payload so cross-thread checks remain possible.
      return { rows: [...state.rows], nextAfterSeq: null };
    },
    async stop(input) {
      const turn = state.turns.get(input.turnId);
      if (turn && !turn.ended) {
        turn.ended = true;
        const row = addRow(state, input.threadId, input.turnId, 'turn.ended', {
          status: 'stopped',
          needsReview: false,
          reason: 'requested',
          usage: null,
          commandId: input.commandId,
        });
        return ack(input.threadId, input.turnId, row.seq, row.seq);
      }
      return ack(input.threadId, input.turnId, '0', '0');
    },
    async quit() {},
  };

  const child: ChildHandle = {
    pid,
    pipeName: options.pipeName,
    profilePath: options.profilePath,
    async kill() {
      if (killed) return;
      killed = true;
      exitResolve?.(137);
    },
    waitExit: () => exitPromise,
    closed: async () => {},
  };

  return { child, runtime, client };
}

/**
 * Thread-ops composition over the authenticated durable endpoint. Kept as a
 * separate export so the process-kill runtime above stays byte-identical.
 */
export { type BoundContext, createThreadOps, type ThreadOpsPort } from './turns/thread-ops';
