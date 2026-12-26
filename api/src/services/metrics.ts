import {
  addMonths,
  assertSafeRupiah,
  formatValidationError,
  jakartaDate,
  jakartaDateSchema,
  jakartaMonth,
  jakartaMonthSchema,
  monthBounds,
  parseDateParts,
  remainingDaysInMonth,
  runwayBurnModeSchema,
  type RunwayBurnMode,
} from '@granary/shared';
import type { Database } from 'node:sqlite';
import { computeBudgetSummary, DomainError } from './budget.js';

export { DomainError };

export interface DailyAllowanceDetail {
  readonly month: string;
  readonly totalAvailable: number;
  readonly remainingDays: number;
  readonly dailyAllowance: number;
}

export interface FinancialRunwayResult {
  readonly mode: RunwayBurnMode;
  readonly month: string;
  readonly liquidCash: number;
  readonly burnRate: number;
  readonly runwayMonths: number | null;
  readonly runwayDays: number | null;
}

type ChronologicalTxArrayRow = [
  tx_date: string,
  type: 'income' | 'expense' | 'transfer',
  amount: number,
  fee_amount: number,
  account_id: string,
  to_account_id: string | null,
];

type DailyFlowArrayRow = [
  tx_date: string,
  type: 'income' | 'expense' | 'transfer',
  account_id: string,
  to_account_id: string | null,
  total_amount: number,
  total_fee: number,
];

type MonthlyOutflowAggRow = {
  tx_month: string;
  type: 'income' | 'expense' | 'transfer';
  account_id: string;
  to_account_id: string | null;
  total_amount: number;
  total_fee: number;
};

type EnvelopeAssignedRow = {
  category_id: string;
  assigned: number;
};

type TargetRow = {
  category_id: string;
  month_key: string;
  target_amount: number;
};

function resolveValidatedDate(asOfDate?: string): string {
  if (asOfDate === undefined) {
    return jakartaDate();
  }
  const parsed = jakartaDateSchema.safeParse(asOfDate);
  if (!parsed.success) {
    throw new DomainError('INVALID_DATE', 400, formatValidationError(parsed.error), {
      asOfDate,
    });
  }
  return parsed.data;
}

function resolveValidatedMonth(month: string | undefined, nowInput: Date | string | number): string {
  if (month === undefined) {
    return jakartaMonth(nowInput);
  }
  const parsed = jakartaMonthSchema.safeParse(month);
  if (!parsed.success) {
    throw new DomainError('INVALID_MONTH', 400, formatValidationError(parsed.error), {
      month,
    });
  }
  return parsed.data;
}

function resolveRunwayMode(db: Database, mode?: RunwayBurnMode): RunwayBurnMode {
  if (mode !== undefined) {
    const parsed = runwayBurnModeSchema.safeParse(mode);
    if (!parsed.success) {
      throw new DomainError('INVALID_RUNWAY_MODE', 400, formatValidationError(parsed.error), {
        mode,
      });
    }
    return parsed.data;
  }

  const setting = db
    .prepare("SELECT value FROM app_settings WHERE key = 'runway_burn_mode'")
    .get() as { value: string } | undefined;

  if (setting !== undefined) {
    const parsed = runwayBurnModeSchema.safeParse(setting.value);
    if (parsed.success) {
      return parsed.data;
    }
  }

  return 'avg_3m';
}

function toUtcEpochDay(dateStr: string, cache: Map<string, number>): number {
  const cached = cache.get(dateStr);
  if (cached !== undefined) {
    return cached;
  }
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  const epochDay = Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
  cache.set(dateStr, epochDay);
  return epochDay;
}

