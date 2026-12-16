import {
  addDays,
  addMonths,
  daysInMonth,
  formatDateParts,
  jakartaDate,
  jakartaMonth,
  monthBounds,
  parseDateParts,
  type CategoryType,
  type StatsQueryInput,
} from '@granary/shared';
import { ChevronLeft, ChevronRight, PieChart } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import {
  api,
  errorMessage,
  isAbortError,
  type StatsCategoryRow,
  type StatsResult,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import {
  formatDayLabel,
  formatMonthLabel,
  formatRupiah,
  ribbonColorFor,
} from '../../lib/format';
import { CategoryDrillDown } from './CategoryDrillDown';

export interface StatsScreenProps {
  readonly onSelectTx?: (id: string) => void;
}

type StatsMode = StatsQueryInput['mode'];

interface SelectedCategory {
  readonly id: string;
  readonly name: string;
}

const MODE_OPTIONS: readonly { readonly id: StatsMode; readonly label: string }[] = [
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'annually', label: 'Annually' },
  { id: 'period', label: 'Period' },
];

const DESKTOP_MEDIA = '(min-width: 768px)';

function subscribeDesktop(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const mq = window.matchMedia(DESKTOP_MEDIA);
  mq.addEventListener('change', callback);
  return () => {
    mq.removeEventListener('change', callback);
  };
}

function getDesktopSnapshot(): boolean {
  return typeof window !== 'undefined' && window.matchMedia(DESKTOP_MEDIA).matches;
}

function useIsDesktop(): boolean {
  return useSyncExternalStore(subscribeDesktop, getDesktopSnapshot, () => true);
}

function weekBoundsFor(anchor: string): { from: string; to: string } {
  const { year, month, day } = parseDateParts(anchor);
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const offsetFromMonday = (dow + 6) % 7;
  const from = addDays(anchor, -offsetFromMonday);
  return { from, to: addDays(from, 6) };
}

function stepAnchorDate(anchor: string, mode: StatsMode, delta: number): string {
  if (mode === 'weekly') {
    return addDays(anchor, delta * 7);
  }
  const { day } = parseDateParts(anchor);
  const monthDelta = mode === 'annually' ? delta * 12 : delta;
  const nextMonth = addMonths(anchor.slice(0, 7), monthDelta);
  const nextYear = Number(nextMonth.slice(0, 4));
  const nextMonthNum = Number(nextMonth.slice(5, 7));
  const clampedDay = Math.min(day, daysInMonth(nextYear, nextMonthNum));
  return formatDateParts(nextYear, nextMonthNum, clampedDay);
}

function formatPeriodHeading(mode: StatsMode, anchor: string, from: string, to: string): string {
  if (mode === 'weekly') {
    const range = weekBoundsFor(anchor);
    const fromShort = formatDayLabel(range.from).replace(/^[A-Za-z]+\s+/, '');
    const toShort = formatDayLabel(range.to).replace(/^[A-Za-z]+\s+/, '');
    const fromParts = fromShort.split(' ');
    const toParts = toShort.split(' ');
    if (fromParts[1] !== undefined && fromParts[1] === toParts[1] && fromParts[0] !== undefined) {
      return `${fromParts[0]}–${toShort}`;
    }
    return `${fromShort}–${toShort}`;
  }
  if (mode === 'monthly') {
    return formatMonthLabel(anchor.slice(0, 7));
  }
  if (mode === 'annually') {
    return anchor.slice(0, 4);
  }
  if (from !== '' && to !== '') {
    return `${from} – ${to}`;
  }
  return 'Custom Period';
}

function categoryKey(cat: StatsCategoryRow): string {
  return cat.categoryId ?? `__uncat__:${cat.name}`;
}

interface DonutSliceGeometry {
  readonly key: string;
  readonly category: StatsCategoryRow;
  readonly color: string;
  readonly startAngle: number;
  readonly endAngle: number;
  readonly isFullCircle: boolean;
}

const DONUT_SIZE = 240;
const DONUT_CENTER = 120;
const DONUT_INNER_R = 64;
const DONUT_OUTER_R = 96;
const DONUT_ACTIVE_OUTER_R = 102;

function polarToCartesian(
  cxVal: number,
  cyVal: number,
  radius: number,
  angleRad: number,
): { x: number; y: number } {
  return {
    x: cxVal + radius * Math.cos(angleRad),
    y: cyVal + radius * Math.sin(angleRad),
  };
}

