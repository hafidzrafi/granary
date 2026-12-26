import {
  jakartaDate,
  jakartaNowIso,
  nextCadenceDate,
  type CategoryType,
  type ScheduleCadence,
  type TransactionType,
} from '@granary/shared';
import {
  ArrowLeftRight,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Copy,
  Repeat,
  Split,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  api,
  errorMessage,
  isAbortError,
  type AccountWithBalance,
  type BookmarkRecord,
  type CategoryTreeNode,
  type CreateTransactionRequest,
  type GroupedAccounts,
  type TransactionDto,
  type UpdateTransactionRequest,
} from '../../lib/api';
import {
  calculatorValue,
  createCalculatorState,
  evaluateCalculator,
  type CalculatorState,
} from '../../lib/calculator';
import { cx } from '../../lib/cx';
import { formatRupiah, formatTime } from '../../lib/format';
import { useEntry } from '../layout/AppShell';
import { AmountText } from '../ui/AmountText';
import { Button } from '../ui/Button';
import { RibbonBadge } from '../ui/RibbonBadge';
import { AccountGridPicker, classifyTransferPair, type AccountPickerTarget } from './AccountGridPicker';
import { AmountKeypad, AmountKeypadSheet } from './AmountKeypad';
import { BookmarkPicker } from './BookmarkPicker';
import { CategoryPicker } from './CategoryPicker';
import { CADENCE_LABELS, RepeatPicker } from './RepeatPicker';
import { SplitEditor, isSplitValid, type SplitDraftLine } from './SplitEditor';

type EntryDrawer =
  | 'amount'
  | 'fee'
  | 'account'
  | 'transfer-from'
  | 'transfer-to'
  | 'category'
  | 'split'
  | 'repeat'
  | 'bookmark';

export interface EntryPanelProps {
  variant?: 'inline' | 'sheet';
  onSaved?: () => void;
}

const SEGMENTS: readonly {
  readonly type: TransactionType;
  readonly label: string;
  readonly activeClass: string;
}[] = [
  { type: 'income', label: 'Income', activeClass: 'bg-fill-income text-ribbon-ink border-keyline' },
  { type: 'expense', label: 'Expenses', activeClass: 'bg-fill-expense text-ribbon-ink border-keyline' },
  { type: 'transfer', label: 'Transfer', activeClass: 'bg-fill-transfer text-ribbon-ink border-keyline' },
];

function nowJakartaTime(): string {
  return formatTime(jakartaNowIso());
}

function buildOccurredAt(txDate: string, txTime: string): string {
  const cleanTime = /^\d{2}:\d{2}$/.test(txTime) ? txTime : '00:00';
  const instant = new Date(`${txDate}T${cleanTime}:00+07:00`);
  return Number.isNaN(instant.getTime()) ? jakartaNowIso() : instant.toISOString();
}

function parseTags(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .slice(0, 20);
}

