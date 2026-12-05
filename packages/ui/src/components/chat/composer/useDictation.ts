import { type Accessor, createSignal, onCleanup } from 'solid-js';

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0?: { readonly transcript: string };
}

interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: ArrayLike<RecognitionResult>;
}

interface Recognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onend: (() => void) | null;
  onerror: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export interface Dictation {
  supported: boolean;
  listening: Accessor<boolean>;
  start: () => void;
  stop: () => void;
  toggle: () => void;
}

export function useDictation(onText: (transcript: string) => void): Dictation {
  const browser = typeof window === 'undefined' ? undefined : (window as SpeechWindow);
  const Constructor = browser?.SpeechRecognition ?? browser?.webkitSpeechRecognition;
  const [listening, setListening] = createSignal(false);
  let recognition: Recognition | undefined;

  function finish(session: Recognition) {
    if (recognition !== session) return;
    recognition = undefined;
    session.onresult = null;
    session.onend = null;
    session.onerror = null;
    setListening(false);
  }

  function start() {
    if (typeof Constructor !== 'function' || recognition) return;
    try {
      const session = new Constructor();
      recognition = session;
      session.continuous = true;
      session.interimResults = false;
      session.lang = browser?.document.documentElement.lang || browser?.navigator.language || '';
      session.onresult = (event) => {
        const transcripts: string[] = [];
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          const text = result?.isFinal ? result[0]?.transcript.trim() : undefined;
          if (text) transcripts.push(text);
        }
        if (transcripts.length > 0) onText(transcripts.join(' '));
      };
      session.onend = () => finish(session);
      session.onerror = () => finish(session);
      setListening(true);
      session.start();
    } catch {
      if (recognition) finish(recognition);
    }
  }

  function stop() {
    const session = recognition;
    if (!session || !listening()) return;
    setListening(false);
    try {
      session.stop();
    } catch {
      finish(session);
    }
  }

  onCleanup(() => {
    const session = recognition;
    if (!session) return;
    finish(session);
    try {
      session.abort();
    } catch {
      // The browser may have already ended the session.
    }
  });

  return {
    supported: typeof Constructor === 'function',
    listening,
    start,
    stop,
    toggle: () => (listening() ? stop() : start()),
  };
}