function consumeFromBuckets(
  buckets: Array<{ epochDay: number; remaining: number }>,
  state: { head: number },
  rowDay: number,
  outflow: number,
): number | null {
  let remainingToConsume = outflow;
  let weightedAgeSum = 0;
  let consumed = 0;

  while (remainingToConsume > 0 && state.head < buckets.length) {
    const bucket = buckets[state.head];
    if (bucket === undefined) {
      break;
    }
    const take = Math.min(remainingToConsume, bucket.remaining);
    const ageDays = Math.max(0, rowDay - bucket.epochDay);
    weightedAgeSum += take * ageDays;
    consumed += take;
    bucket.remaining -= take;
    remainingToConsume -= take;
    if (bucket.remaining === 0) {
      state.head += 1;
    }
  }

  return consumed > 0 ? weightedAgeSum / consumed : null;
}

/**
 * Computes FIFO Age of Money in days by consuming chronological on-budget inflow buckets
 * with on-budget outflows up to asOfDate, averaging the last 10 outflows (or all if < 10).
 */
export function computeAgeOfMoney(db: Database, asOfDate?: string): number | null {
  const cutoffDate = resolveValidatedDate(asOfDate);
  const onBudgetRows = db
    .prepare('SELECT id, initial_balance, initial_balance_date FROM accounts WHERE is_on_budget = 1')
    .all() as Array<{ id: string; initial_balance: number; initial_balance_date: string | null }>;
  if (onBudgetRows.length === 0) {
    return null;
  }
  const onBudgetIds = new Set<string>(onBudgetRows.map((r) => r.id));

  // Scan tail in reverse via idx_transactions_tx_date_occurred_at to locate the earliest date
  // among the last 10 on-budget outflows. Earlier days can be streamed via covering index.
  const tailScanStmt = db.prepare(
    `SELECT tx_date, type, amount, fee_amount, account_id, to_account_id
     FROM transactions
     WHERE tx_date <= ? AND is_split_parent = 0
     ORDER BY tx_date DESC, occurred_at DESC
     LIMIT 500`,
  );
  tailScanStmt.setReturnArrays(true);
  const tailProbe = tailScanStmt.all(cutoffDate) as unknown as ChronologicalTxArrayRow[];

  let tailOutflowCount = 0;
  let tailStartDate: string | null = null;
  for (const row of tailProbe) {
    const [, type, amount, feeAmount, accountId, toAccountId] = row;
    const srcOnBudget = onBudgetIds.has(accountId);
    const dstOnBudget = toAccountId !== null && onBudgetIds.has(toAccountId);
    let outflow = 0;
    if (type === 'expense' && srcOnBudget) {
      outflow = amount;
    } else if (type === 'transfer' && srcOnBudget) {
      outflow = dstOnBudget ? feeAmount : amount + feeAmount;
    }
    if (outflow > 0) {
      tailOutflowCount += 1;
      if (tailOutflowCount === 10) {
        tailStartDate = row[0];
        break;
      }
    }
  }

  const dayCache = new Map<string, number>();
  const buckets: Array<{ epochDay: number; remaining: number }> = [];
  const state = { head: 0 };
  const lastTenAges: number[] = [];
  let writeIdx = 0;
  let totalOutflows = 0;

  // Prepare chronological opening-balance FIFO buckets for positive on-budget Equity balances
  const datedOpeningBuckets: Array<{ epochDay: number; remaining: number }> = [];
  let undatedOpeningTotal = 0;
  for (const acc of onBudgetRows) {
    if (acc.initial_balance <= 0) {
      continue;
    }
    if (acc.initial_balance_date === null) {
      undatedOpeningTotal = assertSafeRupiah(undatedOpeningTotal + acc.initial_balance);
    } else if (acc.initial_balance_date <= cutoffDate) {
      datedOpeningBuckets.push({
        epochDay: toUtcEpochDay(acc.initial_balance_date, dayCache),
        remaining: acc.initial_balance,
      });
    }
  }
  datedOpeningBuckets.sort((a, b) => a.epochDay - b.epochDay);
  let openingIdx = 0;
  let undatedSeeded = undatedOpeningTotal === 0;
  const seedOpeningUpTo = (epochDay: number): void => {
    while (openingIdx < datedOpeningBuckets.length) {
      const next = datedOpeningBuckets[openingIdx];
      if (next === undefined || next.epochDay > epochDay) {
        break;
      }
      buckets.push({ epochDay: next.epochDay, remaining: next.remaining });
      openingIdx += 1;
    }
    if (!undatedSeeded) {
      buckets.push({ epochDay, remaining: undatedOpeningTotal });
      undatedSeeded = true;
    }
  };

  if (tailStartDate !== null) {
    // Stream all days strictly before tailStartDate via covering index (no temp B-tree).
    const prefixStmt = db.prepare(
      `SELECT tx_date, type, account_id, to_account_id, SUM(amount), SUM(fee_amount)
       FROM transactions
       WHERE is_split_parent = 0 AND tx_date < ?
       GROUP BY tx_date, type, account_id, to_account_id
       ORDER BY tx_date ASC`,
    );
    prefixStmt.setReturnArrays(true);
    const prefixRows = prefixStmt.all(tailStartDate) as unknown as DailyFlowArrayRow[];

    let currentDay = '';
    let dayOutflow = 0;
    const flushDay = (): void => {
      if (dayOutflow > 0 && currentDay.length > 0) {
        const dayEpoch = toUtcEpochDay(currentDay, dayCache);
        seedOpeningUpTo(dayEpoch);
        const age = consumeFromBuckets(buckets, state, dayEpoch, dayOutflow);
        if (age !== null) {
          lastTenAges[writeIdx] = age;
          writeIdx = (writeIdx + 1) % 10;
          totalOutflows += 1;
        }
        dayOutflow = 0;
      }
    };

    for (const row of prefixRows) {
      const [txDate, type, accountId, toAccountId, totalAmount, totalFee] = row;
      if (txDate !== currentDay) {
        flushDay();
        currentDay = txDate;
      }
      const rowDay = toUtcEpochDay(txDate, dayCache);
      seedOpeningUpTo(rowDay);
      const srcOnBudget = onBudgetIds.has(accountId);
      const dstOnBudget = toAccountId !== null && onBudgetIds.has(toAccountId);
      if (type === 'income' && srcOnBudget && totalAmount > 0) {
        buckets.push({ epochDay: rowDay, remaining: totalAmount });
      } else if (type === 'transfer' && !srcOnBudget && dstOnBudget && totalAmount > 0) {
        buckets.push({ epochDay: rowDay, remaining: totalAmount });
      }
      if (type === 'expense' && srcOnBudget) {
        dayOutflow += totalAmount;
      } else if (type === 'transfer' && srcOnBudget) {
        dayOutflow += dstOnBudget ? totalFee : totalAmount + totalFee;
      }
    }
    flushDay();
  }

  const tailExactStmt = db.prepare(
    tailStartDate !== null
      ? `SELECT tx_date, type, amount, fee_amount, account_id, to_account_id
         FROM transactions
         WHERE tx_date >= ? AND tx_date <= ? AND is_split_parent = 0
         ORDER BY tx_date ASC, occurred_at ASC, rowid ASC`
      : `SELECT tx_date, type, amount, fee_amount, account_id, to_account_id
         FROM transactions
         WHERE tx_date <= ? AND is_split_parent = 0
         ORDER BY tx_date ASC, occurred_at ASC, rowid ASC`,
  );
  tailExactStmt.setReturnArrays(true);
  const exactRows = (
    tailStartDate !== null ? tailExactStmt.all(tailStartDate, cutoffDate) : tailExactStmt.all(cutoffDate)
  ) as unknown as ChronologicalTxArrayRow[];

  for (const row of exactRows) {
    const [txDate, type, amount, feeAmount, accountId, toAccountId] = row;
    const srcOnBudget = onBudgetIds.has(accountId);
    const dstOnBudget = toAccountId !== null && onBudgetIds.has(toAccountId);
    const rowDay = toUtcEpochDay(txDate, dayCache);
    seedOpeningUpTo(rowDay);

    if ((type === 'income' && srcOnBudget) || (type === 'transfer' && !srcOnBudget && dstOnBudget)) {
      if (amount > 0) {
        buckets.push({ epochDay: rowDay, remaining: amount });
      }
    }

    let outflow = 0;
    if (type === 'expense' && srcOnBudget) {
      outflow = amount;
    } else if (type === 'transfer' && srcOnBudget) {
      outflow = dstOnBudget ? feeAmount : amount + feeAmount;
    }
    if (outflow > 0) {
      const age = consumeFromBuckets(buckets, state, rowDay, outflow);
      if (age !== null) {
        lastTenAges[writeIdx] = age;
        writeIdx = (writeIdx + 1) % 10;
        totalOutflows += 1;
      }
    }
  }

  if (totalOutflows === 0) {
    return null;
  }

  let sum = 0;
  for (const age of lastTenAges) {
    sum += age;
  }
  return sum / lastTenAges.length;
}

