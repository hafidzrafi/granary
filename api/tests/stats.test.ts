import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { seedDefaults, SYSTEM_TRANSFER_FEE_CATEGORY_ID } from '../src/db/seed.js';
import {
  DomainError,
  StatsService,
  getCategoryDrillDown,
  getFilterSummary,
  getStats,
} from '../src/services/stats.js';
import { SettingsService } from '../src/services/settings.js';
import { TransactionsService } from '../src/services/transactions.js';

const GROUP_CASH = '10000000-0000-4000-8000-000000000001';
const GROUP_BANK = '10000000-0000-4000-8000-000000000002';
const GROUP_SAVINGS = '10000000-0000-4000-8000-000000000004';
const GROUP_INVESTMENTS = '10000000-0000-4000-8000-000000000006';

const CAT_SALARY = '20000000-0000-4000-8000-000000000001';
const CAT_FOOD = '20000000-0000-4000-8000-000000000101';
const CAT_TRANSPORT = '20000000-0000-4000-8000-000000000102';
const CAT_SHOPPING = '20000000-0000-4000-8000-000000000108';

function setupDb(): Database {
  const db = openDatabase(':memory:');
  migrateDatabase(db);
  seedDefaults(db);
  return db;
}

function insertAccount(
  db: Database,
  opts: {
    groupId: string;
    name: string;
    isOnBudget: boolean;
  },
): string {
  const id = randomUUID();
  const now = '2026-05-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO accounts (id, group_id, name, currency, initial_balance, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
     VALUES (?, ?, ?, 'IDR', 0, ?, 0, 1, '', ?, ?)`,
  ).run(id, opts.groupId, opts.name, opts.isOnBudget ? 1 : 0, now, now);
  return id;
}

function insertSubcategory(db: Database, parentId: string, name: string): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO categories (id, parent_id, type, name, icon, is_archived, sort_order)
     VALUES (?, ?, 'expense', ?, 'tag', 0, 10)`,
  ).run(id, parentId, name);
  return id;
}

function insertTx(
  db: Database,
  opts: {
    parentTxId?: string | null;
    isSplitParent?: boolean;
    type: 'income' | 'expense' | 'transfer';
    txDate: string;
    accountId: string;
    toAccountId?: string | null;
    categoryId?: string | null;
    amount: number;
    feeAmount?: number;
    note?: string;
  },
): string {
  const id = randomUUID();
  const occurredAt = `${opts.txDate}T05:00:00.000Z`;
  db.prepare(
    `INSERT INTO transactions (
      id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
      account_id, to_account_id, category_id, amount, fee_amount,
      note, description, schedule_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', NULL, ?, ?)`,
  ).run(
    id,
    opts.parentTxId ?? null,
    opts.isSplitParent ? 1 : 0,
    opts.type,
    occurredAt,
    opts.txDate,
    opts.accountId,
    opts.toAccountId ?? null,
    opts.categoryId ?? null,
    opts.amount,
    opts.feeAmount ?? 0,
    opts.note ?? '',
    occurredAt,
    occurredAt,
  );
  return id;
}

