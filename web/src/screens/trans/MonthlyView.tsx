import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import {
  api,
  errorMessage,
  isAbortError,
  type MonthlyResult,
  type MonthlyWeekSummary,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatMonthLabel } from '../../lib/format';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/Card';

export interface MonthlyViewProps {
  readonly year: number;
  readonly onChangeYear?: (year: number) => void;
  readonly onSelectMonth?: (month: string) => void;
}

type MonthlyLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: MonthlyResult };

function formatWeekRange(week: MonthlyWeekSummary): string {
  const startDay = week.startDate.slice(8, 10);
  const endDay = week.endDate.slice(8, 10);
  return startDay === endDay ? startDay : `${startDay}-${endDay}`;
}

export function MonthlyView({ year, onChangeYear, onSelectMonth }: MonthlyViewProps) {
  const { mutationVersion } = useEntry();
  const [uncontrolledYear, setUncontrolledYear] = useState(year);
  const activeYear = onChangeYear !== undefined ? year : uncontrolledYear;

  const [state, setState] = useState<MonthlyLoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [expandedMonths, setExpandedMonths] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    const controller = new AbortController();
    api.transactions
      .monthly(String(activeYear), { signal: controller.signal })
      .then((data) => {
        setState({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        setState({ status: 'error', message: errorMessage(error) });
      });

    return () => {
      controller.abort();
    };
  }, [activeYear, mutationVersion, attempt]);

  const stepYear = (delta: number): void => {
    const next = activeYear + delta;
    if (onChangeYear !== undefined) {
      onChangeYear(next);
    } else {
      setUncontrolledYear(next);
    }
  };

  const toggleMonth = (monthKey: string): void => {
    setExpandedMonths((prev) => {
      const next = new Set(prev);
      if (next.has(monthKey)) {
        next.delete(monthKey);
      } else {
        next.add(monthKey);
      }
      return next;
    });
  };

  const retry = (): void => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };

  const activeData = state.status === 'ready' ? state.data : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {onChangeYear === undefined ? (
        <div className="flex items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="icon"
              aria-label={`Previous year (${String(activeYear - 1)})`}
              onClick={() => {
                stepYear(-1);
              }}
            >
              <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
            <span className="min-w-16 text-center font-display text-lg font-semibold text-ink tabular-nums">
              {String(activeYear)}
            </span>
            <Button
              variant="outline"
              size="icon"
              aria-label={`Next year (${String(activeYear + 1)})`}
              onClick={() => {
                stepYear(1);
              }}
            >
              <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          </div>
          <span className="font-mono text-xs font-medium text-ink-muted tabular-nums">
            12 months
          </span>
        </div>
      ) : null}

      <section
        aria-label={`Annual summary for ${String(activeYear)}`}
        aria-busy={state.status === 'loading'}
        className="grid grid-cols-3 gap-1.5 border-b-2 border-line px-3 py-2.5 sm:gap-2.5 md:px-5"
      >
        <StatCard compact label="Income" amount={activeData?.summary.income ?? 0} tone="income" />
        <StatCard compact label="Expenses" amount={activeData?.summary.expenses ?? 0} tone="expense" />
        <StatCard compact label="Total" amount={activeData?.summary.total ?? 0} tone="neutral" />
      </section>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 pb-24 sm:px-4 md:px-5 md:pb-5">
        {state.status === 'loading' ? (
          <p className="py-4 text-sm text-ink-muted" aria-live="polite">
            Loading monthly summary for {String(activeYear)}...
          </p>
        ) : state.status === 'error' ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-card border-2 border-line bg-surface p-4"
          >
            <p className="text-sm font-bold text-expense">{state.message}</p>
            <Button variant="outline" size="sm" onClick={retry}>
              Retry
            </Button>
          </div>
        ) : (
          <div className="overflow-hidden rounded-card border-2 border-line bg-surface">
            <div className="hidden grid-cols-[minmax(0,1.2fr)_1fr_1fr_1fr_auto] items-center gap-2 border-b-2 border-line bg-rail px-3.5 py-2 text-[11px] font-bold text-ink-muted sm:grid">
              <span>Month</span>
              <span className="text-right">Income</span>
              <span className="text-right">Expenses</span>
              <span className="text-right">Total</span>
              <span className="w-9" aria-hidden="true" />
            </div>

            <ul className="m-0 flex list-none flex-col divide-y divide-elevated p-0">
              {state.data.months.map((item) => {
                const isExpanded = expandedMonths.has(item.month);
                const monthLabel = formatMonthLabel(item.month);
                const hasActivity = item.income > 0 || item.expenses > 0;

                return (
                  <Fragment key={item.month}>
                    <li
                      className={cx(
                        'transition-colors duration-120 ease-out',
                        isExpanded ? 'bg-elevated/60' : 'hover:bg-elevated/40',
                      )}
                    >
                      <div className="flex min-h-11 min-w-0 items-center gap-1.5 px-2.5 py-2 sm:grid sm:grid-cols-[minmax(0,1.2fr)_1fr_1fr_1fr_auto] sm:gap-2 sm:px-3.5">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          onClick={() => {
                            toggleMonth(item.month);
                          }}
                          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left sm:contents"
                        >
                          <span className="flex shrink-0 items-center gap-1.5 text-sm font-bold text-ink sm:gap-2">
                            {isExpanded ? (
                              <ChevronDown
                                size={16}
                                strokeWidth={1.75}
                                aria-hidden="true"
                                className="shrink-0 text-ink-muted"
                              />
                            ) : (
                              <ChevronRight
                                size={16}
                                strokeWidth={1.75}
                                aria-hidden="true"
                                className="shrink-0 text-ink-muted"
                              />
                            )}
                            <span className={cx('whitespace-nowrap', !hasActivity && 'text-ink-muted')}>
                              {monthLabel}
                            </span>
                          </span>

                          <div className="flex min-w-0 flex-col items-end gap-0.5 sm:contents">
                            <div className="hidden text-right sm:block">
                              <AmountText
                                amount={item.income}
                                tone={item.income > 0 ? 'income' : 'muted'}
                                size="row"
                              />
                            </div>
                            <div className="hidden text-right sm:block">
                              <AmountText
                                amount={item.expenses}
                                tone={item.expenses > 0 ? 'expense' : 'muted'}
                                size="row"
                              />
                            </div>
                            <div className="max-w-full truncate text-right">
                              <AmountText
                                amount={item.total}
                                tone={hasActivity ? 'auto' : 'muted'}
                                signed={item.total !== 0}
                                size="row"
                              />
                            </div>
                            <div className="flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-0.5 text-[11px] sm:hidden">
                              <AmountText
                                amount={item.income}
                                tone={item.income > 0 ? 'income' : 'muted'}
                                className="text-[11px]"
                              />
                              <AmountText
                                amount={item.expenses}
                                tone={item.expenses > 0 ? 'expense' : 'muted'}
                                className="text-[11px]"
                              />
                            </div>
                          </div>
                        </button>

                        {onSelectMonth !== undefined ? (
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Open ${monthLabel}`}
                            onClick={() => {
                              onSelectMonth(item.month);
                            }}
                          >
                            <ArrowUpRight size={16} strokeWidth={1.75} aria-hidden="true" />
                          </Button>
                        ) : (
                          <span className="hidden w-9 sm:block" aria-hidden="true" />
                        )}
                      </div>
                    </li>

                    {isExpanded ? (
                      <li className="bg-canvas px-3 py-2 sm:px-6">
                        <div className="flex flex-col divide-y divide-elevated">
                          {item.weeks.map((week) => {
                            const weekActive = week.income > 0 || week.expenses > 0;
                            return (
                              <div
                                key={`${item.month}-w${String(week.weekIndex)}`}
                                className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 py-2 sm:grid-cols-[minmax(0,1.2fr)_1fr_1fr_1fr_auto]"
                              >
                                <div className="flex shrink-0 items-center gap-2">
                                  <span className="rounded-full border-[1.5px] border-line-strong bg-surface px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary tabular-nums">
                                    W{String(week.weekIndex)}
                                  </span>
                                  <span className="font-mono text-xs text-ink-muted tabular-nums">
                                    {formatWeekRange(week)}
                                  </span>
                                </div>

                                <div className="hidden text-right sm:block">
                                  <AmountText
                                    amount={week.income}
                                    tone={week.income > 0 ? 'income' : 'muted'}
                                    size="row"
                                    className="text-xs"
                                  />
                                </div>
                                <div className="hidden text-right sm:block">
                                  <AmountText
                                    amount={week.expenses}
                                    tone={week.expenses > 0 ? 'expense' : 'muted'}
                                    size="row"
                                    className="text-xs"
                                  />
                                </div>
                                <div className="flex min-w-0 flex-col items-end gap-0.5 sm:block sm:text-right">
                                  <AmountText
                                    amount={week.total}
                                    tone={weekActive ? 'auto' : 'muted'}
                                    signed={week.total !== 0}
                                    size="row"
                                    className="text-xs"
                                  />
                                  <div className="flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-0.5 sm:hidden">
                                    <AmountText
                                      amount={week.income}
                                      tone={week.income > 0 ? 'income' : 'muted'}
                                      className="text-[11px]"
                                    />
                                    <AmountText
                                      amount={week.expenses}
                                      tone={week.expenses > 0 ? 'expense' : 'muted'}
                                      className="text-[11px]"
                                    />
                                  </div>
                                </div>
                                <span className="hidden w-9 sm:block" aria-hidden="true" />
                              </div>
                            );
                          })}
                        </div>
                      </li>
                    ) : null}
                  </Fragment>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
