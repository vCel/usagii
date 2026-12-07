import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import { AhpHost } from '../src/ahp/host';
import { SequenceLedger } from '../src/ahp/ledger';
import { AHP_PIPE_SUFFIX, AhpPipeTransport } from '../src/ahp/pipe-transport';
import { runMigrations } from '../src/db/migrations';
import { MIGRATIONS } from '../src/db/migrations/index';
import {
  applyPipeDacl,
  canonicalTrustees,
  currentProcessSid,
  daclTrustees,
  isOwnerOnlyDacl,
  ownerOnlySddl,
  PipeDaclError,
  printedUserTrustee,
  readPipeDacl,
} from '../src/ipc/pipe-dacl';
import { PrivateKeyPipeServer } from '../src/ipc/private-key-server';
import { EnginePipeServer } from '../src/pipe-server';

const FORBIDDEN = ['WD', 'AN', 'BA', 'AU', 'BU', 'IU', 'NU'];
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

const pipe = (tag: string) => `\\\\.\\pipe\\usagii-dacl-test-${tag}-${randomUUID()}`;

function connectMany(path: string, count: number): Promise<net.Socket[]> {
  return Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<net.Socket>((resolve, reject) => {
          const socket = net.connect(path, () => resolve(socket));
          socket.once('error', reject);
          cleanups.push(() => socket.destroy());
        }),
    ),
  );
}

function expectOwnerOnly(path: string, sid: string): void {
  const sddl = readPipeDacl(path);
  expect(isOwnerOnlyDacl(sddl, sid)).toBe(true);
  for (const trustee of daclTrustees(sddl)) expect(FORBIDDEN).not.toContain(trustee);
}

describe.skipIf(process.platform !== 'win32')('owner-only named-pipe DACL', () => {
  const sid = currentProcessSid();

  test('the libuv default descriptor really grants Everyone and Anonymous read (the gap)', async () => {
    const path = pipe('default');
    const server = net.createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(path, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const trustees = daclTrustees(readPipeDacl(path));
    expect(trustees).toContain('WD');
    expect(trustees).toContain('AN');
  });

  test('v1 engine pipe: owner-only after listen and across later instances', async () => {
    const server = new EnginePipeServer({ pipeName: pipe('v1') });
    await server.listen();
    cleanups.push(() => server.close());
    const path = (server as unknown as { pipeName: string }).pipeName;
    expectOwnerOnly(path, sid);
    await connectMany(path, 10);
    expectOwnerOnly(path, sid);
  });

  test('AHP pipe: owner-only after listen and across later instances', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS);
    const host = new AhpHost(new SequenceLedger(db, 'dacl'), {
      handle: () => ({ status: 'ok', events: [] }),
    });
    const transport = new AhpPipeTransport({ pipeName: `${pipe('ahp')}${AHP_PIPE_SUFFIX}`, host });
    await transport.listen();
    cleanups.push(() => db.close());
    cleanups.push(() => host.dispose());
    cleanups.push(() => transport.close());
    expectOwnerOnly(transport.pipeName, sid);
    await connectMany(transport.pipeName, 10);
    expectOwnerOnly(transport.pipeName, sid);
  });

  test('private-key pipe: owner-only after listen and across later instances', async () => {
    const server = new PrivateKeyPipeServer({ pipeName: pipe('pk'), onKey: () => false });
    await server.listen();
    cleanups.push(() => server.close());
    expectOwnerOnly(server.pipeName, sid);
    await connectMany(server.pipeName, 5);
    expectOwnerOnly(server.pipeName, sid);
  });

  test('a DACL that does not name the caller is enforced: the open is refused', async () => {
    const path = pipe('mismatch');
    const server = net.createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(path, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    applyPipeDacl(path, 'D:P(A;;GA;;;SY)'); // LocalSystem only: our SID is now a mismatch
    expect(() => readPipeDacl(path)).toThrow(new PipeDaclError('open_failed_5'));
    const refused = await new Promise<string>((resolve) => {
      const socket = net.connect(path, () => resolve('connected'));
      socket.once('error', (error) => resolve((error as NodeJS.ErrnoException).code ?? 'error'));
    });
    expect(refused).not.toBe('connected');
  });
});

describe('DACL helpers', () => {
  test('only well-formed SIDs produce an owner-only SDDL', () => {
    expect(ownerOnlySddl('S-1-5-21-1-2-3-1001')).toBe(
      'D:P(A;;GA;;;SY)(A;;GA;;;S-1-5-21-1-2-3-1001)',
    );
    expect(() => ownerOnlySddl('S-1-5-21-1)(A;;GA;;;WD')).toThrow(PipeDaclError);
    expect(() => ownerOnlySddl('')).toThrow(PipeDaclError);
  });

  test('verification rejects unprotected, widened or wrong-user DACLs', () => {
    const me = 'S-1-5-21-1-2-3-1001';
    expect(isOwnerOnlyDacl(`D:P(A;;FA;;;SY)(A;;FA;;;${me})`, me)).toBe(true);
    expect(isOwnerOnlyDacl(`D:(A;;FA;;;SY)(A;;FA;;;${me})`, me)).toBe(false);
    expect(isOwnerOnlyDacl(`D:P(A;;FA;;;SY)(A;;FA;;;${me})(A;;FR;;;WD)`, me)).toBe(false);
    expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;S-1-5-21-9-9-9-1002)', me)).toBe(false);
  });

  // Windows prints the built-in Administrator account (RID 500; GitHub's hosted runner) as the alias `LA`.
  describe('SDDL aliases for the current user', () => {
    const admin = 'S-1-5-21-1-2-3-500';

    test('the alias the OS printed for the user is accepted, and only that one', () => {
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;LA)', admin, 'LA')).toBe(true);
      expect(isOwnerOnlyDacl(`D:P(A;;FA;;;SY)(A;;FA;;;${admin})`, admin, 'LA')).toBe(true);
      // An alias nobody confirmed for this user is not trusted.
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;LA)', admin, admin)).toBe(false);
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;LG)', admin, 'LA')).toBe(false);
    });

    test('an alias never widens the rule: still exactly SY plus the user, protected', () => {
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;LA)(A;;FR;;;WD)', admin, 'LA')).toBe(false);
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;BA)', admin, 'LA')).toBe(false);
      expect(isOwnerOnlyDacl('D:(A;;FA;;;SY)(A;;FA;;;LA)', admin, 'LA')).toBe(false);
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;LA)', admin, 'LA')).toBe(false);
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;SY)(A;;FA;;;SY)', admin, 'LA')).toBe(false);
      expect(isOwnerOnlyDacl('D:P(A;;FA;;;LA)(A;;FA;;;LA)', admin, 'LA')).toBe(false);
    });
  });
});

describe.skipIf(process.platform !== 'win32')('DACL trustees as the OS prints them', () => {
  test('canonicalTrustees reflects Windows aliasing, and the user form matches the read-back', async () => {
    const sid = currentProcessSid();
    const printed = printedUserTrustee(sid);
    // Either the SID itself or a two-letter SDDL alias; never anything else.
    expect(printed === sid || /^[A-Z]{2}$/.test(printed)).toBe(true);
    expect(canonicalTrustees(ownerOnlySddl(sid))).toEqual(['SY', printed]);

    const path = pipe('printed');
    const server = net.createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(path, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    applyPipeDacl(path, ownerOnlySddl(sid));
    expect(daclTrustees(readPipeDacl(path))).toEqual(['SY', printed]);
  });
});