describe('StatsService (distributions, 4-case Transfer-Expense matrix, 8-month drill-down, Filter summary)', () => {
  it('computes Weekly/Monthly/Annually/Period distributions with zero split double counting and 4-case Transfer-Expense matrix', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { groupId: GROUP_BANK, name: 'BCA', isOnBudget: true });
      const cashId = insertAccount(db, { groupId: GROUP_CASH, name: 'Wallet', isOnBudget: true });
      const savingsId = insertAccount(db, { groupId: GROUP_SAVINGS, name: 'Savings', isOnBudget: false });
      const investId = insertAccount(db, { groupId: GROUP_INVESTMENTS, name: 'Stocks', isOnBudget: false });

      const diningSub = insertSubcategory(db, CAT_FOOD, 'Dining');

      // Regular income: 5_000_000
      insertTx(db, {
        type: 'income',
        txDate: '2026-12-01',
        accountId: bankId,
        categoryId: CAT_SALARY,
        amount: 5_000_000,
      });

      // Split expense: parent 300_000 -> Dining 200_000 + Transport 100_000
      const splitParent = insertTx(db, {
        isSplitParent: true,
        type: 'expense',
        txDate: '2026-12-08',
        accountId: bankId,
        categoryId: null,
        amount: 300_000,
      });
      insertTx(db, {
        parentTxId: splitParent,
        type: 'expense',
        txDate: '2026-12-08',
        accountId: bankId,
        categoryId: diningSub,
        amount: 200_000,
      });
      insertTx(db, {
        parentTxId: splitParent,
        type: 'expense',
        txDate: '2026-12-08',
        accountId: bankId,
        categoryId: CAT_TRANSPORT,
        amount: 100_000,
      });

      // Case 1: on -> on (500_000 principal excluded; 6_500 fee -> Transfer Fee expense)
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-09',
        accountId: bankId,
        toAccountId: cashId,
        amount: 500_000,
        feeAmount: 6_500,
      });

      // Case 2: on -> off (1_000_000 -> Shopping expense; 2_500 fee -> Transfer Fee expense)
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-10',
        accountId: bankId,
        toAccountId: investId,
        categoryId: CAT_SHOPPING,
        amount: 1_000_000,
        feeAmount: 2_500,
      });

      // Case 3: off -> on (400_000 -> Income)
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-11',
        accountId: savingsId,
        toAccountId: bankId,
        categoryId: CAT_SALARY,
        amount: 400_000,
        feeAmount: 1_000,
      });

      // Case 4: off -> off (excluded)
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-12',
        accountId: savingsId,
        toAccountId: investId,
        amount: 700_000,
        feeAmount: 5_000,
      });

      const monthly = getStats(db, {
        mode: 'monthly',
        type: 'expense',
        anchorDate: '2026-12-15',
      });
      expect(monthly.totalIncome).toBe(5_400_000);
      expect(monthly.totalExpense).toBe(1_309_000);
      expect(monthly.totalAmount).toBe(1_309_000);
      expect(monthly.categories[0]?.categoryId).toBe(CAT_SHOPPING);
      expect(monthly.categories[0]?.amount).toBe(1_000_000);

      const foodRow = monthly.categories.find((c) => c.categoryId === CAT_FOOD);
      expect(foodRow?.amount).toBe(200_000);
      expect(foodRow?.subcategories).toHaveLength(1);
      expect(foodRow?.subcategories[0]?.categoryId).toBe(diningSub);

      const feeRow = monthly.categories.find((c) => c.categoryId === SYSTEM_TRANSFER_FEE_CATEGORY_ID);
      expect(feeRow?.amount).toBe(9_000);

      // Weekly mode (2026-12-07 Mon .. 2026-12-13 Sun)
      const weekly = getStats(db, {
        mode: 'weekly',
        type: 'expense',
        anchorDate: '2026-12-10',
      });
      expect(weekly.from).toBe('2026-12-07');
      expect(weekly.to).toBe('2026-12-13');
      expect(weekly.totalExpense).toBe(1_309_000);

      // Annually mode
      const annually = getStats(db, {
        mode: 'annually',
        type: 'income',
        anchorDate: '2026-12-15',
      });
      expect(annually.from).toBe('2026-01-01');
      expect(annually.to).toBe('2026-12-31');
      expect(annually.totalIncome).toBe(5_400_000);

      // Transfer Fee drill-down
      const feeDrill = getCategoryDrillDown(db, SYSTEM_TRANSFER_FEE_CATEGORY_ID, {
        anchorMonth: '2026-12',
      });
      expect(feeDrill.totalAmount).toBe(9_000);
      expect(feeDrill.dailyFeed.every((d) => d.items.every((i) => i.isTransferFee))).toBe(true);

      // Period mode validation
      expect(() =>
        getStats(db, {
          mode: 'period',
          type: 'expense',
          from: '2026-12-20',
          to: '2026-12-01',
        }),
      ).toThrow(DomainError);
    } finally {
      db.close();
    }
  });

  it('builds 8-month Category/Subcategory Drill-Down trend and matching daily feed', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { groupId: GROUP_BANK, name: 'BCA', isOnBudget: true });
      const diningSub = insertSubcategory(db, CAT_FOOD, 'Dining');
      const coffeeSub = insertSubcategory(db, CAT_FOOD, 'Coffee');

      insertTx(db, {
        type: 'expense',
        txDate: '2026-06-10',
        accountId: bankId,
        categoryId: diningSub,
        amount: 120_000,
        note: 'Lunch',
      });
      insertTx(db, {
        type: 'expense',
        txDate: '2026-12-05',
        accountId: bankId,
        categoryId: coffeeSub,
        amount: 45_000,
        note: 'Espresso',
      });
      insertTx(db, {
        type: 'expense',
        txDate: '2026-12-05',
        accountId: bankId,
        categoryId: diningSub,
        amount: 85_000,
        note: 'Dinner',
      });

      const drill = getCategoryDrillDown(db, CAT_FOOD, { anchorMonth: '2026-12' });
      expect(drill.trend).toHaveLength(8);
      expect(drill.trend[0]?.month).toBe('2026-05');
      expect(drill.trend[7]?.month).toBe('2026-12');
      expect(drill.trend.find((m) => m.month === '2026-06')?.amount).toBe(120_000);
      expect(drill.trend.find((m) => m.month === '2026-12')?.amount).toBe(130_000);
      expect(drill.totalAmount).toBe(250_000);
      expect(drill.subcategories).toHaveLength(2);
      expect(drill.dailyFeed[0]?.txDate).toBe('2026-12-05');
      expect(drill.dailyFeed[0]?.totalAmount).toBe(130_000);

      // Subcategory filter
      const coffeeOnly = getCategoryDrillDown(db, CAT_FOOD, {
        anchorMonth: '2026-12',
        subcategoryId: coffeeSub,
      });
      expect(coffeeOnly.totalAmount).toBe(45_000);
      expect(coffeeOnly.dailyFeed).toHaveLength(1);
    } finally {
      db.close();
    }
  });

  it('produces Filter summary for INCOME, EXPENSES, and ACCOUNT ring gauges', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { groupId: GROUP_BANK, name: 'BCA', isOnBudget: true });
      const savingsId = insertAccount(db, { groupId: GROUP_SAVINGS, name: 'Savings', isOnBudget: false });

      insertTx(db, {
        type: 'income',
        txDate: '2026-12-01',
        accountId: bankId,
        categoryId: CAT_SALARY,
        amount: 4_000_000,
      });
      insertTx(db, {
        type: 'expense',
        txDate: '2026-12-02',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 300_000,
      });
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-03',
        accountId: bankId,
        toAccountId: savingsId,
        categoryId: CAT_SHOPPING,
        amount: 1_000_000,
        feeAmount: 5_000,
      });

      const svc = new StatsService(db);
      const summary = svc.getFilterSummary({ from: '2026-12-01', to: '2026-12-31' });
      expect(summary.income.total).toBe(4_000_000);
      expect(summary.expenses.total).toBe(1_305_000);
      expect(summary.netCashflow).toBe(2_695_000);

      const bankAcc = summary.accounts.items.find((a) => a.accountId === bankId);
      const savingsAcc = summary.accounts.items.find((a) => a.accountId === savingsId);
      expect(bankAcc?.inflow).toBe(4_000_000);
      expect(bankAcc?.outflow).toBe(1_305_000);
      expect(savingsAcc?.inflow).toBe(1_000_000);
      expect(savingsAcc?.outflow).toBe(0);

      expect(() =>
        getFilterSummary(db, { from: '2026-12-31', to: '2026-12-01' }),
      ).toThrow(DomainError);
    } finally {
      db.close();
    }
  });

  it('maintains off->on inflow fee + income category parity with Transactions and respects transferExpenseEnabled: false', () => {
    const db = setupDb();
    try {
      const settings = new SettingsService(db);
      const txService = new TransactionsService(db);
      const bankId = insertAccount(db, { groupId: GROUP_BANK, name: 'BCA', isOnBudget: true });
      const savingsId = insertAccount(db, {
        groupId: GROUP_SAVINGS,
        name: 'Savings',
        isOnBudget: false,
      });

      // Off -> On transfer with fee + income category
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-05',
        accountId: savingsId,
        toAccountId: bankId,
        categoryId: CAT_SALARY,
        amount: 400_000,
        feeAmount: 3_500,
      });
      // On -> Off transfer with expense category + fee
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-06',
        accountId: bankId,
        toAccountId: savingsId,
        categoryId: CAT_SHOPPING,
        amount: 600_000,
        feeAmount: 2_500,
      });

      const txSummary = txService.listTransactions({ from: '2026-12-01', to: '2026-12-31' }).summary;
      const statsIncome = getStats(db, {
        mode: 'monthly',
        type: 'income',
        anchorDate: '2026-12-15',
      });
      const filterSummary = getFilterSummary(db, { from: '2026-12-01', to: '2026-12-31' });

      expect(statsIncome.totalIncome).toBe(400_000);
      expect(statsIncome.totalExpense).toBe(602_500);
      expect(statsIncome.categories.find((c) => c.categoryId === CAT_SALARY)?.amount).toBe(400_000);
      expect(filterSummary.income.total).toBe(txSummary.income);
      expect(filterSummary.expenses.total).toBe(txSummary.expenses);
      expect(statsIncome.totalIncome).toBe(txSummary.income);
      expect(statsIncome.totalExpense).toBe(txSummary.expenses);

      // Disable transferExpenseEnabled -> all transfers classified as internal
      settings.updateSettings({ transferExpenseEnabled: false });

      const disabledStats = getStats(db, {
        mode: 'monthly',
        type: 'expense',
        anchorDate: '2026-12-15',
      });
      const disabledFilter = getFilterSummary(db, { from: '2026-12-01', to: '2026-12-31' });
      const disabledTx = txService.listTransactions({
        from: '2026-12-01',
        to: '2026-12-31',
      }).summary;
      const shoppingDrill = getCategoryDrillDown(db, CAT_SHOPPING, { anchorMonth: '2026-12' });
      const salaryDrill = getCategoryDrillDown(db, CAT_SALARY, { anchorMonth: '2026-12' });
      const feeDrill = getCategoryDrillDown(db, SYSTEM_TRANSFER_FEE_CATEGORY_ID, {
        anchorMonth: '2026-12',
      });

      expect(disabledStats.totalIncome).toBe(0);
      expect(disabledStats.totalExpense).toBe(2_500);
      expect(disabledFilter.income.total).toBe(disabledTx.income);
      expect(disabledFilter.expenses.total).toBe(disabledTx.expenses);
      expect(shoppingDrill.totalAmount).toBe(0);
      expect(salaryDrill.totalAmount).toBe(0);
      expect(feeDrill.totalAmount).toBe(2_500);

      // Off-budget -> off-budget fee must never be counted as expense even when disabled
      const loanId = insertAccount(db, { groupId: GROUP_SAVINGS, name: 'Loan', isOnBudget: false });
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-07',
        accountId: savingsId,
        toAccountId: loanId,
        amount: 100_000,
        feeAmount: 5_000,
      });
      const afterOffStats = getStats(db, {
        mode: 'monthly',
        type: 'expense',
        anchorDate: '2026-12-15',
      });
      expect(afterOffStats.totalExpense).toBe(2_500);
    } finally {
      db.close();
    }
  });
});
