import { describe, expect, test } from 'bun:test';
import { parseArgs, sanitizeInstanceName } from './tauri-dev-isolated';

describe('tauri-dev-isolated', () => {
  test('sanitizeInstanceName normalizes and bounds slugs', () => {
    expect(sanitizeInstanceName('  Feat/My Branch! ')).toBe('feat-my-branch');
    expect(sanitizeInstanceName('///')).toBe('worktree');
    expect(sanitizeInstanceName('a'.repeat(50)).length).toBe(32);
  });

  test('parseArgs extracts flags and passthrough arguments', () => {
    expect(
      parseArgs(['--name', 'wt-1', '--port', '1430', '--profile-db', 'C:\\tmp\\p.db', '--', '-v']),
    ).toEqual({
      name: 'wt-1',
      port: 1430,
      profileDb: 'C:\\tmp\\p.db',
      passthrough: ['-v'],
    });
  });

  test('parseArgs rejects invalid ports and missing values', () => {
    expect(() => parseArgs(['--port', '80'])).toThrow('--port');
    expect(() => parseArgs(['--name'])).toThrow('--name');
  });
});
