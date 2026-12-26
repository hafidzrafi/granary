import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import {
  DEFAULT_ACCOUNT_GROUPS,
  SYSTEM_TRANSFER_FEE_CATEGORY_ID,
  seedDefaults,
} from '../src/db/seed.js';
import { AccountsService, DomainError } from '../src/services/accounts.js';
import { CategoriesService } from '../src/services/categories.js';
import { SettingsService } from '../src/services/settings.js';
import { TransactionsService } from '../src/services/transactions.js';

let db: Database;
let accounts: AccountsService;
let categories: CategoriesService;
let transactions: TransactionsService;

const SALARY_ID = '20000000-0000-4000-8000-000000000001';
const FOOD_ID = '20000000-0000-4000-8000-000000000101';
const TRANSPORT_ID = '20000000-0000-4000-8000-000000000102';
const SHOPPING_ID = '20000000-0000-4000-8000-000000000108';

function groupByName(name: string): string {
  const found = DEFAULT_ACCOUNT_GROUPS.find((g) => g.name === name);
  if (found === undefined) {
    throw new Error(`Missing group ${name}`);
  }
  return found.id;
}

beforeEach(() => {
  db = openDatabase(':memory:');
  migrateDatabase(db);
  seedDefaults(db);
  accounts = new AccountsService(db);
  categories = new CategoriesService(db);
  transactions = new TransactionsService(db);
});

afterEach(() => {
  db.close();
});

describe('CategoriesService (strict 2-level hierarchy + Transfer Fee protection)', () => {
  it('enforces max 2 levels and protects system Transfer Fee category', () => {
    const groceries = categories.createCategory({
      parentId: FOOD_ID,
      type: 'expense',
      name: 'Groceries',
      icon: 'shopping-cart',
    });
    expect(groceries.parentId).toBe(FOOD_ID);

    // 3rd level must fail
    expect(() => {
      categories.createCategory({
        parentId: groceries.id,
        type: 'expense',
        name: 'Produce',
      });
    }).toThrow(DomainError);

    // Mismatched type must fail
    expect(() => {
      categories.createCategory({
        parentId: FOOD_ID,
        type: 'income',
        name: 'Bad Income Sub',
      });
    }).toThrow(DomainError);

    // Deleting or archiving Transfer Fee must fail
    expect(() => {
      categories.deleteCategory(SYSTEM_TRANSFER_FEE_CATEGORY_ID);
    }).toThrow(DomainError);
    expect(() => {
      categories.updateCategory(SYSTEM_TRANSFER_FEE_CATEGORY_ID, { isArchived: true });
    }).toThrow(DomainError);
  });
});

