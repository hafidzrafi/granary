import {
  assertSafeRupiah,
  budgetTargetInputSchema,
  formatValidationError,
  jakartaMonthSchema,
  jakartaNowIso,
  monthBounds,
  moveMoneySchema,
  setEnvelopeAssignedSchema,
  uuidSchema,
  type BudgetTargetInput,
  type MoveMoneyInput,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import { SYSTEM_TRANSFER_FEE_CATEGORY_ID } from '../db/seed.js';
import { withImmediateTx } from '../db/tx.js';
import { isTransferExpenseEnabled } from './settings.js';
import { classifyTransfer, classifyTransferPhysical } from './transactions.js';

/**
 * Domain error carrying a machine-readable code, HTTP status code, and optional details.
 */
export class DomainError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: string, statusCode: number, message: string, details?: unknown) {
    super(message);
    this.name = 'DomainError';
    this.code = code;
    this.statusCode = statusCode;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface BudgetEnvelopeItem {
  readonly categoryId: string;
  readonly name: string;
  readonly icon: string;
  readonly sortOrder: number;
  readonly isArchived: boolean;
  readonly rollover: number;
  readonly assigned: number;
  readonly activity: number;
  readonly available: number;
  readonly target: number | null;
}

export interface BudgetSummary {
  readonly month: string;
  readonly onBudgetCash: number;
  readonly readyToAssign: number;
  readonly totalAssigned: number;
  readonly totalActivity: number;
  readonly totalAvailable: number;
  readonly totalOverspending: number;
  readonly priorMonthsOverspending: number;
  readonly envelopes: readonly BudgetEnvelopeItem[];
}

export interface BudgetTargetRecord {
  readonly categoryId: string;
  readonly monthKey: string;
  readonly targetAmount: number;
  readonly updatedAt: string;
}

export interface CategoryBudgetTargetSummary {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly defaultAmount: number | null;
  readonly overrides: Readonly<Record<string, number>>;
}

type CategoryRow = {
  id: string;
  parent_id: string | null;
  type: 'income' | 'expense';
  name: string;
  icon: string;
  is_archived: number;
  sort_order: number;
};

type EnvelopeRow = {
  month: string;
  category_id: string;
  assigned: number;
};

type GroupedTxArrayRow = [
  tx_date: string,
  tx_type: 'income' | 'expense' | 'transfer',
  account_id: string,
  to_account_id: string | null,
  category_id: string | null,
  total_amount: number,
  total_fee: number,
];

type TargetRow = {
  category_id: string;
  month_key: string;
  target_amount: number;
  updated_at: string;
};

function assertValidMonth(month: string): string {
  const parsed = jakartaMonthSchema.safeParse(month);
  if (!parsed.success) {
    throw new DomainError('INVALID_MONTH', 400, formatValidationError(parsed.error), {
      month,
    });
  }
  return parsed.data;
}

function assertTopLevelExpenseCategory(db: Database, categoryId: string): CategoryRow {
  const idParsed = uuidSchema.safeParse(categoryId);
  if (!idParsed.success) {
    throw new DomainError('INVALID_CATEGORY_ID', 400, formatValidationError(idParsed.error), {
      categoryId,
    });
  }

  const row = db
    .prepare(
      'SELECT id, parent_id, type, name, icon, is_archived, sort_order FROM categories WHERE id = ?',
    )
    .get(idParsed.data) as CategoryRow | undefined;

  if (row === undefined) {
    throw new DomainError('CATEGORY_NOT_FOUND', 404, `Category not found: ${categoryId}`, {
      categoryId,
    });
  }

  if (row.type !== 'expense') {
    throw new DomainError(
      'INVALID_BUDGET_CATEGORY',
      400,
      'Budget envelopes and targets only support expense categories',
      { categoryId, type: row.type },
    );
  }

  if (row.parent_id !== null) {
    throw new DomainError(
      'SUBCATEGORY_NOT_ENVELOPE',
      400,
      'Budget envelopes and targets must reference a top-level expense category',
      { categoryId, parentId: row.parent_id },
    );
  }

  return row;
}

function addToNestedMap(
  outer: Map<string, Map<string, number>>,
  month: string,
  categoryId: string,
  delta: number,
): void {
  if (delta === 0) {
    return;
  }
  let inner = outer.get(month);
  if (inner === undefined) {
    inner = new Map<string, number>();
    outer.set(month, inner);
  }
  inner.set(categoryId, assertSafeRupiah((inner.get(categoryId) ?? 0) + delta));
}

function upsertEnvelopeAssignedRow(
  db: Database,
  month: string,
  categoryId: string,
  assigned: number,
  now: string,
): void {
  db.prepare(
    `INSERT INTO budget_envelopes (month, category_id, assigned, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(month, category_id) DO UPDATE SET
       assigned = excluded.assigned,
       updated_at = excluded.updated_at`,
  ).run(month, categoryId, assigned, now);
}

function adjustEnvelopeAssignedRow(
  db: Database,
  month: string,
  categoryId: string,
  delta: number,
  now: string,
): void {
  const existing = db
    .prepare('SELECT assigned FROM budget_envelopes WHERE month = ? AND category_id = ?')
    .get(month, categoryId) as { assigned: number } | undefined;

  const nextAssigned = assertSafeRupiah((existing?.assigned ?? 0) + delta);
  upsertEnvelopeAssignedRow(db, month, categoryId, nextAssigned, now);
}

export interface BudgetSummaryWithLiquid {
  readonly summary: BudgetSummary;
  readonly liquidOnBudgetAssets: number;
}

/**
 * Computes the complete YNAB zero-based budget state alongside liquid on-budget asset cash
 * in a single covering-index pass over transactions.
 */
export function computeBudgetSummaryWithLiquid(
  db: Database,
  month: string,
): BudgetSummaryWithLiquid {
  const targetMonth = assertValidMonth(month);
  const { endDate } = monthBounds(targetMonth);
  const transferExpenseEnabled = isTransferExpenseEnabled(db);

  const onBudgetRows = db
    .prepare(
      `SELECT a.id, a.initial_balance, a.initial_balance_date, g.kind
       FROM accounts a
       JOIN account_groups g ON g.id = a.group_id
       WHERE a.is_on_budget = 1`,
    )
    .all() as Array<{
    id: string;
    initial_balance: number;
    initial_balance_date: string | null;
    kind: 'asset' | 'liability';
  }>;
  const onBudgetAccountIds = new Set<string>();
  const liquidAssetAccountIds = new Set<string>();
  let initialOnBudgetCash = 0;
  let initialLiquidAssets = 0;
  for (const row of onBudgetRows) {
    onBudgetAccountIds.add(row.id);
    const effectiveInit =
      row.initial_balance_date === null || row.initial_balance_date <= endDate
        ? row.initial_balance
        : 0;
    initialOnBudgetCash = assertSafeRupiah(initialOnBudgetCash + effectiveInit);
    if (row.kind === 'asset') {
      liquidAssetAccountIds.add(row.id);
      initialLiquidAssets = assertSafeRupiah(initialLiquidAssets + effectiveInit);
    }
  }

  const allCategories = db
    .prepare(
      `SELECT id, parent_id, type, name, icon, is_archived, sort_order
       FROM categories
       ORDER BY sort_order ASC, name ASC`,
    )
    .all() as CategoryRow[];

  const categoryInfo = new Map<string, { topId: string; type: 'income' | 'expense' }>();
  const topCategoryOf = new Map<string, string>();
  const topExpenseCategories: CategoryRow[] = [];
  for (const cat of allCategories) {
    const topId = cat.parent_id ?? cat.id;
    categoryInfo.set(cat.id, { topId, type: cat.type });
    if (cat.type === 'expense') {
      topCategoryOf.set(cat.id, topId);
      if (cat.parent_id === null) {
        topExpenseCategories.push(cat);
      }
    }
  }

  const assignedByMonth = new Map<string, Map<string, number>>();
  const activeMonthsSet = new Set<string>();
  let totalAssignedThrough = 0;

  const envelopeRows = db
    .prepare('SELECT month, category_id, assigned FROM budget_envelopes WHERE month <= ?')
    .all(targetMonth) as EnvelopeRow[];

  for (const row of envelopeRows) {
    const topId = topCategoryOf.get(row.category_id) ?? row.category_id;
    activeMonthsSet.add(row.month);
    addToNestedMap(assignedByMonth, row.month, topId, row.assigned);
    totalAssignedThrough = assertSafeRupiah(totalAssignedThrough + row.assigned);
  }

  const activityByMonth = new Map<string, Map<string, number>>();
  let totalInflowsThrough = 0;
  let totalUncategorizedOutflowsThrough = 0;
  let cashDelta = 0;
  let liquidAssetDelta = 0;

  // Streaming scan over idx_transactions_split_parent_tx_date (no temp B-tree, no table lookup).
  const groupedStmt = db.prepare(
    `SELECT
      tx_date,
      type,
      account_id,
      to_account_id,
      category_id,
      SUM(amount),
      SUM(fee_amount)
    FROM transactions
    WHERE is_split_parent = 0 AND tx_date <= ?
    GROUP BY tx_date, type, account_id, to_account_id, category_id`,
  );
  groupedStmt.setReturnArrays(true);
  const groupedTxRows = groupedStmt.all(endDate) as unknown as GroupedTxArrayRow[];

  for (const row of groupedTxRows) {
    const [txDate, txType, accountId, toAccountId, categoryId, totalAmount, totalFee] = row;
    const txMonth = txDate.slice(0, 7);
    activeMonthsSet.add(txMonth);
    const srcOnBudget = onBudgetAccountIds.has(accountId);
    const dstOnBudget = toAccountId !== null && onBudgetAccountIds.has(toAccountId);
    const srcLiquid = liquidAssetAccountIds.has(accountId);
    const dstLiquid = toAccountId !== null && liquidAssetAccountIds.has(toAccountId);
    if (txType === 'income' && srcLiquid) {
      liquidAssetDelta = assertSafeRupiah(liquidAssetDelta + totalAmount);
    } else if (txType === 'expense' && srcLiquid) {
      liquidAssetDelta = assertSafeRupiah(liquidAssetDelta - totalAmount);
    } else if (txType === 'transfer') {
      if (srcLiquid) {
        liquidAssetDelta = assertSafeRupiah(liquidAssetDelta - totalAmount - totalFee);
      }
      if (dstLiquid) {
        liquidAssetDelta = assertSafeRupiah(liquidAssetDelta + totalAmount);
      }
    }
    const cat = categoryId !== null ? categoryInfo.get(categoryId) : undefined;
    const topCategoryId = cat?.topId ?? null;
    const categoryType = cat?.type ?? null;

    if (txType === 'income' && srcOnBudget) {
      cashDelta = assertSafeRupiah(cashDelta + totalAmount);
      if (categoryType === 'expense' && topCategoryId !== null) {
        addToNestedMap(activityByMonth, txMonth, topCategoryId, totalAmount);
      } else {
        totalInflowsThrough = assertSafeRupiah(totalInflowsThrough + totalAmount);
      }
      continue;
    }

    if (txType === 'expense' && srcOnBudget) {
      cashDelta = assertSafeRupiah(cashDelta - totalAmount);
      if (categoryType === 'expense' && topCategoryId !== null) {
        addToNestedMap(activityByMonth, txMonth, topCategoryId, -totalAmount);
      } else {
        totalUncategorizedOutflowsThrough = assertSafeRupiah(
          totalUncategorizedOutflowsThrough + totalAmount,
        );
      }
      continue;
    }

    if (txType === 'transfer') {
      const physicalKind = classifyTransferPhysical(srcOnBudget, dstOnBudget);
      const reportKind = classifyTransfer(srcOnBudget, dstOnBudget, transferExpenseEnabled);

      if (physicalKind === 'internal') {
        cashDelta = assertSafeRupiah(cashDelta - totalFee);
        if (totalFee > 0) {
          addToNestedMap(
            activityByMonth,
            txMonth,
            SYSTEM_TRANSFER_FEE_CATEGORY_ID,
            -totalFee,
          );
        }
      } else if (physicalKind === 'outflow') {
        cashDelta = assertSafeRupiah(cashDelta - totalAmount - totalFee);
        if (reportKind === 'outflow' && categoryType === 'expense' && topCategoryId !== null) {
          addToNestedMap(activityByMonth, txMonth, topCategoryId, -totalAmount);
        } else {
          totalUncategorizedOutflowsThrough = assertSafeRupiah(
            totalUncategorizedOutflowsThrough + totalAmount,
          );
        }
        if (totalFee > 0) {
          addToNestedMap(
            activityByMonth,
            txMonth,
            SYSTEM_TRANSFER_FEE_CATEGORY_ID,
            -totalFee,
          );
        }
      } else if (physicalKind === 'inflow') {
        cashDelta = assertSafeRupiah(cashDelta + totalAmount);
        totalInflowsThrough = assertSafeRupiah(totalInflowsThrough + totalAmount);
      }
    }
  }

  const onBudgetCash = assertSafeRupiah(initialOnBudgetCash + cashDelta);

  const sortedActiveMonths = Array.from(activeMonthsSet).sort();
  const carryAvailable = new Map<string, number>();
  const targetCategoryIds = new Set<string>(topExpenseCategories.map((c) => c.id));
  for (const monthMap of assignedByMonth.values()) {
    for (const id of monthMap.keys()) {
      targetCategoryIds.add(id);
    }
  }
  for (const monthMap of activityByMonth.values()) {
    for (const id of monthMap.keys()) {
      targetCategoryIds.add(id);
    }
  }

  let priorMonthsOverspending = 0;

  for (const activeMonth of sortedActiveMonths) {
    if (activeMonth >= targetMonth) {
      break;
    }
    const monthAssigned = assignedByMonth.get(activeMonth);
    const monthActivity = activityByMonth.get(activeMonth);

    for (const categoryId of targetCategoryIds) {
      const prevRollover = carryAvailable.get(categoryId) ?? 0;
      const assigned = monthAssigned?.get(categoryId) ?? 0;
      const activity = monthActivity?.get(categoryId) ?? 0;
      const available = assertSafeRupiah(prevRollover + assigned + activity);

      if (available < 0) {
        priorMonthsOverspending = assertSafeRupiah(priorMonthsOverspending + Math.abs(available));
        carryAvailable.set(categoryId, 0);
      } else {
        carryAvailable.set(categoryId, available);
      }
    }
  }

  const targetRows = db
    .prepare(
      `SELECT category_id, month_key, target_amount, updated_at
       FROM category_budget_targets
       WHERE month_key = 'DEFAULT' OR month_key = ?`,
    )
    .all(targetMonth) as TargetRow[];

  const defaultTargets = new Map<string, number>();
  const monthTargets = new Map<string, number>();
  for (const row of targetRows) {
    if (row.month_key === targetMonth) {
      monthTargets.set(row.category_id, row.target_amount);
    } else {
      defaultTargets.set(row.category_id, row.target_amount);
    }
  }

  const currentAssignedMap = assignedByMonth.get(targetMonth);
  const currentActivityMap = activityByMonth.get(targetMonth);

  const envelopes: BudgetEnvelopeItem[] = [];
  let totalAssigned = 0;
  let totalActivity = 0;
  let totalAvailable = 0;
  let totalOverspending = 0;

  for (const cat of topExpenseCategories) {
    const rollover = carryAvailable.get(cat.id) ?? 0;
    const assigned = currentAssignedMap?.get(cat.id) ?? 0;
    const activity = currentActivityMap?.get(cat.id) ?? 0;
    const available = assertSafeRupiah(rollover + assigned + activity);
    const target = monthTargets.get(cat.id) ?? defaultTargets.get(cat.id) ?? null;

    const isArchived = cat.is_archived === 1;
    if (
      isArchived &&
      rollover === 0 &&
      assigned === 0 &&
      activity === 0 &&
      available === 0 &&
      target === null
    ) {
      continue;
    }

    totalAssigned = assertSafeRupiah(totalAssigned + assigned);
    totalActivity = assertSafeRupiah(totalActivity + activity);
    totalAvailable = assertSafeRupiah(totalAvailable + available);
    if (available < 0) {
      totalOverspending = assertSafeRupiah(totalOverspending + Math.abs(available));
    }

    envelopes.push({
      categoryId: cat.id,
      name: cat.name,
      icon: cat.icon,
      sortOrder: cat.sort_order,
      isArchived,
      rollover,
      assigned,
      activity,
      available,
      target,
    });
  }

  const readyToAssign = assertSafeRupiah(
    initialOnBudgetCash +
      totalInflowsThrough -
      totalAssignedThrough -
      totalUncategorizedOutflowsThrough -
      priorMonthsOverspending,
  );

  const liquidOnBudgetAssets = Math.max(0, assertSafeRupiah(initialLiquidAssets + liquidAssetDelta));

  return {
    summary: {
      month: targetMonth,
      onBudgetCash,
      readyToAssign,
      totalAssigned,
      totalActivity,
      totalAvailable,
      totalOverspending,
      priorMonthsOverspending,
      envelopes,
    },
    liquidOnBudgetAssets,
  };
}

/**
 * Computes the complete YNAB zero-based budget state for a target YYYY-MM month,
 * enforcing split-leaf aggregation, Transfer-Expense rules, positive rollover,
 * and prior-month overspending absorption.
 */
export function computeBudgetSummary(db: Database, month: string): BudgetSummary {
  return computeBudgetSummaryWithLiquid(db, month).summary;
}

/**
 * Sets the assigned amount for a top-level expense envelope in the given YYYY-MM month.
 */
export function setEnvelopeAssigned(
  db: Database,
  month: string,
  categoryId: string,
  assigned: number,
): BudgetSummary {
  const targetMonth = assertValidMonth(month);
  const parsed = setEnvelopeAssignedSchema.safeParse({ assigned });
  if (!parsed.success) {
    throw new DomainError('INVALID_ASSIGNED_AMOUNT', 400, formatValidationError(parsed.error), {
      assigned,
    });
  }

  const now = jakartaNowIso();
  withImmediateTx(db, (txDb) => {
    assertTopLevelExpenseCategory(txDb, categoryId);
    upsertEnvelopeAssignedRow(txDb, targetMonth, categoryId, parsed.data.assigned, now);
  });

  return computeBudgetSummary(db, targetMonth);
}

/**
 * Atomically moves funds between two envelopes or between an envelope and READY_TO_ASSIGN.
 */
export function moveMoney(db: Database, month: string, input: MoveMoneyInput): BudgetSummary {
  const targetMonth = assertValidMonth(month);
  const parsed = moveMoneySchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError('INVALID_MOVE_MONEY', 400, formatValidationError(parsed.error), {
      input,
    });
  }