export function EntryPanel({ variant = 'inline', onSaved }: EntryPanelProps) {
  const { request, openEntry, closeEntry, mutationVersion, notifyMutation } = useEntry();
  const editingId =
    request?.mode === 'edit' && request.transactionId !== undefined ? request.transactionId : null;
  const isEditing = editingId !== null;

  const [groups, setGroups] = useState<readonly GroupedAccounts[]>([]);
  const [allCategories, setAllCategories] = useState<readonly CategoryTreeNode[]>([]);

  const [type, setType] = useState<TransactionType>('expense');
  const [calcState, setCalcState] = useState<CalculatorState>(() => createCalculatorState(0));
  const [feeCalcState, setFeeCalcState] = useState<CalculatorState>(() => createCalculatorState(0));
  const [accountId, setAccountId] = useState<string | null>(null);
  const [toAccountId, setToAccountId] = useState<string | null>(null);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [txDate, setTxDate] = useState<string>(() => jakartaDate());
  const [txTime, setTxTime] = useState<string>(() => nowJakartaTime());
  const [note, setNote] = useState('');
  const [description, setDescription] = useState('');
  const [tagsText, setTagsText] = useState('');
  const [showDetails, setShowDetails] = useState(false);

  const [splitEnabled, setSplitEnabled] = useState(false);
  const [splitLines, setSplitLines] = useState<readonly SplitDraftLine[]>([]);

  const [repeatCadence, setRepeatCadence] = useState<ScheduleCadence | null>(null);
  const [repeatEndDate, setRepeatEndDate] = useState<string | null>(null);

  const [loadingTx, setLoadingTx] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [feedback, setFeedback] = useState<{ readonly kind: 'error' | 'ok'; readonly text: string } | null>(null);

  const [openDrawer, setOpenDrawer] = useState<EntryDrawer | null>(null);
  const autoAdvanceRef = useRef(false);
  const transferAccountsConfirmedRef = useRef(false);
  const pendingNextDrawerRef = useRef<EntryDrawer | null>(null);
  const autoOpenAmountScheduledRef = useRef(false);
  const footerRef = useRef<HTMLDivElement | null>(null);

  const isSheetOpen = variant !== 'sheet' || request !== null;

  useEffect(() => {
    if (!isSheetOpen) return;
    const controller = new AbortController();
    Promise.all([
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
    ])
      .then(([accRes, catRes]) => {
        setGroups(accRes.groups);
        setAllCategories(catRes);
        const firstVisible = accRes.accounts.find((acc) => !acc.isHidden) ?? accRes.accounts[0];
        setAccountId((prev) => prev ?? firstVisible?.id ?? null);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setFeedback({ kind: 'error', text: errorMessage(err) });
      });
    return () => {
      controller.abort();
    };
  }, [mutationVersion, isSheetOpen]);

  const allAccounts = useMemo(() => groups.flatMap((item) => item.accounts), [groups]);
  const visibleGroups = useMemo<readonly GroupedAccounts[]>(
    () =>
      groups
        .map((group) => ({
          ...group,
          accounts: group.accounts.filter((acc) => !acc.isHidden || acc.id === accountId || acc.id === toAccountId),
        }))
        .filter((group) => group.accounts.length > 0),
    [groups, accountId, toAccountId],
  );

  const accountById = useMemo(
    () => new Map<string, AccountWithBalance>(allAccounts.map((acc) => [acc.id, acc])),
    [allAccounts],
  );
  const accountNames = useMemo(
    () => new Map<string, string>(allAccounts.map((acc) => [acc.id, acc.name])),
    [allAccounts],
  );

  const activeCategories = useMemo<readonly CategoryTreeNode[]>(
    () =>
      allCategories
        .filter((parent) => !parent.isArchived)
        .map((parent) => ({
          ...parent,
          children: parent.children.filter((child) => !child.isArchived),
        })),
    [allCategories],
  );

  const categoryInfo = useMemo(() => {
    const map = new Map<
      string,
      { label: string; colorKey: string; colorName: string | null; type: CategoryType; archived: boolean }
    >();
    for (const parent of allCategories) {
      map.set(parent.id, {
        label: parent.name,
        colorKey: parent.id,
        colorName: parent.icon || null,
        type: parent.type,
        archived: parent.isArchived,
      });
      for (const child of parent.children) {
        map.set(child.id, {
          label: `${parent.name} > ${child.name}`,
          colorKey: parent.id,
          colorName: child.icon || parent.icon || null,
          type: child.type,
          archived: child.isArchived,
        });
      }
    }
    return map;
  }, [allCategories]);

  const categoryNames = useMemo(
    () => new Map<string, string>(Array.from(categoryInfo.entries()).map(([id, info]) => [id, info.label])),
    [categoryInfo],
  );

  const skipNextNewResetRef = useRef(false);

  const resetForm = useCallback(() => {
    setType('expense');
    setCalcState(createCalculatorState(0));
    setFeeCalcState(createCalculatorState(0));
    setToAccountId(null);
    setCategoryId(null);
    setTxDate(jakartaDate());
    setTxTime(nowJakartaTime());
    setNote('');
    setDescription('');
    setTagsText('');
    setShowDetails(false);
    setSplitEnabled(false);
    setSplitLines([]);
    setRepeatCadence(null);
    setRepeatEndDate(null);
    setConfirmDelete(false);
    setFeedback(null);
    transferAccountsConfirmedRef.current = false;
  }, []);

  const hydrateFromTx = useCallback((tx: TransactionDto) => {
    setType(tx.type);
    setCalcState(createCalculatorState(tx.amount));
    setFeeCalcState(createCalculatorState(tx.feeAmount));
    setAccountId(tx.accountId);
    setToAccountId(tx.toAccountId);
    setCategoryId(tx.categoryId);
    setTxDate(tx.txDate);
    setTxTime(formatTime(tx.occurredAt));
    setNote(tx.note);
    setDescription(tx.description);
    setTagsText(tx.tags.join(', '));
    setShowDetails(tx.description.trim() !== '' || tx.tags.length > 0);
    if (tx.isSplitParent && tx.splits.length >= 2) {
      setSplitEnabled(true);
      setSplitLines(
        tx.splits.map((line) => ({
          localId: line.id,
          categoryId: line.categoryId,
          amount: line.amount,
          note: line.note,
        })),
      );
    } else {
      setSplitEnabled(false);
      setSplitLines([]);
    }
    setRepeatCadence(null);
    setRepeatEndDate(null);
    setConfirmDelete(false);
    setFeedback(null);
    transferAccountsConfirmedRef.current = false;
  }, []);

  useEffect(() => {
    if (editingId === null) {
      if (request?.mode === 'new') {
        if (skipNextNewResetRef.current) {
          skipNextNewResetRef.current = false;
          return;
        }
        resetForm();
      }
      return;
    }
    const controller = new AbortController();
    setLoadingTx(true);
    setFeedback(null);
    api.transactions
      .get(editingId, { signal: controller.signal })
      .then((tx) => {
        hydrateFromTx(tx);
        setLoadingTx(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setFeedback({ kind: 'error', text: errorMessage(err) });
        setLoadingTx(false);
      });
    return () => {
      controller.abort();
    };
  }, [editingId, request?.mode, hydrateFromTx, resetForm]);

  const amount = calculatorValue(calcState);
  const feeAmount = calculatorValue(feeCalcState);

  const closeDrawer = useCallback(() => {
    const next = pendingNextDrawerRef.current;
    pendingNextDrawerRef.current = null;
    if (next === null) {
      autoAdvanceRef.current = false;
    }
    setOpenDrawer(next);
  }, []);

  const scrollFooterIntoView = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const node = footerRef.current;
      if (node !== null && typeof node.scrollIntoView === 'function') {
        node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
    });
  }, []);

  useEffect(() => {
    if (variant !== 'sheet') return;
    if (editingId !== null || request?.mode !== 'new') {
      autoOpenAmountScheduledRef.current = false;
      autoAdvanceRef.current = false;
      return;
    }
    if (autoOpenAmountScheduledRef.current) return;
    autoOpenAmountScheduledRef.current = true;
    if (amount === 0 && !skipNextNewResetRef.current) {
      autoAdvanceRef.current = true;
      setOpenDrawer('amount');
    }
  }, [variant, editingId, request?.mode, amount]);

  const srcAccount = accountId !== null ? accountById.get(accountId) : undefined;
  const dstAccount = toAccountId !== null ? accountById.get(toAccountId) : undefined;
  const transferKind = type === 'transfer' ? classifyTransferPair(srcAccount, dstAccount) : null;

  const pickerCategoryType: CategoryType =
    type === 'transfer' ? (transferKind === 'inflow' ? 'income' : 'expense') : type;

  const selectedCategory = categoryId !== null ? categoryInfo.get(categoryId) : undefined;
  const categoryMatchesCurrentType =
    selectedCategory !== undefined && selectedCategory.type === pickerCategoryType;

  const splitRemaining = useMemo(
    () => amount - splitLines.reduce((sum, line) => sum + line.amount, 0),
    [amount, splitLines],
  );
  const splitReady = !splitEnabled || isSplitValid(amount, splitLines);

  const handleTypeSwitch = (nextType: TransactionType): void => {
    setType(nextType);
    setFeedback(null);
    if (nextType === 'transfer') {
      setSplitEnabled(false);
      setSplitLines([]);
      transferAccountsConfirmedRef.current = false;
      if (toAccountId === null || toAccountId === accountId) {
        const alternate = allAccounts.find((acc) => !acc.isHidden && acc.id !== accountId);
        setToAccountId(alternate?.id ?? null);
      }
      setCategoryId(null);
    } else {
      setToAccountId(null);
      setFeeCalcState(createCalculatorState(0));
      if (categoryId !== null) {
        const info = categoryInfo.get(categoryId);
        if (info?.type !== nextType) {
          setCategoryId(null);
        }
      }
      if (splitEnabled) {
        setSplitLines((prev) => prev.map((line) => ({ ...line, categoryId: '' })));
      }
    }
  };

  const handleAccountSelect = (pickedId: string, target: AccountPickerTarget): void => {
    if (target === 'account' || target === 'from') {
      setAccountId(pickedId);
      if (type === 'transfer' && pickedId === toAccountId) {
        setToAccountId(null);
      }
      if (type === 'transfer') {
        const nextKind = classifyTransferPair(accountById.get(pickedId), dstAccount);
        if (nextKind === 'internal' || nextKind === 'off_budget') {
          setCategoryId(null);
        }
      }
      return;
    }

    setToAccountId(pickedId);
    const nextKind = classifyTransferPair(srcAccount, accountById.get(pickedId));
    if (nextKind === 'internal' || nextKind === 'off_budget') {
      setCategoryId(null);
    } else if (nextKind === 'outflow' && (selectedCategory === undefined || selectedCategory.type !== 'expense')) {
      setCategoryId(null);
    } else if (nextKind === 'inflow' && (selectedCategory === undefined || selectedCategory.type !== 'income')) {
      setCategoryId(null);
    }
  };

  const handleSwapTransfer = (): void => {
    if (type !== 'transfer') return;
    const prevFrom = accountId;
    const prevTo = toAccountId;
    setAccountId(prevTo);
    setToAccountId(prevFrom);
    const nextKind = classifyTransferPair(
      prevTo !== null ? accountById.get(prevTo) : undefined,
      prevFrom !== null ? accountById.get(prevFrom) : undefined,
    );
    if (nextKind === 'internal' || nextKind === 'off_budget') {
      setCategoryId(null);
    } else if (nextKind === 'outflow' && selectedCategory?.type !== 'expense') {
      setCategoryId(null);
    } else if (nextKind === 'inflow' && selectedCategory?.type !== 'income') {
      setCategoryId(null);
    }
  };

  const handleApplyBookmark = (bookmark: BookmarkRecord): void => {
    setType(bookmark.type);
    setCalcState(createCalculatorState(bookmark.amount));
    setFeeCalcState(createCalculatorState(bookmark.feeAmount));
    setAccountId(bookmark.accountId);
    setToAccountId(bookmark.toAccountId);
    setCategoryId(bookmark.categoryId);
    setNote(bookmark.note);
    setDescription(bookmark.description);
    setSplitEnabled(false);
    setSplitLines([]);
    setFeedback({ kind: 'ok', text: `Loaded bookmark "${bookmark.name}"` });
  };

  const handleSave = async (
    evaluatedOverride?: CalculatorState,
    options?: { readonly continueAfter?: boolean },
  ): Promise<void> => {
    const continueAfter = options?.continueAfter === true;
    const finalCalc = evaluatedOverride ?? (calcState.pendingOp !== null ? evaluateCalculator(calcState) : calcState);
    if (finalCalc !== calcState) {
      setCalcState(finalCalc);
    }
    if (finalCalc.error !== null) {
      setFeedback({ kind: 'error', text: finalCalc.error });
      return;
    }

    const finalAmount = calculatorValue(finalCalc);
    if (finalAmount <= 0) {
      setFeedback({ kind: 'error', text: 'Amount must be greater than Rp 0' });
      return;
    }
    if (accountId === null) {
      setFeedback({ kind: 'error', text: 'Select an account' });
      return;
    }

    if (type === 'transfer') {
      if (toAccountId === null) {
        setFeedback({ kind: 'error', text: 'Select a destination account' });
        return;
      }
      if (toAccountId === accountId) {
        setFeedback({ kind: 'error', text: 'Source and destination accounts must differ' });
        return;
      }
      if (transferKind === 'outflow' && !categoryMatchesCurrentType) {
        setFeedback({ kind: 'error', text: 'Pick an expense category for this off-budget transfer' });
        setOpenDrawer('category');
        return;
      }
    } else if (splitEnabled) {
      if (!isSplitValid(finalAmount, splitLines)) {
        setFeedback({ kind: 'error', text: 'Split lines must balance to Remaining: Rp 0' });
        setOpenDrawer('split');
        return;
      }
    }

    const effectiveCategoryId =
      type === 'transfer'
        ? transferKind === 'outflow' || transferKind === 'inflow'
          ? categoryMatchesCurrentType
            ? categoryId
            : null
          : null
        : splitEnabled
          ? null
          : categoryMatchesCurrentType
            ? categoryId
            : null;

    const occurredAt = buildOccurredAt(txDate, txTime);
    const tags = parseTags(tagsText);

    setSubmitting(true);
    setFeedback(null);
    try {
      if (editingId !== null) {
        const payload: UpdateTransactionRequest = {
          type,
          occurredAt,
          txDate,
          accountId,
          toAccountId: type === 'transfer' ? toAccountId : null,
          categoryId: effectiveCategoryId,
          amount: finalAmount,
          feeAmount: type === 'transfer' ? feeAmount : 0,
          note: note.trim(),
          description: description.trim(),
          tags,
          splits:
            type !== 'transfer' && splitEnabled
              ? splitLines.map((line) => ({
                  categoryId: line.categoryId,
                  amount: line.amount,
                  note: line.note.trim(),
                }))
              : null,
        };
        await api.transactions.update(editingId, payload);

        if (repeatCadence !== null && !splitEnabled) {
          try {
            await api.schedules.create({
              type,
              cadence: repeatCadence,
              nextRunDate: nextCadenceDate(txDate, repeatCadence),
              endDate: repeatEndDate,
              accountId,
              toAccountId: type === 'transfer' ? toAccountId : null,
              categoryId: effectiveCategoryId,
              amount: finalAmount,
              feeAmount: type === 'transfer' ? feeAmount : 0,
              note: note.trim(),
              description: description.trim(),
              isActive: true,
            });
          } catch (scheduleErr: unknown) {
            notifyMutation();
            onSaved?.();
            setFeedback({
              kind: 'error',
              text: `Entry updated, but repeat schedule failed: ${errorMessage(scheduleErr)}. Add it under More > Repeat Schedules.`,
            });
            return;
          }
        }

        notifyMutation();
        onSaved?.();
        closeEntry();
      } else {
        const payload: CreateTransactionRequest = {
          type,
          occurredAt,
          txDate,
          accountId,
          toAccountId: type === 'transfer' ? toAccountId : null,
          categoryId: effectiveCategoryId,
          amount: finalAmount,
          feeAmount: type === 'transfer' ? feeAmount : 0,
          note: note.trim(),
          description: description.trim(),
          tags,
          ...(type !== 'transfer' && splitEnabled
            ? {
                splits: splitLines.map((line) => ({
                  categoryId: line.categoryId,
                  amount: line.amount,
                  note: line.note.trim(),
                })),
              }
            : {}),
        };
        await api.transactions.create(payload);

        if (repeatCadence !== null && !splitEnabled) {
          try {
            await api.schedules.create({
              type,
              cadence: repeatCadence,
              nextRunDate: nextCadenceDate(txDate, repeatCadence),
              endDate: repeatEndDate,
              accountId,
              toAccountId: type === 'transfer' ? toAccountId : null,
              categoryId: effectiveCategoryId,
              amount: finalAmount,
              feeAmount: type === 'transfer' ? feeAmount : 0,
              note: note.trim(),
              description: description.trim(),
              isActive: true,
            });
          } catch (scheduleErr: unknown) {
            notifyMutation();
            onSaved?.();
            resetForm();
            setFeedback({
              kind: 'error',
              text: `Entry saved, but repeat schedule failed: ${errorMessage(scheduleErr)}. Add it under More > Repeat Schedules.`,
            });
            return;
          }
        }

        notifyMutation();
        onSaved?.();

        if (variant === 'sheet' && !continueAfter) {
          closeEntry();
        } else {
          resetForm();
          setFeedback({
            kind: 'ok',
            text: continueAfter ? 'Entry saved. Ready for next.' : 'Entry saved',
          });
          if (variant === 'sheet' && continueAfter) {
            autoAdvanceRef.current = true;
            setOpenDrawer('amount');
          }
        }
      }
    } catch (err: unknown) {
      setFeedback({ kind: 'error', text: errorMessage(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (): Promise<void> => {
    if (editingId === null) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      await api.transactions.remove(editingId);
      notifyMutation();
      onSaved?.();
      closeEntry();
    } catch (err: unknown) {
      setFeedback({ kind: 'error', text: errorMessage(err) });
    } finally {
      setSubmitting(false);
      setConfirmDelete(false);
    }
  };

  const handleCopy = (): void => {
    skipNextNewResetRef.current = true;
    openEntry({ mode: 'new' });
    setTxDate(jakartaDate());
    setTxTime(nowJakartaTime());
    setConfirmDelete(false);
    setFeedback({ kind: 'ok', text: 'Copied into a new entry' });
  };

  const handleSaveBookmark = async (): Promise<void> => {
    if (accountId === null) {
      setFeedback({ kind: 'error', text: 'Select an account before bookmarking' });
      return;
    }
    const defaultName =
      note.trim() !== ''
        ? note.trim().slice(0, 80)
        : selectedCategory?.label ?? srcAccount?.name ?? 'Quick Entry';
    setSubmitting(true);
    setFeedback(null);
    try {
      await api.bookmarks.create({
        name: defaultName,
        type,
        accountId,
        toAccountId: type === 'transfer' ? toAccountId : null,
        categoryId: splitEnabled ? null : categoryId,
        amount,
        feeAmount: type === 'transfer' ? feeAmount : 0,
        note: note.trim(),
        description: description.trim(),
      });
      setFeedback({ kind: 'ok', text: `Bookmarked "${defaultName}"` });
    } catch (err: unknown) {
      setFeedback({ kind: 'error', text: errorMessage(err) });
    } finally {
      setSubmitting(false);
    }
  };

  const primaryDisabled =
    submitting ||
    loadingTx ||
    amount <= 0 ||
    accountId === null ||
    (type === 'transfer' && (toAccountId === null || toAccountId === accountId)) ||
    (type === 'transfer' && transferKind === 'outflow' && !categoryMatchesCurrentType) ||
    (type !== 'transfer' && !splitReady);

  return (
    <div
      className={cx(
        'flex flex-col gap-3',
        variant === 'inline' ? 'h-full min-h-0' : 'min-h-full',
      )}
    >
      <div
        className={cx(
          'flex shrink-0 items-center gap-2',
          variant === 'inline' ? 'justify-between' : 'justify-end',
        )}
      >
        {variant === 'inline' ? (
          <h2 className="font-display text-base font-semibold text-ink">
            {isEditing ? 'Edit Entry' : 'Quick Entry'}
          </h2>
        ) : null}
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={type === 'transfer'}
            onClick={() => {
              setOpenDrawer('split');
            }}
            className={cx(
              'inline-flex min-h-11 cursor-pointer items-center gap-1 rounded-full border-[1.5px] px-2.5 text-[11px] font-bold md:min-h-8',
              splitEnabled
                ? 'border-keyline bg-fill-transfer text-ribbon-ink'
                : 'border-line-strong bg-surface text-ink-secondary hover:border-keyline hover:text-ink',
              type === 'transfer' && 'cursor-not-allowed opacity-40',
            )}
          >
            <Split size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>{splitEnabled ? `Split · ${String(splitLines.length)}` : '+ Split'}</span>
          </button>

          <Button
            variant="outline"
            size="icon"
            aria-label="Open bookmarks"
            onClick={() => {
              setOpenDrawer('bookmark');
            }}
          >
            <Bookmark size={16} strokeWidth={1.75} aria-hidden="true" />
          </Button>

          {variant === 'inline' && isEditing ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                closeEntry();
                resetForm();
              }}
            >
              Cancel
            </Button>
          ) : null}
        </div>
      </div>

      {isEditing ? (
        <div
          role="toolbar"
          aria-label="Entry actions"
          className="grid shrink-0 grid-cols-3 gap-1 rounded-control border-[1.5px] border-line bg-canvas p-1"
        >
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              void handleDelete();
            }}
            className={cx(
              'inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-control border-[1.5px] px-2 font-display text-xs font-semibold transition-colors duration-120 ease-out disabled:cursor-not-allowed disabled:opacity-50 md:min-h-8',
              confirmDelete
                ? 'border-keyline bg-fill-expense text-ribbon-ink'
                : 'border-transparent bg-transparent text-ink-secondary hover:bg-elevated hover:text-ink',
            )}
          >
            <Trash2 size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
            <span className="truncate">{confirmDelete ? 'Confirm' : 'Delete'}</span>
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={handleCopy}
            className="inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-control border-[1.5px] border-transparent bg-transparent px-2 font-display text-xs font-semibold text-ink-secondary transition-colors duration-120 ease-out hover:bg-elevated hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 md:min-h-8"
          >
            <Copy size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Copy</span>
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              void handleSaveBookmark();
            }}
            className="inline-flex min-h-11 min-w-0 cursor-pointer items-center justify-center gap-1 rounded-control border-[1.5px] border-transparent bg-transparent px-2 font-display text-xs font-semibold text-ink-secondary transition-colors duration-120 ease-out hover:bg-elevated hover:text-ink disabled:cursor-not-allowed disabled:opacity-50 md:min-h-8"
          >
            <Bookmark size={14} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
            <span className="truncate">Bookmark</span>
          </button>
        </div>
      ) : null}

      <div className="grid shrink-0 grid-cols-3 gap-1.5" role="tablist" aria-label="Transaction type">
        {SEGMENTS.map((seg) => {
          const active = seg.type === type;
          return (
            <button
              key={seg.type}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => {
                handleTypeSwitch(seg.type);
              }}
              className={cx(
                'min-h-11 cursor-pointer rounded-control border-2 px-2 py-2 text-center text-[13px] font-bold md:min-h-10',
                'transition-[border-color,background-color] duration-120 ease-out',
                active
                  ? seg.activeClass
                  : 'border-line-strong bg-surface text-ink-muted hover:border-keyline hover:text-ink',
              )}
            >
              {seg.label}
            </button>
          );
        })}
      </div>

      <div className="flex min-h-11 shrink-0 items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-1.5 text-xs">
        <span className="shrink-0 font-bold text-ink-muted">Date</span>
        <div className="flex min-w-0 items-center gap-1.5">
          <input
            type="date"
            aria-label="Transaction date"
            value={txDate}
            onChange={(event) => {
              if (event.target.value !== '') {
                setTxDate(event.target.value);
              }
            }}
            className="min-h-11 min-w-0 rounded-control border border-line bg-canvas px-2 py-1 font-mono text-xs font-semibold text-ink tabular-nums md:min-h-8"
          />
          <input
            type="time"
            aria-label="Transaction time"
            value={txTime}
            onChange={(event) => {
              if (event.target.value !== '') {
                setTxTime(event.target.value);
              }
            }}
            className="min-h-11 min-w-0 rounded-control border border-line bg-canvas px-2 py-1 font-mono text-xs font-semibold text-ink tabular-nums md:min-h-8"
          />
        </div>
      </div>

      <button
        type="button"
        onClick={() => {
          if (variant === 'sheet') {
            setOpenDrawer('amount');
          }
        }}
        className={cx(
          'flex min-h-14 w-full shrink-0 items-baseline justify-between gap-2 rounded-card border-2 border-keyline bg-canvas px-3.5 py-3 text-left',
          variant === 'sheet' && 'cursor-pointer transition-colors duration-120 ease-out hover:bg-elevated/60',
        )}
      >
        <span className="text-xs font-bold text-ink-muted">Amount</span>
        <span className="font-mono text-[22px] font-semibold text-ink tabular-nums">
          {loadingTx ? '...' : formatRupiah(amount)}
        </span>
      </button>

      {feedback !== null ? (
        <div
          role="status"
          className={cx(
            'shrink-0 rounded-control border-[1.5px] px-3 py-2 text-xs font-bold',
            feedback.kind === 'error'
              ? 'border-expense bg-canvas text-expense'
              : 'border-available bg-canvas text-available',
          )}
        >
          {feedback.text}
        </div>
      ) : null}

      <div
        className={cx(
          'flex flex-1 flex-col gap-1.5',
          variant === 'inline' && 'min-h-0 overflow-y-auto pr-0.5',
        )}
      >
        {type === 'transfer' ? (
          <>
            <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setOpenDrawer('transfer-from');
                }}
                className="flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-1.5 text-left hover:border-keyline"
              >
                <span className="text-[10px] font-bold text-ink-muted">From</span>
                <span className="w-full truncate text-xs font-bold text-ink">
                  {srcAccount?.name ?? 'Select account'}
                </span>
              </button>

              <Button
                variant="outline"
                size="icon"
                aria-label="Swap transfer accounts"
                onClick={handleSwapTransfer}
              >
                <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />
              </Button>

              <button
                type="button"
                onClick={() => {
                  setOpenDrawer('transfer-to');
                }}
                className="flex min-h-11 cursor-pointer flex-col items-start justify-center rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-1.5 text-left hover:border-keyline"
              >
                <span className="text-[10px] font-bold text-ink-muted">To</span>
                <span className="w-full truncate text-xs font-bold text-ink">
                  {dstAccount?.name ?? 'Select account'}
                </span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setOpenDrawer('fee');
              }}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs hover:border-keyline"
            >
              <span className="font-bold text-ink-muted">Transfer Fees</span>
              <AmountText amount={feeAmount} tone={feeAmount > 0 ? 'expense' : 'muted'} />
            </button>

            {transferKind === 'outflow' || transferKind === 'inflow' ? (
              <button
                type="button"
                onClick={() => {
                  setOpenDrawer('category');
                }}
                className={cx(
                  'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] bg-surface px-3 py-2 text-xs hover:border-keyline',
                  transferKind === 'outflow' && !categoryMatchesCurrentType
                    ? 'border-expense'
                    : 'border-line-strong',
                )}
              >
                <span className="font-bold text-ink-muted">
                  {transferKind === 'outflow' ? 'Expense Category (required)' : 'Income Category (optional)'}
                </span>
                {categoryMatchesCurrentType ? (
                  <RibbonBadge
                    colorKey={selectedCategory.colorKey}
                    colorName={selectedCategory.colorName}
                    archived={selectedCategory.archived}
                  >
                    {selectedCategory.label}
                  </RibbonBadge>
                ) : (
                  <span className={cx('font-bold', transferKind === 'outflow' ? 'text-expense' : 'text-ink-muted')}>
                    Select
                  </span>
                )}
              </button>
            ) : null}
          </>
        ) : (
          <>
            {splitEnabled ? (
              <button
                type="button"
                onClick={() => {
                  setOpenDrawer('split');
                }}
                className={cx(
                  'flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] bg-surface px-3 py-2 text-xs hover:border-keyline',
                  splitReady ? 'border-available' : 'border-expense',
                )}
              >
                <span className="font-bold text-ink-muted">Split · {String(splitLines.length)} cats</span>
                <RibbonBadge tone={splitReady ? 'available' : 'expense'}>
                  Remaining:{' '}
                  <span className="font-mono tabular-nums">{formatRupiah(splitRemaining)}</span>
                </RibbonBadge>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setOpenDrawer('category');
                }}
                className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs hover:border-keyline"
              >
                <span className="font-bold text-ink-muted">Category</span>
                {categoryMatchesCurrentType ? (
                  <RibbonBadge
                    colorKey={selectedCategory.colorKey}
                    colorName={selectedCategory.colorName}
                    archived={selectedCategory.archived}
                  >
                    {selectedCategory.label}
                  </RibbonBadge>
                ) : (
                  <span className="font-bold text-ink-muted">Select category</span>
                )}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setOpenDrawer('account');
              }}
              className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs hover:border-keyline"
            >
              <span className="font-bold text-ink-muted">Account</span>
              <span className="flex min-w-0 items-center gap-1.5">
                {srcAccount !== undefined && !srcAccount.isOnBudget ? (
                  <RibbonBadge tone="available" className="px-1.5 py-0 text-[10px]">
                    Off-Budget
                  </RibbonBadge>
                ) : null}
                <span className="truncate font-bold text-ink">{srcAccount?.name ?? 'Select account'}</span>
              </span>
            </button>
          </>
        )}

        {!splitEnabled ? (
          <button
            type="button"
            onClick={() => {
              setOpenDrawer('repeat');
            }}
            className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs hover:border-keyline"
          >
            <span className="inline-flex items-center gap-1.5 font-bold text-ink-muted">
              <Repeat size={14} strokeWidth={1.75} aria-hidden="true" />
              <span>Repeat</span>
            </span>
            {repeatCadence !== null ? (
              <RibbonBadge tone="warning">{CADENCE_LABELS[repeatCadence]}</RibbonBadge>
            ) : (
              <span className="font-bold text-ink-muted">None</span>
            )}
          </button>
        ) : null}

        <label className="flex min-h-11 items-center justify-between gap-2 rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-1.5 text-xs focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-keyline">
          <span className="shrink-0 font-bold text-ink-muted">Note</span>
          <input
            type="text"
            value={note}
            maxLength={500}
            placeholder="Merchant or memo"
            onChange={(event) => {
              setNote(event.target.value);
            }}
            className="min-w-0 flex-1 bg-transparent text-right text-xs font-bold text-ink placeholder:text-ink-muted focus:outline-none"
          />
        </label>

        <button
          type="button"
          onClick={() => {
            setShowDetails((prev) => !prev);
          }}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between rounded-control px-2 text-xs font-bold text-ink-muted hover:text-ink md:min-h-8"
        >
          <span>Description &amp; Tags</span>
          {showDetails ? (
            <ChevronUp size={15} strokeWidth={1.75} aria-hidden="true" />
          ) : (
            <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" />
          )}
        </button>

        {showDetails ? (
          <div className="flex flex-col gap-1.5">
            <textarea
              rows={2}
              value={description}
              maxLength={2000}
              placeholder="Optional detailed notes"
              onChange={(event) => {
                setDescription(event.target.value);
              }}
              className="w-full rounded-control border-[1.5px] border-line-strong bg-surface px-3 py-2 text-xs font-semibold text-ink placeholder:text-ink-muted"
            />
            <input
              type="text"
              value={tagsText}
              placeholder="Tags (comma-separated)"
              onChange={(event) => {
                setTagsText(event.target.value);
              }}
              className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-surface px-3 text-xs font-semibold text-ink placeholder:text-ink-muted md:min-h-9"
            />
          </div>
        ) : null}
      </div>

      {variant === 'inline' ? (
        <AmountKeypad
          state={calcState}
          onChange={setCalcState}
          primaryLabel={submitting ? 'Saving...' : isEditing ? 'Update Entry' : 'Save Entry'}
          primaryDisabled={primaryDisabled}
          onPrimaryAction={(evaluated) => {
            void handleSave(evaluated);
          }}
          className="mt-auto pt-1"
        />
      ) : (
        <div
          ref={footerRef}
          className="sticky bottom-0 -mx-4 mt-auto flex shrink-0 items-center gap-2 border-t-2 border-line bg-surface px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
        >
          {!isEditing ? (
            <Button
              variant="outline"
              tone="available"
              disabled={primaryDisabled}
              onClick={() => {
                void handleSave(undefined, { continueAfter: true });
              }}
            >
              {submitting ? 'Saving...' : 'Continue'}
            </Button>
          ) : null}
          <Button
            variant="solid"
            tone="available"
            disabled={primaryDisabled}
            onClick={() => {
              void handleSave();
            }}
            className="flex-1"
          >
            {submitting ? 'Saving...' : isEditing ? 'Update Entry' : 'Save Entry'}
          </Button>
        </div>
      )}

      <AmountKeypadSheet
        open={openDrawer === 'amount'}
        onClose={closeDrawer}
        title="Entry Amount"
        state={calcState}
        onChange={setCalcState}
        onApply={(evaluated) => {
          setCalcState(evaluated);
          const nextAmount = calculatorValue(evaluated);
          if (variant === 'sheet' && !isEditing && nextAmount > 0) {
            if (type === 'transfer') {
              if (
                autoAdvanceRef.current ||
                !transferAccountsConfirmedRef.current ||
                accountId === null ||
                toAccountId === null
              ) {
                autoAdvanceRef.current = true;
                pendingNextDrawerRef.current = 'transfer-from';
              }
            } else if (!splitEnabled && categoryId === null) {
              autoAdvanceRef.current = true;
              pendingNextDrawerRef.current = 'category';
            }
          }
        }}
      />

      <AmountKeypadSheet
        open={openDrawer === 'fee'}
        onClose={closeDrawer}
        title="Transfer Fees"
        state={feeCalcState}
        onChange={setFeeCalcState}
        onApply={(evaluated) => {
          setFeeCalcState(evaluated);
        }}
      />

      <AccountGridPicker
        open={openDrawer === 'account' || openDrawer === 'transfer-from' || openDrawer === 'transfer-to'}
        onClose={() => {
          if (openDrawer === 'transfer-from' || openDrawer === 'transfer-to') {
            transferAccountsConfirmedRef.current = true;
          }
          closeDrawer();
        }}
        mode={type === 'transfer' ? 'transfer' : 'single'}
        selectedAccountId={accountId}
        toAccountId={toAccountId}
        activeTransferTarget={openDrawer === 'transfer-to' ? 'to' : 'from'}
        feeAmount={feeAmount}
        transferCategoryName={categoryMatchesCurrentType ? selectedCategory.label : null}
        groups={visibleGroups}
        onSelectAccount={(pickedId, target) => {
          handleAccountSelect(pickedId, target);
          if (variant === 'sheet' && target === 'account') {
            autoAdvanceRef.current = false;
            scrollFooterIntoView();
          }
        }}
        onSwapTransfer={handleSwapTransfer}
        onOpenFeeKeypad={() => {
          transferAccountsConfirmedRef.current = true;
          setOpenDrawer('fee');
        }}
        onOpenTransferCategory={() => {
          transferAccountsConfirmedRef.current = true;
          setOpenDrawer('category');
        }}
      />

      <CategoryPicker
        open={openDrawer === 'category'}
        onClose={closeDrawer}
        type={pickerCategoryType}
        selectedId={categoryMatchesCurrentType ? categoryId : null}
        categories={activeCategories}
        onSelect={(pickedId) => {
          setCategoryId(pickedId);
          if (variant === 'sheet' && !isEditing && autoAdvanceRef.current && type !== 'transfer') {
            pendingNextDrawerRef.current = 'account';
          }
        }}
      />

      {type !== 'transfer' ? (
        <SplitEditor
          open={openDrawer === 'split'}
          onClose={closeDrawer}
          type={type}
          parentAmount={amount}
          lines={splitLines}
          categories={activeCategories}
          onApply={(lines) => {
            setSplitLines(lines);
            setSplitEnabled(true);
            setCategoryId(null);
            setRepeatCadence(null);
            setRepeatEndDate(null);
          }}
          onClearSplits={() => {
            setSplitEnabled(false);
            setSplitLines([]);
          }}
        />
      ) : null}

      <RepeatPicker
        open={openDrawer === 'repeat'}
        onClose={closeDrawer}
        cadence={repeatCadence}
        endDate={repeatEndDate}
        baseDate={txDate}
        onChange={({ cadence: nextCadence, endDate: nextEnd }) => {
          setRepeatCadence(nextCadence);
          setRepeatEndDate(nextEnd);
        }}
      />

      <BookmarkPicker
        open={openDrawer === 'bookmark'}
        onClose={closeDrawer}
        onSelect={handleApplyBookmark}
        accountNames={accountNames}
        categoryNames={categoryNames}
      />
    </div>
  );
}
