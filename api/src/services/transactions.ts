import { randomUUID } from 'node:crypto';
import type { Database } from 'node:sqlite';
import type { z } from 'zod';
import {
  type CategoryType,
  type SplitLineInput,
  type TransactionType,
  addDays,
  assertSafeRupiah,
  bulkTransactionActionSchema,
  createTransactionSchema,
  formatValidationError,
  isValidJakartaMonth,
  jakartaNowIso,
  monthBounds,
  transactionQuerySchema,
  updateTransactionSchema,
} from '@granary/shared';
import { withImmediateTx } from '../db/tx.js';
import { DomainError } from './accounts.js';
import { isTransferExpenseEnabled } from './settings.js';

export type TransferClassification = 'internal' | 'outflow' | 'inflow' | 'off_budget';

export interface SplitLineDto {
  readonly id: string;
  readonly categoryId: string;
  readonly amount: number;
  readonly note: string;
}

export interface TransactionDto {
  readonly id: string;
  readonly parentTxId: string | null;
  readonly isSplitParent: boolean;
  readonly type: TransactionType;
  readonly transferKind: TransferClassification | null;
  readonly occurredAt: string;
  readonly txDate: string;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: number;
  readonly feeAmount: number;
  readonly note: string;
  readonly description: string;
  readonly scheduleId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly splits: readonly SplitLineDto[];
  readonly tags: readonly string[];
}

export interface LedgerSummary {
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
}

export interface TransactionListResult {
  readonly items: readonly TransactionDto[];
  readonly nextCursor: string | null;
  readonly summary: LedgerSummary;
}

export interface CalendarDayAggregate {
  readonly date: string;
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
  readonly count: number;
}

export interface CalendarResult {
  readonly month: string;
  readonly summary: LedgerSummary;
  readonly days: readonly CalendarDayAggregate[];
}

export interface MonthlyWeekSummary {
  readonly weekIndex: number;
  readonly startDate: string;
  readonly endDate: string;
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
}

export interface MonthlySummaryItem {
  readonly month: string;
  readonly income: number;
  readonly expenses: number;
  readonly total: number;
  readonly weeks: readonly MonthlyWeekSummary[];
}

export interface MonthlyResult {
  readonly year: string;
  readonly summary: LedgerSummary;
  readonly months: readonly MonthlySummaryItem[];
}

interface TransactionDbRow {
  id: string;
  parent_tx_id: string | null;
  is_split_parent: number;
  type: TransactionType;
  occurred_at: string;
  tx_date: string;
  account_id: string;
  to_account_id: string | null;
  category_id: string | null;
  amount: number;
  fee_amount: number;
  note: string;
  description: string;
  schedule_id: string | null;
  created_at: string;
  updated_at: string;
  src_on_budget: number;
  dst_on_budget: number | null;
}

interface AccountStatusRow {
  id: string;
  is_on_budget: number;
}

interface CategoryCheckRow {
  id: string;
  type: CategoryType;
}

interface SplitChildRow {
  id: string;
  parent_tx_id: string;
  category_id: string;
  amount: number;
  note: string;
}

interface TagJoinRow {
  transaction_id: string;
  name: string;
}

interface CursorPayload {
  txDate: string;
  occurredAt: string;
  id: string;
}

/**
 * Maps source and destination on-budget flags strictly by physical on-budget cash boundary.
 */
export function classifyTransferPhysical(
  srcOnBudget: boolean,
  dstOnBudget: boolean,
): TransferClassification {
  if (srcOnBudget && dstOnBudget) {
    return 'internal';
  }
  if (srcOnBudget && !dstOnBudget) {
    return 'outflow';
  }
  if (!srcOnBudget && dstOnBudget) {
    return 'inflow';
  }
  return 'off_budget';
}

/**
 * Maps source and destination on-budget flags to one of the 4 Transfer-Expense cases.
 * Off-budget-to-off-budget transfers always remain 'off_budget'. When Transfer-Expense
 * classification is disabled, transfers touching an on-budget account classify as 'internal'.
 */
export function classifyTransfer(
  srcOnBudget: boolean,
  dstOnBudget: boolean,
  transferExpenseEnabled = true,
): TransferClassification {
  if (!srcOnBudget && !dstOnBudget) {
    return 'off_budget';
  }
  if (!transferExpenseEnabled) {
    return 'internal';
  }
  return classifyTransferPhysical(srcOnBudget, dstOnBudget);
}

function escapeSqlLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_');
}

function encodeCursor(cursor: CursorPayload): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<CursorPayload>;
    if (
      typeof parsed.txDate !== 'string' ||
      typeof parsed.occurredAt !== 'string' ||
      typeof parsed.id !== 'string'
    ) {
      throw new Error('Malformed cursor fields');
    }
    return {
      txDate: parsed.txDate,
      occurredAt: parsed.occurredAt,
      id: parsed.id,
    };
  } catch {
    throw new DomainError('INVALID_CURSOR', 'Invalid pagination cursor', 400);
  }
}

