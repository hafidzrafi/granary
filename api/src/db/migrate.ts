import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { jakartaNowIso } from '@granary/shared';
import type { Database } from 'node:sqlite';
import { withImmediateTx } from './tx.js';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, 'migrations');

/**
 * Applies all pending SQL migrations idempotently in lexical order.
 */
export function migrateDatabase(db: Database): void {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL);',
  );

  const files = readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const checkStmt = db.prepare('SELECT 1 AS applied FROM schema_migrations WHERE version = ?');
  const insertStmt = db.prepare(
    'INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
  );

  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    const existing = checkStmt.get(version) as { applied: number } | undefined;
    if (existing !== undefined) {
      continue;
    }

    const sql = readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    withImmediateTx(db, (conn) => {
      conn.exec(sql);
      insertStmt.run(version, jakartaNowIso());
    });
  }
}
