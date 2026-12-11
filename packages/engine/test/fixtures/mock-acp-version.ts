/**
 * Mock ACP adapter with no `--version` flag (like `pi-acp`): answers `initialize` with its
 * `agentInfo` and ignores everything else.
 */
let buffer = '';

process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  for (;;) {
    const nl = buffer.indexOf('\n');
    if (nl === -1) break;
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg: { id?: unknown; method?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      continue;
    }
    if (msg.method === 'initialize') {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'pi-acp', title: 'pi ACP adapter', version: '0.0.36' },
            agentCapabilities: { loadSession: true },
          },
        })}\n`,
      );
    }
  }
});
