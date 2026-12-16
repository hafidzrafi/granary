import { parseIdr } from '@granary/shared';
import type { TransactionType } from '@granary/shared';
import { ArrowDown, ArrowRight, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import { classifyTransferPair } from '../../components/entry/AccountGridPicker';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import type { RibbonTone } from '../../components/ui/RibbonBadge';
import { api, errorMessage, isAbortError } from '../../lib/api';
import type { AccountWithBalance, BookmarkRecord, CategoryTreeNode } from '../../lib/api';
import { cx } from '../../lib/cx';

interface BookmarkDraft {
  readonly name: string;
  readonly type: TransactionType;
  readonly accountId: string;
  readonly toAccountId: string;
  readonly categoryId: string;
  readonly amountText: string;
  readonly feeAmountText: string;
  readonly note: string;
  readonly description: string;
}

interface FlatCategoryOption {
  readonly id: string;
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

function buildEmptyDraft(accounts: readonly AccountWithBalance[]): BookmarkDraft {
  const firstActive = accounts.find((acc) => !acc.isHidden) ?? accounts[0];
  return {
    name: '',
    type: 'expense',
    accountId: firstActive?.id ?? '',
    toAccountId: '',
    categoryId: '',
    amountText: '0',
    feeAmountText: '0',
    note: '',
    description: '',
  };
}

export function BookmarksManager() {
  const { mutationVersion, notifyMutation } = useEntry();
  const [bookmarks, setBookmarks] = useState<readonly BookmarkRecord[]>([]);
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

  const nameId = useId();
  const accountId = useId();
  const toAccountId = useId();
  const categoryId = useId();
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

  const openCreateModal = (): void => {
    setEditingBookmark(null);
    setDraft(buildEmptyDraft(accounts));
    setConfirmDelete(false);
    setFormError(null);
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
      amountText: String(bookmark.amount),
      feeAmountText: String(bookmark.feeAmount),
      note: bookmark.note,
      description: bookmark.description,
    });
    setConfirmDelete(false);
    setFormError(null);
    setModalOpen(true);
  };

  const handleMove = async (index: number, direction: -1 | 1): Promise<void> => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= bookmarks.length) return;
    const current = bookmarks[index];
    const target = bookmarks[targetIndex];
    if (current === undefined || target === undefined) return;

    const nextList = [...bookmarks];
    nextList[index] = target;
    nextList[targetIndex] = current;

    setReordering(true);
    setError(null);
    try {
      const updated = await api.bookmarks.reorder(nextList.map((item) => item.id));
      setBookmarks(updated);
      notifyMutation();
    } catch (err: unknown) {
      setError(errorMessage(err));
    } finally {
      setReordering(false);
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
    const trimmedName = draft.name.trim();
    if (trimmedName === '') {
      setFormError('Bookmark name is required.');
      return;
    }
    if (draft.accountId === '') {
      setFormError('Select an account before saving.');
      return;
    }

    let parsedAmount = 0;
    if (draft.amountText.trim() !== '') {
      try {
        parsedAmount = parseIdr(draft.amountText);
      } catch {
        setFormError('Amount must be a non-negative integer Rupiah value (use 0 for any amount).');
        return;
      }
      if (parsedAmount < 0) {
        setFormError('Amount cannot be negative.');
        return;
      }
    }

    let parsedFee = 0;
    if (draft.type === 'transfer') {
      if (draft.toAccountId === '') {
        setFormError('Select a destination account for transfer bookmarks.');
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
      name: trimmedName,
      type: draft.type,
      accountId: draft.accountId,
      toAccountId: draft.type === 'transfer' ? draft.toAccountId : null,
      categoryId: effectiveCategoryId,
      amount: parsedAmount,
      feeAmount: draft.type === 'transfer' ? parsedFee : 0,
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
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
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
          <ul className="divide-y divide-line">
            {bookmarks.map((bookmark, index) => {
              const srcName = accountById.get(bookmark.accountId)?.name ?? 'Account';
              const dstName =
                bookmark.toAccountId !== null ? (accountById.get(bookmark.toAccountId)?.name ?? 'Destination') : null;
              const catName =
                bookmark.categoryId !== null ? (categoryLabelById.get(bookmark.categoryId) ?? null) : null;

              return (
                <li
                  key={bookmark.id}
                  className="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <div className="flex shrink-0 items-center gap-0.5 pt-0.5">
                      <Button
                        variant="ghost"
                        size="icon"
                        disabled={reordering || index === 0}
                        aria-label={`Move ${bookmark.name} up`}
                        title="Move up"
                        onClick={() => {
                          void handleMove(index, -1);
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
                          void handleMove(index, 1);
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
              <label htmlFor={accountId} className="text-xs font-bold text-ink-muted">
                {draft.type === 'transfer' ? 'From Account' : 'Account'}
              </label>
              <select
                id={accountId}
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
                <label htmlFor={toAccountId} className="text-xs font-bold text-ink-muted">
                  To Account
                </label>
                <select
                  id={toAccountId}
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
                <label htmlFor={categoryId} className="text-xs font-bold text-ink-muted">
                  Category
                </label>
                <select
                  id={categoryId}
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

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={amountId} className="text-xs font-bold text-ink-muted">
                Default Amount (IDR, 0 = Any)
              </label>
              <input
                id={amountId}
                type="text"
                inputMode="numeric"
                value={draft.amountText}
                onChange={(event) => {
                  setDraft((prev) => ({ ...prev, amountText: event.target.value }));
                  setFormError(null);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm font-semibold text-ink tabular-nums"
              />
            </div>

            {draft.type === 'transfer' ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={feeId} className="text-xs font-bold text-ink-muted">
                  Transfer Fee (IDR)
                </label>
                <input
                  id={feeId}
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
            ) : null}
          </div>

          {draft.type === 'transfer' && transferAllowsCategory ? (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={categoryId} className="text-xs font-bold text-ink-muted">
                {transferRequiresCategory
                  ? 'Expense Category (Required)'
                  : 'Income Category (Optional)'}
              </label>
              <select
                id={categoryId}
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
    </div>
  );
}
