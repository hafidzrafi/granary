import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { jakartaDate } from '@granary/shared';
import type { Database } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { migrateDatabase } from '../src/db/migrate.js';
import { DEFAULT_ACCOUNT_GROUPS, seedDefaults } from '../src/db/seed.js';
import { AccountsService, DomainError } from '../src/services/accounts.js';
import { TransactionsService } from '../src/services/transactions.js';

let db: Database;
let accounts: AccountsService;
let transactions: TransactionsService;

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
  transactions = new TransactionsService(db);
});

afterEach(() => {
  db.close();
});

describe('AccountsService', () => {
  it('computes signed Net Worth (Assets, Liabilities, Total) and defaults is_on_budget from account group', () => {
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'BCA Main',
      initialBalance: 10_000_000,
    });
    const savings = accounts.createAccount({
      groupId: groupByName('Savings'),
      name: 'Emergency Fund',
      initialBalance: 5_000_000,
    });
    const loan = accounts.createAccount({
      groupId: groupByName('Loans'),
      name: 'Motorcycle Loan',
      initialBalance: -3_000_000,
    });

    expect(bank.isOnBudget).toBe(true);
    expect(savings.isOnBudget).toBe(false);
    expect(loan.isOnBudget).toBe(false);

    const list = accounts.listAccounts();
    expect(list.summary).toEqual({
      assets: 15_000_000,
      liabilities: 3_000_000,
      total: 12_000_000,
    });
  });

  it('supports Show/Hide, Modify Orders, and rejects deleting accounts in use', () => {
    const cash = accounts.createAccount({
      groupId: groupByName('Cash'),
      name: 'Wallet',
      initialBalance: 500_000,
    });
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'Mandiri',
      initialBalance: 2_000_000,
    });

    accounts.updateAccount(cash.id, { isHidden: true });
    expect(accounts.listAccounts({ includeHidden: false }).accounts.map((a) => a.id)).toEqual([
      bank.id,
    ]);
    expect(accounts.listAccounts({ includeHidden: true }).accounts).toHaveLength(2);
    // Net worth still reflects hidden account
    expect(accounts.listAccounts({ includeHidden: false }).summary.total).toBe(2_500_000);

    accounts.reorderAccounts({ orderedIds: [bank.id, cash.id] });
    expect(accounts.listAccounts({ includeHidden: true }).accounts.map((a) => a.id)).toEqual([
      bank.id,
      cash.id,
    ]);

    transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-15',
      accountId: cash.id,
      categoryId: '20000000-0000-4000-8000-000000000101',
      amount: 50_000,
      note: 'Lunch',
    });

    expect(() => {
      accounts.deleteAccount(cash.id);
    }).toThrow(DomainError);

    accounts.deleteAccount(bank.id);
    expect(accounts.listAccounts({ includeHidden: true }).accounts).toHaveLength(1);
  });

  it('computes 6-month Total Stats and per-account Daily/Monthly/Annually ledgers', () => {
    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'BCA',
      initialBalance: 1_000_000,
      initialBalanceDate: '2026-11-01',
    });
    const cash = accounts.createAccount({
      groupId: groupByName('Cash'),
      name: 'Cash',
      initialBalance: 0,
      initialBalanceDate: '2026-11-01',
    });

    transactions.createTransaction({
      type: 'income',
      txDate: '2026-11-10',
      accountId: bank.id,
      categoryId: '20000000-0000-4000-8000-000000000001',
      amount: 4_000_000,
      note: 'Nov salary',
    });
    transactions.createTransaction({
      type: 'transfer',
      txDate: '2026-12-05',
      accountId: bank.id,
      toAccountId: cash.id,
      amount: 500_000,
      feeAmount: 2_500,
      note: 'ATM withdrawal',
    });

    const stats = accounts.getTotalStats(6, '2026-12');
    expect(stats).toHaveLength(6);
    expect(stats[4]).toEqual({
      month: '2026-11',
      balance: 5_000_000,
      deposit: 4_000_000,
      withdrawal: 0,
    });
    expect(stats[5]).toEqual({
      month: '2026-12',
      balance: 4_997_500,
      deposit: 0,
      withdrawal: 2_500,
    });

    const dailyLedger = accounts.getAccountLedger(bank.id, { view: 'daily', anchor: '2026-12' });
    expect(dailyLedger.summary).toEqual({
      deposit: 0,
      withdrawal: 502_500,
      total: -502_500,
      balance: 4_497_500,
    });

    const monthlyLedger = accounts.getAccountLedger(bank.id, { view: 'monthly', anchor: '2026' });
    expect(monthlyLedger.items).toHaveLength(12);
    expect(monthlyLedger.items[10]).toEqual({
      period: '2026-11',
      deposit: 4_000_000,
      withdrawal: 0,
      total: 4_000_000,
      balance: 5_000_000,
    });
    expect(monthlyLedger.items[11]).toEqual({
      period: '2026-12',
      deposit: 0,
      withdrawal: 502_500,
      total: -502_500,
      balance: 4_497_500,
    });

    const annualLedger = accounts.getAccountLedger(bank.id, { view: 'annually' });
    expect(annualLedger.items).toEqual([
      {
        period: '2026',
        deposit: 4_000_000,
        withdrawal: 502_500,
        total: 3_497_500,
        balance: 4_497_500,
      },
    ]);
  });

  it('respects initialBalanceDate across listAccounts, getAccount, getTotalStats, and getAccountLedger', () => {
    const defaulted = accounts.createAccount({
      groupId: groupByName('Cash'),
      name: 'Default Date Wallet',
      initialBalance: 250_000,
    });
    expect(defaulted.initialBalanceDate).toBe(jakartaDate());

    const bank = accounts.createAccount({
      groupId: groupByName('Bank'),
      name: 'Mandiri Dec',
      initialBalance: 3_000_000,
      initialBalanceDate: '2026-12-01',
    });
    expect(bank.initialBalanceDate).toBe('2026-12-01');

    transactions.createTransaction({
      type: 'expense',
      txDate: '2026-12-10',
      accountId: bank.id,
      categoryId: '20000000-0000-4000-8000-000000000101',
      amount: 500_000,
      note: 'Groceries',
    });

    // Before opening date (2026-11-30): initial balance excluded
    const novList = accounts.listAccounts({ asOfDate: '2026-11-30' });
    expect(novList.accounts.find((a) => a.id === bank.id)?.balance).toBe(0);
    expect(accounts.getAccount(bank.id, '2026-11-30').balance).toBe(0);

    // On/after opening date (2026-12-01, 2026-12-31): initial balance included
    expect(accounts.getAccount(bank.id, '2026-12-01').balance).toBe(3_000_000);
    expect(accounts.getAccount(bank.id, '2026-12-31').balance).toBe(2_500_000);

    // Total stats excludes opening cash in Nov and includes it in Dec
    const stats = accounts.getTotalStats(2, '2026-12');
    expect(stats[0]).toEqual({ month: '2026-11', balance: 0, deposit: 0, withdrawal: 0 });
    expect(stats[1]).toEqual({
      month: '2026-12',
      balance: 2_750_000,
      deposit: 0,
      withdrawal: 500_000,
    });

    // Account ledger excludes initialBalance before opening date
    const novDaily = accounts.getAccountLedger(bank.id, { view: 'daily', anchor: '2026-11' });
    expect(novDaily.summary.balance).toBe(0);
    const decDaily = accounts.getAccountLedger(bank.id, { view: 'daily', anchor: '2026-12' });
    expect(decDaily.summary.balance).toBe(2_500_000);

    const monthly2026 = accounts.getAccountLedger(bank.id, { view: 'monthly', anchor: '2026' });
    expect(monthly2026.items[10]?.balance).toBe(0);
    expect(monthly2026.items[11]?.balance).toBe(2_500_000);

    // Updating initialBalanceDate to null includes opening balance at all historical dates
    const cleared = accounts.updateAccount(bank.id, { initialBalanceDate: null });
    expect(cleared.initialBalanceDate).toBeNull();
    expect(accounts.getAccount(bank.id, '2026-11-30').balance).toBe(3_000_000);
  });

  it('reorders account groups atomically and rejects unknown group IDs', () => {
    const initialOrder = accounts.listGroups().map((g) => g.id);
    const reversed = [...initialOrder].reverse();

    accounts.reorderAccountGroups({ orderedIds: reversed });
    expect(accounts.listGroups().map((g) => g.id)).toEqual(reversed);
    expect(accounts.listAccounts().groups.map((g) => g.group.id)).toEqual(reversed);

    expect(() => {
      accounts.reorderAccountGroups({ orderedIds: ['99999999-9999-4999-8999-999999999999'] });
    }).toThrow(DomainError);
  });
});