  const { fromCategoryId, toCategoryId, amount } = parsed.data;
  const now = jakartaNowIso();

  return withImmediateTx(db, (txDb) => {
    if (fromCategoryId !== 'READY_TO_ASSIGN') {
      assertTopLevelExpenseCategory(txDb, fromCategoryId);
    }
    if (toCategoryId !== 'READY_TO_ASSIGN') {
      assertTopLevelExpenseCategory(txDb, toCategoryId);
    }

    const before = computeBudgetSummary(txDb, targetMonth);

    if (fromCategoryId === 'READY_TO_ASSIGN') {
      if (before.readyToAssign < amount) {
        throw new DomainError(
          'INSUFFICIENT_READY_TO_ASSIGN',
          400,
          'Insufficient Ready to Assign balance for move',
          { available: before.readyToAssign, requested: amount },
        );
      }
    } else {
      const sourceEnvelope = before.envelopes.find((e) => e.categoryId === fromCategoryId);
      const sourceAvailable = sourceEnvelope?.available ?? 0;
      if (sourceAvailable < amount) {
        throw new DomainError(
          'INSUFFICIENT_ENVELOPE_FUNDS',
          400,
          'Insufficient available funds in source category envelope',
          { categoryId: fromCategoryId, available: sourceAvailable, requested: amount },
        );
      }
    }

    if (fromCategoryId !== 'READY_TO_ASSIGN') {
      adjustEnvelopeAssignedRow(txDb, targetMonth, fromCategoryId, -amount, now);
    }
    if (toCategoryId !== 'READY_TO_ASSIGN') {
      adjustEnvelopeAssignedRow(txDb, targetMonth, toCategoryId, amount, now);
    }

    return computeBudgetSummary(txDb, targetMonth);
  });
}

