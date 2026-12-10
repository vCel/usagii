import { invoke } from '@tauri-apps/api/core';
import { type Accessor, createEffect, createSignal } from 'solid-js';
import type { AhpConnectionStatus } from '../lib/ahp-client';
import { type AttachedInfo, createEngineIpc } from '../lib/engine-ipc';

export interface DiagnosticsProps {
  readonly ahpStatus?: Accessor<AhpConnectionStatus>;
}

const AHP_STATUS_LABEL: Readonly<Record<AhpConnectionStatus, string>> = {
  idle: 'Idle',
  connecting: 'Connecting',
  connected: 'Live',
  replaying: 'Syncing',
  disconnected: 'Offline',
};

/** R12 exempts this page from styling and localization until the design-system track lands. */
export function Diagnostics(props: DiagnosticsProps) {
  const ipc = createEngineIpc((cmd, args) => invoke(cmd, args));
  const [attached, setAttached] = createSignal<AttachedInfo | null>(null);
  const [statusText, setStatusText] = createSignal<string>('not attached');
  const [streamOut, setStreamOut] = createSignal<string>('');
  const [errorText, setErrorText] = createSignal<string>('');
  const [seed, setSeed] = createSignal<number>(42);
  const [tokensPerSec, setTokensPerSec] = createSignal<number>(100);
  const [maxTokens, setMaxTokens] = createSignal<number>(20);

  const attach = async () => {
    setErrorText('');
    try {
      const info = await ipc.attach();
      setAttached(info);
      setStatusText(
        `${info.reattached ? 'reattached' : 'started'} (pid=${info.pid}, v=${info.engineVersion})`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const refreshStatus = async () => {
    setErrorText('');
    try {
      const msg = await ipc.getStatus();
      if (msg.type === 'engine.status') {
        setStatusText(`state=${msg.payload.state}, activeStreams=${msg.payload.activeStreams}`);
      } else {
        setStatusText(JSON.stringify(msg));
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const runFake = async () => {
    setErrorText('');
    setStreamOut('running...');
    try {
      const frames = await ipc.runFakeStream(
        `diag-${Date.now()}`,
        seed(),
        tokensPerSec(),
        maxTokens(),
      );
      let text = '';
      let summary = '';
      for (const frame of frames) {
        if (frame.type === 'stream.token') text += frame.payload.text;
        if (frame.type === 'stream.settled') {
          summary = `\n[settled: ${frame.payload.reason}, tokens=${frame.payload.usage.outputTokens}]`;
        }
        if (frame.type === 'error') {
          summary = `\n[error: ${frame.payload.code} - ${frame.payload.message}]`;
        }
      }
      setStreamOut(`${text}${summary}`);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  const quitEngine = async () => {
    setErrorText('');
    try {
      await ipc.quit(2000);
      setAttached(null);
      setStatusText('engine stopped');
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    }
  };

  createEffect(
    () => undefined,
    () => {
      void attach();
    },
  );

  return (
    <main>
      <header>
        <strong>DEV ONLY — Usagii M1 Diagnostics</strong>
        <p>
          Unstyled diagnostics surface (R12; exempt from design gate, replaced after design-system
          track).
        </p>
      </header>

      <section>
        <h2>Engine</h2>
        <p>Status: {statusText()}</p>
        <p>Pipe: {attached()?.pipeName ?? '—'}</p>
        <p>Engine link: {AHP_STATUS_LABEL[props.ahpStatus?.() ?? 'idle']}</p>
        <div>
          <button type="button" onClick={() => void attach()}>
            Attach / Reattach
          </button>
          <button type="button" onClick={() => void refreshStatus()}>
            Refresh Status
          </button>
          <button type="button" onClick={() => void quitEngine()}>
            Quit Engine
          </button>
        </div>
      </section>

      <section>
        <h2>Fake Harness Stream (R8)</h2>
        <div>
          <label>
            Seed{' '}
            <input
              type="number"
              value={seed()}
              onInput={(e) => setSeed(Number(e.currentTarget.value))}
            />
          </label>
          <label>
            Tokens/s{' '}
            <input
              type="number"
              value={tokensPerSec()}
              onInput={(e) => setTokensPerSec(Number(e.currentTarget.value))}
            />
          </label>
          <label>
            Max tokens{' '}
            <input
              type="number"
              value={maxTokens()}
              onInput={(e) => setMaxTokens(Number(e.currentTarget.value))}
            />
          </label>
          <button type="button" onClick={() => void runFake()}>
            Run Fake Stream
          </button>
        </div>
        <pre>{streamOut()}</pre>
      </section>

      <section>
        <h2>PTY (Phase 4 / R9)</h2>
        <p>ConPTY / WSL resize spike wires in Phase 4.</p>
      </section>

      {errorText() ? <p role="alert">Error: {errorText()}</p> : null}
    </main>
  );
}
