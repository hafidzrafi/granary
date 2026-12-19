import type { TransactionType } from '@granary/shared';
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  ChevronRight,
  GripVertical,
  Pencil,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  AccountGridPicker,
  classifyTransferPair,
  type AccountPickerTarget,
} from '../../components/entry/AccountGridPicker';
import { AmountKeypadSheet } from '../../components/entry/AmountKeypad';
import { CategoryPicker } from '../../components/entry/CategoryPicker';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import type { RibbonTone } from '../../components/ui/RibbonBadge';
import { RupiahInput } from '../../components/ui/RupiahInput';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type {
  AccountWithBalance,
  BookmarkRecord,
  CategoryTreeNode,
  GroupedAccounts,
} from '../../lib/api';
import { createCalculatorState, type CalculatorState } from '../../lib/calculator';
import { cx } from '../../lib/cx';
import { reorderArray, useTouchReorder } from '../../lib/useTouchReorder';

interface BookmarkDraft {
  readonly name: string;
  readonly type: TransactionType;
  readonly accountId: string;
  readonly toAccountId: string;
  readonly categoryId: string;
  readonly amount: number | null;
  readonly feeAmount: number | null;
  readonly note: string;
  readonly description: string;
}

interface FlatCategoryOption {
  readonly id: string;
  readonly colorKey: string;
  readonly colorName: string | null;
  readonly label: string;
  readonly type: 'income' | 'expense';
  readonly isArchived: boolean;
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

function buildEmptyDraft(accounts: readonly AccountWithBalance[]): BookmarkDraft {
  const firstActive = accounts.find((acc) => !acc.isHidden) ?? accounts[0];
  return {
    name: '',
    type: 'expense',
    accountId: firstActive?.id ?? '',
    toAccountId: '',
    categoryId: '',
    amount: 0,
    feeAmount: 0,
    note: '',
    description: '',
  };
}

export function BookmarksManager() {
  const { mutationVersion, notifyMutation } = useEntry();
  const [bookmarks, setBookmarks] = useState<readonly BookmarkRecord[]>([]);
  const [accountGroups, setAccountGroups] = useState<readonly GroupedAccounts[]>([]);
  const [accounts, setAccounts] = useState<readonly AccountWithBalance[]>([]);
  const [categories, setCategories] = useState<readonly CategoryTreeNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [reordering, setReordering] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingBookmark, setEditingBookmark] = useState<BookmarkRecord | null>(null);
  const [draft, setDraft] = useState<BookmarkDraft>(() => buildEmptyDraft([]));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [transferPickerTarget, setTransferPickerTarget] = useState<'from' | 'to'>('from');
  const [categoryPickerOpen, setCategoryPickerOpen] = useState(false);
  const [keypadTarget, setKeypadTarget] = useState<'amount' | 'fee' | null>(null);
  const [keypadState, setKeypadState] = useState<CalculatorState>(() => createCalculatorState(0));

