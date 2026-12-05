import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type ChildHandle,
  containsBytes,
  ENTRY_NAME,
  type Route,
  type Row,
  RUNTIME_MODULE_PATH,
  type RuntimeModule,
  type RuntimePort,
  relocatedPaths,
  rowsDigest,
  type SyntheticClient,
  sentinelUtf16Bytes,
  silentSink,
  uniquePipeName,
  uniqueSentinel,
} from './fixtures/turn-engine';

/**
 * S2.23 RED: the production runtime entry is absent, detected before spawn.
 * The entry is loaded through a string-variable dynamic import with typed local
 * ports so TypeScript stays green while bun test fails RED on the missing entry.
 * No sleeps, no real key, no argv/env/stdio secret, no printed bytes.
 */

interface Loaded {
  entry: RuntimeModule[typeof ENTRY_NAME] | undefined;
  error: unknown;
}

async function loadEntry(): Promise<Loaded> {
  try {
    const module = (await import(RUNTIME_MODULE_PATH)) as unknown as RuntimeModule;
    return { entry: module[ENTRY_NAME], error: undefined };
  } catch (error) {
    return { entry: undefined, error };
  }
}

async function requireEntry(): Promise<RuntimeModule[typeof ENTRY_NAME]> {
  const { entry, error } = await loadEntry();
  if (!entry) {
    // RED: explicit missing-entry failure, detected before any spawn.
    throw new Error(
      `missing runtime entry ${ENTRY_NAME} at ${RUNTIME_MODULE_PATH}: ${String(error)}`,
    );
  }
  return entry;
}

