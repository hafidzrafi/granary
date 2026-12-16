import { addMonths, jakartaMonth, parseIdr } from '@granary/shared';
import type { EnvelopeTarget, RunwayBurnMode } from '@granary/shared';
import {
  AlertTriangle,
  ArrowLeftRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Target,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import type { AmountTone } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type {
  BudgetEnvelopeItem,
  BudgetMonthResult,
  BudgetSummary,
  BudgetTargetRecord,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatAgeOfMoney, formatMonthLabel, formatRupiah } from '../../lib/format';
import { MoveMoneyModal } from './MoveMoneyModal';

interface BudgetScreenData {
  readonly budget: BudgetMonthResult;
  readonly targets: readonly BudgetTargetRecord[];
}

interface MoveModalSeed {
  readonly open: boolean;
  readonly fromId: EnvelopeTarget | null;
  readonly toId: EnvelopeTarget | null;
  readonly amount: number | null;
}

interface ResolvedTarget {
  readonly amount: number;
  readonly isOverride: boolean;
}

type AssignedParseResult =
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string };

const CLOSED_MOVE_MODAL: MoveModalSeed = {
  open: false,
  fromId: null,
  toId: null,
  amount: null,
};

function parseAssignedInput(raw: string): AssignedParseResult {
  const compact = raw.replaceAll(/\s+/g, '');
  if (compact === '') {
    return { ok: true, value: 0 };
  }
  try {
    return { ok: true, value: parseIdr(compact) };
  } catch {
    return { ok: false, message: 'Enter whole Rupiah digits only (e.g. 500000 or 500.000).' };
  }
}

function mergeSummary(prev: BudgetScreenData | null, summary: BudgetSummary): BudgetScreenData | null {
  if (prev === null || prev.budget.month !== summary.month) return prev;
  return {
    ...prev,
    budget: {
      ...prev.budget,
      ...summary,
    },
  };
}

function availableTone(amount: number): AmountTone {
  if (amount > 0) return 'available';
  if (amount < 0) return 'expense';
  return 'muted';
}

function activityTone(amount: number): AmountTone {
  if (amount < 0) return 'expense';
  if (amount > 0) return 'income';
  return 'muted';
}

