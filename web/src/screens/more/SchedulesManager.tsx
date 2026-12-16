import {
  SCHEDULE_CADENCES,
  jakartaDate,
  nextCadenceDate,
  parseIdr,
  type ScheduleCadence,
  type TransactionType,
} from '@granary/shared';
import { ArrowRight, Pause, Pencil, Play, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { CADENCE_LABELS } from '../../components/entry/RepeatPicker';
import { classifyTransferPair } from '../../components/entry/AccountGridPicker';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge, type RibbonTone } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type {
  AccountWithBalance,
  CategoryTreeNode,
  RunDueSchedulesResult,
  ScheduleRecord,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatDayLabel } from '../../lib/format';

type StatusFilter = 'all' | 'active' | 'paused';

interface ScheduleDraft {
  readonly type: TransactionType;
  readonly cadence: ScheduleCadence;
  readonly nextRunDate: string;
  readonly endDate: string;
  readonly accountId: string;
  readonly toAccountId: string;
  readonly categoryId: string;
  readonly amountText: string;
  readonly feeAmountText: string;
  readonly note: string;
  readonly description: string;
  readonly isActive: boolean;
}

const TYPE_TONE: Record<TransactionType, RibbonTone> = {
  income: 'income',
  expense: 'expense',
  transfer: 'transfer',
};

const TYPE_LABEL: Record<TransactionType, string> = {
  income: 'Income',
  expense: 'Expense',
  transfer: 'Transfer',
};

interface FlatCategoryOption {
  readonly id: string;
  readonly label: string;
  readonly type: 'income' | 'expense';
  readonly isArchived: boolean;
}

function flattenCategories(nodes: readonly CategoryTreeNode[]): FlatCategoryOption[] {
  const result: FlatCategoryOption[] = [];
  for (const parent of nodes) {
    result.push({
      id: parent.id,
      label: parent.name,
      type: parent.type,
      isArchived: parent.isArchived,
    });
    for (const child of parent.children) {
      result.push({
        id: child.id,
        label: `${parent.name} / ${child.name}`,
        type: child.type,
        isArchived: child.isArchived || parent.isArchived,
      });
    }
  }
  return result;
}

function buildEmptyDraft(accounts: readonly AccountWithBalance[]): ScheduleDraft {
  const firstActive = accounts.find((acc) => !acc.isHidden) ?? accounts[0];
  return {
    type: 'expense',
    cadence: 'every_month',
    nextRunDate: jakartaDate(),
    endDate: '',
    accountId: firstActive?.id ?? '',
    toAccountId: '',
    categoryId: '',
    amountText: '',
    feeAmountText: '0',
    note: '',
    description: '',
    isActive: true,
  };
}

