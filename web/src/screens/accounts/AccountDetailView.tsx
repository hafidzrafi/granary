import { addMonths, jakartaMonth } from '@granary/shared';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Pencil,
  Plus,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import type { AmountTone } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type {
  AccountLedgerPeriodItem,
  AccountLedgerResult,
  AccountLedgerTxRow,
  AccountLedgerView,
  AccountWithBalance,
  CategoryTreeNode,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import {
  formatCompactRupiah,
  formatDayLabel,
  formatMonthLabel,
  formatRupiah,
  formatTime,
} from '../../lib/format';

export interface AccountDetailViewProps {
  readonly account: AccountWithBalance;
  readonly onEditAccount: (account: AccountWithBalance) => void;
  readonly onBack?: () => void;
  readonly onSelectTx?: (id: string) => void;
}

interface DetailData {
  readonly ledger: AccountLedgerResult;
  readonly categories: readonly CategoryTreeNode[];
  readonly accountNames: ReadonlyMap<string, string>;
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: DetailData };

interface CategoryMeta {
  readonly label: string;
  readonly colorKey: string;
  readonly colorName: string | null;
  readonly isArchived: boolean;
}

interface DayGroup {
  readonly txDate: string;
  readonly net: number;
  readonly transactions: readonly AccountLedgerTxRow[];
  readonly openingBalance: number | null;
}

interface TrendPoint {
  readonly key: string;
  readonly label: string;
  readonly fullLabel: string;
  readonly balance: number;
}

const VIEW_TABS: readonly { readonly id: AccountLedgerView; readonly label: string }[] = [
  { id: 'daily', label: 'Daily' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'annually', label: 'Annually' },
];

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

const CHART_WIDTH = 560;
const CHART_HEIGHT = 180;
const PAD_LEFT = 64;
const PAD_RIGHT = 18;
const PAD_TOP = 16;
const PAD_BOTTOM = 30;
const PLOT_WIDTH = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

function buildCategoryMap(tree: readonly CategoryTreeNode[]): Map<string, CategoryMeta> {
  const map = new Map<string, CategoryMeta>();
  for (const parent of tree) {
    map.set(parent.id, {
      label: parent.name,
      colorKey: parent.id,
      colorName: parent.icon || null,
      isArchived: parent.isArchived,
    });
    for (const child of parent.children) {
      map.set(child.id, {
        label: `${parent.name} · ${child.name}`,
        colorKey: parent.id,
        colorName: child.icon || parent.icon || null,
        isArchived: child.isArchived || parent.isArchived,
      });
    }
  }
  return map;
}

function accountTxDelta(tx: AccountLedgerTxRow, accountId: string): number {
  if (tx.type === 'income') {
    return tx.accountId === accountId ? tx.amount : 0;
  }
  if (tx.type === 'expense') {
    return tx.accountId === accountId ? -tx.amount : 0;
  }
  let delta = 0;
  if (tx.toAccountId === accountId) {
    delta += tx.amount;
  }
  if (tx.accountId === accountId) {
    delta -= tx.amount + tx.feeAmount;
  }
  return delta;
}

function accountTxTone(delta: number): AmountTone {
  if (delta > 0) return 'income';
  if (delta < 0) return 'expense';
  return 'neutral';
}

function groupByDate(
  transactions: readonly AccountLedgerTxRow[],
  accountId: string,
  openingEntry?: { readonly date: string; readonly amount: number } | null,
): DayGroup[] {
  const buckets = new Map<
    string,
    { net: number; transactions: AccountLedgerTxRow[]; openingBalance: number | null }
  >();
  for (const tx of transactions) {
    const delta = accountTxDelta(tx, accountId);
    const existing = buckets.get(tx.txDate);
    if (existing !== undefined) {
      existing.net += delta;
      existing.transactions.push(tx);
    } else {
      buckets.set(tx.txDate, { net: delta, transactions: [tx], openingBalance: null });
    }
  }

  if (openingEntry !== undefined && openingEntry !== null) {
    const existing = buckets.get(openingEntry.date);
    if (existing !== undefined) {
      existing.net += openingEntry.amount;
      existing.openingBalance = openingEntry.amount;
    } else {
      buckets.set(openingEntry.date, {
        net: openingEntry.amount,
        transactions: [],
        openingBalance: openingEntry.amount,
      });
    }
  }

  return Array.from(buckets.entries())
    .sort(([dateA], [dateB]) => (dateA > dateB ? -1 : dateA < dateB ? 1 : 0))
    .map(([txDate, bucket]) => ({
      txDate,
      net: bucket.net,
      transactions: bucket.transactions,
      openingBalance: bucket.openingBalance,
    }));
}

function computeLinearBounds(values: readonly number[]): { min: number; max: number; ticks: readonly number[] } {
  let rawMin = 0;
  let rawMax = 0;
  for (const val of values) {
    if (val < rawMin) rawMin = val;
    if (val > rawMax) rawMax = val;
  }
  if (rawMin === 0 && rawMax === 0) {
    return { min: 0, max: 1_000_000, ticks: [0, 500_000, 1_000_000] };
  }
  const span = rawMax - rawMin;
  const pad = span === 0 ? Math.max(Math.abs(rawMax) * 0.2, 100_000) : span * 0.12;
  const min = rawMin < 0 ? Math.floor(rawMin - pad) : 0;
  const max = rawMax > 0 ? Math.ceil(rawMax + pad) : 0;
  const mid = Math.round((min + max) / 2);
  return { min, max, ticks: [min, mid, max] };
}

function mapY(value: number, min: number, max: number): number {
  const span = max - min;
  if (span <= 0) return PAD_TOP + PLOT_HEIGHT;
  return PAD_TOP + PLOT_HEIGHT - ((value - min) / span) * PLOT_HEIGHT;
}

function buildDailyTrend(
  dayGroups: readonly DayGroup[],
  closingBalance: number,
  monthAnchor: string,
): TrendPoint[] {
  if (dayGroups.length === 0) {
    return [
      {
        key: `${monthAnchor}-start`,
        label: 'Start',
        fullLabel: `${formatMonthLabel(monthAnchor)} start`,
        balance: closingBalance,
      },
      {
        key: `${monthAnchor}-end`,
        label: 'End',
        fullLabel: `${formatMonthLabel(monthAnchor)} closing`,
        balance: closingBalance,
      },
    ];
  }

  const reversedPoints: TrendPoint[] = [];
  let running = closingBalance;
  for (const group of dayGroups) {
    const dayNum = group.txDate.slice(8, 10);
    reversedPoints.push({
      key: group.txDate,
      label: dayNum,
      fullLabel: formatDayLabel(group.txDate),
      balance: running,
    });
    running -= group.net;
  }

  reversedPoints.push({
    key: `${monthAnchor}-open`,
    label: 'Open',
    fullLabel: `${formatMonthLabel(monthAnchor)} opening`,
    balance: running,
  });

  return reversedPoints.reverse();
}

function buildPeriodTrend(
  items: readonly AccountLedgerPeriodItem[],
  view: 'monthly' | 'annually',
): TrendPoint[] {
  return items.map((item) => {
    if (view === 'monthly') {
      const monthIdx = Number(item.period.slice(5, 7)) - 1;
      return {
        key: item.period,
        label: SHORT_MONTHS[monthIdx] ?? item.period,
        fullLabel: formatMonthLabel(item.period),
        balance: item.balance,
      };
    }
    return {
      key: item.period,
      label: item.period,
      fullLabel: item.period,
      balance: item.balance,
    };
  });
}

function InlineTrendChart({
  points,
  accountName,
  headingLevel,
}: {
  readonly points: readonly TrendPoint[];
  readonly accountName: string;
  readonly headingLevel: 'h2' | 'h3';
}) {
  const HeadingTag = headingLevel;
  const scale = useMemo(
    () => computeLinearBounds(points.map((point) => point.balance)),
    [points],
  );

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    const stepX = points.length > 1 ? PLOT_WIDTH / (points.length - 1) : 0;
    return points.map((point, idx) => ({
      point,
      x: points.length === 1 ? PAD_LEFT + PLOT_WIDTH / 2 : PAD_LEFT + idx * stepX,
      y: mapY(point.balance, scale.min, scale.max),
    }));
  }, [points, scale]);

  const polylinePoints = useMemo(
    () => coords.map((item) => `${item.x.toFixed(1)},${item.y.toFixed(1)}`).join(' '),
    [coords],
  );

  const zeroY =
    scale.min <= 0 && scale.max >= 0
      ? mapY(0, scale.min, scale.max)
      : PAD_TOP + PLOT_HEIGHT;

  const labelStep = points.length > 8 ? Math.ceil(points.length / 6) : 1;

  const ariaSummary = useMemo(() => {
    const first = points[0];
    const last = points[points.length - 1];
    if (first === undefined || last === undefined) {
      return `${accountName} balance trend chart.`;
    }
    return `${accountName} balance trend from ${first.fullLabel} (${formatRupiah(first.balance)}) to ${last.fullLabel} (${formatRupiah(last.balance)}).`;
  }, [points, accountName]);

  return (
    <div className="rounded-card border-2 border-line bg-surface p-3.5">
      <div className="mb-2 flex items-center justify-between gap-2">
        <HeadingTag className="font-display text-sm font-semibold text-ink">Balance Trend</HeadingTag>
        <span className="font-mono text-xs text-ink-muted tabular-nums">
          {String(points.length)} points
        </span>
      </div>
      <svg
        role="img"
        aria-label={ariaSummary}
        viewBox={`0 0 ${String(CHART_WIDTH)} ${String(CHART_HEIGHT)}`}
        className="h-auto w-full overflow-visible"
      >
        {scale.ticks.map((tick) => {
          const y = mapY(tick, scale.min, scale.max);
          return (
            <g key={tick}>
              <line
                x1={PAD_LEFT}
                y1={y}
                x2={CHART_WIDTH - PAD_RIGHT}
                y2={y}
                stroke="var(--border-subtle)"
                strokeWidth={1.25}
                strokeDasharray="4 4"
              />
              <text
                x={PAD_LEFT - 8}
                y={y + 4}
                textAnchor="end"
                fill="var(--text-muted)"
                className="font-mono text-[11px] tabular-nums"
              >
                {formatCompactRupiah(tick)}
              </text>
            </g>
          );
        })}

        <line
          x1={PAD_LEFT}
          y1={zeroY}
          x2={CHART_WIDTH - PAD_RIGHT}
          y2={zeroY}
          stroke="var(--border-strong)"
          strokeWidth={1.5}
        />

        {coords.length > 1 ? (
          <polyline
            fill="none"
            stroke="var(--semantic-income)"
            strokeWidth={2.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            points={polylinePoints}
          />
        ) : null}

        {coords.map(({ point, x, y }, idx) => {
          const showLabel = idx === 0 || idx === coords.length - 1 || idx % labelStep === 0;
          return (
            <g key={point.key}>
              <circle
                cx={x}
                cy={y}
                r={3.5}
                fill="var(--bg-surface)"
                stroke="var(--keyline-ink)"
                strokeWidth={1.75}
              />
              {showLabel ? (
                <text
                  x={x}
                  y={CHART_HEIGHT - 8}
                  textAnchor="middle"
                  fill="var(--text-muted)"
                  className="font-mono text-[11px] font-semibold tabular-nums"
                >
                  {point.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

export function AccountDetailView({
  account,
  onEditAccount,
  onBack,
  onSelectTx,
}: AccountDetailViewProps) {
  const { openEntry, mutationVersion } = useEntry();
  const [view, setView] = useState<AccountLedgerView>('daily');
  const [monthAnchor, setMonthAnchor] = useState<string>(() => jakartaMonth());
  const [yearAnchor, setYearAnchor] = useState<number>(() => Number(jakartaMonth().slice(0, 4)));
  const [showChart, setShowChart] = useState(false);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  const anchor = view === 'daily' ? monthAnchor : view === 'monthly' ? String(yearAnchor) : undefined;

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });

    Promise.all([
      api.accounts.ledger(
        account.id,
        anchor === undefined ? { view } : { view, anchor },
        { signal: controller.signal },
      ),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
    ])
      .then(([ledger, categories, accountsResult]) => {
        const accountNames = new Map<string, string>(
          accountsResult.accounts.map((acc) => [acc.id, acc.name]),
        );
        setState({
          status: 'ready',
          data: { ledger, categories, accountNames },
        });
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setState({ status: 'error', message: errorMessage(err) });
      });

    return () => {
      controller.abort();
    };
  }, [account.id, view, anchor, mutationVersion, attempt]);

  const liveAccount = state.status === 'ready' ? state.data.ledger.account : account;

  const categoryMap = useMemo(
    () => (state.status === 'ready' ? buildCategoryMap(state.data.categories) : new Map<string, CategoryMeta>()),
    [state],
  );

  const openingEntryInMonth = useMemo(() => {
    if (
      liveAccount.initialBalance !== 0 &&
      liveAccount.initialBalanceDate !== null &&
      liveAccount.initialBalanceDate.startsWith(`${monthAnchor}-`)
    ) {
      return {
        date: liveAccount.initialBalanceDate,
        amount: liveAccount.initialBalance,
      };
    }
    return null;
  }, [liveAccount.initialBalance, liveAccount.initialBalanceDate, monthAnchor]);

  const dayGroups = useMemo(
    () =>
      state.status === 'ready' && view === 'daily'
        ? groupByDate(state.data.ledger.transactions, liveAccount.id, openingEntryInMonth)
        : [],
    [state, view, liveAccount.id, openingEntryInMonth],
  );

  const trendPoints = useMemo<TrendPoint[]>(() => {
    if (state.status !== 'ready') return [];
    if (view === 'daily') {
      return buildDailyTrend(dayGroups, state.data.ledger.summary.balance, monthAnchor);
    }
    return buildPeriodTrend(state.data.ledger.items, view);
  }, [state, view, dayGroups, monthAnchor]);

  const handleOpenTx = (txId: string): void => {
    if (onSelectTx !== undefined) {
      onSelectTx(txId);
    } else {
      openEntry({ mode: 'edit', transactionId: txId });
    }
  };

  const stepPeriod = (delta: number): void => {
    if (view === 'daily') {
      setMonthAnchor((current) => addMonths(current, delta));
    } else if (view === 'monthly') {
      setYearAnchor((current) => current + delta);
    }
  };

  return (
    <section
      aria-label={`${liveAccount.name} ledger`}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-canvas"
    >
      <header className="flex shrink-0 flex-col gap-2.5 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {onBack !== undefined ? (
              <Button variant="ghost" size="icon" aria-label="Back to accounts" onClick={onBack}>
                <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            ) : null}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                {onBack !== undefined ? (
                  <h1 className="truncate font-display text-[21px] leading-tight font-semibold text-ink">
                    {liveAccount.name}
                  </h1>
                ) : (
                  <h2 className="truncate font-display text-lg font-semibold text-ink">
                    {liveAccount.name}
                  </h2>
                )}
                {!liveAccount.isOnBudget ? (
                  <RibbonBadge tone="available">Off-Budget</RibbonBadge>
                ) : null}
                {liveAccount.isHidden ? (
                  <RibbonBadge tone="warning" archived>
                    Hidden
                  </RibbonBadge>
                ) : null}
              </div>
              <p className="truncate text-xs font-semibold text-ink-muted">
                {liveAccount.groupName}
                {liveAccount.note.trim().length > 0 ? ` · ${liveAccount.note}` : ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              aria-label="Toggle balance chart"
              aria-pressed={showChart}
              onClick={() => {
                setShowChart((current) => !current);
              }}
              className={cx(
                'inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-1.5 rounded-control border-[1.5px] px-2.5 text-xs font-bold md:min-h-9 md:min-w-9',
                'transition-[border-color,background-color] duration-120 ease-out',
                showChart
                  ? 'border-keyline bg-fill-warning text-ribbon-ink'
                  : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
              )}
            >
              <TrendingUp size={16} strokeWidth={1.75} aria-hidden="true" />
              <span className="hidden sm:inline">Chart</span>
            </button>
            <Button
              variant="outline"
              size="icon"
              aria-label={`Edit ${liveAccount.name}`}
              onClick={() => {
                onEditAccount(liveAccount);
              }}
            >
              <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="tablist" aria-label="Account ledger views" className="flex items-center gap-1.5">
            {VIEW_TABS.map((tab) => {
              const active = tab.id === view;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setView(tab.id);
                  }}
                  className={cx(
                    'min-h-11 shrink-0 cursor-pointer rounded-full border-[1.5px] px-3 text-xs font-bold md:min-h-8',
                    'transition-[border-color,background-color] duration-120 ease-out',
                    active
                      ? 'border-keyline bg-fill-warning text-ribbon-ink'
                      : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {view !== 'annually' ? (
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label={view === 'daily' ? 'Previous month' : 'Previous year'}
                onClick={() => {
                  stepPeriod(-1);
                }}
              >
                <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
              </Button>
              <span className="min-w-[6.5rem] text-center font-mono text-sm font-semibold text-ink tabular-nums">
                {view === 'daily' ? formatMonthLabel(monthAnchor) : String(yearAnchor)}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={view === 'daily' ? 'Next month' : 'Next year'}
                onClick={() => {
                  stepPeriod(1);
                }}
              >
                <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <span className="font-mono text-xs font-semibold text-ink-muted tabular-nums">
              All Years
            </span>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-4 p-4 pb-24 md:p-5 md:pb-6">
        {state.status === 'error' ? (
          <div className="flex flex-col items-start gap-3 rounded-card border-2 border-line bg-surface p-4">
            <p className="text-sm font-bold text-expense">{state.message}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setAttempt((value) => value + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : state.status === 'loading' ? (
          <div className="flex flex-col gap-3" aria-busy="true">
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
            </div>
            <div className="h-44 rounded-card border-2 border-line bg-surface" />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              <StatCard label="Deposit" amount={state.data.ledger.summary.deposit} tone="income" />
              <StatCard label="Withdrawal" amount={state.data.ledger.summary.withdrawal} tone="expense" />
              <StatCard label="Total" amount={state.data.ledger.summary.total} tone="auto" signed />
              <StatCard
                label="Balance"
                amount={state.data.ledger.summary.balance}
                tone={state.data.ledger.summary.balance < 0 ? 'expense' : 'neutral'}
              />
            </div>

            {showChart ? (
              <InlineTrendChart
                points={trendPoints}
                accountName={liveAccount.name}
                headingLevel={onBack !== undefined ? 'h2' : 'h3'}
              />
            ) : null}

            {view === 'daily' ? (
              dayGroups.length === 0 ? (
                <div className="flex flex-col items-start gap-3 rounded-card border-2 border-line bg-surface p-5">
                  <p className="text-sm font-bold text-ink">
                    No activity for {formatMonthLabel(monthAnchor)}
                  </p>
                  <p className="text-xs text-ink-muted">
                    Transactions recorded against {liveAccount.name} appear here chronologically.
                  </p>
                  <Button
                    variant="solid"
                    tone="available"
                    size="sm"
                    onClick={() => {
                      openEntry({ mode: 'new' });
                    }}
                  >
                    <Plus size={15} strokeWidth={1.75} aria-hidden="true" />
                    New Entry
                  </Button>
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {dayGroups.map((group) => (
                    <div
                      key={group.txDate}
                      className="overflow-hidden rounded-card border-2 border-line bg-surface"
                    >
                      <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-rail px-3.5 py-2">
                        <span className="font-mono text-xs font-bold text-ink-secondary tabular-nums">
                          {formatDayLabel(group.txDate)}
                        </span>
                        <AmountText amount={group.net} tone="auto" signed />
                      </div>
                      <ul className="divide-y divide-line">
                        {group.transactions.map((tx) => {
                          const delta = accountTxDelta(tx, liveAccount.id);
                          const tone = accountTxTone(delta);
                          const category =
                            tx.categoryId !== null ? categoryMap.get(tx.categoryId) : undefined;
                          const isOutgoingTransfer =
                            tx.type === 'transfer' && tx.accountId === liveAccount.id;
                          const counterpartyId =
                            tx.type === 'transfer'
                              ? isOutgoingTransfer
                                ? tx.toAccountId
                                : tx.accountId
                              : null;
                          const counterpartyName =
                            counterpartyId !== null
                              ? (state.data.accountNames.get(counterpartyId) ?? 'Account')
                              : null;

                          const primaryTitle =
                            tx.note.trim().length > 0
                              ? tx.note
                              : tx.isSplitParent
                                ? `Split (${String(tx.splits.length)} items)`
                                : tx.type === 'transfer' && counterpartyName !== null
                                  ? isOutgoingTransfer
                                    ? `Transfer to ${counterpartyName}`
                                    : `Transfer from ${counterpartyName}`
                                  : (category?.label ?? 'Transaction');

                          return (
                            <li key={tx.id}>
                              <button
                                type="button"
                                onClick={() => {
                                  handleOpenTx(tx.id);
                                }}
                                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors duration-120 hover:bg-elevated"
                              >
                                <div className="flex min-w-0 flex-1 flex-col gap-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {tx.isSplitParent ? (
                                      <RibbonBadge tone="transfer">
                                        Split · {String(tx.splits.length)} cats
                                      </RibbonBadge>
                                    ) : tx.type === 'transfer' ? (
                                      <RibbonBadge tone="transfer">
                                        {isOutgoingTransfer ? 'Transfer Out' : 'Transfer In'}
                                      </RibbonBadge>
                                    ) : category !== undefined ? (
                                      <RibbonBadge
                                        colorKey={category.colorKey}
                                        colorName={category.colorName}
                                        archived={category.isArchived}
                                      >
                                        {category.label}
                                      </RibbonBadge>
                                    ) : (
                                      <RibbonBadge tone="warning">Uncategorized</RibbonBadge>
                                    )}
                                    <span className="truncate text-[13px] font-bold text-ink">
                                      {primaryTitle}
                                    </span>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-ink-muted">
                                    <span className="font-mono tabular-nums">
                                      {formatTime(tx.occurredAt)}
                                    </span>
                                    {tx.type === 'transfer' && counterpartyName !== null ? (
                                      <span className="inline-flex items-center gap-1">
                                        <ArrowRight size={12} strokeWidth={1.75} aria-hidden="true" />
                                        {isOutgoingTransfer
                                          ? counterpartyName
                                          : `${counterpartyName} to ${liveAccount.name}`}
                                      </span>
                                    ) : null}
                                    {isOutgoingTransfer && tx.feeAmount > 0 ? (
                                      <span className="font-mono text-expense tabular-nums">
                                        Fee {formatRupiah(tx.feeAmount)}
                                      </span>
                                    ) : null}
                                    {tx.description.trim().length > 0 ? (
                                      <span className="truncate">{tx.description}</span>
                                    ) : null}
                                  </div>
                                </div>

                                <div className="shrink-0 text-right">
                                  <AmountText amount={delta} tone={tone} signed />
                                </div>
                              </button>
                            </li>
                          );
                        })}
                        {group.openingBalance !== null ? (
                          <li className="flex min-h-11 items-center justify-between gap-3 bg-canvas/50 px-3.5 py-2.5">
                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <RibbonBadge tone="available">Opening Balance</RibbonBadge>
                                <span className="truncate text-[13px] font-bold text-ink">
                                  Starting balance
                                </span>
                              </div>
                              <div className="text-xs font-semibold text-ink-muted">
                                Initial equity · Not counted as period income
                              </div>
                            </div>
                            <div className="shrink-0 text-right">
                              <AmountText
                                amount={group.openingBalance}
                                tone={accountTxTone(group.openingBalance)}
                                signed
                              />
                            </div>
                          </li>
                        ) : null}
                      </ul>
                    </div>
                  ))}
                </div>
              )
            ) : (
              <div className="overflow-x-auto rounded-card border-2 border-line bg-surface">
                <table className="w-full border-collapse text-left text-[13px]">
                  <thead>
                    <tr className="border-b-2 border-line bg-rail text-[11px] font-bold text-ink-muted">
                      <th scope="col" className="px-3.5 py-2.5">
                        {view === 'monthly' ? 'Month' : 'Year'}
                      </th>
                      <th scope="col" className="px-3 py-2.5 text-right">
                        Deposit
                      </th>
                      <th scope="col" className="px-3 py-2.5 text-right">
                        Withdrawal
                      </th>
                      <th scope="col" className="px-3 py-2.5 text-right">
                        Total
                      </th>
                      <th scope="col" className="px-3.5 py-2.5 text-right">
                        Balance
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.data.ledger.items.map((item) => (
                      <tr
                        key={item.period}
                        className="border-b border-line last:border-b-0 transition-colors duration-120 hover:bg-elevated"
                      >
                        <th scope="row" className="p-0">
                          <button
                            type="button"
                            onClick={() => {
                              if (view === 'monthly') {
                                setMonthAnchor(item.period);
                                setView('daily');
                              } else {
                                const parsedYear = Number(item.period);
                                if (Number.isInteger(parsedYear)) {
                                  setYearAnchor(parsedYear);
                                  setView('monthly');
                                }
                              }
                            }}
                            className="flex min-h-11 w-full cursor-pointer items-center px-3.5 py-2 text-left font-mono text-xs font-semibold text-ink tabular-nums"
                          >
                            {view === 'monthly' ? formatMonthLabel(item.period) : item.period}
                          </button>
                        </th>
                        <td className="px-3 py-2.5 text-right">
                          <AmountText amount={item.deposit} tone="income" />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <AmountText amount={item.withdrawal} tone="expense" />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <AmountText amount={item.total} tone="auto" signed />
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <AmountText
                            amount={item.balance}
                            tone={item.balance < 0 ? 'expense' : 'neutral'}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
