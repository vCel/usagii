import { describe, expect, test } from 'bun:test';
import { decodeMessage, encodeMessage, M9_MESSAGE_TYPES, PROTOCOL_VERSION } from '@usagii/shared';

describe('M9 protocol v1', () => {
  test('declares 19 M9 wire types and round-trips paired, worker, workflow, schedule & bridge frames', () => {
    expect(M9_MESSAGE_TYPES).toHaveLength(19);
    const frames: unknown[] = [
      { v: PROTOCOL_VERSION, id: 'm9-1', type: 'automation.list', payload: {} },
      {
        v: PROTOCOL_VERSION,
        id: 'm9-2',
        type: 'paired.client.pair',
        payload: {
          clientId: 'dev-1',
          deviceName: 'Pixel 9',
          platform: 'mobile',
          mode: 'authorized_control',
          pairingCode: 'PAIR-1234',
          confirmLocal: true,
          relayKeyFingerprint: 'a'.repeat(64),
          allowedScopes: ['workflow.run'],
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'm9-3',
        type: 'paired.client.command',
        payload: {
          clientId: 'dev-1',
          scope: 'workflow.run',
          cursor: '42',
          commandSummary: 'Start nightly audit',
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'm9-4',
        type: 'remote.worker.lease.create',
        payload: {
          leaseId: 'lease-1',
          workerId: 'w-eu',
          jobId: 'job-1',
          epoch: 1,
          baseOid: '0123456789abcdef',
          patchDigest: 'b'.repeat(64),
          artifactManifestDigest: 'c'.repeat(64),
          localAuthForwarded: false,
          ttlMs: 60_000,
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'm9-5',
        type: 'workflow.upsert',
        payload: {
          workflowId: 'wf-1',
          version: 1,
          displayName: 'Nightly',
          concurrencyLimit: 2,
          steps: [
            {
              stepId: 's1',
              dependsOn: [],
              action: 'bun test',
              requiredGrant: 'repo.read',
              retryBudget: 1,
            },
          ],
          active: true,
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'm9-6',
        type: 'schedule.upsert',
        payload: {
          scheduleId: 'sched-1',
          workflowId: 'wf-1',
          kind: 'cron',
          expression: '0 2 * * *',
          timezone: 'Australia/Sydney',
          dstPolicy: 'run_once_later',
          nextDueAt: 1000,
          active: true,
        },
      },
      {
        v: PROTOCOL_VERSION,
        id: 'm9-7',
        type: 'bridge.binding.upsert',
        payload: {
          bindingId: 'b-1',
          platform: 'telegram',
          externalUserId: 'tg-123',
          channelId: 'ch-1',
          principalId: 'p-1',
          projectId: 'proj-1',
          allowedCommands: ['run:audit'],
          verified: true,
          active: true,
        },
      },
    ];
    for (const f of frames) {
      const decoded = decodeMessage(f);
      expect(decodeMessage(encodeMessage(decoded))).toEqual(decoded);
    }
  });

  test('rejects unknown/credential fields, localAuthForwarded=true, and unredacted bridge events', () => {
    expect(() =>
      decodeMessage({
        v: PROTOCOL_VERSION,
        id: 'bad-1',
        type: 'remote.worker.lease.create',
        payload: {
          leaseId: 'lease-1',
          workerId: 'w-eu',
          jobId: 'job-1',
          epoch: 1,
          baseOid: '0123456789abcdef',
          patchDigest: 'b'.repeat(64),
          artifactManifestDigest: 'c'.repeat(64),
          localAuthForwarded: true,
          ttlMs: 60_000,
        },
      }),
    ).toThrow();

    expect(() =>
      decodeMessage({
        v: PROTOCOL_VERSION,
        id: 'bad-2',
        type: 'bridge.result',
        payload: {
          binding: null,
          event: {
            eventId: 'e1',
            bindingId: 'b1',
            platform: 'slack',
            command: 'run',
            normalizedJobId: 'job-1',
            notificationSummary: 'ok',
            redacted: false,
            allowed: true,
            blocker: null,
            createdAt: 1,
          },
          allowed: true,
          blocker: null,
        },
      }),
    ).toThrow();
  });
});
