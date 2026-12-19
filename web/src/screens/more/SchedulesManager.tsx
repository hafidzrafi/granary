import {
  SCHEDULE_CADENCES,
  jakartaDate,
  nextCadenceDate,
  type ScheduleCadence,
  type TransactionType,
} from '@granary/shared';
import {
  ArrowLeftRight,
  ArrowRight,
  ChevronRight,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  AccountGridPicker,
  classifyTransferPair,
  type AccountPickerTarget,
} from '../../components/entry/AccountGridPicker';
import { AmountKeypadSheet } from '../../components/entry/AmountKeypad';
import { CategoryPicker } from '../../components/entry/CategoryPicker';
import { CADENCE_LABELS } from '../../components/entry/RepeatPicker';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge, type RibbonTone } from '../../components/ui/RibbonBadge';
import { RupiahInput } from '../../components/ui/RupiahInput';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type {
  AccountWithBalance,
  CategoryTreeNode,
  GroupedAccounts,
  RunDueSchedulesResult,
  ScheduleRecord,
} from '../../lib/api';
import { createCalculatorState, type CalculatorState } from '../../lib/calculator';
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
  readonly amount: number | null;
  readonly feeAmount: number | null;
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
  readonly colorKey: string;
  readonly colorName: string | null;
  readonly label: string;
  readonly type: 'income' | 'expense';
  readonly isArchived: boolean;
}