describe('TransactionsService (Splits, Transfer-Expense matrix, Bulk, Calendar, Monthly)', () => {
  it('creates, updates, and cascade-deletes Manual Split transactions atomically', () => {
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'BCA',
      initialBalance: 1_000_000,
    });

    const created = transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-15',
      accountId: bank.id,
      amount: 150_000,
      note: 'Supermarket',
      tags: ['groceries', 'weekly'],
      splits: [
        { categoryId: FOOD_ID, amount: 100_000, note: 'Produce' },
        { categoryId: SHOPPING_ID, amount: 50_000, note: 'Detergent' },
      ],
    });

    expect(created.isSplitParent).toBe(true);
    expect(created.categoryId).toBeNull();
    expect(created.splits).toHaveLength(2);
    expect(created.tags).toEqual(['groceries', 'weekly']);
    expect(accounts.getAccount(bank.id).balance).toBe(850_000);

    // Ledger queries parent_tx_id IS NULL (only 1 top-level row with 2 attached children)
    const feed = transactions.listTransactions({ from: '2026-12-01', to: '2026-12-31' });
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]?.splits).toHaveLength(2);
    expect(feed.summary).toEqual({ income: 0, expenses: 150_000, total: -150_000 });

    // Updating split children atomically replaces them
    const updated = transactions.updateTransaction(created.id, {
      amount: 120_000,
      splits: [
        { categoryId: FOOD_ID, amount: 70_000, note: 'Produce' },
        { categoryId: TRANSPORT_ID, amount: 50_000, note: 'Parking' },
      ],
    });
    expect(updated.amount).toBe(120_000);
    expect(updated.splits).toHaveLength(2);
    expect(accounts.getAccount(bank.id).balance).toBe(880_000);

    // Sum mismatch fails atomically and preserves prior splits
    expect(() => {
      transactions.updateTransaction(created.id, {
        amount: 200_000,
        splits: [
          { categoryId: FOOD_ID, amount: 100_000 },
          { categoryId: TRANSPORT_ID, amount: 50_000 },
        ],
      });
    }).toThrow(DomainError);
    expect(accounts.getAccount(bank.id).balance).toBe(880_000);

    // Deleting parent cascades to all split children
    transactions.deleteTransaction(created.id);
    const childCount = db
      .prepare('SELECT COUNT(*) AS cnt FROM transactions WHERE parent_tx_id = ?')
      .get(created.id) as { cnt: number };
    expect(childCount.cnt).toBe(0);
    expect(accounts.getAccount(bank.id).balance).toBe(1_000_000);
  });

  it('implements all 4 Transfer-Expense combinations accurately', () => {
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'Bank',
      initialBalance: 5_000_000,
      isOnBudget: true,
    });
    const cash = accounts.createAccount({
      groupId: groupByName('Cash'),
      name: 'Cash',
      initialBalance: 0,
      isOnBudget: true,
    });
    const invest = accounts.createAccount({
      groupId: groupByName('Investments'),
      name: 'Index Fund',
      initialBalance: 0,
      isOnBudget: false,
    });
    const savings = accounts.createAccount({
      groupId: groupByName('Savings'),
      name: 'Vault',
      initialBalance: 2_000_000,
      isOnBudget: false,
    });

    // 1. on-budget -> on-budget: internal movement, only fee counts as expense
    const t1 = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-01',
      accountId: bank.id,
      toAccountId: cash.id,
      amount: 500_000,
      feeAmount: 2_500,
    });
    expect(t1.transferKind).toBe('internal');

    // 2. on-budget -> off-budget: requires expense category, counts as expense + fee
    expect(() => {
      transactions.createTransaction({
        type: 'transfer',
        txDate: '2026-12-02',
        accountId: bank.id,
        toAccountId: invest.id,
        amount: 1_000_000,
      });
    }).toThrow(DomainError);

    const t2 = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-02',
      accountId: bank.id,
      toAccountId: invest.id,
      categoryId: SHOPPING_ID,
      amount: 1_000_000,
      feeAmount: 5_000,
    });
    expect(t2.transferKind).toBe('outflow');

    // 3. off-budget -> on-budget: counts as income
    const t3 = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-03',
      accountId: savings.id,
      toAccountId: bank.id,
      amount: 300_000,
    });
    expect(t3.transferKind).toBe('inflow');

    // 4. off-budget -> off-budget: excluded from Trans. income/expense totals
    const t4 = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-04',
      accountId: savings.id,
      toAccountId: invest.id,
      amount: 200_000,
    });
    expect(t4.transferKind).toBe('off_budget');

    const ledger = transactions.listTransactions({ from: '2026-12-01', to: '2026-12-31' });
    expect(ledger.summary).toEqual({
      income: 300_000,
      expenses: 1_007_500, // 2500 fee (t1) + 1000000 + 5000 fee (t2)
      total: -707_500,
    });

    expect(accounts.getAccount(bank.id).balance).toBe(5_000_000 - 502_500 - 1_005_000 + 300_000);
    expect(accounts.getAccount(cash.id).balance).toBe(500_000);
    expect(accounts.getAccount(invest.id).balance).toBe(1_200_000);
    expect(accounts.getAccount(savings.id).balance).toBe(1_500_000);
  });

  it('executes atomic bulk mutations, cursor pagination, calendar, and monthly weekly breakdown', () => {
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'BCA',
      initialBalance: 0,
    });
    const cash = accounts.createAccount({
      groupId: groupByName('Cash'),
      name: 'Cash',
      initialBalance: 0,
    });

    const tx1 = transactions.createTransaction({
      type: 'income',
      txDate: '2026-12-01',
      accountId: bank.id,
      categoryId: SALARY_ID,
      amount: 3_000_000,
      note: 'Paycheck',
    });
    const tx2 = transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-01',
      accountId: bank.id,
      categoryId: FOOD_ID,
      amount: 75_000,
      note: 'Dinner',
    });
    const tx3 = transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-10',
      accountId: bank.id,
      categoryId: FOOD_ID,
      amount: 25_000,
      note: 'Coffee',
    });

    // Atomic bulk rollback when one ID violates category type
    expect(() => {
      transactions.bulkMutate({
        action: 'update_category',
        ids: [tx1.id, tx2.id],
        categoryId: TRANSPORT_ID,
      });
    }).toThrow(DomainError);
    expect(transactions.getTransaction(tx2.id).categoryId).toBe(FOOD_ID);

    // Bulk update note, account, date, and delete
    transactions.bulkMutate({
      action: 'update_note',
      ids: [tx2.id, tx3.id],
      note: 'Updated meal',
    });
    expect(transactions.getTransaction(tx2.id).note).toBe('Updated meal');

    transactions.bulkMutate({
      action: 'update_account',
      ids: [tx2.id, tx3.id],
      accountId: cash.id,
    });
    expect(accounts.getAccount(cash.id).balance).toBe(-100_000);

    transactions.bulkMutate({
      action: 'update_date',
      ids: [tx3.id],
      txDate: '2026-12-12',
    });
    expect(transactions.getTransaction(tx3.id).txDate).toBe('2026-12-12');

    // Cursor pagination
    const page1 = transactions.listTransactions({ limit: 2 });
    expect(page1.items).toHaveLength(2);
    expect(page1.nextCursor).not.toBeNull();
    const page2 = transactions.listTransactions({
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items).toHaveLength(1);
    expect(page2.nextCursor).toBeNull();

    // Calendar & Monthly
    const calendar = transactions.getCalendar('2026-12');
    expect(calendar.summary).toEqual({
      income: 3_000_000,
      expenses: 100_000,
      total: 2_900_000,
    });
    expect(calendar.days).toEqual([
      { date: '2026-12-01', income: 3_000_000, expenses: 75_000, total: 2_925_000, count: 2 },
      { date: '2026-12-12', income: 0, expenses: 25_000, total: -25_000, count: 1 },
    ]);

    const monthly = transactions.getMonthly('2026');
    expect(monthly.months).toHaveLength(12);
    const dec = monthly.months[11];
    expect(dec?.income).toBe(3_000_000);
    expect(dec?.expenses).toBe(100_000);
    expect(dec?.weeks.length).toBeGreaterThanOrEqual(4);

    // Bulk delete
    transactions.bulkMutate({ action: 'delete', ids: [tx2.id, tx3.id] });
    expect(transactions.listTransactions({}).items).toHaveLength(1);
  });

  it('enforces PATCH split-sum rollback (parent + children intact), rejects split type change without splits, and escapes LIKE wildcards', () => {
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'BCA',
      initialBalance: 1_000_000,
    });

    const created = transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-15',
      accountId: bank.id,
      amount: 150_000,
      note: '50% off_sale',
      splits: [
        { categoryId: FOOD_ID, amount: 100_000, note: 'Groceries' },
        { categoryId: SHOPPING_ID, amount: 50_000, note: 'Soap' },
      ],
    });
    transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-16',
      accountId: bank.id,
      categoryId: FOOD_ID,
      amount: 30_000,
      note: '500 offXsale',
    });

    // Invalid split-sum PATCH leaves both parent and original child rows intact
    expect(() => {
      transactions.updateTransaction(created.id, {
        amount: 200_000,
        note: 'Mutated',
        splits: [
          { categoryId: FOOD_ID, amount: 100_000, note: 'Bad 1' },
          { categoryId: TRANSPORT_ID, amount: 80_000, note: 'Bad 2' },
        ],
      });
    }).toThrow(DomainError);

    const afterRollback = transactions.getTransaction(created.id);
    expect(afterRollback.amount).toBe(150_000);
    expect(afterRollback.note).toBe('50% off_sale');
    expect(afterRollback.splits.map((s) => [s.categoryId, s.amount, s.note])).toEqual([
      [FOOD_ID, 100_000, 'Groceries'],
      [SHOPPING_ID, 50_000, 'Soap'],
    ]);

    // Changing type on an existing split parent without matching splits must fail
    expect(() => {
      transactions.updateTransaction(created.id, { type: 'income' });
    }).toThrow(DomainError);
    expect(transactions.getTransaction(created.id).type).toBe('expense');

    // SQLite LIKE wildcard escaping (% and _ match literally)
    const percentSearch = transactions.listTransactions({ q: '50%' });
    expect(percentSearch.items.map((i) => i.id)).toEqual([created.id]);

    const underscoreSearch = transactions.listTransactions({ q: 'off_sale' });
    expect(underscoreSearch.items.map((i) => i.id)).toEqual([created.id]);
  });

  it('enforces 4-case transfer category validation, inflow fee parity, and transferExpenseEnabled: false behavior', () => {
    const settings = new SettingsService(db);
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'Bank',
      initialBalance: 5_000_000,
      isOnBudget: true,
    });
    const cash = accounts.createAccount({
      groupId: groupByName('Cash'),
      name: 'Cash',
      initialBalance: 0,
      isOnBudget: true,
    });
    const savings = accounts.createAccount({
      groupId: groupByName('Savings'),
      name: 'Savings',
      initialBalance: 2_000_000,
      isOnBudget: false,
    });
    const invest = accounts.createAccount({
      groupId: groupByName('Investments'),
      name: 'Invest',
      initialBalance: 1_000_000,
      isOnBudget: false,
    });

    // Internal and off-budget transfers reject categories
    expect(() =>
      transactions.createTransaction({
        type: 'transfer',
        txDate: '2026-12-01',
        accountId: bank.id,
        toAccountId: cash.id,
        categoryId: FOOD_ID,
        amount: 100_000,
      }),
    ).toThrow(DomainError);
    expect(() =>
      transactions.createTransaction({
        type: 'transfer',
        txDate: '2026-12-01',
        accountId: savings.id,
        toAccountId: invest.id,
        categoryId: FOOD_ID,
        amount: 100_000,
      }),
    ).toThrow(DomainError);

    // Off -> On transfer with fee + income category: fee does NOT count as on-budget expense
    const inflow = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-02',
      accountId: savings.id,
      toAccountId: bank.id,
      categoryId: SALARY_ID,
      amount: 400_000,
      feeAmount: 3_500,
    });
    expect(inflow.transferKind).toBe('inflow');

    const outflow = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-03',
      accountId: bank.id,
      toAccountId: invest.id,
      categoryId: SHOPPING_ID,
      amount: 600_000,
      feeAmount: 2_500,
    });
    const internal = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-04',
      accountId: bank.id,
      toAccountId: cash.id,
      amount: 200_000,
      feeAmount: 1_000,
    });

    // Bulk update_category enforces 4-case transfer validation
    expect(() =>
      transactions.bulkMutate({
        action: 'update_category',
        ids: [internal.id],
        categoryId: FOOD_ID,
      }),
    ).toThrow(DomainError);
    expect(() =>
      transactions.bulkMutate({
        action: 'update_category',
        ids: [inflow.id],
        categoryId: FOOD_ID,
      }),
    ).toThrow(DomainError);
    expect(() =>
      transactions.bulkMutate({
        action: 'update_category',
        ids: [outflow.id],
        categoryId: SALARY_ID,
      }),
    ).toThrow(DomainError);

    // Parity check with transferExpenseEnabled = true:
    // income = 400_000 (inflow principal), expenses = 600_000 (outflow) + 2_500 (outflow fee) + 1_000 (internal fee) = 603_500
    // Inflow fee (3_500) is NOT added to expenses!
    const ledgerEnabled = transactions.listTransactions({ from: '2026-12-01', to: '2026-12-31' });
    expect(ledgerEnabled.summary).toEqual({
      income: 400_000,
      expenses: 603_500,
      total: -203_500,
    });
    expect(transactions.getCalendar('2026-12').summary).toEqual(ledgerEnabled.summary);
    expect(transactions.getMonthly('2026').summary).toEqual(ledgerEnabled.summary);

    // Disable transferExpenseEnabled -> all transfers classified as 'internal'
    settings.updateSettings({ transferExpenseEnabled: false });
    const ledgerDisabled = transactions.listTransactions({ from: '2026-12-01', to: '2026-12-31' });
    expect(ledgerDisabled.items.every((item) => item.transferKind === 'internal')).toBe(true);
    // Principal neutral; only transfer fees paid by on-budget source accounts (2_500 + 1_000 = 3_500) count as expenses
    expect(ledgerDisabled.summary).toEqual({
      income: 0,
      expenses: 3_500,
      total: -3_500,
    });

    // When disabled, on -> off transfer without category is accepted
    const uncategorizedOut = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-05',
      accountId: bank.id,
      toAccountId: invest.id,
      amount: 100_000,
    });
    expect(uncategorizedOut.transferKind).toBe('internal');

    // Off-budget -> off-budget transfer with fee must stay 'off_budget' even when disabled
    const offToOff = transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-06',
      accountId: savings.id,
      toAccountId: invest.id,
      amount: 50_000,
      feeAmount: 4_000,
    });
    expect(offToOff.transferKind).toBe('off_budget');

    // Re-enable transferExpenseEnabled and verify bulkMutate('update_account') validates transfer category rules
    // Moving outflow (bank -> invest, with SHOPPING_ID) to savings (off-budget) makes it off_budget with a category -> CATEGORY_NOT_ALLOWED
    settings.updateSettings({ transferExpenseEnabled: true });
    let bulkErr: unknown;
    try {
      transactions.bulkMutate({
        action: 'update_account',
        ids: [outflow.id],
        accountId: savings.id,
      });
    } catch (err: unknown) {
      bulkErr = err;
    }
    expect(bulkErr).toBeInstanceOf(DomainError);
    expect(bulkErr).toMatchObject({ code: 'CATEGORY_NOT_ALLOWED', statusCode: 400 });
    expect(transactions.getTransaction(outflow.id).accountId).toBe(bank.id);
  });
});
