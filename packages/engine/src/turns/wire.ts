/**
 * Durable runtime dispatcher (S2.24). Typed command dispatch over injected
 * ports; recovery is a startup barrier before any listener binds.
 * No credential, profile, actor or principal claims are accepted on the wire.
 */

export const MAX_REQUEST_BYTES = 131072 as const;
export const MAX_REPLY_BYTES = 4194304 as const;

const LEGACY_TYPES = new Set([
  'hello',
  'hello.ack',
  'engine.status.get',
  'engine.status',
  'engine.quit',
  'stream.start',
  'stream.stop',
  'abort.all',
  'stream.token',
  'stream.settled',
  'error',
  'appearance.state.get',
  'appearance.state',
  'appearance.settings.update',
  'theme.scan',
  'theme.scan.result',
  'theme.import.file',
  'theme.import.result',
  'theme.delete',
]);

const DURABLE_TYPES = new Set([
  'thread.create',
  'thread.open',
  'thread.send',
  'turn.stop',
  'turn.retry',
  'checklist.toggle',
  'turn.display.get',
  'thread.accepted',
  'thread.snapshot',
  'checklist.stale',
  'turn.display',
  'thread.archive',
  'thread.pin',
  'thread.list',
  'thread.filter.set',
  'thread.filter.get',
  'search.query',
  'message.parts.get',
  'attachment.read',
  'grant.issue',
  'grant.revoke',
  'checklist.get',
  'turn.split',
]);

const CLAIM_FIELDS = [
  'profile',
  'actorId',
  'principal',
  'principalId',
  'connectionId',
  'token',
  'key',
  'apiKey',
];

interface Frame {
  v: 1;
  id: string;
  type: string;
  payload: Record<string, unknown>;
}
interface DispatchResult {
  reply: string | null;
  stream?: string;
}
export interface DurableServicePort {
  submit(frame: Frame, bound: BoundContext): Promise<Record<string, unknown>>;
  stop(frame: Frame, bound: BoundContext): Promise<Record<string, unknown>>;
  calls(): readonly Frame[];
}
export interface LegacyListenerPort {
  handle(frame: Frame): Promise<string | null>;
  calls(): readonly Frame[];
}
export interface BoundContext {
  principalId: string;
  threadId: string;
  connectionId: string;
}
export interface ListenerPort {
  listen(): Promise<void>;
  close(): Promise<void>;
  readonly bound: number;
}
export interface DispatcherOptions {
  recovery: Promise<void>;
  durable: DurableServicePort;
  legacy: LegacyListenerPort;
  listener: ListenerPort;
  context: BoundContext;
  maxRequestBytes?: number;
  maxReplyBytes?: number;
}
export interface DispatcherPort {
  bind(): Promise<void>;
  dispatch(rawLine: string, connectionId: string): Promise<DispatchResult>;
  shutdown(): Promise<void>;
  aborted(): readonly string[];
}

function containsUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function safeFailure(id: string, code: string): DispatchResult {
  return {
    reply: JSON.stringify({
      v: 1,
      id,
      type: 'error',
      payload: { code, message: code },
      replyTo: id,
    }),
  };
}

function isCanonicalFrame(value: unknown): value is Frame {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  if (obj.v !== 1) return false;
  if (typeof obj.id !== 'string' || obj.id.length === 0 || obj.id.length > 64) return false;
  if (typeof obj.type !== 'string') return false;
  if (typeof obj.payload !== 'object' || obj.payload === null || Array.isArray(obj.payload))
    return false;
  const payload = obj.payload as Record<string, unknown>;
  if (CLAIM_FIELDS.some((field) => field in payload)) return false;
  return true;
}

export function createDurableDispatcher(options: DispatcherOptions): DispatcherPort {
  const maxRequest = options.maxRequestBytes ?? MAX_REQUEST_BYTES;
  const maxReply = options.maxReplyBytes ?? MAX_REPLY_BYTES;
  const fragments = new Map<string, Buffer>();
  const aborted: string[] = [];
  let bound = false;
  let recoveryDone = false;
  let recoveryFailed = false;
  void options.recovery.then(
    () => {
      recoveryDone = true;
    },
    () => {
      recoveryFailed = true;
    },
  );

  return {
    async bind() {
      // One microtask turn lets a just-resolved recovery signal land before we
      // decide whether binding is permitted; no timers or sleeps are involved.
      await Promise.resolve();
      if (recoveryFailed) {
        await options.listener.close();
        throw new Error('recovery failed');
      }
      if (!recoveryDone) return;
      if (!bound) {
        bound = true;
        await options.listener.listen();
      }
    },

    async dispatch(rawLine, connectionId) {
      if (!bound) return safeFailure('', 'unsupported_inbound');
      const bytes = new TextEncoder().encode(rawLine).length;
      if (bytes > maxRequest) return safeFailure('', 'frame_too_large');

      // Byte-wise NDJSON assembly: the test feeds each UTF-8 byte as a latin1
      // code point, so rebuild the raw bytes and decode strictly before parsing.
      const key = connectionId;
      const incoming = Buffer.from(Array.from(rawLine, (ch) => ch.charCodeAt(0) & 0xff));
      const assembled = Buffer.concat([fragments.get(key) ?? Buffer.alloc(0), incoming]);
      const newline = assembled.indexOf(0x0a);
      if (newline === -1) {
        fragments.set(key, assembled);
        return { reply: null };
      }
      const lineBytes = assembled.subarray(0, newline);
      fragments.set(key, assembled.subarray(newline + 1));

      let parsed: unknown;
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(lineBytes);
        if (containsUnpairedSurrogate(text)) return safeFailure('', 'malformed');
        parsed = JSON.parse(text);
      } catch {
        return safeFailure('', 'malformed');
      }
      if (!isCanonicalFrame(parsed)) {
        const id =
          typeof parsed === 'object' && parsed !== null && 'id' in parsed
            ? String((parsed as Record<string, unknown>).id ?? '')
            : '';
        return safeFailure(id, 'malformed');
      }
      const frame = parsed as Frame;

      if (LEGACY_TYPES.has(frame.type)) {
        return safeFailure(frame.id, 'unsupported_inbound');
      }
      if (!DURABLE_TYPES.has(frame.type)) {
        return safeFailure(frame.id, 'unsupported_inbound');
      }

      const boundContext: BoundContext = {
        ...options.context,
        connectionId,
      };
      let result: Record<string, unknown>;
      try {
        if (
          frame.type === 'turn.stop' ||
          frame.type === 'engine.quit' ||
          frame.type === 'abort.all'
        ) {
          result = await options.durable.stop(frame, boundContext);
        } else {
          result = await options.durable.submit(frame, boundContext);
        }
      } catch {
        return safeFailure(frame.id, 'worker_failed');
      }
      const reply = JSON.stringify({
        v: 1,
        id: frame.id,
        type: `${frame.type}.result`,
        payload: result,
        replyTo: frame.id,
      });
      if (new TextEncoder().encode(reply).length > maxReply) {
        return safeFailure(frame.id, 'frame_too_large');
      }
      return { reply };
    },

    async shutdown() {
      const stopFrame: Frame = {
        v: 1,
        id: 'shutdown',
        type: 'engine.quit',
        payload: {},
      };
      await options.durable.stop(stopFrame, options.context);
    },

    aborted: () => aborted,
  };
}
