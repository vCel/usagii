/**
 * Scripted mock ACP stdio peer for M3 automated unit & integration tests (R17).
 * Speaks JSON-RPC 2.0 NDJSON over stdin/stdout without accessing any real CLI or account.
 */

import { spawn } from 'node:child_process';

const mode = process.env.MOCK_ACP_MODE ?? 'standard';
const encoder = new TextEncoder();

function writeRaw(text: string): void {
  process.stdout.write(text);
}

function sendFrame(frame: unknown): void {
  writeRaw(`${JSON.stringify(frame)}\n`);
}

let activeSessionId = 'mock-acp-sess-1';
let childProcessPidFileWritten = false;
let nextServerReqId = 1000;
let buffer = '';

function writeChildPidFile(pid: number): void {
  if (childProcessPidFileWritten) return;
  const pidPath = process.env.MOCK_ACP_CHILD_PID_FILE;
  if (pidPath) {
    childProcessPidFileWritten = true;
    require('node:fs').writeFileSync(pidPath, String(pid), 'utf8');
  }
}

const pendingServerResponses = new Map<number, (msg: Record<string, unknown>) => void>();

function requestClient(method: string, params: unknown): Promise<Record<string, unknown>> {
  const id = nextServerReqId++;
  return new Promise((resolve) => {
    pendingServerResponses.set(id, resolve);
    sendFrame({ jsonrpc: '2.0', id, method, params });
  });
}

