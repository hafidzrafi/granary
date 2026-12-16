import { addMonths, jakartaMonth } from '@granary/shared';
import { ArrowLeft, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/Card';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type { AccountTotalStatsPoint } from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatMonthLabel, formatRupiah } from '../../lib/format';

export interface AccountTotalStatsProps {
  readonly onBack?: () => void;
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly points: readonly AccountTotalStatsPoint[] };

const CHART_WIDTH = 600;
const CHART_HEIGHT = 216;
const PAD_LEFT = 68;
const PAD_RIGHT = 20;
const PAD_TOP = 18;
const PAD_BOTTOM = 34;
const PLOT_WIDTH = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function shortMonthLabel(monthStr: string): string {
  const monthIdx = Number(monthStr.slice(5, 7)) - 1;
  return SHORT_MONTHS[monthIdx] ?? monthStr;
}

function formatCompactAxis(value: number): string {
  if (value === 0) return '0';
  const sign = value < 0 ? '-' : '';
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) {
    const scaled = abs / 1_000_000_000;
    return `${sign}${scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1)}B`;
  }
  if (abs >= 1_000_000) {
    const scaled = abs / 1_000_000;
    return `${sign}${scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    const scaled = abs / 1_000;
    return `${sign}${scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1)}K`;
  }
  return `${sign}${String(Math.round(abs))}`;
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
  const ratio = (value - min) / span;
  return PAD_TOP + PLOT_HEIGHT - ratio * PLOT_HEIGHT;
}

export function AccountTotalStats({ onBack }: AccountTotalStatsProps) {
  const { mutationVersion } = useEntry();
  const currentMonth = useMemo(() => jakartaMonth(), []);
  const [asOfMonth, setAsOfMonth] = useState<string>(currentMonth);
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: 'loading' });
    const query = asOfMonth === currentMonth ? { months: 6 } : { months: 6, asOfMonth };
    api.accounts
      .totalStats(query, { signal: controller.signal })
      .then((points) => {
        setState({ status: 'ready', points });
        setActiveIndex(points.length > 0 ? points.length - 1 : null);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setState({ status: 'error', message: errorMessage(err) });
      });
    return () => {
      controller.abort();
    };
  }, [asOfMonth, currentMonth, mutationVersion, attempt]);

  const points = state.status === 'ready' ? state.points : [];

  const totals = useMemo(() => {
    let totalDeposit = 0;
    let totalWithdrawal = 0;
    for (const point of points) {
      totalDeposit += point.deposit;
      totalWithdrawal += point.withdrawal;
    }
    const latest = points[points.length - 1];
    return {
      latestNetWorth: latest?.balance ?? 0,
      totalDeposit,
      totalWithdrawal,
    };
  }, [points]);

  const balanceScale = useMemo(
    () => computeLinearBounds(points.map((point) => point.balance)),
    [points],
  );

  const flowMax = useMemo(() => {
    let max = 0;
    for (const point of points) {
      if (point.deposit > max) max = point.deposit;
      if (point.withdrawal > max) max = point.withdrawal;
    }
    return max > 0 ? Math.ceil(max * 1.15) : 1_000_000;
  }, [points]);

  const flowTicks = useMemo(
    () => [0, Math.round(flowMax / 2), flowMax] as const,
    [flowMax],
  );

  const rangeLabel = useMemo(() => {
    const first = points[0];
    const last = points[points.length - 1];
    if (first !== undefined && last !== undefined) {
      return `${formatMonthLabel(first.month)} – ${formatMonthLabel(last.month)}`;
    }
    return `${formatMonthLabel(addMonths(asOfMonth, -5))} – ${formatMonthLabel(asOfMonth)}`;
  }, [points, asOfMonth]);

  const lineCoords = useMemo(() => {
    if (points.length === 0) return [];
    const stepX = points.length > 1 ? PLOT_WIDTH / (points.length - 1) : 0;
    return points.map((point, idx) => ({
      point,
      x: points.length === 1 ? PAD_LEFT + PLOT_WIDTH / 2 : PAD_LEFT + idx * stepX,
      y: mapY(point.balance, balanceScale.min, balanceScale.max),
    }));
  }, [points, balanceScale]);

  const polylinePoints = useMemo(
    () => lineCoords.map((item) => `${item.x.toFixed(1)},${item.y.toFixed(1)}`).join(' '),
    [lineCoords],
  );

  const selectedPoint =
    activeIndex !== null ? points[activeIndex] : points[points.length - 1];

  const zeroBaselineY =
    balanceScale.min <= 0 && balanceScale.max >= 0
      ? mapY(0, balanceScale.min, balanceScale.max)
      : PAD_TOP + PLOT_HEIGHT;

  const lineSummaryAria = useMemo(() => {
    if (points.length === 0) return '6-month Net Worth balance line chart with no data.';
    const parts = points.map((p) => `${formatMonthLabel(p.month)}: ${formatRupiah(p.balance)}`);
    return `6-month Net Worth balance line chart. ${parts.join('; ')}.`;
  }, [points]);

  const barSummaryAria = useMemo(() => {
    if (points.length === 0) return '6-month monthly deposits and withdrawals bar chart with no data.';
    const parts = points.map(
      (p) => `${formatMonthLabel(p.month)}: deposit ${formatRupiah(p.deposit)}, withdrawal ${formatRupiah(p.withdrawal)}`,
    );
    return `6-month monthly deposits and withdrawals bar chart. ${parts.join('; ')}.`;
  }, [points]);

  const ChartHeading = onBack !== undefined ? 'h2' : 'h3';

  return (
    <section
      aria-label="Total account statistics"
      className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-canvas"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
        <div className="flex min-w-0 items-center gap-2">
          {onBack !== undefined ? (
            <Button variant="ghost" size="icon" aria-label="Back to accounts" onClick={onBack}>
              <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          ) : null}
          <div className="min-w-0">
            {onBack !== undefined ? (
              <h1 className="truncate font-display text-[21px] leading-tight font-semibold text-ink">
                Total Stats
              </h1>
            ) : (
              <h2 className="truncate font-display text-lg font-semibold text-ink">Total Stats</h2>
            )}
            <p className="font-mono text-xs text-ink-muted tabular-nums">{rangeLabel}</p>
          </div>
        </div>

        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Previous 6-month window"
            onClick={() => {
              setAsOfMonth((current) => addMonths(current, -1));
            }}
          >
            <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
          {asOfMonth !== currentMonth ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setAsOfMonth(currentMonth);
              }}
            >
              Current
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="icon"
            aria-label="Next 6-month window"
            onClick={() => {
              setAsOfMonth((current) => addMonths(current, 1));
            }}
          >
            <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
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
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
              <div className="h-[68px] rounded-card border-2 border-line bg-surface" />
            </div>
            <div className="h-60 rounded-card border-2 border-line bg-surface" />
            <div className="h-60 rounded-card border-2 border-line bg-surface" />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <StatCard
                label="Closing Net Worth"
                amount={totals.latestNetWorth}
                tone={totals.latestNetWorth < 0 ? 'expense' : 'available'}
              />
              <StatCard label="6-Month Deposits" amount={totals.totalDeposit} tone="income" />
              <StatCard label="6-Month Withdrawals" amount={totals.totalWithdrawal} tone="expense" />
            </div>

            {selectedPoint !== undefined ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3.5 py-2 text-xs">
                <span className="font-mono font-bold text-ink tabular-nums">
                  {formatMonthLabel(selectedPoint.month)}
                </span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-ink-muted">
                    Net Worth:{' '}
                    <AmountText
                      amount={selectedPoint.balance}
                      tone={selectedPoint.balance < 0 ? 'expense' : 'available'}
                    />
                  </span>
                  <span className="text-ink-muted">
                    In: <AmountText amount={selectedPoint.deposit} tone="income" />
                  </span>
                  <span className="text-ink-muted">
                    Out: <AmountText amount={selectedPoint.withdrawal} tone="expense" />
                  </span>
                </div>
              </div>
            ) : null}

            <div className="rounded-card border-2 border-line bg-surface p-4">
              <div className="mb-3 flex items-center justify-between gap-2">
                <ChartHeading className="font-display text-base font-semibold text-ink">
                  Net Worth Balance (6 Months)
                </ChartHeading>
                <span className="inline-flex items-center gap-1.5 text-xs font-bold text-ink-muted">
                  <span
                    aria-hidden="true"
                    className="inline-block size-2.5 rounded-full border-[1.5px] border-keyline bg-fill-available"
                  />
                  Balance
                </span>
              </div>

              <svg
                role="img"
                aria-label={lineSummaryAria}
                viewBox={`0 0 ${String(CHART_WIDTH)} ${String(CHART_HEIGHT)}`}
                className="h-auto w-full overflow-visible"
              >
                {balanceScale.ticks.map((tick) => {
                  const y = mapY(tick, balanceScale.min, balanceScale.max);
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
                        {formatCompactAxis(tick)}
                      </text>
                    </g>
                  );
                })}

                <line
                  x1={PAD_LEFT}
                  y1={zeroBaselineY}
                  x2={CHART_WIDTH - PAD_RIGHT}
                  y2={zeroBaselineY}
                  stroke="var(--border-strong)"
                  strokeWidth={1.75}
                />

                {lineCoords.length > 1 ? (
                  <polyline
                    fill="none"
                    stroke="var(--semantic-available)"
                    strokeWidth={2.75}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={polylinePoints}
                  />
                ) : null}

                {lineCoords.map(({ point, x, y }, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <g
                      key={point.month}
                      onClick={() => {
                        setActiveIndex(idx);
                      }}
                      className="cursor-pointer"
                    >
                      <circle
                        cx={x}
                        cy={y}
                        r={isActive ? 6 : 4.5}
                        fill={isActive ? 'var(--fill-available)' : 'var(--bg-surface)'}
                        stroke="var(--keyline-ink)"
                        strokeWidth={2}
                      />
                      <text
                        x={x}
                        y={CHART_HEIGHT - 10}
                        textAnchor="middle"
                        fill={isActive ? 'var(--text-primary)' : 'var(--text-muted)'}
                        className="font-mono text-[11px] font-semibold tabular-nums"
                      >
                        {shortMonthLabel(point.month)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="rounded-card border-2 border-line bg-surface p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <ChartHeading className="font-display text-base font-semibold text-ink">
                  Monthly Deposits &amp; Withdrawals
                </ChartHeading>
                <div className="flex items-center gap-3 text-xs font-bold text-ink-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block size-2.5 rounded-xs border-[1.5px] border-keyline bg-fill-income"
                    />
                    Deposit
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="inline-block size-2.5 rounded-xs border-[1.5px] border-keyline bg-fill-expense"
                    />
                    Withdrawal
                  </span>
                </div>
              </div>

              <svg
                role="img"
                aria-label={barSummaryAria}
                viewBox={`0 0 ${String(CHART_WIDTH)} ${String(CHART_HEIGHT)}`}
                className="h-auto w-full overflow-visible"
              >
                {flowTicks.map((tick) => {
                  const y = mapY(tick, 0, flowMax);
                  return (
                    <g key={tick}>
                      <line
                        x1={PAD_LEFT}
                        y1={y}
                        x2={CHART_WIDTH - PAD_RIGHT}
                        y2={y}
                        stroke={tick === 0 ? 'var(--border-strong)' : 'var(--border-subtle)'}
                        strokeWidth={tick === 0 ? 1.75 : 1.25}
                        strokeDasharray={tick === 0 ? undefined : '4 4'}
                      />
                      <text
                        x={PAD_LEFT - 8}
                        y={y + 4}
                        textAnchor="end"
                        fill="var(--text-muted)"
                        className="font-mono text-[11px] tabular-nums"
                      >
                        {formatCompactAxis(tick)}
                      </text>
                    </g>
                  );
                })}

                {points.map((point, idx) => {
                  const groupWidth = PLOT_WIDTH / Math.max(points.length, 1);
                  const centerX = PAD_LEFT + groupWidth * (idx + 0.5);
                  const barWidth = Math.min(22, groupWidth * 0.28);
                  const gap = 4;
                  const baselineY = PAD_TOP + PLOT_HEIGHT;

                  const depY = mapY(point.deposit, 0, flowMax);
                  const depHeight = Math.max(0, baselineY - depY);
                  const withY = mapY(point.withdrawal, 0, flowMax);
                  const withHeight = Math.max(0, baselineY - withY);
                  const isActive = idx === activeIndex;

                  return (
                    <g
                      key={point.month}
                      onClick={() => {
                        setActiveIndex(idx);
                      }}
                      className="cursor-pointer"
                    >
                      {depHeight > 0 ? (
                        <rect
                          x={centerX - barWidth - gap / 2}
                          y={depY}
                          width={barWidth}
                          height={depHeight}
                          rx={3}
                          fill="var(--fill-income)"
                          stroke="var(--keyline-ink)"
                          strokeWidth={1.5}
                        />
                      ) : null}
                      {withHeight > 0 ? (
                        <rect
                          x={centerX + gap / 2}
                          y={withY}
                          width={barWidth}
                          height={withHeight}
                          rx={3}
                          fill="var(--fill-expense)"
                          stroke="var(--keyline-ink)"
                          strokeWidth={1.5}
                        />
                      ) : null}
                      <text
                        x={centerX}
                        y={CHART_HEIGHT - 10}
                        textAnchor="middle"
                        fill={isActive ? 'var(--text-primary)' : 'var(--text-muted)'}
                        className="font-mono text-[11px] font-semibold tabular-nums"
                      >
                        {shortMonthLabel(point.month)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="overflow-x-auto rounded-card border-2 border-line bg-surface">
              <table className="w-full border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b-2 border-line bg-rail text-[11px] font-bold text-ink-muted">
                    <th scope="col" className="px-3.5 py-2.5">
                      Month
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right">
                      Deposit
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right">
                      Withdrawal
                    </th>
                    <th scope="col" className="px-3 py-2.5 text-right">
                      Net Flow
                    </th>
                    <th scope="col" className="px-3.5 py-2.5 text-right">
                      Net Worth
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {points.map((point, idx) => {
                    const netFlow = point.deposit - point.withdrawal;
                    const isActive = idx === activeIndex;
                    return (
                      <tr
                        key={point.month}
                        onClick={() => {
                          setActiveIndex(idx);
                        }}
                        className={cx(
                          'cursor-pointer border-b border-line last:border-b-0 transition-colors duration-120',
                          isActive ? 'bg-elevated' : 'hover:bg-elevated/60',
                        )}
                      >
                        <th scope="row" className="p-0">
                          <button
                            type="button"
                            aria-pressed={isActive}
                            onClick={(event) => {
                              event.stopPropagation();
                              setActiveIndex(idx);
                            }}
                            className="flex min-h-11 w-full cursor-pointer items-center px-3.5 py-2 text-left font-mono text-xs font-semibold text-ink tabular-nums"
                          >
                            {formatMonthLabel(point.month)}
                          </button>
                        </th>
                        <td className="px-3 py-2.5 text-right">
                          <AmountText amount={point.deposit} tone="income" />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <AmountText amount={point.withdrawal} tone="expense" />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <AmountText amount={netFlow} tone="auto" signed />
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <AmountText
                            amount={point.balance}
                            tone={point.balance < 0 ? 'expense' : 'neutral'}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
