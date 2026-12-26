import {
  addDays,
  addMonths,
  assertSafeRupiah,
  filterSummaryQuerySchema,
  formatValidationError,
  jakartaDate,
  jakartaMonth,
  jakartaMonthSchema,
  monthBounds,
  parseDateParts,
  statsQuerySchema,
  uuidSchema,
  type AccountGroupKind,
  type CategoryType,
  type FilterSummaryQueryInput,
  type StatsQueryInput,
  type TransactionType,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import { SYSTEM_TRANSFER_FEE_CATEGORY_ID } from '../db/seed.js';
import { DomainError } from './budget.js';
import { isTransferExpenseEnabled } from './settings.js';
import { classifyTransfer } from './transactions.js';

export { DomainError };

const UNCATEGORIZED_KEY = '__UNCATEGORIZED__';

export interface StatsSubcategoryRow {
  readonly categoryId: string;
  readonly name: string;
  readonly icon: string;
  readonly amount: number;
  readonly percentage: number;
  readonly transactionCount: number;
}

export interface StatsCategoryRow {
  readonly categoryId: string | null;
  readonly name: string;
  readonly icon: string;
  readonly amount: number;
  readonly percentage: number;
  readonly transactionCount: number;
  readonly subcategories: readonly StatsSubcategoryRow[];
}

export interface StatsResult {
  readonly mode: StatsQueryInput['mode'];
  readonly type: CategoryType;
  readonly from: string;
  readonly to: string;
  readonly totalAmount: number;
  readonly totalIncome: number;
  readonly totalExpense: number;
  readonly categories: readonly StatsCategoryRow[];
}

export interface CategoryDrillDownOptions {
  readonly anchorMonth?: string;
  readonly subcategoryId?: string;
}

export interface DrillDownMonthPoint {
  readonly month: string;
  readonly amount: number;
  readonly transactionCount: number;
}

export interface DrillDownTxItem {
  readonly id: string;
  readonly parentTxId: string | null;
  readonly type: TransactionType;
  readonly txDate: string;
  readonly occurredAt: string;
  readonly accountId: string;
  readonly accountName: string;
  readonly toAccountId: string | null;
  readonly toAccountName: string | null;
  readonly categoryId: string | null;
  readonly categoryName: string;
  readonly amount: number;
  readonly note: string;
  readonly description: string;
  readonly isTransferFee: boolean;
}

export interface DrillDownDayGroup {
  readonly txDate: string;
  readonly totalAmount: number;
  readonly items: readonly DrillDownTxItem[];
}

export interface CategoryDrillDownResult {
  readonly category: {
    readonly id: string;
    readonly parentId: string | null;
    readonly type: CategoryType;
    readonly name: string;
    readonly icon: string;
  };
  readonly anchorMonth: string;
  readonly from: string;
  readonly to: string;
  readonly totalAmount: number;
  readonly currentMonthAmount: number;
  readonly trend: readonly DrillDownMonthPoint[];
  readonly subcategories: readonly StatsSubcategoryRow[];
  readonly dailyFeed: readonly DrillDownDayGroup[];
}

export interface FilterRingCategory {
  readonly categoryId: string | null;
  readonly name: string;
  readonly icon: string;
  readonly amount: number;
  readonly percentage: number;
  readonly transactionCount: number;
}

export interface FilterAccountRow {
  readonly accountId: string;
  readonly accountName: string;
  readonly groupName: string;
  readonly kind: AccountGroupKind;
  readonly isOnBudget: boolean;
  readonly inflow: number;
  readonly outflow: number;
  readonly netChange: number;
  readonly volume: number;
  readonly percentage: number;
}

export interface FilterSummaryResult {
  readonly from: string;
  readonly to: string;
  readonly netCashflow: number;
  readonly income: {
    readonly total: number;
    readonly categories: readonly FilterRingCategory[];
  };
  readonly expenses: {
    readonly total: number;
    readonly categories: readonly FilterRingCategory[];
  };
  readonly accounts: {
    readonly totalVolume: number;
    readonly totalInflow: number;
    readonly totalOutflow: number;
    readonly items: readonly FilterAccountRow[];
  };
}

type CategoryMetaRow = {
  id: string;
  parent_id: string | null;
  type: CategoryType;
  name: string;
  icon: string;
};

type StatsLeafRow = {
  tx_type: TransactionType;
  amount: number;
  fee_amount: number;
  category_id: string | null;
  src_on_budget: number;
  dst_on_budget: number;
};

type DrillDownQueryRow = {
  id: string;
  parent_tx_id: string | null;
  type: TransactionType;
  tx_date: string;
  occurred_at: string;
  account_id: string;
  account_name: string;
  to_account_id: string | null;
  to_account_name: string | null;
  category_id: string | null;
  category_parent_id: string | null;
  category_name: string | null;
  amount: number;
  fee_amount: number;
  note: string;
  description: string;
  src_on_budget: number;
  dst_on_budget: number;
};

type AccountMetaRow = {
  id: string;
  name: string;
  group_name: string;
  kind: AccountGroupKind;
  is_on_budget: number;
  sort_order: number;
};

type AccountFlowTxRow = {
  type: TransactionType;
  account_id: string;
  to_account_id: string | null;
  amount: number;
  fee_amount: number;
};

interface CategoryAccumulator {
  categoryId: string | null;
  name: string;
  icon: string;
  amount: number;
  transactionCount: number;
  subcategories: Map<
    string,
    {
      categoryId: string;
      name: string;
      icon: string;
      amount: number;
      transactionCount: number;
    }
  >;
}

function roundPercent(part: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.round((part / total) * 1000) / 10;
}

function resolveStatsRange(query: StatsQueryInput): { from: string; to: string } {
  const anchor = query.anchorDate ?? jakartaDate();

  switch (query.mode) {
    case 'weekly': {
      const { year, month, day } = parseDateParts(anchor);
      const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
      const offsetFromMonday = (dow + 6) % 7;
      const from = addDays(anchor, -offsetFromMonday);
      return { from, to: addDays(from, 6) };
    }
    case 'monthly': {
      const { startDate, endDate } = monthBounds(anchor.slice(0, 7));
      return { from: startDate, to: endDate };
    }
    case 'annually': {
      const year = anchor.slice(0, 4);
      return { from: `${year}-01-01`, to: `${year}-12-31` };
    }
    case 'period': {
      if (query.from === undefined || query.to === undefined) {
        throw new DomainError(
          'MISSING_PERIOD_BOUNDS',
          400,
          'Period stats mode requires both from and to dates',
          { mode: query.mode },
        );
      }
      if (query.from > query.to) {
        throw new DomainError(
          'INVALID_DATE_RANGE',
          400,
          'Stats from date must be on or before to date',
          { from: query.from, to: query.to },
        );
      }
      return { from: query.from, to: query.to };
    }
  }
}

function loadCategoryMap(db: Database): Map<string, CategoryMetaRow> {
  const rows = db
    .prepare('SELECT id, parent_id, type, name, icon FROM categories')
    .all() as CategoryMetaRow[];
  const map = new Map<string, CategoryMetaRow>();
  for (const row of rows) {
    map.set(row.id, row);
  }
  return map;
}

function addDistributionEntry(
  buckets: Map<string, CategoryAccumulator>,
  categoryMap: Map<string, CategoryMetaRow>,
  categoryId: string | null,
  amount: number,
): void {
  if (amount <= 0) {
    return;
  }

  const cat = categoryId !== null ? categoryMap.get(categoryId) : undefined;
  const topCat =
    cat !== undefined && cat.parent_id !== null ? categoryMap.get(cat.parent_id) : cat;

  const topKey = topCat?.id ?? UNCATEGORIZED_KEY;
  let acc = buckets.get(topKey);
  if (acc === undefined) {
    acc = {
      categoryId: topCat?.id ?? null,
      name: topCat?.name ?? 'Uncategorized',
      icon: topCat?.icon ?? '',
      amount: 0,
      transactionCount: 0,
      subcategories: new Map(),
    };
    buckets.set(topKey, acc);
  }

  acc.amount = assertSafeRupiah(acc.amount + amount);
  acc.transactionCount += 1;

  if (cat !== undefined && cat.parent_id !== null) {
    let sub = acc.subcategories.get(cat.id);
    if (sub === undefined) {
      sub = {
        categoryId: cat.id,
        name: cat.name,
        icon: cat.icon,
        amount: 0,
        transactionCount: 0,
      };
      acc.subcategories.set(cat.id, sub);
    }
    sub.amount = assertSafeRupiah(sub.amount + amount);
    sub.transactionCount += 1;
  }
}

function finalizeDistribution(
  buckets: Map<string, CategoryAccumulator>,
  totalAmount: number,
): StatsCategoryRow[] {
  const list = Array.from(buckets.values()).sort((a, b) => b.amount - a.amount);
  return list.map((acc) => {
    const subcategories = Array.from(acc.subcategories.values())
      .sort((a, b) => b.amount - a.amount)
      .map((sub) => ({
        categoryId: sub.categoryId,
        name: sub.name,
        icon: sub.icon,
        amount: sub.amount,
        percentage: roundPercent(sub.amount, totalAmount),
        transactionCount: sub.transactionCount,
      }));

    return {
      categoryId: acc.categoryId,
      name: acc.name,
      icon: acc.icon,
      amount: acc.amount,
      percentage: roundPercent(acc.amount, totalAmount),
      transactionCount: acc.transactionCount,
      subcategories,
    };
  });
}

function aggregateWindowCashflow(
  db: Database,
  from: string,
  to: string,
): {
  totalIncome: number;
  totalExpense: number;
  incomeBuckets: Map<string, CategoryAccumulator>;
  expenseBuckets: Map<string, CategoryAccumulator>;
} {
  const categoryMap = loadCategoryMap(db);
  const transferExpenseEnabled = isTransferExpenseEnabled(db);
  const rows = db
    .prepare(
      `SELECT
        t.type AS tx_type,
        t.amount AS amount,
        t.fee_amount AS fee_amount,
        t.category_id AS category_id,
        src.is_on_budget AS src_on_budget,
        COALESCE(dst.is_on_budget, 0) AS dst_on_budget
      FROM transactions t
      JOIN accounts src ON src.id = t.account_id
      LEFT JOIN accounts dst ON dst.id = t.to_account_id
      WHERE t.is_split_parent = 0 AND t.tx_date >= ? AND t.tx_date <= ?`,
    )
    .all(from, to) as StatsLeafRow[];

  const incomeBuckets = new Map<string, CategoryAccumulator>();
  const expenseBuckets = new Map<string, CategoryAccumulator>();
  let totalIncome = 0;
  let totalExpense = 0;

  for (const row of rows) {
    if (row.tx_type === 'income') {
      totalIncome = assertSafeRupiah(totalIncome + row.amount);
      addDistributionEntry(incomeBuckets, categoryMap, row.category_id, row.amount);
      continue;
    }

    if (row.tx_type === 'expense') {
      totalExpense = assertSafeRupiah(totalExpense + row.amount);
      addDistributionEntry(expenseBuckets, categoryMap, row.category_id, row.amount);
      continue;
    }

    // 4-case Transfer-Expense matrix + fee_amount
    const kind = classifyTransfer(
      row.src_on_budget === 1,
      row.dst_on_budget === 1,
      transferExpenseEnabled,
    );
    if (kind === 'internal') {
      if (row.fee_amount > 0 && row.src_on_budget === 1) {
        totalExpense = assertSafeRupiah(totalExpense + row.fee_amount);
        addDistributionEntry(
          expenseBuckets,
          categoryMap,
          SYSTEM_TRANSFER_FEE_CATEGORY_ID,
          row.fee_amount,
        );
      }
    } else if (kind === 'outflow') {
      totalExpense = assertSafeRupiah(totalExpense + row.amount);
      addDistributionEntry(expenseBuckets, categoryMap, row.category_id, row.amount);
      if (row.fee_amount > 0) {
        totalExpense = assertSafeRupiah(totalExpense + row.fee_amount);
        addDistributionEntry(
          expenseBuckets,
          categoryMap,
          SYSTEM_TRANSFER_FEE_CATEGORY_ID,
          row.fee_amount,
        );
      }
    } else if (kind === 'inflow') {
      totalIncome = assertSafeRupiah(totalIncome + row.amount);
      addDistributionEntry(incomeBuckets, categoryMap, row.category_id, row.amount);
    }
  }

  return { totalIncome, totalExpense, incomeBuckets, expenseBuckets };
}

/**
 * Computes Weekly, Monthly, Annually, or Period category distributions on leaf transactions
 * while enforcing split-leaf separation and the 4-case Transfer-Expense matrix.
 */
export function getStats(db: Database, query: StatsQueryInput): StatsResult {
  const parsed = statsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new DomainError('INVALID_STATS_QUERY', 400, formatValidationError(parsed.error), {
      query,
    });
  }

  const { from, to } = resolveStatsRange(parsed.data);
  const { totalIncome, totalExpense, incomeBuckets, expenseBuckets } = aggregateWindowCashflow(
    db,
    from,
    to,
  );

  const isIncome = parsed.data.type === 'income';
  const totalAmount = isIncome ? totalIncome : totalExpense;
  const categories = finalizeDistribution(
    isIncome ? incomeBuckets : expenseBuckets,
    totalAmount,
  );

  return {
    mode: parsed.data.mode,
    type: parsed.data.type,
    from,
    to,
    totalAmount,
    totalIncome,
    totalExpense,
    categories,
  };
}

