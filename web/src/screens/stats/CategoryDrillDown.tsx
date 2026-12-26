import type { CategoryType } from '@granary/shared';
import { ArrowLeft, ArrowRightLeft, ChevronRight, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import {
  api,
  errorMessage,
  isAbortError,
  type CategoryDrillDownResult,
  type DrillDownDayGroup,
  type DrillDownMonthPoint,
  type DrillDownTxItem,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import {
  formatCompactRupiah,
  formatDayLabel,
  formatMonthLabel,
  formatRupiah,
  formatTime,
  ribbonColorFor,
} from '../../lib/format';

export interface CategoryDrillDownProps {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categoryIcon?: string | null;
  readonly type: CategoryType;
  readonly anchorDate: string;
  readonly onClose: () => void;
  readonly onSelectTx?: (id: string) => void;
  readonly variant?: 'panel' | 'page';
}

type SubcategoryFilter =
  | { readonly kind: 'all' }
  | { readonly kind: 'other' }
  | { readonly kind: 'subcategory'; readonly id: string };

const FILTER_ALL: SubcategoryFilter = { kind: 'all' };
const FILTER_OTHER: SubcategoryFilter = { kind: 'other' };

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

const CHART_WIDTH = 560;
const CHART_HEIGHT = 216;
const PAD_LEFT = 62;
const PAD_RIGHT = 20;
const PAD_TOP = 24;
const PAD_BOTTOM = 34;

function shortMonthName(monthStr: string): string {
  const monthIndex = Number(monthStr.slice(5, 7)) - 1;
  return SHORT_MONTHS[monthIndex] ?? monthStr.slice(5, 7);
}

function computeNiceCeiling(rawMax: number): number {
  if (rawMax <= 0) return 100_000;
  const magnitude = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const normalized = rawMax / magnitude;
  let multiplier: number;
  if (normalized <= 1) {
    multiplier = 1;
  } else if (normalized <= 2) {
    multiplier = 2;
  } else if (normalized <= 2.5) {
    multiplier = 2.5;
  } else if (normalized <= 5) {
    multiplier = 5;
  } else {
    multiplier = 10;
  }
  return Math.ceil(multiplier * magnitude);
}

interface TrendLineChartProps {
  readonly categoryName: string;
  readonly filterLabel: string;
  readonly type: CategoryType;
  readonly points: readonly DrillDownMonthPoint[];
  readonly parentPoints: readonly DrillDownMonthPoint[];
  readonly showParentReference: boolean;
  readonly fixedMax: number;
}

function TrendLineChart({
  categoryName,
  filterLabel,
  type,
  points,
  parentPoints,
  showParentReference,
  fixedMax,
}: TrendLineChartProps) {
  const [activeIndex, setActiveIndex] = useState<number>(() => Math.max(0, points.length - 1));

  const clampedIndex = Math.min(activeIndex, Math.max(0, points.length - 1));
  const activePoint = points[clampedIndex];

  const plotWidth = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotHeight = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;
  const baselineY = PAD_TOP + plotHeight;
  const yCeiling = computeNiceCeiling(fixedMax);
  const lineColor = type === 'income' ? 'var(--semantic-income)' : 'var(--semantic-expense)';

  const xForIndex = (index: number, count: number): number => {
    if (count <= 1) return PAD_LEFT + plotWidth / 2;
    return PAD_LEFT + (index / (count - 1)) * plotWidth;
  };

  const yForAmount = (amount: number): number => {
    if (yCeiling <= 0) return baselineY;
    const clamped = Math.max(0, Math.min(amount, yCeiling));
    return baselineY - (clamped / yCeiling) * plotHeight;
  };

  const coords = points.map((point, index) => ({
    point,
    x: xForIndex(index, points.length),
    y: yForAmount(point.amount),
  }));

  const parentCoords = parentPoints.map((point, index) => ({
    x: xForIndex(index, parentPoints.length),
    y: yForAmount(point.amount),
  }));

  const polylinePoints = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const parentPolylinePoints = parentCoords
    .map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(' ');

  const areaPath =
    coords.length >= 2
      ? (() => {
          const first = coords[0];
          const last = coords[coords.length - 1];
          if (first === undefined || last === undefined) return '';
          const lineSegments = coords
            .map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
            .join(' ');
          return `${lineSegments} L${last.x.toFixed(1)} ${baselineY.toFixed(1)} L${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;
        })()
      : '';

  const yTicks = [0, Math.round(yCeiling / 2), yCeiling];

  const firstMonth = points[0]?.month;
  const lastMonth = points[points.length - 1]?.month;
  const peakPoint = points.reduce<DrillDownMonthPoint | undefined>(
    (best, current) => (best === undefined || current.amount > best.amount ? current : best),
    undefined,
  );

  const ariaSummary = `${categoryName} (${filterLabel}) 8-month ${type} trend from ${
    firstMonth !== undefined ? formatMonthLabel(firstMonth) : ''
  } to ${lastMonth !== undefined ? formatMonthLabel(lastMonth) : ''}. Peak: ${
    peakPoint !== undefined ? `${formatMonthLabel(peakPoint.month)} ${formatRupiah(peakPoint.amount)}` : 'Rp 0'
  }.`;

  const activeCoord = coords[clampedIndex];

  return (
    <div className="flex flex-col gap-2 rounded-card border-2 border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-ink-secondary">8-Month Trend</span>
          {showParentReference ? (
            <span className="text-[11px] font-bold text-ink-muted">(fixed scale vs All)</span>
          ) : null}
        </div>
        {activePoint !== undefined ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="font-mono font-semibold text-ink-secondary tabular-nums">
              {formatMonthLabel(activePoint.month)}
            </span>
            <AmountText
              amount={activePoint.amount}
              tone={type === 'income' ? 'income' : 'expense'}
              size="row"
            />
            <span className="font-mono text-[11px] text-ink-muted tabular-nums">
              ({String(activePoint.transactionCount)} tx)
            </span>
          </div>
        ) : null}
      </div>

      <svg
        viewBox={`0 0 ${String(CHART_WIDTH)} ${String(CHART_HEIGHT)}`}
        className="h-auto w-full select-none"
        role="img"
        aria-label={ariaSummary}
      >
        <title>{ariaSummary}</title>

        {yTicks.map((tick) => {
          const y = yForAmount(tick);
          const isBase = tick === 0;
          return (
            <g key={tick}>
              <line
                x1={PAD_LEFT}
                y1={y}
                x2={CHART_WIDTH - PAD_RIGHT}
                y2={y}
                stroke={isBase ? 'var(--border-strong)' : 'var(--border-subtle)'}
                strokeWidth={isBase ? 1.5 : 1}
                strokeDasharray={isBase ? undefined : '4 4'}
              />
              <text
                x={PAD_LEFT - 8}
                y={y + 4}
                textAnchor="end"
                fill="var(--text-muted)"
                fontSize="11"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
                fontWeight="600"
                className="tabular-nums"
              >
                {formatCompactRupiah(tick)}
              </text>
            </g>
          );
        })}

        {showParentReference && parentCoords.length >= 2 ? (
          <polyline
            points={parentPolylinePoints}
            fill="none"
            stroke="var(--border-strong)"
            strokeWidth="1.5"
            strokeDasharray="4 4"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}

        {areaPath !== '' ? <path d={areaPath} fill={lineColor} fillOpacity="0.1" /> : null}

        {coords.length >= 2 ? (
          <polyline
            points={polylinePoints}
            fill="none"
            stroke={lineColor}
            strokeWidth="2.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null}

        {activeCoord !== undefined ? (
          <line
            x1={activeCoord.x}
            y1={PAD_TOP}
            x2={activeCoord.x}
            y2={baselineY}
            stroke="var(--border-strong)"
            strokeWidth="1"
            strokeDasharray="2 3"
          />
        ) : null}

        {coords.map((coord, index) => {
          const isSelected = index === clampedIndex;
          return (
            <g key={coord.point.month}>
              <text
                x={coord.x}
                y={CHART_HEIGHT - 10}
                textAnchor="middle"
                fill={isSelected ? 'var(--text-primary)' : 'var(--text-muted)'}
                fontSize="11"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
                fontWeight={isSelected ? '700' : '500'}
                className="tabular-nums"
              >
                {shortMonthName(coord.point.month)}
              </text>

              {isSelected ? (
                <text
                  x={Math.max(PAD_LEFT + 22, Math.min(CHART_WIDTH - PAD_RIGHT - 22, coord.x))}
                  y={Math.max(14, coord.y - 11)}
                  textAnchor="middle"
                  fill="var(--text-primary)"
                  fontSize="11"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                  fontWeight="700"
                  className="tabular-nums"
                >
                  {formatCompactRupiah(coord.point.amount)}
                </text>
              ) : null}

              <circle
                cx={coord.x}
                cy={coord.y}
                r={isSelected ? 5.5 : 3.5}
                fill={isSelected ? lineColor : 'var(--bg-surface)'}
                stroke={isSelected ? 'var(--keyline-ink)' : lineColor}
                strokeWidth={isSelected ? 2 : 2}
              />

              <circle
                cx={coord.x}
                cy={coord.y}
                r={18}
                fill="transparent"
                className="cursor-pointer"
                onMouseEnter={() => {
                  setActiveIndex(index);
                }}
                onClick={() => {
                  setActiveIndex(index);
                }}
              >
                <title>
                  {`${formatMonthLabel(coord.point.month)}: ${formatRupiah(coord.point.amount)} (${String(coord.point.transactionCount)} tx)`}
                </title>
              </circle>
            </g>
          );
        })}
      </svg>

      <div
        role="group"
        aria-label="Monthly breakdown selector"
        className="grid grid-cols-4 gap-1 sm:grid-cols-8"
      >
        {points.map((point, index) => {
          const selected = index === clampedIndex;
          return (
            <button
              key={point.month}
              type="button"
              aria-pressed={selected}
              onClick={() => {
                setActiveIndex(index);
              }}
              className={cx(
                'flex min-h-11 cursor-pointer flex-col items-center justify-center rounded-control border-[1.5px] px-1 py-1 text-center transition-colors duration-120 ease-out md:min-h-9',
                selected
                  ? 'border-keyline bg-elevated text-ink'
                  : 'border-line bg-canvas text-ink-muted hover:border-line-strong hover:text-ink',
              )}
            >
              <span className="font-mono text-[11px] font-semibold tabular-nums">
                {shortMonthName(point.month)}
              </span>
              <span className="font-mono text-[11px] font-semibold tabular-nums">
                {formatCompactRupiah(point.amount)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CategoryDrillDown({
  categoryId,
  categoryName,
  categoryIcon = null,
  type,
  anchorDate,
  onClose,
  onSelectTx,
  variant = 'panel',
}: CategoryDrillDownProps) {
  const { openEntry, mutationVersion } = useEntry();
  const anchorMonth = anchorDate.slice(0, 7);

  const [data, setData] = useState<CategoryDrillDownResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [selectedFilter, setSelectedFilter] = useState<SubcategoryFilter>(FILTER_ALL);

  useEffect(() => {
    setSelectedFilter(FILTER_ALL);
  }, [categoryId]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api.stats
      .categoryDrillDown(categoryId, { anchorMonth }, { signal: controller.signal })
      .then((result) => {
        setData(result);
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
  }, [categoryId, anchorMonth, mutationVersion, refreshTick]);

  const subcategoryIdSet = useMemo(() => {
    const ids = new Set<string>();
    if (data !== null) {
      for (const sub of data.subcategories) {
        ids.add(sub.categoryId);
      }
    }
    return ids;
  }, [data]);

  const otherStats = useMemo(() => {
    if (data === null) return { amount: 0, count: 0 };
    let amount = 0;
    let count = 0;
    for (const day of data.dailyFeed) {
      for (const item of day.items) {
        const isSub = item.categoryId !== null && subcategoryIdSet.has(item.categoryId);
        if (!isSub) {
          amount += item.amount;
          count += 1;
        }
      }
    }
    return { amount, count };
  }, [data, subcategoryIdSet]);

  const activeFilterValid = useMemo<SubcategoryFilter>(() => {
    if (selectedFilter.kind !== 'subcategory') return selectedFilter;
    return subcategoryIdSet.has(selectedFilter.id) ? selectedFilter : FILTER_ALL;
  }, [selectedFilter, subcategoryIdSet]);

  const filtered = useMemo(() => {
    if (data === null) {
      return {
        trend: [] as readonly DrillDownMonthPoint[],
        dailyFeed: [] as readonly DrillDownDayGroup[],
        totalAmount: 0,
        currentMonthAmount: 0,
        txCount: 0,
      };
    }

    if (activeFilterValid.kind === 'all') {
      const txCount = data.trend.reduce((sum, p) => sum + p.transactionCount, 0);
      return {
        trend: data.trend,
        dailyFeed: data.dailyFeed,
        totalAmount: data.totalAmount,
        currentMonthAmount: data.currentMonthAmount,
        txCount,
      };
    }

    const monthAmounts = new Map<string, number>();
    const monthCounts = new Map<string, number>();
    for (const point of data.trend) {
      monthAmounts.set(point.month, 0);
      monthCounts.set(point.month, 0);
    }

    const nextFeed: DrillDownDayGroup[] = [];
    let totalAmount = 0;
    let currentMonthAmount = 0;
    let txCount = 0;

    for (const day of data.dailyFeed) {
      const matchedItems = day.items.filter((item) => {
        if (activeFilterValid.kind === 'other') {
          return item.categoryId === null || !subcategoryIdSet.has(item.categoryId);
        }
        return item.categoryId === activeFilterValid.id;
      });
      if (matchedItems.length === 0) continue;

      let dayTotal = 0;
      const monthKey = day.txDate.slice(0, 7);
      for (const item of matchedItems) {
        dayTotal += item.amount;
        totalAmount += item.amount;
        txCount += 1;
        if (monthKey === data.anchorMonth) {
          currentMonthAmount += item.amount;
        }
        monthAmounts.set(monthKey, (monthAmounts.get(monthKey) ?? 0) + item.amount);
        monthCounts.set(monthKey, (monthCounts.get(monthKey) ?? 0) + 1);
      }

      nextFeed.push({
        txDate: day.txDate,
        totalAmount: dayTotal,
        items: matchedItems,
      });
    }

    const nextTrend: DrillDownMonthPoint[] = data.trend.map((point) => ({
      month: point.month,
      amount: monthAmounts.get(point.month) ?? 0,
      transactionCount: monthCounts.get(point.month) ?? 0,
    }));

    return {
      trend: nextTrend,
      dailyFeed: nextFeed,
      totalAmount,
      currentMonthAmount,
      txCount,
    };
  }, [data, activeFilterValid, subcategoryIdSet]);

  const fixedMax = useMemo(() => {
    if (data === null) return 0;
    return data.trend.reduce((max, point) => Math.max(max, point.amount), 0);
  }, [data]);

  const activeFilterLabel = useMemo(() => {
    if (activeFilterValid.kind === 'all') return 'All';
    if (activeFilterValid.kind === 'other') return 'Other';
    return data?.subcategories.find((sub) => sub.categoryId === activeFilterValid.id)?.name ?? 'All';
  }, [activeFilterValid, data]);

  const handleSelectTransaction = (tx: DrillDownTxItem): void => {
    const targetId = tx.parentTxId ?? tx.id;
    if (onSelectTx !== undefined) {
      onSelectTx(targetId);
      return;
    }
    openEntry({ mode: 'edit', transactionId: targetId });
  };

  const activeData = data !== null && data.category.id === categoryId ? data : null;

  const displayName = activeData?.category.name ?? categoryName;
  const resolvedIcon = activeData?.category.icon || categoryIcon || null;
  const amountTone = type === 'income' ? 'income' : 'expense';
  const showOtherPill = (activeData?.subcategories.length ?? 0) > 0 || otherStats.count > 0;

  return (
    <section
      aria-label={`${displayName} drill-down`}
      className="flex min-h-0 flex-1 flex-col bg-canvas"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {variant === 'page' ? (
            <>
              <Button variant="ghost" size="sm" onClick={onClose} aria-label="Back to stats">
                <ArrowLeft size={16} strokeWidth={1.75} aria-hidden="true" />
                <span>Back</span>
              </Button>
              <h1 className="truncate font-display text-[21px] leading-tight font-semibold text-ink">
                {displayName}
              </h1>
            </>
          ) : (
            <>
              <RibbonBadge colorKey={categoryId} colorName={resolvedIcon}>
                {displayName}
              </RibbonBadge>
              <span className="hidden font-mono text-xs font-semibold text-ink-muted tabular-nums sm:inline">
                {formatMonthLabel(anchorMonth)}
              </span>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {variant === 'page' ? (
            <RibbonBadge colorKey={categoryId} colorName={resolvedIcon}>
              <span className="font-mono tabular-nums">{formatMonthLabel(anchorMonth)}</span>
            </RibbonBadge>
          ) : (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close drill-down">
              <X size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4 pb-24 md:pb-6">
        {error !== null ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-surface px-3 py-2.5 text-xs font-bold text-expense"
          >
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

        {loading && activeData === null ? (
          <div className="flex flex-col gap-3" role="status" aria-live="polite">
            <div className="h-16 rounded-card border-2 border-line bg-surface" />
            <div className="h-56 rounded-card border-2 border-line bg-surface" />
            <div className="h-32 rounded-card border-2 border-line bg-surface" />
          </div>
        ) : activeData !== null ? (
          <>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="min-w-0 overflow-hidden rounded-card border-2 border-line bg-surface px-3.5 py-2.5">
                <div className="truncate text-[11px] font-bold text-ink-muted">
                  {formatMonthLabel(activeData.anchorMonth)}
                </div>
                <div className="mt-1 min-w-0">
                  <AmountText
                    amount={filtered.currentMonthAmount}
                    tone={amountTone}
                    size="kpi"
                    className="block max-w-full truncate"
                  />
                </div>
              </div>
              <div className="min-w-0 overflow-hidden rounded-card border-2 border-line bg-surface px-3.5 py-2.5">
                <div className="truncate text-[11px] font-bold text-ink-muted">
                  8-Month Total ({String(filtered.txCount)} tx)
                </div>
                <div className="mt-1 min-w-0">
                  <AmountText
                    amount={filtered.totalAmount}
                    tone="neutral"
                    size="kpi"
                    className="block max-w-full truncate"
                  />
                </div>
              </div>
            </div>

            <div
              role="group"
              aria-label="Filter by subcategory"
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                aria-pressed={activeFilterValid.kind === 'all'}
                onClick={() => {
                  setSelectedFilter(FILTER_ALL);
                }}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3 text-xs font-bold transition-colors duration-120 ease-out md:min-h-8',
                  activeFilterValid.kind === 'all'
                    ? 'border-keyline bg-fill-warning text-ribbon-ink'
                    : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
                )}
              >
                <span>All</span>
                <span className="font-mono text-[11px] tabular-nums">
                  {formatCompactRupiah(activeData.totalAmount)}
                </span>
              </button>

              {activeData.subcategories.map((sub) => {
                const active =
                  activeFilterValid.kind === 'subcategory' &&
                  activeFilterValid.id === sub.categoryId;
                return (
                  <button
                    key={sub.categoryId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setSelectedFilter({ kind: 'subcategory', id: sub.categoryId });
                    }}
                    className={cx(
                      'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3 text-xs font-bold transition-colors duration-120 ease-out md:min-h-8',
                      active
                        ? 'border-keyline text-ribbon-ink'
                        : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
                    )}
                    style={
                      active
                        ? { background: ribbonColorFor(sub.categoryId, sub.icon || null) }
                        : undefined
                    }
                  >
                    <span>{sub.name}</span>
                    <span className="font-mono text-[11px] tabular-nums">
                      {formatCompactRupiah(sub.amount)}
                    </span>
                  </button>
                );
              })}

              {showOtherPill ? (
                <button
                  type="button"
                  aria-pressed={activeFilterValid.kind === 'other'}
                  onClick={() => {
                    setSelectedFilter(FILTER_OTHER);
                  }}
                  className={cx(
                    'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-3 text-xs font-bold transition-colors duration-120 ease-out md:min-h-8',
                    activeFilterValid.kind === 'other'
                      ? 'border-keyline bg-fill-warning text-ribbon-ink'
                      : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
                  )}
                >
                  <span>Other</span>
                  <span className="font-mono text-[11px] tabular-nums">
                    {formatCompactRupiah(otherStats.amount)}
                  </span>
                </button>
              ) : null}
            </div>

            <TrendLineChart
              categoryName={displayName}
              filterLabel={activeFilterLabel}
              type={type}
              points={filtered.trend}
              parentPoints={activeData.trend}
              showParentReference={activeFilterValid.kind !== 'all'}
              fixedMax={fixedMax}
            />

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <h2 className="font-display text-base font-semibold text-ink">
                  Transactions
                </h2>
                <span className="font-mono text-xs text-ink-muted tabular-nums">
                  {activeData.from} – {activeData.to}
                </span>
              </div>

              {filtered.dailyFeed.length === 0 ? (
                <div className="rounded-card border-2 border-line bg-surface px-4 py-6 text-center text-sm text-ink-secondary">
                  No matching transactions for {activeFilterLabel} in this 8-month window.
                </div>
              ) : (
                <div className="flex flex-col gap-2.5">
                  {filtered.dailyFeed.map((dayGroup) => (
                    <div
                      key={dayGroup.txDate}
                      className="overflow-hidden rounded-card border-2 border-line bg-surface"
                    >
                      <div className="flex items-center justify-between gap-2 border-b border-line bg-rail px-3.5 py-2">
                        <span className="font-mono text-xs font-semibold text-ink-secondary tabular-nums">
                          {formatDayLabel(dayGroup.txDate)}
                        </span>
                        <AmountText
                          amount={dayGroup.totalAmount}
                          tone={amountTone}
                          size="row"
                        />
                      </div>

                      <div className="divide-y divide-line">
                        {dayGroup.items.map((tx) => {
                          const titleText =
                            tx.note.trim() !== ''
                              ? tx.note
                              : tx.isTransferFee
                                ? 'Transfer Fee'
                                : tx.categoryName;
                          const accountLabel =
                            tx.type === 'transfer' && tx.toAccountName !== null
                              ? `${tx.accountName} -> ${tx.toAccountName}`
                              : tx.accountName;

                          return (
                            <button
                              key={`${tx.id}-${tx.isTransferFee ? 'fee' : 'main'}`}
                              type="button"
                              onClick={() => {
                                handleSelectTransaction(tx);
                              }}
                              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors duration-120 ease-out hover:bg-elevated"
                            >
                              <div className="flex min-w-0 flex-1 flex-col gap-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate text-sm font-bold text-ink">
                                    {titleText}
                                  </span>
                                  {tx.parentTxId !== null ? (
                                    <RibbonBadge tone="transfer">Split</RibbonBadge>
                                  ) : null}
                                  {tx.isTransferFee ? (
                                    <RibbonBadge tone="warning">Fee</RibbonBadge>
                                  ) : null}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                                  <span className="font-mono tabular-nums">
                                    {formatTime(tx.occurredAt)}
                                  </span>
                                  {tx.categoryId !== null && tx.categoryId !== categoryId ? (
                                    <span>· {tx.categoryName}</span>
                                  ) : null}
                                  <span className="inline-flex items-center gap-1">
                                    <span aria-hidden="true">·</span>
                                    {tx.type === 'transfer' ? (
                                      <ArrowRightLeft
                                        size={12}
                                        strokeWidth={1.75}
                                        aria-hidden="true"
                                      />
                                    ) : null}
                                    <span>{accountLabel}</span>
                                  </span>
                                </div>
                              </div>

                              <div className="flex shrink-0 items-center gap-1.5">
                                <AmountText
                                  amount={tx.amount}
                                  tone={amountTone}
                                  size="row"
                                />
                                <ChevronRight
                                  size={16}
                                  strokeWidth={1.75}
                                  className="text-ink-muted"
                                  aria-hidden="true"
                                />
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
