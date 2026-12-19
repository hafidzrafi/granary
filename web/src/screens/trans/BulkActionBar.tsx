import { Calendar, FileText, Tag, Trash2, Wallet, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import { jakartaDate, type BulkTransactionActionInput, type CategoryType } from '@granary/shared';
import {
  api,
  errorMessage,
  isAbortError,
  type AccountWithBalance,
  type CategoryTreeNode,
  type TransactionDto,
} from '../../lib/api';
import { useEntry } from '../../components/layout/AppShell';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';

type BulkMode = 'delete' | 'update_date' | 'update_category' | 'update_account' | 'update_note';

export interface BulkActionBarProps {
  readonly selectedIds: readonly string[];
  readonly selectedTransactions: readonly TransactionDto[];
  readonly accounts: readonly AccountWithBalance[];
  readonly categories: readonly CategoryTreeNode[];
  readonly onClearSelection: () => void;
  readonly onComplete: () => void;
}

interface FlatCategoryOption {
  readonly id: string;
  readonly label: string;
  readonly type: CategoryType;
  readonly isArchived: boolean;
}

function flattenCategories(tree: readonly CategoryTreeNode[]): FlatCategoryOption[] {
  const options: FlatCategoryOption[] = [];
  for (const parent of tree) {
    options.push({
      id: parent.id,
      label: parent.name,
      type: parent.type,
      isArchived: parent.isArchived,
    });
    for (const child of parent.children) {
      options.push({
        id: child.id,
        label: `${parent.name} / ${child.name}`,
        type: child.type,
        isArchived: child.isArchived || parent.isArchived,
      });
    }
  }
  return options;
}

const MODE_TITLE: Record<BulkMode, string> = {
  delete: 'Delete Transactions',
  update_date: 'Edit All Dates',
  update_category: 'Edit All Categories',
  update_account: 'Edit All Accounts',
  update_note: 'Edit All Notes',
};

export function BulkActionBar({
  selectedIds,
  selectedTransactions,
  accounts,
  categories,
  onClearSelection,
  onComplete,
}: BulkActionBarProps) {
  const { notifyMutation } = useEntry();
  const [activeMode, setActiveMode] = useState<BulkMode | null>(null);
  const [txDate, setTxDate] = useState<string>(() => jakartaDate());
  const [categoryId, setCategoryId] = useState<string>('');
  const [accountId, setAccountId] = useState<string>('');
  const [note, setNote] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const hasSplitParent = useMemo(
    () => selectedTransactions.some((tx) => tx.isSplitParent),
    [selectedTransactions],
  );

  const requiredCategoryType = useMemo<CategoryType | 'mixed' | null>(() => {
    let seenIncome = false;
    let seenExpense = false;
    for (const tx of selectedTransactions) {
      if (tx.type === 'income') {
        seenIncome = true;
      } else {
        seenExpense = true;
      }
    }
    if (seenIncome && seenExpense) return 'mixed';
    if (seenIncome) return 'income';
    if (seenExpense) return 'expense';
    return null;
  }, [selectedTransactions]);

  const categoryOptions = useMemo(() => {
    const flat = flattenCategories(categories).filter((item) => !item.isArchived);
    if (requiredCategoryType === 'income' || requiredCategoryType === 'expense') {
      return flat.filter((item) => item.type === requiredCategoryType);
    }
    return flat;
  }, [categories, requiredCategoryType]);

  const activeAccounts = useMemo(
    () => accounts.filter((account) => !account.isHidden),
    [accounts],
  );

  const openMode = (mode: BulkMode): void => {
    setError(null);
    if (mode === 'update_date') {
      const firstDate = selectedTransactions[0]?.txDate ?? jakartaDate();
      setTxDate(firstDate);
    } else if (mode === 'update_category') {
      setCategoryId(categoryOptions[0]?.id ?? '');
    } else if (mode === 'update_account') {
      setAccountId(activeAccounts[0]?.id ?? accounts[0]?.id ?? '');
    } else if (mode === 'update_note') {
      setNote(selectedTransactions[0]?.note ?? '');
    }
    setActiveMode(mode);
  };

  const closeSheet = (): void => {
    abortRef.current?.abort();
    abortRef.current = null;
    setSubmitting(false);
    setError(null);
    setActiveMode(null);
  };

  const runBulk = async (payload: BulkTransactionActionInput): Promise<void> => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setSubmitting(true);
    setError(null);
    try {
      await api.transactions.bulk(payload, { signal: controller.signal });
      abortRef.current = null;
      setSubmitting(false);
      setActiveMode(null);
      notifyMutation();
      onComplete();
    } catch (err: unknown) {
      if (isAbortError(err)) return;
      setSubmitting(false);
      setError(errorMessage(err));
    }
  };

  const handleSubmit = (event: SyntheticEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (activeMode === null || selectedIds.length === 0 || submitting) return;

    const ids = [...selectedIds];
    switch (activeMode) {
      case 'delete':
        void runBulk({ action: 'delete', ids });
        return;
      case 'update_date':
        if (txDate.trim() === '') {
          setError('Select a valid date.');
          return;
        }
        void runBulk({ action: 'update_date', ids, txDate });
        return;
      case 'update_category':
        if (hasSplitParent) {
          setError('Split transactions cannot be assigned a single category.');
          return;
        }
        if (requiredCategoryType === 'mixed') {
          setError('Select only income or only expense transactions to change category.');
          return;
        }
        if (categoryId === '') {
          setError('Select a category.');
          return;
        }
        void runBulk({ action: 'update_category', ids, categoryId });
        return;
      case 'update_account':
        if (accountId === '') {
          setError('Select an account.');
          return;
        }
        void runBulk({ action: 'update_account', ids, accountId });
        return;
      case 'update_note':
        void runBulk({ action: 'update_note', ids, note });
        return;
    }
  };

  if (selectedIds.length === 0) {
    return null;
  }

  const countLabel = `${String(selectedIds.length)} selected`;
  const categoryBlocked = hasSplitParent || requiredCategoryType === 'mixed';

  return (
    <>
      <div
        role="region"
        aria-label="Bulk transaction actions"
        className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 flex flex-col gap-1.5 border-t-2 border-keyline bg-rail px-3 py-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2 md:sticky md:bottom-0 md:px-5 md:py-2.5"
      >
        <div className="flex items-center justify-between gap-2 sm:justify-start">
          <span className="rounded-full border-[1.5px] border-keyline bg-fill-warning px-2.5 py-0.5 font-mono text-xs font-semibold text-ribbon-ink tabular-nums">
            {countLabel}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={onClearSelection}
            aria-label="Clear selection"
          >
            <X size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>Clear</span>
          </Button>
        </div>

        <div className="grid grid-cols-5 gap-1 sm:flex sm:flex-wrap sm:items-center sm:gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="flex-col gap-0.5 px-1 py-1 text-[10px] sm:flex-row sm:gap-1.5 sm:px-3 sm:text-xs"
            onClick={() => {
              openMode('update_date');
            }}
          >
            <Calendar size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Date</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-col gap-0.5 px-1 py-1 text-[10px] sm:flex-row sm:gap-1.5 sm:px-3 sm:text-xs"
            onClick={() => {
              openMode('update_category');
            }}
          >
            <Tag size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Category</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-col gap-0.5 px-1 py-1 text-[10px] sm:flex-row sm:gap-1.5 sm:px-3 sm:text-xs"
            onClick={() => {
              openMode('update_account');
            }}
          >
            <Wallet size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Account</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-col gap-0.5 px-1 py-1 text-[10px] sm:flex-row sm:gap-1.5 sm:px-3 sm:text-xs"
            onClick={() => {
              openMode('update_note');
            }}
          >
            <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Note</span>
          </Button>
          <Button
            variant="solid"
            tone="expense"
            size="sm"
            className="flex-col gap-0.5 px-1 py-1 text-[10px] sm:flex-row sm:gap-1.5 sm:px-3 sm:text-xs"
            onClick={() => {
              openMode('delete');
            }}
          >
            <Trash2 size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>Delete</span>
          </Button>
        </div>
      </div>

      <ModalSheet
        open={activeMode !== null}
        onClose={closeSheet}
        title={activeMode === null ? 'Bulk Edit' : MODE_TITLE[activeMode]}
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <p className="text-sm text-ink-secondary">
            Applying to{' '}
            <span className="font-mono font-semibold text-ink tabular-nums">
              {String(selectedIds.length)}
            </span>{' '}
            {selectedIds.length === 1 ? 'transaction' : 'transactions'}.
          </p>

          {activeMode === 'delete' ? (
            <p className="rounded-control border-[1.5px] border-line-strong bg-canvas px-3 py-2.5 text-sm text-ink">
              Deleted transactions and any split child lines are removed permanently and balances recalculate immediately.
            </p>
          ) : null}

          {activeMode === 'update_date' ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-ink-muted">Transaction Date</span>
              <input
                type="date"
                required
                value={txDate}
                onChange={(event) => {
                  setTxDate(event.target.value);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 font-mono text-sm text-ink tabular-nums"
              />
            </label>
          ) : null}

          {activeMode === 'update_category' ? (
            categoryBlocked ? (
              <p className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2.5 text-sm text-expense">
                {hasSplitParent
                  ? 'Deselect split parent transactions before changing categories in bulk.'
                  : 'Selection mixes income and expense transactions. Select one type at a time.'}
              </p>
            ) : (
              <label className="flex flex-col gap-1.5">
                <span className="text-xs font-bold text-ink-muted">Category</span>
                <select
                  required
                  value={categoryId}
                  onChange={(event) => {
                    setCategoryId(event.target.value);
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
                >
                  {categoryOptions.length === 0 ? (
                    <option value="">No matching categories</option>
                  ) : null}
                  {categoryOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            )
          ) : null}

          {activeMode === 'update_account' ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-ink-muted">Account</span>
              <select
                required
                value={accountId}
                onChange={(event) => {
                  setAccountId(event.target.value);
                }}
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm font-semibold text-ink"
              >
                {(activeAccounts.length > 0 ? activeAccounts : accounts).map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name} ({account.groupName}
                    {account.isOnBudget ? '' : ' · Off-Budget'})
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {activeMode === 'update_note' ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-bold text-ink-muted">Note (replaces existing note)</span>
              <input
                type="text"
                maxLength={500}
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                }}
                placeholder="Enter note text"
                className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-canvas px-3 text-sm text-ink"
              />
            </label>
          ) : null}

          {error !== null ? (
            <p role="alert" className="text-xs font-bold text-expense">
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button variant="outline" onClick={closeSheet} disabled={submitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="solid"
              tone={activeMode === 'delete' ? 'expense' : 'available'}
              disabled={
                submitting ||
                (activeMode === 'update_category' && (categoryBlocked || categoryId === '')) ||
                (activeMode === 'update_account' && accountId === '')
              }
            >
              {submitting
                ? 'Applying...'
                : activeMode === 'delete'
                  ? `Delete ${String(selectedIds.length)}`
                  : 'Apply'}
            </Button>
          </div>
        </form>
      </ModalSheet>
    </>
  );
}
