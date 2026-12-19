import { useEffect, useMemo, useState } from 'react';
import { jakartaDate, monthBounds } from '@granary/shared';
import {
  api,
  errorMessage,
  isAbortError,
  type CalendarDayAggregate,
  type CalendarResult,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatCompactRupiah, formatMonthLabel, formatRupiah } from '../../lib/format';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/Card';
import { DaySheet } from './DaySheet';

export interface CalendarViewProps {
  readonly month: string;
  readonly onSelectTx?: (id: string) => void;
}

type CalendarLoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: CalendarResult };

interface CalendarCell {
  readonly key: string;
  readonly date: string | null;
  readonly dayNumber: number | null;
}

const WEEKDAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function buildMonthGrid(month: string): CalendarCell[] {
  const bounds = monthBounds(month);
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const firstWeekday = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const cells: CalendarCell[] = [];

  for (let pad = 0; pad < firstWeekday; pad += 1) {
    cells.push({ key: `lead-${String(pad)}`, date: null, dayNumber: null });
  }

  for (let day = 1; day <= bounds.daysInMonth; day += 1) {
    const date = `${month}-${String(day).padStart(2, '0')}`;
    cells.push({ key: date, date, dayNumber: day });
  }

  const trailing = (7 - (cells.length % 7)) % 7;
  for (let pad = 0; pad < trailing; pad += 1) {
    cells.push({ key: `trail-${String(pad)}`, date: null, dayNumber: null });
  }

  return cells;
}

export function CalendarView({ month, onSelectTx }: CalendarViewProps) {
  const { mutationVersion } = useEntry();
  const [state, setState] = useState<CalendarLoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [selection, setSelection] = useState<{ readonly month: string; readonly date: string } | null>(null);
  const selectedDate = selection !== null && selection.month === month ? selection.date : null;
  const today = jakartaDate();

  useEffect(() => {
    const controller = new AbortController();
    api.transactions
      .calendar(month, { signal: controller.signal })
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
  }, [month, mutationVersion, attempt]);

  const cells = useMemo(() => buildMonthGrid(month), [month]);

  const dayMap = useMemo(() => {
    const map = new Map<string, CalendarDayAggregate>();
    if (state.status === 'ready') {
      for (const day of state.data.days) {
        map.set(day.date, day);
      }
    }
    return map;
  }, [state]);

  const activeData = state.status === 'ready' ? state.data : null;

  const retry = (): void => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <section
          aria-label="Calendar monthly summary"
          aria-busy={state.status === 'loading'}
          className="grid grid-cols-3 gap-1.5 border-b-2 border-line px-3 py-2.5 sm:gap-2.5 md:px-5"
        >
          <StatCard compact label="Income" amount={activeData?.summary.income ?? 0} tone="income" />
          <StatCard compact label="Expenses" amount={activeData?.summary.expenses ?? 0} tone="expense" />
          <StatCard compact label="Total" amount={activeData?.summary.total ?? 0} tone="neutral" />
        </section>

        <div className="min-h-0 flex-1 overflow-y-auto p-3 pb-24 sm:p-4 sm:pb-24 md:p-5 md:pb-5">
          {state.status === 'loading' ? (
            <p className="py-4 text-sm text-ink-muted" aria-live="polite">
              Loading calendar for {formatMonthLabel(month)}...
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
              <div className="grid grid-cols-7 border-b-2 border-line bg-rail">
                {WEEKDAY_HEADERS.map((weekday, idx) => (
                  <div
                    key={weekday}
                    className={cx(
                      'px-1 py-2 text-center text-[11px] font-bold',
                      idx === 0 ? 'text-expense' : idx === 6 ? 'text-income' : 'text-ink-muted',
                    )}
                  >
                    {weekday}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-7">
                {cells.map((cell) => {
                  if (cell.date === null || cell.dayNumber === null) {
                    return (
                      <div
                        key={cell.key}
                        aria-hidden="true"
                        className="min-h-[72px] border-r border-b border-line bg-canvas/60 md:min-h-[88px]"
                      />
                    );
                  }

                  const dateStr = cell.date;
                  const aggregate = dayMap.get(dateStr);
                  const isToday = dateStr === today;
                  const isSelected = dateStr === selectedDate;
                  const hasIncome = aggregate !== undefined && aggregate.income > 0;
                  const hasExpense = aggregate !== undefined && aggregate.expenses > 0;

                  const ariaSummary = [
                    dateStr,
                    hasIncome ? `income ${formatRupiah(aggregate.income)}` : null,
                    hasExpense ? `expenses ${formatRupiah(aggregate.expenses)}` : null,
                  ]
                    .filter((part): part is string => part !== null)
                    .join(', ');

                  return (
                    <button
                      key={cell.key}
                      type="button"
                      aria-label={ariaSummary}
                      aria-pressed={isSelected}
                      onClick={() => {
                        setSelection({ month, date: dateStr });
                      }}
                      className={cx(
                        'flex min-h-[72px] min-w-0 cursor-pointer flex-col items-stretch justify-between border-r border-b border-line p-1 text-left text-[10px] transition-colors duration-120 ease-out sm:p-2 sm:text-[11px] md:min-h-[88px]',
                        isSelected
                          ? 'bg-elevated ring-2 ring-keyline ring-inset'
                          : 'bg-surface hover:bg-elevated/70',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span
                          className={cx(
                            'inline-flex min-w-5 items-center justify-center rounded-full px-1 font-mono text-xs font-semibold tabular-nums',
                            isToday
                              ? 'border-[1.5px] border-keyline bg-fill-warning text-ribbon-ink'
                              : 'text-ink-secondary',
                          )}
                        >
                          {String(cell.dayNumber)}
                        </span>
                        {aggregate !== undefined && aggregate.count > 0 ? (
                          <span className="hidden font-mono text-[10px] font-medium text-ink-muted tabular-nums sm:inline">
                            {String(aggregate.count)}
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-1 flex min-w-0 flex-col gap-0.5 text-right font-mono text-[10px] leading-tight font-semibold tabular-nums sm:text-[11px]">
                        {hasIncome ? (
                          <span className="truncate text-income">
                            {formatCompactRupiah(aggregate.income)}
                          </span>
                        ) : null}
                        {hasExpense ? (
                          <span className="truncate text-expense">
                            {formatCompactRupiah(aggregate.expenses)}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      <DaySheet
        date={selectedDate}
        onClose={() => {
          setSelection(null);
        }}
        onStepDate={(nextDate) => {
          setSelection({ month, date: nextDate });
        }}
        onSelectTx={onSelectTx}
      />
    </div>
  );
}
