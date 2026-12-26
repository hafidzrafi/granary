import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { seedDefaults, SYSTEM_TRANSFER_FEE_CATEGORY_ID } from '../src/db/seed.js';
import {
  BudgetService,
  DomainError,
  computeBudgetSummary,
  deleteBudgetTarget,
  getCategoryBudgetTargets,
  listBudgetTargets,
  moveMoney,
  setEnvelopeAssigned,
  upsertBudgetTarget,
} from '../src/services/budget.js';
import { SettingsService } from '../src/services/settings.js';

const GROUP_BANK = '10000000-0000-4000-8000-000000000002';
const GROUP_SAVINGS = '10000000-0000-4000-8000-000000000004';
const GROUP_LOANS = '10000000-0000-4000-8000-000000000010';

const CAT_SALARY = '20000000-0000-4000-8000-000000000001';
const CAT_FOOD = '20000000-0000-4000-8000-000000000101';
const CAT_TRANSPORT = '20000000-0000-4000-8000-000000000102';
const CAT_HOUSEHOLD = '20000000-0000-4000-8000-000000000103';

function setupDb(): Database {
  const db = openDatabase(':memory:');
  migrateDatabase(db);
  seedDefaults(db);
  return db;
}

function insertAccount(
  db: Database,
  opts: {
    id?: string;
    groupId?: string;
    name: string;
    initialBalance?: number;
    initialBalanceDate?: string | null;
    isOnBudget?: boolean;
  },
): string {
  const id = opts.id ?? randomUUID();
  const now = '2026-10-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO accounts (id, group_id, name, currency, initial_balance, initial_balance_date, is_on_budget, is_hidden, sort_order, note, created_at, updated_at)
     VALUES (?, ?, ?, 'IDR', ?, ?, ?, 0, 1, '', ?, ?)`,
  ).run(
    id,
    opts.groupId ?? GROUP_BANK,
    opts.name,
    opts.initialBalance ?? 0,
    opts.initialBalanceDate ?? null,
    (opts.isOnBudget ?? true) ? 1 : 0,
    now,
    now,
  );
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
    id?: string;
    parentTxId?: string | null;
    isSplitParent?: boolean;
    type: 'income' | 'expense' | 'transfer';
    txDate: string;
    occurredAt?: string;
    accountId: string;
    toAccountId?: string | null;
    categoryId?: string | null;
    amount: number;
    feeAmount?: number;
  },
): string {
  const id = opts.id ?? randomUUID();
  const occurredAt = opts.occurredAt ?? `${opts.txDate}T05:00:00.000Z`;
  db.prepare(
    `INSERT INTO transactions (
      id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
      account_id, to_account_id, category_id, amount, fee_amount,
      note, description, schedule_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', NULL, ?, ?)`,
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
    occurredAt,
    occurredAt,
  );
  return id;
}