export function SchedulesManager() {
  const { mutationVersion, notifyMutation } = useEntry();
  const [schedules, setSchedules] = useState<readonly ScheduleRecord[]>([]);
  const [accounts, setAccounts] = useState<readonly AccountWithBalance[]>([]);
  const [categories, setCategories] = useState<readonly CategoryTreeNode[]>([]);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [runningDue, setRunningDue] = useState(false);
  const [runDueResult, setRunDueResult] = useState<RunDueSchedulesResult | null>(null);
  const [toggleBusyId, setToggleBusyId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleRecord | null>(null);
  const [draft, setDraft] = useState<ScheduleDraft>(() => buildEmptyDraft([]));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const cadenceId = useId();
  const nextRunDateId = useId();
  const endDateId = useId();
  const accountIdField = useId();
  const toAccountIdField = useId();
  const categoryIdField = useId();
  const amountIdField = useId();
  const feeIdField = useId();
  const noteIdField = useId();
  const descIdField = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      api.schedules.list(undefined, { signal: controller.signal }),
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
    ])
      .then(([loadedSchedules, loadedAccounts, loadedCategories]) => {
        setSchedules(loadedSchedules);
        setAccounts(loadedAccounts.accounts);
        setCategories(loadedCategories);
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
  }, [mutationVersion, refreshTick]);

  const accountById = useMemo(
    () => new Map<string, AccountWithBalance>(accounts.map((acc) => [acc.id, acc])),
    [accounts],
  );

  const flatCategories = useMemo(() => flattenCategories(categories), [categories]);

  const categoryLabelById = useMemo(
    () => new Map<string, string>(flatCategories.map((cat) => [cat.id, cat.label])),
    [flatCategories],
  );

  const todayJakarta = jakartaDate();

  const counts = useMemo(() => {
    let active = 0;
    let paused = 0;
    let due = 0;
    for (const item of schedules) {
      if (item.isActive) {
        active += 1;
        if (item.nextRunDate <= todayJakarta) {
          due += 1;
        }
      } else {
        paused += 1;
      }
    }
    return { active, paused, due };
  }, [schedules, todayJakarta]);

  const visibleSchedules = useMemo(() => {
    if (statusFilter === 'active') return schedules.filter((item) => item.isActive);
    if (statusFilter === 'paused') return schedules.filter((item) => !item.isActive);
    return schedules;
  }, [schedules, statusFilter]);

  const selectableAccounts = useMemo(
    () =>
      accounts.filter(
        (acc) =>
          !acc.isHidden || acc.id === draft.accountId || acc.id === draft.toAccountId,
      ),
    [accounts, draft.accountId, draft.toAccountId],
  );

  const srcAccount = accountById.get(draft.accountId);
  const dstAccount = accountById.get(draft.toAccountId);
  const transferKind =
    draft.type === 'transfer' ? classifyTransferPair(srcAccount, dstAccount) : null;
  const transferRequiresCategory = draft.type === 'transfer' && transferKind === 'outflow';
  const transferAllowsCategory =
    draft.type === 'transfer' && (transferKind === 'outflow' || transferKind === 'inflow');

  const expectedCategoryType: 'income' | 'expense' =
    draft.type === 'income' || (draft.type === 'transfer' && transferKind === 'inflow')
      ? 'income'
      : 'expense';
  const selectableCategories = useMemo(
    () =>
      flatCategories.filter(
        (cat) => cat.type === expectedCategoryType && (!cat.isArchived || cat.id === draft.categoryId),
      ),
    [flatCategories, expectedCategoryType, draft.categoryId],
  );

  const nextFollowingDate = useMemo(() => {
    if (draft.nextRunDate === '') return null;
    try {
      return nextCadenceDate(draft.nextRunDate, draft.cadence);
    } catch {
      return null;
    }
  }, [draft.nextRunDate, draft.cadence]);

  const openCreateModal = (): void => {
    setEditingSchedule(null);
    setDraft(buildEmptyDraft(accounts));
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (schedule: ScheduleRecord): void => {
    setEditingSchedule(schedule);
    setDraft({
      type: schedule.type,
      cadence: schedule.cadence,
      nextRunDate: schedule.nextRunDate,
      endDate: schedule.endDate ?? '',
      accountId: schedule.accountId,
      toAccountId: schedule.toAccountId ?? '',
      categoryId: schedule.categoryId ?? '',
      amountText: String(schedule.amount),
      feeAmountText: String(schedule.feeAmount),
      note: schedule.note,
      description: schedule.description,
      isActive: schedule.isActive,
    });
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const handleRunDue = async (): Promise<void> => {
    setRunningDue(true);
    setError(null);
    try {
      const result = await api.schedules.runDue();
      setRunDueResult(result);
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setRunningDue(false);
    }
  };

  const handleToggleActive = async (schedule: ScheduleRecord): Promise<void> => {
    setToggleBusyId(schedule.id);
    setError(null);
    try {
      const updated = await api.schedules.update(schedule.id, { isActive: !schedule.isActive });
      setSchedules((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setToggleBusyId(null);
    }
  };

  const handleTypeSwitch = (nextType: TransactionType): void => {
    setDraft((prev) => {
      let nextToAccountId = nextType === 'transfer' ? prev.toAccountId : '';
      if (nextType === 'transfer' && (nextToAccountId === '' || nextToAccountId === prev.accountId)) {
        const alternative = accounts.find((acc) => !acc.isHidden && acc.id !== prev.accountId);
        nextToAccountId = alternative?.id ?? '';
      }
      const nextSrc = accountById.get(prev.accountId);
      const nextDst = accountById.get(nextToAccountId);
      const nextTransferKind =
        nextType === 'transfer' ? classifyTransferPair(nextSrc, nextDst) : null;
      const nextAllowsCategory =
        nextType !== 'transfer' || nextTransferKind === 'outflow' || nextTransferKind === 'inflow';
      const nextExpectedCatType: 'income' | 'expense' =
        nextType === 'income' || (nextType === 'transfer' && nextTransferKind === 'inflow')
          ? 'income'
          : 'expense';
      const currentCat = flatCategories.find((c) => c.id === prev.categoryId);
      const keepCategory =
        nextAllowsCategory && currentCat !== undefined && currentCat.type === nextExpectedCatType;
      return {
        ...prev,
        type: nextType,
        toAccountId: nextToAccountId,
        categoryId: keepCategory ? prev.categoryId : '',
        feeAmountText: nextType === 'transfer' ? prev.feeAmountText : '0',
      };
    });
    setFormError(null);
  };

  const handleSave = async (): Promise<void> => {
    if (draft.accountId === '') {
      setFormError('Select an account before saving.');
      return;
    }

    let parsedAmount: number;
    try {
      parsedAmount = parseIdr(draft.amountText);
    } catch {
      setFormError('Enter a valid positive integer Rupiah amount.');
      return;
    }
    if (parsedAmount <= 0) {
      setFormError('Amount must be greater than Rp 0.');
      return;
    }

    let parsedFee = 0;
    if (draft.type === 'transfer') {
      if (draft.toAccountId === '') {
        setFormError('Select a destination account for transfer schedules.');
        return;
      }
      if (draft.toAccountId === draft.accountId) {
        setFormError('Source and destination accounts must differ.');
        return;
      }
      if (draft.feeAmountText.trim() !== '') {
        try {
          parsedFee = parseIdr(draft.feeAmountText);
        } catch {
          setFormError('Transfer fee must be a non-negative integer Rupiah value.');
          return;
        }
        if (parsedFee < 0) {
          setFormError('Transfer fee cannot be negative.');
          return;
        }
      }
      if (transferRequiresCategory && draft.categoryId === '') {
        setFormError('On-Budget to Off-Budget transfers require an expense category.');
        return;
      }
    }

    const endDateValue = draft.endDate.trim() === '' ? null : draft.endDate.trim();
    if (draft.isActive && endDateValue !== null && endDateValue < draft.nextRunDate) {
      setFormError('End date must be on or after the next run date.');
      return;
    }

    const selectedCategory = flatCategories.find((cat) => cat.id === draft.categoryId);
    const effectiveCategoryId =
      draft.type === 'transfer'
        ? transferAllowsCategory &&
          selectedCategory !== undefined &&
          selectedCategory.type === expectedCategoryType
          ? selectedCategory.id
          : null
        : draft.categoryId === ''
          ? null
          : draft.categoryId;

    if (transferRequiresCategory && effectiveCategoryId === null) {
      setFormError('On-Budget to Off-Budget transfers require an expense category.');
      return;
    }

    const payload = {
      type: draft.type,
      cadence: draft.cadence,
      nextRunDate: draft.nextRunDate,
      endDate: endDateValue,
      accountId: draft.accountId,
      toAccountId: draft.type === 'transfer' ? draft.toAccountId : null,
      categoryId: effectiveCategoryId,
      amount: parsedAmount,
      feeAmount: draft.type === 'transfer' ? parsedFee : 0,
      note: draft.note.trim(),
      description: draft.description.trim(),
      isActive: draft.isActive,
    };

    setSaving(true);
    setFormError(null);
    try {
      if (editingSchedule === null) {
        await api.schedules.create(payload);
      } else {
        await api.schedules.update(editingSchedule.id, payload);
      }
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
      setModalOpen(false);
    } catch (err: unknown) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (editingSchedule === null) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      await api.schedules.remove(editingSchedule.id);
      notifyMutation();
      setRefreshTick((tick) => tick + 1);
      setModalOpen(false);
    } catch (err: unknown) {
      setFormError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-semibold text-ink">Repeat Schedules</h2>
          <p className="text-xs text-ink-muted">
            Automate recurring income, expenses, and transfers across 13 repeat cadences.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            tone="warning"
            size="sm"
            disabled={runningDue}
            onClick={() => {
              void handleRunDue();
            }}
          >
            <RefreshCw size={15} strokeWidth={1.75} className={runningDue ? 'animate-spin' : undefined} aria-hidden="true" />
            {runningDue ? 'Running...' : 'Run Due Now'}
          </Button>
          <Button variant="solid" tone="available" size="sm" onClick={openCreateModal}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            New Schedule
          </Button>
        </div>
      </div>

      {runDueResult !== null ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-control border-[1.5px] border-available bg-surface px-3.5 py-2.5 text-xs font-bold text-ink"
        >
          <span>
            {runDueResult.generatedCount > 0 ? (
              <>
                Generated{' '}
                <span className="font-mono text-available tabular-nums">
                  {String(runDueResult.generatedCount)}
                </span>{' '}
                {runDueResult.generatedCount === 1 ? 'transaction' : 'transactions'} from{' '}
                <span className="font-mono tabular-nums">
                  {String(runDueResult.processedScheduleIds.length)}
                </span>{' '}
                due {runDueResult.processedScheduleIds.length === 1 ? 'schedule' : 'schedules'} up to{' '}
                <span className="font-mono tabular-nums">{runDueResult.upToDate}</span>.
              </>
            ) : (
              <>
                No due schedules generated as of{' '}
                <span className="font-mono tabular-nums">{runDueResult.upToDate}</span>.
              </>
            )}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setRunDueResult(null);
            }}
          >
            Dismiss
          </Button>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-control border-[1.5px] border-line-strong bg-rail p-1" role="group" aria-label="Filter schedules">
          {(
            [
              ['all', `All (${String(schedules.length)})`],
              ['active', `Active (${String(counts.active)})`],
              ['paused', `Paused (${String(counts.paused)})`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={statusFilter === value}
              onClick={() => {
                setStatusFilter(value);
              }}
              className={cx(
                'min-h-11 cursor-pointer rounded-control border-[1.5px] px-3 font-mono text-xs font-semibold tabular-nums transition-colors duration-120 ease-out md:min-h-9',
                statusFilter === value
                  ? 'border-keyline bg-elevated text-ink'
                  : 'border-transparent text-ink-muted hover:text-ink',
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {counts.due > 0 ? (
          <span className="font-mono text-xs font-semibold text-warning tabular-nums">
            {String(counts.due)} due today or earlier
          </span>
        ) : null}
      </div>

      {error !== null ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-control border-[1.5px] border-expense bg-surface px-3 py-2 text-xs font-bold text-expense"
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

      {loading && schedules.length === 0 ? (
        <div className="flex flex-col gap-2" role="status" aria-live="polite">
          <div className="h-20 rounded-card border-2 border-line bg-surface" />
          <div className="h-20 rounded-card border-2 border-line bg-surface" />
        </div>
      ) : visibleSchedules.length === 0 ? (
        <Card className="flex flex-col items-start gap-3 py-6">
          <p className="text-sm text-ink-secondary">
            {schedules.length === 0
              ? 'No repeat schedules yet. Create one for rent, salary, bills, or recurring savings transfers.'
              : 'No schedules match this status filter.'}
          </p>
          {schedules.length === 0 ? (
            <Button variant="solid" tone="available" size="sm" onClick={openCreateModal}>
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              Create First Schedule
            </Button>
          ) : null}
        </Card>
      ) : (
        <Card flush>
          <ul className="divide-y divide-line">
            {visibleSchedules.map((schedule) => {
              const srcName = accountById.get(schedule.accountId)?.name ?? 'Account';
              const dstName =
                schedule.toAccountId !== null ? (accountById.get(schedule.toAccountId)?.name ?? 'Destination') : null;
              const catName =
                schedule.categoryId !== null ? (categoryLabelById.get(schedule.categoryId) ?? null) : null;
              const isDue = schedule.isActive && schedule.nextRunDate <= todayJakarta;
              const titleText =
                schedule.note !== ''
                  ? schedule.note
                  : catName !== null
                    ? catName
                    : schedule.type === 'transfer'
                      ? `${srcName} to ${dstName ?? 'Destination'}`
                      : `${TYPE_LABEL[schedule.type]} Schedule`;

              return (
                <li
                  key={schedule.id}
                  className={cx(
                    'flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between',
                    !schedule.isActive && 'opacity-65 grayscale',
                  )}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <RibbonBadge tone={TYPE_TONE[schedule.type]} archived={!schedule.isActive}>
                        {TYPE_LABEL[schedule.type]}
                      </RibbonBadge>
                      <RibbonBadge tone="warning" archived={!schedule.isActive}>
                        {CADENCE_LABELS[schedule.cadence]}
                      </RibbonBadge>
                      {!schedule.isActive ? (
                        <span className="rounded-full border border-line-strong bg-canvas px-2 py-0.5 text-[11px] font-bold text-ink-muted">
                          Paused
                        </span>
                      ) : isDue ? (
                        <span className="rounded-full border border-warning bg-canvas px-2 py-0.5 font-mono text-[11px] font-semibold text-warning">
                          Due
                        </span>
                      ) : null}
                    </div>

                    <p className="truncate text-sm font-bold text-ink">{titleText}</p>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-muted">
                      <span className="inline-flex items-center gap-1">
                        <span>{srcName}</span>
                        {schedule.type === 'transfer' && dstName !== null ? (
                          <>
                            <ArrowRight size={12} strokeWidth={1.75} aria-hidden="true" />
                            <span>{dstName}</span>
                          </>
                        ) : null}
                      </span>
                      {catName !== null && schedule.note !== '' ? <span>{catName}</span> : null}
                      {schedule.feeAmount > 0 ? (
                        <span className="font-mono tabular-nums">
                          Fee: <AmountText amount={schedule.feeAmount} tone="muted" />
                        </span>
                      ) : null}
                      <span className="font-mono tabular-nums">
                        Next: {schedule.nextRunDate} ({formatDayLabel(schedule.nextRunDate)})
                      </span>
                      {schedule.endDate !== null ? (
                        <span className="font-mono tabular-nums">Ends: {schedule.endDate}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 sm:justify-end">
                    <AmountText
                      amount={schedule.amount}
                      tone={schedule.type === 'income' ? 'income' : schedule.type === 'expense' ? 'expense' : 'transfer'}
                      size="kpi"
                    />

                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={toggleBusyId === schedule.id}
                        aria-label={schedule.isActive ? `Pause ${titleText}` : `Resume ${titleText}`}
                        title={schedule.isActive ? 'Pause schedule' : 'Resume schedule'}
                        onClick={() => {
                          void handleToggleActive(schedule);
                        }}
                      >
                        {schedule.isActive ? (
                          <Pause size={16} strokeWidth={1.75} aria-hidden="true" />
                        ) : (
                          <Play size={16} strokeWidth={1.75} aria-hidden="true" />
                        )}
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        aria-label={`Edit ${titleText}`}
                        onClick={() => {
                          openEditModal(schedule);
                        }}
                      >
                        <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <ModalSheet
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
        }}
        title={editingSchedule === null ? 'New Repeat Schedule' : 'Edit Repeat Schedule'}
        placement="center"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void handleSave();
          }}
          className="flex flex-col gap-3.5"
        >
          <div className="grid grid-cols-3 gap-1.5 rounded-control border-[1.5px] border-line-strong bg-canvas p-1" role="group" aria-label="Transaction type">
            {(['income', 'expense', 'transfer'] as const).map((txType) => {
              const selected = draft.type === txType;
              const activeClass =
                txType === 'income'
                  ? 'border-keyline bg-fill-income text-ribbon-ink'
                  : txType === 'expense'
                    ? 'border-keyline bg-fill-expense text-ribbon-ink'
                    : 'border-keyline bg-fill-transfer text-ribbon-ink';
              return (
                <button
                  key={txType}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    handleTypeSwitch(txType);
                  }}
                  className={cx(
                    'min-h-11 cursor-pointer rounded-control border-[1.5px] font-display text-xs font-semibold transition-colors duration-120 ease-out md:min-h-9',
                    selected ? activeClass : 'border-transparent text-ink-muted hover:text-ink',
                  )}
                >
                  {TYPE_LABEL[txType]}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={cadenceId} className="text-xs font-bold text-ink-muted">
                Repeat Cadence
              </label>
              <select
                id={cadenceId}
                value={draft.cadence}
                onChange={(event) => {
                  const next = event.target.value as ScheduleCadence;
                  setDraft((prev) => ({ ...prev, cadence: next }));
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
              >
                {SCHEDULE_CADENCES.map((cadence) => (
                  <option key={cadence} value={cadence}>
                    {CADENCE_LABELS[cadence]}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={amountIdField} className="text-xs font-bold text-ink-muted">
                Amount (IDR)
              </label>
              <input
                id={amountIdField}
                type="text"
                inputMode="numeric"
                required
                placeholder="e.g. 500000"
                value={draft.amountText}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, amountText: event.target.value }));
                  setFormError(null);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={nextRunDateId} className="text-xs font-bold text-ink-muted">
                Next Run Date
              </label>
              <input
                id={nextRunDateId}
                type="date"
                required
                value={draft.nextRunDate}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, nextRunDate: event.target.value }));
                  setFormError(null);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums"
              />
              {nextFollowingDate !== null ? (
                <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                  Following run: {nextFollowingDate}
                </span>
              ) : null}
            </div>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={endDateId} className="text-xs font-bold text-ink-muted">
                End Date (Optional)
              </label>
              <div className="flex items-center gap-1.5">
                <input
                  id={endDateId}
                  type="date"
                  min={draft.nextRunDate}
                  value={draft.endDate}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, endDate: event.target.value }));
                    setFormError(null);
                  }}
                  className="min-h-11 min-w-0 flex-1 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums"
                />
                {draft.endDate !== '' ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setDraft((prev) => ({ ...prev, endDate: '' }));
                    }}
                  >
                    Clear
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={accountIdField} className="text-xs font-bold text-ink-muted">
                {draft.type === 'transfer' ? 'From Account' : 'Account'}
              </label>
              <select
                id={accountIdField}
                required
                value={draft.accountId}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, accountId: event.target.value }));
                  setFormError(null);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
              >
                <option value="">Select account...</option>
                {selectableAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.name} ({acc.isOnBudget ? 'On-Budget' : 'Off-Budget'})
                  </option>
                ))}
              </select>
            </div>

            {draft.type === 'transfer' ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={toAccountIdField} className="text-xs font-bold text-ink-muted">
                  To Account
                </label>
                <select
                  id={toAccountIdField}
                  required
                  value={draft.toAccountId}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, toAccountId: event.target.value }));
                    setFormError(null);
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
                >
                  <option value="">Select destination...</option>
                  {selectableAccounts
                    .filter((acc) => acc.id !== draft.accountId)
                    .map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name} ({acc.isOnBudget ? 'On-Budget' : 'Off-Budget'})
                      </option>
                    ))}
                </select>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={categoryIdField} className="text-xs font-bold text-ink-muted">
                  Category
                </label>
                <select
                  id={categoryIdField}
                  value={draft.categoryId}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, categoryId: event.target.value }));
                    setFormError(null);
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
                >
                  <option value="">Uncategorized</option>
                  {selectableCategories.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {draft.type === 'transfer' ? (
            <div className={cx('grid grid-cols-1 gap-3', transferAllowsCategory && 'sm:grid-cols-2')}>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={feeIdField} className="text-xs font-bold text-ink-muted">
                  Transfer Fee (IDR)
                </label>
                <input
                  id={feeIdField}
                  type="text"
                  inputMode="numeric"
                  value={draft.feeAmountText}
                  onChange={(event) => {
                    setDraft((prev) => ({ ...prev, feeAmountText: event.target.value }));
                    setFormError(null);
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums"
                />
              </div>

              {transferAllowsCategory ? (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={categoryIdField} className="text-xs font-bold text-ink-muted">
                    {transferRequiresCategory
                      ? 'Expense Category (Required)'
                      : 'Income Category (Optional)'}
                  </label>
                  <select
                    id={categoryIdField}
                    required={transferRequiresCategory}
                    value={
                      selectableCategories.some((cat) => cat.id === draft.categoryId)
                        ? draft.categoryId
                        : ''
                    }
                    onChange={(event) => {
                      setDraft((prev) => ({ ...prev, categoryId: event.target.value }));
                      setFormError(null);
                    }}
                    className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
                  >
                    <option value="">{transferRequiresCategory ? 'Select category...' : 'None'}</option>
                    {selectableCategories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.label}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="flex flex-col gap-1.5">
            <label htmlFor={noteIdField} className="text-xs font-bold text-ink-muted">
              Note
            </label>
            <input
              id={noteIdField}
              type="text"
              maxLength={500}
              placeholder="e.g. Monthly internet bill"
              value={draft.note}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, note: event.target.value }));
              }}
              className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={descIdField} className="text-xs font-bold text-ink-muted">
              Description (Optional)
            </label>
            <textarea
              id={descIdField}
              rows={2}
              maxLength={2000}
              value={draft.description}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, description: event.target.value }));
              }}
              className="rounded-control border-[1.5px] border-line-strong bg-canvas p-2.5 text-sm font-medium text-ink"
            />
          </div>

          <label className="flex min-h-11 cursor-pointer items-center justify-between rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2">
            <span className="text-xs font-bold text-ink">Schedule Active</span>
            <input
              type="checkbox"
              checked={draft.isActive}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, isActive: event.target.checked }));
              }}
              className="size-4 accent-available"
            />
          </label>

          {formError !== null ? (
            <p
              role="alert"
              className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense"
            >
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line pt-3">
            {editingSchedule !== null ? (
              <Button
                variant={confirmDelete ? 'solid' : 'outline'}
                tone="expense"
                size="md"
                disabled={saving}
                onClick={() => {
                  void handleDelete();
                }}
              >
                <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" />
                {confirmDelete ? 'Confirm Delete' : 'Delete'}
              </Button>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="md"
                disabled={saving}
                onClick={() => {
                  setModalOpen(false);
                }}
              >
                Cancel
              </Button>
              <Button type="submit" variant="solid" tone="available" size="md" disabled={saving}>
                {saving ? 'Saving...' : editingSchedule === null ? 'Create Schedule' : 'Save Schedule'}
              </Button>
            </div>
          </div>
        </form>
      </ModalSheet>
    </div>
  );
}
