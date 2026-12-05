import { expect, test } from 'bun:test';
import { decodeMessage, encodeMessage, ProtocolError } from '@usagii/shared';
import { ENGINE_VERSION, helloAck } from '../src/hello';

test('helloAck builds a valid hello.ack that round-trips through the shared protocol', () => {
  const msg = helloAck('m1', 4242);
  expect(msg).toEqual({
    v: 1,
    id: 'm1',
    type: 'hello.ack',
    payload: { engineVersion: ENGINE_VERSION, pid: 4242, buildStamp: 'dev' },
  });
  expect(decodeMessage(encodeMessage(msg))).toEqual(msg);
});

test('helloAck with an invalid pid is refused on encode', () => {
  expect(() => encodeMessage(helloAck('m1', 0))).toThrow(ProtocolError);
});
