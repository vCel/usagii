import type { Database } from 'bun:sqlite';
import { openProfileDb } from '../db/open';
import { ActionArbitrator } from './arbitrator';
import { type AhpChatPort, AhpEngineRuntime } from './engine-runtime';
import { AhpHost, type AhpHostOptions } from './host';
import { SequenceLedger } from './ledger';
import { AHP_PIPE_SUFFIX, AhpPipeTransport } from './pipe-transport';

export interface AhpServiceOptions {
  /** Profile database path; already migrated by the SQLite worker. */
  readonly dbPath: string;
  /** Host session id for the ledger (the engine's `profileId`). */
  readonly sessionId: string;
  /** The v1 engine pipe name; AHP listens on `${pipeName}-ahp-v1`. */
  readonly pipeName: string;
  readonly chat: AhpChatPort;
  /** Test seam: replaces opening the profile database. */
  readonly openDb?: (path: string) => Database;
  readonly host?: AhpHostOptions;
}

export interface AhpService {
  readonly arbitrator: ActionArbitrator;
  readonly host: AhpHost;
  readonly pipeName: string;
  close(): Promise<void>;
}

/** Short busy wait: ledger writes run on the main thread and must not stall the abort path. */
const LEDGER_BUSY_TIMEOUT_MS = 1000;

function openLedgerDb(path: string): Database {
  const { db } = openProfileDb(path);
  db.run(`PRAGMA busy_timeout = ${LEDGER_BUSY_TIMEOUT_MS}`);
  return db;
}

/**
 * @primitive startAhpService — composition root for the upstream AHP stack
 * (`packages/engine/src/ahp/service.ts`, engine service layer).
 * @invariants
 * - Opens a dedicated main-thread connection to the already-migrated profile database (WAL,
 *   `synchronous = NORMAL`, 1 s busy timeout) for the `ahp_event_log` ledger; the SQLite worker
 *   keeps owning every other table.
 * - Wires `SequenceLedger` → `AhpHost` ↔ `ActionArbitrator` → `AhpEngineRuntime` and listens on
 *   the independent `${pipeName}-ahp-v1` endpoint.
 * - `close()` stops accepting, closes every client, ignores late decisions and closes the ledger
 *   connection; it is safe to call more than once.
 * @consumers `packages/engine/src/main.ts`; packages/engine/test/ahp/service.test.ts.
 */
export async function startAhpService(options: AhpServiceOptions): Promise<AhpService> {
  const db = (options.openDb ?? openLedgerDb)(options.dbPath);
  let transport: AhpPipeTransport | undefined;
  try {
    const ledger = new SequenceLedger(db, options.sessionId);
    let host: AhpHost | undefined;
    const arbitrator = new ActionArbitrator(new AhpEngineRuntime(options.chat), (drafts, opts) =>
      host?.broadcast(drafts, opts),
    );
    host = new AhpHost(ledger, arbitrator, options.host);
    const activeHost = host;
    transport = new AhpPipeTransport({
      pipeName: `${options.pipeName}${AHP_PIPE_SUFFIX}`,
      host: activeHost,
    });
    await transport.listen();
    const listening = transport;
    let closed: Promise<void> | undefined;
    return {
      arbitrator,
      host: activeHost,
      pipeName: listening.pipeName,
      close: () =>
        (closed ??= (async () => {
          await listening.close();
          activeHost.dispose();
          db.close();
        })()),
    };
  } catch (error) {
    await transport?.close().catch(() => undefined);
    db.close();
    throw error;
  }
}
