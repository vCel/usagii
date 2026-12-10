import { describe, expect, test } from 'bun:test';
import { windowsCmdExe } from '../src/process/windows-cmd';

describe('windowsCmdExe', () => {
  test('builds cmd.exe from the queried system directory', () => {
    expect(windowsCmdExe(() => 'D:\\Win\\System32')).toBe('D:\\Win\\System32\\cmd.exe');
    expect(windowsCmdExe(() => 'D:\\Win\\System32\\')).toBe('D:\\Win\\System32\\cmd.exe');
  });

  test('falls back to the default system directory, never to the environment', () => {
    const saved = process.env.ComSpec;
    process.env.ComSpec = 'C:\\evil\\cmd.exe';
    try {
      expect(windowsCmdExe(() => null)).toBe('C:\\Windows\\System32\\cmd.exe');
      expect(windowsCmdExe()).not.toBe('C:\\evil\\cmd.exe');
      expect(windowsCmdExe()).toMatch(/^[A-Za-z]:\\.+\\cmd\.exe$/);
    } finally {
      if (saved === undefined) delete process.env.ComSpec;
      else process.env.ComSpec = saved;
    }
  });
});
