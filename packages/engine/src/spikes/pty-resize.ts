/** Observed terminal grid dimensions. */
export interface PtySize {
  readonly cols: number;
  readonly rows: number;
}

export interface PtyResizeMeasurement {
  readonly observedInitial: PtySize;
  readonly observedResized: PtySize;
  /** True when the child exited before terminal.close() (pre-24H2 ClosePseudoConsole hang guard, K7). */
  readonly killedBeforeClose: boolean;
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_OSC_CSI = new RegExp(`${ESC}(?:\\][^${BEL}]*${BEL}|\\[[0-?]*[ -/]*[@-~])`, 'g');

function stripAnsi(text: string): string {
  return text.replace(ANSI_OSC_CSI, '');
}

/** Extracts the last `Lines: <rows>` / `Columns: <cols>` pair from Windows `mode con` output. */
export function parseModeConSize(output: string): PtySize | null {
  const clean = stripAnsi(output);
  const re = /Lines:\s*(\d+)[\r\n]+\s*Columns:\s*(\d+)/gi;
  let match: RegExpExecArray | null = null;
  let next = re.exec(clean);
  while (next !== null) {
    match = next;
    next = re.exec(clean);
  }
  if (!match) return null;
  return { rows: Number(match[1]), cols: Number(match[2]) };
}

/** Extracts `<rows> <cols>` from Linux `stty size` output. */
export function parseSttySize(output: string): PtySize | null {
  const clean = stripAnsi(output);
  const match = /(\d+)\s+(\d+)/.exec(clean);
  if (!match) return null;
  return { rows: Number(match[1]), cols: Number(match[2]) };
}

/**
 * Spawns `cmd.exe /Q` inside Bun's ConPTY terminal on Windows, queries `mode con`,
 * resizes the pseudo-console, queries `mode con` again, then terminates the child
 * BEFORE closing the terminal handle (K7).
 */
export async function measureConPtyResize(options: {
  initial: PtySize;
  resized: PtySize;
  timeoutMs?: number;
}): Promise<PtyResizeMeasurement> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  let output = '';

  const proc = Bun.spawn(['cmd.exe', '/Q'], {
    terminal: {
      cols: options.initial.cols,
      rows: options.initial.rows,
      data(_terminal, data) {
        output += typeof data === 'string' ? data : new TextDecoder().decode(data);
      },
    },
  });

  const terminal = proc.terminal;
  if (!terminal) {
    proc.kill();
    await proc.exited;
    throw new Error('Bun.spawn did not attach a ConPTY terminal');
  }

  const waitForModeCon = async (expected: PtySize): Promise<PtySize> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const parsed = parseModeConSize(output);
      if (parsed && parsed.cols === expected.cols && parsed.rows === expected.rows) {
        return parsed;
      }
      await Bun.sleep(40);
    }
    throw new Error(
      `timed out waiting for ConPTY mode con ${expected.cols}x${expected.rows}; tail=${JSON.stringify(stripAnsi(output).slice(-300))}`,
    );
  };

  let killedBeforeClose = false;
  try {
    await Bun.sleep(200);
    terminal.write('mode con\r\n');
    const observedInitial = await waitForModeCon(options.initial);

    output = '';
    terminal.resize(options.resized.cols, options.resized.rows);
    await Bun.sleep(150);
    terminal.write('mode con\r\n');
    const observedResized = await waitForModeCon(options.resized);

    terminal.write('exit\r\n');
    proc.kill();
    await proc.exited;
    killedBeforeClose = true;
    terminal.close();

    return { observedInitial, observedResized, killedBeforeClose };
  } catch (error) {
    proc.kill();
    await proc.exited;
    terminal.close();
    throw error;
  }
}

type WslPtySpawn = (
  command: string[],
  options: {
    terminal: {
      cols: number;
      rows: number;
      data(terminal: unknown, data: string | Uint8Array): void;
    };
  },
) => {
  terminal?: {
    write(data: string): unknown;
    resize(cols: number, rows: number): void;
    close(): void;
  } | null;
  kill(): void;
  exited: Promise<number>;
};

/**
 * Spawns `wsl.exe -d <distro>` through Bun's ConPTY terminal and queries `stty size`
 * after resize (used when an interactive Linux distro such as Ubuntu is installed).
 */
export async function measureWslPtyResize(
  distro: string,
  options: { initial: PtySize; resized: PtySize; timeoutMs?: number; spawn?: WslPtySpawn },
): Promise<PtyResizeMeasurement> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const spawn: WslPtySpawn = options.spawn ?? Bun.spawn;
  let output = '';

  const proc = spawn(['wsl.exe', '-d', distro, '--', 'sh'], {
    terminal: {
      cols: options.initial.cols,
      rows: options.initial.rows,
      data(_terminal, data) {
        output += typeof data === 'string' ? data : new TextDecoder().decode(data);
      },
    },
  });

  const terminal = proc.terminal;
  if (!terminal) {
    proc.kill();
    await proc.exited;
    throw new Error('Bun.spawn did not attach a ConPTY terminal for wsl.exe');
  }

  const waitForMatch = async (expected: PtySize): Promise<PtySize> => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const parsed = parseSttySize(output);
      if (parsed && parsed.cols === expected.cols && parsed.rows === expected.rows) {
        return parsed;
      }
      await Bun.sleep(50);
    }
    throw new Error(`timed out waiting for WSL stty size ${expected.rows}x${expected.cols}`);
  };

  try {
    terminal.write('stty size\n');
    const observedInitial = await waitForMatch(options.initial);
    output = '';
    terminal.resize(options.resized.cols, options.resized.rows);
    await Bun.sleep(150);
    terminal.write('stty size\n');
    const observedResized = await waitForMatch(options.resized);
    terminal.write('exit\n');
    proc.kill();
    await proc.exited;
    terminal.close();
    return { observedInitial, observedResized, killedBeforeClose: true };
  } catch (error) {
    proc.kill();
    await proc.exited;
    terminal.close();
    throw error;
  }
}
