import {
  assertSafeRupiah,
  createBookmarkSchema,
  updateBookmarkSchema,
  uuidSchema,
  type CategoryType,
  type CreateBookmarkInput,
  type Rupiah,
  type TransactionType,
  type UpdateBookmarkInput,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import { z } from 'zod';
import { withImmediateTx } from '../db/tx.js';
import { DomainError, isTransferExpenseEnabled, parseWithSchema } from './settings.js';
import { classifyTransfer } from './transactions.js';

interface BookmarkRow {
  readonly id: string;
  readonly name: string;
  readonly type: TransactionType;
  readonly account_id: string;
  readonly to_account_id: string | null;
  readonly category_id: string | null;
  readonly amount: number;
  readonly fee_amount: number;
  readonly note: string;
  readonly description: string;
  readonly sort_order: number;
}

export interface BookmarkRecord {
  readonly id: string;
  readonly name: string;
  readonly type: TransactionType;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly amount: Rupiah;
  readonly feeAmount: Rupiah;
  readonly note: string;
  readonly description: string;
  readonly sortOrder: number;
}

export interface EntryRefCheckInput {
  readonly type: TransactionType;
  readonly accountId: string;
  readonly toAccountId: string | null;
  readonly categoryId: string | null;
  readonly feeAmount: number;
}

interface AccountExistRow {
  readonly id: string;
  readonly is_on_budget: number;
}

interface CategoryExistRow {
  readonly id: string;
  readonly type: CategoryType;
}

/**
 * Validates account, destination account, category, and fee invariants shared by
 * bookmarks and recurring schedules against the SQLite database.
 */
export function validateEntryReferences(conn: Database, input: EntryRefCheckInput): void {
  const srcAccount = conn
    .prepare('SELECT id, is_on_budget FROM accounts WHERE id = ?')
    .get(input.accountId) as unknown as AccountExistRow | undefined;
  if (srcAccount === undefined) {
    throw new DomainError('ACCOUNT_NOT_FOUND', `Account not found: ${input.accountId}`, 404);
  }

  let dstAccount: AccountExistRow | undefined;
  if (input.type === 'transfer') {
    if (input.toAccountId === null) {
      throw new DomainError('VALIDATION_ERROR', 'Destination account is required for transfers', 400);
    }
    if (input.toAccountId === input.accountId) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Transfer source and destination accounts must differ',
        400,
      );
    }
    dstAccount = conn
      .prepare('SELECT id, is_on_budget FROM accounts WHERE id = ?')
      .get(input.toAccountId) as unknown as AccountExistRow | undefined;
    if (dstAccount === undefined) {
      throw new DomainError(
        'ACCOUNT_NOT_FOUND',
        `Destination account not found: ${input.toAccountId}`,
        404,
      );
    }
  } else {
    if (input.toAccountId !== null) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Only transfer entries may specify a destination account',
        400,
      );
    }
    if (input.feeAmount !== 0) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Only transfer entries may carry a fee amount',
        400,
      );
    }
  }

  if (input.type === 'transfer') {
    const transferExpenseEnabled = isTransferExpenseEnabled(conn);
    const kind = classifyTransfer(
      srcAccount.is_on_budget === 1,
      dstAccount !== undefined && dstAccount.is_on_budget === 1,
      transferExpenseEnabled,
    );
    if (kind === 'outflow') {
      if (input.categoryId === null) {
        throw new DomainError(
          'VALIDATION_ERROR',
          'On-budget to off-budget transfers require an expense category',
          400,
        );
      }
      const category = conn
        .prepare('SELECT id, type FROM categories WHERE id = ?')
        .get(input.categoryId) as unknown as CategoryExistRow | undefined;
      if (category === undefined) {
        throw new DomainError('CATEGORY_NOT_FOUND', `Category not found: ${input.categoryId}`, 404);
      }
      if (category.type !== 'expense') {
        throw new DomainError(
          'VALIDATION_ERROR',
          `Category type mismatch: expected expense, got ${category.type}`,
          400,
        );
      }
    } else if (kind === 'inflow') {
      if (input.categoryId !== null) {
        const category = conn
          .prepare('SELECT id, type FROM categories WHERE id = ?')
          .get(input.categoryId) as unknown as CategoryExistRow | undefined;
        if (category === undefined) {
          throw new DomainError(
            'CATEGORY_NOT_FOUND',
            `Category not found: ${input.categoryId}`,
            404,
          );
        }
        if (category.type !== 'income') {
          throw new DomainError(
            'VALIDATION_ERROR',
            `Category type mismatch: expected income, got ${category.type}`,
            400,
          );
        }
      }
    } else if (input.categoryId !== null) {
      throw new DomainError(
        'VALIDATION_ERROR',
        'Internal and off-budget transfers cannot specify a category',
        400,
      );
    }
    return;
  }

  if (input.categoryId !== null) {
    const category = conn
      .prepare('SELECT id, type FROM categories WHERE id = ?')
      .get(input.categoryId) as unknown as CategoryExistRow | undefined;
    if (category === undefined) {
      throw new DomainError('CATEGORY_NOT_FOUND', `Category not found: ${input.categoryId}`, 404);
    }
    if (category.type !== input.type) {
      throw new DomainError(
        'VALIDATION_ERROR',
        `Category type mismatch: expected ${input.type}, got ${category.type}`,
        400,
      );
    }
  }
}