/**
 * Computes Daily Spend Allowance breakdown for a target month using Asia/Jakarta remaining days.
 */
export function computeDailyAllowanceDetail(
  db: Database,
  month?: string,
  now: Date | string | number = new Date(),
): DailyAllowanceDetail {
  const targetMonth = resolveValidatedMonth(month, now);
  const summary = computeBudgetSummary(db, targetMonth);
  const nowMonth = jakartaMonth(now);

  let remainingDays: number;
  if (targetMonth === nowMonth) {
    remainingDays = remainingDaysInMonth(now);
  } else if (targetMonth > nowMonth) {
    remainingDays = monthBounds(targetMonth).daysInMonth;
  } else {
    remainingDays = 1;
  }

  const totalAvailable = Math.max(0, summary.totalAvailable);
  const dailyAllowance = assertSafeRupiah(Math.floor(totalAvailable / remainingDays));

  return {
    month: targetMonth,
    totalAvailable,
    remainingDays,
    dailyAllowance,
  };
}

/**
 * Computes integer Rupiah Daily Spend Allowance for a target month.
 */
export function computeDailyAllowance(
  db: Database,
  month?: string,
  now: Date | string | number = new Date(),
): number {
  return computeDailyAllowanceDetail(db, month, now).dailyAllowance;
}

