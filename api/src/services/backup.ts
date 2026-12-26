import {
  chmodSync,
  createReadStream,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  type ReadStream,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { jakartaDate } from '@granary/shared';
import type { Database } from 'node:sqlite';
import { DomainError } from './settings.js';

const BACKUP_TMP_PREFIX = 'granary-backup-';

/**
 * Removes orphaned granary-backup-* temp directories left behind by abrupt process termination.
 */
export function cleanupStaleBackupDirs(): void {
  const base = tmpdir();
  try {
    for (const entry of readdirSync(base)) {
      if (entry.startsWith(BACKUP_TMP_PREFIX)) {
        const fullPath = path.join(base, entry);
        const stat = lstatSync(fullPath);
        if (stat.isDirectory() && (process.getuid === undefined || stat.uid === process.getuid())) {
          rmSync(fullPath, { recursive: true, force: true });
        }
      }
    }
  } catch {
    // Non-fatal best-effort startup cleanup
  }
}

export interface BackupStreamHandle {
  readonly stream: ReadStream;
  readonly sizeBytes: number;
  readonly filename: string;
  readonly cleanup: () => void;
}

/**
 * Produces atomic SQLite snapshot backups via `VACUUM INTO` in a temporary directory
 * with single-flight concurrency protection and guaranteed cleanup.
 */
export class BackupService {
  private readonly db: Database;
  private activeBackup = false;

  constructor(db: Database) {
    this.db = db;
  }

  private createSnapshotFile(): { tempDir: string; snapshotPath: string; filename: string } {
    const tempDir = mkdtempSync(path.join(tmpdir(), BACKUP_TMP_PREFIX));
    const filename = `granary-backup-${jakartaDate()}.sqlite`;
    const snapshotPath = path.join(tempDir, filename);

    try {
      chmodSync(tempDir, 0o700);
      this.db.prepare('VACUUM INTO ?').run(snapshotPath);
      chmodSync(snapshotPath, 0o600);
      return { tempDir, snapshotPath, filename };
    } catch (error: unknown) {
      rmSync(tempDir, { recursive: true, force: true });
      throw error;
    }
  }

  createSnapshotBuffer(): Buffer {
    if (this.activeBackup) {
      throw new DomainError('TOO_MANY_REQUESTS', 'A SQLite backup is already in progress', 429);
    }
    this.activeBackup = true;
    try {
      const { tempDir, snapshotPath } = this.createSnapshotFile();
      try {
        return readFileSync(snapshotPath);
      } finally {
        rmSync(tempDir, { recursive: true, force: true });
      }
    } finally {
      this.activeBackup = false;
    }
  }

  createSnapshotStream(): BackupStreamHandle {
    if (this.activeBackup) {
      throw new DomainError('TOO_MANY_REQUESTS', 'A SQLite backup is already in progress', 429);
    }
    this.activeBackup = true;
    let tempDir = '';
    let stream: ReadStream | undefined;
    let cleaned = false;

    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      this.activeBackup = false;
      if (stream !== undefined && !stream.destroyed) {
        stream.destroy();
      }
      if (tempDir.length > 0) {
        rmSync(tempDir, { recursive: true, force: true });
      }
    };

    try {
      const snapshot = this.createSnapshotFile();
      tempDir = snapshot.tempDir;
      const sizeBytes = statSync(snapshot.snapshotPath).size;
      stream = createReadStream(snapshot.snapshotPath);
      stream.once('close', cleanup);
      stream.once('error', cleanup);

      return {
        stream,
        sizeBytes,
        filename: snapshot.filename,
        cleanup,
      };
    } catch (error: unknown) {
      cleanup();
      throw error;
    }
  }
}
