# Spike R11: Abort Under Load (`abort.all`)

**Verdict: PASS** — 20-trial p95 abort latency is **20.3 ms** against the **250 ms** budget (`passedBudget: true`).

## Harness & Load Profile

- **Harness:** `packages/engine/src/spikes/abort-load.ts` (`runAbortLoadTrial`)
- **Benchmark:** `packages/engine/src/spikes/measure-abort.ts` (`bun packages/engine/src/spikes/measure-abort.ts`)
- **Tests:** `packages/engine/test/abort.integration.test.ts` (`bun test --config=./bunfig.integration.toml ./packages/engine/test/abort.integration.test.ts` — 2 pass, 0 fail)
- **Load per trial:** 6 concurrent fake streams at 100 tok/s over the `EnginePipeServer` Windows named pipe + 1 MiB/s ConPTY child flood (`150 ms` warmup per trial).
- **Measured interval:** Wall-clock milliseconds from writing `abort.all` to the named pipe and killing the ConPTY flood child until all 6 streams emit `stream.settled` and the ConPTY flood child exits.
- **Environment:** Windows (`win32`), Bun 1.4.0.

## Measured Results (20 Trials)

| Metric                            | Value                      |
| --------------------------------- | -------------------------- |
| Trials                            | 20                         |
| Budget (p95)                      | 250 ms                     |
| **min**                           | **7.16 ms**                |
| **p50**                           | **7.59 ms**                |
| **p95**                           | **20.3 ms**                |
| **max**                           | **23.37 ms**               |
| Avg ConPTY flood observed / trial | 109,817 bytes              |
| Budget verdict                    | PASS (`20.3 ms <= 250 ms`) |

### Raw Benchmark Output

```json
{
  "trials": 20,
  "load": "6 streams x 100 tok/s + 1 MiB/s ConPTY flood",
  "budgetP95Ms": 250,
  "passedBudget": true,
  "stats": {
    "count": 20,
    "minMs": 7.16,
    "p50Ms": 7.59,
    "p95Ms": 20.3,
    "maxMs": 23.37
  },
  "avgFloodBytesPerTrial": 109817,
  "samples": [
    15.06, 7.42, 7.59, 7.16, 15.79, 7.54, 7.51, 7.59, 7.57, 15.72, 7.43, 7.46, 7.41, 23.37, 7.76,
    7.67, 7.87, 10.08, 20.3, 7.78
  ]
}
```

## OS Global Hotkey Path & CHECKPOINT P4 Manual Verification

- The OS-level global shortcut `CommandOrControl+Alt+Escape` is registered via `tauri-plugin-global-shortcut` in `src-tauri/src/hotkey.rs` and routes directly in Rust to `Supervisor::request_frame(abort.all)`, completely independent of WebView focus or JavaScript main-thread responsiveness.
- **CHECKPOINT P4 manual check (3 window states):** Verify pressing `Ctrl+Alt+Escape` stops active streams across all three window states:
  1. **Focused** — Usagii window active in the foreground.
  2. **Unfocused** — Another application has OS focus.
  3. **Hidden** — Usagii window minimized / hidden to tray.