/**
 * Lists all configured category budget targets (DEFAULT and YYYY-MM overrides).
 */
export function listBudgetTargets(db: Database): BudgetTargetRecord[] {
  const rows = db
    .prepare(
      `SELECT category_id, month_key, target_amount, updated_at
       FROM category_budget_targets
       ORDER BY category_id ASC, month_key ASC`,
    )
    .all() as TargetRow[];

  return rows.map((row) => ({
    categoryId: row.category_id,
    monthKey: row.month_key,
    targetAmount: row.target_amount,
    updatedAt: row.updated_at,
  }));
}

/**
 * Returns the default and monthly override targets for a single top-level expense category.
 */
export function getCategoryBudgetTargets(
  db: Database,
  categoryId: string,
): CategoryBudgetTargetSummary {
  const category = assertTopLevelExpenseCategory(db, categoryId);
  const rows = db
    .prepare(
      `SELECT category_id, month_key, target_amount, updated_at
       FROM category_budget_targets
       WHERE category_id = ?
       ORDER BY month_key ASC`,
    )
    .all(category.id) as TargetRow[];

  let defaultAmount: number | null = null;
  const overrides: Record<string, number> = {};

  for (const row of rows) {
    if (row.month_key === 'DEFAULT') {
      defaultAmount = row.target_amount;
    } else {
      overrides[row.month_key] = row.target_amount;
    }
  }

  return {
    categoryId: category.id,
    categoryName: category.name,
    defaultAmount,
    overrides,
  };
}

