import type { TerminalSessionsOptions } from './terminalSessions';

/**
 * Dev-only fake shell for looking at the terminal in the browser build (`?terminalDemo`), where no engine can
 * spawn a PTY. Echoes input, answers a few commands with ANSI-colored output, and exits on `exit`. Never used
 * in production builds.
 */
export function createDemoTerminalIpc(): TerminalSessionsOptions['ipc'] {
  const ptys = new Map<string, { out: string; line: string; exited: boolean }>();
  let seq = 0;
  const prompt = 'PS C:\\Users\\you> ';
  const banner =
    'Windows PowerShell\r\nCopyright (C) Microsoft Corporation. All rights reserved.\r\n\r\n' +
    '\x1b[2mInstall the latest PowerShell for new features and improvements! https://aka.ms/PSWindows\x1b[0m\r\n\r\n';
  const respond = (cmd: string): string => {
    switch (cmd.trim()) {
      case '':
        return '';
      case 'git status':
        return (
          'On branch \x1b[1mmaster\x1b[0m\r\nChanges not staged for commit:\r\n' +
          '\t\x1b[31mmodified:   packages/ui/src/AppShell.tsx\x1b[0m\r\n' +
          '\t\x1b[31mmodified:   packages/ui/src/styles/index.css\x1b[0m\r\n\r\n' +
          'Untracked files:\r\n\t\x1b[31mpackages/ui/src/features/\x1b[0m\r\n'
        );
      case 'ls':
        return (
          '\r\n    Directory: C:\\Users\\you\r\n\r\n' +
          'Mode                 LastWriteTime         Length Name\r\n' +
          '----                 -------------         ------ ----\r\n' +
          'd----          11/26/2026  9:41 AM                \x1b[1;34mDocuments\x1b[0m\r\n' +
          'd----          11/25/2026  6:02 PM                \x1b[1;34mDownloads\x1b[0m\r\n' +
          '-a---          11/20/2026  2:13 PM           1204 \x1b[32mnotes.md\x1b[0m\r\n'
        );
      case 'colors': {
        let s = '';
        for (let i = 0; i < 8; i += 1) s += `\x1b[3${i}m██ \x1b[0m`;
        s += '\r\n';
        for (let i = 0; i < 8; i += 1) s += `\x1b[9${i}m██ \x1b[0m`;
        return `${s}\r\n\x1b[33mwarning:\x1b[0m done in \x1b[1m0.42s\x1b[0m\r\n`;
      }
      default:
        return `\x1b[31m${cmd.trim()}: The term '${cmd.trim()}' is not recognized.\x1b[0m\r\n`;
    }
  };
  return {
    async openTerminal(input) {
      seq += 1;
      const terminalId = `pty-demo-${seq}`;
      ptys.set(terminalId, { out: banner + prompt, line: '', exited: false });
      return {
        terminalId,
        envKind: 'windows',
        cols: input.cols,
        rows: input.rows,
        profile: input.profile ?? 'powershell',
      };
    },
    async writeTerminal(terminalId, data) {
      const p = ptys.get(terminalId);
      if (!p) return { terminalId, ok: false };
      for (const ch of data) {
        if (ch === '\r') {
          const cmd = p.line;
          p.line = '';
          if (cmd.trim() === 'exit') {
            p.exited = true;
            break;
          }
          p.out += `\r\n${respond(cmd)}${prompt}`;
        } else if (ch === '\x7f') {
          if (p.line.length > 0) {
            p.line = p.line.slice(0, -1);
            p.out += '\b \b';
          }
        } else if (ch === '\x03') {
          p.line = '';
          p.out += `^C\r\n${prompt}`;
        } else if (ch >= ' ') {
          p.line += ch;
          p.out += ch;
        }
      }
      return { terminalId, ok: true };
    },
    async resizeTerminal(terminalId) {
      return { terminalId, ok: true };
    },
    async readTerminal(terminalId, afterByte) {
      const p = ptys.get(terminalId);
      if (!p) throw new Error('terminal_not_found');
      return {
        terminalId,
        startByte: afterByte,
        nextByte: p.out.length,
        data: p.out.slice(afterByte),
        exited: p.exited,
        exitCode: p.exited ? 0 : null,
      };
    },
    async closeTerminal(terminalId) {
      ptys.delete(terminalId);
      return { terminalId, ok: true };
    },
    async listTerminalProfiles() {
      return { available: ['powershell', 'cmd', 'gitbash', 'wsl'], defaultProfile: 'powershell' };
    },
  };
}