async function handlePrompt(id: number | string, params: Record<string, unknown>): Promise<void> {
  const promptText =
    typeof params.prompt === 'string'
      ? params.prompt
      : Array.isArray(params.prompt)
        ? params.prompt
            .map((p) => (typeof p === 'object' && p !== null && 'text' in p ? String(p.text) : ''))
            .join('')
        : '';

  if (mode === 'gemini_signin') {
    writeRaw(
      'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc&redirect_uri=https://codeassist.google.com/authcode\n',
    );
    sendFrame({
      jsonrpc: '2.0',
      id,
      error: { code: 401, message: 'Sign-in required' },
    });
    return;
  }

  if (mode === 'auth_401' || promptText.includes('TRIGGER_AUTH_401')) {
    sendFrame({
      jsonrpc: '2.0',
      id,
      error: { code: 401, message: 'Not authenticated' },
    });
    return;
  }

  if (mode === 'server_error_32000') {
    sendFrame({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: 'Internal server error: upstream exploded' },
    });
    return;
  }

  if (mode === 'acp_auth_required') {
    sendFrame({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Authentication required' } });
    return;
  }

  if (mode === 'big_tool_output') {
    const big = `${'HEAD-LINE\n'}${'x'.repeat(300 * 1024)}\nTAIL-LINE exit 1`;
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-big',
          status: 'completed',
          rawOutput: { metadata: { exit: 1, output: big } },
        },
      },
    });
    sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }

  if (mode === 'fragments' || promptText.includes('TRIGGER_FRAGMENTS')) {
    const multiByte = '世界🌊';
    const note1 = `${JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'Thinking…' },
        },
      },
    })}\n`;
    const note2 = `${JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `Hello ${multiByte}!` },
        },
      },
    })}\n`;
    const bytes = encoder.encode(note1 + note2);
    // Split directly across multi-byte UTF-8 boundary and coalesce two records.
    const splitAt = encoder.encode(note1).length + 68;
    process.stdout.write(Buffer.from(bytes.subarray(0, splitAt)));
    await new Promise((r) => setTimeout(r, 10));
    process.stdout.write(Buffer.from(bytes.subarray(splitAt)));
    sendFrame({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 8 } },
    });
    return;
  }

  if (mode === 'tool_and_plan' || promptText.includes('TRIGGER_TOOL_AND_PLAN')) {
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-1',
          title: 'Inspect config',
          kind: 'read',
          status: 'in_progress',
        },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'plan',
          entries: [
            { content: 'Read project config', status: 'completed', priority: 'high' },
            { content: 'Verify schema', status: 'in_progress', priority: 'medium' },
          ],
        },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          status: 'completed',
          rawOutput: { metadata: { exit: 0, output: 'ok' } },
        },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: { sessionUpdate: 'future_experimental_event', extra: 1 },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `Echo:${promptText}` },
        },
      },
    });
    sendFrame({
      jsonrpc: '2.0',
      id,
      result: { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 15 } },
    });
    return;
  }

  if (mode === 'approval_write' || promptText.includes('TRIGGER_APPROVAL_WRITE')) {
    const perm = await requestClient('session/request_permission', {
      sessionId: activeSessionId,
      toolCall: { toolCallId: 'tc-write-1', title: 'Write note.txt', kind: 'edit' },
      options: [
        { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' },
        { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'allow_always', name: 'Allow always', kind: 'allow_always' },
      ],
    });
    const permResult = perm.result as
      | { outcome?: { outcome?: string; optionId?: string } }
      | undefined;
    if (
      permResult?.outcome?.outcome === 'cancelled' ||
      permResult?.outcome?.optionId === 'reject_once'
    ) {
      sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
      return;
    }
    const writeRes = await requestClient('fs/write_text_file', {
      sessionId: activeSessionId,
      path: 'note.txt',
      content: 'approved write payload',
    });
    if ('error' in writeRes) {
      sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'refusal' } });
      return;
    }
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Wrote note.txt safely.' },
        },
      },
    });
    sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }

  if (mode === 'traversal' || promptText.includes('TRIGGER_TRAVERSAL')) {
    const escapeRes = await requestClient('fs/read_text_file', {
      sessionId: activeSessionId,
      path: '..\\..\\secret.txt',
    });
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'error' in escapeRes ? 'traversal_blocked' : 'unexpected_ok',
          },
        },
      },
    });
    sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    return;
  }

  if (mode === 'spawn_hang' || promptText.includes('TRIGGER_SPAWN_HANG')) {
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    if (grandchild.pid) {
      writeChildPidFile(grandchild.pid);
    }
    sendFrame({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: activeSessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Started long child work ' },
        },
      },
    });
    // Intentionally never resolve prompt until killed!
    return;
  }

  if (mode === 'oversized') {
    const big = `${JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: { padding: 'x'.repeat(8192) },
    })}\n`;
    writeRaw(big);
    return;
  }

  sendFrame({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: activeSessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `MockReply:${promptText}` },
      },
    },
  });
  sendFrame({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
}

function onLine(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg: Record<string, unknown>;
  try {
    msg = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    return;
  }

  if (
    typeof msg.id === 'number' &&
    msg.method === undefined &&
    pendingServerResponses.has(msg.id)
  ) {
    const cb = pendingServerResponses.get(msg.id);
    pendingServerResponses.delete(msg.id);
    cb?.(msg);
    return;
  }

  if (msg.method === 'initialize' && (typeof msg.id === 'number' || typeof msg.id === 'string')) {
    if (mode === 'bad_version') {
      sendFrame({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'bad version' } });
      return;
    }
    sendFrame({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'mock-acp-peer', version: '2.1.0' },
      },
    });
    return;
  }

  if (msg.method === 'session/new' && (typeof msg.id === 'number' || typeof msg.id === 'string')) {
    sendFrame({ jsonrpc: '2.0', id: msg.id, result: { sessionId: activeSessionId } });
    return;
  }

  if (msg.method === 'session/load' && (typeof msg.id === 'number' || typeof msg.id === 'string')) {
    if (mode === 'fail_session_load') {
      sendFrame({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: 'session not found' },
      });
      return;
    }
    const p = (msg.params ?? {}) as { sessionId?: string };
    activeSessionId = p.sessionId ?? activeSessionId;
    sendFrame({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (
    msg.method === 'session/prompt' &&
    (typeof msg.id === 'number' || typeof msg.id === 'string')
  ) {
    void handlePrompt(msg.id, (msg.params ?? {}) as Record<string, unknown>);
    return;
  }

  if (msg.method === 'session/cancel') {
    if (typeof msg.id === 'number' || typeof msg.id === 'string') {
      sendFrame({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
  }
}

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  for (;;) {
    const nl = buffer.indexOf('\n');
    if (nl === -1) break;
    const line = buffer.slice(0, nl);
    buffer = buffer.slice(nl + 1);
    onLine(line);
  }
});
