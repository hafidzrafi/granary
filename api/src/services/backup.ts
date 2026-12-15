import {
  createReadStream,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  type ReadStream,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { jakartaDate } from '@granary/shared';
import type { Database } from 'node:sqlite';

export interface BackupStreamHandle {
  readonly stream: ReadStream;
  readonly sizeBytes: number;
  readonly filename: string;
  readonly cleanup: () => void;
}

/**
 * Produces atomic SQLite snapshot backups via `VACUUM INTO` in a temporary directory
 * with guaranteed cleanup after buffer read or stream termination.
 */
export class BackupService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  private createSnapshotFile(): { tempDir: string; snapshotPath: string; filename: string } {
    const tempDir = mkdtempSync(path.join(tmpdir(), 'granary-backup-'));
    const filename = `granary-backup-${jakartaDate()}.sqlite`;
    const snapshotPath = path.join(tempDir, filename);

    try {
      this.db.prepare('VACUUM INTO ?').run(snapshotPath);
      return { tempDir, snapshotPath, filename };
    } catch (error: unknown) {
      rmSync(tempDir, { recursive: true, force: true });
      throw error;
    }
  }

  createSnapshotBuffer(): Buffer {
    const { tempDir, snapshotPath } = this.createSnapshotFile();
    try {
      return readFileSync(snapshotPath);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  createSnapshotStream(): BackupStreamHandle {
    const { tempDir, snapshotPath, filename } = this.createSnapshotFile();
    let cleaned = false;

    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      rmSync(tempDir, { recursive: true, force: true });
    };

    try {
      const sizeBytes = statSync(snapshotPath).size;
      const stream = createReadStream(snapshotPath);
      stream.once('close', cleanup);
      stream.once('error', cleanup);

      return {
        stream,
        sizeBytes,
        filename,
        cleanup,
      };
    } catch (error: unknown) {
      cleanup();
      throw error;
    }
  }
}