function mapBookmarkRow(row: BookmarkRow): BookmarkRecord {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    accountId: row.account_id,
    toAccountId: row.to_account_id,
    categoryId: row.category_id,
    amount: assertSafeRupiah(row.amount),
    feeAmount: assertSafeRupiah(row.fee_amount),
    note: row.note,
    description: row.description,
    sortOrder: row.sort_order,
  };
}

const reorderBookmarksSchema = z.object({
  orderedIds: z
    .array(uuidSchema)
    .min(1, { error: 'At least one bookmark ID is required' })
    .max(500, { error: 'At most 500 bookmark IDs are allowed' }),
});

/**
 * Manages reusable transaction bookmark templates.
 */
export class BookmarksService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  list(): BookmarkRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, type, account_id, to_account_id, category_id, amount, fee_amount, note, description, sort_order
         FROM bookmarks
         ORDER BY sort_order ASC, name ASC, id ASC`,
      )
      .all() as unknown as BookmarkRow[];

    return rows.map(mapBookmarkRow);
  }

  getById(id: string): BookmarkRecord {
    const validId = parseWithSchema(uuidSchema, id);
    const row = this.db
      .prepare(
        `SELECT id, name, type, account_id, to_account_id, category_id, amount, fee_amount, note, description, sort_order
         FROM bookmarks WHERE id = ?`,
      )
      .get(validId) as unknown as BookmarkRow | undefined;

    if (row === undefined) {
      throw new DomainError('BOOKMARK_NOT_FOUND', `Bookmark not found: ${validId}`, 404);
    }
    return mapBookmarkRow(row);
  }

  create(input: CreateBookmarkInput): BookmarkRecord {
    const parsed = parseWithSchema(createBookmarkSchema, input);
    const id = crypto.randomUUID();
    const toAccountId = parsed.toAccountId ?? null;
    const categoryId = parsed.categoryId ?? null;

    withImmediateTx(this.db, (conn) => {
      validateEntryReferences(conn, {
        type: parsed.type,
        accountId: parsed.accountId,
        toAccountId,
        categoryId,
        feeAmount: parsed.feeAmount,
      });

      const orderRow = conn
        .prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order FROM bookmarks')
        .get() as unknown as { next_order: number };

      conn
        .prepare(
          `INSERT INTO bookmarks (id, name, type, account_id, to_account_id, category_id, amount, fee_amount, note, description, sort_order)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          parsed.name,
          parsed.type,
          parsed.accountId,
          toAccountId,
          categoryId,
          parsed.amount,
          parsed.feeAmount,
          parsed.note,
          parsed.description,
          orderRow.next_order,
        );
    });

    return this.getById(id);
  }

  update(id: string, input: UpdateBookmarkInput): BookmarkRecord {
    const validId = parseWithSchema(uuidSchema, id);
    const parsed = parseWithSchema(updateBookmarkSchema, input);
    const existing = this.getById(validId);

    const nextType = parsed.type ?? existing.type;
    const nextAccountId = parsed.accountId ?? existing.accountId;
    const nextToAccountId =
      parsed.toAccountId !== undefined ? parsed.toAccountId : existing.toAccountId;
    const nextCategoryId =
      parsed.categoryId !== undefined ? parsed.categoryId : existing.categoryId;
    const nextAmount = parsed.amount ?? existing.amount;
    const nextFeeAmount = parsed.feeAmount ?? existing.feeAmount;

    withImmediateTx(this.db, (conn) => {
      validateEntryReferences(conn, {
        type: nextType,
        accountId: nextAccountId,
        toAccountId: nextToAccountId,
        categoryId: nextCategoryId,
        feeAmount: nextFeeAmount,
      });

      conn
        .prepare(
          `UPDATE bookmarks
           SET name = ?, type = ?, account_id = ?, to_account_id = ?, category_id = ?,
               amount = ?, fee_amount = ?, note = ?, description = ?, sort_order = ?
           WHERE id = ?`,
        )
        .run(
          parsed.name ?? existing.name,
          nextType,
          nextAccountId,
          nextToAccountId,
          nextCategoryId,
          nextAmount,
          nextFeeAmount,
          parsed.note ?? existing.note,
          parsed.description ?? existing.description,
          parsed.sortOrder ?? existing.sortOrder,
          validId,
        );
    });

    return this.getById(validId);
  }

  reorder(orderedIds: readonly string[]): BookmarkRecord[] {
    const parsed = parseWithSchema(reorderBookmarksSchema, { orderedIds });

    withImmediateTx(this.db, (conn) => {
      const updateStmt = conn.prepare('UPDATE bookmarks SET sort_order = ? WHERE id = ?');
      for (let index = 0; index < parsed.orderedIds.length; index++) {
        const bookmarkId = parsed.orderedIds[index];
        if (bookmarkId === undefined) {
          continue;
        }
        const res = updateStmt.run(index + 1, bookmarkId);
        if (res.changes === 0) {
          throw new DomainError('BOOKMARK_NOT_FOUND', `Bookmark not found: ${bookmarkId}`, 404);
        }
      }
    });

    return this.list();
  }

  delete(id: string): void {
    const validId = parseWithSchema(uuidSchema, id);
    withImmediateTx(this.db, (conn) => {
      const res = conn.prepare('DELETE FROM bookmarks WHERE id = ?').run(validId);
      if (res.changes === 0) {
        throw new DomainError('BOOKMARK_NOT_FOUND', `Bookmark not found: ${validId}`, 404);
      }
    });
  }
}