function computeLiquidOnBudgetAssets(db: Database, endDate: string): number {
  const liquidAccounts = db
    .prepare(
      `SELECT a.id, a.initial_balance, a.initial_balance_date
       FROM accounts a
       JOIN account_groups g ON g.id = a.group_id
       WHERE a.is_on_budget = 1 AND g.kind = 'asset'`,
    )
    .all() as Array<{ id: string; initial_balance: number; initial_balance_date: string | null }>;

  if (liquidAccounts.length === 0) {
    return 0;
  }

  const liquidIds = new Set<string>();
  let total = 0;
  for (const acc of liquidAccounts) {
    liquidIds.add(acc.id);
    if (acc.initial_balance_date === null || acc.initial_balance_date <= endDate) {
      total = assertSafeRupiah(total + acc.initial_balance);
    }
  }

  const placeholders = liquidAccounts.map(() => '?').join(', ');
  const deltaRow = db
    .prepare(
      `SELECT COALESCE(SUM(
        CASE
          WHEN type = 'income' AND account_id IN (${placeholders}) THEN amount
          WHEN type = 'expense' AND account_id IN (${placeholders}) THEN -amount
          WHEN type = 'transfer' THEN
            (CASE WHEN account_id IN (${placeholders}) THEN -(amount + fee_amount) ELSE 0 END)
            + (CASE WHEN to_account_id IN (${placeholders}) THEN amount ELSE 0 END)
          ELSE 0
        END
      ), 0) AS total
      FROM transactions
      WHERE is_split_parent = 0 AND tx_date <= ?`,
    )
    .get(
      ...liquidIds,
      ...liquidIds,
      ...liquidIds,
      ...liquidIds,
      endDate,
    ) as { total: number };

  return Math.max(0, assertSafeRupiah(total + deltaRow.total));
}

