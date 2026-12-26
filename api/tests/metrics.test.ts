import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { seedDefaults } from '../src/db/seed.js';
import { setEnvelopeAssigned, upsertBudgetTarget } from '../src/services/budget.js';
import {
  DomainError,
  MetricsService,
  computeAgeOfMoney,
  computeDailyAllowance,
  computeFinancialRunway,
} from '../src/services/metrics.js';

const GROUP_BANK = '10000000-0000-4000-8000-000000000002';
const GROUP_SAVINGS = '10000000-0000-4000-8000-000000000004';
const GROUP_LOANS = '10000000-0000-4000-8000-000000000010';

const CAT_SALARY = '20000000-0000-4000-8000-000000000001';
const CAT_FOOD = '20000000-0000-4000-8000-000000000101';
const CAT_TRANSPORT = '20000000-0000-4000-8000-000000000102';

function setupDb(): Database {
  const db = openDatabase(':memory:');
  migrateDatabase(db);
  seedDefaults(db);
  return db;
}

function insertAccount(
  db: Database,
  opts: {
    groupId?: string;
    name: string;
    initialBalance?: number;
    initialBalanceDate?: string | null;
    isOnBudget?: boolean;
  },
): string {
  const id = randomUUID();
  const now = '2026-08-01T00:00:00.000Z';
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

function insertTx(
  db: Database,
  opts: {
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
  const id = randomUUID();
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

describe('MetricsService (Age of Money, Daily Allowance, Financial Runway)', () => {
  it('computes FIFO Age of Money across split outflows, bucket spans, and last-10 window', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { name: 'BCA', isOnBudget: true });
      const savingsId = insertAccount(db, {
        name: 'Off-Budget Savings',
        groupId: GROUP_SAVINGS,
        isOnBudget: false,
      });

      // Empty -> null
      expect(computeAgeOfMoney(db, '2026-12-31')).toBeNull();

      // Bucket 1: 2026-11-01 +1_000_000
      insertTx(db, {
        type: 'income',
        txDate: '2026-11-01',
        accountId: bankId,
        categoryId: CAT_SALARY,
        amount: 1_000_000,
      });
      // Bucket 2: 2026-11-11 +1_000_000
      insertTx(db, {
        type: 'income',
        txDate: '2026-11-11',
        accountId: bankId,
        categoryId: CAT_SALARY,
        amount: 1_000_000,
      });
      // Off-budget income (must be ignored by FIFO)
      insertTx(db, {
        type: 'income',
        txDate: '2026-10-01',
        accountId: savingsId,
        categoryId: CAT_SALARY,
        amount: 5_000_000,
      });

      // Outflow 1 on 2026-11-11: 600_000 -> consumes 600k of Bucket 1 (age = 10 days)
      insertTx(db, {
        type: 'expense',
        txDate: '2026-11-11',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 600_000,
      });
      // Outflow 2 on 2026-11-21: 600_000 -> consumes 400k of Bucket 1 (age 20) + 200k of Bucket 2 (age 10)
      // Weighted age = (400k*20 + 200k*10)/600k = 10_000_000 / 600_000 = 16.6666...
      insertTx(db, {
        type: 'expense',
        txDate: '2026-11-21',
        accountId: bankId,
        categoryId: CAT_TRANSPORT,
        amount: 600_000,
      });

      const ageTwo = computeAgeOfMoney(db, '2026-11-30');
      expect(ageTwo).not.toBeNull();
      expect(ageTwo as number).toBeCloseTo((10 + 50 / 3) / 2, 4);

      // Add 10 more outflows of 50_000 on 2026-12-01 (all from Bucket 2: age 20 days each)
      // Last 10 outflows will ALL be the 10 on 2026-12-01, pushing earlier 2 out of the 10-outflow window!
      for (let i = 0; i < 10; i++) {
        insertTx(db, {
          type: 'expense',
          txDate: '2026-12-01',
          occurredAt: `2026-12-01T0${String(i % 9)}:00:00.000Z`,
          accountId: bankId,
          categoryId: CAT_FOOD,
          amount: 50_000,
        });
      }

      expect(computeAgeOfMoney(db, '2026-12-01')).toBe(20);
    } finally {
      db.close();
    }
  });

  it('seeds Age of Money FIFO buckets from positive on-budget initial balances', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, {
        name: 'BCA',
        initialBalance: 500_000,
        initialBalanceDate: '2026-12-01',
        isOnBudget: true,
      });
      // Future opening balance after cutoffDate must NOT be seeded
      insertAccount(db, {
        name: 'Future Wallet',
        initialBalance: 1_000_000,
        initialBalanceDate: '2026-12-20',
        isOnBudget: true,
      });

      // Undated opening balance coexisting with dated opening balance must not precede older dated bucket
      insertAccount(db, {
        name: 'Undated Cash',
        initialBalance: 500_000,
        initialBalanceDate: null,
        isOnBudget: true,
      });

      insertTx(db, {
        type: 'expense',
        txDate: '2026-12-11',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 100_000,
      });

      expect(computeAgeOfMoney(db, '2026-12-11')).toBe(10);
    } finally {
      db.close();
    }
  });

  it('computes Daily Spend Allowance using Asia/Jakarta remainingDaysInMonth', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { name: 'BCA', initialBalance: 3_100_000, isOnBudget: true });
      setEnvelopeAssigned(db, '2026-12', CAT_FOOD, 2_000_000);
      setEnvelopeAssigned(db, '2026-12', CAT_TRANSPORT, 1_100_000);
      insertTx(db, {
        type: 'expense',
        txDate: '2026-12-10',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 100_000,
      });

      // Total available = 3_000_000
      // At 2026-12-22T18:00:00Z -> in Asia/Jakarta (UTC+7) it is 2026-12-23 01:00!
      // Days remaining in Dec (31 days) inclusive of Dec 23 = 31 - 23 + 1 = 9 days
      const allowance = computeDailyAllowance(db, '2026-12', '2026-12-22T18:00:00.000Z');
      expect(allowance).toBe(Math.floor(3_000_000 / 9));

      // On Dec 31 Jakarta -> 1 day remaining
      expect(computeDailyAllowance(db, '2026-12', '2026-12-31')).toBe(3_000_000);
    } finally {
      db.close();
    }
  });

  it('computes Financial Runway in both avg_3m and assigned_burn modes', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { name: 'BCA', initialBalance: 10_000_000, isOnBudget: true });
      const savingsId = insertAccount(db, {
        name: 'Savings',
        groupId: GROUP_SAVINGS,
        initialBalance: 50_000_000,
        isOnBudget: false,
      });
      insertAccount(db, {
        name: 'Loan',
        groupId: GROUP_LOANS,
        initialBalance: -4_000_000,
        isOnBudget: false,
      });

      // Completed months prior to 2026-12: Sep (2M), Oct (4M), Nov (3M) -> avg = 3M/mo
      insertTx(db, {
        type: 'expense',
        txDate: '2026-09-15',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 2_000_000,
      });
      insertTx(db, {
        type: 'expense',
        txDate: '2026-10-15',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 4_000_000,
      });
      insertTx(db, {
        type: 'expense',
        txDate: '2026-11-15',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 3_000_000,
      });
      // Off-budget expense (must be ignored)
      insertTx(db, {
        type: 'expense',
        txDate: '2026-11-20',
        accountId: savingsId,
        categoryId: CAT_FOOD,
        amount: 5_000_000,
      });

      const svc = new MetricsService(db);
      const avg3m = svc.computeFinancialRunway('avg_3m', '2026-12');
      // liquidCash = 10M - (2M + 4M + 3M) = 1M; burnRate = 3M -> runwayMonths = 0.3, days = 10
      expect(avg3m.liquidCash).toBe(1_000_000);
      expect(avg3m.burnRate).toBe(3_000_000);
      expect(avg3m.runwayMonths).toBe(0.3);
      expect(avg3m.runwayDays).toBe(10);

      // Add income so liquidCash is 9_000_000
      insertTx(db, {
        type: 'income',
        txDate: '2026-12-01',
        accountId: bankId,
        categoryId: CAT_SALARY,
        amount: 8_000_000,
      });

      // assigned_burn using envelope assigned + fallback target
      setEnvelopeAssigned(db, '2026-12', CAT_FOOD, 2_000_000);
      upsertBudgetTarget(db, CAT_TRANSPORT, { monthKey: 'DEFAULT', targetAmount: 1_000_000 });

      const assignedBurn = computeFinancialRunway(db, 'assigned_burn', '2026-12');
      expect(assignedBurn.liquidCash).toBe(9_000_000);
      expect(assignedBurn.burnRate).toBe(3_000_000);
      expect(assignedBurn.runwayMonths).toBe(3);
      expect(assignedBurn.runwayDays).toBe(90);

      expect(() => computeAgeOfMoney(db, '2026-02-30')).toThrow(DomainError);
    } finally {
      db.close();
    }
  });

  it('falls back to current-month annualized pace for avg_3m when no prior month exists and returns null when burnRate is 0', () => {
    const db = setupDb();
    try {
      const bankId = insertAccount(db, { name: 'BCA', initialBalance: 10_000_000, isOnBudget: true });
      const zeroBurn = computeFinancialRunway(db, 'avg_3m', '2026-12', '2026-12-10');
      expect(zeroBurn.burnRate).toBe(0);
      expect(zeroBurn.runwayMonths).toBeNull();
      expect(zeroBurn.runwayDays).toBeNull();

      insertTx(db, {
        type: 'expense',
        txDate: '2026-12-05',
        accountId: bankId,
        categoryId: CAT_FOOD,
        amount: 1_000_000,
      });

      // On 2026-12-10 (10 elapsed days of 31): annualized monthly pace = round(1M / 10 * 31) = 3_100_000
      const currentPace = computeFinancialRunway(db, 'avg_3m', '2026-12', '2026-12-10');
      expect(currentPace.liquidCash).toBe(9_000_000);
      expect(currentPace.burnRate).toBe(3_100_000);
      expect(currentPace.runwayMonths).toBe(2.9);
      expect(currentPace.runwayDays).toBe(Math.floor((9_000_000 / 3_100_000) * 30));
    } finally {
      db.close();
    }
  });

  it('excludes account initial_balance before initial_balance_date in Financial Runway liquidCash', () => {
    const db = setupDb();
    try {
      insertAccount(db, {
        name: 'Future Dec Bank',
        initialBalance: 6_000_000,
        initialBalanceDate: '2026-12-01',
        isOnBudget: true,
      });
      upsertBudgetTarget(db, CAT_FOOD, { monthKey: 'DEFAULT', targetAmount: 2_000_000 });

      const novRunway = computeFinancialRunway(db, 'assigned_burn', '2026-11');
      expect(novRunway.liquidCash).toBe(0);
      expect(novRunway.runwayMonths).toBe(0);

      const decRunway = computeFinancialRunway(db, 'assigned_burn', '2026-12');
      expect(decRunway.liquidCash).toBe(6_000_000);
      expect(decRunway.runwayMonths).toBe(3);
    } finally {
      db.close();
    }
  });
});
