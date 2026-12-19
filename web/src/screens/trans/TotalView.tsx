import { addMonths, monthBounds } from '@granary/shared';
import { ArrowDownRight, ArrowUpRight, Download, Minus, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card, StatCard } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import {
  api,
  errorMessage,
  isAbortError,
  type BudgetEnvelopeItem,
  type BudgetMonthResult,
  type BudgetTargetRecord,
  type LedgerSummary,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatMonthLabel } from '../../lib/format';
import { BudgetSettingModal } from './BudgetSettingModal';

export interface TotalViewProps {
  month: string;
}

interface TotalViewData {
  readonly currentSummary: LedgerSummary;
  readonly previousSummary: LedgerSummary;
  readonly budget: BudgetMonthResult;
  readonly targets: readonly BudgetTargetRecord[];
}

interface BudgetProgressRow {
  readonly envelope: BudgetEnvelopeItem;
  readonly spent: number;
  readonly target: number;
  readonly ratio: number;
  readonly percent: number;
  readonly excessPercent: number;
  readonly isOver: boolean;
  readonly hasMonthOverride: boolean;
}

function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '0%';
  return value >= 100 || Number.isInteger(value) ? `${String(Math.round(value))}%` : `${value.toFixed(1)}%`;
}

export function TotalView({ month }: TotalViewProps) {
  const { mutationVersion } = useEntry();
  const [data, setData] = useState<TotalViewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [settingOpen, setSettingOpen] = useState(false);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);

  const previousMonth = useMemo(() => addMonths(month, -1), [month]);
  const bounds = useMemo(() => monthBounds(month), [month]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      api.transactions.calendar(month, { signal: controller.signal }),
      api.transactions.calendar(previousMonth, { signal: controller.signal }),
      api.budget.month(month, { signal: controller.signal }),
      api.budget.listTargets({ signal: controller.signal }),
    ])
      .then(([currentCal, prevCal, budget, targets]) => {
        setData({
          currentSummary: currentCal.summary,
          previousSummary: prevCal.summary,
          budget,
          targets,
        });
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(errorMessage(err));
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [month, previousMonth, mutationVersion, refreshTick]);

  const handleOpenSettings = useCallback((categoryId: string | null = null) => {
    setSelectedCategoryId(categoryId);
    setSettingOpen(true);
  }, []);

  const overrideCategoryIds = useMemo(() => {
    const ids = new Set<string>();
    if (data === null) return ids;
    for (const target of data.targets) {
      if (target.monthKey === month) {
        ids.add(target.categoryId);
      }
    }
    return ids;
  }, [data, month]);

  const { budgetedRows, unbudgetedSpendingRows, totalTarget, totalBudgetedSpent } = useMemo(() => {
    if (data === null) {
      return {
        budgetedRows: [] as BudgetProgressRow[],
        unbudgetedSpendingRows: [] as Array<{ envelope: BudgetEnvelopeItem; spent: number }>,
        totalTarget: 0,
        totalBudgetedSpent: 0,
      };
    }

    const withTarget: BudgetProgressRow[] = [];
    const withoutTarget: Array<{ envelope: BudgetEnvelopeItem; spent: number }> = [];
    let targetSum = 0;
    let spentSum = 0;

    for (const envelope of data.budget.envelopes) {
      const spent = Math.max(0, -envelope.activity);
      if (envelope.target !== null && envelope.target > 0) {
        const ratio = spent / envelope.target;
        const percent = ratio * 100;
        const isOver = spent > envelope.target;
        const excessPercent = isOver ? ((spent - envelope.target) / envelope.target) * 100 : 0;
        targetSum += envelope.target;
        spentSum += spent;
        withTarget.push({
          envelope,
          spent,
          target: envelope.target,
          ratio,
          percent,
          excessPercent,
          isOver,
          hasMonthOverride: overrideCategoryIds.has(envelope.categoryId),
        });
      } else if (spent > 0) {
        withoutTarget.push({ envelope, spent });
      }
    }

    withTarget.sort((a, b) => {
      if (a.isOver !== b.isOver) return a.isOver ? -1 : 1;
      if (b.ratio !== a.ratio) return b.ratio - a.ratio;
      return b.spent - a.spent;
    });
    withoutTarget.sort((a, b) => b.spent - a.spent);

    return {
      budgetedRows: withTarget,
      unbudgetedSpendingRows: withoutTarget,
      totalTarget: targetSum,
      totalBudgetedSpent: spentSum,
    };
  }, [data, overrideCategoryIds]);

  const modalCategories = useMemo(
    () =>
      (data?.budget.envelopes ?? []).map((env) => ({
        categoryId: env.categoryId,
        name: env.name,
        isArchived: env.isArchived,
      })),
    [data],
  );

  const monthExportUrl = useMemo(
    () => api.io.exportExcelUrl({ from: bounds.startDate, to: bounds.endDate }),
    [bounds.startDate, bounds.endDate],
  );

  const allTimeExportUrl = useMemo(() => api.io.exportExcelUrl(), []);

  if (loading && data === null) {
    return (
      <div className="flex flex-col gap-3 p-4 pb-24 md:p-5 md:pb-6" role="status" aria-live="polite">
        <div className="grid grid-cols-3 gap-1.5 sm:gap-2.5">
          <div className="h-[64px] rounded-card border-2 border-line bg-surface" />
          <div className="h-[64px] rounded-card border-2 border-line bg-surface" />
          <div className="h-[64px] rounded-card border-2 border-line bg-surface" />
        </div>
        <div className="h-32 rounded-card border-2 border-line bg-surface" />
        <div className="h-56 rounded-card border-2 border-line bg-surface" />
      </div>
    );
  }

  if (error !== null && data === null) {
    return (
      <div className="p-4 md:p-5">
        <Card className="flex flex-col items-start gap-3">
          <p className="text-sm font-bold text-expense">{error}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setRefreshTick((tick) => tick + 1);
            }}
          >
            Retry
          </Button>
        </Card>
      </div>
    );
  }

  if (data === null) return null;

  const currentExpenses = data.currentSummary.expenses;
  const previousExpenses = data.previousSummary.expenses;
  const expenseDelta = currentExpenses - previousExpenses;
  const expenseDeltaPct =
    previousExpenses > 0 ? Math.round((Math.abs(expenseDelta) / previousExpenses) * 1000) / 10 : null;
  const maxComparison = Math.max(currentExpenses, previousExpenses, 1);
  const currentBarWidth = Math.round((currentExpenses / maxComparison) * 100);
  const previousBarWidth = Math.round((previousExpenses / maxComparison) * 100);

  return (
    <div className="flex flex-col gap-4 p-4 pb-24 md:p-5 md:pb-6">
      {error !== null ? (
        <p role="alert" className="rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense">
          {error}
        </p>
      ) : null}

      <section aria-label="Monthly totals" className="grid grid-cols-3 gap-1.5 sm:gap-2.5">
        <StatCard compact label="Income" amount={data.currentSummary.income} tone="income" />
        <StatCard compact label="Expenses" amount={data.currentSummary.expenses} tone="expense" />
        <StatCard compact label="Total" amount={data.currentSummary.total} tone="auto" signed />
      </section>

      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-ink">Compared Expenses</h2>
            <p className="font-mono text-xs text-ink-muted tabular-nums">
              {formatMonthLabel(month)} vs {formatMonthLabel(previousMonth)}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {expenseDelta > 0 ? (
              <ArrowUpRight size={18} strokeWidth={1.75} className="text-expense" aria-hidden="true" />
            ) : expenseDelta < 0 ? (
              <ArrowDownRight size={18} strokeWidth={1.75} className="text-available" aria-hidden="true" />
            ) : (
              <Minus size={18} strokeWidth={1.75} className="text-ink-muted" aria-hidden="true" />
            )}
            <AmountText
              amount={expenseDelta}
              signed
              size="kpi"
              tone={expenseDelta > 0 ? 'expense' : expenseDelta < 0 ? 'available' : 'muted'}
            />
            {expenseDeltaPct !== null ? (
              <span
                className={cx(
                  'font-mono text-xs font-semibold tabular-nums',
                  expenseDelta > 0 ? 'text-expense' : expenseDelta < 0 ? 'text-available' : 'text-ink-muted',
                )}
              >
                ({expenseDelta > 0 ? '+' : expenseDelta < 0 ? '-' : ''}
                {formatPercent(expenseDeltaPct)})
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-ink">{formatMonthLabel(month)}</span>
              <AmountText amount={currentExpenses} tone="expense" size="row" />
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full border border-line-strong bg-canvas">
              <div
                className="h-full rounded-full bg-expense transition-[width] duration-120 ease-out"
                style={{ width: `${String(currentBarWidth)}%` }}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-ink-muted">{formatMonthLabel(previousMonth)}</span>
              <AmountText amount={previousExpenses} tone="muted" size="row" />
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full border border-line-strong bg-canvas">
              <div
                className="h-full rounded-full bg-line-strong transition-[width] duration-120 ease-out"
                style={{ width: `${String(previousBarWidth)}%` }}
              />
            </div>
          </div>
        </div>
      </Card>

      <Card flush>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line px-4 py-3">
          <div>
            <h2 className="font-display text-base font-semibold text-ink">Category Budgets</h2>
            {totalTarget > 0 ? (
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                <span>Spent</span>
                <AmountText
                  amount={totalBudgetedSpent}
                  tone={totalBudgetedSpent > totalTarget ? 'expense' : 'neutral'}
                  size="row"
                />
                <span>of</span>
                <AmountText amount={totalTarget} tone="muted" size="row" />
                <span className="font-mono font-semibold tabular-nums">
                  ({formatPercent((totalBudgetedSpent / totalTarget) * 100)})
                </span>
              </p>
            ) : (
              <p className="mt-0.5 text-xs text-ink-muted">
                Set monthly category targets to track spending pace and overflow.
              </p>
            )}
          </div>
          <Button
            variant="outline"
            tone="available"
            size="sm"
            onClick={() => {
              handleOpenSettings(null);
            }}
          >
            <SlidersHorizontal size={16} strokeWidth={1.75} aria-hidden="true" />
            Budget Setting
          </Button>
        </div>

        {budgetedRows.length === 0 ? (
          <div className="flex flex-col items-start gap-3 px-4 py-6">
            <p className="text-sm text-ink-secondary">
              No category budgets are configured for {formatMonthLabel(month)} yet.
            </p>
            <Button
              variant="solid"
              tone="available"
              size="sm"
              onClick={() => {
                handleOpenSettings(null);
              }}
            >
              Configure Budgets
            </Button>
          </div>
        ) : (
          <div className="divide-y divide-line">
            {budgetedRows.map((row) => {
              const fillPct = Math.min(100, Math.round(row.percent));
              const targetMarkerPct = row.isOver ? Math.max(8, Math.min(92, Math.round((row.target / row.spent) * 100))) : null;
              const remaining = row.target - row.spent;

              return (
                <button
                  key={row.envelope.categoryId}
                  type="button"
                  onClick={() => {
                    handleOpenSettings(row.envelope.categoryId);
                  }}
                  className="flex w-full cursor-pointer flex-col gap-2 px-4 py-3 text-left transition-colors duration-120 ease-out hover:bg-elevated"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <RibbonBadge
                        colorKey={row.envelope.categoryId}
                        colorName={row.envelope.icon || null}
                        archived={row.envelope.isArchived}
                      >
                        {row.envelope.name}
                      </RibbonBadge>
                      {row.hasMonthOverride ? (
                        <span className="font-mono text-[11px] font-semibold text-ink-muted">Override</span>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2">
                      {row.isOver ? (
                        <RibbonBadge tone="expense">
                          <span className="font-mono tabular-nums">+{formatPercent(row.excessPercent)} Excess</span>
                        </RibbonBadge>
                      ) : null}
                      <span
                        className={cx(
                          'font-mono text-xs font-semibold tabular-nums',
                          row.isOver ? 'text-expense' : row.percent >= 85 ? 'text-warning' : 'text-available',
                        )}
                      >
                        {formatPercent(row.percent)}
                      </span>
                    </div>
                  </div>

                  <div
                    role="progressbar"
                    aria-label={`${row.envelope.name} budget progress`}
                    aria-valuemin={0}
                    aria-valuemax={row.target}
                    aria-valuenow={row.spent}
                    className="relative h-2.5 w-full overflow-hidden rounded-full border border-line-strong bg-canvas"
                  >
                    <div
                      className={cx(
                        'h-full rounded-full transition-[width] duration-120 ease-out',
                        row.isOver ? 'bg-expense' : row.percent >= 85 ? 'bg-warning' : 'bg-available',
                      )}
                      style={{ width: `${String(fillPct)}%` }}
                    />
                    {targetMarkerPct !== null ? (
                      <div
                        aria-hidden="true"
                        className="absolute inset-y-0 w-0.5 bg-keyline"
                        style={{ left: `${String(targetMarkerPct)}%` }}
                      />
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1 text-ink-muted">
                      <AmountText amount={row.spent} tone={row.isOver ? 'expense' : 'neutral'} size="row" />
                      <span>/</span>
                      <AmountText amount={row.target} tone="muted" size="row" />
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="text-ink-muted">{row.isOver ? 'Over by' : 'Left'}</span>
                      <AmountText
                        amount={Math.abs(remaining)}
                        tone={row.isOver ? 'expense' : 'available'}
                        size="row"
                      />
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {unbudgetedSpendingRows.length > 0 ? (
          <div className="border-t-2 border-line px-4 py-3">
            <h3 className="mb-2 text-xs font-bold text-ink-muted">Unbudgeted Spending</h3>
            <div className="flex flex-col divide-y divide-line">
              {unbudgetedSpendingRows.map(({ envelope, spent }) => (
                <div key={envelope.categoryId} className="flex min-h-11 items-center justify-between gap-2 py-1.5">
                  <RibbonBadge
                    colorKey={envelope.categoryId}
                    colorName={envelope.icon || null}
                    archived={envelope.isArchived}
                  >
                    {envelope.name}
                  </RibbonBadge>
                  <div className="flex items-center gap-3">
                    <AmountText amount={spent} tone="expense" size="row" />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        handleOpenSettings(envelope.categoryId);
                      }}
                    >
                      Set Target
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Card>

      <Card className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-semibold text-ink">Export Ledger</h2>
          <p className="text-xs text-ink-muted">
            Download an Excel workbook (.xlsx) for {formatMonthLabel(month)} or your entire ledger.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={monthExportUrl}
            download={`granary-${month}.xlsx`}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control border-[1.5px] border-keyline bg-fill-available px-4 font-display text-sm font-semibold text-ribbon-ink transition-[border-color,background-color,transform] duration-120 ease-out active:scale-[0.97]"
          >
            <Download size={16} strokeWidth={1.75} aria-hidden="true" />
            Export to Excel
          </a>
          <a
            href={allTimeExportUrl}
            download="granary-all-transactions.xlsx"
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-control border-[1.5px] border-line-strong bg-transparent px-3.5 font-display text-sm font-semibold text-ink transition-[border-color,background-color,transform] duration-120 ease-out hover:border-keyline active:scale-[0.97]"
          >
            All Time (.xlsx)
          </a>
        </div>
      </Card>

      <BudgetSettingModal
        open={settingOpen}
        onClose={() => {
          setSettingOpen(false);
        }}
        month={month}
        categories={modalCategories}
        targets={data.targets}
        initialCategoryId={selectedCategoryId}
        onSaved={() => {
          setRefreshTick((tick) => tick + 1);
        }}
      />
    </div>
  );
}
