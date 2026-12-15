import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

  it('creates all 13 tables and 6 transaction indexes idempotently', () => {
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

      expect(indexes).toHaveLength(6);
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
});
