import type { Database } from 'bun:sqlite';
import { type CustomAcpHarness, customAcpHarnessSchema } from '@usagii/shared';
import { DbError } from './errors';
import { detectAutoPin, estimateEventTokens, hasEventMetadataColumns } from './event-metadata';

export interface AppendAcpEventInput {
  readonly principalId: string;
  readonly threadId: string;
  readonly turnId: string;
  readonly presetId: 'builder' | 'reviewer';
  readonly kind:
    | 'thought.range'
    | 'tool.call'
    | 'tool.update'
    | 'plan.update'
    | 'approval.requested'
    | 'approval.resolved'
    | 'handoff.packet'
    | 'handoff_event'
    | 'context_compacted'
    | 'diff.hunk_reverted'
    | 'checkpoint.created'
    | 'checkpoint.rewound'
    | 'acp.unknown'
    | 'ui.spec_patch'
    | 'ui.action_result'
    | 'auto_verify.result';
  readonly idempotencyKey: string;
  readonly eventId: string;
  readonly payload: Record<string, unknown>;
  readonly approvalMode?: string;
  readonly mode?: string;
  readonly providerFamily?: string | null;
  readonly isPinned?: boolean;
  readonly pinKind?: 'plan' | 'user' | null;
}

export interface AppendAcpEventResult {
  readonly seq: string;
  readonly deduplicated: boolean;
}

export interface WorktreeBinding {
  readonly threadId: string;
  readonly rootPath: string;
  readonly envKind: 'windows' | 'wsl';
  readonly distro: string | null;
  readonly updatedAt: number;
}

export interface StoredHandoffPacket {
  readonly packetId: string;
  readonly threadId: string;
  readonly sourceRoute: string;
  readonly sourceHarnessId: string | null;
  readonly targetRoute: string;
  readonly targetHarnessId: string | null;
  readonly digest: string;
  readonly prefixHash: string;
  readonly selectedCount: number;
  readonly omittedCount: number;
  readonly packetJson: string;
  readonly consumedTurnId: string | null;
  readonly createdAt: number;
}

export interface AcpStore {
  appendAcpEvent(input: AppendAcpEventInput): AppendAcpEventResult;
  setThreadWorktree(input: {
    readonly threadId: string;
    readonly rootPath: string;
    readonly envKind: 'windows' | 'wsl';
    readonly distro: string | null;
  }): WorktreeBinding;
  getThreadWorktree(input: { readonly threadId: string }): WorktreeBinding | null;
  grantToolInThread(input: {
    readonly profile: string;
    readonly threadId: string;
    readonly toolKey: string;
    readonly principal: string;
  }): void;
  listThreadToolGrants(input: {
    readonly profile: string;
    readonly threadId: string;
    readonly principal: string;
  }): string[];
  saveHandoffPacket(
    input: Omit<StoredHandoffPacket, 'consumedTurnId' | 'createdAt'>,
  ): StoredHandoffPacket;
  getLatestPendingHandoff(input: { readonly threadId: string }): StoredHandoffPacket | null;
  markHandoffConsumed(input: { readonly packetId: string; readonly turnId: string }): void;
  upsertCustomHarness(input: CustomAcpHarness): CustomAcpHarness;
  listCustomHarnesses(): CustomAcpHarness[];
}

/**
 * Serialized SQLite store for M3 ACP events (with idempotent replay by `(thread_id, idempotency_key)`),
 * worktree bindings, thread tool grants, handoff packets, and custom ACP harnesses.
 */
