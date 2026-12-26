import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { seedDefaults } from '../src/db/seed.js';
import { withImmediateTx } from '../src/db/tx.js';

const tempDirs: string[] = [];

function makeTempDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'granary-db-test-'));
  tempDirs.push(dir);
  return path.join(dir, 'test.sqlite');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SQLite database foundation (node:sqlite Database)', () => {
  it('enables WAL mode on file-backed databases and enforces foreign keys', () => {
    const dbPath = makeTempDbPath();
    const db = openDatabase(dbPath);
    try {
      const journalRow = db.prepare('PRAGMA journal_mode;').get() as { journal_mode: string };
      expect(journalRow.journal_mode.toLowerCase()).toBe('wal');

      const syncRow = db.prepare('PRAGMA synchronous;').get() as { synchronous: number };
      expect(syncRow.synchronous).toBe(1);

      const fkRow = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
      expect(fkRow.foreign_keys).toBe(1);

      migrateDatabase(db);
      expect(() =>
        db
          .prepare(
            `INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
             VALUES ('acc-1', 'non-existent-group', 'Test', 'IDR', 0, 1, 0, 1, '', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z')`,
          )
          .run(),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it('creates all 13 tables and 7 transaction indexes idempotently', () => {
    const db = openDatabase(':memory:');
    try {
      migrateDatabase(db);
      migrateDatabase(db);

      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all() as Array<{ name: string }>;

      expect(tables.map((t) => t.name)).toEqual([
        'account_groups',
        'accounts',
        'app_settings',
        'bookmarks',
        'budget_envelopes',
        'categories',
        'category_budget_targets',
        'notes',
        'schedules',
        'schema_migrations',
        'tags',
        'transaction_tags',
        'transactions',
      ]);

      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'transactions' AND name LIKE 'idx_%' ORDER BY name")
        .all() as Array<{ name: string }>;

      expect(indexes).toHaveLength(7);
    } finally {
      db.close();
    }
  });

  it('seeds 10 account groups (8 asset + 2 liability, zero credit card or installment), default categories + Transfer Fee, and baseline app_settings idempotently', () => {
    const db = openDatabase(':memory:');
    try {
      migrateDatabase(db);
      seedDefaults(db);
      seedDefaults(db);

      const groups = db
        .prepare('SELECT name, kind FROM account_groups ORDER BY sort_order')
        .all() as Array<{ name: string; kind: string }>;

      expect(groups).toHaveLength(10);
      expect(groups.filter((g) => g.kind === 'asset')).toHaveLength(8);
      expect(groups.filter((g) => g.kind === 'liability')).toHaveLength(2);
      expect(
        groups.some((g) => /credit|card|installment/i.test(g.name) && g.name !== 'Debit Card'),
      ).toBe(false);

      const transferFee = db
        .prepare("SELECT name, type FROM categories WHERE name = 'Transfer Fee'")
        .get() as { name: string; type: string } | undefined;
      expect(transferFee).toEqual({ name: 'Transfer Fee', type: 'expense' });

      const incomeCats = db
        .prepare("SELECT COUNT(*) as cnt FROM categories WHERE type = 'income'")
        .get() as { cnt: number };
      const expenseCats = db
        .prepare("SELECT COUNT(*) as cnt FROM categories WHERE type = 'expense'")
        .get() as { cnt: number };
      expect(incomeCats.cnt).toBeGreaterThan(0);
      expect(expenseCats.cnt).toBeGreaterThan(1);

      const settings = db
        .prepare('SELECT key, value FROM app_settings ORDER BY key')
        .all() as Array<{ key: string; value: string }>;
      expect(settings).toEqual([
        { key: 'month_start_day', value: '1' },
        { key: 'runway_burn_mode', value: 'avg_3m' },
        { key: 'theme', value: 'system' },
        { key: 'transfer_expense_enabled', value: '1' },
      ]);
    } finally {
      db.close();
    }
  });

  it('commits on success and rolls back all changes on error inside withImmediateTx', () => {
    const db = openDatabase(':memory:');
    try {
      migrateDatabase(db);
      seedDefaults(db);

      expect(() =>
        withImmediateTx(db, (conn) => {
          conn
            .prepare(
              "INSERT INTO tags (id, name) VALUES ('tag-rollback-test', 'rollback-tag')",
            )
            .run();
          throw new Error('forced rollback');
        }),
      ).toThrow('forced rollback');

      const rolledBack = db
        .prepare("SELECT id FROM tags WHERE id = 'tag-rollback-test'")
        .get();
      expect(rolledBack).toBeUndefined();

      const committed = withImmediateTx(db, (conn) => {
        conn
          .prepare("INSERT INTO tags (id, name) VALUES ('tag-commit-test', 'commit-tag')")
          .run();
        return 'ok';
      });
      expect(committed).toBe('ok');

      const row = db
        .prepare("SELECT name FROM tags WHERE id = 'tag-commit-test'")
        .get() as { name: string } | undefined;
      expect(row).toEqual({ name: 'commit-tag' });
    } finally {
      db.close();
    }
  });

  it('applies migration 002 safely on a populated file-backed WAL 001 database, preserving schedules, FKs, and WIB/backdated initial_balance_date', () => {
    const dbPath = makeTempDbPath();
    const db = openDatabase(dbPath);
    try {
      const sql001 = readFileSync(
        path.resolve(import.meta.dirname, '../src/db/migrations/001_initial.sql'),
        'utf8',
      );
      db.exec(sql001);
      db.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES ('001_initial', '2026-12-01T00:00:00.000Z')",
      ).run();
      seedDefaults(db);

      const accWibBoundaryId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const accBackdatedId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab';
      const schedExpenseId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
      const schedTransferId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc';
      const txSchedId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
      const txBackdatedId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccd';
      const groupId = '10000000-0000-4000-8000-000000000002';
      const catId = '20000000-0000-4000-8000-000000000101';

      // Created 2026-11-30T18:00:00.000Z = 2026-12-01 01:00 Asia/Jakarta (WIB)
      db.prepare(
        `INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
         VALUES (?, ?, 'Live BCA', 'IDR', 5000000, 1, 0, 1, '', '2026-11-30T18:00:00.000Z', '2026-11-30T18:00:00.000Z')`,
      ).run(accWibBoundaryId, groupId);

      // Created 2026-12-05T08:00:00.000Z, but has an earlier backdated transaction on 2026-11-15
      db.prepare(
        `INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
         VALUES (?, ?, 'Live Cash', 'IDR', 1000000, 1, 0, 2, '', '2026-12-05T08:00:00.000Z', '2026-12-05T08:00:00.000Z')`,
      ).run(accBackdatedId, groupId);

      db.prepare(
        `INSERT INTO schedules (id, type, cadence, next_run_date, end_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, is_active, created_at, updated_at)
         VALUES (?, 'expense', 'every_month', '2026-12-15', NULL, ?, NULL, ?, 150000, 0, 'Internet', '', 1, '2026-12-01T08:30:00.000Z', '2026-12-01T08:30:00.000Z')`,
      ).run(schedExpenseId, accWibBoundaryId, catId);

      db.prepare(
        `INSERT INTO schedules (id, type, cadence, next_run_date, end_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, is_active, created_at, updated_at)
         VALUES (?, 'transfer', 'every_2_weeks', '2026-12-20', '2027-06-20', ?, ?, NULL, 500000, 2500, 'Top-up Cash', 'Biweekly allowance', 0, '2026-12-01T08:30:00.000Z', '2026-12-01T08:30:00.000Z')`,
      ).run(schedTransferId, accWibBoundaryId, accBackdatedId);

      db.prepare(
        `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
         VALUES (?, NULL, 0, 'expense', '2026-12-15T00:00:00.000Z', '2026-12-15', ?, NULL, ?, 150000, 0, 'Internet', '', ?, '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')`,
      ).run(txSchedId, accWibBoundaryId, catId, schedExpenseId);

      db.prepare(
        `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
         VALUES (?, NULL, 0, 'expense', '2026-11-15T04:00:00.000Z', '2026-11-15', ?, NULL, ?, 50000, 0, 'Backdated lunch', '', NULL, '2026-12-05T08:10:00.000Z', '2026-12-05T08:10:00.000Z')`,
      ).run(txBackdatedId, accBackdatedId, catId);

      // Run pending 002 migration
      migrateDatabase(db);

      // Verify idempotency when migrateDatabase runs a second time
      migrateDatabase(db);

      const wibAccRow = db
        .prepare('SELECT initial_balance_date FROM accounts WHERE id = ?')
        .get(accWibBoundaryId) as { initial_balance_date: string | null };
      expect(wibAccRow.initial_balance_date).toBe('2026-12-01');

      const backdatedAccRow = db
        .prepare('SELECT initial_balance_date FROM accounts WHERE id = ?')
        .get(accBackdatedId) as { initial_balance_date: string | null };
      expect(backdatedAccRow.initial_balance_date).toBe('2026-11-15');

      const expenseSchedRow = db
        .prepare('SELECT id, cadence, amount FROM schedules WHERE id = ?')
        .get(schedExpenseId) as { id: string; cadence: string; amount: number } | undefined;
      expect(expenseSchedRow).toEqual({ id: schedExpenseId, cadence: 'every_month', amount: 150000 });

      const transferSchedRow = db
        .prepare(
          'SELECT id, type, cadence, end_date, to_account_id, fee_amount, is_active FROM schedules WHERE id = ?',
        )
        .get(schedTransferId) as
        | {
            id: string;
            type: string;
            cadence: string;
            end_date: string | null;
            to_account_id: string | null;
            fee_amount: number;
            is_active: number;
          }
        | undefined;
      expect(transferSchedRow).toEqual({
        id: schedTransferId,
        type: 'transfer',
        cadence: 'every_2_weeks',
        end_date: '2027-06-20',
        to_account_id: accBackdatedId,
        fee_amount: 2500,
        is_active: 0,
      });

      const txRow = db
        .prepare('SELECT schedule_id FROM transactions WHERE id = ?')
        .get(txSchedId) as { schedule_id: string | null };
      expect(txRow.schedule_id).toBe(schedExpenseId);

      // New twice_a_month cadence is accepted by the rebuilt CHECK constraint
      const twiceId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      db.prepare(
        `INSERT INTO schedules (id, type, cadence, next_run_date, end_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, is_active, created_at, updated_at)
         VALUES (?, 'income', 'twice_a_month', '2026-12-16', NULL, ?, NULL, ?, 2500000, 0, 'Payroll', '', 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`,
      ).run(twiceId, accWibBoundaryId, '20000000-0000-4000-8000-000000000001');

      // Invalid cadence is rejected by the rebuilt CHECK constraint
      expect(() =>
        db
          .prepare(
            `INSERT INTO schedules (id, type, cadence, next_run_date, end_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, is_active, created_at, updated_at)
             VALUES ('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', 'expense', 'installment_12m', '2026-12-20', NULL, ?, NULL, ?, 100000, 0, 'Invalid', '', 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`,
          )
          .run(accWibBoundaryId, catId),
      ).toThrow(/CHECK constraint failed/i);

      const fkCheck = db.prepare('PRAGMA foreign_key_check;').all();
      expect(fkCheck).toEqual([]);

      const fkOn = db.prepare('PRAGMA foreign_keys;').get() as { foreign_keys: number };
      expect(fkOn.foreign_keys).toBe(1);

      const integrity = db.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
      expect(integrity.integrity_check).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('applies migration 003_v011_indexes creating schedule_id and notes pinned indexes', () => {
    const db = openDatabase(':memory:');
    try {
      migrateDatabase(db);
      const indexes = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL")
        .all() as Array<{ name: string }>;
      const names = new Set(indexes.map((i) => i.name));
      expect(names.has('idx_transactions_schedule_id')).toBe(true);
      expect(names.has('idx_notes_pinned_date')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('serializes overlapping BEGIN IMMEDIATE writes across worker threads on WAL database without SQLITE_BUSY', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'granary-wal-concurrency-'));
    const dbPath = path.join(dir, 'concurrent.sqlite');
    const db = openDatabase(dbPath);
    try {
      migrateDatabase(db);
      seedDefaults(db);

      const workerScript = `
        import { workerData, parentPort } from 'node:worker_threads';
        import { Database } from 'node:sqlite';
        const conn = new Database(workerData.dbPath, { timeout: 5000 });
        conn.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
        for (let i = 0; i < 10; i += 1) {
          conn.exec('BEGIN IMMEDIATE');
          conn.prepare(
            "INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at) VALUES (?, '10000000-0000-4000-8000-000000000002', ?, 'IDR', 100000, 1, 0, ?, '', '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z')"
          ).run(\`33333333-3333-4333-8333-\${String(workerData.workerId * 100 + i).padStart(12, '0')}\`, \`W\${workerData.workerId}-\${i}\`, i + 1);
          conn.exec('COMMIT');
        }
        conn.close();
        parentPort.postMessage({ ok: true });
      `;

      const runWorker = (workerId: number): Promise<void> =>
        new Promise((resolve, reject) => {
          const worker = new Worker(workerScript, { eval: true, workerData: { dbPath, workerId } });
          worker.once('message', () => {
            resolve();
          });
          worker.once('error', reject);
        });

      await Promise.all([runWorker(1), runWorker(2)]);

      const count = db.prepare('SELECT COUNT(*) AS n FROM accounts').get() as { n: number };
      expect(count.n).toBe(20);
      const integrity = db.prepare('PRAGMA integrity_check;').get() as { integrity_check: string };
      expect(integrity.integrity_check).toBe('ok');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