/**
 * Creates or updates a DEFAULT or YYYY-MM target amount for a top-level expense category.
 */
export function upsertBudgetTarget(
  db: Database,
  categoryId: string,
  input: BudgetTargetInput,
): BudgetTargetRecord {
  const parsed = budgetTargetInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new DomainError('INVALID_BUDGET_TARGET', 400, formatValidationError(parsed.error), {
      input,
    });
  }

  const now = jakartaNowIso();
  const { monthKey, targetAmount } = parsed.data;

  withImmediateTx(db, (txDb) => {
    const category = assertTopLevelExpenseCategory(txDb, categoryId);
    txDb
      .prepare(
        `INSERT INTO category_budget_targets (category_id, month_key, target_amount, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(category_id, month_key) DO UPDATE SET
           target_amount = excluded.target_amount,
           updated_at = excluded.updated_at`,
      )
      .run(category.id, monthKey, targetAmount, now);
  });

  return {
    categoryId,
    monthKey,
    targetAmount,
    updatedAt: now,
  };
}

/**
 * Deletes a DEFAULT or YYYY-MM budget target entry for a category.
 */
export function deleteBudgetTarget(db: Database, categoryId: string, monthKey: string): void {
  const catParsed = uuidSchema.safeParse(categoryId);
  if (!catParsed.success) {
    throw new DomainError('INVALID_CATEGORY_ID', 400, formatValidationError(catParsed.error), {
      categoryId,
    });
  }

  const keyValid = monthKey === 'DEFAULT' || jakartaMonthSchema.safeParse(monthKey).success;
  if (!keyValid) {
    throw new DomainError('INVALID_TARGET_MONTH_KEY', 400, `Invalid target monthKey: ${monthKey}`, {
      monthKey,
    });
  }

  withImmediateTx(db, (txDb) => {
    const result = txDb
      .prepare('DELETE FROM category_budget_targets WHERE category_id = ? AND month_key = ?')
      .run(catParsed.data, monthKey);
    if (result.changes === 0) {
      throw new DomainError(
        'BUDGET_TARGET_NOT_FOUND',
        404,
        `Budget target not found for category ${categoryId} and monthKey ${monthKey}`,
        { categoryId, monthKey },
      );
    }
  });
}

/**
 * Class wrapper around the YNAB zero-based budget engine and budget target operations.
 */
export class BudgetService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  getBudgetSummary(month: string): BudgetSummary {
    return computeBudgetSummary(this.db, month);
  }

  getBudgetSummaryWithLiquid(month: string): BudgetSummaryWithLiquid {
    return computeBudgetSummaryWithLiquid(this.db, month);
  }

  setEnvelopeAssigned(month: string, categoryId: string, assigned: number): BudgetSummary {
    return setEnvelopeAssigned(this.db, month, categoryId, assigned);
  }

  moveMoney(month: string, input: MoveMoneyInput): BudgetSummary {
    return moveMoney(this.db, month, input);
  }

  listTargets(): BudgetTargetRecord[] {
    return listBudgetTargets(this.db);
  }

  getCategoryTargets(categoryId: string): CategoryBudgetTargetSummary {
    return getCategoryBudgetTargets(this.db, categoryId);
  }

  upsertTarget(categoryId: string, input: BudgetTargetInput): BudgetTargetRecord {
    return upsertBudgetTarget(this.db, categoryId, input);
  }

  deleteTarget(categoryId: string, monthKey: string): void {
    deleteBudgetTarget(this.db, categoryId, monthKey);
  }
}
