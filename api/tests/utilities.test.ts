import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { MAX_RECORD_RUPIAH, SCHEDULE_CADENCES, type Rupiah } from '@granary/shared';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Database } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { DEFAULT_ACCOUNT_GROUPS, DEFAULT_CATEGORIES, seedDefaults } from '../src/db/seed.js';
import { BackupService } from '../src/services/backup.js';
import { BookmarksService } from '../src/services/bookmarks.js';
import { ExcelService, MAX_EXCEL_BYTES } from '../src/services/excel.js';
import { NotesService } from '../src/services/notes.js';
import { SchedulesService, runDueSchedules } from '../src/services/schedules.js';
import { DomainError, SettingsService } from '../src/services/settings.js';

const tempDirs: string[] = [];

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) {
    throw new Error(`Missing test fixture: ${label}`);
  }
  return value;
}

function groupByName(name: string): (typeof DEFAULT_ACCOUNT_GROUPS)[number] {
  return must(
    DEFAULT_ACCOUNT_GROUPS.find((g) => g.name === name),
    `account group ${name}`,
  );
}

function categoryByName(name: string): (typeof DEFAULT_CATEGORIES)[number] {
  return must(
    DEFAULT_CATEGORIES.find((c) => c.name === name),
    `category ${name}`,
  );
}

function createTestDb(fileBacked = false): { db: Database; cleanup: () => void } {
  let dbPath = ':memory:';
  let dir: string | undefined;
  if (fileBacked) {
    dir = mkdtempSync(path.join(tmpdir(), 'granary-util-test-'));
    tempDirs.push(dir);
    dbPath = path.join(dir, 'granary.sqlite');
  }

  const db = openDatabase(dbPath);
  migrateDatabase(db);
  seedDefaults(db);

  return {
    db,
    cleanup: () => {
      db.close();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

function insertAccount(
  db: Database,
  opts: {
    id?: string;
    groupId?: string;
    name: string;
    isOnBudget?: boolean;
    initialBalance?: number;
    sortOrder?: number;
  },
): string {
  const id = opts.id ?? crypto.randomUUID();
  const groupId = opts.groupId ?? groupByName('Cash').id;
  const now = '2026-12-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
     VALUES (?, ?, ?, 'IDR', ?, ?, 0, ?, '', ?, ?)`,
  ).run(
    id,
    groupId,
    opts.name,
    opts.initialBalance ?? 0,
    opts.isOnBudget === false ? 0 : 1,
    opts.sortOrder ?? 1,
    now,
    now,
  );
  return id;
}

function insertSubcategory(
  db: Database,
  parentId: string,
  name: string,
  type: 'income' | 'expense' = 'expense',
): string {
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO categories (id, parent_id, type, name, icon, is_archived, sort_order)
     VALUES (?, ?, ?, ?, 'tag', 0, 99)`,
  ).run(id, parentId, type, name);
  return id;
}

function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    });
    stream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    stream.on('error', reject);
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('SettingsService & Transfer-Expense account toggles', () => {
  it('reads seeded defaults, updates settings, validates invalid inputs, and toggles account is_on_budget', () => {
    const { db, cleanup } = createTestDb();
    try {
      const settings = new SettingsService(db);

      expect(settings.getSettings()).toEqual({
        theme: 'system',
        monthStartDay: 1,
        runwayBurnMode: 'avg_3m',
        transferExpenseEnabled: true,
      });

      const updated = settings.updateSettings({
        theme: 'dark',
        monthStartDay: 25,
        runwayBurnMode: 'assigned_burn',
        transferExpenseEnabled: false,
      });

      expect(updated).toEqual({
        theme: 'dark',
        monthStartDay: 25,
        runwayBurnMode: 'assigned_burn',
        transferExpenseEnabled: false,
      });
      expect(settings.getSettings()).toEqual(updated);

      expect(() => settings.updateSettings({ monthStartDay: 31 })).toThrow(DomainError);
      try {
        settings.updateSettings({ monthStartDay: 31 });
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(DomainError);
        const domainErr = err as DomainError;
        expect(domainErr.code).toBe('VALIDATION_ERROR');
        expect(domainErr.statusCode).toBe(400);
        expect(domainErr.details).toBeDefined();
      }

      const savingsGroup = groupByName('Savings');
      const savingsId = insertAccount(db, {
        groupId: savingsGroup.id,
        name: 'Emergency Savings',
        isOnBudget: false,
      });

      const beforeList = settings.listTransferExpenseAccounts();
      expect(beforeList.find((a) => a.id === savingsId)?.isOnBudget).toBe(false);

      const toggledOn = settings.setAccountOnBudget(savingsId, true);
      expect(toggledOn.isOnBudget).toBe(true);

      const toggledOff = settings.setAccountOnBudget(savingsId, false);
      expect(toggledOff.isOnBudget).toBe(false);

      expect(() => settings.setAccountOnBudget(crypto.randomUUID(), true)).toThrow(DomainError);
      try {
        settings.setAccountOnBudget(crypto.randomUUID(), true);
      } catch (err: unknown) {
        const domainErr = err as DomainError;
        expect(domainErr.code).toBe('ACCOUNT_NOT_FOUND');
        expect(domainErr.statusCode).toBe(404);
      }
    } finally {
      cleanup();
    }
  });
});

