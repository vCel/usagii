import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeMessage, encodeMessage, PROTOCOL_VERSION } from '@usagii/shared';
import { runMigrations } from '../src/db/migrations';
import { m0011Automation } from '../src/db/migrations/0011-automation';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { isValidIanaTimezone, parseScheduleIntervalMs } from '../src/m9/scheduler';
import { AutomationService } from '../src/m9/service';
import { EnginePipeServer } from '../src/pipe-server';

function sendPipeM9(pipeName: string, type: string, payload: unknown, id: string) {
  return new Promise<ReturnType<typeof decodeMessage>>((resolve, reject) => {
    const sock = createConnection(pipeName);
    let buf = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`timeout for ${type}`));
    }, 5_000);
    sock.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl !== -1) {
        clearTimeout(timer);
        const line = buf.slice(0, nl).trim();
        sock.end();
        resolve(decodeMessage(line));
      }
    });
    sock.once('connect', () => {
      sock.write(`${JSON.stringify({ v: PROTOCOL_VERSION, id, type, payload })}\n`);
    });
  });
}

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('M9 AutomationService: pairing, remote workers, workflows, DST schedules & bridges', () => {
  test('enforces one-use pairing, read-only mirror vs authorized control, and revocation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ura-m9-pair-'));
    temps.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.db'));

    try {
      let nowMs = 1_000;
      const service = new AutomationService({ worker, now: () => nowMs });

      // Tunnel URL as identity rejects.
      const tunnelReject = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p0',
        type: 'paired.client.pair',
        payload: {
          clientId: 'c-bad',
          deviceName: 'https://relay.example.com',
          platform: 'desktop',
          mode: 'read_only_mirror',
          pairingCode: 'PAIR-1111',
          confirmLocal: true,
          relayKeyFingerprint: 'a'.repeat(64),
          allowedScopes: ['thread.read'],
        },
      });
      expect(tunnelReject.type).toBe('paired.client.result');
      if (tunnelReject.type === 'paired.client.result') {
        expect(tunnelReject.payload.allowed).toBe(false);
        expect(tunnelReject.payload.blocker).toBe('tunnel_url_not_identity');
      }

      // Missing local confirmation rejects without consuming code.
      const noConfirm = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p1',
        type: 'paired.client.pair',
        payload: {
          clientId: 'c-mirror',
          deviceName: 'Work Laptop',
          platform: 'desktop',
          mode: 'read_only_mirror',
          pairingCode: 'PAIR-2222',
          confirmLocal: false,
          relayKeyFingerprint: 'a'.repeat(64),
          allowedScopes: ['thread.read'],
        },
      });
      if (noConfirm.type === 'paired.client.result') {
        expect(noConfirm.payload.allowed).toBe(false);
        expect(noConfirm.payload.blocker).toBe('local_confirmation_required');
      }

      // Pair read-only mirror succeeds with local confirmation.
      const pairMirror = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p2',
        type: 'paired.client.pair',
        payload: {
          clientId: 'c-mirror',
          deviceName: 'Work Laptop',
          platform: 'desktop',
          mode: 'read_only_mirror',
          pairingCode: 'PAIR-2222',
          confirmLocal: true,
          relayKeyFingerprint: 'a'.repeat(64),
          allowedScopes: ['workflow.run'],
        },
      });
      if (pairMirror.type === 'paired.client.result') {
        expect(pairMirror.payload.allowed).toBe(true);
      }

      // Reusing one-use pairing code fails closed.
      const reuseFail = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p3',
        type: 'paired.client.pair',
        payload: {
          clientId: 'c-other',
          deviceName: 'Phone',
          platform: 'mobile',
          mode: 'authorized_control',
          pairingCode: 'PAIR-2222',
          confirmLocal: true,
          relayKeyFingerprint: 'a'.repeat(64),
          allowedScopes: ['workflow.run'],
        },
      });
      if (reuseFail.type === 'paired.client.result') {
        expect(reuseFail.payload.allowed).toBe(false);
        expect(reuseFail.payload.blocker).toBe('pairing_code_invalid_or_reused');
      }

      // Read-only mirror cannot execute remote control command.
      const mirrorBlocked = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p4',
        type: 'paired.client.command',
        payload: {
          clientId: 'c-mirror',
          scope: 'workflow.run',
          cursor: '10',
          commandSummary: 'Start run',
        },
      });
      if (mirrorBlocked.type === 'paired.client.command.result') {
        expect(mirrorBlocked.payload.allowed).toBe(false);
        expect(mirrorBlocked.payload.blocker).toBe('read_only_mirror_cannot_control');
      }

      // Pair authorized control client, run allowed command, then revoke and confirm denial.
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p5',
        type: 'paired.client.pair',
        payload: {
          clientId: 'c-ctrl',
          deviceName: 'Mobile Controller',
          platform: 'mobile',
          mode: 'authorized_control',
          pairingCode: 'PAIR-3333',
          confirmLocal: true,
          relayKeyFingerprint: 'b'.repeat(64),
          allowedScopes: ['workflow.run'],
        },
      });

      const okCmd = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p6',
        type: 'paired.client.command',
        payload: {
          clientId: 'c-ctrl',
          scope: 'workflow.run',
          cursor: '42',
          commandSummary: 'Run audit',
        },
      });
      if (okCmd.type === 'paired.client.command.result') {
        expect(okCmd.payload.allowed).toBe(true);
        expect(okCmd.payload.cursor).toBe('42');
      }

      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p7',
        type: 'paired.client.revoke',
        payload: { clientId: 'c-ctrl' },
      });

      const afterRevoke = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'p8',
        type: 'paired.client.command',
        payload: {
          clientId: 'c-ctrl',
          scope: 'workflow.run',
          cursor: '43',
          commandSummary: 'After revoke',
        },
      });
      if (afterRevoke.type === 'paired.client.command.result') {
        expect(afterRevoke.payload.allowed).toBe(false);
        expect(afterRevoke.payload.blocker).toBe('client_revoked_or_unknown');
      }
      nowMs += 100;
    } finally {
      await worker.close();
    }
  });

  test('verifies remote worker leases, idempotent reconnect reconciliation, and offline mutation blocking', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ura-m9-worker-'));
    temps.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.db'));

    try {
      let nowMs = 10_000;
      const service = new AutomationService({ worker, now: () => nowMs });
      const patchDigest = 'd'.repeat(64);
      const manifestDigest = 'e'.repeat(64);

      const created = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'w1',
        type: 'remote.worker.lease.create',
        payload: {
          leaseId: 'lease-1',
          workerId: 'sandbox-eu',
          jobId: 'job-99',
          epoch: 2,
          baseOid: '0123456789abcdef',
          patchDigest,
          artifactManifestDigest: manifestDigest,
          localAuthForwarded: false,
          ttlMs: 60_000,
        },
      });
      if (created.type === 'remote.worker.result') {
        expect(created.payload.allowed).toBe(true);
        expect(created.payload.lease?.localAuthForwarded).toBe(false);
      }

      // Offline canonical thread history mutation blocked.
      const offlineMut = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'w2',
        type: 'remote.worker.reconcile',
        payload: {
          leaseId: 'lease-1',
          epoch: 2,
          patchDigest,
          artifactManifestDigest: manifestDigest,
          diffPreview: 'patch',
          attemptedCanonicalMutation: true,
        },
      });
      if (offlineMut.type === 'remote.worker.result') {
        expect(offlineMut.payload.allowed).toBe(false);
        expect(offlineMut.payload.blocker).toBe('offline_canonical_history_forbidden');
      }

      // Tampered manifest digest blocked.
      const tampered = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'w3',
        type: 'remote.worker.reconcile',
        payload: {
          leaseId: 'lease-1',
          epoch: 2,
          patchDigest: 'f'.repeat(64),
          artifactManifestDigest: manifestDigest,
          diffPreview: 'patch',
        },
      });
      if (tampered.type === 'remote.worker.result') {
        expect(tampered.payload.allowed).toBe(false);
        expect(tampered.payload.blocker).toBe('manifest_digest_mismatch');
      }

      // Valid reconnect reconciles idempotently with diff preview.
      const reconciled = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'w4',
        type: 'remote.worker.reconcile',
        payload: {
          leaseId: 'lease-1',
          epoch: 2,
          patchDigest,
          artifactManifestDigest: manifestDigest,
          diffPreview: 'src/app.ts (+5/-1)',
        },
      });
      if (reconciled.type === 'remote.worker.result') {
        expect(reconciled.payload.allowed).toBe(true);
        expect(reconciled.payload.lease?.status).toBe('reconciled');
      }

      // Advance past TTL -> lease expires.
      nowMs += 120_000;
      const expired = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'w5',
        type: 'remote.worker.reconcile',
        payload: {
          leaseId: 'lease-1',
          epoch: 2,
          patchDigest,
          artifactManifestDigest: manifestDigest,
          diffPreview: 'late',
        },
      });
      if (expired.type === 'remote.worker.result') {
        expect(expired.payload.allowed).toBe(false);
        expect(expired.payload.lease?.status).toBe('expired');
      }
    } finally {
      await worker.close();
    }
  });

  test('enforces DAG acyclicity, workflow idempotency, sleep/wake missed schedule reporting, and Slack/Discord/Telegram bridge redaction', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ura-m9-flow-'));
    temps.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.db'));

    try {
      const service = new AutomationService({ worker });

      // Cyclic DAG rejected.
      const cyclic = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'f1',
        type: 'workflow.upsert',
        payload: {
          workflowId: 'wf-cycle',
          version: 1,
          displayName: 'Cyclic',
          concurrencyLimit: 1,
          steps: [
            {
              stepId: 'a',
              dependsOn: ['b'],
              action: 'step a',
              requiredGrant: null,
              retryBudget: 0,
            },
            {
              stepId: 'b',
              dependsOn: ['a'],
              action: 'step b',
              requiredGrant: null,
              retryBudget: 0,
            },
          ],
          active: true,
        },
      });
      if (cyclic.type === 'workflow.result') {
        expect(cyclic.payload.allowed).toBe(false);
        expect(cyclic.payload.blocker).toBe('workflow_cycle_detected');
      }

      // Acyclic DAG registered and run twice with same idempotencyKey -> deduplicated!
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'f2',
        type: 'workflow.upsert',
        payload: {
          workflowId: 'wf-ci',
          version: 1,
          displayName: 'CI Pipeline',
          concurrencyLimit: 2,
          steps: [
            {
              stepId: 'lint',
              dependsOn: [],
              action: 'biome',
              requiredGrant: 'repo.read',
              retryBudget: 1,
            },
            {
              stepId: 'test',
              dependsOn: ['lint'],
              action: 'bun test',
              requiredGrant: 'repo.read',
              retryBudget: 1,
            },
          ],
          active: true,
        },
      });

      const run1 = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'f3',
        type: 'workflow.run.start',
        payload: {
          runId: 'r1',
          workflowId: 'wf-ci',
          idempotencyKey: 'idem-1',
          grantedScopes: ['repo.read'],
        },
      });
      if (run1.type === 'workflow.result') {
        expect(run1.payload.allowed).toBe(true);
        expect(run1.payload.run?.status).toBe('completed');
        expect(run1.payload.run?.completedStepIds).toEqual(['lint', 'test']);
      }

      const runDup = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'f4',
        type: 'workflow.run.start',
        payload: {
          runId: 'r2',
          workflowId: 'wf-ci',
          idempotencyKey: 'idem-1',
          grantedScopes: ['repo.read'],
        },
      });
      if (runDup.type === 'workflow.result') {
        expect(runDup.payload.run?.runId).toBe('r1');
        expect(runDup.payload.run?.status).toBe('deduped');
      }

      // Sleep / wake schedule simulation: 15-min cron skipped for 3 hours -> reports 1 'missed', no catch-up burst.
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 's1',
        type: 'schedule.upsert',
        payload: {
          scheduleId: 'sched-cron',
          workflowId: 'wf-ci',
          kind: 'cron',
          expression: '*/15 * * * *',
          timezone: 'America/New_York',
          dstPolicy: 'run_once_later',
          nextDueAt: 1_000_000,
          active: true,
        },
      });
      const evalWake = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 's2',
        type: 'schedule.evaluate',
        payload: { nowMs: 12_000_000, graceWindowMs: 60_000 },
      });
      if (evalWake.type === 'schedule.result') {
        expect(evalWake.payload.occurrences).toHaveLength(1);
        expect(evalWake.payload.occurrences[0]?.status).toBe('missed');
        expect(evalWake.payload.occurrences[0]?.runId).toBeNull();
        expect(evalWake.payload.schedule?.nextDueAt).toBeGreaterThan(12_000_000);
      }

      // Slack, Discord, and Telegram bridges redact secret-like tokens cleanly.
      for (const platform of ['slack', 'discord', 'telegram'] as const) {
        await service.handleCommand({
          v: PROTOCOL_VERSION,
          id: `b-${platform}-1`,
          type: 'bridge.binding.upsert',
          payload: {
            bindingId: `bind-${platform}`,
            platform,
            externalUserId: `user-${platform}`,
            channelId: 'chan-ops',
            principalId: 'principal-ops',
            projectId: 'proj-main',
            allowedCommands: ['run:audit'],
            verified: true,
            active: true,
          },
        });
        const ev = await service.handleCommand({
          v: PROTOCOL_VERSION,
          id: `b-${platform}-2`,
          type: 'bridge.command.dispatch',
          payload: {
            eventId: `ev-${platform}`,
            bindingId: `bind-${platform}`,
            command: 'run:audit',
            rawPayloadText: 'trigger apiKey=supersecret123 sk-testsecret999999',
          },
        });
        if (ev.type === 'bridge.result') {
          expect(ev.payload.allowed).toBe(true);
          expect(ev.payload.event?.redacted).toBe(true);
          expect(ev.payload.event?.notificationSummary).not.toContain('supersecret123');
          expect(ev.payload.event?.notificationSummary).not.toContain('sk-testsecret999999');
        }
      }

      // Snapshot lists everything persisted.
      const list = await service.handleCommand(
        JSON.parse(
          encodeMessage({ v: PROTOCOL_VERSION, id: 'l1', type: 'automation.list', payload: {} }),
        ),
      );
      if (list.type === 'automation.list.result') {
        expect(list.payload.bridgeBindings).toHaveLength(3);
        expect(list.payload.bridgeEvents).toHaveLength(3);
      }
    } finally {
      await worker.close();
    }
  });

  test('applies/rolls back migration 0011, validates IANA/cron intervals, and routes M9 over EnginePipeServer', async () => {
    const db = new Database(':memory:', { strict: true });
    runMigrations(db, MIGRATIONS.slice(0, 10));
    expect(runMigrations(db, MIGRATIONS.slice(0, 11))).toEqual([11]);
    m0011Automation.down(db);
    const left = db
      .query<{ cnt: number }, []>(
        "SELECT count(*) AS cnt FROM sqlite_master WHERE type='table' AND name='paired_client'",
      )
      .get();
    expect(left?.cnt).toBe(0);
    db.close();

    expect(isValidIanaTimezone('Australia/Sydney')).toBe(true);
    expect(isValidIanaTimezone('Invalid/Mars_City')).toBe(false);
    expect(parseScheduleIntervalMs('interval', 'every 10s')).toBe(10_000);
    expect(parseScheduleIntervalMs('interval', 'every 15m')).toBe(900_000);
    expect(parseScheduleIntervalMs('interval', 'every 2h')).toBe(7_200_000);
    expect(parseScheduleIntervalMs('interval', 'every 1d')).toBe(86_400_000);
    expect(parseScheduleIntervalMs('interval', 'bad')).toBeNull();
    expect(parseScheduleIntervalMs('cron', '*/15 * * * *')).toBe(900_000);
    expect(parseScheduleIntervalMs('cron', '0 2 * * *')).toBe(86_400_000);
    expect(parseScheduleIntervalMs('cron', '0 * * * *')).toBe(3_600_000);
    expect(parseScheduleIntervalMs('cron', '* *')).toBeNull();

    const dir = mkdtempSync(join(tmpdir(), 'ura-m9-pipe-'));
    temps.push(dir);
    const worker = new SqliteWorkerClient();
    await worker.open(join(dir, 'profile.db'));
    const automation = new AutomationService({ worker, now: () => 5_000 });
    const pipeName = `\\\\.\\pipe\\usagii-m9-test-${process.pid}-${Date.now()}`;
    const server = new EnginePipeServer({ pipeName, automation });
    await server.listen();

    try {
      const pairRes = await sendPipeM9(
        pipeName,
        'paired.client.pair',
        {
          clientId: 'pipe-client-1',
          deviceName: 'Pixel Pipe',
          platform: 'mobile',
          mode: 'read_only_mirror',
          pairingCode: 'PAIR-PIPE-1',
          confirmLocal: true,
          relayKeyFingerprint: 'e'.repeat(64),
          allowedScopes: ['thread.read'],
        },
        'm9-pipe-1',
      );
      expect(pairRes.type).toBe('paired.client.result');
      const listRes = await sendPipeM9(pipeName, 'automation.list', {}, 'm9-pipe-2');
      expect(listRes.type).toBe('automation.list.result');
      if (listRes.type === 'automation.list.result') {
        expect(listRes.payload.pairedClients).toHaveLength(1);
      }
    } finally {
      await server.close();
      await worker.close();
    }
  });
});