function flattenCategories(nodes: readonly CategoryTreeNode[]): FlatCategoryOption[] {
  const result: FlatCategoryOption[] = [];
  for (const parent of nodes) {
    result.push({
      id: parent.id,
      colorKey: parent.id,
      colorName: parent.icon || null,
      label: parent.name,
      type: parent.type,
      isArchived: parent.isArchived,
    });
    for (const child of parent.children) {
      result.push({
        id: child.id,
        colorKey: parent.id,
        colorName: child.icon || parent.icon || null,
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
    amount: null,
    feeAmount: 0,
    note: '',
    description: '',
    isActive: true,
  };
}

export function SchedulesManager() {
  const { mutationVersion, notifyMutation } = useEntry();
  const [schedules, setSchedules] = useState<readonly ScheduleRecord[]>([]);
  const [accountGroups, setAccountGroups] = useState<readonly GroupedAccounts[]>([]);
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

  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [transferPickerTarget, setTransferPickerTarget] = useState<'from' | 'to'>('from');
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false);
  const [keypadTarget, setKeypadTarget] = useState<'amount' | 'fee' | null>(null);
  const [keypadState, setKeypadState] = useState<CalculatorState>(() => createCalculatorState(0));

  const cadenceId = useId();
  const nextRunDateId = useId();
  const endDateId = useId();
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
        setAccountGroups(loadedAccounts.groups);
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

  const categoryById = useMemo(
    () => new Map<string, FlatCategoryOption>(flatCategories.map((cat) => [cat.id, cat])),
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

  const pickerAccountGroups = useMemo<readonly GroupedAccounts[]>(
    () =>
      accountGroups
        .map((entry) => ({
          ...entry,
          accounts: entry.accounts.filter(
            (acc) => !acc.isHidden || acc.id === draft.accountId || acc.id === draft.toAccountId,
          ),
        }))
        .filter((entry) => entry.accounts.length > 0),
    [accountGroups, draft.accountId, draft.toAccountId],
  );

  const activeCategoryTree = useMemo<readonly CategoryTreeNode[]>(() => {
    const filtered: CategoryTreeNode[] = [];
    for (const parent of categories) {
      if (parent.isArchived && parent.id !== draft.categoryId) continue;
      filtered.push({
        ...parent,
        children: parent.children.filter((child) => !child.isArchived || child.id === draft.categoryId),
      });
    }
    return filtered;
  }, [categories, draft.categoryId]);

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

  const selectedCategoryOption = useMemo(() => {
    const candidate = categoryById.get(draft.categoryId);
    if (candidate === undefined || candidate.type !== expectedCategoryType) return null;
    return candidate;
  }, [categoryById, draft.categoryId, expectedCategoryType]);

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
    setAccountPickerOpen(false);
    setCategoryPickerOpen(false);
    setKeypadTarget(null);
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
      amount: schedule.amount,
      feeAmount: schedule.feeAmount,
      note: schedule.note,
      description: schedule.description,
      isActive: schedule.isActive,
    });
    setConfirmDelete(false);
    setFormError(null);
    setAccountPickerOpen(false);
    setCategoryPickerOpen(false);
    setKeypadTarget(null);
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
      const currentCat = categoryById.get(prev.categoryId);
      const keepCategory =
        nextAllowsCategory && currentCat !== undefined && currentCat.type === nextExpectedCatType;
      return {
        ...prev,
        type: nextType,
        toAccountId: nextToAccountId,
        categoryId: keepCategory ? prev.categoryId : '',
        feeAmount: nextType === 'transfer' ? prev.feeAmount : 0,
      };
    });
    setFormError(null);
  };

  const handleAccountSelected = (pickedId: string, target: AccountPickerTarget): void => {
    setDraft((prev) => {
      const nextAccountId = target === 'to' ? prev.accountId : pickedId;
      const nextToAccountId = target === 'to' ? pickedId : prev.toAccountId;
      if (prev.type !== 'transfer') {
        return { ...prev, accountId: nextAccountId };
      }
      const nextSrc = accountById.get(nextAccountId);
      const nextDst = accountById.get(nextToAccountId);
      const nextTransferKind = classifyTransferPair(nextSrc, nextDst);
      const nextAllowsCategory = nextTransferKind === 'outflow' || nextTransferKind === 'inflow';
      const nextExpectedCatType: 'income' | 'expense' =
        nextTransferKind === 'inflow' ? 'income' : 'expense';
      const currentCat = categoryById.get(prev.categoryId);
      const keepCategory =
        nextAllowsCategory && currentCat !== undefined && currentCat.type === nextExpectedCatType;
      return {
        ...prev,
        accountId: nextAccountId,
        toAccountId: nextToAccountId,
        categoryId: keepCategory ? prev.categoryId : '',
      };
    });
    setFormError(null);
  };

  const handleSwapTransferAccounts = (): void => {
    setDraft((prev) => {
      if (prev.type !== 'transfer') return prev;
      const nextAccountId = prev.toAccountId;
      const nextToAccountId = prev.accountId;
      const nextSrc = accountById.get(nextAccountId);
      const nextDst = accountById.get(nextToAccountId);
      const nextTransferKind = classifyTransferPair(nextSrc, nextDst);
      const nextAllowsCategory = nextTransferKind === 'outflow' || nextTransferKind === 'inflow';
      const nextExpectedCatType: 'income' | 'expense' =
        nextTransferKind === 'inflow' ? 'income' : 'expense';
      const currentCat = categoryById.get(prev.categoryId);
      const keepCategory =
        nextAllowsCategory && currentCat !== undefined && currentCat.type === nextExpectedCatType;
      return {
        ...prev,
        accountId: nextAccountId,
        toAccountId: nextToAccountId,
        categoryId: keepCategory ? prev.categoryId : '',
      };
    });
    setFormError(null);
  };

  const openKeypadFor = (target: 'amount' | 'fee'): void => {
    const initial = target === 'amount' ? (draft.amount ?? 0) : (draft.feeAmount ?? 0);
    setKeypadState(createCalculatorState(Math.max(0, initial)));
    setKeypadTarget(target);
  };

  const handleSave = async (): Promise<void> => {
    if (draft.accountId === '') {
      setFormError('Select an account before saving.');
      return;
    }

    const parsedAmount = draft.amount ?? 0;
    if (parsedAmount <= 0) {
      setFormError('Amount must be greater than Rp 0.');
      return;
    }

    const parsedFee = draft.type === 'transfer' ? Math.max(0, draft.feeAmount ?? 0) : 0;

    if (draft.type === 'transfer') {
      if (draft.toAccountId === '') {
        setFormError('Select a destination account for transfer schedules.');
        return;
      }
      if (draft.toAccountId === draft.accountId) {
        setFormError('Source and destination accounts must differ.');
        return;
      }
      if (transferRequiresCategory && selectedCategoryOption === null) {
        setFormError('On-Budget to Off-Budget transfers require an expense category.');
        return;
      }
    }

    const endDateValue = draft.endDate.trim() === '' ? null : draft.endDate.trim();
    if (draft.isActive && endDateValue !== null && endDateValue < draft.nextRunDate) {
      setFormError('End date must be on or after the next run date.');
      return;
    }

    const effectiveCategoryId =
      draft.type === 'transfer'
        ? transferAllowsCategory && selectedCategoryOption !== null
          ? selectedCategoryOption.id
          : null
        : selectedCategoryOption !== null
          ? selectedCategoryOption.id
          : null;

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
      feeAmount: parsedFee,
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
      <div className="flex flex-wrap items-start justify-end gap-3 md:justify-between">
        <div className="hidden md:block">
          <h2 className="font-display text-lg font-semibold text-ink">Repeat Schedules</h2>
          <p className="text-xs text-ink-muted">
            Automate recurring income, expenses, and transfers across 14 repeat cadences.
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
                schedule.categoryId !== null ? (categoryById.get(schedule.categoryId)?.label ?? null) : null;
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
        mobilePresentation="fullscreen"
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
              <RupiahInput
                id={amountIdField}
                value={draft.amount}
                allowEmpty
                placeholder="500.000"
                disabled={saving}
                onChange={(nextValue) => {
                  setDraft((prev) => ({ ...prev, amount: nextValue }));
                  setFormError(null);
                }}
                onOpenKeypad={() => {
                  openKeypadFor('amount');
                }}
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

          {draft.type === 'transfer' ? (
            <div className="flex flex-col gap-2">
              <span className="text-xs font-bold text-ink-muted">Transfer Accounts</span>
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setTransferPickerTarget('from');
                    setAccountPickerOpen(true);
                  }}
                  className="flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-1.5 text-left transition-colors duration-120 hover:border-keyline"
                >
                  <span className="text-[10px] font-bold text-ink-muted">From</span>
                  <span className="w-full truncate text-xs font-bold text-ink">
                    {srcAccount?.name ?? 'Select source'}
                  </span>
                </button>

                <Button
                  variant="outline"
                  size="icon"
                  aria-label="Swap source and destination accounts"
                  onClick={handleSwapTransferAccounts}
                >
                  <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
                </Button>

                <button
                  type="button"
                  onClick={() => {
                    setTransferPickerTarget('to');
                    setAccountPickerOpen(true);
                  }}
                  className="flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-1.5 text-left transition-colors duration-120 hover:border-keyline"
                >
                  <span className="text-[10px] font-bold text-ink-muted">To</span>
                  <span className="w-full truncate text-xs font-bold text-ink">
                    {dstAccount?.name ?? 'Select destination'}
                  </span>
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-bold text-ink-muted">Account</span>
                <button
                  type="button"
                  onClick={() => {
                    setAccountPickerOpen(true);
                  }}
                  className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2 text-left transition-colors duration-120 hover:border-keyline"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate text-sm font-semibold text-ink">
                      {srcAccount?.name ?? 'Select account...'}
                    </span>
                    {srcAccount !== undefined && !srcAccount.isOnBudget ? (
                      <RibbonBadge tone="available" className="px-1.5 py-0 text-[10px]">
                        Off-Budget
                      </RibbonBadge>
                    ) : null}
                  </div>
                  <ChevronRight size={16} strokeWidth={1.75} className="shrink-0 text-ink-muted" aria-hidden="true" />
                </button>
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-bold text-ink-muted">Category</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryPickerOpen(true);
                    }}
                    className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2 text-left transition-colors duration-120 hover:border-keyline"
                  >
                    {selectedCategoryOption !== null ? (
                      <RibbonBadge
                        colorKey={selectedCategoryOption.colorKey}
                        colorName={selectedCategoryOption.colorName}
                        archived={selectedCategoryOption.isArchived}
                      >
                        {selectedCategoryOption.label}
                      </RibbonBadge>
                    ) : (
                      <span className="truncate text-sm font-semibold text-ink-muted">Uncategorized</span>
                    )}
                    <ChevronRight size={16} strokeWidth={1.75} className="shrink-0 text-ink-muted" aria-hidden="true" />
                  </button>
                  {selectedCategoryOption !== null ? (
                    <Button
                      variant="outline"
                      size="icon"
                      aria-label="Clear category"
                      onClick={() => {
                        setDraft((prev) => ({ ...prev, categoryId: '' }));
                      }}
                    >
                      <X size={15} strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              </div>
            </div>
          )}

          {draft.type === 'transfer' ? (
            <div className={cx('grid grid-cols-1 gap-3', transferAllowsCategory && 'sm:grid-cols-2')}>
              <div className="flex flex-col gap-1.5">
                <label htmlFor={feeIdField} className="text-xs font-bold text-ink-muted">
                  Transfer Fee (IDR)
                </label>
                <RupiahInput
                  id={feeIdField}
                  value={draft.feeAmount}
                  allowEmpty
                  placeholder="0"
                  disabled={saving}
                  onChange={(nextValue) => {
                    setDraft((prev) => ({ ...prev, feeAmount: nextValue }));
                    setFormError(null);
                  }}
                  onOpenKeypad={() => {
                    openKeypadFor('fee');
                  }}
                />
              </div>

              {transferAllowsCategory ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-bold text-ink-muted">
                    {transferRequiresCategory
                      ? 'Expense Category (Required)'
                      : 'Income Category (Optional)'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryPickerOpen(true);
                      }}
                      className={cx(
                        'flex min-h-11 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] bg-canvas px-3 py-2 text-left transition-colors duration-120 hover:border-keyline',
                        transferRequiresCategory && selectedCategoryOption === null
                          ? 'border-expense'
                          : 'border-line-strong',
                      )}
                    >
                      {selectedCategoryOption !== null ? (
                        <RibbonBadge
                          colorKey={selectedCategoryOption.colorKey}
                          colorName={selectedCategoryOption.colorName}
                          archived={selectedCategoryOption.isArchived}
                        >
                          {selectedCategoryOption.label}
                        </RibbonBadge>
                      ) : (
                        <span className="truncate text-sm font-semibold text-ink-muted">
                          {transferRequiresCategory ? 'Select expense category...' : 'None (Optional)'}
                        </span>
                      )}
                      <ChevronRight size={16} strokeWidth={1.75} className="shrink-0 text-ink-muted" aria-hidden="true" />
                    </button>
                    {!transferRequiresCategory && selectedCategoryOption !== null ? (
                      <Button
                        variant="outline"
                        size="icon"
                        aria-label="Clear category"
                        onClick={() => {
                          setDraft((prev) => ({ ...prev, categoryId: '' }));
                        }}
                      >
                        <X size={15} strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>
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

          <button
            type="button"
            role="switch"
            aria-checked={draft.isActive}
            onClick={() => {
              setDraft((prev) => ({ ...prev, isActive: !prev.isActive }));
            }}
            className={cx(
              'flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-control border-[1.5px] px-3 py-2.5 text-left',
              'transition-[border-color,background-color] duration-120 ease-out',
              draft.isActive ? 'border-keyline bg-elevated' : 'border-line-strong bg-canvas hover:border-keyline',
            )}
          >
            <div className="flex flex-col">
              <span className="text-[13px] font-bold text-ink">Schedule Active</span>
              <span className="text-xs text-ink-muted">
                {draft.isActive
                  ? 'Generates transactions automatically when due or via Run Due Now.'
                  : 'Paused; skipped until resumed.'}
              </span>
            </div>
            <span
              aria-hidden="true"
              className={cx(
                'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border-[1.5px] border-keyline p-0.5 transition-colors duration-120 ease-out',
                draft.isActive ? 'bg-fill-available' : 'bg-surface',
              )}
            >
              <span
                className={cx(
                  'size-4 rounded-full border-[1.5px] border-keyline bg-canvas transition-transform duration-120 ease-out',
                  draft.isActive ? 'translate-x-5' : 'translate-x-0',
                )}
              />
            </span>
          </button>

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

      <AccountGridPicker
        open={accountPickerOpen}
        onClose={() => {
          setAccountPickerOpen(false);
        }}
        mode={draft.type === 'transfer' ? 'transfer' : 'single'}
        selectedAccountId={draft.accountId || null}
        toAccountId={draft.toAccountId || null}
        activeTransferTarget={transferPickerTarget}
        feeAmount={draft.feeAmount ?? 0}
        transferCategoryName={selectedCategoryOption?.label ?? null}
        onSelectAccount={handleAccountSelected}
        onSwapTransfer={handleSwapTransferAccounts}
        onOpenFeeKeypad={() => {
          setAccountPickerOpen(false);
          openKeypadFor('fee');
        }}
        onOpenTransferCategory={() => {
          setCategoryPickerOpen(true);
        }}
        groups={pickerAccountGroups}
      />

      <CategoryPicker
        open={categoryPickerOpen}
        onClose={() => {
          setCategoryPickerOpen(false);
        }}
        type={expectedCategoryType}
        selectedId={selectedCategoryOption?.id ?? null}
        onSelect={(pickedCategoryId) => {
          setDraft((prev) => ({ ...prev, categoryId: pickedCategoryId }));
          setFormError(null);
        }}
        categories={activeCategoryTree}
      />

      <AmountKeypadSheet
        open={keypadTarget !== null}
        onClose={() => {
          setKeypadTarget(null);
        }}
        title={keypadTarget === 'fee' ? 'Transfer Fee' : 'Schedule Amount'}
        state={keypadState}
        onChange={setKeypadState}
        onApply={(evaluated) => {
          const val = Number.isSafeInteger(Number(evaluated.display))
            ? Math.max(0, Number(evaluated.display))
            : 0;
          if (keypadTarget === 'fee') {
            setDraft((prev) => ({ ...prev, feeAmount: val }));
          } else if (keypadTarget === 'amount') {
            setDraft((prev) => ({ ...prev, amount: val > 0 ? val : null }));
          }
          setFormError(null);
        }}
      />
    </div>
  );
}