describe('BookmarksService & NotesService', () => {
  it('supports full Bookmark CRUD, reordering, and validation', () => {
    const { db, cleanup } = createTestDb();
    try {
      const bookmarks = new BookmarksService(db);
      const cashId = insertAccount(db, { name: 'Cash' });
      const bankId = insertAccount(db, { name: 'Bank', groupId: groupByName('Bank').id });
      const foodId = categoryByName('Food').id;
      const salaryId = categoryByName('Salary').id;

      const b1 = bookmarks.create({
        name: 'Morning Coffee',
        type: 'expense',
        accountId: cashId,
        categoryId: foodId,
        amount: 25_000,
        feeAmount: 0,
        note: 'Kopi susu',
        description: '',
      });
      const b2 = bookmarks.create({
        name: 'ATM Top-Up',
        type: 'transfer',
        accountId: bankId,
        toAccountId: cashId,
        amount: 500_000,
        feeAmount: 6_500,
        note: 'Cash withdrawal',
        description: 'ATM',
      });

      expect(bookmarks.list().map((b) => b.id)).toEqual([b1.id, b2.id]);
      expect(bookmarks.getById(b2.id).feeAmount).toBe(6_500);

      const updated = bookmarks.update(b1.id, { amount: 30_000, note: 'Iced latte' });
      expect(updated.amount).toBe(30_000);
      expect(updated.note).toBe('Iced latte');
      expect(updated.name).toBe('Morning Coffee');

      const renamedOnly = bookmarks.update(b1.id, { name: 'Afternoon Coffee' });
      expect(renamedOnly.name).toBe('Afternoon Coffee');
      expect(renamedOnly.amount).toBe(30_000);
      expect(renamedOnly.note).toBe('Iced latte');
      expect(renamedOnly.feeAmount).toBe(0);

      const reordered = bookmarks.reorder([b2.id, b1.id]);
      expect(reordered.map((b) => b.id)).toEqual([b2.id, b1.id]);

      expect(() =>
        bookmarks.create({
          name: 'Bad Category Type',
          type: 'expense',
          accountId: cashId,
          categoryId: salaryId,
          amount: 10_000,
          feeAmount: 0,
          note: '',
          description: '',
        }),
      ).toThrow(DomainError);

      bookmarks.delete(b1.id);
      expect(() => bookmarks.getById(b1.id)).toThrow(DomainError);
    } finally {
      cleanup();
    }
  });

  it('supports Note CRUD, date/month filtering, and pin-first sorting', () => {
    const { db, cleanup } = createTestDb();
    try {
      const notes = new NotesService(db);

      const n1 = notes.create({
        noteDate: '2026-12-05',
        title: 'Rent reminder',
        body: 'Transfer on 1st',
        color: 'amber',
        isPinned: false,
      });
      const n2 = notes.create({
        noteDate: '2026-12-01',
        title: 'Pinned budget goal',
        body: 'Keep food under 2jt',
        color: 'green',
        isPinned: true,
      });
      notes.create({
        noteDate: '2026-11-28',
        title: 'November note',
        body: 'Archive',
        color: 'default',
        isPinned: false,
      });

      const decNotes = notes.list({ month: '2026-12' });
      expect(decNotes.map((n) => n.id)).toEqual([n2.id, n1.id]);

      const pinned = notes.list({ pinnedOnly: true });
      expect(pinned.map((n) => n.id)).toEqual([n2.id]);

      const updated = notes.update(n1.id, { isPinned: true, body: 'Updated body' });
      expect(updated.isPinned).toBe(true);
      expect(updated.body).toBe('Updated body');
      expect(updated.title).toBe('Rent reminder');
      expect(updated.color).toBe('amber');

      const unpinned = notes.update(n1.id, { isPinned: false });
      expect(unpinned.isPinned).toBe(false);
      expect(unpinned.title).toBe('Rent reminder');
      expect(unpinned.body).toBe('Updated body');
      expect(unpinned.color).toBe('amber');

      notes.delete(n1.id);
      expect(() => notes.getById(n1.id)).toThrow(DomainError);
    } finally {
      cleanup();
    }
  });
});

