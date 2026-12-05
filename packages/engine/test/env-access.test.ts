import { describe, expect, test } from 'bun:test';
import { legacyEnvName, readEnvWithLegacy } from '../src/adapters/env-access';

function fakeEnv(values: Record<string, string | undefined>) {
  const reads: string[] = [];
  const read = (name: string): string | undefined => {
    reads.push(name);
    return values[name];
  };
  return { read, reads };
}

describe('readEnvWithLegacy', () => {
  test('maps USAGII_* to URAURA_* and leaves other names alone', () => {
    expect(legacyEnvName('USAGII_PIPE_NAME')).toBe('URAURA_PIPE_NAME');
    expect(legacyEnvName('LOCALAPPDATA')).toBeNull();
  });

  test('the new name wins when set', () => {
    const env = fakeEnv({ USAGII_PIPE_NAME: 'new', URAURA_PIPE_NAME: 'old' });
    expect(readEnvWithLegacy('USAGII_PIPE_NAME', env.read)).toBe('new');
    expect(env.reads).toEqual(['USAGII_PIPE_NAME']);
  });

  test('falls back to the URAURA_ equivalent when the new name is unset', () => {
    const env = fakeEnv({ URAURA_LOCK_NAME: 'old' });
    expect(readEnvWithLegacy('USAGII_LOCK_NAME', env.read)).toBe('old');
    expect(env.reads).toEqual(['USAGII_LOCK_NAME', 'URAURA_LOCK_NAME']);
  });

  test('an empty new value still wins (only unset falls back)', () => {
    const env = fakeEnv({ USAGII_SUBAGENTS: '', URAURA_SUBAGENTS: '1' });
    expect(readEnvWithLegacy('USAGII_SUBAGENTS', env.read)).toBe('');
  });

  test('returns undefined when neither is set and never maps non-USAGII names', () => {
    const env = fakeEnv({});
    expect(readEnvWithLegacy('USAGII_PIPE_NAME', env.read)).toBeUndefined();
    expect(readEnvWithLegacy('USERNAME', env.read)).toBeUndefined();
    expect(env.reads).toEqual(['USAGII_PIPE_NAME', 'URAURA_PIPE_NAME', 'USERNAME']);
  });

  test('reads process.env by default', () => {
    const prevNew = process.env.USAGII_ENV_ACCESS_TEST;
    const prevOld = process.env.URAURA_ENV_ACCESS_TEST;
    try {
      delete process.env.USAGII_ENV_ACCESS_TEST;
      process.env.URAURA_ENV_ACCESS_TEST = 'legacy';
      expect(readEnvWithLegacy('USAGII_ENV_ACCESS_TEST')).toBe('legacy');
    } finally {
      if (prevNew === undefined) delete process.env.USAGII_ENV_ACCESS_TEST;
      else process.env.USAGII_ENV_ACCESS_TEST = prevNew;
      if (prevOld === undefined) delete process.env.URAURA_ENV_ACCESS_TEST;
      else process.env.URAURA_ENV_ACCESS_TEST = prevOld;
    }
  });
});