function computeAvg3mBurnRate(
  db: Database,
  targetMonth: string,
  now: Date | string | number,
): number {
  const { endDate, daysInMonth } = monthBounds(targetMonth);
  const onBudgetRows = db
    .prepare('SELECT id FROM accounts WHERE is_on_budget = 1')
    .all() as Array<{ id: string }>;
  if (onBudgetRows.length === 0) {
    return 0;
  }
  const onBudgetIds = new Set<string>(onBudgetRows.map((r) => r.id));

  // O(1) index seeks per on-budget account via idx_transactions_account_tx_date / to_account_tx_date.
  const srcMinStmt = db.prepare(
    `SELECT tx_date FROM transactions
     WHERE account_id = ? AND tx_date <= ? AND is_split_parent = 0
     ORDER BY tx_date ASC LIMIT 1`,
  );
  const dstMinStmt = db.prepare(
    `SELECT tx_date FROM transactions
     WHERE to_account_id = ? AND tx_date <= ? AND is_split_parent = 0
     ORDER BY tx_date ASC LIMIT 1`,
  );

  let minDate: string | null = null;
  for (const acc of onBudgetRows) {
    const sRow = srcMinStmt.get(acc.id, endDate) as { tx_date: string } | undefined;
    if (sRow !== undefined && (minDate === null || sRow.tx_date < minDate)) {
      minDate = sRow.tx_date;
    }
    const dRow = dstMinStmt.get(acc.id, endDate) as { tx_date: string } | undefined;
    if (dRow !== undefined && (minDate === null || dRow.tx_date < minDate)) {
      minDate = dRow.tx_date;
    }
  }

  if (minDate === null) {
    return 0;
  }

  const minMonth = minDate.slice(0, 7);
  const candidatePriorMonths = [
    addMonths(targetMonth, -1),
    addMonths(targetMonth, -2),
    addMonths(targetMonth, -3),
  ].filter((m) => m >= minMonth);

  const rangeStart =
    candidatePriorMonths.length > 0
      ? monthBounds(addMonths(targetMonth, -3)).startDate
      : monthBounds(targetMonth).startDate;

  const outflowRows = db
    .prepare(
      `SELECT
        substr(tx_date, 1, 7) AS tx_month,
        type,
        account_id,
        to_account_id,
        SUM(amount) AS total_amount,
        SUM(fee_amount) AS total_fee
      FROM transactions
      WHERE is_split_parent = 0 AND tx_date >= ? AND tx_date <= ?
      GROUP BY tx_month, type, account_id, to_account_id`,
    )
    .all(rangeStart, endDate) as MonthlyOutflowAggRow[];

  const outflowByMonth = new Map<string, number>();
  for (const row of outflowRows) {
    const srcOnBudget = onBudgetIds.has(row.account_id);
    if (!srcOnBudget) {
      continue;
    }
    const dstOnBudget = row.to_account_id !== null && onBudgetIds.has(row.to_account_id);
    let outflow = 0;
    if (row.type === 'expense') {
      outflow = row.total_amount;
    } else if (row.type === 'transfer') {
      outflow = dstOnBudget ? row.total_fee : assertSafeRupiah(row.total_amount + row.total_fee);
    }
    if (outflow > 0) {
      outflowByMonth.set(
        row.tx_month,
        assertSafeRupiah((outflowByMonth.get(row.tx_month) ?? 0) + outflow),
      );
    }
  }

  if (candidatePriorMonths.length > 0) {
    let totalPriorOutflow = 0;
    for (const m of candidatePriorMonths) {
      totalPriorOutflow = assertSafeRupiah(totalPriorOutflow + (outflowByMonth.get(m) ?? 0));
    }
    return assertSafeRupiah(Math.round(totalPriorOutflow / candidatePriorMonths.length));
  }

  const currentOutflow = outflowByMonth.get(targetMonth) ?? 0;
  const nowMonth = jakartaMonth(now);
  const elapsedDays =
    targetMonth === nowMonth ? Math.max(1, parseDateParts(jakartaDate(now)).day) : daysInMonth;

  return assertSafeRupiah(Math.round((currentOutflow / elapsedDays) * daysInMonth));
}