function describeDonutSlice(
  cxVal: number,
  cyVal: number,
  innerR: number,
  outerR: number,
  startAngle: number,
  endAngle: number,
): string {
  const outerStart = polarToCartesian(cxVal, cyVal, outerR, startAngle);
  const outerEnd = polarToCartesian(cxVal, cyVal, outerR, endAngle);
  const innerEnd = polarToCartesian(cxVal, cyVal, innerR, endAngle);
  const innerStart = polarToCartesian(cxVal, cyVal, innerR, startAngle);
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;

  return [
    `M ${outerStart.x.toFixed(2)} ${outerStart.y.toFixed(2)}`,
    `A ${outerR.toFixed(2)} ${outerR.toFixed(2)} 0 ${String(largeArc)} 1 ${outerEnd.x.toFixed(2)} ${outerEnd.y.toFixed(2)}`,
    `L ${innerEnd.x.toFixed(2)} ${innerEnd.y.toFixed(2)}`,
    `A ${innerR.toFixed(2)} ${innerR.toFixed(2)} 0 ${String(largeArc)} 0 ${innerStart.x.toFixed(2)} ${innerStart.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

interface StatsDonutChartProps {
  readonly type: CategoryType;
  readonly totalAmount: number;
  readonly categories: readonly StatsCategoryRow[];
  readonly highlightedKey: string | null;
  readonly selectedCategoryId: string | null;
  readonly onHighlight: (key: string | null) => void;
  readonly onSelectCategory: (cat: StatsCategoryRow) => void;
}

function StatsDonutChart({
  type,
  totalAmount,
  categories,
  highlightedKey,
  selectedCategoryId,
  onHighlight,
  onSelectCategory,
}: StatsDonutChartProps) {
  const slices = useMemo<readonly DonutSliceGeometry[]>(() => {
    if (totalAmount <= 0 || categories.length === 0) return [];
    const positive = categories.filter((cat) => cat.amount > 0);
    if (positive.length === 0) return [];

    const result: DonutSliceGeometry[] = [];
    let angle = -Math.PI / 2;

    for (const cat of positive) {
      const fraction = cat.amount / totalAmount;
      const sweep = fraction * Math.PI * 2;
      const nextAngle = angle + sweep;
      result.push({
        key: categoryKey(cat),
        category: cat,
        color: ribbonColorFor(cat.categoryId ?? cat.name),
        startAngle: angle,
        endAngle: nextAngle,
        isFullCircle: sweep >= Math.PI * 2 - 0.001,
      });
      angle = nextAngle;
    }
    return result;
  }, [totalAmount, categories]);

  const highlightedCategory = useMemo(() => {
    if (highlightedKey === null) return null;
    return categories.find((cat) => categoryKey(cat) === highlightedKey) ?? null;
  }, [highlightedKey, categories]);

  const typeLabel = type === 'income' ? 'Income' : 'Expenses';
  const topSlice = categories[0];
  const ariaSummary =
    totalAmount > 0 && topSlice !== undefined
      ? `${typeLabel} breakdown totaling ${formatRupiah(totalAmount)} across ${String(categories.length)} categor${
          categories.length === 1 ? 'y' : 'ies'
        }. Largest: ${topSlice.name} at ${topSlice.percentage.toFixed(1)}% (${formatRupiah(topSlice.amount)}).`
      : `No ${typeLabel.toLowerCase()} recorded in this period.`;

  const amountTone = type === 'income' ? 'income' : 'expense';

  return (
    <div className="flex flex-col items-center gap-3 rounded-card border-2 border-line bg-surface p-4">
      <div className="relative grid size-56 place-items-center sm:size-60">
        <svg
          viewBox={`0 0 ${String(DONUT_SIZE)} ${String(DONUT_SIZE)}`}
          className="size-full select-none"
          role="img"
          aria-label={ariaSummary}
          onMouseLeave={() => {
            onHighlight(null);
          }}
        >
          <title>{ariaSummary}</title>

          {slices.length === 0 ? (
            <circle
              cx={DONUT_CENTER}
              cy={DONUT_CENTER}
              r={(DONUT_INNER_R + DONUT_OUTER_R) / 2}
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth={DONUT_OUTER_R - DONUT_INNER_R}
            />
          ) : (
            slices.map((slice) => {
              const isHighlighted = highlightedKey === slice.key;
              const isSelected =
                slice.category.categoryId !== null &&
                slice.category.categoryId === selectedCategoryId;
              const isActive = isHighlighted || isSelected;
              const isDimmed = highlightedKey !== null && !isHighlighted;
              const drillable = slice.category.categoryId !== null;
              const outerR = isActive ? DONUT_ACTIVE_OUTER_R : DONUT_OUTER_R;
              const sliceLabel = `${slice.category.name}: ${slice.category.percentage.toFixed(1)}% (${formatRupiah(slice.category.amount)})`;

              if (slice.isFullCircle) {
                const ringR = (DONUT_INNER_R + outerR) / 2;
                const ringW = outerR - DONUT_INNER_R;
                return (
                  <g
                    key={slice.key}
                    className={cx(
                      'transition-opacity duration-120 ease-out',
                      drillable && 'cursor-pointer',
                    )}
                    opacity={isDimmed ? 0.45 : 1}
                    onMouseEnter={() => {
                      onHighlight(slice.key);
                    }}
                    onClick={() => {
                      if (drillable) onSelectCategory(slice.category);
                    }}
                  >
                    <title>{sliceLabel}</title>
                    <circle
                      cx={DONUT_CENTER}
                      cy={DONUT_CENTER}
                      r={ringR}
                      fill="none"
                      stroke={slice.color}
                      strokeWidth={ringW}
                    />
                    {isActive ? (
                      <circle
                        cx={DONUT_CENTER}
                        cy={DONUT_CENTER}
                        r={outerR}
                        fill="none"
                        stroke="var(--keyline-ink)"
                        strokeWidth={2}
                      />
                    ) : null}
                  </g>
                );
              }

              return (
                <path
                  key={slice.key}
                  d={describeDonutSlice(
                    DONUT_CENTER,
                    DONUT_CENTER,
                    DONUT_INNER_R,
                    outerR,
                    slice.startAngle,
                    slice.endAngle,
                  )}
                  fill={slice.color}
                  stroke={isActive ? 'var(--keyline-ink)' : 'var(--bg-surface)'}
                  strokeWidth={isActive ? 2 : 1.75}
                  strokeLinejoin="round"
                  opacity={isDimmed ? 0.45 : 1}
                  className={cx(
                    'transition-[opacity] duration-120 ease-out',
                    drillable && 'cursor-pointer',
                  )}
                  onMouseEnter={() => {
                    onHighlight(slice.key);
                  }}
                  onClick={() => {
                    if (drillable) onSelectCategory(slice.category);
                  }}
                >
                  <title>{sliceLabel}</title>
                </path>
              );
            })
          )}
        </svg>

        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center">
          {highlightedCategory !== null ? (
            <>
              <span className="max-w-[7.5rem] truncate text-[11px] font-bold text-ink">
                {highlightedCategory.name}
              </span>
              <AmountText
                amount={highlightedCategory.amount}
                tone={amountTone}
                size="row"
                className="mt-0.5 text-sm font-semibold"
              />
              <span className="mt-0.5 font-mono text-[11px] font-semibold text-ink-secondary tabular-nums">
                {highlightedCategory.percentage.toFixed(1)}%
              </span>
            </>
          ) : (
            <>
              <span className="text-[11px] font-bold text-ink-muted">Total {typeLabel}</span>
              <AmountText
                amount={totalAmount}
                tone={amountTone}
                size="kpi"
                className="mt-0.5 text-[15px]"
              />
              <span className="mt-0.5 font-mono text-[11px] text-ink-muted tabular-nums">
                {String(categories.length)} {categories.length === 1 ? 'category' : 'categories'}
              </span>
            </>
          )}
        </div>
      </div>

      {categories.length > 0 ? (
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {categories.slice(0, 6).map((cat) => {
            const key = categoryKey(cat);
            const active =
              highlightedKey === key ||
              (cat.categoryId !== null && cat.categoryId === selectedCategoryId);
            return (
              <button
                key={key}
                type="button"
                onMouseEnter={() => {
                  onHighlight(key);
                }}
                onMouseLeave={() => {
                  onHighlight(null);
                }}
                onFocus={() => {
                  onHighlight(key);
                }}
                onBlur={() => {
                  onHighlight(null);
                }}
                onClick={() => {
                  if (cat.categoryId !== null) onSelectCategory(cat);
                }}
                disabled={cat.categoryId === null}
                className={cx(
                  'inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full border-[1.5px] px-2.5 text-[11px] font-bold transition-colors duration-120 ease-out disabled:cursor-default md:min-h-8',
                  active
                    ? 'border-keyline bg-elevated text-ink'
                    : 'border-line bg-canvas text-ink-secondary hover:border-line-strong',
                )}
              >
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full border border-keyline"
                  style={{ background: ribbonColorFor(cat.categoryId ?? cat.name) }}
                />
                <span className="max-w-[7rem] truncate">{cat.name}</span>
                <span className="font-mono tabular-nums">{cat.percentage.toFixed(1)}%</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export function StatsScreen({ onSelectTx }: StatsScreenProps) {
  const { mutationVersion } = useEntry();
  const isDesktop = useIsDesktop();

  const [mode, setMode] = useState<StatsMode>('monthly');
  const [type, setType] = useState<CategoryType>('expense');
  const [anchorDate, setAnchorDate] = useState<string>(() => jakartaDate());

  const initialBounds = useMemo(() => monthBounds(jakartaMonth()), []);
  const [periodFrom, setPeriodFrom] = useState<string>(initialBounds.startDate);
  const [periodTo, setPeriodTo] = useState<string>(initialBounds.endDate);

  const [stats, setStats] = useState<StatsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [highlightedKey, setHighlightedKey] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<SelectedCategory | null>(null);
  const [desktopDismissed, setDesktopDismissed] = useState(false);

  const fromInputId = useId();
  const toInputId = useId();

  useEffect(() => {
    if (mode === 'period') {
      if (periodFrom === '' || periodTo === '') return;
      if (periodFrom > periodTo) {
        setError('Start date must be on or before end date.');
        setLoading(false);
        return;
      }
    }

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    const query: StatsQueryInput =
      mode === 'period'
        ? { mode: 'period', type, from: periodFrom, to: periodTo }
        : { mode, type, anchorDate };

    api.stats
      .get(query, { signal: controller.signal })
      .then((result) => {
        setStats(result);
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
  }, [mode, type, anchorDate, periodFrom, periodTo, mutationVersion, refreshTick]);

  const handleStep = useCallback(
    (delta: number) => {
      setAnchorDate((current) => stepAnchorDate(current, mode, delta));
    },
    [mode],
  );

  const handleTypeChange = useCallback((nextType: CategoryType) => {
    setType(nextType);
    setSelectedCategory(null);
    setHighlightedKey(null);
    setDesktopDismissed(false);
  }, []);

  const handleSelectCategory = useCallback((cat: StatsCategoryRow) => {
    if (cat.categoryId === null) return;
    setSelectedCategory({ id: cat.categoryId, name: cat.name });
    setDesktopDismissed(false);
  }, []);

  const handleCloseDrillDown = useCallback(() => {
    setSelectedCategory(null);
    if (isDesktop) {
      setDesktopDismissed(true);
    }
  }, [isDesktop]);

  const currentStats = stats !== null && stats.type === type ? stats : null;

  const firstDrillable = useMemo<SelectedCategory | null>(() => {
    if (currentStats === null) return null;
    const match = currentStats.categories.find((cat) => cat.categoryId !== null);
    if (match === undefined || match.categoryId === null) return null;
    return { id: match.categoryId, name: match.name };
  }, [currentStats]);

  const activeDrillDown: SelectedCategory | null =
    selectedCategory ?? (isDesktop && !desktopDismissed ? firstDrillable : null);

  const drillDownAnchorDate =
    mode === 'period' ? (periodTo !== '' ? periodTo : anchorDate) : (currentStats?.to ?? anchorDate);

  const periodHeading = formatPeriodHeading(mode, anchorDate, periodFrom, periodTo);
  const amountTone = type === 'income' ? 'income' : 'expense';
  const showMobileDrillDown = !isDesktop && selectedCategory !== null;

  if (showMobileDrillDown) {
    return (
      <CategoryDrillDown
        categoryId={selectedCategory.id}
        categoryName={selectedCategory.name}
        type={type}
        anchorDate={drillDownAnchorDate}
        onClose={handleCloseDrillDown}
        onSelectTx={onSelectTx}
        variant="page"
      />
    );
  }

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1.05fr)_minmax(22rem,0.95fr)]">
      <div className="flex min-h-0 min-w-0 flex-col md:border-r-2 md:border-line">
        <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
          {mode === 'period' ? (
            <h1 className="font-display text-[21px] leading-tight font-semibold text-ink">
              Period Stats
            </h1>
          ) : (
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Previous ${mode === 'weekly' ? 'week' : mode === 'annually' ? 'year' : 'month'}`}
                onClick={() => {
                  handleStep(-1);
                }}
              >
                <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
              </Button>
              <h1
                className={cx(
                  'min-w-[7.5rem] text-center font-display text-[21px] leading-tight font-semibold text-ink',
                  mode !== 'monthly' && 'font-mono tabular-nums',
                )}
              >
                {periodHeading}
              </h1>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Next ${mode === 'weekly' ? 'week' : mode === 'annually' ? 'year' : 'month'}`}
                onClick={() => {
                  handleStep(1);
                }}
              >
                <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
              </Button>
            </div>
          )}

          <div
            role="tablist"
            aria-label="Stats period mode"
            className="flex w-full items-center gap-1.5 overflow-x-auto pb-0.5 sm:w-auto sm:pb-0"
          >
            {MODE_OPTIONS.map((option) => {
              const active = option.id === mode;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setMode(option.id);
                  }}
                  className={cx(
                    'min-h-11 shrink-0 cursor-pointer rounded-full border-[1.5px] px-3 text-xs font-bold transition-[border-color,background-color] duration-120 ease-out md:min-h-8',
                    active
                      ? 'border-keyline bg-fill-warning text-ribbon-ink'
                      : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-4 pb-24 md:p-5 md:pb-6">
          {mode === 'period' ? (
            <div className="grid grid-cols-1 gap-2.5 rounded-card border-2 border-line bg-surface p-3.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={fromInputId} className="text-xs font-bold text-ink-muted">
                  From
                </label>
                <input
                  id={fromInputId}
                  type="date"
                  value={periodFrom}
                  onChange={(event) => {
                    setPeriodFrom(event.target.value);
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-xs font-semibold text-ink tabular-nums"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={toInputId} className="text-xs font-bold text-ink-muted">
                  To
                </label>
                <input
                  id={toInputId}
                  type="date"
                  value={periodTo}
                  onChange={(event) => {
                    setPeriodTo(event.target.value);
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-xs font-semibold text-ink tabular-nums"
                />
              </div>
            </div>
          ) : null}

          <div
            role="tablist"
            aria-label="Cashflow type"
            className="grid grid-cols-2 gap-2"
          >
            <button
              type="button"
              role="tab"
              aria-selected={type === 'income'}
              onClick={() => {
                handleTypeChange('income');
              }}
              className={cx(
                'flex min-h-11 cursor-pointer flex-col items-center justify-center rounded-control border-[1.5px] px-3 py-2 transition-[border-color,background-color] duration-120 ease-out',
                type === 'income'
                  ? 'border-keyline bg-fill-income text-ribbon-ink'
                  : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
              )}
            >
              <span className="font-display text-xs font-semibold">Income</span>
              <span className="font-mono text-xs font-semibold tabular-nums">
                {stats !== null ? formatRupiah(stats.totalIncome) : 'Rp 0'}
              </span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={type === 'expense'}
              onClick={() => {
                handleTypeChange('expense');
              }}
              className={cx(
                'flex min-h-11 cursor-pointer flex-col items-center justify-center rounded-control border-[1.5px] px-3 py-2 transition-[border-color,background-color] duration-120 ease-out',
                type === 'expense'
                  ? 'border-keyline bg-fill-expense text-ribbon-ink'
                  : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
              )}
            >
              <span className="font-display text-xs font-semibold">Expenses</span>
              <span className="font-mono text-xs font-semibold tabular-nums">
                {stats !== null ? formatRupiah(stats.totalExpense) : 'Rp 0'}
              </span>
            </button>
          </div>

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

          {loading && currentStats === null ? (
            <div className="flex flex-col gap-3.5" role="status" aria-live="polite">
              <div className="h-64 rounded-card border-2 border-line bg-surface" />
              <div className="h-48 rounded-card border-2 border-line bg-surface" />
            </div>
          ) : currentStats !== null ? (
            <>
              <StatsDonutChart
                type={type}
                totalAmount={currentStats.totalAmount}
                categories={currentStats.categories}
                highlightedKey={highlightedKey}
                selectedCategoryId={activeDrillDown?.id ?? null}
                onHighlight={setHighlightedKey}
                onSelectCategory={handleSelectCategory}
              />

              <section aria-label="Ranked categories" className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-semibold text-ink">
                    Categories
                  </h2>
                  <span className="font-mono text-xs text-ink-muted tabular-nums">
                    {currentStats.from} – {currentStats.to}
                  </span>
                </div>

                {currentStats.categories.length === 0 ? (
                  <Card className="flex flex-col items-center gap-2 py-8 text-center">
                    <PieChart
                      size={22}
                      strokeWidth={1.75}
                      className="text-ink-muted"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-bold text-ink">
                      No {type === 'income' ? 'income' : 'expenses'} in this period
                    </p>
                    <p className="max-w-xs text-xs text-ink-muted">
                      Step to another date range or record a transaction to inspect category shares.
                    </p>
                  </Card>
                ) : (
                  <Card flush className="overflow-hidden">
                    <div className="divide-y divide-line">
                      {currentStats.categories.map((cat) => {
                        const key = categoryKey(cat);
                        const drillable = cat.categoryId !== null;
                        const isSelected =
                          drillable && activeDrillDown?.id === cat.categoryId;
                        const isHighlighted = highlightedKey === key;
                        const shareWidth = Math.min(100, Math.max(0, cat.percentage));
                        const ribbonColor = ribbonColorFor(cat.categoryId ?? cat.name);

                        const rowBody = (
                          <>
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <RibbonBadge colorKey={cat.categoryId ?? cat.name}>
                                  {cat.name}
                                </RibbonBadge>
                                <span className="font-mono text-xs text-ink-muted tabular-nums">
                                  {String(cat.transactionCount)} tx
                                </span>
                              </div>

                              <div className="flex shrink-0 items-center gap-2.5">
                                <span className="font-mono text-xs font-semibold text-ink-secondary tabular-nums">
                                  {cat.percentage.toFixed(1)}%
                                </span>
                                <AmountText
                                  amount={cat.amount}
                                  tone={amountTone}
                                  size="row"
                                />
                                {drillable ? (
                                  <ChevronRight
                                    size={16}
                                    strokeWidth={1.75}
                                    className="text-ink-muted"
                                    aria-hidden="true"
                                  />
                                ) : null}
                              </div>
                            </div>

                            <div className="h-1.5 w-full overflow-hidden rounded-full border border-line bg-canvas">
                              <div
                                className="h-full rounded-full transition-[width] duration-120 ease-out"
                                style={{
                                  width: `${shareWidth.toFixed(1)}%`,
                                  background: ribbonColor,
                                }}
                              />
                            </div>
                          </>
                        );

                        if (!drillable) {
                          return (
                            <div
                              key={key}
                              onMouseEnter={() => {
                                setHighlightedKey(key);
                              }}
                              onMouseLeave={() => {
                                setHighlightedKey(null);
                              }}
                              className={cx(
                                'flex min-h-11 flex-col gap-2 px-3.5 py-2.5 transition-colors duration-120 ease-out',
                                isHighlighted && 'bg-elevated',
                              )}
                            >
                              {rowBody}
                            </div>
                          );
                        }

                        return (
                          <button
                            key={key}
                            type="button"
                            aria-current={isSelected ? 'true' : undefined}
                            onMouseEnter={() => {
                              setHighlightedKey(key);
                            }}
                            onMouseLeave={() => {
                              setHighlightedKey(null);
                            }}
                            onFocus={() => {
                              setHighlightedKey(key);
                            }}
                            onBlur={() => {
                              setHighlightedKey(null);
                            }}
                            onClick={() => {
                              handleSelectCategory(cat);
                            }}
                            className={cx(
                              'flex min-h-11 w-full cursor-pointer flex-col gap-2 px-3.5 py-2.5 text-left transition-colors duration-120 ease-out hover:bg-elevated',
                              (isSelected || isHighlighted) && 'bg-elevated',
                            )}
                          >
                            {rowBody}
                          </button>
                        );
                      })}
                    </div>
                  </Card>
                )}
              </section>
            </>
          ) : null}
        </div>
      </div>

      {isDesktop ? (
        <aside
          aria-label="Category drill-down panel"
          className="hidden min-h-0 flex-col bg-canvas md:flex"
        >
          {activeDrillDown !== null ? (
            <CategoryDrillDown
              categoryId={activeDrillDown.id}
              categoryName={activeDrillDown.name}
              type={type}
              anchorDate={drillDownAnchorDate}
              onClose={handleCloseDrillDown}
              onSelectTx={onSelectTx}
              variant="panel"
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center">
              <div className="grid size-12 place-items-center rounded-card border-2 border-line bg-surface text-ink-muted">
                <PieChart size={22} strokeWidth={1.75} aria-hidden="true" />
              </div>
              <h2 className="font-display text-base font-semibold text-ink">
                Category Drill-Down
              </h2>
              <p className="max-w-xs text-xs text-ink-muted">
                Select any category on the left to inspect its 8-month trend, subcategory mix, and
                daily transactions.
              </p>
            </div>
          )}
        </aside>
      ) : null}
    </div>
  );
}
