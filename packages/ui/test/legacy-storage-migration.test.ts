import { describe, expect, test } from 'bun:test';
import { migrateLegacyLocalStorageKeys } from '../src/lib/legacy-storage-migration';

describe('migrateLegacyLocalStorageKeys', () => {
  test('copies legacy uraura.* keys to usagii.* without overwriting existing usagii.* values', () => {
    const map = new Map<string, string>([
      ['uraura.theme.mode.v1', 'dark'],
      ['uraura.layout.v1', '{"left":260}'],
      ['usagii.layout.v1', '{"left":320}'],
      ['uraura.threadTitles', '{"t1":"Hello"}'],
    ]);
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };

    migrateLegacyLocalStorageKeys(storage);

    expect(map.get('usagii.theme.mode.v1')).toBe('dark');
    expect(map.get('usagii.layout.v1')).toBe('{"left":320}');
    expect(map.get('usagii.threadTitles')).toBe('{"t1":"Hello"}');
    expect(map.has('usagii.browser.settings.v1')).toBe(false);
  });

  function enumerableStorage(map: Map<string, string>) {
    return {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
      get length() {
        return map.size;
      },
      key: (i: number) => [...map.keys()][i] ?? null,
    };
  }

  test('copies dynamic uraura.composer.v1:<workspace> keys to usagii.composer.v1:<workspace>', () => {
    const map = new Map<string, string>([
      ['uraura.composer.v1:ws-1', '{"model":"a"}'],
      ['uraura.composer.v1:C:\\repo\\two', '{"model":"b"}'],
      ['uraura.unrelated:ws-1', 'x'],
    ]);

    migrateLegacyLocalStorageKeys(enumerableStorage(map));

    expect(map.get('usagii.composer.v1:ws-1')).toBe('{"model":"a"}');
    expect(map.get('usagii.composer.v1:C:\\repo\\two')).toBe('{"model":"b"}');
    expect(map.has('usagii.unrelated:ws-1')).toBe(false);
    expect(map.get('uraura.composer.v1:ws-1')).toBe('{"model":"a"}');
  });

  test('never overwrites an existing usagii.composer.v1:<workspace> value', () => {
    const map = new Map<string, string>([
      ['uraura.composer.v1:ws-1', '{"model":"legacy"}'],
      ['usagii.composer.v1:ws-1', '{"model":"current"}'],
    ]);

    migrateLegacyLocalStorageKeys(enumerableStorage(map));

    expect(map.get('usagii.composer.v1:ws-1')).toBe('{"model":"current"}');
  });
});