describe('SchedulesService & idempotent runDueSchedules', () => {
  it('validates all 14 supported cadences (rejecting installment cycles) and enforces transfer-expense rules', () => {
    const { db, cleanup } = createTestDb();
    try {
      const schedules = new SchedulesService(db);
      const cashId = insertAccount(db, { name: 'Cash' });
      const savingsId = insertAccount(db, {
        name: 'Savings',
        groupId: groupByName('Savings').id,
        isOnBudget: false,
      });
      const foodId = categoryByName('Food').id;

      for (const cadence of SCHEDULE_CADENCES) {
        const created = schedules.create({
          type: 'expense',
          cadence,
          nextRunDate: '2026-12-15',
          accountId: cashId,
          categoryId: foodId,
          amount: 50_000,
          feeAmount: 0,
          note: `Cadence ${cadence}`,
          description: '',
          isActive: true,
        });
        expect(created.cadence).toBe(cadence);
      }

      expect(schedules.list()).toHaveLength(14);

      expect(() =>
        schedules.create({
          type: 'expense',
          cadence: 'installment_12m' as never,
          nextRunDate: '2026-12-15',
          accountId: cashId,
          categoryId: foodId,
          amount: 100_000,
          feeAmount: 0,
          note: 'Invalid installment',
          description: '',
          isActive: true,
        }),
      ).toThrow(DomainError);

      // On-budget -> off-budget transfer schedule requires an expense category
      expect(() =>
        schedules.create({
          type: 'transfer',
          cadence: 'every_month',
          nextRunDate: '2026-12-15',
          accountId: cashId,
          toAccountId: savingsId,
          amount: 500_000,
          feeAmount: 0,
          note: 'Missing expense category',
          description: '',
          isActive: true,
        }),
      ).toThrow(DomainError);
    } finally {
      cleanup();
    }
  });

  it('catches up missed periods idempotently without duplicating transactions on repeat runs, and respects end_date', () => {
    const { db, cleanup } = createTestDb();
    try {
      const schedules = new SchedulesService(db);
      const bankId = insertAccount(db, { name: 'Bank', groupId: groupByName('Bank').id });
      const cashId = insertAccount(db, { name: 'Cash' });
      const utilId = categoryByName('Utilities').id;

      const weekly = schedules.create({
        type: 'expense',
        cadence: 'every_week',
        nextRunDate: '2026-12-01',
        endDate: '2026-12-20',
        accountId: bankId,
        categoryId: utilId,
        amount: 150_000,
        feeAmount: 0,
        note: 'Internet bill',
        description: 'Weekly test',
        isActive: true,
      });

      const monthlyAnchor = schedules.create({
        type: 'transfer',
        cadence: 'every_month',
        nextRunDate: '2024-01-31',
        accountId: bankId,
        toAccountId: cashId,
        amount: 500_000,
        feeAmount: 2_500,
        note: 'Monthly allowance transfer',
        description: '',
        isActive: true,
      });

      // Incremental leap-year step: Jan 31 -> Feb 29 (first run), then Mar 31 (second run)
      const febRun = runDueSchedules(db, '2024-02-29');
      expect(febRun.generatedCount).toBe(2);

      const marRun = runDueSchedules(db, '2024-03-31');
      expect(marRun.generatedCount).toBe(1);

      const firstRun = runDueSchedules(db, '2026-12-16');
      expect(firstRun.generatedCount).toBeGreaterThanOrEqual(3);

      const weeklyTxs = db
        .prepare('SELECT tx_date, amount FROM transactions WHERE schedule_id = ? ORDER BY tx_date')
        .all(weekly.id) as Array<{ tx_date: string; amount: number }>;
      expect(weeklyTxs).toEqual([
        { tx_date: '2026-12-01', amount: 150_000 },
        { tx_date: '2026-12-08', amount: 150_000 },
        { tx_date: '2026-12-15', amount: 150_000 },
      ]);

      const updatedWeekly = schedules.getById(weekly.id);
      expect(updatedWeekly.isActive).toBe(false);
      expect(updatedWeekly.nextRunDate).toBe('2026-12-22');

      const monthlyTxs = db
        .prepare('SELECT tx_date, fee_amount FROM transactions WHERE schedule_id = ? ORDER BY tx_date')
        .all(monthlyAnchor.id) as Array<{ tx_date: string; fee_amount: number }>;
      expect(monthlyTxs.slice(0, 4)).toEqual([
        { tx_date: '2024-01-31', fee_amount: 2_500 },
        { tx_date: '2024-02-29', fee_amount: 2_500 },
        { tx_date: '2024-03-31', fee_amount: 2_500 },
        { tx_date: '2024-04-30', fee_amount: 2_500 },
      ]);

      // Repeat invocation with same upToDate must produce 0 new transactions
      const repeatRun = runDueSchedules(db, '2026-12-16');
      expect(repeatRun.generatedCount).toBe(0);
      expect(repeatRun.generatedTransactionIds).toEqual([]);

      const countAfterRepeat = (
        db.prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE schedule_id = ?').get(weekly.id) as {
          cnt: number;
        }
      ).cnt;
      expect(countAfterRepeat).toBe(3);
    } finally {
      cleanup();
    }
  });

  it('creates and runs twice_a_month schedules on the 1st and 16th across year boundaries idempotently', () => {
    const { db, cleanup } = createTestDb();
    try {
      const schedules = new SchedulesService(db);
      const bankId = insertAccount(db, { name: 'Bank', groupId: groupByName('Bank').id });
      const salaryId = categoryByName('Salary').id;

      const payroll = schedules.create({
        type: 'income',
        cadence: 'twice_a_month',
        nextRunDate: '2026-12-01',
        accountId: bankId,
        categoryId: salaryId,
        amount: 3_000_000,
        feeAmount: 0,
        note: 'Semi-monthly payroll',
        description: '',
        isActive: true,
      });

      const run = runDueSchedules(db, '2027-01-20');
      expect(run.generatedCount).toBe(4);

      const txs = db
        .prepare('SELECT tx_date, amount FROM transactions WHERE schedule_id = ? ORDER BY tx_date')
        .all(payroll.id) as Array<{ tx_date: string; amount: number }>;
      expect(txs).toEqual([
        { tx_date: '2026-12-01', amount: 3_000_000 },
        { tx_date: '2026-12-16', amount: 3_000_000 },
        { tx_date: '2027-01-01', amount: 3_000_000 },
        { tx_date: '2027-01-16', amount: 3_000_000 },
      ]);

      expect(schedules.getById(payroll.id).nextRunDate).toBe('2027-02-01');
      expect(runDueSchedules(db, '2027-01-20').generatedCount).toBe(0);
    } finally {
      cleanup();
    }
  });

  it('caps runDueSchedules at 1000 occurrences per run and enforces 4-case transfer validation on bookmarks and schedules', () => {
    const { db, cleanup } = createTestDb();
    try {
      const schedules = new SchedulesService(db);
      const bookmarks = new BookmarksService(db);
      const bankId = insertAccount(db, {
        name: 'Bank',
        groupId: groupByName('Bank').id,
        isOnBudget: true,
      });
      const cashId = insertAccount(db, { name: 'Cash', isOnBudget: true });
      const savingsId = insertAccount(db, {
        name: 'Savings',
        groupId: groupByName('Savings').id,
        isOnBudget: false,
      });
      const foodId = categoryByName('Food').id;
      const salaryId = categoryByName('Salary').id;

      // Off -> On transfer bookmark accepts income category, rejects expense category
      const inflowBm = bookmarks.create({
        name: 'Savings Withdrawal',
        type: 'transfer',
        accountId: savingsId,
        toAccountId: bankId,
        categoryId: salaryId,
        amount: 500_000,
        feeAmount: 2_500,
        note: 'Transfer in',
        description: '',
      });
      expect(inflowBm.categoryId).toBe(salaryId);

      expect(() =>
        bookmarks.create({
          name: 'Bad Inflow Cat',
          type: 'transfer',
          accountId: savingsId,
          toAccountId: bankId,
          categoryId: foodId,
          amount: 500_000,
          feeAmount: 0,
          note: '',
          description: '',
        }),
      ).toThrow(DomainError);

      // On -> On internal transfer rejects any category
      expect(() =>
        bookmarks.create({
          name: 'Bad Internal Cat',
          type: 'transfer',
          accountId: bankId,
          toAccountId: cashId,
          categoryId: foodId,
          amount: 100_000,
          feeAmount: 0,
          note: '',
          description: '',
        }),
      ).toThrow(DomainError);

      // Daily schedule spanning > 1000 days caps at 1000 per run
      const daily = schedules.create({
        type: 'expense',
        cadence: 'every_day',
        nextRunDate: '2020-01-01',
        accountId: cashId,
        categoryId: foodId,
        amount: 10_000,
        feeAmount: 0,
        note: 'Daily cap test',
        description: '',
        isActive: true,
      });

      const firstBatch = runDueSchedules(db, '2026-12-31');
      expect(firstBatch.generatedCount).toBe(1_000);
      const afterFirst = schedules.getById(daily.id);
      expect(afterFirst.isActive).toBe(true);
      expect(afterFirst.nextRunDate <= '2026-12-31').toBe(true);
    } finally {
      cleanup();
    }
  });
});