function accumulateLedgerFlow(
  row: {
    type: TransactionType;
    amount: number;
    fee_amount: number;
    src_on_budget: number;
    dst_on_budget: number | null;
  },
  totals: { income: number; expenses: number },
  transferExpenseEnabled = true,
): void {
  if (row.type === 'income') {
    totals.income = assertSafeRupiah(totals.income + row.amount);
    return;
  }
  if (row.type === 'expense') {
    totals.expenses = assertSafeRupiah(totals.expenses + row.amount);
    return;
  }
  const kind = classifyTransfer(
    row.src_on_budget === 1,
    row.dst_on_budget === 1,
    transferExpenseEnabled,
  );
  if (kind === 'internal') {
    if (row.fee_amount > 0 && row.src_on_budget === 1) {
      totals.expenses = assertSafeRupiah(totals.expenses + row.fee_amount);
    }
    return;
  }
  if (kind === 'outflow') {
    totals.expenses = assertSafeRupiah(totals.expenses + row.amount + row.fee_amount);
    return;
  }
  if (kind === 'inflow') {
    totals.income = assertSafeRupiah(totals.income + row.amount);
  }
}

export class TransactionsService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  getTransaction(id: string): TransactionDto {
    const row = this.db
      .prepare(
        `SELECT t.id, t.parent_tx_id, t.is_split_parent, t.type, t.occurred_at, t.tx_date,
                t.account_id, t.to_account_id, t.category_id, t.amount, t.fee_amount,
                t.note, t.description, t.schedule_id, t.created_at, t.updated_at,
                src.is_on_budget AS src_on_budget, dst.is_on_budget AS dst_on_budget
         FROM transactions t
         JOIN accounts src ON src.id = t.account_id
         LEFT JOIN accounts dst ON dst.id = t.to_account_id
         WHERE t.id = ?`,
      )
      .get(id) as unknown as TransactionDbRow | undefined;

    if (row === undefined) {
      throw new DomainError('TRANSACTION_NOT_FOUND', `Transaction not found: ${id}`, 404);
    }

