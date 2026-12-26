import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import type { z } from 'zod';
import {
  type AccountGroup,
  type AccountGroupKind,
  addMonths,
  assertSafeRupiah,
  createAccountSchema,
  formatValidationError,
  isValidJakartaDate,
  isValidJakartaMonth,
  jakartaDate,
  jakartaMonth,
  jakartaNowIso,
  monthBounds,
  reorderAccountGroupsSchema,
  reorderAccountsSchema,
  updateAccountSchema,
} from '@granary/shared';
import { DEFAULT_ACCOUNT_GROUPS } from '../db/seed.js';
import { withImmediateTx } from '../db/tx.js';

/**
 * Typed domain error carrying an HTTP status code and machine-readable error code.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: string, message: string, statusCode = 400, details?: unknown) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface AccountWithBalance {
  readonly id: string;
  readonly groupId: string;
  readonly groupName: string;
  readonly groupKind: AccountGroupKind;
  readonly name: string;
  readonly currency: string;
  readonly initialBalance: number;
  readonly initialBalanceDate: string | null;
  readonly balance: number;
  readonly isOnBudget: boolean;
  readonly isHidden: boolean;
  readonly sortOrder: number;
  readonly note: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GroupedAccounts {
  readonly group: AccountGroup;
  readonly accounts: readonly AccountWithBalance[];
  readonly subtotal: number;
}

export interface NetWorthSummary {
  readonly assets: number;
  readonly liabilities: number;
  readonly total: number;
}

export interface AccountsListResult {
  readonly groups: readonly GroupedAccounts[];
  readonly accounts: readonly AccountWithBalance[];
  readonly summary: NetWorthSummary;
}

export interface AccountTotalStatsPoint {
  readonly month: string;
  readonly balance: number;
  readonly deposit: number;
  readonly withdrawal: number;
}

export interface AccountLedgerSplitLine {
  readonly id: string;
  readonly categoryId: string;
  readonly amount: number;
  readonly note: string;
}

export interface AccountLedgerTxRow {
  readonly id: string;
  readonly type: 'income' | 'expense' | 'transfer';
  readonly occurredAt: string;
  readonly txDate: string;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly isSplitParent: boolean;
  readonly splits: readonly AccountLedgerSplitLine[];
}

export interface AccountLedgerPeriodItem {
  readonly period: string;
  readonly deposit: number;
  readonly withdrawal: number;
  readonly total: number;
  readonly balance: number;
}

export interface AccountLedgerResult {
  readonly account: AccountWithBalance;
  readonly view: 'daily' | 'monthly' | 'annually';
  readonly summary: {
    readonly deposit: number;
    readonly withdrawal: number;
    readonly total: number;
    readonly balance: number;
  };
  readonly transactions: readonly AccountLedgerTxRow[];
  readonly items: readonly AccountLedgerPeriodItem[];
}

interface AccountGroupRow {
  id: string;
  name: string;
  kind: AccountGroupKind;
  sort_order: number;
}

interface AccountJoinedRow {
  id: string;
  group_id: string;
  group_name: string;
  group_kind: AccountGroupKind;
  name: string;
  currency: string;
  initial_balance: number;
  initial_balance_date: string | null;
  is_on_budget: number;
  is_hidden: number;
  sort_order: number;
  note: string;
  created_at: string;
  updated_at: string;
}

interface MonthlyFlowRow {
  month: string;
  deposit: number;
  withdrawal: number;
}

interface LedgerTxDbRow {
  id: string;
  type: 'income' | 'expense' | 'transfer';
  occurred_at: string;
  tx_date: string;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  amount: number;
  fee_amount: number;
  note: string;
  description: string;
  is_split_parent: number;
}

interface SplitChildDbRow {
  id: string;
  parent_tx_id: string;
  category_id: string;
  amount: number;
  note: string;
}

function defaultOnBudgetForGroup(groupName: string, kind: AccountGroupKind): boolean {
  const seed = DEFAULT_ACCOUNT_GROUPS.find((g) => g.name === groupName);
  if (seed !== undefined) {
    return seed.defaultOnBudget;
  }
  return kind === 'asset';
}

function effectiveInitialBalance(
  initialBalance: number,
  initialBalanceDate: string | null,
  asOfDate: string,
): number {
  if (initialBalanceDate !== null && initialBalanceDate > asOfDate) {
    return 0;
  }
  return initialBalance;
}

export class AccountsService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  listGroups(): AccountGroup[] {
    const rows = this.db
      .prepare('SELECT id, name, kind, sort_order FROM account_groups ORDER BY sort_order ASC')
      .all() as unknown as AccountGroupRow[];
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      kind: row.kind,
      sortOrder: row.sort_order,
    }));
  }

  listAccounts(options?: { includeHidden?: boolean; asOfDate?: string }): AccountsListResult {
    const includeHidden = options?.includeHidden ?? false;
    const asOfDate = options?.asOfDate ?? '9999-12-31';
    if (asOfDate !== '9999-12-31' && !isValidJakartaDate(asOfDate)) {
      throw new DomainError('INVALID_DATE', `Invalid asOfDate: ${asOfDate}`, 400);
    }

    const groups = this.listGroups();
    const accountRows = this.db
      .prepare(
        `SELECT a.id, a.group_id, g.name AS group_name, g.kind AS group_kind,
                a.name, a.currency, a.initial_balance, a.initial_balance_date, a.is_on_budget, a.is_hidden,
                a.sort_order, a.note, a.created_at, a.updated_at
         FROM accounts a
         JOIN account_groups g ON g.id = a.group_id
         ORDER BY a.sort_order ASC, a.created_at ASC`,
      )
      .all() as unknown as AccountJoinedRow[];

    const balancesByAccount = this.computeBalanceMap(asOfDate);
    let assets = 0;
    let liabilities = 0;

    const allWithBalances: AccountWithBalance[] = accountRows.map((row) => {
      const flowDelta = balancesByAccount.get(row.id) ?? 0;
      const openingBalance = effectiveInitialBalance(
        row.initial_balance,
        row.initial_balance_date,
        asOfDate,
      );
      const balance = assertSafeRupiah(openingBalance + flowDelta);
      if (row.group_kind === 'asset') {
        assets = assertSafeRupiah(assets + balance);
      } else {
        liabilities = assertSafeRupiah(liabilities - balance);
      }
      return {
        id: row.id,
        groupId: row.group_id,
        groupName: row.group_name,
        groupKind: row.group_kind,
        name: row.name,
        currency: row.currency,
        initialBalance: row.initial_balance,
        initialBalanceDate: row.initial_balance_date,
        balance,
        isOnBudget: row.is_on_budget === 1,
        isHidden: row.is_hidden === 1,
        sortOrder: row.sort_order,
        note: row.note,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });

    const visibleAccounts = includeHidden
      ? allWithBalances
      : allWithBalances.filter((account) => !account.isHidden);

    const byGroup = new Map<string, AccountWithBalance[]>();
    for (const account of visibleAccounts) {
      const bucket = byGroup.get(account.groupId);
      if (bucket !== undefined) {
        bucket.push(account);
      } else {
        byGroup.set(account.groupId, [account]);
      }
    }

    const grouped: GroupedAccounts[] = groups.map((group) => {
      const members = byGroup.get(group.id) ?? [];
      let subtotal = 0;
      for (const member of members) {
        subtotal = assertSafeRupiah(subtotal + member.balance);
      }
      return {
        group,
        accounts: members,
        subtotal,
      };
    });

    return {
      groups: grouped,
      accounts: visibleAccounts,
      summary: {
        assets,
        liabilities,
        total: assertSafeRupiah(assets - liabilities),
      },
    };
  }

  getAccount(id: string, asOfDate?: string): AccountWithBalance {
    if (asOfDate !== undefined && !isValidJakartaDate(asOfDate)) {
      throw new DomainError('INVALID_DATE', `Invalid asOfDate: ${asOfDate}`, 400);
    }
    const row = this.db
      .prepare(
        `SELECT a.id, a.group_id, g.name AS group_name, g.kind AS group_kind,
                a.name, a.currency, a.initial_balance, a.initial_balance_date, a.is_on_budget, a.is_hidden,
                a.sort_order, a.note, a.created_at, a.updated_at
         FROM accounts a
         JOIN account_groups g ON g.id = a.group_id
         WHERE a.id = ?`,
      )
      .get(id) as unknown as AccountJoinedRow | undefined;

    if (row === undefined) {
      throw new DomainError('ACCOUNT_NOT_FOUND', `Account not found: ${id}`, 404);
    }

    const resolvedAsOf = asOfDate ?? '9999-12-31';
    const openingBalance = effectiveInitialBalance(
      row.initial_balance,
      row.initial_balance_date,
      resolvedAsOf,
    );
    const balance = this.computeSingleBalance(row.id, openingBalance, resolvedAsOf);
    return {
      id: row.id,
      groupId: row.group_id,
      groupName: row.group_name,
      groupKind: row.group_kind,
      name: row.name,
      currency: row.currency,
      initialBalance: row.initial_balance,
      initialBalanceDate: row.initial_balance_date,
      balance,
      isOnBudget: row.is_on_budget === 1,
      isHidden: row.is_hidden === 1,
      sortOrder: row.sort_order,
      note: row.note,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  createAccount(rawInput: z.input<typeof createAccountSchema>): AccountWithBalance {
    const parsed = createAccountSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;

    const group = this.db
      .prepare('SELECT id, name, kind FROM account_groups WHERE id = ?')
      .get(input.groupId) as unknown as AccountGroupRow | undefined;
    if (group === undefined) {
      throw new DomainError('ACCOUNT_GROUP_NOT_FOUND', `Account group not found: ${input.groupId}`, 404);
    }

    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), 0) AS max_order FROM accounts')
      .get() as unknown as { max_order: number };
    const sortOrder = maxRow.max_order + 1;
    const isOnBudget = input.isOnBudget ?? defaultOnBudgetForGroup(group.name, group.kind);
    const initialBalanceDate =
      input.initialBalanceDate === undefined ? jakartaDate() : input.initialBalanceDate;
    const id = randomUUID();
    const now = jakartaNowIso();

    this.db
      .prepare(
        `INSERT INTO accounts (
          id, group_id, name, currency, initial_balance, initial_balance_date,
          is_on_budget, is_hidden, sort_order, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.groupId,
        input.name,
        input.currency,
        input.initialBalance,
        initialBalanceDate,
        isOnBudget ? 1 : 0,
        input.isHidden ? 1 : 0,
        sortOrder,
        input.note,
        now,
        now,
      );

    return this.getAccount(id);
  }

  updateAccount(id: string, rawInput: z.input<typeof updateAccountSchema>): AccountWithBalance {
    const parsed = updateAccountSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;
    const existing = this.getAccount(id);

    if (input.groupId !== undefined) {
      const group = this.db
        .prepare('SELECT id FROM account_groups WHERE id = ?')
        .get(input.groupId) as unknown as { id: string } | undefined;
      if (group === undefined) {
        throw new DomainError(
          'ACCOUNT_GROUP_NOT_FOUND',
          `Account group not found: ${input.groupId}`,
          404,
        );
      }
    }

    const now = jakartaNowIso();
    const nextInitialBalanceDate =
      input.initialBalanceDate !== undefined
        ? input.initialBalanceDate
        : existing.initialBalanceDate;
    this.db
      .prepare(
        `UPDATE accounts
         SET group_id = ?,
             name = ?,
             initial_balance = ?,
             initial_balance_date = ?,
             is_on_budget = ?,
             is_hidden = ?,
             sort_order = ?,
             note = ?,
             updated_at = ?
         WHERE id = ?`,
      )
      .run(
        input.groupId ?? existing.groupId,
        input.name ?? existing.name,
        input.initialBalance ?? existing.initialBalance,
        nextInitialBalanceDate,
        (input.isOnBudget ?? existing.isOnBudget) ? 1 : 0,
        (input.isHidden ?? existing.isHidden) ? 1 : 0,
        input.sortOrder ?? existing.sortOrder,
        input.note ?? existing.note,
        now,
        id,
      );

    return this.getAccount(id);
  }

  deleteAccount(id: string): void {
    this.getAccount(id);

    const txRef = this.db
      .prepare('SELECT 1 AS used FROM transactions WHERE account_id = ? OR to_account_id = ? LIMIT 1')
      .get(id, id) as unknown as { used: number } | undefined;
    if (txRef !== undefined) {
      throw new DomainError(
        'ACCOUNT_IN_USE',
        'Cannot delete account with existing transactions; hide it instead',
        409,
      );
    }

    const schedRef = this.db
      .prepare('SELECT 1 AS used FROM schedules WHERE account_id = ? OR to_account_id = ? LIMIT 1')
      .get(id, id) as unknown as { used: number } | undefined;
    if (schedRef !== undefined) {
      throw new DomainError(
        'ACCOUNT_IN_USE',
        'Cannot delete account referenced by repeat schedules',
        409,
      );
    }

    const bookmarkRef = this.db
      .prepare('SELECT 1 AS used FROM bookmarks WHERE account_id = ? OR to_account_id = ? LIMIT 1')
      .get(id, id) as unknown as { used: number } | undefined;
    if (bookmarkRef !== undefined) {
      throw new DomainError(
        'ACCOUNT_IN_USE',
        'Cannot delete account referenced by bookmarks',
        409,
      );
    }

    this.db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
  }

  reorderAccounts(rawInput: z.input<typeof reorderAccountsSchema>): void {
    const parsed = reorderAccountsSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }

    const orderedIds = parsed.data.orderedIds;
    withImmediateTx(this.db, (conn) => {
      const checkStmt = conn.prepare('SELECT id FROM accounts WHERE id = ?');
      const updateStmt = conn.prepare(
        'UPDATE accounts SET sort_order = ?, updated_at = ? WHERE id = ?',
      );
      const now = jakartaNowIso();

      for (let idx = 0; idx < orderedIds.length; idx += 1) {
        const accountId = orderedIds[idx];
        if (accountId === undefined) {
          continue;
        }
        const exists = checkStmt.get(accountId) as unknown as { id: string } | undefined;
        if (exists === undefined) {
          throw new DomainError('ACCOUNT_NOT_FOUND', `Account not found: ${accountId}`, 404);
        }
        updateStmt.run(idx + 1, now, accountId);
      }
    });
  }

  reorderAccountGroups(rawInput: z.input<typeof reorderAccountGroupsSchema>): void {
    const parsed = reorderAccountGroupsSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }

    const orderedIds = parsed.data.orderedIds;
    withImmediateTx(this.db, (conn) => {
      const checkStmt = conn.prepare('SELECT id FROM account_groups WHERE id = ?');
      const updateStmt = conn.prepare('UPDATE account_groups SET sort_order = ? WHERE id = ?');

      for (let idx = 0; idx < orderedIds.length; idx += 1) {
        const groupId = orderedIds[idx];
        if (groupId === undefined) {
          continue;
        }
        const exists = checkStmt.get(groupId) as unknown as { id: string } | undefined;
        if (exists === undefined) {
          throw new DomainError(
            'ACCOUNT_GROUP_NOT_FOUND',
            `Account group not found: ${groupId}`,
            404,
          );
        }
        updateStmt.run(idx + 1, groupId);
      }
    });
  }

  getTotalStats(months = 6, asOfMonth?: string): AccountTotalStatsPoint[] {
    if (!Number.isInteger(months) || months < 1 || months > 24) {
      throw new DomainError('VALIDATION_ERROR', 'months must be an integer between 1 and 24', 400);
    }
    const endMonth = asOfMonth ?? jakartaMonth();
    if (!isValidJakartaMonth(endMonth)) {
      throw new DomainError('INVALID_MONTH', `Invalid month: ${endMonth}`, 400);
    }

    const startMonth = addMonths(endMonth, -(months - 1));
    const startDate = monthBounds(startMonth).startDate;
    const endDate = monthBounds(endMonth).endDate;

    const flowRows = this.db
      .prepare(
        `SELECT substr(tx_date, 1, 7) AS month,
                COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE 0 END), 0) AS deposit,
                COALESCE(SUM(CASE WHEN type = 'expense' THEN amount
                                  WHEN type = 'transfer' THEN fee_amount
                                  ELSE 0 END), 0) AS withdrawal
         FROM transactions
         WHERE parent_tx_id IS NULL
           AND tx_date >= ?
           AND tx_date <= ?
         GROUP BY substr(tx_date, 1, 7)`,
      )
      .all(startDate, endDate) as unknown as MonthlyFlowRow[];

    const flowByMonth = new Map<string, MonthlyFlowRow>();
    for (const row of flowRows) {
      flowByMonth.set(row.month, row);
    }

    const openingByMonth = new Map<string, number>();
    const openingRows = this.db
      .prepare(
        `SELECT substr(initial_balance_date, 1, 7) AS month,
                COALESCE(SUM(initial_balance), 0) AS total
         FROM accounts
         WHERE initial_balance_date IS NOT NULL
           AND initial_balance_date >= ?
           AND initial_balance_date <= ?
         GROUP BY substr(initial_balance_date, 1, 7)`,
      )
      .all(startDate, endDate) as unknown as Array<{ month: string; total: number }>;
    for (const row of openingRows) {
      openingByMonth.set(row.month, row.total);
    }

    const priorEndDate = monthBounds(addMonths(startMonth, -1)).endDate;
    let runningNetWorth = this.listAccounts({ includeHidden: true, asOfDate: priorEndDate }).summary
      .total;

    const series: AccountTotalStatsPoint[] = [];
    for (let i = 0; i < months; i += 1) {
      const m = addMonths(startMonth, i);
      const flow = flowByMonth.get(m);
      const deposit = flow?.deposit ?? 0;
      const withdrawal = flow?.withdrawal ?? 0;
      const openingDelta = openingByMonth.get(m) ?? 0;
      runningNetWorth = assertSafeRupiah(runningNetWorth + deposit - withdrawal + openingDelta);
      series.push({
        month: m,
        balance: runningNetWorth,
        deposit,
        withdrawal,
      });
    }

    return series;
  }

  getAccountLedger(
    accountId: string,
    options: { view: 'daily' | 'monthly' | 'annually'; anchor?: string },
  ): AccountLedgerResult {
    const account = this.getAccount(accountId);
    const view = options.view;

    if (view === 'daily') {
      const month = options.anchor ?? jakartaMonth();
      if (!isValidJakartaMonth(month)) {
        throw new DomainError('INVALID_MONTH', `Invalid month anchor: ${month}`, 400);
      }
      const bounds = monthBounds(month);
      const txRows = this.db
        .prepare(
          `SELECT id, type, occurred_at, tx_date, account_id, to_account_id, category_id,
                  amount, fee_amount, note, description, is_split_parent
           FROM transactions
           WHERE parent_tx_id IS NULL
             AND (account_id = ? OR to_account_id = ?)
             AND tx_date >= ?
             AND tx_date <= ?
           ORDER BY tx_date DESC, occurred_at DESC, id DESC`,
        )
        .all(accountId, accountId, bounds.startDate, bounds.endDate) as unknown as LedgerTxDbRow[];

      const splitMap = this.fetchSplitsByParentIds(
        txRows.filter((r) => r.is_split_parent === 1).map((r) => r.id),
      );

      let deposit = 0;
      let withdrawal = 0;
      const transactions: AccountLedgerTxRow[] = txRows.map((row) => {
        if (row.type === 'income' && row.account_id === accountId) {
          deposit = assertSafeRupiah(deposit + row.amount);
        } else if (row.type === 'expense' && row.account_id === accountId) {
          withdrawal = assertSafeRupiah(withdrawal + row.amount);
        } else if (row.type === 'transfer') {
          if (row.to_account_id === accountId) {
            deposit = assertSafeRupiah(deposit + row.amount);
          }
          if (row.account_id === accountId) {
            withdrawal = assertSafeRupiah(withdrawal + row.amount + row.fee_amount);
          }
        }
        return {
          id: row.id,
          type: row.type,
          occurredAt: row.occurred_at,
          txDate: row.tx_date,
          accountId: row.account_id,
          toAccountId: row.to_account_id,
          categoryId: row.category_id,
          amount: row.amount,
          feeAmount: row.fee_amount,
          note: row.note,
          description: row.description,
          isSplitParent: row.is_split_parent === 1,
          splits: splitMap.get(row.id) ?? [],
        };
      });

      const closingBalance = this.computeSingleBalance(
        accountId,
        effectiveInitialBalance(account.initialBalance, account.initialBalanceDate, bounds.endDate),
        bounds.endDate,
      );

      return {
        account,
        view,
        summary: {
          deposit,
          withdrawal,
          total: assertSafeRupiah(deposit - withdrawal),
          balance: closingBalance,
        },
        transactions,
        items: [],
      };
    }

    if (view === 'monthly') {
      const year = (options.anchor ?? jakartaMonth()).slice(0, 4);
      if (!/^\d{4}$/.test(year)) {
        throw new DomainError('INVALID_YEAR', `Invalid year anchor: ${year}`, 400);
      }

      const flowRows = this.db
        .prepare(
          `SELECT substr(tx_date, 1, 7) AS period,
                  COALESCE(SUM(CASE
                    WHEN type = 'income' AND account_id = ? THEN amount
                    WHEN type = 'transfer' AND to_account_id = ? THEN amount
                    ELSE 0 END), 0) AS deposit,
                  COALESCE(SUM(CASE
                    WHEN type = 'expense' AND account_id = ? THEN amount
                    WHEN type = 'transfer' AND account_id = ? THEN amount + fee_amount
                    ELSE 0 END), 0) AS withdrawal
           FROM transactions
           WHERE parent_tx_id IS NULL
             AND (account_id = ? OR to_account_id = ?)
             AND tx_date >= ?
             AND tx_date <= ?
           GROUP BY substr(tx_date, 1, 7)`,
        )
        .all(
          accountId,
          accountId,
          accountId,
          accountId,
          accountId,
          accountId,
          `${year}-01-01`,
          `${year}-12-31`,
        ) as unknown as Array<{ period: string; deposit: number; withdrawal: number }>;

      const flowMap = new Map(flowRows.map((r) => [r.period, r]));
      const items: AccountLedgerPeriodItem[] = [];
      let totalDeposit = 0;
      let totalWithdrawal = 0;
      const priorYearEnd = `${String(Number(year) - 1)}-12-31`;
      let runningBalance = this.computeSingleBalance(
        accountId,
        effectiveInitialBalance(account.initialBalance, account.initialBalanceDate, priorYearEnd),
        priorYearEnd,
      );
      const openingMonth =
        account.initialBalanceDate !== null && account.initialBalanceDate.startsWith(`${year}-`)
          ? account.initialBalanceDate.slice(0, 7)
          : null;

      for (let m = 1; m <= 12; m += 1) {
        const period = `${year}-${m.toString().padStart(2, '0')}`;
        const flow = flowMap.get(period);
        const deposit = flow?.deposit ?? 0;
        const withdrawal = flow?.withdrawal ?? 0;
        totalDeposit = assertSafeRupiah(totalDeposit + deposit);
        totalWithdrawal = assertSafeRupiah(totalWithdrawal + withdrawal);
        const openingDelta = openingMonth === period ? account.initialBalance : 0;
        runningBalance = assertSafeRupiah(runningBalance + deposit - withdrawal + openingDelta);
        items.push({
          period,
          deposit,
          withdrawal,
          total: assertSafeRupiah(deposit - withdrawal),
          balance: runningBalance,
        });
      }

      return {
        account,
        view,
        summary: {
          deposit: totalDeposit,
          withdrawal: totalWithdrawal,
          total: assertSafeRupiah(totalDeposit - totalWithdrawal),
          balance: runningBalance,
        },
        transactions: [],
        items,
      };
    }

    // annually
    const annualRows = this.db
      .prepare(
        `SELECT substr(tx_date, 1, 4) AS period,
                COALESCE(SUM(CASE
                  WHEN type = 'income' AND account_id = ? THEN amount
                  WHEN type = 'transfer' AND to_account_id = ? THEN amount
                  ELSE 0 END), 0) AS deposit,
                COALESCE(SUM(CASE
                  WHEN type = 'expense' AND account_id = ? THEN amount
                  WHEN type = 'transfer' AND account_id = ? THEN amount + fee_amount
                  ELSE 0 END), 0) AS withdrawal
         FROM transactions
         WHERE parent_tx_id IS NULL
           AND (account_id = ? OR to_account_id = ?)
         GROUP BY substr(tx_date, 1, 4)
         ORDER BY period ASC`,
      )
      .all(
        accountId,
        accountId,
        accountId,
        accountId,
        accountId,
        accountId,
      ) as unknown as Array<{ period: string; deposit: number; withdrawal: number }>;

    const yearsByPeriod = new Map<string, { period: string; deposit: number; withdrawal: number }>();
    for (const row of annualRows) {
      yearsByPeriod.set(row.period, row);
    }
    if (account.initialBalance !== 0 && account.initialBalanceDate !== null) {
      const openingYear = account.initialBalanceDate.slice(0, 4);
      if (!yearsByPeriod.has(openingYear)) {
        yearsByPeriod.set(openingYear, { period: openingYear, deposit: 0, withdrawal: 0 });
      }
    }
    const years =
      yearsByPeriod.size > 0
        ? Array.from(yearsByPeriod.values()).sort((a, b) => a.period.localeCompare(b.period))
        : [{ period: jakartaDate().slice(0, 4), deposit: 0, withdrawal: 0 }];

    let totalDeposit = 0;
    let totalWithdrawal = 0;
    let runningBalance = account.initialBalanceDate === null ? account.initialBalance : 0;
    const openingYear =
      account.initialBalanceDate !== null ? account.initialBalanceDate.slice(0, 4) : null;
    const items: AccountLedgerPeriodItem[] = years.map((row) => {
      totalDeposit = assertSafeRupiah(totalDeposit + row.deposit);
      totalWithdrawal = assertSafeRupiah(totalWithdrawal + row.withdrawal);
      const openingDelta = openingYear === row.period ? account.initialBalance : 0;
      runningBalance = assertSafeRupiah(
        runningBalance + row.deposit - row.withdrawal + openingDelta,
      );
      return {
        period: row.period,
        deposit: row.deposit,
        withdrawal: row.withdrawal,
        total: assertSafeRupiah(row.deposit - row.withdrawal),
        balance: runningBalance,
      };
    });

    return {
      account,
      view,
      summary: {
        deposit: totalDeposit,
        withdrawal: totalWithdrawal,
        total: assertSafeRupiah(totalDeposit - totalWithdrawal),
        balance: account.balance,
      },
      transactions: [],
      items,
    };
  }

  private computeBalanceMap(asOfDate: string): Map<string, number> {
    // Covering index pass over idx_transactions_split_parent_tx_date (SUM(children) === parent on same account_id).
    const stmt = this.db.prepare(
      `SELECT type, account_id, to_account_id, SUM(amount), SUM(fee_amount)
       FROM transactions
       WHERE is_split_parent = 0 AND tx_date <= ?
       GROUP BY type, account_id, to_account_id`,
    );
    stmt.setReturnArrays(true);
    const rows = stmt.all(asOfDate) as unknown as Array<
      ['income' | 'expense' | 'transfer', string, string | null, number, number]
    >;

    const map = new Map<string, number>();
    const addDelta = (accountId: string, delta: number): void => {
      if (delta === 0) {
        return;
      }
      map.set(accountId, assertSafeRupiah((map.get(accountId) ?? 0) + delta));
    };

    for (const [type, accountId, toAccountId, totalAmount, totalFee] of rows) {
      if (type === 'income') {
        addDelta(accountId, totalAmount);
      } else if (type === 'expense') {
        addDelta(accountId, -totalAmount);
      } else {
        addDelta(accountId, -(totalAmount + totalFee));
        if (toAccountId !== null) {
          addDelta(toAccountId, totalAmount);
        }
      }
    }
    return map;
  }

  private computeSingleBalance(accountId: string, initialBalance: number, asOfDate: string): number {
    const row = this.db
      .prepare(
        `SELECT COALESCE(SUM(
          CASE
            WHEN type = 'income' AND account_id = ? THEN amount
            WHEN type = 'expense' AND account_id = ? THEN -amount
            WHEN type = 'transfer' AND account_id = ? AND to_account_id = ? THEN -fee_amount
            WHEN type = 'transfer' AND account_id = ? THEN -(amount + fee_amount)
            WHEN type = 'transfer' AND to_account_id = ? THEN amount
            ELSE 0
          END
        ), 0) AS delta
        FROM transactions
        WHERE parent_tx_id IS NULL AND tx_date <= ? AND (account_id = ? OR to_account_id = ?)`,
      )
      .get(
        accountId,
        accountId,
        accountId,
        accountId,
        accountId,
        accountId,
        asOfDate,
        accountId,
        accountId,
      ) as unknown as { delta: number };

    return assertSafeRupiah(initialBalance + row.delta);
  }

  private fetchSplitsByParentIds(parentIds: readonly string[]): Map<string, AccountLedgerSplitLine[]> {
    const map = new Map<string, AccountLedgerSplitLine[]>();
    if (parentIds.length === 0) {
      return map;
    }
    const placeholders = parentIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(
        `SELECT id, parent_tx_id, category_id, amount, note
         FROM transactions
         WHERE parent_tx_id IN (${placeholders})
         ORDER BY rowid ASC`,
      )
      .all(...parentIds) as unknown as SplitChildDbRow[];

    for (const row of rows) {
      const entry: AccountLedgerSplitLine = {
        id: row.id,
        categoryId: row.category_id,
        amount: row.amount,
        note: row.note,
      };
      const existing = map.get(row.parent_tx_id);
      if (existing !== undefined) {
        existing.push(entry);
      } else {
        map.set(row.parent_tx_id, [entry]);
      }
    }
    return map;
  }
}