/**
 * Computes an 8-month Category/Subcategory Drill-Down trend, subcategory breakdown,
 * and matching reverse-chronological daily transaction feed.
 */
export function getCategoryDrillDown(
  db: Database,
  categoryId: string,
  options: CategoryDrillDownOptions = {},
): CategoryDrillDownResult {
  const catParsed = uuidSchema.safeParse(categoryId);
  if (!catParsed.success) {
    throw new DomainError('INVALID_CATEGORY_ID', 400, formatValidationError(catParsed.error), {
      categoryId,
    });
  }

  const category = db
    .prepare('SELECT id, parent_id, type, name, icon FROM categories WHERE id = ?')
    .get(catParsed.data) as CategoryMetaRow | undefined;
  if (category === undefined) {
    throw new DomainError('CATEGORY_NOT_FOUND', 404, `Category not found: ${categoryId}`, {
      categoryId,
    });
  }

  const anchorMonth = options.anchorMonth ?? jakartaMonth();
  const monthParsed = jakartaMonthSchema.safeParse(anchorMonth);
  if (!monthParsed.success) {
    throw new DomainError('INVALID_MONTH', 400, formatValidationError(monthParsed.error), {
      anchorMonth,
    });
  }

  let filterSubcategoryId: string | null = null;
  if (options.subcategoryId !== undefined) {
    const subParsed = uuidSchema.safeParse(options.subcategoryId);
    if (!subParsed.success) {
      throw new DomainError('INVALID_CATEGORY_ID', 400, formatValidationError(subParsed.error), {
        subcategoryId: options.subcategoryId,
      });
    }
    const sub = db
      .prepare('SELECT id, parent_id, type, name, icon FROM categories WHERE id = ?')
      .get(subParsed.data) as CategoryMetaRow | undefined;
    if (sub === undefined) {
      throw new DomainError(
        'CATEGORY_NOT_FOUND',
        404,
        `Subcategory not found: ${options.subcategoryId}`,
        { subcategoryId: options.subcategoryId },
      );
    }
    if (sub.parent_id !== category.id) {
      throw new DomainError(
        'INVALID_SUBCATEGORY_FILTER',
        400,
        'Subcategory does not belong to the requested parent category',
        { categoryId: category.id, subcategoryId: sub.id },
      );
    }
    filterSubcategoryId = sub.id;
  }

  const months: string[] = [];
  for (let offset = -7; offset <= 0; offset += 1) {
    months.push(addMonths(monthParsed.data, offset));
  }
  const firstMonth = months[0] ?? monthParsed.data;
  const from = monthBounds(firstMonth).startDate;
  const to = monthBounds(monthParsed.data).endDate;

  const subcategoryRows = db
    .prepare('SELECT id, parent_id, type, name, icon FROM categories WHERE parent_id = ?')
    .all(category.id) as CategoryMetaRow[];
  const subcategoryMeta = new Map<string, CategoryMetaRow>();
  for (const sub of subcategoryRows) {
    subcategoryMeta.set(sub.id, sub);
  }

  const filterCatIds =
    filterSubcategoryId !== null
      ? [filterSubcategoryId]
      : category.parent_id !== null
        ? [category.id]
        : [category.id, ...subcategoryRows.map((s) => s.id)];
  const includeTransferFeeRows =
    category.id === SYSTEM_TRANSFER_FEE_CATEGORY_ID && filterSubcategoryId === null;
  const catPlaceholders = filterCatIds.map(() => '?').join(', ');
  const categoryPredicate = includeTransferFeeRows
    ? `(t.category_id IN (${catPlaceholders}) OR (t.type = 'transfer' AND t.fee_amount > 0))`
    : `t.category_id IN (${catPlaceholders})`;

  const rows = db
    .prepare(
      `SELECT
        t.id AS id,
        t.parent_tx_id AS parent_tx_id,
        t.type AS type,
        t.tx_date AS tx_date,
        t.occurred_at AS occurred_at,
        t.account_id AS account_id,
        src.name AS account_name,
        t.to_account_id AS to_account_id,
        dst.name AS to_account_name,
        t.category_id AS category_id,
        cat.parent_id AS category_parent_id,
        cat.name AS category_name,
        t.amount AS amount,
        t.fee_amount AS fee_amount,
        t.note AS note,
        t.description AS description,
        src.is_on_budget AS src_on_budget,
        COALESCE(dst.is_on_budget, 0) AS dst_on_budget
      FROM transactions t
      JOIN accounts src ON src.id = t.account_id
      LEFT JOIN accounts dst ON dst.id = t.to_account_id
      LEFT JOIN categories cat ON cat.id = t.category_id
      WHERE t.is_split_parent = 0 AND t.tx_date >= ? AND t.tx_date <= ? AND ${categoryPredicate}
      ORDER BY t.tx_date DESC, t.occurred_at DESC, t.rowid DESC`,
    )
    .all(from, to, ...filterCatIds) as DrillDownQueryRow[];

  const trendAmounts = new Map<string, number>();
  const trendCounts = new Map<string, number>();
  for (const m of months) {
    trendAmounts.set(m, 0);
    trendCounts.set(m, 0);
  }

  const subTotals = new Map<string, { amount: number; count: number }>();
  const feedByDate = new Map<string, DrillDownTxItem[]>();
  let totalAmount = 0;
  let currentMonthAmount = 0;

  const matchesCategory = (rowCatId: string | null, rowCatParentId: string | null): boolean => {
    if (filterSubcategoryId !== null) {
      return rowCatId === filterSubcategoryId;
    }
    if (category.parent_id !== null) {
      return rowCatId === category.id;
    }
    return rowCatId === category.id || rowCatParentId === category.id;
  };

  const recordMatch = (row: DrillDownQueryRow, matchedAmount: number, isTransferFee: boolean): void => {
    const txMonth = row.tx_date.slice(0, 7);
    totalAmount = assertSafeRupiah(totalAmount + matchedAmount);
    if (txMonth === monthParsed.data) {
      currentMonthAmount = assertSafeRupiah(currentMonthAmount + matchedAmount);
    }

    trendAmounts.set(txMonth, assertSafeRupiah((trendAmounts.get(txMonth) ?? 0) + matchedAmount));
    trendCounts.set(txMonth, (trendCounts.get(txMonth) ?? 0) + 1);

    if (!isTransferFee && row.category_id !== null && subcategoryMeta.has(row.category_id)) {
      const prev = subTotals.get(row.category_id) ?? { amount: 0, count: 0 };
      subTotals.set(row.category_id, {
        amount: assertSafeRupiah(prev.amount + matchedAmount),
        count: prev.count + 1,
      });
    }

    let dayItems = feedByDate.get(row.tx_date);
    if (dayItems === undefined) {
      dayItems = [];
      feedByDate.set(row.tx_date, dayItems);
    }
    dayItems.push({
      id: row.id,
      parentTxId: row.parent_tx_id,
      type: row.type,
      txDate: row.tx_date,
      occurredAt: row.occurred_at,
      accountId: row.account_id,
      accountName: row.account_name,
      toAccountId: row.to_account_id,
      toAccountName: row.to_account_name,
      categoryId: isTransferFee ? SYSTEM_TRANSFER_FEE_CATEGORY_ID : row.category_id,
      categoryName: isTransferFee ? 'Transfer Fee' : (row.category_name ?? category.name),
      amount: matchedAmount,
      note: row.note,
      description: row.description,
      isTransferFee,
    });
  };

  const isTransferFeeCategory =
    category.id === SYSTEM_TRANSFER_FEE_CATEGORY_ID && filterSubcategoryId === null;
  const transferExpenseEnabled = isTransferExpenseEnabled(db);

  for (const row of rows) {
    if (row.type === 'income' || row.type === 'expense') {
      if (row.type === category.type && matchesCategory(row.category_id, row.category_parent_id)) {
        recordMatch(row, row.amount, false);
      }
      continue;
    }

    // Transfer rules
    const kind = classifyTransfer(
      row.src_on_budget === 1,
      row.dst_on_budget === 1,
      transferExpenseEnabled,
    );
    if (kind === 'outflow') {
      if (category.type === 'expense' && matchesCategory(row.category_id, row.category_parent_id)) {
        recordMatch(row, row.amount, false);
      }
      if (isTransferFeeCategory && row.fee_amount > 0) {
        recordMatch(row, row.fee_amount, true);
      }
    } else if (kind === 'internal') {
      if (isTransferFeeCategory && row.fee_amount > 0 && row.src_on_budget === 1) {
        recordMatch(row, row.fee_amount, true);
      }
    } else if (kind === 'inflow') {
      if (category.type === 'income' && matchesCategory(row.category_id, row.category_parent_id)) {
        recordMatch(row, row.amount, false);
      }
    }
  }

  const trend: DrillDownMonthPoint[] = months.map((m) => ({
    month: m,
    amount: trendAmounts.get(m) ?? 0,
    transactionCount: trendCounts.get(m) ?? 0,
  }));

  const subcategories: StatsSubcategoryRow[] = subcategoryRows
    .map((sub) => {
      const agg = subTotals.get(sub.id) ?? { amount: 0, count: 0 };
      return {
        categoryId: sub.id,
        name: sub.name,
        icon: sub.icon,
        amount: agg.amount,
        percentage: roundPercent(agg.amount, totalAmount),
        transactionCount: agg.count,
      };
    })
    .filter((sub) => sub.amount > 0)
    .sort((a, b) => b.amount - a.amount);

  const dailyFeed: DrillDownDayGroup[] = Array.from(feedByDate.entries()).map(([txDate, items]) => {
    const dayTotal = items.reduce((sum, item) => assertSafeRupiah(sum + item.amount), 0);
    return {
      txDate,
      totalAmount: dayTotal,
      items,
    };
  });

  return {
    category: {
      id: category.id,
      parentId: category.parent_id,
      type: category.type,
      name: category.name,
      icon: category.icon,
    },
    anchorMonth: monthParsed.data,
    from,
    to,
    totalAmount,
    currentMonthAmount,
    trend,
    subcategories,
    dailyFeed,
  };
}

