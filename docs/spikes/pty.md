# Spike: Windows ConPTY & WSL PTY Resize (R9)

## Verdict

**`works`** for Windows ConPTY via `Bun.spawn({ terminal })`. Neither `node-pty` nor Rust `portable-pty` is required for Windows ConPTY resize or lifecycle control.

`measureWslPtyResize` (`wsl.exe -d <distro> -- sh` + `stty size`) is implemented in `packages/engine/src/spikes/pty-resize.ts` and awaits an interactive Ubuntu distro on the clean-account manual run (`docker-desktop` is the only WSL distro installed on this dev machine, so live WSL resize has not yet been executed here).

## Evidence

- **Environment:** Bun `1.4.0` (`34cbb9a40`), Windows build `10.0.26200.0`
- **Code:** `packages/engine/src/spikes/pty-resize.ts`, `packages/engine/test/pty-resize.test.ts`
- **Command:** `bun test packages/engine/test/pty-resize.test.ts` -> `3 pass, 0 fail` (7 `expect()` calls, 576ms)
- **Observed live (`cmd.exe /Q` + `mode con`):**
  - Initial: `80x24` (`Lines: 24`, `Columns: 80`)
  - After `terminal.resize(120, 40)`: `120x40` (`Lines: 40`, `Columns: 120`)
  - Shutdown: `killedBeforeClose: true` (child terminated and `await proc.exited` settled before `terminal.close()`)

## Caveats for M4

- **Child `process.stdout.columns` caching:** A Bun child process (`bun -e`) may cache its initial `process.stdout.columns`/`rows` (`80x24`) without raw stdin / `SIGWINCH` handling, whereas real Windows shells (`cmd.exe` `mode con`) observe `ResizePseudoConsole` immediately.
- **VT output parsing:** ConPTY emits VT/OSC/CSI control sequences; always strip ANSI escapes and compare semantic values rather than raw byte streams.
- **Shutdown ordering (K7):** Always kill the child process and `await proc.exited` before calling `terminal.close()` to guard against the pre-24H2 `ClosePseudoConsole` hang.
