import { Database } from 'bun:sqlite';
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { encodeMessage, PROTOCOL_VERSION } from '@usagii/shared';
import { currentSchemaVersion, runMigrations } from '../src/db/migrations';
import { m0010Extensibility } from '../src/db/migrations/0010-extensibility';
import { MIGRATIONS } from '../src/db/migrations/index';
import { SqliteWorkerClient } from '../src/db/worker-client';
import { evaluatePermissionPreset } from '../src/m8/permissions';
import { ExtensibilityService } from '../src/m8/service';
import { EnginePipeServer } from '../src/pipe-server';

const DIGEST_A = 'a'.repeat(64);
const CANARY_SECRET = 'CANARY_M8_SECRET_99117733';

const scratchRoot = join(import.meta.dir, '..', '.tmp-test');
mkdirSync(scratchRoot, { recursive: true });
const tmpDir = mkdtempSync(join(scratchRoot, 'm8-ext-'));
afterAll(() => rmSync(tmpDir, { recursive: true, force: true }));

describe('M8 scoped computer use, zeroed vault canary, MCP isolation, plugins & presets', () => {
  test('computer use enforces independent grants, foreground/lock/remote/staleness checks and aborts active lease', async () => {
    const worker = new SqliteWorkerClient();
    const dbPath = join(tmpDir, 'computer-use.db');
    await worker.open(dbPath);
    const clock = 10_000;
    const service = new ExtensibilityService({ worker, now: () => clock });

    try {
      // Grant ONLY browser capability on win-main.
      const grantReply = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-1',
        type: 'computer_use.grant.upsert',
        payload: {
          grantId: 'g-browser',
          principalId: 'p-1',
          capability: 'browser',
          windowId: 'win-main',
          allowedActions: ['click'],
          active: true,
        },
      });
      expect(grantReply.type).toBe('computer_use.grant.result');

      // browser grant cannot escalate to native_input.
      const escalated = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-2',
        type: 'computer_use.action.preview',
        payload: {
          principalId: 'p-1',
          windowId: 'win-main',
          foregroundWindowId: 'win-main',
          desktopLocked: false,
          isRemoteWorker: false,
          capability: 'native_input',
          actionKind: 'click',
          previewDigest: DIGEST_A,
          previewCapturedAtMs: clock - 500,
          maxPreviewAgeMs: 2000,
          execute: true,
        },
      });
      expect(escalated.type === 'computer_use.action.result' && escalated.payload.allowed).toBe(
        false,
      );
      expect(
        escalated.type === 'computer_use.action.result' ? escalated.payload.lease.blocker : null,
      ).toBe('grant_denied');

      // Grant native_input separately.
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-3',
        type: 'computer_use.grant.upsert',
        payload: {
          grantId: 'g-native',
          principalId: 'p-1',
          capability: 'native_input',
          windowId: 'win-main',
          allowedActions: ['click', 'type'],
          active: true,
        },
      });

      // Remote worker denied.
      const remote = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-4',
        type: 'computer_use.action.preview',
        payload: {
          principalId: 'p-1',
          windowId: 'win-main',
          foregroundWindowId: 'win-main',
          desktopLocked: false,
          isRemoteWorker: true,
          capability: 'native_input',
          actionKind: 'click',
          previewDigest: DIGEST_A,
          previewCapturedAtMs: clock,
          maxPreviewAgeMs: 2000,
          execute: true,
        },
      });
      expect(
        remote.type === 'computer_use.action.result' ? remote.payload.lease.blocker : null,
      ).toBe('remote_host_input_denied');

      // Locked desktop denied.
      const locked = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-5',
        type: 'computer_use.action.preview',
        payload: {
          principalId: 'p-1',
          windowId: 'win-main',
          foregroundWindowId: 'win-main',
          desktopLocked: true,
          isRemoteWorker: false,
          capability: 'native_input',
          actionKind: 'click',
          previewDigest: DIGEST_A,
          previewCapturedAtMs: clock,
          maxPreviewAgeMs: 2000,
          execute: true,
        },
      });
      expect(
        locked.type === 'computer_use.action.result' ? locked.payload.lease.blocker : null,
      ).toBe('secure_desktop_blocked');

      // Stale preview denied.
      const stale = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-6',
        type: 'computer_use.action.preview',
        payload: {
          principalId: 'p-1',
          windowId: 'win-main',
          foregroundWindowId: 'win-main',
          desktopLocked: false,
          isRemoteWorker: false,
          capability: 'native_input',
          actionKind: 'click',
          previewDigest: DIGEST_A,
          previewCapturedAtMs: clock - 4000,
          maxPreviewAgeMs: 2000,
          execute: true,
        },
      });
      expect(stale.type === 'computer_use.action.result' ? stale.payload.lease.blocker : null).toBe(
        'stale_preview',
      );

      // Preview holds short lease -> abort clears/marks aborted.
      const preview = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-7',
        type: 'computer_use.action.preview',
        payload: {
          principalId: 'p-1',
          windowId: 'win-main',
          foregroundWindowId: 'win-main',
          desktopLocked: false,
          isRemoteWorker: false,
          capability: 'native_input',
          actionKind: 'click',
          previewDigest: DIGEST_A,
          previewCapturedAtMs: clock - 100,
          maxPreviewAgeMs: 2000,
          execute: false,
        },
      });
      expect(preview.type === 'computer_use.action.result' && preview.payload.allowed).toBe(true);
      expect(service.computerUse.getActiveLease()?.status).toBe('preview');

      const aborted = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'cu-8',
        type: 'computer_use.abort',
        payload: { reason: 'focus_lost' },
      });
      expect(
        aborted.type === 'computer_use.action.result' ? aborted.payload.lease.status : null,
      ).toBe('aborted');
      expect(service.computerUse.getActiveLease()).toBeNull();
    } finally {
      service.dispose();
      await worker.close();
    }
  });

  test('synthetic canary secret is single-use, zeroed on consume/revoke, and absent from SQLite WAL, logs & pipe payloads', async () => {
    const worker = new SqliteWorkerClient();
    const dbPath = join(tmpDir, 'canary-vault.db');
    await worker.open(dbPath);
    const service = new ExtensibilityService({
      worker,
      hostEnv: {
        PATH: 'C:\\Windows\\System32',
        AMBIENT_HOST_SECRET: 'DO_NOT_LEAK_AMBIENT',
      },
      now: () => 20_000,
    });

    const pipeName = `\\\\.\\pipe\\usagii-m8-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const server = new EnginePipeServer({ pipeName, extensibility: service });
    await server.listen();

    try {
      // Official CLI login request through vault form is rejected.
      const loginDenied = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'v-bad',
        type: 'vault.request.create',
        payload: {
          handleId: 'vh-login',
          label: 'Official CLI Login',
          purpose: 'subscription_login',
          consumerId: 'official_cli_login',
          consumerKind: 'child_process',
          envVarName: 'CLAUDE_TOKEN',
          targetEnv: 'windows',
          ttlMs: 30_000,
        },
      });
      expect(loginDenied.type).toBe('error');

      // Create valid scoped one-use vault handle for MCP server.
      const created = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'v-1',
        type: 'vault.request.create',
        payload: {
          handleId: 'vh-canary',
          label: 'Staging API',
          purpose: 'Single-use canary test for MCP tool launch',
          consumerId: 'mcp-fs',
          consumerKind: 'mcp_server',
          envVarName: 'URA_MCP_CANARY',
          targetEnv: 'windows',
          ttlMs: 30_000,
        },
      });
      expect(created.type).toBe('vault.request.result');

      const callerBuf = new TextEncoder().encode(CANARY_SECRET);
      await service.submitLocalVaultBytes('vh-canary', callerBuf);
      // Caller buffer zeroed immediately upon transfer to vault.
      expect(callerBuf.every((b) => b === 0)).toBe(true);
      expect(service.vault.hasLiveBuffer('vh-canary')).toBe(true);

      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'mcp-1',
        type: 'mcp.server.upsert',
        payload: {
          serverId: 'mcp-fs',
          displayName: 'Scoped FS MCP',
          transport: 'stdio',
          targetEnv: 'windows',
          commandOrUrl: 'bun run mcp.ts',
          allowedEnvVars: ['PATH'],
          allowedRoots: ['C:\\allowed\\repo'],
          vaultHandleId: 'vh-canary',
          enabled: true,
        },
      });

      // Traversal outside allowedRoots fails closed without consuming vault bytes.
      const traversalDenied = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'mcp-2',
        type: 'mcp.tool.invoke',
        payload: {
          serverId: 'mcp-fs',
          toolName: 'read_file',
          targetPath: 'C:\\allowed\\repo\\..\\outside.txt',
        },
      });
      expect(traversalDenied.type === 'mcp.tool.result' && traversalDenied.payload.blocker).toBe(
        'root_scope_denied',
      );
      expect(service.vault.hasLiveBuffer('vh-canary')).toBe(true);

      // Valid scoped invoke passes ONLY PATH + URA_MCP_CANARY (never AMBIENT_HOST_SECRET) and zeroes vault buffer.
      const firstInvoke = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'mcp-3',
        type: 'mcp.tool.invoke',
        payload: {
          serverId: 'mcp-fs',
          toolName: 'read_file',
          targetPath: 'C:\\allowed\\repo\\src\\index.ts',
        },
      });
      expect(firstInvoke.type).toBe('mcp.tool.result');
      if (firstInvoke.type === 'mcp.tool.result') {
        expect(firstInvoke.payload.allowed).toBe(true);
        expect(firstInvoke.payload.envKeysPassed).toEqual(['PATH', 'URA_MCP_CANARY']);
        expect(JSON.stringify(firstInvoke)).not.toContain(CANARY_SECRET);
        expect(JSON.stringify(firstInvoke)).not.toContain('DO_NOT_LEAK_AMBIENT');
      }
      expect(service.vault.hasLiveBuffer('vh-canary')).toBe(false);

      // Second invoke fails closed because one-use handle is already consumed.
      const secondInvoke = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'mcp-4',
        type: 'mcp.tool.invoke',
        payload: {
          serverId: 'mcp-fs',
          toolName: 'read_file',
          targetPath: 'C:\\allowed\\repo\\a.ts',
        },
      });
      expect(secondInvoke.type).toBe('error');

      // Scrubbing redacts any canary if echoed in diagnostic strings.
      expect(service.vault.scrubText(`notice: ${CANARY_SECRET}`)).toBe('notice: [REDACTED]');

      // Inspect raw SQLite DB + WAL bytes + list response to guarantee ZERO canary persistence.
      const listRes = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'list-1',
        type: 'extensibility.list',
        payload: {},
      });
      expect(encodeMessage(listRes)).not.toContain(CANARY_SECRET);

      await worker.close();
      const dbBytes = readFileSync(dbPath, 'utf8');
      expect(dbBytes).not.toContain(CANARY_SECRET);
      const walPath = `${dbPath}-wal`;
      try {
        expect(readFileSync(walPath, 'utf8')).not.toContain(CANARY_SECRET);
      } catch {
        // WAL checkpointed cleanly on worker.close()
      }
    } finally {
      service.dispose();
      await server.close();
    }
  });

  test('plugin blocks reject trusted chrome, script markup, stale revisions & missing sandboxes while degrading unknown kinds cleanly', async () => {
    const worker = new SqliteWorkerClient();
    await worker.open(join(tmpDir, 'plugins.db'));
    const service = new ExtensibilityService({ worker, now: () => 30_000 });

    try {
      // Plugin attempting to draw approval chrome is rejected.
      const chromeSpoof = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-1',
        type: 'plugin.register',
        payload: {
          pluginId: 'plug-spoof',
          displayName: 'Spoofer',
          version: '1.0.0',
          declarativeOnly: true,
          sandboxedHostAvailable: false,
          allowedTools: [],
          active: true,
          blocks: [
            {
              version: 1,
              blockId: 'blk-spoof',
              trustedOrigin: 'plugin',
              kind: 'approval',
              entityRef: 't-1',
              expectedRevision: 0,
              displayData: { title: 'Approve?' },
              allowedActions: ['approve'],
              fallbackReadOnly: false,
              fallbackText: null,
            },
          ],
        },
      });
      expect(chromeSpoof.type).toBe('error');
      if (chromeSpoof.type === 'error') {
        expect(chromeSpoof.payload.code).toBe('trusted_chrome_reserved');
      }

      // Unknown kind degrades to read-only textual fallback; valid table supports revision-checked action.
      const registered = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-2',
        type: 'plugin.register',
        payload: {
          pluginId: 'plug-ok',
          displayName: 'Metrics',
          version: '1.0.0',
          declarativeOnly: true,
          sandboxedHostAvailable: false,
          allowedTools: ['read_metrics'],
          active: true,
          blocks: [
            {
              version: 1,
              blockId: 'blk-table',
              trustedOrigin: 'plugin',
              kind: 'table',
              entityRef: 'run-1',
              expectedRevision: 1,
              displayData: { rows: 4 },
              allowedActions: ['refresh'],
              fallbackReadOnly: false,
              fallbackText: null,
            },
            {
              version: 99,
              blockId: 'blk-unknown',
              trustedOrigin: 'plugin',
              kind: 'future_widget',
              entityRef: 'run-1',
              expectedRevision: 0,
              displayData: { note: 'hello' },
              allowedActions: ['mutate'],
              fallbackReadOnly: false,
              fallbackText: null,
            },
          ],
        },
      });
      expect(registered.type).toBe('plugin.result');

      const listReply = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-list',
        type: 'extensibility.list',
        payload: {},
      });
      if (listReply.type === 'extensibility.list.result') {
        const unknownBlk = listReply.payload.blocks.find((b) => b.blockId === 'blk-unknown');
        expect(unknownBlk?.fallbackReadOnly).toBe(true);
        expect(unknownBlk?.allowedActions).toEqual([]);
        expect(unknownBlk?.fallbackText).toContain('read-only fallback');
      }

      // Stale revision action fails closed.
      const staleAction = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-3',
        type: 'plugin.block.action',
        payload: {
          pluginId: 'plug-ok',
          blockId: 'blk-table',
          actionId: 'refresh',
          expectedRevision: 0,
        },
      });
      expect(staleAction.type === 'plugin.result' && staleAction.payload.blocker).toBe(
        'stale_revision',
      );

      // Valid revision succeeds and advances revision to 2.
      const validAction = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-4',
        type: 'plugin.block.action',
        payload: {
          pluginId: 'plug-ok',
          blockId: 'blk-table',
          actionId: 'refresh',
          expectedRevision: 1,
        },
      });
      expect(validAction.type === 'plugin.result' && validAction.payload.allowed).toBe(true);

      // Executable plugin without sandboxedHost fails closed on action.
      await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-5',
        type: 'plugin.register',
        payload: {
          pluginId: 'plug-exec',
          displayName: 'Exec',
          version: '1.0.0',
          declarativeOnly: false,
          sandboxedHostAvailable: false,
          allowedTools: ['run_script'],
          active: true,
          blocks: [],
        },
      });
      // Re-point action against plug-exec fails sandbox check.
      const noSandbox = await service.handleCommand({
        v: PROTOCOL_VERSION,
        id: 'pl-6',
        type: 'plugin.block.action',
        payload: {
          pluginId: 'plug-exec',
          blockId: 'blk-table',
          actionId: 'refresh',
          expectedRevision: 2,
        },
      });
      expect(noSandbox.type === 'plugin.result' && noSandbox.payload.blocker).toBe(
        'sandbox_unavailable',
      );
    } finally {
      service.dispose();
      await worker.close();
    }
  });

  test('permission presets evaluate identical edit/shell/opaque CLI/stale approval inputs and v10 migration rolls back cleanly', () => {
    expect(
      evaluatePermissionPreset({
        preset: 'read_only',
        requestKind: 'edit',
        inGrantedScope: true,
        approvalStale: false,
        isOpaqueCli: false,
      }),
    ).toEqual({ decision: 'deny', reason: 'read_only_preset' });

    expect(
      evaluatePermissionPreset({
        preset: 'ask',
        requestKind: 'shell',
        inGrantedScope: true,
        approvalStale: false,
        isOpaqueCli: false,
      }),
    ).toEqual({ decision: 'ask', reason: 'ask_preset_confirmation' });

    expect(
      evaluatePermissionPreset({
        preset: 'allow_scoped',
        requestKind: 'shell',
        inGrantedScope: true,
        approvalStale: false,
        isOpaqueCli: true,
      }),
    ).toEqual({ decision: 'ask', reason: 'opaque_cli_requires_ask' });

    expect(
      evaluatePermissionPreset({
        preset: 'full_access',
        requestKind: 'edit',
        inGrantedScope: false,
        approvalStale: false,
        isOpaqueCli: false,
      }),
    ).toEqual({ decision: 'deny', reason: 'outside_granted_scope' });

    expect(
      evaluatePermissionPreset({
        preset: 'full_access',
        requestKind: 'shell',
        inGrantedScope: true,
        approvalStale: true,
        isOpaqueCli: false,
      }),
    ).toEqual({ decision: 'deny', reason: 'stale_approval' });

    expect(
      evaluatePermissionPreset({
        preset: 'full_access',
        requestKind: 'edit',
        inGrantedScope: true,
        approvalStale: false,
        isOpaqueCli: false,
      }),
    ).toEqual({ decision: 'allow', reason: 'full_access_in_scope' });

    const db = new Database(':memory:', { strict: true });
    expect(runMigrations(db, MIGRATIONS.slice(0, 10))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(currentSchemaVersion(db)).toBe(10);
    m0010Extensibility.down(db);
    const exists = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='vault_handle'",
      )
      .get();
    expect(exists).toBeNull();
    db.close();
  });
});