  const nameId = useId();
  const amountId = useId();
  const feeId = useId();
  const noteId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    Promise.all([
      api.bookmarks.list({ signal: controller.signal }),
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
    ])
      .then(([loadedBookmarks, loadedAccounts, loadedCategories]) => {
        setBookmarks(loadedBookmarks);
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

  const openCreateModal = (): void => {
    setEditingBookmark(null);
    setDraft(buildEmptyDraft(accounts));
    setConfirmDelete(false);
    setFormError(null);
    setAccountPickerOpen(false);
    setCategoryPickerOpen(false);
    setKeypadTarget(null);
    setModalOpen(true);
  };

  const openEditModal = (bookmark: BookmarkRecord): void => {
    setEditingBookmark(bookmark);
    setDraft({
      name: bookmark.name,
      type: bookmark.type,
      accountId: bookmark.accountId,
      toAccountId: bookmark.toAccountId ?? '',
      categoryId: bookmark.categoryId ?? '',
      amount: bookmark.amount,
      feeAmount: bookmark.feeAmount,
      note: bookmark.note,
      description: bookmark.description,
    });
    setConfirmDelete(false);
    setFormError(null);
    setAccountPickerOpen(false);
    setCategoryPickerOpen(false);
    setKeypadTarget(null);
    setModalOpen(true);
  };

  const handleReorder = useCallback(
    async (fromIndex: number, toIndex: number): Promise<void> => {
      if (fromIndex === toIndex) return;
      const nextList = reorderArray(bookmarks, fromIndex, toIndex);
      setBookmarks(nextList);
      setReordering(true);
      setError(null);
      try {
        const updated = await api.bookmarks.reorder(nextList.map((item) => item.id));
        setBookmarks(updated);
        notifyMutation();
      } catch (err: unknown) {
        setError(errorMessage(err));
        setRefreshTick((tick) => tick + 1);
      } finally {
        setReordering(false);
      }
    },
    [bookmarks, notifyMutation],
  );

  const { containerRef, getHandleProps, getItemProps } = useTouchReorder<HTMLUListElement>({
    itemCount: bookmarks.length,
    disabled: reordering,
    onReorder: (fromIndex, toIndex) => {
      void handleReorder(fromIndex, toIndex);
    },
  });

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
    const trimmedName = draft.name.trim();
    if (trimmedName === '') {
      setFormError('Bookmark name is required.');
      return;
    }
    if (draft.accountId === '') {
      setFormError('Select an account before saving.');
      return;
    }

    const parsedAmount = Math.max(0, draft.amount ?? 0);
    const parsedFee = draft.type === 'transfer' ? Math.max(0, draft.feeAmount ?? 0) : 0;

    if (draft.type === 'transfer') {
      if (draft.toAccountId === '') {
        setFormError('Select a destination account for transfer bookmarks.');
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
      name: trimmedName,
      type: draft.type,
      accountId: draft.accountId,
      toAccountId: draft.type === 'transfer' ? draft.toAccountId : null,
      categoryId: effectiveCategoryId,
      amount: parsedAmount,
      feeAmount: parsedFee,
      note: draft.note.trim(),
      description: draft.description.trim(),
    };

    setSaving(true);
    setFormError(null);
    try {
      if (editingBookmark === null) {
        await api.bookmarks.create(payload);
      } else {
        await api.bookmarks.update(editingBookmark.id, payload);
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
    if (editingBookmark === null) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      await api.bookmarks.remove(editingBookmark.id);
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
          <div className="flex items-center gap-2">
            <h2 className="font-display text-lg font-semibold text-ink">Bookmarks</h2>
            <span className="font-mono text-xs text-ink-muted tabular-nums">({String(bookmarks.length)})</span>
          </div>
          <p className="text-xs text-ink-muted">
            Save and order reusable transaction templates for one-tap pre-fill in the Entry drawer.
          </p>
        </div>

        <Button variant="solid" tone="available" size="sm" onClick={openCreateModal}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          New Bookmark
        </Button>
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

      {loading && bookmarks.length === 0 ? (
        <div className="flex flex-col gap-2" role="status" aria-live="polite">
          <div className="h-18 rounded-card border-2 border-line bg-surface" />
          <div className="h-18 rounded-card border-2 border-line bg-surface" />
        </div>
      ) : bookmarks.length === 0 ? (
        <Card className="flex flex-col items-start gap-3 py-6">
          <p className="text-sm text-ink-secondary">
            No bookmarks saved yet. Create templates for recurring coffee runs, commuter fares, or monthly transfers.
          </p>
          <Button variant="solid" tone="available" size="sm" onClick={openCreateModal}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Create First Bookmark
          </Button>
        </Card>
      ) : (
        <Card flush>
          <ul ref={containerRef} className="divide-y divide-line">
            {bookmarks.map((bookmark, index) => {
              const srcName = accountById.get(bookmark.accountId)?.name ?? 'Account';
              const dstName =
                bookmark.toAccountId !== null ? (accountById.get(bookmark.toAccountId)?.name ?? 'Destination') : null;
              const catName =
                bookmark.categoryId !== null ? (categoryById.get(bookmark.categoryId)?.label ?? null) : null;

              return (
                <li
                  key={bookmark.id}
                  {...getItemProps(index)}
                  className={cx(
                    'flex flex-col gap-2.5 px-3 py-3 transition-colors duration-120 sm:flex-row sm:items-center sm:justify-between',
                    'data-[dragging=true]:bg-elevated data-[dragging=true]:opacity-75',
                    'data-[drop-target=true]:bg-elevated/70 data-[drop-target=true]:ring-2 data-[drop-target=true]:ring-inset data-[drop-target=true]:ring-keyline',
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2">
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      <button
                        type="button"
                        disabled={reordering || bookmarks.length < 2}
                        aria-label={`Drag to reorder ${bookmark.name}`}
                        {...getHandleProps(index)}
                        className="inline-flex min-h-11 min-w-11 shrink-0 cursor-grab items-center justify-center rounded-control text-ink-muted hover:bg-elevated hover:text-ink active:cursor-grabbing disabled:cursor-default disabled:opacity-35 md:min-h-9 md:min-w-9"
                      >
                        <GripVertical size={16} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={reordering || index === 0}
                        aria-label={`Move ${bookmark.name} up`}
                        title="Move up"
                        onClick={() => {
                          void handleReorder(index, index - 1);
                        }}
                      >
                        <ArrowUp size={15} strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={reordering || index === bookmarks.length - 1}
                        aria-label={`Move ${bookmark.name} down`}
                        title="Move down"
                        onClick={() => {
                          void handleReorder(index, index + 1);
                        }}
                      >
                        <ArrowDown size={15} strokeWidth={1.75} aria-hidden="true" />
                      </Button>
                    </div>

                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <RibbonBadge tone={TYPE_TONE[bookmark.type]}>{TYPE_LABEL[bookmark.type]}</RibbonBadge>
                        <span className="truncate text-sm font-bold text-ink">{bookmark.name}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-ink-muted">
                        <span className="inline-flex items-center gap-1">
                          <span>{srcName}</span>
                          {bookmark.type === 'transfer' && dstName !== null ? (
                            <>
                              <ArrowRight size={12} strokeWidth={1.75} aria-hidden="true" />
                              <span>{dstName}</span>
                            </>
                          ) : null}
                        </span>
                        {catName !== null ? <span>{catName}</span> : null}
                        {bookmark.feeAmount > 0 ? (
                          <span className="font-mono tabular-nums">
                            Fee: <AmountText amount={bookmark.feeAmount} tone="muted" />
                          </span>
                        ) : null}
                        {bookmark.note !== '' ? <span className="truncate">{bookmark.note}</span> : null}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 pl-2 sm:justify-end sm:pl-0">
                    {bookmark.amount > 0 ? (
                      <AmountText
                        amount={bookmark.amount}
                        tone={bookmark.type === 'income' ? 'income' : bookmark.type === 'expense' ? 'expense' : 'transfer'}
                        size="kpi"
                      />
                    ) : (
                      <span className="font-mono text-xs font-semibold text-ink-muted">Any amount</span>
                    )}

                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={`Edit ${bookmark.name}`}
                      onClick={() => {
                        openEditModal(bookmark);
                      }}
                    >
                      <Pencil size={16} strokeWidth={1.75} aria-hidden="true" />
                    </Button>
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
        title={editingBookmark === null ? 'New Bookmark' : `Edit ${editingBookmark.name}`}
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
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-xs font-bold text-ink-muted">
              Bookmark Name
            </label>
            <input
              id={nameId}
              type="text"
              required
              maxLength={80}
              placeholder="e.g. Morning Coffee"
              value={draft.name}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, name: event.target.value }));
                setFormError(null);
              }}
              className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
            />
          </div>

          <div className="grid grid-cols-3 gap-1.5 rounded-control border-[1.5px] border-line-strong bg-canvas p-1" role="group" aria-label="Bookmark type">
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
              <label htmlFor={amountId} className="text-xs font-bold text-ink-muted">
                Default Amount (IDR, 0 = Any)
              </label>
              <RupiahInput
                id={amountId}
                value={draft.amount}
                allowEmpty
                placeholder="0"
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

            {draft.type === 'transfer' ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={feeId} className="text-xs font-bold text-ink-muted">
                  Transfer Fee (IDR)
                </label>
                <RupiahInput
                  id={feeId}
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
            ) : null}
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

          {draft.type === 'transfer' && transferAllowsCategory ? (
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

          <div className="flex flex-col gap-1.5">
            <label htmlFor={noteId} className="text-xs font-bold text-ink-muted">
              Default Note
            </label>
            <input
              id={noteId}
              type="text"
              maxLength={500}
              value={draft.note}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, note: event.target.value }));
              }}
              className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor={descriptionId} className="text-xs font-bold text-ink-muted">
              Description (Optional)
            </label>
            <textarea
              id={descriptionId}
              rows={2}
              maxLength={2000}
              value={draft.description}
              onChange={(event) => {
                setDraft((prev) => ({ ...prev, description: event.target.value }));
              }}
              className="rounded-control border-[1.5px] border-line-strong bg-canvas p-2.5 text-sm font-medium text-ink"
            />
          </div>

          {formError !== null ? (
            <p
              role="alert"
              className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense"
            >
              {formError}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t-2 border-line pt-3">
            {editingBookmark !== null ? (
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
                {saving ? 'Saving...' : editingBookmark === null ? 'Create Bookmark' : 'Save Bookmark'}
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
        title={keypadTarget === 'fee' ? 'Transfer Fee' : 'Default Amount'}
        state={keypadState}
        onChange={setKeypadState}
        onApply={(evaluated) => {
          const val = Number.isSafeInteger(Number(evaluated.display))
            ? Math.max(0, Number(evaluated.display))
            : 0;
          if (keypadTarget === 'fee') {
            setDraft((prev) => ({ ...prev, feeAmount: val }));
          } else if (keypadTarget === 'amount') {
            setDraft((prev) => ({ ...prev, amount: val }));
          }
          setFormError(null);
        }}
      />
    </div>
  );
}