function computeAssignedBurnRate(db: Database, targetMonth: string): number {
  const categories = db
    .prepare("SELECT id FROM categories WHERE type = 'expense' AND parent_id IS NULL")
    .all() as Array<{ id: string }>;

  const envelopes = db
    .prepare('SELECT category_id, assigned FROM budget_envelopes WHERE month = ?')
    .all(targetMonth) as EnvelopeAssignedRow[];

  const assignedMap = new Map<string, number>();
  for (const row of envelopes) {
    assignedMap.set(row.category_id, row.assigned);
  }

  const targets = db
    .prepare(
      `SELECT category_id, month_key, target_amount
       FROM category_budget_targets
       WHERE month_key = 'DEFAULT' OR month_key = ?`,
    )
    .all(targetMonth) as TargetRow[];

  const defaultTargetMap = new Map<string, number>();
  const monthTargetMap = new Map<string, number>();
  for (const row of targets) {
    if (row.month_key === targetMonth) {
      monthTargetMap.set(row.category_id, row.target_amount);
    } else {
      defaultTargetMap.set(row.category_id, row.target_amount);
    }
  }

  let totalBurn = 0;
  for (const cat of categories) {
    const assigned = assignedMap.get(cat.id);
    const categoryBurn =
      assigned !== undefined
        ? Math.max(0, assigned)
        : (monthTargetMap.get(cat.id) ?? defaultTargetMap.get(cat.id) ?? 0);
    totalBurn = assertSafeRupiah(totalBurn + categoryBurn);
  }

  return totalBurn;
}

/**
 * Computes Financial Runway in months (rounded to 1 decimal place) and equivalent days
 * using either avg_3m historical burn or assigned_burn planned envelope/target burn.
 */
export function computeFinancialRunway(
  db: Database,
  mode?: RunwayBurnMode,
  month?: string,
  now: Date | string | number = new Date(),
  precomputed?: { readonly liquidCash?: number },
): FinancialRunwayResult {
  const resolvedMode = resolveRunwayMode(db, mode);
  const targetMonth = resolveValidatedMonth(month, now);
  const { endDate } = monthBounds(targetMonth);

  const liquidCash = precomputed?.liquidCash ?? computeLiquidOnBudgetAssets(db, endDate);
  const burnRate =
    resolvedMode === 'avg_3m'
      ? computeAvg3mBurnRate(db, targetMonth, now)
      : computeAssignedBurnRate(db, targetMonth);

  if (burnRate <= 0) {
    return {
      mode: resolvedMode,
      month: targetMonth,
      liquidCash,
      burnRate,
      runwayMonths: null,
      runwayDays: null,
    };
  }

  const rawMonths = liquidCash / burnRate;
  return {
    mode: resolvedMode,
    month: targetMonth,
    liquidCash,
    burnRate,
    runwayMonths: Math.round(rawMonths * 10) / 10,
    runwayDays: Math.floor(rawMonths * 30),
  };
}

/**
 * Class wrapper around derived financial metrics (Age of Money, Daily Allowance, Financial Runway).
 */
export class MetricsService {
  private readonly db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  computeAgeOfMoney(asOfDate?: string): number | null {
    return computeAgeOfMoney(this.db, asOfDate);
  }

  computeDailyAllowance(month?: string, now?: Date | string | number): number {
    return computeDailyAllowance(this.db, month, now);
  }

  computeDailyAllowanceDetail(
    month?: string,
    now?: Date | string | number,
  ): DailyAllowanceDetail {
    return computeDailyAllowanceDetail(this.db, month, now);
  }

  computeFinancialRunway(
    mode?: RunwayBurnMode,
    month?: string,
    now?: Date | string | number,
    precomputed?: { readonly liquidCash?: number },
  ): FinancialRunwayResult {
    return computeFinancialRunway(this.db, mode, month, now, precomputed);
  }
}
