import { addMonths, monthBounds } from '@granary/shared';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import {
  api,
  errorMessage,
  isAbortError,
  type FilterRingCategory,
  type FilterSummaryResult,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatMonthLabel, formatRupiah, ribbonColorFor } from '../../lib/format';

export interface FilterScreenProps {
  open: boolean;
  month: string;
  onClose: () => void;
}

type FilterTab = 'income' | 'expenses' | 'account';

interface RingGaugeProps {
  readonly label: string;
  readonly total: number;
  readonly tone: 'income' | 'expense';
  readonly categories: readonly FilterRingCategory[];
  readonly active: boolean;
  readonly onSelect: () => void;
}

const RING_RADIUS = 46;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function SummaryRingGauge({ label, total, tone, categories, active, onSelect }: RingGaugeProps) {
  const segments = useMemo(() => {
    if (total <= 0 || categories.length === 0) return [];
    const result: Array<{
      key: string;
      stroke: string;
      dashArray: string;
      dashOffset: number;
    }> = [];
    let consumed = 0;

    for (const cat of categories) {
      if (cat.amount <= 0) continue;
      const length = (cat.amount / total) * RING_CIRCUMFERENCE;
      result.push({
        key: cat.categoryId ?? cat.name,
        stroke: ribbonColorFor(cat.categoryId ?? cat.name, cat.icon || null),
        dashArray: `${length.toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`,
        dashOffset: -consumed,
      });
      consumed += length;
    }

    return result;
  }, [total, categories]);

  const ariaSummary = `${label} total ${formatRupiah(total)} across ${String(categories.length)} categor${
    categories.length === 1 ? 'y' : 'ies'
  }`;

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={active}
      className={cx(
        'flex cursor-pointer flex-col items-center gap-3 rounded-card border-2 bg-canvas p-4 text-center',
        'transition-colors duration-120 ease-out hover:bg-elevated',
        active ? 'border-keyline' : 'border-line',
      )}
    >
      <div className="relative grid size-32 place-items-center">
        <svg
          viewBox="0 0 120 120"
          className="size-32 -rotate-90"
          role="img"
          aria-label={ariaSummary}
        >
          <title>{ariaSummary}</title>
          <circle
            cx="60"
            cy="60"
            r={RING_RADIUS}
            fill="none"
            stroke="var(--border-subtle)"
            strokeWidth="14"
          />
          {segments.map((seg) => (
            <circle
              key={seg.key}
              cx="60"
              cy="60"
              r={RING_RADIUS}
              fill="none"
              stroke={seg.stroke}
              strokeWidth="14"
              strokeDasharray={seg.dashArray}
              strokeDashoffset={seg.dashOffset}
            />
          ))}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3">
          <span className="text-[11px] font-bold text-ink-muted">{label}</span>
          <span className="font-mono text-xs font-semibold text-ink tabular-nums">
            {categories.length} {categories.length === 1 ? 'cat' : 'cats'}
          </span>
        </div>
      </div>

      <div className="flex flex-col items-center gap-0.5">
        <AmountText amount={total} tone={tone} size="kpi" />
        <span className="text-[11px] font-bold text-ink-muted">
          {categories[0] !== undefined ? (
            <>
              Top: {categories[0].name}{' '}
              <span className="font-mono tabular-nums">({categories[0].percentage.toFixed(1)}%)</span>
            </>
          ) : (
            'No activity in range'
          )}
        </span>
      </div>
    </button>
  );
}

