import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'node:sqlite';

/**
 * Opens a native node:sqlite Database connection configured for WAL mode,
 * strict foreign key enforcement, defensive mode, and a 5000 ms busy timeout.
 */
export function openDatabase(dbPath: string): Database {
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true, mode: 0o700 });
  }

  const db = new Database(dbPath, {
    enableForeignKeyConstraints: true,
    defensive: true,
    timeout: 5000,
  });

  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  return db;
}

export type { Database };
