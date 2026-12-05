import type {
  AdapterCapabilities,
  AdapterContract,
  AdapterEvent,
  SettleResult,
  StopStatus,
  TurnInput,
  TurnPolicy,
} from '../contract';
import { mulberry32 } from './rng';

export interface FakeAdapterOptions {
  readonly seed: number;
  readonly tokenCount: number;
  /** Target output tokens per second (e.g. 100 for M1/M10 load tests). Must be > 0. */
  readonly tokensPerSec: number;
  /** Optional deterministic scripted chunks for GenUI integration tests. */
  readonly scriptedChunks?: readonly string[];
}

const VOCAB = [
  'alpha ',
  'bravo ',
  'charlie ',
  'delta ',
  'echo ',
  'foxtrot ',
  'golf ',
  'hotel ',
  'india ',
  'juliet ',
  'kilo ',
  'lima ',
  'mike ',
  'november ',
  'oscar ',
  'papa ',
] as const;

/**
 * Deterministic fake harness using the officialBinary route shape (R8).
 * Never reads env vars or credential files.
 */
export function createFakeAdapter(options: FakeAdapterOptions): AdapterContract {
  if (!Number.isFinite(options.tokensPerSec) || options.tokensPerSec <= 0) {
    throw new RangeError('tokensPerSec must be a positive finite number');
  }
  if (!Number.isInteger(options.tokenCount) || options.tokenCount < 0) {
    throw new RangeError('tokenCount must be a non-negative integer');
  }

  let stopRequested = false;
  let running = false;
  let outcome: 'completed' | 'stopped' = 'completed';
  let inputTokens = 0;
  let outputTokens = 0;
  let wakeStop: (() => void) | undefined;

  const sleepOrStop = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (stopRequested || ms <= 0) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        wakeStop = undefined;
        resolve();
      }, ms);
      wakeStop = () => {
        clearTimeout(timer);
        wakeStop = undefined;
        resolve();
      };
    });

  return {
    async probe(): Promise<AdapterCapabilities> {
      return {
        routeKind: 'officialBinary',
        observableTurnEnd: true,
        toolIntents: false,
        enforceableReadOnly: true,
        modelSelection: true,
        systemPrefixControl: true,
        images: false,
        usage: true,
        nativeApprovals: false,
      };
    },

    async *start(turnInput: TurnInput, policy: TurnPolicy): AsyncIterable<AdapterEvent> {
      stopRequested = false;
      running = true;
      outcome = 'completed';
      inputTokens = Math.max(1, turnInput.prompt.trim().split(/\s+/).length);
      outputTokens = 0;

      const rng = mulberry32(turnInput.seed ?? options.seed);
      const limit =
        policy.maxTokens !== undefined
          ? Math.min(options.tokenCount, policy.maxTokens)
          : options.tokenCount;
      const delayMs = 1000 / options.tokensPerSec;

      try {
        if (options.scriptedChunks) {
          for (let i = 0; i < options.scriptedChunks.length; i++) {
            if (stopRequested) {
              outcome = 'stopped';
              yield { kind: 'done', reason: 'stopped' };
              return;
            }
            const text = options.scriptedChunks[i] ?? '';
            outputTokens++;
            yield { kind: 'text', text, tokenIndex: i };
          }
          outcome = stopRequested ? 'stopped' : 'completed';
          yield { kind: 'done', reason: outcome };
          return;
        }
        for (let i = 0; i < limit; i++) {
          if (stopRequested) {
            outcome = 'stopped';
            yield { kind: 'done', reason: 'stopped' };
            return;
          }
          const idx = Math.floor(rng() * VOCAB.length);
          const text = VOCAB[idx] ?? 'alpha ';
          outputTokens++;
          yield { kind: 'text', text, tokenIndex: i };
          if (i + 1 < limit) {
            await sleepOrStop(delayMs);
          }
        }
        outcome = stopRequested ? 'stopped' : 'completed';
        yield { kind: 'done', reason: outcome };
      } finally {
        running = false;
      }
    },

    async requestStop(): Promise<StopStatus> {
      if (!running) {
        return { stopped: false, reason: 'already_done' };
      }
      stopRequested = true;
      wakeStop?.();
      return { stopped: true, reason: 'requested' };
    },

    async settle(): Promise<SettleResult> {
      return {
        outcome,
        observedEffects: [],
        usage: {
          inputTokens,
          outputTokens,
          provenance: 'reported',
        },
      };
    },
  };
}