/**
 * Produces Filter ring gauge totals and category/account breakdowns for INCOME, EXPENSES, and ACCOUNT tabs.
 */
export function getFilterSummary(
  db: Database,
  query: FilterSummaryQueryInput,
): FilterSummaryResult {
  const parsed = filterSummaryQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new DomainError('INVALID_FILTER_QUERY', 400, formatValidationError(parsed.error), {
      query,
    });
  }

  const { from, to } = parsed.data;
  if (from > to) {
    throw new DomainError('INVALID_DATE_RANGE', 400, 'Filter from date must be on or before to date', {
      from,
      to,
    });
  }

  const { totalIncome, totalExpense, incomeBuckets, expenseBuckets } = aggregateWindowCashflow(
    db,
    from,
    to,
  );

  const incomeCategories: FilterRingCategory[] = finalizeDistribution(
    incomeBuckets,
    totalIncome,
  ).map((c) => ({
    categoryId: c.categoryId,
    name: c.name,
    icon: c.icon,
    amount: c.amount,
    percentage: c.percentage,
    transactionCount: c.transactionCount,
  }));

  const expenseCategories: FilterRingCategory[] = finalizeDistribution(
    expenseBuckets,
    totalExpense,
  ).map((c) => ({
    categoryId: c.categoryId,
    name: c.name,
    icon: c.icon,
    amount: c.amount,
    percentage: c.percentage,
    transactionCount: c.transactionCount,
  }));

  const accountMetas = db
    .prepare(
      `SELECT
        a.id AS id,
        a.name AS name,
        g.name AS group_name,
        g.kind AS kind,
        a.is_on_budget AS is_on_budget,
        a.sort_order AS sort_order
      FROM accounts a
      JOIN account_groups g ON g.id = a.group_id
      ORDER BY a.sort_order ASC, a.name ASC`,
    )
    .all() as AccountMetaRow[];

  const accountFlowMap = new Map<string, { inflow: number; outflow: number }>();
  for (const acc of accountMetas) {
    accountFlowMap.set(acc.id, { inflow: 0, outflow: 0 });
  }

  const accountTxRows = db
    .prepare(
      `SELECT type, account_id, to_account_id, amount, fee_amount
       FROM transactions
       WHERE parent_tx_id IS NULL AND tx_date >= ? AND tx_date <= ?`,
    )
    .all(from, to) as AccountFlowTxRow[];

  for (const row of accountTxRows) {
    const srcFlow = accountFlowMap.get(row.account_id);
    if (row.type === 'income') {
      if (srcFlow !== undefined) {
        srcFlow.inflow = assertSafeRupiah(srcFlow.inflow + row.amount);
      }
    } else if (row.type === 'expense') {
      if (srcFlow !== undefined) {
        srcFlow.outflow = assertSafeRupiah(srcFlow.outflow + row.amount);
      }
    } else {
      if (srcFlow !== undefined) {
        srcFlow.outflow = assertSafeRupiah(srcFlow.outflow + row.amount + row.fee_amount);
      }
      if (row.to_account_id !== null) {
        const dstFlow = accountFlowMap.get(row.to_account_id);
        if (dstFlow !== undefined) {
          dstFlow.inflow = assertSafeRupiah(dstFlow.inflow + row.amount);
        }
      }
    }
  }

  let totalVolume = 0;
  let totalInflow = 0;
  let totalOutflow = 0;

  const rawItems = accountMetas.map((meta) => {
    const flow = accountFlowMap.get(meta.id) ?? { inflow: 0, outflow: 0 };
    const volume = assertSafeRupiah(flow.inflow + flow.outflow);
    totalVolume = assertSafeRupiah(totalVolume + volume);
    totalInflow = assertSafeRupiah(totalInflow + flow.inflow);
    totalOutflow = assertSafeRupiah(totalOutflow + flow.outflow);
    return {
      meta,
      inflow: flow.inflow,
      outflow: flow.outflow,
      netChange: assertSafeRupiah(flow.inflow - flow.outflow),
      volume,
    };
  });

  const items: FilterAccountRow[] = rawItems
    .map((entry) => ({
      accountId: entry.meta.id,
      accountName: entry.meta.name,
      groupName: entry.meta.group_name,
      kind: entry.meta.kind,
      isOnBudget: entry.meta.is_on_budget === 1,
      inflow: entry.inflow,
      outflow: entry.outflow,
      netChange: entry.netChange,
      volume: entry.volume,
      percentage: roundPercent(entry.volume, totalVolume),
    }))
    .sort((a, b) => b.volume - a.volume);

  return {
    from,
    to,
    netCashflow: assertSafeRupiah(totalIncome - totalExpense),
    income: {
      total: totalIncome,
      categories: incomeCategories,
    },
    expenses: {
      total: totalExpense,
      categories: expenseCategories,
    },
    accounts: {
      totalVolume,
      totalInflow,
      totalOutflow,
      items,
    },
  };
}

/**
 * Class wrapper around Stats distributions, Category Drill-Down, and Filter ring-gauge summaries.
 */
export class StatsService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  getStats(query: StatsQueryInput): StatsResult {
    return getStats(this.db, query);
  }

  getCategoryDrillDown(
    categoryId: string,
    options?: CategoryDrillDownOptions,
  ): CategoryDrillDownResult {
    return getCategoryDrillDown(this.db, categoryId, options);
  }

  getFilterSummary(query: FilterSummaryQueryInput): FilterSummaryResult {
    return getFilterSummary(this.db, query);
  }
}