export function FilterScreen({ open, month, onClose }: FilterScreenProps) {
  const { mutationVersion } = useEntry();
  const initialBounds = useMemo(() => monthBounds(month), [month]);

  const [from, setFrom] = useState(initialBounds.startDate);
  const [to, setTo] = useState(initialBounds.endDate);
  const [activeTab, setActiveTab] = useState<FilterTab>('expenses');
  const [summary, setSummary] = useState<FilterSummaryResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const fromId = useId();
  const toId = useId();

  useEffect(() => {
    if (!open) return;
    const bounds = monthBounds(month);
    setFrom(bounds.startDate);
    setTo(bounds.endDate);
  }, [open, month]);

  useEffect(() => {
    if (!open) return;
    if (from === '' || to === '') return;
    if (from > to) {
      setError('Start date must be on or before end date.');
      return;
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api.stats
      .filterSummary({ from, to }, { signal: controller.signal })
      .then((result) => {
        setSummary(result);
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
  }, [open, from, to, mutationVersion, refreshTick]);

  const prevMonthBounds = useMemo(() => monthBounds(addMonths(month, -1)), [month]);
  const yearPrefix = month.slice(0, 4);

  const applyPreset = (preset: 'thisMonth' | 'prevMonth' | 'fullYear'): void => {
    if (preset === 'thisMonth') {
      setFrom(initialBounds.startDate);
      setTo(initialBounds.endDate);
    } else if (preset === 'prevMonth') {
      setFrom(prevMonthBounds.startDate);
      setTo(prevMonthBounds.endDate);
    } else {
      setFrom(`${yearPrefix}-01-01`);
      setTo(`${yearPrefix}-12-31`);
    }
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Filter Summary"
      placement="center"
      className="h-dvh max-h-dvh rounded-none md:h-[min(90dvh,54rem)] md:max-h-[90dvh] md:w-[min(56rem,calc(100%-2rem))] md:rounded-card"
    >
      <div className="flex flex-col gap-4">
        <section aria-label="Filter period" className="flex flex-col gap-2.5 rounded-card border-2 border-line bg-canvas p-3.5">
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor={fromId} className="text-xs font-bold text-ink-muted">
                From
              </label>
              <input
                id={fromId}
                type="date"
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={toId} className="text-xs font-bold text-ink-muted">
                To
              </label>
              <input
                id={toId}
                type="date"
                value={to}
                onChange={(event) => {
                  setTo(event.target.value);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant={from === initialBounds.startDate && to === initialBounds.endDate ? 'solid' : 'outline'}
              tone={from === initialBounds.startDate && to === initialBounds.endDate ? 'warning' : 'neutral'}
              size="sm"
              onClick={() => {
                applyPreset('thisMonth');
              }}
            >
              {formatMonthLabel(month)}
            </Button>
            <Button
              variant={from === prevMonthBounds.startDate && to === prevMonthBounds.endDate ? 'solid' : 'outline'}
              tone={from === prevMonthBounds.startDate && to === prevMonthBounds.endDate ? 'warning' : 'neutral'}
              size="sm"
              onClick={() => {
                applyPreset('prevMonth');
              }}
            >
              {formatMonthLabel(prevMonthBounds.month)}
            </Button>
            <Button
              variant={from === `${yearPrefix}-01-01` && to === `${yearPrefix}-12-31` ? 'solid' : 'outline'}
              tone={from === `${yearPrefix}-01-01` && to === `${yearPrefix}-12-31` ? 'warning' : 'neutral'}
              size="sm"
              onClick={() => {
                applyPreset('fullYear');
              }}
            >
              Full {yearPrefix}
            </Button>
          </div>
        </section>

        {error !== null ? (
          <div role="alert" className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense">
            <span>{error}</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setRefreshTick((tick) => tick + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : null}

        {loading && summary === null ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="status" aria-live="polite">
            <div className="h-52 rounded-card border-2 border-line bg-canvas" />
            <div className="h-52 rounded-card border-2 border-line bg-canvas" />
          </div>
        ) : summary !== null ? (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SummaryRingGauge
                label="Income"
                total={summary.income.total}
                tone="income"
                categories={summary.income.categories}
                active={activeTab === 'income'}
                onSelect={() => {
                  setActiveTab('income');
                }}
              />
              <SummaryRingGauge
                label="Expenses"
                total={summary.expenses.total}
                tone="expense"
                categories={summary.expenses.categories}
                active={activeTab === 'expenses'}
                onSelect={() => {
                  setActiveTab('expenses');
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-card border-2 border-line bg-canvas px-4 py-2.5">
              <span className="text-xs font-bold text-ink-muted">
                Net Cashflow{' '}
                <span className="font-mono font-semibold tabular-nums">
                  ({summary.from} to {summary.to})
                </span>
              </span>
              <AmountText amount={summary.netCashflow} tone="auto" signed size="kpi" />
            </div>

            <div
              role="tablist"
              aria-label="Filter breakdown sections"
              className="grid grid-cols-3 gap-2"
            >
              {(
                [
                  { id: 'income', label: 'INCOME' },
                  { id: 'expenses', label: 'EXPENSES' },
                  { id: 'account', label: 'ACCOUNT' },
                ] as const
              ).map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setActiveTab(tab.id);
                    }}
                    className={cx(
                      'min-h-11 cursor-pointer rounded-full border-[1.5px] font-display text-xs font-semibold tracking-wide transition-colors duration-120 ease-out md:min-h-9',
                      selected
                        ? 'border-keyline bg-fill-warning text-ribbon-ink'
                        : 'border-line-strong bg-transparent text-ink-muted hover:border-keyline hover:text-ink',
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeTab === 'income' ? (
              <CategoryBreakdownList
                categories={summary.income.categories}
                tone="income"
                emptyText="No income recorded during this period."
              />
            ) : activeTab === 'expenses' ? (
              <CategoryBreakdownList
                categories={summary.expenses.categories}
                tone="expense"
                emptyText="No expenses recorded during this period."
              />
            ) : (
              <AccountFlowList accounts={summary.accounts} />
            )}
          </>
        ) : null}
      </div>
    </ModalSheet>
  );
}

interface CategoryBreakdownListProps {
  readonly categories: readonly FilterRingCategory[];
  readonly tone: 'income' | 'expense';
  readonly emptyText: string;
}

function CategoryBreakdownList({ categories, tone, emptyText }: CategoryBreakdownListProps) {
  if (categories.length === 0) {
    return (
      <Card className="py-6 text-center text-sm text-ink-secondary">
        {emptyText}
      </Card>
    );
  }

  return (
    <Card flush>
      <div className="divide-y divide-line">
        {categories.map((cat) => {
          const barWidth = Math.min(100, Math.max(0, Math.round(cat.percentage)));
          return (
            <div key={cat.categoryId ?? cat.name} className="flex flex-col gap-2 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <RibbonBadge colorKey={cat.categoryId ?? cat.name} colorName={cat.icon || null}>
                    {cat.name}
                  </RibbonBadge>
                  <span className="font-mono text-xs text-ink-muted tabular-nums">
                    {cat.transactionCount} tx
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs font-semibold text-ink-secondary tabular-nums">
                    {cat.percentage.toFixed(1)}%
                  </span>
                  <AmountText amount={cat.amount} tone={tone} size="row" />
                </div>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full border border-line-strong bg-canvas">
                <div
                  className={cx(
                    'h-full rounded-full transition-[width] duration-120 ease-out',
                    tone === 'income' ? 'bg-income' : 'bg-expense',
                  )}
                  style={{ width: `${String(barWidth)}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

interface AccountFlowListProps {
  readonly accounts: FilterSummaryResult['accounts'];
}

function AccountFlowList({ accounts }: AccountFlowListProps) {
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-2 rounded-card border-2 border-line bg-canvas p-3 sm:grid-cols-3">
        <div className="flex items-center justify-between sm:flex-col sm:items-start">
          <span className="text-[11px] font-bold text-ink-muted">Inflows / Transfer-In</span>
          <AmountText amount={accounts.totalInflow} tone="income" size="row" />
        </div>
        <div className="flex items-center justify-between sm:flex-col sm:items-start">
          <span className="text-[11px] font-bold text-ink-muted">Outflows / Transfer-Out</span>
          <AmountText amount={accounts.totalOutflow} tone="expense" size="row" />
        </div>
        <div className="flex items-center justify-between sm:flex-col sm:items-start">
          <span className="text-[11px] font-bold text-ink-muted">Total Volume</span>
          <AmountText amount={accounts.totalVolume} tone="neutral" size="row" />
        </div>
      </div>

      {accounts.items.length === 0 ? (
        <Card className="py-6 text-center text-sm text-ink-secondary">
          No account activity recorded during this period.
        </Card>
      ) : (
        <Card flush>
          <div className="divide-y divide-line">
            {accounts.items.map((item) => {
              const totalFlow = Math.max(item.inflow + item.outflow, 1);
              const inflowPct = Math.round((item.inflow / totalFlow) * 100);
              const outflowPct = Math.round((item.outflow / totalFlow) * 100);

              return (
                <div key={item.accountId} className="flex flex-col gap-2 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-ink">{item.accountName}</span>
                      <span className="text-xs text-ink-muted">{item.groupName}</span>
                      {!item.isOnBudget ? <RibbonBadge tone="available">Off-Budget</RibbonBadge> : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-ink-muted tabular-nums">
                        {item.percentage.toFixed(1)}% vol
                      </span>
                      <AmountText amount={item.netChange} tone="auto" signed size="row" />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="flex items-center gap-1.5">
                      <ArrowDownLeft size={14} strokeWidth={1.75} className="text-income" aria-hidden="true" />
                      <span className="text-ink-muted">In:</span>
                      <AmountText amount={item.inflow} tone="income" size="row" />
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <ArrowUpRight size={14} strokeWidth={1.75} className="text-expense" aria-hidden="true" />
                      <span className="text-ink-muted">Out:</span>
                      <AmountText amount={item.outflow} tone="expense" size="row" />
                    </div>
                  </div>

                  <div className="flex h-2 w-full overflow-hidden rounded-full border border-line-strong bg-canvas">
                    {inflowPct > 0 ? (
                      <div className="h-full bg-income" style={{ width: `${String(inflowPct)}%` }} />
                    ) : null}
                    {outflowPct > 0 ? (
                      <div className="h-full bg-expense" style={{ width: `${String(outflowPct)}%` }} />
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}