export function BudgetScreen() {
  const { mutationVersion, notifyMutation } = useEntry();
  const currentJakartaMonth = jakartaMonth();

  const [month, setMonth] = useState<string>(() => jakartaMonth());
  const [data, setData] = useState<BudgetScreenData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [assignedDrafts, setAssignedDrafts] = useState<Readonly<Record<string, string>>>({});
  const [savingCategoryIds, setSavingCategoryIds] = useState<ReadonlySet<string>>(() => new Set());
  const [rowErrors, setRowErrors] = useState<Readonly<Record<string, string>>>({});
  const [updatingBurnMode, setUpdatingBurnMode] = useState(false);
  const [burnModeError, setBurnModeError] = useState<string | null>(null);
  const [moveModal, setMoveModal] = useState<MoveModalSeed>(CLOSED_MOVE_MODAL);

  useEffect(() => {
    setAssignedDrafts({});
    setRowErrors({});
  }, [month]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      api.budget.month(month, { signal: controller.signal }),
      api.budget.listTargets({ signal: controller.signal }),
    ])
      .then(([budget, targets]) => {
        setData({ budget, targets });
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
  }, [month, mutationVersion, refreshTick]);

  const resolvedTargets = useMemo(() => {
    const map = new Map<string, ResolvedTarget>();
    if (data === null) return map;

    const defaults = new Map<string, number>();
    const overrides = new Map<string, number>();
    for (const record of data.targets) {
      if (record.monthKey === month) {
        overrides.set(record.categoryId, record.targetAmount);
      } else if (record.monthKey === 'DEFAULT') {
        defaults.set(record.categoryId, record.targetAmount);
      }
    }

    for (const env of data.budget.envelopes) {
      const overrideVal = overrides.get(env.categoryId);
      if (overrideVal !== undefined) {
        if (overrideVal > 0) {
          map.set(env.categoryId, { amount: overrideVal, isOverride: true });
        }
        continue;
      }
      const defaultVal = defaults.get(env.categoryId);
      if (defaultVal !== undefined) {
        if (defaultVal > 0) {
          map.set(env.categoryId, { amount: defaultVal, isOverride: false });
        }
        continue;
      }
      if (env.target !== null && env.target > 0) {
        map.set(env.categoryId, { amount: env.target, isOverride: false });
      }
    }

    return map;
  }, [data, month]);

  const { overspentCount, totalConfiguredTargets } = useMemo(() => {
    if (data === null) {
      return { overspentCount: 0, totalConfiguredTargets: 0 };
    }
    let overspent = 0;
    let targetSum = 0;
    for (const env of data.budget.envelopes) {
      if (env.available < 0) overspent += 1;
      const target = resolvedTargets.get(env.categoryId);
      if (target !== undefined) targetSum += target.amount;
    }
    return { overspentCount: overspent, totalConfiguredTargets: targetSum };
  }, [data, resolvedTargets]);

  const stepMonth = useCallback((delta: number) => {
    setMonth((current) => addMonths(current, delta));
  }, []);

  const openMoveMoney = useCallback((seed: Partial<Omit<MoveModalSeed, 'open'>> = {}) => {
    setMoveModal({
      open: true,
      fromId: seed.fromId ?? null,
      toId: seed.toId ?? null,
      amount: seed.amount ?? null,
    });
  }, []);

  const clearDraft = useCallback((categoryId: string) => {
    setAssignedDrafts((prev) => {
      if (!Object.hasOwn(prev, categoryId)) return prev;
      const next: Record<string, string> = {};
      for (const [key, value] of Object.entries(prev)) {
        if (key !== categoryId) next[key] = value;
      }
      return next;
    });
  }, []);

  const clearRowError = useCallback((categoryId: string) => {
    setRowErrors((prev) => {
      if (!Object.hasOwn(prev, categoryId)) return prev;
      const next: Record<string, string> = {};
      for (const [key, value] of Object.entries(prev)) {
        if (key !== categoryId) next[key] = value;
      }
      return next;
    });
  }, []);

  const handleSaveAssigned = useCallback(
    async (env: BudgetEnvelopeItem, explicitValue?: number): Promise<void> => {
      const targetValue =
        explicitValue !== undefined
          ? ({ ok: true, value: explicitValue } as const)
          : parseAssignedInput(
              assignedDrafts[env.categoryId] ?? formatRupiah(env.assigned, { withPrefix: false }),
            );

      if (!targetValue.ok) {
        setRowErrors((prev) => ({ ...prev, [env.categoryId]: targetValue.message }));
        return;
      }

      clearRowError(env.categoryId);
      if (targetValue.value === env.assigned) {
        clearDraft(env.categoryId);
        return;
      }

      setSavingCategoryIds((prev) => {
        const next = new Set(prev);
        next.add(env.categoryId);
        return next;
      });
      try {
        const summary = await api.budget.setEnvelopeAssigned(month, env.categoryId, targetValue.value);
        setData((prev) => mergeSummary(prev, summary));
        clearDraft(env.categoryId);
        notifyMutation();
      } catch (err: unknown) {
        setRowErrors((prev) => ({ ...prev, [env.categoryId]: errorMessage(err) }));
      } finally {
        setSavingCategoryIds((prev) => {
          const next = new Set(prev);
          next.delete(env.categoryId);
          return next;
        });
      }
    },
    [assignedDrafts, clearDraft, clearRowError, month, notifyMutation],
  );

  const handleAssignedKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>, env: BudgetEnvelopeItem) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void handleSaveAssigned(env);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        clearDraft(env.categoryId);
        clearRowError(env.categoryId);
      }
    },
    [clearDraft, clearRowError, handleSaveAssigned],
  );

  const handleBurnModeChange = useCallback(
    async (nextMode: RunwayBurnMode): Promise<void> => {
      if (data === null || data.budget.runway.mode === nextMode || updatingBurnMode) return;
      setBurnModeError(null);
      setUpdatingBurnMode(true);
      try {
        await api.settings.update({ runwayBurnMode: nextMode });
        notifyMutation();
      } catch (err: unknown) {
        setBurnModeError(errorMessage(err));
      } finally {
        setUpdatingBurnMode(false);
      }
    },
    [data, notifyMutation, updatingBurnMode],
  );

  const handleMoved = useCallback((summary: BudgetSummary) => {
    setData((prev) => mergeSummary(prev, summary));
  }, []);

  const renderAssignedEditor = (env: BudgetEnvelopeItem, compactDesktop: boolean) => {
    const isSaving = savingCategoryIds.has(env.categoryId);
    const rawDraft = assignedDrafts[env.categoryId];
    const displayValue = rawDraft ?? formatRupiah(env.assigned, { withPrefix: false });
    const parsedDraft = rawDraft === undefined ? null : parseAssignedInput(rawDraft);
    const isDirty =
      rawDraft !== undefined && (parsedDraft === null || !parsedDraft.ok || parsedDraft.value !== env.assigned);
    const rowError = rowErrors[env.categoryId];

    return (
      <div className="flex flex-col gap-1">
        <div className={cx('flex items-center gap-1.5', compactDesktop && 'justify-end')}>
          <div className={cx('relative flex items-center', compactDesktop ? 'w-36' : 'flex-1')}>
            <span className="pointer-events-none absolute left-2.5 font-mono text-[11px] font-semibold text-ink-muted">
              Rp
            </span>
            <input
              type="text"
              inputMode="numeric"
              aria-label={`Assigned amount for ${env.name}`}
              value={displayValue}
              disabled={isSaving}
              onChange={(event) => {
                const nextValue = event.target.value;
                setAssignedDrafts((prev) => ({ ...prev, [env.categoryId]: nextValue }));
                clearRowError(env.categoryId);
              }}
              onKeyDown={(event) => {
                handleAssignedKeyDown(event, env);
              }}
              className={cx(
                'w-full rounded-control border-[1.5px] bg-canvas pr-2.5 pl-8 text-right font-mono text-[13px] font-semibold text-ink tabular-nums',
                'transition-colors duration-120 ease-out focus:border-keyline',
                compactDesktop ? 'min-h-9' : 'min-h-11',
                rowError !== undefined
                  ? 'border-expense'
                  : isDirty
                    ? 'border-available'
                    : 'border-line-strong',
              )}
            />
          </div>
          {isDirty ? (
            <Button
              variant="solid"
              tone="available"
              size="icon"
              disabled={isSaving}
              aria-label={`Save assigned amount for ${env.name}`}
              onClick={() => {
                void handleSaveAssigned(env);
              }}
            >
              <Check size={16} strokeWidth={1.75} aria-hidden="true" />
            </Button>
          ) : null}
        </div>
        {rowError !== undefined ? (
          <p role="alert" className={cx('text-[11px] font-bold text-expense', compactDesktop && 'text-right')}>
            {rowError}
          </p>
        ) : null}
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b-2 border-line bg-rail px-4 py-2.5 md:px-5">
        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="icon"
            aria-label="Previous month"
            onClick={() => {
              stepMonth(-1);
            }}
          >
            <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
          <h1 className="min-w-[7rem] text-center font-display text-[21px] leading-tight font-semibold text-ink">
            {formatMonthLabel(month)}
          </h1>
          <Button
            variant="ghost"
            size="icon"
            aria-label="Next month"
            onClick={() => {
              stepMonth(1);
            }}
          >
            <ChevronRight size={18} strokeWidth={1.75} aria-hidden="true" />
          </Button>
          {month !== currentJakartaMonth ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setMonth(currentJakartaMonth);
              }}
            >
              This Month
            </Button>
          ) : null}
        </div>

        <Button
          variant="solid"
          tone="available"
          size="sm"
          disabled={data === null}
          onClick={() => {
            openMoveMoney();
          }}
        >
          <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
          Move Money
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 pb-24 md:p-5 md:pb-6">
        {loading && data === null ? (
          <div className="flex flex-col gap-4" role="status" aria-live="polite">
            <div className="h-28 rounded-card border-2 border-line bg-surface" />
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1fr_1.65fr]">
              <div className="h-28 rounded-card border-2 border-line bg-surface" />
              <div className="h-28 rounded-card border-2 border-line bg-surface" />
              <div className="h-28 rounded-card border-2 border-line bg-surface" />
            </div>
            <div className="h-72 rounded-card border-2 border-line bg-surface" />
          </div>
        ) : error !== null && data === null ? (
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
        ) : data !== null ? (
          <>
            {error !== null ? (
              <p
                role="alert"
                className="rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense"
              >
                {error}
              </p>
            ) : null}

            {/* Ready to Assign command banner */}
            <section
              aria-label="Ready to Assign"
              className={cx(
                'flex flex-col gap-3 rounded-card border-2 bg-surface p-4',
                data.budget.readyToAssign > 0
                  ? 'border-available'
                  : data.budget.readyToAssign < 0
                    ? 'border-expense'
                    : 'border-line',
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-base font-semibold text-ink">Ready to Assign</h2>
                    {data.budget.readyToAssign > 0 ? (
                      <RibbonBadge tone="available">Cash Available</RibbonBadge>
                    ) : data.budget.readyToAssign < 0 ? (
                      <RibbonBadge tone="expense">Overassigned</RibbonBadge>
                    ) : (
                      <RibbonBadge tone="available">Zero-Based Balanced</RibbonBadge>
                    )}
                  </div>

                  <AmountText
                    amount={data.budget.readyToAssign}
                    tone={
                      data.budget.readyToAssign > 0
                        ? 'available'
                        : data.budget.readyToAssign < 0
                          ? 'expense'
                          : 'neutral'
                    }
                    size="display"
                  />

                  <p
                    className={cx(
                      'text-xs font-semibold',
                      data.budget.readyToAssign < 0 ? 'text-expense' : 'text-ink-secondary',
                    )}
                  >
                    {data.budget.readyToAssign > 0 ? (
                      'Assign this cash to your expense envelopes so every Rupiah has a job.'
                    ) : data.budget.readyToAssign < 0 ? (
                      <>
                        You assigned{' '}
                        <span className="font-mono tabular-nums">
                          {formatRupiah(Math.abs(data.budget.readyToAssign))}
                        </span>{' '}
                        more than your on-budget cash. Lower an envelope or move funds back.
                      </>
                    ) : (
                      'Every Rupiah of on-budget cash is assigned for this month.'
                    )}
                  </p>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {data.budget.readyToAssign > 0 ? (
                    <Button
                      variant="solid"
                      tone="available"
                      size="md"
                      onClick={() => {
                        openMoveMoney({ fromId: 'READY_TO_ASSIGN' });
                      }}
                    >
                      <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
                      Move Money
                    </Button>
                  ) : data.budget.readyToAssign < 0 ? (
                    <Button
                      variant="solid"
                      tone="expense"
                      size="md"
                      onClick={() => {
                        openMoveMoney({
                          toId: 'READY_TO_ASSIGN',
                          amount: Math.abs(data.budget.readyToAssign),
                        });
                      }}
                    >
                      <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
                      Reallocate
                    </Button>
                  ) : (
                    <Button
                      variant="outline"
                      tone="neutral"
                      size="sm"
                      onClick={() => {
                        openMoveMoney();
                      }}
                    >
                      <ArrowLeftRight size={15} strokeWidth={1.75} aria-hidden="true" />
                      Move Money
                    </Button>
                  )}
                </div>
              </div>

              <dl className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-line pt-2.5 text-xs">
                <div className="flex items-baseline gap-1.5">
                  <dt className="font-bold text-ink-muted">On-Budget Cash</dt>
                  <dd>
                    <AmountText amount={data.budget.onBudgetCash} tone="neutral" size="row" />
                  </dd>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <dt className="font-bold text-ink-muted">Assigned</dt>
                  <dd>
                    <AmountText amount={data.budget.totalAssigned} tone="neutral" size="row" />
                  </dd>
                </div>
                <div className="flex items-baseline gap-1.5">
                  <dt className="font-bold text-ink-muted">Activity</dt>
                  <dd>
                    <AmountText
                      amount={data.budget.totalActivity}
                      tone={activityTone(data.budget.totalActivity)}
                      size="row"
                    />
                  </dd>
                </div>
                {data.budget.priorMonthsOverspending > 0 ? (
                  <div className="flex items-baseline gap-1.5">
                    <dt className="font-bold text-expense">Prior Overspending</dt>
                    <dd>
                      <AmountText
                        amount={-data.budget.priorMonthsOverspending}
                        tone="expense"
                        size="row"
                      />
                    </dd>
                  </div>
                ) : null}
              </dl>
            </section>

            {/* Derived YNAB + Runway Metrics Row */}
            <section
              aria-label="Financial health metrics"
              className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_1fr_1.65fr]"
            >
              <Card className="flex flex-col justify-between gap-2">
                <div className="text-xs font-bold text-ink-muted">Age of Money</div>
                <div className="font-mono text-[22px] leading-tight font-semibold text-ink tabular-nums">
                  {formatAgeOfMoney(data.budget.ageOfMoney)}
                </div>
                <p className="text-xs text-ink-muted">
                  {data.budget.ageOfMoney === null
                    ? 'Waiting for on-budget outflow history.'
                    : 'FIFO mean age across your recent outflows.'}
                </p>
              </Card>

              <Card className="flex flex-col justify-between gap-2">
                <div className="text-xs font-bold text-ink-muted">Daily Spend Allowance</div>
                <div>
                  <AmountText
                    amount={data.budget.dailyAllowance}
                    tone={availableTone(data.budget.dailyAllowance)}
                    size="display"
                  />
                </div>
                <p className="font-mono text-xs text-ink-muted tabular-nums">
                  {formatRupiah(data.budget.dailyAllowanceDetail.totalAvailable)} /{' '}
                  {String(data.budget.dailyAllowanceDetail.remainingDays)}{' '}
                  {data.budget.dailyAllowanceDetail.remainingDays === 1 ? 'day' : 'days'} left (WIB)
                </p>
              </Card>

              <Card className="flex flex-col justify-between gap-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-ink-muted">Financial Runway</div>
                  <div
                    role="radiogroup"
                    aria-label="Financial runway burn rate mode"
                    className="inline-flex items-center gap-1"
                  >
                    {(
                      [
                        { id: 'avg_3m', label: '3-Month Avg' },
                        { id: 'assigned_burn', label: 'Assigned Burn' },
                      ] as const
                    ).map((option) => {
                      const active = data.budget.runway.mode === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          disabled={updatingBurnMode}
                          onClick={() => {
                            void handleBurnModeChange(option.id);
                          }}
                          className={cx(
                            'min-h-11 cursor-pointer rounded-full border-[1.5px] px-3 text-xs font-bold md:min-h-8',
                            'transition-[border-color,background-color] duration-120 ease-out disabled:cursor-not-allowed disabled:opacity-60',
                            active
                              ? 'border-keyline bg-fill-available text-ribbon-ink'
                              : 'border-line-strong bg-canvas text-ink-muted hover:border-keyline hover:text-ink',
                          )}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-mono text-[22px] leading-tight font-semibold text-available tabular-nums">
                    {data.budget.runway.runwayMonths === null
                      ? '--'
                      : `${data.budget.runway.runwayMonths.toFixed(1)} months`}
                  </span>
                  {data.budget.runway.runwayMonths !== null ? (
                    <span className="font-mono text-xs font-semibold text-ink-muted tabular-nums">
                      (
                      {String(
                        data.budget.runway.runwayDays ?? Math.floor(data.budget.runway.runwayMonths * 30),
                      )}{' '}
                      days)
                    </span>
                  ) : (
                    <span className="text-xs text-ink-muted">No monthly burn recorded yet</span>
                  )}
                </div>

                <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                  <div className="flex items-baseline gap-1.5">
                    <dt className="font-bold text-ink-muted">Liquid Cash</dt>
                    <dd>
                      <AmountText amount={data.budget.runway.liquidCash} tone="neutral" size="row" />
                    </dd>
                  </div>
                  <div className="flex items-baseline gap-1.5">
                    <dt className="font-bold text-ink-muted">Monthly Burn</dt>
                    <dd className="flex items-baseline gap-0.5">
                      <AmountText
                        amount={data.budget.runway.burnRate}
                        tone={data.budget.runway.burnRate > 0 ? 'expense' : 'muted'}
                        size="row"
                      />
                      <span className="font-mono text-[11px] text-ink-muted">/mo</span>
                    </dd>
                  </div>
                </dl>

                {burnModeError !== null ? (
                  <p role="alert" className="text-xs font-bold text-expense">
                    {burnModeError}
                  </p>
                ) : null}
              </Card>
            </section>

            {/* Monthly Envelopes Table */}
            <Card flush>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b-2 border-line px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-display text-base font-semibold text-ink">Monthly Envelopes</h2>
                  <span className="font-mono text-xs font-semibold text-ink-muted tabular-nums">
                    {String(data.budget.envelopes.length)}{' '}
                    {data.budget.envelopes.length === 1 ? 'category' : 'categories'}
                  </span>
                  {overspentCount > 0 ? (
                    <RibbonBadge tone="expense">
                      <span className="font-mono tabular-nums">
                        {String(overspentCount)} Overspent
                      </span>
                    </RibbonBadge>
                  ) : null}
                </div>
                <p className="text-xs text-ink-muted">
                  Edit Assigned inline and press Enter to save.
                </p>
              </div>

              {data.budget.envelopes.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-ink-muted">
                  No top-level expense categories exist yet. Add expense categories in More to build envelopes.
                </div>
              ) : (
                <>
                  {/* Desktop table */}
                  <div className="hidden overflow-x-auto md:block">
                    <table className="w-full border-collapse text-left">
                      <thead>
                        <tr className="border-b-2 border-line bg-rail text-[11px] font-bold text-ink-muted">
                          <th scope="col" className="px-4 py-2.5">
                            Category
                          </th>
                          <th scope="col" className="px-3 py-2.5 text-right">
                            Assigned
                          </th>
                          <th scope="col" className="px-3 py-2.5 text-right">
                            Activity
                          </th>
                          <th scope="col" className="px-3 py-2.5 text-right">
                            Available
                          </th>
                          <th scope="col" className="px-4 py-2.5 text-right">
                            Target
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-line">
                        {data.budget.envelopes.map((env) => {
                          const target = resolvedTargets.get(env.categoryId);
                          const isOverspent = env.available < 0;
                          const isSaving = savingCategoryIds.has(env.categoryId);
                          const targetMatched = target !== undefined && env.assigned === target.amount;

                          return (
                            <tr
                              key={env.categoryId}
                              className={cx(
                                'transition-colors duration-120 ease-out hover:bg-elevated',
                                env.isArchived && 'opacity-75',
                              )}
                            >
                              <td className="px-4 py-2.5 align-middle">
                                <div className="flex flex-col items-start gap-1">
                                  <RibbonBadge colorKey={env.categoryId} archived={env.isArchived}>
                                    {env.name}
                                  </RibbonBadge>
                                  {env.rollover > 0 ? (
                                    <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                                      Rollover {formatRupiah(env.rollover)}
                                    </span>
                                  ) : null}
                                </div>
                              </td>

                              <td className="px-3 py-2.5 align-middle">
                                {renderAssignedEditor(env, true)}
                              </td>

                              <td className="px-3 py-2.5 text-right align-middle">
                                <AmountText
                                  amount={env.activity}
                                  tone={activityTone(env.activity)}
                                  size="row"
                                />
                              </td>

                              <td className="px-3 py-2.5 text-right align-middle">
                                {isOverspent ? (
                                  <div className="inline-flex items-center justify-end gap-2">
                                    <RibbonBadge tone="expense">
                                      <span className="font-mono tabular-nums">
                                        {formatRupiah(env.available)}
                                      </span>
                                    </RibbonBadge>
                                    <Button
                                      variant="outline"
                                      tone="expense"
                                      size="sm"
                                      onClick={() => {
                                        openMoveMoney({
                                          toId: env.categoryId,
                                          amount: Math.abs(env.available),
                                        });
                                      }}
                                    >
                                      Cover
                                    </Button>
                                  </div>
                                ) : (
                                  <AmountText
                                    amount={env.available}
                                    tone={availableTone(env.available)}
                                    size="row"
                                  />
                                )}
                              </td>

                              <td className="px-4 py-2.5 text-right align-middle">
                                {target !== undefined ? (
                                  <div className="inline-flex items-center justify-end gap-2">
                                    <div className="flex flex-col items-end">
                                      <AmountText amount={target.amount} tone="muted" size="row" />
                                      <span className="text-[11px] font-bold text-ink-muted">
                                        {target.isOverride ? 'Override' : 'Default'}
                                      </span>
                                    </div>
                                    <Button
                                      variant="outline"
                                      tone="available"
                                      size="sm"
                                      disabled={isSaving || targetMatched}
                                      onClick={() => {
                                        void handleSaveAssigned(env, target.amount);
                                      }}
                                    >
                                      <Target size={14} strokeWidth={1.75} aria-hidden="true" />
                                      {targetMatched ? 'Applied' : 'Apply Target'}
                                    </Button>
                                  </div>
                                ) : (
                                  <span className="font-mono text-xs text-ink-muted">--</span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="border-t-2 border-line bg-rail font-bold">
                          <th scope="row" className="px-4 py-3 text-xs text-ink">
                            Total
                          </th>
                          <td className="px-3 py-3 text-right">
                            <AmountText amount={data.budget.totalAssigned} tone="neutral" size="row" />
                          </td>
                          <td className="px-3 py-3 text-right">
                            <AmountText
                              amount={data.budget.totalActivity}
                              tone={activityTone(data.budget.totalActivity)}
                              size="row"
                            />
                          </td>
                          <td className="px-3 py-3 text-right">
                            <AmountText
                              amount={data.budget.totalAvailable}
                              tone={availableTone(data.budget.totalAvailable)}
                              size="row"
                            />
                          </td>
                          <td className="px-4 py-3 text-right">
                            {totalConfiguredTargets > 0 ? (
                              <AmountText amount={totalConfiguredTargets} tone="muted" size="row" />
                            ) : (
                              <span className="font-mono text-xs text-ink-muted">--</span>
                            )}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>

                  {/* Mobile stacked envelope rows */}
                  <div className="divide-y divide-line md:hidden">
                    {data.budget.envelopes.map((env) => {
                      const target = resolvedTargets.get(env.categoryId);
                      const isOverspent = env.available < 0;
                      const isSaving = savingCategoryIds.has(env.categoryId);
                      const targetMatched = target !== undefined && env.assigned === target.amount;

                      return (
                        <div
                          key={env.categoryId}
                          className={cx('flex flex-col gap-2.5 px-4 py-3', env.isArchived && 'opacity-75')}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <RibbonBadge colorKey={env.categoryId} archived={env.isArchived}>
                              {env.name}
                            </RibbonBadge>
                            {isOverspent ? (
                              <div className="flex items-center gap-2">
                                <RibbonBadge tone="expense">
                                  <span className="font-mono tabular-nums">
                                    {formatRupiah(env.available)}
                                  </span>
                                </RibbonBadge>
                                <Button
                                  variant="outline"
                                  tone="expense"
                                  size="sm"
                                  onClick={() => {
                                    openMoveMoney({
                                      toId: env.categoryId,
                                      amount: Math.abs(env.available),
                                    });
                                  }}
                                >
                                  Cover
                                </Button>
                              </div>
                            ) : (
                              <div className="flex items-baseline gap-1.5">
                                <span className="text-[11px] font-bold text-ink-muted">Available</span>
                                <AmountText
                                  amount={env.available}
                                  tone={availableTone(env.available)}
                                  size="row"
                                />
                              </div>
                            )}
                          </div>

                          <div className="flex flex-col gap-1">
                            <span className="text-[11px] font-bold text-ink-muted">Assigned</span>
                            {renderAssignedEditor(env, false)}
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="text-ink-muted">
                                Activity:{' '}
                                <AmountText
                                  amount={env.activity}
                                  tone={activityTone(env.activity)}
                                  size="row"
                                />
                              </span>
                              {env.rollover > 0 ? (
                                <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                                  Rollover {formatRupiah(env.rollover)}
                                </span>
                              ) : null}
                            </div>

                            {target !== undefined ? (
                              <div className="flex items-center gap-2">
                                <span className="text-ink-muted">
                                  Target: <AmountText amount={target.amount} tone="muted" size="row" />
                                </span>
                                <Button
                                  variant="outline"
                                  tone="available"
                                  size="sm"
                                  disabled={isSaving || targetMatched}
                                  onClick={() => {
                                    void handleSaveAssigned(env, target.amount);
                                  }}
                                >
                                  <Target size={14} strokeWidth={1.75} aria-hidden="true" />
                                  {targetMatched ? 'Applied' : 'Apply Target'}
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}

                    <div className="flex flex-wrap items-center justify-between gap-2 bg-rail px-4 py-3 text-xs font-bold">
                      <span className="text-ink">Total</span>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-ink-muted">
                          Assigned: <AmountText amount={data.budget.totalAssigned} tone="neutral" size="row" />
                        </span>
                        <span className="text-ink-muted">
                          Available:{' '}
                          <AmountText
                            amount={data.budget.totalAvailable}
                            tone={availableTone(data.budget.totalAvailable)}
                            size="row"
                          />
                        </span>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </Card>
          </>
        ) : null}
      </div>

      {data !== null ? (
        <MoveMoneyModal
          open={moveModal.open}
          onClose={() => {
            setMoveModal(CLOSED_MOVE_MODAL);
          }}
          month={month}
          readyToAssign={data.budget.readyToAssign}
          envelopes={data.budget.envelopes}
          initialFromId={moveModal.fromId}
          initialToId={moveModal.toId}
          initialAmount={moveModal.amount}
          onMoved={handleMoved}
        />
      ) : null}
    </div>
  );
}