describe('ExcelService export & import round-trip', () => {
  it('exports and imports integer Rupiah transactions including transfers, subcategories, tags, and splits with dry-run & rollback', async () => {
    const source = createTestDb();
    const target = createTestDb();

    try {
      const cashId = insertAccount(source.db, { name: 'Cash' });
      const bankId = insertAccount(source.db, { name: 'Bank', groupId: groupByName('Bank').id });
      const foodId = categoryByName('Food').id;
      const coffeeSubId = insertSubcategory(source.db, foodId, 'Coffee', 'expense');
      const transportId = categoryByName('Transport').id;
      const salaryId = categoryByName('Salary').id;

      // Mirror accounts and subcategory in target DB
      insertAccount(target.db, { name: 'Cash' });
      insertAccount(target.db, { name: 'Bank', groupId: groupByName('Bank').id });
      const targetCoffeeSubId = insertSubcategory(target.db, foodId, 'Coffee', 'expense');

      const now = '2026-12-10T03:00:00.000Z';
      // 1. Income
      const incomeId = crypto.randomUUID();
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, NULL, 0, 'income', ?, '2026-12-01', ?, NULL, ?, 10000000, 0, 'December salary', 'Payroll', NULL, ?, ?)`,
        )
        .run(incomeId, now, bankId, salaryId, now, now);

      // 2. Transfer with fee
      const transferId = crypto.randomUUID();
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, NULL, 0, 'transfer', ?, '2026-12-05', ?, ?, NULL, 1500000, 6500, 'Withdraw cash', 'ATM', NULL, ?, ?)`,
        )
        .run(transferId, now, bankId, cashId, now, now);

      // 3. Split expense (parent 125000 = 45000 Coffee + 80000 Transport) with tag
      const splitParentId = crypto.randomUUID();
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, NULL, 1, 'expense', ?, '2026-12-10', ?, NULL, NULL, 125000, 0, 'Morning commute', 'Grab + coffee', NULL, ?, ?)`,
        )
        .run(splitParentId, now, cashId, now, now);
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, ?, 0, 'expense', ?, '2026-12-10', ?, NULL, ?, 45000, 0, 'Espresso', '', NULL, ?, ?)`,
        )
        .run(crypto.randomUUID(), splitParentId, now, cashId, coffeeSubId, now, now);
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, ?, 0, 'expense', ?, '2026-12-10', ?, NULL, ?, 80000, 0, 'Gojek', '', NULL, ?, ?)`,
        )
        .run(crypto.randomUUID(), splitParentId, now, cashId, transportId, now, now);

      const tagId = crypto.randomUUID();
      source.db.prepare('INSERT INTO tags (id, name) VALUES (?, ?)').run(tagId, 'commute');
      source.db
        .prepare('INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)')
        .run(splitParentId, tagId);

      const sourceExcel = new ExcelService(source.db);
      const exported = await sourceExcel.exportWorkbookBuffer({
        from: '2026-12-01',
        to: '2026-12-31',
      });
      expect(Buffer.isBuffer(exported)).toBe(true);
      expect(exported.byteLength).toBeGreaterThan(0);

      const targetExcel = new ExcelService(target.db);
      // Dry-run preview
      const dryRun = await targetExcel.importWorkbook(exported, { dryRun: true });
      expect(dryRun.valid).toBe(true);
      expect(dryRun.errors).toEqual([]);
      expect(dryRun.dryRun).toBe(true);
      expect(dryRun.transactionCount).toBe(3);
      expect(dryRun.insertedCount).toBe(0);
      expect(
        (target.db.prepare('SELECT COUNT(*) AS cnt FROM transactions').get() as { cnt: number }).cnt,
      ).toBe(0);

      // Atomic commit
      const committed = await targetExcel.importWorkbook(exported, { dryRun: false });
      expect(committed.valid).toBe(true);
      expect(committed.insertedCount).toBe(3);

      const importedParents = target.db
        .prepare('SELECT * FROM transactions WHERE parent_tx_id IS NULL ORDER BY tx_date ASC')
        .all() as Array<{
        id: string;
        is_split_parent: number;
        type: string;
        amount: number;
        fee_amount: number;
        note: string;
      }>;
      expect(importedParents).toHaveLength(3);
      expect(importedParents.map((r) => [r.type, r.amount, r.fee_amount, r.is_split_parent])).toEqual([
        ['income', 10_000_000, 0, 0],
        ['transfer', 1_500_000, 6_500, 0],
        ['expense', 125_000, 0, 1],
      ]);

      const splitRow = must(importedParents[2], 'imported split parent');
      expect(splitRow.note).toBe('Morning commute');
      const importedChildren = target.db
        .prepare('SELECT amount, note, category_id FROM transactions WHERE parent_tx_id = ? ORDER BY amount ASC')
        .all(splitRow.id) as Array<{ amount: Rupiah; note: string; category_id: string }>;
      expect(importedChildren).toEqual([
        { amount: 45_000, note: 'Espresso', category_id: targetCoffeeSubId },
        { amount: 80_000, note: 'Gojek', category_id: transportId },
      ]);

      const importedTags = target.db
        .prepare(
          'SELECT t.name FROM tags t JOIN transaction_tags tt ON tt.tag_id = t.id WHERE tt.transaction_id = ?',
        )
        .all(splitRow.id) as Array<{ name: string }>;
      expect(importedTags).toEqual([{ name: 'commute' }]);

      // Invalid workbook rejection (fractional Rupiah, missing account, 1-line split group) rolls back atomically
      const badWb = new ExcelJS.Workbook();
      const ws = badWb.addWorksheet('Transactions');
      ws.addRow(['Date', 'Type', 'Account', 'To Account', 'Category', 'Amount', 'Note', 'Split Group']);
      ws.addRow(['2026-12-11', 'expense', 'Cash', '', 'Food', 10000, 'Valid row', '']);
      ws.addRow(['2026-12-12', 'expense', 'NonExistent', '', 'Food', 12.5, 'Invalid row', '']);
      ws.addRow(['2026-12-13', 'expense', 'Cash', '', 'Food', 20000, 'Lonely split', 'split-1']);
      const badBuf = Buffer.from(new Uint8Array(await badWb.xlsx.writeBuffer()));

      const previewBad = await targetExcel.importWorkbook(badBuf, { dryRun: true });
      expect(previewBad.valid).toBe(false);
      expect(previewBad.errors.length).toBeGreaterThanOrEqual(3);

      await expect(targetExcel.importWorkbook(badBuf, { dryRun: false })).rejects.toThrow(
        DomainError,
      );
      // Count remains unchanged (still 5 rows = 3 parents + 2 split children)
      expect(
        (target.db.prepare('SELECT COUNT(*) AS cnt FROM transactions').get() as { cnt: number }).cnt,
      ).toBe(5);
    } finally {
      source.cleanup();
      target.cleanup();
    }
  });

  it('neutralizes formula injection on export, unescapes on import, round-trips off->on inflow transfers, and enforces Excel security limits', async () => {
    const source = createTestDb();
    const target = createTestDb();

    try {
      const bankId = insertAccount(source.db, {
        name: 'Bank',
        groupId: groupByName('Bank').id,
        isOnBudget: true,
      });
      const savingsId = insertAccount(source.db, {
        name: 'Savings',
        groupId: groupByName('Savings').id,
        isOnBudget: false,
      });
      const salaryId = categoryByName('Salary').id;
      const foodId = categoryByName('Food').id;

      insertAccount(target.db, {
        name: 'Bank',
        groupId: groupByName('Bank').id,
        isOnBudget: true,
      });
      insertAccount(target.db, {
        name: 'Savings',
        groupId: groupByName('Savings').id,
        isOnBudget: false,
      });

      const now = '2026-12-10T03:00:00.000Z';
      const formulaTxId = crypto.randomUUID();
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, NULL, 0, 'expense', ?, '2026-12-10', ?, NULL, ?, 50000, 0, '=CMD|" /C calc"!A0', '+SUM(1,2)', NULL, ?, ?)`,
        )
        .run(formulaTxId, now, bankId, foodId, now, now);

      const tagId = crypto.randomUUID();
      source.db.prepare('INSERT INTO tags (id, name) VALUES (?, ?)').run(tagId, '@urgent');
      source.db
        .prepare('INSERT INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)')
        .run(formulaTxId, tagId);

      // Off -> On transfer with fee + income category
      source.db
        .prepare(
          `INSERT INTO transactions (id, parent_tx_id, is_split_parent, type, occurred_at, tx_date, account_id, to_account_id, category_id, amount, fee_amount, note, description, schedule_id, created_at, updated_at)
           VALUES (?, NULL, 0, 'transfer', ?, '2026-12-11', ?, ?, ?, 400000, 3500, '-rebalance', ' @memo', NULL, ?, ?)`,
        )
        .run(crypto.randomUUID(), now, savingsId, bankId, salaryId, now, now);

      const sourceExcel = new ExcelService(source.db);
      const exported = await sourceExcel.exportWorkbookBuffer();

      // Inspect raw exported cells to prove formula payloads are neutralized with a leading '
      const inspectWb = new ExcelJS.Workbook();
      await inspectWb.xlsx.read(Readable.from(exported));
      const sheet = must(inspectWb.getWorksheet('Transactions'), 'Transactions sheet');
      expect(sheet.getRow(2).getCell(10).value).toBe('\'=CMD|" /C calc"!A0');
      expect(sheet.getRow(2).getCell(11).value).toBe("'+SUM(1,2)");
      expect(sheet.getRow(2).getCell(12).value).toBe("'@urgent");
      expect(sheet.getRow(3).getCell(10).value).toBe("'-rebalance");
      expect(sheet.getRow(3).getCell(11).value).toBe("' @memo");

      // Re-import into target DB: restores literal text and round-trips off->on income category + fee
      const targetExcel = new ExcelService(target.db);
      const imported = await targetExcel.importWorkbook(exported, { dryRun: false });
      expect(imported.valid).toBe(true);
      expect(imported.insertedCount).toBe(2);

      const restoredRows = target.db
        .prepare('SELECT type, category_id, amount, fee_amount, note, description FROM transactions ORDER BY tx_date ASC')
        .all() as Array<{
        type: string;
        category_id: string | null;
        amount: number;
        fee_amount: number;
        note: string;
        description: string;
      }>;
      expect(restoredRows[0]).toEqual({
        type: 'expense',
        category_id: foodId,
        amount: 50_000,
        fee_amount: 0,
        note: '=CMD|" /C calc"!A0',
        description: '+SUM(1,2)',
      });
      expect(restoredRows[1]).toEqual({
        type: 'transfer',
        category_id: salaryId,
        amount: 400_000,
        fee_amount: 3_500,
        note: '-rebalance',
        description: '@memo',
      });

      const restoredTag = target.db
        .prepare('SELECT name FROM tags WHERE name = ?')
        .get('@urgent') as { name: string } | undefined;
      expect(restoredTag?.name).toBe('@urgent');

      // Security checks: invalid ZIP magic bytes, corrupt ZIP static error, > 10MB cap
      await expect(
        targetExcel.importWorkbook(Buffer.from('not a zip file', 'utf8'), { dryRun: true }),
      ).rejects.toMatchObject({
        code: 'INVALID_EXCEL_FILE',
        statusCode: 400,
      });

      const corruptZip = Buffer.concat([
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
        Buffer.from('corrupt-payload-bytes', 'utf8'),
      ]);
      await expect(targetExcel.importWorkbook(corruptZip, { dryRun: true })).rejects.toMatchObject({
        code: 'INVALID_EXCEL_FILE',
        message: 'Unable to parse Excel workbook',
        statusCode: 400,
      });

      const oversizedBuf = Buffer.alloc(MAX_EXCEL_BYTES + 1, 0x50);
      await expect(targetExcel.importWorkbook(oversizedBuf, { dryRun: true })).rejects.toMatchObject(
        {
          code: 'PAYLOAD_TOO_LARGE',
          statusCode: 413,
        },
      );

      // Dry-run enforces field length caps and split-group sumRupiah overflow
      const capWb = new ExcelJS.Workbook();
      const capWs = capWb.addWorksheet('Transactions');
      capWs.addRow(['Date', 'Type', 'Account', 'To Account', 'Category', 'Amount', 'Note', 'Description', 'Tags', 'Split Group', 'Parent Note']);
      capWs.addRow([
        '2026-12-12',
        'expense',
        'Bank',
        '',
        'Food',
        MAX_RECORD_RUPIAH,
        'n'.repeat(501),
        'd'.repeat(2001),
        Array.from({ length: 51 }, (_, i) => `t${String(i)}`).join(', '),
        'huge-split',
        'p'.repeat(501),
      ]);
      capWs.addRow([
        '2026-12-12',
        'expense',
        'Bank',
        '',
        'Food',
        MAX_RECORD_RUPIAH,
        'second',
        '',
        'x'.repeat(65),
        'huge-split',
        '',
      ]);
      const capBuf = Buffer.from(new Uint8Array(await capWb.xlsx.writeBuffer()));
      const capPreview = await targetExcel.importWorkbook(capBuf, { dryRun: true });
      expect(capPreview.valid).toBe(false);
      expect(capPreview.errors.some((e) => e.field === 'Note')).toBe(true);
      expect(capPreview.errors.some((e) => e.field === 'Description')).toBe(true);
      expect(capPreview.errors.some((e) => e.field === 'Parent Note')).toBe(true);
      expect(capPreview.errors.some((e) => e.field === 'Tags')).toBe(true);
      expect(capPreview.errors.some((e) => e.field === 'Amount')).toBe(true);

      // Synthetic ZIP central directory claiming > 50 MB uncompressed rejected fail-closed with 400
      const fakeZipBomb = Buffer.alloc(4 + 46 + 22, 0);
      fakeZipBomb.writeUInt32LE(0x04034b50, 0); // local header magic
      fakeZipBomb.writeUInt32LE(0x02014b50, 4); // central directory entry magic
      fakeZipBomb.writeUInt32LE(60 * 1024 * 1024, 4 + 24); // 60 MB uncompressed size
      fakeZipBomb.writeUInt32LE(0x06054b50, 50); // EOCD magic
      fakeZipBomb.writeUInt16LE(1, 50 + 10); // totalEntries = 1
      fakeZipBomb.writeUInt32LE(46, 50 + 12); // cdSize = 46
      fakeZipBomb.writeUInt32LE(4, 50 + 16); // cdOffset = 4
      await expect(targetExcel.importWorkbook(fakeZipBomb, { dryRun: true })).rejects.toMatchObject({
        code: 'INVALID_EXCEL_FILE',
        statusCode: 400,
      });

      // Concurrent importWorkbook() calls reject the second overlapping call with 429 TOO_MANY_REQUESTS
      const validBuf = await sourceExcel.exportWorkbookBuffer();
      const firstRun = targetExcel.importWorkbook(validBuf, { dryRun: true });
      await expect(targetExcel.importWorkbook(validBuf, { dryRun: true })).rejects.toMatchObject({
        code: 'TOO_MANY_REQUESTS',
        statusCode: 429,
      });
      await firstRun;
      // Slot is released after first worker exits
      const afterRelease = await targetExcel.importWorkbook(validBuf, { dryRun: true });
      expect(afterRelease.dryRun).toBe(true);
    } finally {
      source.cleanup();
      target.cleanup();
    }
  });
});

