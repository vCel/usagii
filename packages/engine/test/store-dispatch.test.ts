import { describe, expect, test } from 'bun:test';
import { DbError } from '../src/db/errors';
import { callStoreMethod } from '../src/db/store-dispatch';

function makeStore() {
  const calls: unknown[] = [];
  return {
    calls,
    store: {
      label: 'not callable',
      echo(input: unknown) {
        calls.push(input);
        return { got: input, self: this === undefined ? null : 'bound' };
      },
    },
  };
}

describe('callStoreMethod', () => {
  test('calls an own store method with the input and the store as `this`', () => {
    const { store, calls } = makeStore();
    expect(callStoreMethod(store, 'echo', 7, 'threadOp')).toEqual({ got: 7, self: 'bound' });
    expect(calls).toEqual([7]);
  });

  test('refuses inherited, unknown and non-function members as malformed', () => {
    const { store, calls } = makeStore();
    for (const method of [
      'constructor',
      '__proto__',
      'toString',
      'valueOf',
      'hasOwnProperty',
      '__defineGetter__',
      'missing',
      'label',
    ]) {
      let caught: unknown;
      try {
        callStoreMethod(store, method, {}, 'threadOp');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(DbError);
      expect((caught as DbError).code).toBe('malformed');
    }
    expect(calls).toEqual([]);
  });

  test('a method inherited from a prototype is not callable even if it is a function', () => {
    const proto = { secret: () => 'leaked' };
    const store = Object.create(proto) as Record<string, unknown>;
    expect(() => callStoreMethod(store, 'secret', null, 'contextOp')).toThrow(DbError);
  });
});