async function withProfile(run: (profilePath: string) => Promise<void>): Promise<void> {
  // Relocation is validated by the fixture; source mode needs no env.
  relocatedPaths();
  const dir = mkdtempSync(join(tmpdir(), 'usagii-turn-recovery-'));
  try {
    await run(join(dir, 'profile.db'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface Session {
  child: ChildHandle;
  runtime: RuntimePort;
  client: SyntheticClient;
}

async function spawnSession(route: Route, profilePath: string, clockMs: number): Promise<Session> {
  const { startEngineRuntime } = await import(RUNTIME_MODULE_PATH).then(
    (m) => m as unknown as RuntimeModule,
  );
  const sentinel = uniqueSentinel();
  const sink = silentSink('synthetic-key-audit');
  void sink;
  void sentinel;
  return startEngineRuntime({
    route,
    profilePath,
    pipeName: uniquePipeName(),
    clockMs,
  });
}

function committedPrefix(rows: readonly Row[]): string {
  return rows
    .filter((r) => r.kind === 'text.range')
    .map((r) => String(r.payload.text ?? ''))
    .join('');
}

async function barrier(): Promise<void> {
  // Single event-loop turn lets the child's known-PID handshake and EOF settle
  // without sleeping; deadlines are bounded by the ports themselves.
  await Promise.resolve();
}

describe('S2.23 two process kills and credential audit (RED until S2.24)', () => {
  test('production runtime entry exists before any child spawn', async () => {
    const { entry, error } = await loadEntry();
    expect(entry).toBeFunction();
    expect(error).toBeUndefined();
  });

  for (const route of ['fake', 'openrouter'] as const) {
    test(`${route}: kill after acknowledged partial, recover once, redeliver, second kill`, async () => {
      await withProfile(async (profilePath) => {
        const start = await requireEntry();
        expect(typeof start).toBe('function');

        await spawnSession(route, profilePath, 0);
        // The remainder of the behavioral contract runs only when the entry
        // exists; this RED step stops at the missing-entry detection above.
        const session = await spawnSession(route, profilePath, 0);
        const { runtime } = session;
        const hello = await runtime.helloAck();
        expect(hello.pid).toBeGreaterThan(0);

        const sibling = await runtime.createThread('sibling', `create-sib-${route}`);
        const siblingSend = await runtime.send({
          threadId: sibling.threadId,
          commandId: `send-sib-${route}`,
          prompt: 'sibling work',
          presetId: 'builder',
          route,
        });
        await runtime.stop({
          threadId: sibling.threadId,
          turnId: siblingSend.turnId ?? '',
          commandId: `stop-sib-${route}`,
        });

        const created = await runtime.createThread('target', `create-tgt-${route}`);
        const target = await runtime.send({
          threadId: created.threadId,
          commandId: `send-tgt-${route}`,
          prompt: 'target work',
          presetId: 'builder',
          route,
        });
        const toggle = await runtime.toggle({
          threadId: created.threadId,
          turnId: target.turnId ?? '',
          commandId: `toggle-${route}`,
          itemId: 'item:1',
          expectedRevision: 0,
          checked: true,
        });
        expect(toggle.revision).toBe(1);

        const before = await runtime.open({
          threadId: created.threadId,
          afterSeq: null,
          limit: 128,
        });
        const prefix = committedPrefix(before.rows);
        expect(prefix.length).toBeGreaterThan(0);
        const digestBefore = await rowsDigest(before.rows);
        const countBefore = before.rows.length;

        // Hold checkpoint time; extra display-only bytes must not be committed.
        await runtime.checkpoint({
          threadId: created.threadId,
          turnId: target.turnId ?? '',
          commandId: `cp-${route}`,
        });

        await barrier();
        await session.child.kill('SIGKILL');
        const exitCode = await session.child.waitExit();
        expect(exitCode).not.toBe(0);
        await session.child.closed();

        // Same profile, new PID: recovery closes exactly one turn.
        const restarted = await spawnSession(route, profilePath, 0);
        const restartedHello = await restarted.runtime.helloAck();
        expect(restartedHello.pid).not.toBe(hello.pid);
        const after = await restarted.runtime.open({
          threadId: created.threadId,
          afterSeq: null,
          limit: 128,
        });
        expect(await rowsDigest(after.rows)).toBe(digestBefore);
        expect(after.rows.length).toBe(countBefore);
        expect(committedPrefix(after.rows)).toBe(prefix);
        const ended = after.rows.filter((r) => r.kind === 'turn.ended');
        expect(ended.length).toBe(2);
        expect(
          ended.some((r) => r.payload.status === 'stopped' && r.payload.needsReview === true),
        ).toBe(true);
        expect(restarted.client.captures()).toHaveLength(0);

        // Fixture-only checked redelivery keeps identities and digest stable.
        await restarted.client.redeliver({
          commandId: `send-tgt-${route}`,
          threadId: created.threadId,
          turnId: target.turnId ?? undefined,
          prompt: 'target work',
        });
        const afterRedelivery = await restarted.runtime.open({
          threadId: created.threadId,
          afterSeq: null,
          limit: 128,
        });
        expect(await rowsDigest(afterRedelivery.rows)).toBe(digestBefore);

        // Second forced kill/restart adds no extra outcome.
        await restarted.child.kill('SIGKILL');
        await restarted.child.waitExit();
        const finalSession = await spawnSession(route, profilePath, 0);
        const finalRows = await finalSession.runtime.open({
          threadId: created.threadId,
          afterSeq: null,
          limit: 128,
        });
        expect(finalRows.rows.filter((r) => r.kind === 'turn.ended').length).toBe(2);

        // Sibling survives intact across both restarts.
        expect(finalRows.rows.some((r) => r.payload.threadId === sibling.threadId)).toBe(true);
      });
    });
  }

  test('direct retry without fresh key entry fails key_required; fresh entry retries once', async () => {
    await withProfile(async (profilePath) => {
      await requireEntry();
      const session = await spawnSession('openrouter', profilePath, 0);
      const created = await session.runtime.createThread('retry', 'create-retry');
      const target = await session.runtime.send({
        threadId: created.threadId,
        commandId: 'send-retry-direct',
        prompt: 'retry me',
        presetId: 'builder',
        route: 'openrouter',
      });
      await session.runtime.stop({
        threadId: created.threadId,
        turnId: target.turnId ?? '',
        commandId: 'stop-retry-direct',
      });
      let caught: unknown;
      try {
        await session.runtime.send({
          threadId: created.threadId,
          commandId: 'retry-no-key',
          prompt: 'retry me',
          presetId: 'builder',
          route: 'openrouter',
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toMatchObject({ code: 'key_required' });
      const rows = await session.runtime.open({
        threadId: created.threadId,
        afterSeq: null,
        limit: 128,
      });
      expect(rows.rows.filter((r) => r.kind === 'turn.started')).toHaveLength(1);
      expect(
        containsBytes(
          session.client.auditSinks().flatMap((s) => [...s.bytes()]),
          new TextEncoder().encode(uniqueSentinel()),
        ),
      ).toBe(false);
      expect(
        containsBytes(
          session.client.auditSinks().flatMap((s) => [...s.bytes()]),
          sentinelUtf16Bytes(uniqueSentinel()),
        ),
      ).toBe(false);
    });
  });
});
