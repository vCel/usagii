/**
 * Minimal mock ACP stdio peer that appends every `session/new` / `session/load` /
 * `session/set_config_option` request's params
 * as one JSON line to `MOCK_ACP_RECORD_FILE`, then echoes prompts (`MockReply:<text>`).
 */
import { appendFileSync } from 'node:fs';

const recordFile = process.env.MOCK_ACP_RECORD_FILE;
let buffer = '';
let sessionId = 'rec-sess-new';

function send(frame: unknown): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

function record(method: string, params: unknown): void {
  if (recordFile) appendFileSync(recordFile, `${JSON.stringify({ method, params })}\n`, 'utf8');
}

function onLine(line: string): void {
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const id = msg.id;
  if (typeof id !== 'number' && typeof id !== 'string') return;
  const params = (msg.params ?? {}) as Record<string, unknown>;
  switch (msg.method) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: {
            loadSession: true,
            sessionResume: process.env.MOCK_ACP_RESUME === '1',
          },
        },
      });
      return;
    case 'session/new':
      record('session/new', params);
      send({ jsonrpc: '2.0', id, result: { sessionId } });
      return;
    case 'session/load':
    case 'session/resume':
      record(msg.method, params);
      sessionId = typeof params.sessionId === 'string' ? params.sessionId : sessionId;
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    case 'session/set_config_option':
      record(msg.method, params);
      if (process.env.MOCK_ACP_REFUSE_CONFIG === '1') {
        send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown config option' } });
      } else {
        send({ jsonrpc: '2.0', id, result: { configOptions: [] } });
      }
      return;
    case 'session/prompt': {
      const text = Array.isArray(params.prompt)
        ? params.prompt
            .map((p) => (p && typeof p === 'object' && 'text' in p ? p.text : ''))
            .join('')
        : '';
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `MockReply:${text}` },
          },
        },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }
    default:
      send({ jsonrpc: '2.0', id, result: {} });
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  for (;;) {
    const nl = buffer.indexOf('\n');
    if (nl === -1) break;
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) onLine(line);
  }
});
