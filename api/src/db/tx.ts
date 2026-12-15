import type { Database } from 'node:sqlite';

/**
 * Executes a synchronous unit of work inside a SQLite BEGIN IMMEDIATE transaction,
 * committing on return or rolling back before rethrowing any error.
 */
export function withImmediateTx<T>(db: Database, fn: (db: Database) => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn(db);
    db.exec('COMMIT;');
    return result;
  } catch (error: unknown) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback failure if SQLite already aborted the transaction.
    }
    throw error;
  }
}