    const transferExpenseEnabled = isTransferExpenseEnabled(this.db);
    return this.hydrateTransactions([row], transferExpenseEnabled)[0] as TransactionDto;
  }

  createTransaction(rawInput: z.input<typeof createTransactionSchema>): TransactionDto {
    const parsed = createTransactionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;

    const id = withImmediateTx(this.db, (conn) => {
      const src = this.requireAccount(conn, input.accountId);
      const dst =
        input.toAccountId !== undefined && input.toAccountId !== null
          ? this.requireAccount(conn, input.toAccountId)
          : null;

      this.validateCategoryRules(conn, {
        type: input.type,
        srcOnBudget: src.is_on_budget === 1,
        dstOnBudget: dst !== null ? dst.is_on_budget === 1 : null,
        categoryId: input.categoryId ?? null,
        splits: input.splits,
        amount: input.amount,
      });

      const txId = randomUUID();
      const now = jakartaNowIso();
      const occurredAt = input.occurredAt ?? now;
      const isSplitParent = input.splits !== undefined ? 1 : 0;
      const parentCategoryId = isSplitParent === 1 ? null : (input.categoryId ?? null);

      conn
        .prepare(
          `INSERT INTO transactions (
            id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
            account_id, to_account_id, category_id, amount, fee_amount,
            note, description, schedule_id, created_at, updated_at
          ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
        )
        .run(
          txId,
          isSplitParent,
          input.type,
          occurredAt,
          input.txDate,
          input.accountId,
          input.toAccountId ?? null,
          parentCategoryId,
          input.amount,
          input.feeAmount,
          input.note,
          input.description,
          now,
          now,
        );

      if (input.splits !== undefined) {
        this.insertSplitChildren(conn, {
          parentId: txId,
          type: input.type,
          occurredAt,
          txDate: input.txDate,
          accountId: input.accountId,
          splits: input.splits,
          now,
        });
      }

      if (input.tags.length > 0) {
        this.replaceTransactionTags(conn, txId, input.tags);
      }

      return txId;
    });

    return this.getTransaction(id);
  }

  updateTransaction(
    id: string,
    rawInput: z.input<typeof updateTransactionSchema>,
  ): TransactionDto {
    const parsed = updateTransactionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;

    withImmediateTx(this.db, (conn) => {
      const existing = conn
        .prepare(
          `SELECT id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
                  account_id, to_account_id, category_id, amount, fee_amount,
                  note, description, schedule_id, created_at, updated_at
           FROM transactions WHERE id = ?`,
        )
        .get(id) as unknown as Omit<TransactionDbRow, 'src_on_budget' | 'dst_on_budget'> | undefined;

      if (existing === undefined) {
        throw new DomainError('TRANSACTION_NOT_FOUND', `Transaction not found: ${id}`, 404);
      }
      if (existing.parent_tx_id !== null) {
        throw new DomainError(
          'CANNOT_EDIT_SPLIT_CHILD',
          'Split child lines must be updated through their parent transaction',
          400,
        );
      }

      const nextType = input.type ?? existing.type;
      const nextOccurredAt = input.occurredAt ?? existing.occurred_at;
      const nextTxDate = input.txDate ?? existing.tx_date;
      const nextAccountId = input.accountId ?? existing.account_id;
      const nextToAccountId =
        input.toAccountId === undefined ? existing.to_account_id : input.toAccountId;
      const nextAmount = input.amount ?? existing.amount;
      const nextFeeAmount = input.feeAmount ?? existing.fee_amount;
      const nextNote = input.note ?? existing.note;
      const nextDescription = input.description ?? existing.description;

      if (nextType === 'transfer') {
        if (nextToAccountId === null || nextToAccountId === nextAccountId) {
          throw new DomainError(
            'INVALID_TRANSFER',
            'Transfer requires distinct source and destination accounts',
            400,
          );
        }
        if (!Number.isSafeInteger(nextAmount + nextFeeAmount)) {
          throw new DomainError(
            'VALIDATION_ERROR',
            'Combined amount and fee must remain a safe integer Rupiah value',
            400,
          );
        }
      } else {
        if (nextToAccountId !== null) {
          throw new DomainError(
            'INVALID_TRANSFER',
            'Only transfer transactions may specify toAccountId',
            400,
          );
        }
        if (nextFeeAmount !== 0) {
          throw new DomainError(
            'INVALID_FEE',
            'Only transfer transactions may carry feeAmount',
            400,
          );
        }
      }

      const src = this.requireAccount(conn, nextAccountId);
      const dst = nextToAccountId !== null ? this.requireAccount(conn, nextToAccountId) : null;

      let nextSplits: readonly SplitLineInput[] | undefined;
      let nextIsSplitParent = existing.is_split_parent;

      if (input.splits === null) {
        nextIsSplitParent = 0;
        nextSplits = undefined;
      } else if (input.splits !== undefined) {
        nextIsSplitParent = 1;
        nextSplits = input.splits;
      } else if (existing.is_split_parent === 1) {
        if (nextType === 'transfer') {
          throw new DomainError('INVALID_SPLIT', 'Transfer transactions cannot be split', 400);
        }
        if (nextType !== existing.type) {
          throw new DomainError(
            'INVALID_SPLIT_TYPE_CHANGE',
            'Changing type on an existing split transaction requires providing matching splits',
            400,
          );
        }
        const childSumRow = conn
          .prepare('SELECT COALESCE(SUM(amount), 0) AS total FROM transactions WHERE parent_tx_id = ?')
          .get(id) as unknown as { total: number };
        if (childSumRow.total !== nextAmount) {
          throw new DomainError(
            'SPLIT_SUM_MISMATCH',
            'Updated parent amount does not match existing split lines sum',
            400,
          );
        }
      }

      const nextCategoryId =
        nextIsSplitParent === 1
          ? null
          : input.categoryId === undefined
            ? existing.category_id
            : input.categoryId;

      this.validateCategoryRules(conn, {
        type: nextType,
        srcOnBudget: src.is_on_budget === 1,
        dstOnBudget: dst !== null ? dst.is_on_budget === 1 : null,
        categoryId: nextCategoryId,
        splits: nextSplits,
        amount: nextAmount,
      });

      const now = jakartaNowIso();
      conn
        .prepare(
          `UPDATE transactions
           SET is_split_parent = ?,
               type = ?,
               occurred_at = ?,
               tx_date = ?,
               account_id = ?,
               to_account_id = ?,
               category_id = ?,
               amount = ?,
               fee_amount = ?,
               note = ?,
               description = ?,
               updated_at = ?
           WHERE id = ?`,
        )
        .run(
          nextIsSplitParent,
          nextType,
          nextOccurredAt,
          nextTxDate,
          nextAccountId,
          nextToAccountId,
          nextCategoryId,
          nextAmount,
          nextFeeAmount,
          nextNote,
          nextDescription,
          now,
          id,
        );

      if (input.splits === null) {
        conn.prepare('DELETE FROM transactions WHERE parent_tx_id = ?').run(id);
      } else if (input.splits !== undefined) {
        conn.prepare('DELETE FROM transactions WHERE parent_tx_id = ?').run(id);
        this.insertSplitChildren(conn, {
          parentId: id,
          type: nextType,
          occurredAt: nextOccurredAt,
          txDate: nextTxDate,
          accountId: nextAccountId,
          splits: input.splits,
          now,
        });
      } else if (nextIsSplitParent === 1) {
        conn
          .prepare(
            `UPDATE transactions
             SET type = ?, occurred_at = ?, tx_date = ?, account_id = ?, updated_at = ?
             WHERE parent_tx_id = ?`,
          )
          .run(nextType, nextOccurredAt, nextTxDate, nextAccountId, now, id);
      }

      if (input.tags !== undefined) {
        this.replaceTransactionTags(conn, id, input.tags);
      }
    });

    return this.getTransaction(id);
  }

  deleteTransaction(id: string): void {
    const row = this.db
      .prepare('SELECT id, parent_tx_id FROM transactions WHERE id = ?')
      .get(id) as unknown as { id: string; parent_tx_id: string | null } | undefined;

    if (row === undefined) {
      throw new DomainError('TRANSACTION_NOT_FOUND', `Transaction not found: ${id}`, 404);
    }
    if (row.parent_tx_id !== null) {
      throw new DomainError(
        'CANNOT_DELETE_SPLIT_CHILD',
        'Split child lines must be modified or deleted through their parent transaction',
        400,
      );
    }

    this.db.prepare('DELETE FROM transactions WHERE id = ?').run(id);
  }

  bulkMutate(rawInput: z.input<typeof bulkTransactionActionSchema>): { affected: number } {
    const parsed = bulkTransactionActionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const input = parsed.data;
    const uniqueIds = Array.from(new Set(input.ids));
    const placeholders = uniqueIds.map(() => '?').join(', ');

    return withImmediateTx(this.db, (conn) => {
      const existing = conn
        .prepare(
          `SELECT t.id, t.parent_tx_id, t.is_split_parent, t.type, t.account_id, t.to_account_id,
                  t.category_id, cat.type AS category_type,
                  src.is_on_budget AS src_on_budget, dst.is_on_budget AS dst_on_budget
           FROM transactions t
           JOIN accounts src ON src.id = t.account_id
           LEFT JOIN accounts dst ON dst.id = t.to_account_id
           LEFT JOIN categories cat ON cat.id = t.category_id
           WHERE t.id IN (${placeholders})`,
        )
        .all(...uniqueIds) as unknown as Array<{
        id: string;
        parent_tx_id: string | null;
        is_split_parent: number;
        type: TransactionType;
        account_id: string;
        to_account_id: string | null;
        category_id: string | null;
        category_type: 'income' | 'expense' | null;
        src_on_budget: number;
        dst_on_budget: number | null;
      }>;

      if (existing.length !== uniqueIds.length) {
        throw new DomainError(
          'TRANSACTION_NOT_FOUND',
          'One or more transaction IDs were not found',
          404,
        );
      }
      if (existing.some((r) => r.parent_tx_id !== null)) {
        throw new DomainError(
          'CANNOT_EDIT_SPLIT_CHILD',
          'Bulk mutations can only target top-level transactions',
          400,
        );
      }

      const now = jakartaNowIso();

      switch (input.action) {
        case 'delete': {
          const result = conn
            .prepare(`DELETE FROM transactions WHERE id IN (${placeholders})`)
            .run(...uniqueIds);
          return { affected: Number(result.changes) };
        }
        case 'update_date': {
          const result = conn
            .prepare(
              `UPDATE transactions
               SET tx_date = ?, updated_at = ?
               WHERE id IN (${placeholders}) OR parent_tx_id IN (${placeholders})`,
            )
            .run(input.txDate, now, ...uniqueIds, ...uniqueIds);
          return { affected: Number(result.changes) };
        }
        case 'update_category': {
          const category = this.requireCategory(conn, input.categoryId);
          const transferExpenseEnabled = isTransferExpenseEnabled(conn);
          for (const row of existing) {
            if (row.is_split_parent === 1) {
              throw new DomainError(
                'INVALID_BULK_CATEGORY',
                'Cannot bulk-assign a single category to a split parent transaction',
                400,
              );
            }
            if (row.type === 'income' && category.type !== 'income') {
              throw new DomainError(
                'CATEGORY_TYPE_MISMATCH',
                'Cannot assign an expense category to an income transaction',
                400,
              );
            }
            if (row.type === 'expense' && category.type !== 'expense') {
              throw new DomainError(
                'CATEGORY_TYPE_MISMATCH',
                'Cannot assign an income category to an expense transaction',
                400,
              );
            }
            if (row.type === 'transfer') {
              const kind = classifyTransfer(
                row.src_on_budget === 1,
                row.dst_on_budget === 1,
                transferExpenseEnabled,
              );
              if (kind === 'outflow' && category.type !== 'expense') {
                throw new DomainError(
                  'CATEGORY_TYPE_MISMATCH',
                  'On-budget to off-budget transfer requires an expense category',
                  400,
                );
              }
              if (kind === 'inflow' && category.type !== 'income') {
                throw new DomainError(
                  'CATEGORY_TYPE_MISMATCH',
                  'Off-budget to on-budget transfer category must be an income category',
                  400,
                );
              }
              if (kind === 'internal' || kind === 'off_budget') {
                throw new DomainError(
                  'CATEGORY_NOT_ALLOWED',
                  'Internal and off-budget transfers cannot have a category',
                  400,
                );
              }
            }
          }
          const result = conn
            .prepare(
              `UPDATE transactions
               SET category_id = ?, updated_at = ?
               WHERE id IN (${placeholders})`,
            )
            .run(input.categoryId, now, ...uniqueIds);
          return { affected: Number(result.changes) };
        }
        case 'update_account': {
          const nextAccount = this.requireAccount(conn, input.accountId);
          const transferExpenseEnabled = isTransferExpenseEnabled(conn);
          for (const row of existing) {
            if (row.type === 'transfer') {
              if (row.to_account_id === input.accountId) {
                throw new DomainError(
                  'INVALID_TRANSFER',
                  'Transfer source and destination accounts must differ',
                  400,
                );
              }
              const nextKind = classifyTransfer(
                nextAccount.is_on_budget === 1,
                row.dst_on_budget === 1,
                transferExpenseEnabled,
              );
              if (nextKind === 'outflow' && row.category_type !== 'expense') {
                throw new DomainError(
                  'INVALID_TRANSFER_CATEGORY',
                  'On-budget to off-budget transfer requires an expense category',
                  400,
                );
              }
              if (
                nextKind === 'inflow' &&
                row.category_id !== null &&
                row.category_type !== 'income'
              ) {
                throw new DomainError(
                  'INVALID_TRANSFER_CATEGORY',
                  'Off-budget to on-budget transfer category must be an income category',
                  400,
                );
              }
              if (
                (nextKind === 'internal' || nextKind === 'off_budget') &&
                row.category_id !== null
              ) {
                throw new DomainError(
                  'CATEGORY_NOT_ALLOWED',
                  'Internal and off-budget transfers cannot have a category',
                  400,
                );
              }
            }
          }
          const result = conn
            .prepare(
              `UPDATE transactions
               SET account_id = ?, updated_at = ?
               WHERE id IN (${placeholders}) OR parent_tx_id IN (${placeholders})`,
            )
            .run(input.accountId, now, ...uniqueIds, ...uniqueIds);
          return { affected: Number(result.changes) };
        }
        case 'update_note': {
          const result = conn
            .prepare(
              `UPDATE transactions
               SET note = ?, updated_at = ?
               WHERE id IN (${placeholders})`,
            )
            .run(input.note, now, ...uniqueIds);
          return { affected: Number(result.changes) };
        }
      }
    });
  }

  listTransactions(rawQuery: Partial<z.input<typeof transactionQuerySchema>> = {}): TransactionListResult {
    const parsed = transactionQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new DomainError(
        'VALIDATION_ERROR',
        formatValidationError(parsed.error),
        400,
        parsed.error.issues,
      );
    }
    const query = parsed.data;

    const conditions: string[] = ['t.parent_tx_id IS NULL'];
    const params: Array<string | number> = [];

    if (query.from !== undefined) {
      conditions.push('t.tx_date >= ?');
      params.push(query.from);
    }
    if (query.to !== undefined) {
      conditions.push('t.tx_date <= ?');
      params.push(query.to);
    }
    if (query.accountId !== undefined) {
      conditions.push('(t.account_id = ? OR t.to_account_id = ?)');
      params.push(query.accountId, query.accountId);
    }
    if (query.categoryId !== undefined) {
      conditions.push(
        `(t.category_id = ?
          OR t.category_id IN (SELECT id FROM categories WHERE parent_id = ?)
          OR EXISTS (
            SELECT 1 FROM transactions child
            WHERE child.parent_tx_id = t.id
              AND (child.category_id = ? OR child.category_id IN (SELECT id FROM categories WHERE parent_id = ?))
          ))`,
      );
      params.push(query.categoryId, query.categoryId, query.categoryId, query.categoryId);
    }
    if (query.type !== undefined) {
      conditions.push('t.type = ?');
      params.push(query.type);
    }
    if (query.q !== undefined && query.q.trim().length > 0) {
      const pattern = `%${escapeSqlLike(query.q.trim())}%`;
      conditions.push(
        `(t.note LIKE ? ESCAPE '\\' OR t.description LIKE ? ESCAPE '\\'
          OR EXISTS (SELECT 1 FROM transactions child WHERE child.parent_tx_id = t.id AND child.note LIKE ? ESCAPE '\\'))`,
      );
      params.push(pattern, pattern, pattern);
    }
    if (query.minAmount !== undefined) {
      conditions.push('t.amount >= ?');
      params.push(query.minAmount);
    }
    if (query.maxAmount !== undefined) {
      conditions.push('t.amount <= ?');
      params.push(query.maxAmount);
    }
    if (query.tag !== undefined && query.tag.trim().length > 0) {
      conditions.push(
        `EXISTS (
          SELECT 1 FROM transaction_tags tt
          JOIN tags tg ON tg.id = tt.tag_id
          WHERE tt.transaction_id = t.id AND tg.name = ?
        )`,
      );
      params.push(query.tag.trim());
    }

    const baseWhere = conditions.join(' AND ');
    const summaryRows = this.db
      .prepare(
        `SELECT t.type, t.amount, t.fee_amount,
                src.is_on_budget AS src_on_budget, dst.is_on_budget AS dst_on_budget
         FROM transactions t
         JOIN accounts src ON src.id = t.account_id
         LEFT JOIN accounts dst ON dst.id = t.to_account_id
         WHERE ${baseWhere}`,
      )
      .all(...params) as unknown as Array<{
      type: TransactionType;
      amount: number;
      fee_amount: number;
      src_on_budget: number;
      dst_on_budget: number | null;
    }>;

    const transferExpenseEnabled = isTransferExpenseEnabled(this.db);
    const totals = { income: 0, expenses: 0 };
    for (const r of summaryRows) {
      accumulateLedgerFlow(r, totals, transferExpenseEnabled);
    }

    const pageConditions = [...conditions];
    const pageParams = [...params];
    if (query.cursor !== undefined) {
      const cursor = decodeCursor(query.cursor);
      pageConditions.push(
        '(t.tx_date < ? OR (t.tx_date = ? AND t.occurred_at < ?) OR (t.tx_date = ? AND t.occurred_at = ? AND t.id < ?))',
      );
      pageParams.push(
        cursor.txDate,
        cursor.txDate,
        cursor.occurredAt,
        cursor.txDate,
        cursor.occurredAt,
        cursor.id,
      );
    }

    const pageRows = this.db
      .prepare(
        `SELECT t.id, t.parent_tx_id, t.is_split_parent, t.type, t.occurred_at, t.tx_date,
                t.account_id, t.to_account_id, t.category_id, t.amount, t.fee_amount,
                t.note, t.description, t.schedule_id, t.created_at, t.updated_at,
                src.is_on_budget AS src_on_budget, dst.is_on_budget AS dst_on_budget
         FROM transactions t
         JOIN accounts src ON src.id = t.account_id
         LEFT JOIN accounts dst ON dst.id = t.to_account_id
         WHERE ${pageConditions.join(' AND ')}
         ORDER BY t.tx_date DESC, t.occurred_at DESC, t.id DESC
         LIMIT ?`,
      )
      .all(...pageParams, query.limit + 1) as unknown as TransactionDbRow[];

    const hasMore = pageRows.length > query.limit;
    const slice = hasMore ? pageRows.slice(0, query.limit) : pageRows;
    const items = this.hydrateTransactions(slice, transferExpenseEnabled);
    const last = items[items.length - 1];
    const nextCursor =
      hasMore && last !== undefined
        ? encodeCursor({ txDate: last.txDate, occurredAt: last.occurredAt, id: last.id })
        : null;

    return {
      items,
      nextCursor,
      summary: {
        income: totals.income,
        expenses: totals.expenses,
        total: assertSafeRupiah(totals.income - totals.expenses),
      },
    };
  }

  getCalendar(month: string): CalendarResult {
    if (!isValidJakartaMonth(month)) {
      throw new DomainError('INVALID_MONTH', `Invalid month: ${month}`, 400);
    }
    const bounds = monthBounds(month);
    const rows = this.db
      .prepare(
        `SELECT t.tx_date, t.type, t.amount, t.fee_amount,
                src.is_on_budget AS src_on_budget, dst.is_on_budget AS dst_on_budget
         FROM transactions t
         JOIN accounts src ON src.id = t.account_id
         LEFT JOIN accounts dst ON dst.id = t.to_account_id
         WHERE t.parent_tx_id IS NULL
           AND t.tx_date >= ?
           AND t.tx_date <= ?
         ORDER BY t.tx_date ASC`,
      )
      .all(bounds.startDate, bounds.endDate) as unknown as Array<{
      tx_date: string;
      type: TransactionType;
      amount: number;
      fee_amount: number;
      src_on_budget: number;
      dst_on_budget: number | null;
    }>;

    const transferExpenseEnabled = isTransferExpenseEnabled(this.db);
    const byDay = new Map<string, { income: number; expenses: number; count: number }>();
    const monthTotals = { income: 0, expenses: 0 };

    for (const row of rows) {
      accumulateLedgerFlow(row, monthTotals, transferExpenseEnabled);
      let dayEntry = byDay.get(row.tx_date);
      if (dayEntry === undefined) {
        dayEntry = { income: 0, expenses: 0, count: 0 };
        byDay.set(row.tx_date, dayEntry);
      }
      dayEntry.count += 1;
      accumulateLedgerFlow(row, dayEntry, transferExpenseEnabled);
    }

    const days: CalendarDayAggregate[] = Array.from(byDay.entries()).map(([date, agg]) => ({
      date,
      income: agg.income,
      expenses: agg.expenses,
      total: assertSafeRupiah(agg.income - agg.expenses),
      count: agg.count,
    }));

    return {
      month,
      summary: {
        income: monthTotals.income,
        expenses: monthTotals.expenses,
        total: assertSafeRupiah(monthTotals.income - monthTotals.expenses),
      },
      days,
    };
  }

  getMonthly(year: string): MonthlyResult {
    if (!/^\d{4}$/.test(year)) {
      throw new DomainError('INVALID_YEAR', `Invalid year: ${year}`, 400);
    }

    const rows = this.db
      .prepare(
        `SELECT t.tx_date, t.type, t.amount, t.fee_amount,
                src.is_on_budget AS src_on_budget, dst.is_on_budget AS dst_on_budget
         FROM transactions t
         JOIN accounts src ON src.id = t.account_id
         LEFT JOIN accounts dst ON dst.id = t.to_account_id
         WHERE t.parent_tx_id IS NULL
           AND t.tx_date >= ?
           AND t.tx_date <= ?
         ORDER BY t.tx_date ASC`,
      )
      .all(`${year}-01-01`, `${year}-12-31`) as unknown as Array<{
      tx_date: string;
      type: TransactionType;
      amount: number;
      fee_amount: number;
      src_on_budget: number;
      dst_on_budget: number | null;
    }>;

    const transferExpenseEnabled = isTransferExpenseEnabled(this.db);
    const byDate = new Map<string, { income: number; expenses: number }>();
    const yearTotals = { income: 0, expenses: 0 };

    for (const row of rows) {
      accumulateLedgerFlow(row, yearTotals, transferExpenseEnabled);
      let dayBucket = byDate.get(row.tx_date);
      if (dayBucket === undefined) {
        dayBucket = { income: 0, expenses: 0 };
        byDate.set(row.tx_date, dayBucket);
      }
      accumulateLedgerFlow(row, dayBucket, transferExpenseEnabled);
    }

    const months: MonthlySummaryItem[] = [];
    for (let m = 1; m <= 12; m += 1) {
      const monthStr = `${year}-${m.toString().padStart(2, '0')}`;
      const bounds = monthBounds(monthStr);
      const weeks: MonthlyWeekSummary[] = [];
      let monthIncome = 0;
      let monthExpenses = 0;
      let weekStartDay = 1;
      let weekIndex = 1;

      while (weekStartDay <= bounds.daysInMonth) {
        const weekEndDay = Math.min(bounds.daysInMonth, weekStartDay + 6);
        const startDate = `${monthStr}-${weekStartDay.toString().padStart(2, '0')}`;
        const endDate =
          weekStartDay === weekEndDay
            ? startDate
            : addDays(startDate, weekEndDay - weekStartDay);

        let weekIncome = 0;
        let weekExpenses = 0;
        for (let d = weekStartDay; d <= weekEndDay; d += 1) {
          const dateKey = `${monthStr}-${d.toString().padStart(2, '0')}`;
          const agg = byDate.get(dateKey);
          if (agg !== undefined) {
            weekIncome = assertSafeRupiah(weekIncome + agg.income);
            weekExpenses = assertSafeRupiah(weekExpenses + agg.expenses);
          }
        }

        monthIncome = assertSafeRupiah(monthIncome + weekIncome);
        monthExpenses = assertSafeRupiah(monthExpenses + weekExpenses);
        weeks.push({
          weekIndex,
          startDate,
          endDate,
          income: weekIncome,
          expenses: weekExpenses,
          total: assertSafeRupiah(weekIncome - weekExpenses),
        });

        weekStartDay = weekEndDay + 1;
        weekIndex += 1;
      }

      months.push({
        month: monthStr,
        income: monthIncome,
        expenses: monthExpenses,
        total: assertSafeRupiah(monthIncome - monthExpenses),
        weeks,
      });
    }

    return {
      year,
      summary: {
        income: yearTotals.income,
        expenses: yearTotals.expenses,
        total: assertSafeRupiah(yearTotals.income - yearTotals.expenses),
      },
      months,
    };
  }

  private requireAccount(conn: Database, accountId: string): AccountStatusRow {
    const row = conn
      .prepare('SELECT id, is_on_budget FROM accounts WHERE id = ?')
      .get(accountId) as unknown as AccountStatusRow | undefined;
    if (row === undefined) {
      throw new DomainError('ACCOUNT_NOT_FOUND', `Account not found: ${accountId}`, 404);
    }
    return row;
  }

  private requireCategory(conn: Database, categoryId: string): CategoryCheckRow {
    const row = conn
      .prepare('SELECT id, type FROM categories WHERE id = ?')
      .get(categoryId) as unknown as CategoryCheckRow | undefined;
    if (row === undefined) {
      throw new DomainError('CATEGORY_NOT_FOUND', `Category not found: ${categoryId}`, 404);
    }
    return row;
  }

  private validateCategoryRules(
    conn: Database,
    args: {
      type: TransactionType;
      srcOnBudget: boolean;
      dstOnBudget: boolean | null;
      categoryId: string | null;
      splits: readonly SplitLineInput[] | undefined;
      amount: number;
    },
  ): void {
    if (args.type === 'transfer') {
      const dstOnBudget = args.dstOnBudget ?? true;
      const transferExpenseEnabled = isTransferExpenseEnabled(conn);
      const transferKind = classifyTransfer(args.srcOnBudget, dstOnBudget, transferExpenseEnabled);
      if (transferKind === 'outflow') {
        if (args.categoryId === null) {
          throw new DomainError(
            'TRANSFER_CATEGORY_REQUIRED',
            'On-budget to off-budget transfer requires an expense categoryId',
            400,
          );
        }
        const cat = this.requireCategory(conn, args.categoryId);
        if (cat.type !== 'expense') {
          throw new DomainError(
            'CATEGORY_TYPE_MISMATCH',
            'On-budget to off-budget transfer requires an expense category',
            400,
          );
        }
      } else if (transferKind === 'inflow') {
        if (args.categoryId !== null) {
          const cat = this.requireCategory(conn, args.categoryId);
          if (cat.type !== 'income') {
            throw new DomainError(
              'CATEGORY_TYPE_MISMATCH',
              'Off-budget to on-budget transfer category must be an income category',
              400,
            );
          }
        }
      } else if (args.categoryId !== null) {
        throw new DomainError(
          'CATEGORY_NOT_ALLOWED',
          'Internal and off-budget transfers cannot have a category',
          400,
        );
      }
      return;
    }

    if (args.splits !== undefined) {
      let splitSum = 0;
      for (const line of args.splits) {
        const cat = this.requireCategory(conn, line.categoryId);
        if (cat.type !== args.type) {
          throw new DomainError(
            'CATEGORY_TYPE_MISMATCH',
            `Split category type (${cat.type}) must match transaction type (${args.type})`,
            400,
          );
        }
        splitSum = assertSafeRupiah(splitSum + line.amount);
      }
      if (splitSum !== args.amount) {
        throw new DomainError(
          'SPLIT_SUM_MISMATCH',
          'Split lines must sum to the parent transaction amount',
          400,
        );
      }
      return;
    }

    if (args.categoryId !== null) {
      const cat = this.requireCategory(conn, args.categoryId);
      if (cat.type !== args.type) {
        throw new DomainError(
          'CATEGORY_TYPE_MISMATCH',
          `Category type (${cat.type}) must match transaction type (${args.type})`,
          400,
        );
      }
    }
  }

  private insertSplitChildren(
    conn: Database,
    args: {
      parentId: string;
      type: TransactionType;
      occurredAt: string;
      txDate: string;
      accountId: string;
      splits: readonly SplitLineInput[];
      now: string;
    },
  ): void {
    const stmt = conn.prepare(
      `INSERT INTO transactions (
        id, parent_tx_id, is_split_parent, type, occurred_at, tx_date,
        account_id, to_account_id, category_id, amount, fee_amount,
        note, description, schedule_id, created_at, updated_at
      ) VALUES (?, ?, 0, ?, ?, ?, ?, NULL, ?, ?, 0, ?, '', NULL, ?, ?)`,
    );

    for (const line of args.splits) {
      stmt.run(
        randomUUID(),
        args.parentId,
        args.type,
        args.occurredAt,
        args.txDate,
        args.accountId,
        line.categoryId,
        line.amount,
        line.note,
        args.now,
        args.now,
      );
    }
  }

  private replaceTransactionTags(
    conn: Database,
    transactionId: string,
    tags: readonly string[],
  ): void {
    conn.prepare('DELETE FROM transaction_tags WHERE transaction_id = ?').run(transactionId);
    const uniqueTags = Array.from(new Set(tags.map((t) => t.trim()).filter((t) => t.length > 0)));
    if (uniqueTags.length === 0) {
      return;
    }

    const selectTag = conn.prepare('SELECT id FROM tags WHERE name = ?');
    const insertTag = conn.prepare('INSERT INTO tags (id, name) VALUES (?, ?)');
    const linkTag = conn.prepare(
      'INSERT OR IGNORE INTO transaction_tags (transaction_id, tag_id) VALUES (?, ?)',
    );

    for (const name of uniqueTags) {
      const existing = selectTag.get(name) as unknown as { id: string } | undefined;
      const tagId = existing !== undefined ? existing.id : randomUUID();
      if (existing === undefined) {
        insertTag.run(tagId, name);
      }
      linkTag.run(transactionId, tagId);
    }
  }

  private hydrateTransactions(
    rows: readonly TransactionDbRow[],
    transferExpenseEnabled: boolean,
  ): TransactionDto[] {
    if (rows.length === 0) {
      return [];
    }

    const ids = rows.map((r) => r.id);
    const splitParentIds = rows.filter((r) => r.is_split_parent === 1).map((r) => r.id);
    const splitsMap = new Map<string, SplitLineDto[]>();

    if (splitParentIds.length > 0) {
      const splitPlaceholders = splitParentIds.map(() => '?').join(', ');
      const splitRows = this.db
        .prepare(
          `SELECT id, parent_tx_id, category_id, amount, note
           FROM transactions
           WHERE parent_tx_id IN (${splitPlaceholders})
           ORDER BY rowid ASC`,
        )
        .all(...splitParentIds) as unknown as SplitChildRow[];

      for (const s of splitRows) {
        const line: SplitLineDto = {
          id: s.id,
          categoryId: s.category_id,
          amount: s.amount,
          note: s.note,
        };
        const list = splitsMap.get(s.parent_tx_id);
        if (list !== undefined) {
          list.push(line);
        } else {
          splitsMap.set(s.parent_tx_id, [line]);
        }
      }
    }

    const tagPlaceholders = ids.map(() => '?').join(', ');
    const tagRows = this.db
      .prepare(
        `SELECT tt.transaction_id, tg.name
         FROM transaction_tags tt
         JOIN tags tg ON tg.id = tt.tag_id
         WHERE tt.transaction_id IN (${tagPlaceholders})
         ORDER BY tg.name ASC`,
      )
      .all(...ids) as unknown as TagJoinRow[];

    const tagsMap = new Map<string, string[]>();
    for (const t of tagRows) {
      const list = tagsMap.get(t.transaction_id);
      if (list !== undefined) {
        list.push(t.name);
      } else {
        tagsMap.set(t.transaction_id, [t.name]);
      }
    }

    return rows.map((row) => ({
      id: row.id,
      parentTxId: row.parent_tx_id,
      isSplitParent: row.is_split_parent === 1,
      type: row.type,
      transferKind:
        row.type === 'transfer'
          ? classifyTransfer(
              row.src_on_budget === 1,
              row.dst_on_budget === 1,
              transferExpenseEnabled,
            )
          : null,
      occurredAt: row.occurred_at,
      txDate: row.tx_date,
      accountId: row.account_id,
      toAccountId: row.to_account_id,
      categoryId: row.category_id,
      amount: row.amount,
      feeAmount: row.fee_amount,
      note: row.note,
      description: row.description,
      scheduleId: row.schedule_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      splits: splitsMap.get(row.id) ?? [],
      tags: tagsMap.get(row.id) ?? [],
    }));
  }
}