describe('BackupService (VACUUM INTO)', () => {
  it('creates an atomic readable SQLite snapshot buffer and stream with guaranteed temp cleanup', async () => {
    const { db, cleanup } = createTestDb(true);
    const snapshotDirs: string[] = [];

    try {
      insertAccount(db, { name: 'Backup Wallet', initialBalance: 2_500_000 });
      const backup = new BackupService(db);

      const buf = backup.createSnapshotBuffer();
      expect(buf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');

      const verifyDir = mkdtempSync(path.join(tmpdir(), 'granary-verify-backup-'));
      snapshotDirs.push(verifyDir);
      const verifyPath = path.join(verifyDir, 'restored.sqlite');
      writeFileSync(verifyPath, buf);

      const restoredDb = openDatabase(verifyPath);
      try {
        const account = restoredDb
          .prepare('SELECT name, initial_balance FROM accounts WHERE name = ?')
          .get('Backup Wallet') as { name: string; initial_balance: number } | undefined;
        expect(account).toEqual({ name: 'Backup Wallet', initial_balance: 2_500_000 });
      } finally {
        restoredDb.close();
      }

      const handle = backup.createSnapshotStream();
      const streamTempDir = path.dirname(String(handle.stream.path));
      expect(existsSync(streamTempDir)).toBe(true);
      expect(handle.sizeBytes).toBeGreaterThan(0);
      expect(handle.filename).toMatch(/^granary-backup-\d{4}-\d{2}-\d{2}\.sqlite$/);
      const streamedBuf = await readStreamToBuffer(handle.stream);
      handle.cleanup();
      expect(streamedBuf.subarray(0, 15).toString('utf8')).toBe('SQLite format 3');
      expect(existsSync(streamTempDir)).toBe(false);

      // Single-flight lock rejects a second concurrent snapshot stream with 429 until cleanup runs
      const first = backup.createSnapshotStream();
      try {
        let lockErr: unknown;
        try {
          backup.createSnapshotStream();
        } catch (err: unknown) {
          lockErr = err;
        }
        expect(lockErr).toBeInstanceOf(DomainError);
        expect(lockErr).toMatchObject({ code: 'TOO_MANY_REQUESTS', statusCode: 429 });
      } finally {
        first.cleanup();
      }
      const afterRelease = backup.createSnapshotStream();
      afterRelease.cleanup();
    } finally {
      for (const dir of snapshotDirs) {
        rmSync(dir, { recursive: true, force: true });
      }
      cleanup();
    }
  });
});