describe('BudgetService (YNAB zero-based engine & targets)', () => {
  it('computes Ready to Assign including on-budget initial balances, inflows, off-budget-to-on-budget transfers, and excludes off-budget accounts', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, {
        name: 'BCA',
        groupId: GROUP_BANK,
        initialBalance: 2_000_000,
        isOnBudget: true,
      });
      const savingsId = insertAccount(db, {
        name: 'Emergency Savings',
        groupId: GROUP_SAVINGS,
        initialBalance: 10_000_000,
        isOnBudget: false,
      });
      const loanId = insertAccount(db, {
        name: 'Car Loan',
        groupId: GROUP_LOANS,
        initialBalance: -5_000_000,
        isOnBudget: false,
      });

      // On-budget income: +3_000_000
      insertTx(db, {
        type: 'income',
        txDate: '2026-11-05',
        accountId: bankId,
        categoryId: CAT_SALARY,
        amount: 3_000_000,
      });
      // Off-budget income (must NOT enter Ready to Assign)
      insertTx(db, {
        type: 'income',
        txDate: '2026-11-06',
        accountId: savingsId,
        categoryId: CAT_SALARY,
        amount: 999_000,
      });
      // Transfer from off-budget Savings -> on-budget Bank (+500_000 to RTA)
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-11-10',
        accountId: savingsId,
        toAccountId: bankId,
        amount: 500_000,
        feeAmount: 2_500,
      });
      // Transfer from on-budget Bank -> off-budget Loan (-1_000_000 principal to Household, -6_500 Transfer Fee)
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-11-15',
        accountId: bankId,
        toAccountId: loanId,
        categoryId: CAT_HOUSEHOLD,
        amount: 1_000_000,
        feeAmount: 6_500,
      });

      setEnvelopeAssigned(db, '2026-11', CAT_HOUSEHOLD, 1_200_000);
      setEnvelopeAssigned(db, '2026-11', SYSTEM_TRANSFER_FEE_CATEGORY_ID, 10_000);

      const summary = computeBudgetSummary(db, '2026-11');
      // on_budget_cash = 2_000_000 + 3_000_000 + 500_000 - 1_000_000 - 6_500 = 4_493_500
      expect(summary.onBudgetCash).toBe(4_493_500);
      // total inflows = 2_000_000 (initial) + 3_000_000 + 500_000 = 5_500_000
      // assigned = 1_200_000 + 10_000 = 1_210_000
      // readyToAssign = 5_500_000 - 1_210_000 = 4_290_000
      expect(summary.readyToAssign).toBe(4_290_000);

      const household = summary.envelopes.find((e) => e.categoryId === CAT_HOUSEHOLD);
      const feeEnv = summary.envelopes.find((e) => e.categoryId === SYSTEM_TRANSFER_FEE_CATEGORY_ID);
      expect(household?.activity).toBe(-1_000_000);
      expect(household?.available).toBe(200_000);
      expect(feeEnv?.activity).toBe(-6_500);
      expect(feeEnv?.available).toBe(3_500);

      // Accounting identity: readyToAssign + SUM(max(0, available)) == onBudgetCash
      const sumPositiveAvailable = summary.envelopes.reduce(
        (acc, e) => acc + Math.max(0, e.available),
        0,
      );
      expect(summary.readyToAssign + sumPositiveAvailable).toBe(summary.onBudgetCash);
    } finally {
      db.close();
    }
  });

  it('prevents double counting on split transactions and rolls up subcategory activity into top-level envelopes', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { name: 'BCA', initialBalance: 1_000_000, isOnBudget: true });
      const groceriesSubId = insertSubcategory(db, CAT_FOOD, 'Groceries');
      const snacksSubId = insertSubcategory(db, CAT_FOOD, 'Snacks');

      // Manual split expense: parent 300_000, children 200_000 (Groceries) + 100_000 (Transport)
      const parentId = insertTx(db, {
        isSplitParent: true,
        type: 'expense',
        txDate: '2026-11-12',
        accountId: bankId,
        categoryId: null,
        amount: 300_000,
      });
      insertTx(db, {
        parentTxId: parentId,
        type: 'expense',
        txDate: '2026-11-12',
        accountId: bankId,
        categoryId: groceriesSubId,
        amount: 200_000,
      });
      insertTx(db, {
        parentTxId: parentId,
        type: 'expense',
        txDate: '2026-11-12',
        accountId: bankId,
        categoryId: CAT_TRANSPORT,
        amount: 100_000,
      });

      // Refund on expense subcategory: +50_000
      insertTx(db, {
        type: 'income',
        txDate: '2026-11-14',
        accountId: bankId,
        categoryId: snacksSubId,
        amount: 50_000,
      });

      setEnvelopeAssigned(db, '2026-11', CAT_FOOD, 500_000);
      setEnvelopeAssigned(db, '2026-11', CAT_TRANSPORT, 200_000);

      const summary = computeBudgetSummary(db, '2026-11');
      const food = summary.envelopes.find((e) => e.categoryId === CAT_FOOD);
      const transport = summary.envelopes.find((e) => e.categoryId === CAT_TRANSPORT);

      expect(food?.activity).toBe(-150_000);
      expect(food?.available).toBe(350_000);
      expect(transport?.activity).toBe(-100_000);
      expect(transport?.available).toBe(100_000);
      expect(summary.onBudgetCash).toBe(750_000);
      expect(summary.readyToAssign).toBe(300_000);
      expect(summary.readyToAssign + summary.totalAvailable).toBe(summary.onBudgetCash);
    } finally {
      db.close();
    }
  });

  it('rolls positive balances forward and absorbs prior-month overspending into next month Ready to Assign', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { name: 'BCA', initialBalance: 1_000_000, isOnBudget: true });
      setEnvelopeAssigned(db, '2026-10', CAT_FOOD, 300_000);
      setEnvelopeAssigned(db, '2026-10', CAT_TRANSPORT, 100_000);

      // Oct: Food spends 200_000 (100_000 positive rollover); Transport spends 180_000 (80_000 overspent)
      insertTx(db, {
        type: 'expense',
        txDate: '2026-10-10',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 200_000,
      });
      insertTx(db, {
        type: 'expense',
        txDate: '2026-10-15',
        accountId: bankId,
        categoryId: CAT_TRANSPORT,
        amount: 180_000,
      });

      const oct = computeBudgetSummary(db, '2026-10');
      expect(oct.readyToAssign).toBe(600_000);
      expect(oct.totalOverspending).toBe(80_000);
      // Identity check with current-month overspending adjustment:
      const octPos = oct.envelopes.reduce((s, e) => s + Math.max(0, e.available), 0);
      expect(oct.readyToAssign + octPos - oct.totalOverspending).toBe(oct.onBudgetCash);

      // Nov: Transport resets to 0 rollover; Food starts with 100_000 rollover; RTA absorbs 80_000
      const nov = computeBudgetSummary(db, '2026-11');
      const novFood = nov.envelopes.find((e) => e.categoryId === CAT_FOOD);
      const novTransport = nov.envelopes.find((e) => e.categoryId === CAT_TRANSPORT);
      expect(novFood?.rollover).toBe(100_000);
      expect(novFood?.available).toBe(100_000);
      expect(novTransport?.rollover).toBe(0);
      expect(novTransport?.available).toBe(0);
      expect(nov.priorMonthsOverspending).toBe(80_000);
      expect(nov.readyToAssign).toBe(520_000);
      expect(nov.readyToAssign + nov.totalAvailable).toBe(nov.onBudgetCash);

      // Dec (even with empty Nov): identity still holds
      const dec = computeBudgetSummary(db, '2026-12');
      expect(dec.readyToAssign).toBe(520_000);
      expect(dec.readyToAssign + dec.totalAvailable).toBe(dec.onBudgetCash);
    } finally {
      db.close();
    }
  });

  it('executes moveMoney atomically (including READY_TO_ASSIGN) and rolls back with DomainError on invalid moves', () => {
    const db = setupDb();
    try {
      insertAccount(db, { name: 'BCA', initialBalance: 1_000_000, isOnBudget: true });
      const svc = new BudgetService(db);

      // Move from READY_TO_ASSIGN to Food
      const afterFund = svc.moveMoney('2026-12', {
        fromCategoryId: 'READY_TO_ASSIGN',
        toCategoryId: CAT_FOOD,
        amount: 400_000,
      });
      expect(afterFund.readyToAssign).toBe(600_000);
      expect(afterFund.envelopes.find((e) => e.categoryId === CAT_FOOD)?.assigned).toBe(400_000);

      // Move from Food to Transport
      const afterMove = moveMoney(db, '2026-12', {
        fromCategoryId: CAT_FOOD,
        toCategoryId: CAT_TRANSPORT,
        amount: 150_000,
      });
      expect(afterMove.envelopes.find((e) => e.categoryId === CAT_FOOD)?.available).toBe(250_000);
      expect(afterMove.envelopes.find((e) => e.categoryId === CAT_TRANSPORT)?.available).toBe(150_000);

      // Move back to READY_TO_ASSIGN
      const afterReturn = svc.moveMoney('2026-12', {
        fromCategoryId: CAT_TRANSPORT,
        toCategoryId: 'READY_TO_ASSIGN',
        amount: 50_000,
      });
      expect(afterReturn.readyToAssign).toBe(650_000);
      expect(afterReturn.envelopes.find((e) => e.categoryId === CAT_TRANSPORT)?.available).toBe(100_000);

      // Invalid move: insufficient envelope balance -> throws DomainError and leaves balances untouched
      expect(() =>
        svc.moveMoney('2026-12', {
          fromCategoryId: CAT_TRANSPORT,
          toCategoryId: CAT_FOOD,
          amount: 200_000,
        }),
      ).toThrow(DomainError);

      try {
        svc.moveMoney('2026-12', {
          fromCategoryId: CAT_TRANSPORT,
          toCategoryId: CAT_FOOD,
          amount: 200_000,
        });
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(DomainError);
        if (err instanceof DomainError) {
          expect(err.code).toBe('INSUFFICIENT_ENVELOPE_FUNDS');
          expect(err.statusCode).toBe(400);
        }
      }

      // Invalid move: same source and target or income category or insufficient READY_TO_ASSIGN
      expect(() =>
        svc.moveMoney('2026-12', {
          fromCategoryId: CAT_FOOD,
          toCategoryId: CAT_FOOD,
          amount: 10_000,
        }),
      ).toThrow(DomainError);
      expect(() =>
        svc.moveMoney('2026-12', {
          fromCategoryId: 'READY_TO_ASSIGN',
          toCategoryId: CAT_SALARY,
          amount: 10_000,
        }),
      ).toThrow(DomainError);
      expect(() =>
        svc.moveMoney('2026-12', {
          fromCategoryId: 'READY_TO_ASSIGN',
          toCategoryId: CAT_FOOD,
          amount: 900_000,
        }),
      ).toThrow(DomainError);

      // Balances unchanged after invalid attempts
      const check = svc.getBudgetSummary('2026-12');
      expect(check.envelopes.find((e) => e.categoryId === CAT_TRANSPORT)?.available).toBe(100_000);
      expect(check.envelopes.find((e) => e.categoryId === CAT_FOOD)?.available).toBe(250_000);
    } finally {
      db.close();
    }
  });

  it('supports category_budget_targets CRUD with DEFAULT and YYYY-MM overrides', () => {
    const db = setupDb();
    try {
      upsertBudgetTarget(db, CAT_FOOD, { monthKey: 'DEFAULT', targetAmount: 1_500_000 });
      upsertBudgetTarget(db, CAT_FOOD, { monthKey: '2026-12', targetAmount: 2_200_000 });
      upsertBudgetTarget(db, CAT_TRANSPORT, { monthKey: 'DEFAULT', targetAmount: 400_000 });

      const nov = computeBudgetSummary(db, '2026-11');
      const dec = computeBudgetSummary(db, '2026-12');
      expect(nov.envelopes.find((e) => e.categoryId === CAT_FOOD)?.target).toBe(1_500_000);
      expect(dec.envelopes.find((e) => e.categoryId === CAT_FOOD)?.target).toBe(2_200_000);
      expect(dec.envelopes.find((e) => e.categoryId === CAT_TRANSPORT)?.target).toBe(400_000);

      const foodTargets = getCategoryBudgetTargets(db, CAT_FOOD);
      expect(foodTargets.defaultAmount).toBe(1_500_000);
      expect(foodTargets.overrides).toEqual({ '2026-12': 2_200_000 });

      const all = listBudgetTargets(db);
      expect(all).toHaveLength(3);

      deleteBudgetTarget(db, CAT_FOOD, '2026-12');
      const decAfterDelete = computeBudgetSummary(db, '2026-12');
      expect(decAfterDelete.envelopes.find((e) => e.categoryId === CAT_FOOD)?.target).toBe(1_500_000);

      expect(() => {
        deleteBudgetTarget(db, CAT_FOOD, '2026-12');
      }).toThrow(DomainError);
    } finally {
      db.close();
    }
  });

  it('classifies all transfers as internal when transferExpenseEnabled is false and preserves inflow fee parity', () => {
    const db = setupDb();
    try {
      const settings = new SettingsService(db);
      const bankId = insertAccount(db, {
        name: 'BCA',
        groupId: GROUP_BANK,
        initialBalance: 2_000_000,
        isOnBudget: true,
      });
      const savingsId = insertAccount(db, {
        name: 'Savings',
        groupId: GROUP_SAVINGS,
        initialBalance: 5_000_000,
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
        categoryId: CAT_HOUSEHOLD,
        amount: 600_000,
        feeAmount: 2_500,
      });

      // Enabled (default): inflow +400k (no inflow fee expense), outflow -600k household & -2.5k fee
      const enabled = computeBudgetSummary(db, '2026-12');
      expect(enabled.onBudgetCash).toBe(1_797_500);
      expect(enabled.readyToAssign).toBe(2_400_000);
      expect(enabled.envelopes.find((e) => e.categoryId === CAT_HOUSEHOLD)?.activity).toBe(-600_000);
      expect(
        enabled.envelopes.find((e) => e.categoryId === SYSTEM_TRANSFER_FEE_CATEGORY_ID)?.activity,
      ).toBe(-2_500);

      // Disabled: envelope activity for CAT_HOUSEHOLD is 0, but physical onBudgetCash (1_797_500)
      // still reflects real money leaving/entering BCA, and only fees paid by on-budget accounts
      // (-2_500) hit Transfer Fee (3_500 fee on Savings -> BCA was paid by off-budget Savings).
      settings.updateSettings({ transferExpenseEnabled: false });
      const disabled = computeBudgetSummary(db, '2026-12');
      expect(disabled.onBudgetCash).toBe(1_797_500);
      expect(disabled.readyToAssign).toBe(1_800_000);
      expect(disabled.envelopes.find((e) => e.categoryId === CAT_HOUSEHOLD)?.activity).toBe(0);
      expect(
        disabled.envelopes.find((e) => e.categoryId === SYSTEM_TRANSFER_FEE_CATEGORY_ID)?.activity,
      ).toBe(-2_500);
      const posAvail = disabled.envelopes.reduce((s, e) => s + Math.max(0, e.available), 0);
      expect(disabled.readyToAssign + posAvail - disabled.totalOverspending).toBe(
        disabled.onBudgetCash,
      );

      // Off-budget -> Off-budget transfer with fee must never touch onBudgetCash or Transfer Fee
      const loanId = insertAccount(db, {
        name: 'Loan',
        groupId: GROUP_LOANS,
        initialBalance: 0,
        isOnBudget: false,
      });
      insertTx(db, {
        type: 'transfer',
        txDate: '2026-12-07',
        accountId: savingsId,
        toAccountId: loanId,
        amount: 100_000,
        feeAmount: 5_000,
      });
      const afterOffBudgetFee = computeBudgetSummary(db, '2026-12');
      expect(afterOffBudgetFee.onBudgetCash).toBe(1_797_500);
      expect(
        afterOffBudgetFee.envelopes.find((e) => e.categoryId === SYSTEM_TRANSFER_FEE_CATEGORY_ID)
          ?.activity,
      ).toBe(-2_500);
    } finally {
      db.close();
    }
  });

  it('excludes on-budget account initial_balance before initial_balance_date in onBudgetCash and readyToAssign', () => {
    const db = setupDb();
    try {
      insertAccount(db, {
        name: 'Future Dec Account',
        groupId: GROUP_BANK,
        initialBalance: 4_000_000,
        initialBalanceDate: '2026-12-01',
        isOnBudget: true,
      });
      insertAccount(db, {
        name: 'Legacy Account',
        groupId: GROUP_BANK,
        initialBalance: 1_000_000,
        initialBalanceDate: null,
        isOnBudget: true,
      });

      const nov = computeBudgetSummary(db, '2026-11');
      expect(nov.onBudgetCash).toBe(1_000_000);
      expect(nov.readyToAssign).toBe(1_000_000);

      const dec = computeBudgetSummary(db, '2026-12');
      expect(dec.onBudgetCash).toBe(5_000_000);
      expect(dec.readyToAssign).toBe(5_000_000);
    } finally {
      db.close();
    }
  });
});
