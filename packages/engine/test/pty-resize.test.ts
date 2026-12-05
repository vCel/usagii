import { describe, expect, test } from 'bun:test';
import {
  measureConPtyResize,
  measureWslPtyResize,
  type PtySize,
  parseModeConSize,
  parseSttySize,
} from '../src/spikes/pty-resize';

describe('PTY size output parsers', () => {
  test('parses Windows `mode con` Lines/Columns from VT-encoded ConPTY output', () => {
    const sample =
      'Status for device CON:\r\n----------------------\r\n    Lines:          40\r\n    Columns:        120\r\n';
    expect<PtySize | null>(parseModeConSize(sample)).toEqual({ cols: 120, rows: 40 });
    expect(parseModeConSize('unrelated text')).toBeNull();
  });

  test('parses Linux stty size "<rows> <cols>" output', () => {
    expect<PtySize | null>(parseSttySize('40 120\r\n')).toEqual({ cols: 120, rows: 40 });
    expect(parseSttySize('not a tty')).toBeNull();
  });
});

test('WSL PTY resize queries stty and waits for child exit before closing the terminal', async () => {
  const events: string[] = [];
  const initial = { cols: 80, rows: 24 };
  const resized = { cols: 120, rows: 40 };
  const result = await measureWslPtyResize('Ubuntu', {
    initial,
    resized,
    spawn(command, options) {
      expect(command).toEqual(['wsl.exe', '-d', 'Ubuntu', '--', 'sh']);
      let { cols, rows } = options.terminal;
      const terminal = {
        write(data: string) {
          if (data === 'stty size\n') {
            options.terminal.data(terminal, new TextEncoder().encode(`${rows} ${cols}\r\n`));
          }
        },
        resize(nextCols: number, nextRows: number) {
          events.push(`resize(${nextCols}, ${nextRows})`);
          cols = nextCols;
          rows = nextRows;
        },
        close() {
          events.push('close');
        },
      };
      const { promise: exited, resolve } = Promise.withResolvers<number>();
      return {
        terminal,
        exited,
        kill() {
          events.push('kill');
          queueMicrotask(() => {
            events.push('exited');
            resolve(0);
          });
        },
      };
    },
  });

  expect(result).toEqual({
    observedInitial: initial,
    observedResized: resized,
    killedBeforeClose: true,
  });
  expect(events).toEqual(['resize(120, 40)', 'kill', 'exited', 'close']);
});

test.skipIf(process.platform !== 'win32')(
  'ConPTY resize reaches cmd.exe (`mode con`) and child exits before terminal.close() (R9, AC7)',
  async () => {
    const result = await measureConPtyResize({
      initial: { cols: 80, rows: 24 },
      resized: { cols: 120, rows: 40 },
    });
    expect<PtySize>(result.observedInitial).toEqual({ cols: 80, rows: 24 });
    expect<PtySize>(result.observedResized).toEqual({ cols: 120, rows: 40 });
    expect(result.killedBeforeClose).toBe(true);
  },
  20_000,
);
