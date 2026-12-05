import {
  type BenchmarkReport,
  M10_MESSAGE_TYPES,
  type Message,
  PROTOCOL_VERSION,
} from '@usagii/shared';
import { BackupManager } from './backup';
import { runQualificationBenchmark } from './benchmark';
import { UpdateStager } from './updates';

export const QUALIFICATION_INBOUND_TYPES = new Set<string>([
  'qualification.status',
  'backup.create',
  'backup.restore',
  'update.stage',
  'benchmark.run',
]);

export type QualificationInboundMessage = Extract<
  Message,
  {
    readonly type:
      | 'qualification.status'
      | 'backup.create'
      | 'backup.restore'
      | 'update.stage'
      | 'benchmark.run';
  }
>;

export interface QualificationServiceOptions {
  readonly dbPath: string;
  readonly schemaVersion: number;
  readonly stageDir: string;
  readonly checkFreeBytes?: (dir: string) => number;
  readonly now?: () => number;
}

/** Coordinates M10 backup/restore recovery, signed update staging, and reproducible benchmarks. */
export class QualificationService {
  private readonly schemaVersion: number;
  private readonly backupManager: BackupManager;
  private readonly updateStager: UpdateStager;
  private latestBenchmark: BenchmarkReport | null = null;

  constructor(options: QualificationServiceOptions) {
    this.schemaVersion = options.schemaVersion;
    this.backupManager = new BackupManager({
      dbPath: options.dbPath,
      schemaVersion: options.schemaVersion,
      checkFreeBytes: options.checkFreeBytes,
      now: options.now,
    });
    this.updateStager = new UpdateStager({
      stageDir: options.stageDir,
      now: options.now,
    });
  }

  async handleCommand(msg: QualificationInboundMessage): Promise<Message> {
    switch (msg.type) {
      case 'qualification.status': {
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'qualification.status.result',
          payload: {
            schemaVersion: this.schemaVersion,
            protocolVersion: PROTOCOL_VERSION,
            backups: [...this.backupManager.listBackups()],
            updateState: this.updateStager.getState(),
            latestBenchmark: this.latestBenchmark,
          },
        };
      }

      case 'backup.create': {
        const result = this.backupManager.createBackup(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'backup.create.result',
          payload: result,
        };
      }

      case 'backup.restore': {
        const result = this.backupManager.restoreBackup(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'backup.restore.result',
          payload: result,
        };
      }

      case 'update.stage': {
        const result = this.updateStager.stage(msg.payload);
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'update.result',
          payload: result,
        };
      }

      case 'benchmark.run': {
        const report = runQualificationBenchmark(msg.payload);
        this.latestBenchmark = report;
        return {
          v: PROTOCOL_VERSION,
          id: msg.id,
          type: 'benchmark.result',
          payload: {
            report,
            allowed: report.cjkChineseHits > 0 && report.cjkJapaneseHits > 0,
            blocker: null,
          },
        };
      }
    }
  }
}

export { M10_MESSAGE_TYPES };