export function createAcpStore(db: Database, now: () => number): AcpStore {
  return {
    appendAcpEvent(input) {
      if (!input.idempotencyKey || input.idempotencyKey.length > 64) {
        throw new DbError('invalid_event', 'Invalid ACP idempotency key');
      }
      return db
        .transaction((): AppendAcpEventResult => {
          const existing = db
            .query<{ seq: string }, [string, string]>(
              'SELECT CAST(seq AS TEXT) AS seq FROM event_log WHERE thread_id = ?1 AND idempotency_key = ?2 LIMIT 1',
            )
            .get(input.threadId, input.idempotencyKey);
          if (existing) {
            return { seq: existing.seq, deduplicated: true };
          }
          const createdAt = now();
          const payloadJson = JSON.stringify(input.payload);
          const hasMeta = hasEventMetadataColumns(db);
          let row: { seq: string } | null;
          if (hasMeta) {
            const tokenInfo = estimateEventTokens(input.payload, input.providerFamily);
            const autoPin = detectAutoPin({
              kind: input.kind,
              presetId: input.presetId,
              payload: input.payload,
              approvalMode: input.approvalMode,
              mode: input.mode,
            });
            const isPinned: 0 | 1 = input.isPinned ? 1 : autoPin.isPinned;
            const pinKind = input.pinKind ?? autoPin.pinKind ?? (input.isPinned ? 'user' : null);
            row = db
              .query<
                { seq: string },
                [
                  string,
                  string,
                  string,
                  string,
                  string,
                  string,
                  string,
                  string,
                  number,
                  number,
                  number,
                  number,
                  string | null,
                ]
              >(
                `INSERT INTO event_log (
                   event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                   actor_id, preset_id, preset_version, idempotency_key, created_at,
                   token_count, is_estimated, is_pinned, pin_kind
                 )
                 SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                   ?4, 1, ?5, ?6, ?7, 1, ?8, ?9, ?10, ?11, ?12, ?13
                 RETURNING CAST(seq AS TEXT) AS seq`,
              )
              .get(
                input.eventId,
                input.threadId,
                input.turnId,
                input.kind,
                payloadJson,
                input.principalId,
                input.presetId,
                input.idempotencyKey,
                createdAt,
                tokenInfo.tokenCount,
                tokenInfo.isEstimated ? 1 : 0,
                isPinned,
                pinKind,
              );
          } else {
            row = db
              .query<
                { seq: string },
                [string, string, string, string, string, string, string, string, number]
              >(
                `INSERT INTO event_log (
                   event_id, thread_id, turn_id, thread_rev, kind, payload_v, payload_json,
                   actor_id, preset_id, preset_version, idempotency_key, created_at
                 )
                 SELECT ?1, ?2, ?3, (SELECT COALESCE(MAX(thread_rev), 0) + 1 FROM event_log WHERE thread_id = ?2),
                   ?4, 1, ?5, ?6, ?7, 1, ?8, ?9
                 RETURNING CAST(seq AS TEXT) AS seq`,
              )
              .get(
                input.eventId,
                input.threadId,
                input.turnId,
                input.kind,
                payloadJson,
                input.principalId,
                input.presetId,
                input.idempotencyKey,
                createdAt,
              );
          }
          if (!row) {
            throw new DbError('worker_failed', 'Failed to append ACP event');
          }
          return { seq: row.seq, deduplicated: false };
        })
        .immediate();
    },

    setThreadWorktree(input) {
      const updatedAt = now();
      db.run(
        `INSERT INTO thread_worktree (thread_id, root_path, env_kind, distro, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(thread_id) DO UPDATE SET
           root_path = excluded.root_path,
           env_kind = excluded.env_kind,
           distro = excluded.distro,
           updated_at = excluded.updated_at`,
        [input.threadId, input.rootPath, input.envKind, input.distro, updatedAt],
      );
      return {
        threadId: input.threadId,
        rootPath: input.rootPath,
        envKind: input.envKind,
        distro: input.distro,
        updatedAt,
      };
    },

    getThreadWorktree(input) {
      const row = db
        .query<
          {
            thread_id: string;
            root_path: string;
            env_kind: 'windows' | 'wsl';
            distro: string | null;
            updated_at: number;
          },
          [string]
        >(
          'SELECT thread_id, root_path, env_kind, distro, updated_at FROM thread_worktree WHERE thread_id = ?1 LIMIT 1',
        )
        .get(input.threadId);
      if (!row) return null;
      return {
        threadId: row.thread_id,
        rootPath: row.root_path,
        envKind: row.env_kind,
        distro: row.distro,
        updatedAt: row.updated_at,
      };
    },

    grantToolInThread(input) {
      db.run(
        `INSERT INTO approval_grant (profile, thread_id, tool_key, principal, decision, updated_at)
         VALUES (?1, ?2, ?3, ?4, 'allow_tool_in_thread', ?5)
         ON CONFLICT(profile, thread_id, tool_key, principal) DO UPDATE SET
           decision = 'allow_tool_in_thread',
           updated_at = excluded.updated_at`,
        [input.profile, input.threadId, input.toolKey, input.principal, now()],
      );
    },

    listThreadToolGrants(input) {
      const rows = db
        .query<{ tool_key: string }, [string, string, string]>(
          `SELECT tool_key FROM approval_grant
            WHERE profile = ?1 AND thread_id = ?2 AND principal = ?3 AND decision = 'allow_tool_in_thread'`,
        )
        .all(input.profile, input.threadId, input.principal);
      return rows.map((r) => r.tool_key);
    },

    saveHandoffPacket(input) {
      const createdAt = now();
      db.run(
        `INSERT OR REPLACE INTO handoff_packet (
           packet_id, thread_id, source_route, source_harness_id, target_route, target_harness_id,
           digest, prefix_hash, selected_count, omitted_count, packet_json, consumed_turn_id, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, NULL, ?12)`,
        [
          input.packetId,
          input.threadId,
          input.sourceRoute,
          input.sourceHarnessId,
          input.targetRoute,
          input.targetHarnessId,
          input.digest,
          input.prefixHash,
          input.selectedCount,
          input.omittedCount,
          input.packetJson,
          createdAt,
        ],
      );
      return { ...input, consumedTurnId: null, createdAt };
    },

    getLatestPendingHandoff(input) {
      const row = db
        .query<
          {
            packet_id: string;
            thread_id: string;
            source_route: string;
            source_harness_id: string | null;
            target_route: string;
            target_harness_id: string | null;
            digest: string;
            prefix_hash: string;
            selected_count: number;
            omitted_count: number;
            packet_json: string;
            consumed_turn_id: string | null;
            created_at: number;
          },
          [string]
        >(
          `SELECT packet_id, thread_id, source_route, source_harness_id, target_route, target_harness_id,
                  digest, prefix_hash, selected_count, omitted_count, packet_json, consumed_turn_id, created_at
             FROM handoff_packet
            WHERE thread_id = ?1 AND consumed_turn_id IS NULL
            ORDER BY created_at DESC LIMIT 1`,
        )
        .get(input.threadId);
      if (!row) return null;
      return {
        packetId: row.packet_id,
        threadId: row.thread_id,
        sourceRoute: row.source_route,
        sourceHarnessId: row.source_harness_id,
        targetRoute: row.target_route,
        targetHarnessId: row.target_harness_id,
        digest: row.digest,
        prefixHash: row.prefix_hash,
        selectedCount: row.selected_count,
        omittedCount: row.omitted_count,
        packetJson: row.packet_json,
        consumedTurnId: row.consumed_turn_id,
        createdAt: row.created_at,
      };
    },

    markHandoffConsumed(input) {
      db.run('UPDATE handoff_packet SET consumed_turn_id = ?2 WHERE packet_id = ?1', [
        input.packetId,
        input.turnId,
      ]);
    },

    upsertCustomHarness(input) {
      const parsed = customAcpHarnessSchema.parse(input);
      db.run(
        `INSERT INTO custom_harness (harness_id, display_name, command, args_json, env_allowlist_json, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(harness_id) DO UPDATE SET
           display_name = excluded.display_name,
           command = excluded.command,
           args_json = excluded.args_json,
           env_allowlist_json = excluded.env_allowlist_json,
           updated_at = excluded.updated_at`,
        [
          parsed.harnessId,
          parsed.displayName,
          parsed.command,
          JSON.stringify(parsed.args),
          JSON.stringify(parsed.envAllowlist),
          now(),
        ],
      );
      return parsed;
    },

    listCustomHarnesses() {
      const rows = db
        .query<
          {
            harness_id: string;
            display_name: string;
            command: string;
            args_json: string;
            env_allowlist_json: string;
          },
          []
        >(
          'SELECT harness_id, display_name, command, args_json, env_allowlist_json FROM custom_harness ORDER BY harness_id',
        )
        .all();
      return rows.map((r) =>
        customAcpHarnessSchema.parse({
          harnessId: r.harness_id,
          displayName: r.display_name,
          command: r.command,
          args: JSON.parse(r.args_json),
          envAllowlist: JSON.parse(r.env_allowlist_json),
        }),
      );
    },
  };
}
