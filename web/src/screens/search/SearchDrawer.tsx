import { ChevronDown, ChevronUp, RotateCcw, Search, SlidersHorizontal, Tag, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { ModalSheet } from '../../components/ui/ModalSheet';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import {
  api,
  errorMessage,
  isAbortError,
  type AccountWithBalance,
  type CategoryTreeNode,
  type LedgerSummary,
  type TransactionDto,
  type TransactionQuery,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatDayLabel } from '../../lib/format';

export interface SearchDrawerProps {
  open: boolean;
  onClose: () => void;
  onSelectTx?: (id: string) => void;
}

interface FilterState {
  readonly q: string;
  readonly from: string;
  readonly to: string;
  readonly accountId: string;
  readonly categoryId: string;
  readonly minAmount: string;
  readonly maxAmount: string;
  readonly tag: string;
}

const EMPTY_FILTERS: FilterState = {
  q: '',
  from: '',
  to: '',
  accountId: '',
  categoryId: '',
  minAmount: '',
  maxAmount: '',
  tag: '',
};

interface CategoryOption {
  readonly id: string;
  readonly label: string;
  readonly type: 'income' | 'expense';
  readonly isArchived: boolean;
}

function parseOptionalRupiah(raw: string): { ok: true; value: number | undefined } | { ok: false; message: string } {
  const cleaned = raw.replaceAll(/[\s.,_]/g, '').trim();
  if (cleaned === '') return { ok: true, value: undefined };
  if (!/^\d+$/.test(cleaned)) {
    return { ok: false, message: 'Amount filter must contain digits only.' };
  }
  const parsed = Number(cleaned);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return { ok: false, message: 'Amount filter exceeds safe Rupiah range.' };
  }
  return { ok: true, value: parsed };
}

function buildCategoryMaps(nodes: readonly CategoryTreeNode[]): {
  options: readonly CategoryOption[];
  byId: ReadonlyMap<string, { name: string; fullName: string; isArchived: boolean }>;
} {
  const options: CategoryOption[] = [];
  const byId = new Map<string, { name: string; fullName: string; isArchived: boolean }>();

  for (const parent of nodes) {
    options.push({
      id: parent.id,
      label: parent.name,
      type: parent.type,
      isArchived: parent.isArchived,
    });
    byId.set(parent.id, { name: parent.name, fullName: parent.name, isArchived: parent.isArchived });

    for (const child of parent.children) {
      const fullName = `${parent.name} > ${child.name}`;
      options.push({
        id: child.id,
        label: fullName,
        type: child.type,
        isArchived: child.isArchived || parent.isArchived,
      });
      byId.set(child.id, {
        name: child.name,
        fullName,
        isArchived: child.isArchived || parent.isArchived,
      });
    }
  }

  return { options, byId };
}

export function SearchDrawer({ open, onClose, onSelectTx }: SearchDrawerProps) {
  const { openEntry, mutationVersion } = useEntry();
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [debouncedFilters, setDebouncedFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [accounts, setAccounts] = useState<readonly AccountWithBalance[]>([]);
  const [categoryNodes, setCategoryNodes] = useState<readonly CategoryTreeNode[]>([]);

  const [items, setItems] = useState<readonly TransactionDto[]>([]);
  const [summary, setSummary] = useState<LedgerSummary | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loadMoreControllerRef = useRef<AbortController | null>(null);

  const searchInputId = useId();
  const fromId = useId();
  const toId = useId();
  const accountIdField = useId();
  const categoryIdField = useId();
  const minAmountId = useId();
  const maxAmountId = useId();
  const tagInputId = useId();

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    Promise.all([
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
    ])
      .then(([accountsResult, categoriesResult]) => {
        setAccounts(accountsResult.accounts);
        setCategoryNodes(categoriesResult);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(errorMessage(err));
      });

    return () => {
      controller.abort();
    };
  }, [open, mutationVersion]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedFilters(filters);
    }, 200);
    return () => {
      window.clearTimeout(timer);
    };
  }, [filters]);

  const queryResolution = useMemo<
    { ok: true; query: TransactionQuery } | { ok: false; message: string }
  >(() => {
    if (debouncedFilters.from !== '' && debouncedFilters.to !== '' && debouncedFilters.from > debouncedFilters.to) {
      return { ok: false, message: 'Start date must be on or before end date.' };
    }

    const minParsed = parseOptionalRupiah(debouncedFilters.minAmount);
    if (!minParsed.ok) return minParsed;

    const maxParsed = parseOptionalRupiah(debouncedFilters.maxAmount);
    if (!maxParsed.ok) return maxParsed;

    if (
      minParsed.value !== undefined &&
      maxParsed.value !== undefined &&
      minParsed.value > maxParsed.value
    ) {
      return { ok: false, message: 'Minimum amount cannot exceed maximum amount.' };
    }

    const trimmedQ = debouncedFilters.q.trim();
    const trimmedTag = debouncedFilters.tag.trim().replace(/^#/, '');

    return {
      ok: true,
      query: {
        q: trimmedQ === '' ? undefined : trimmedQ,
        from: debouncedFilters.from === '' ? undefined : debouncedFilters.from,
        to: debouncedFilters.to === '' ? undefined : debouncedFilters.to,
        accountId: debouncedFilters.accountId === '' ? undefined : debouncedFilters.accountId,
        categoryId: debouncedFilters.categoryId === '' ? undefined : debouncedFilters.categoryId,
        minAmount: minParsed.value,
        maxAmount: maxParsed.value,
        tag: trimmedTag === '' ? undefined : trimmedTag,
        limit: 50,
      },
    };
  }, [debouncedFilters]);

  useEffect(() => {
    if (!open) {
      loadMoreControllerRef.current?.abort();
      loadMoreControllerRef.current = null;
      setLoadingMore(false);
      return;
    }
    if (!queryResolution.ok) {
      loadMoreControllerRef.current?.abort();
      loadMoreControllerRef.current = null;
      setLoadingMore(false);
      setError(queryResolution.message);
      return;
    }

    loadMoreControllerRef.current?.abort();
    loadMoreControllerRef.current = null;
    setLoadingMore(false);

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    api.transactions
      .list(queryResolution.query, { signal: controller.signal })
      .then((result) => {
        setItems(result.items);
        setSummary(result.summary);
        setNextCursor(result.nextCursor);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (isAbortError(err)) return;
        setError(errorMessage(err));
        setLoading(false);
      });

    return () => {
      controller.abort();
      loadMoreControllerRef.current?.abort();
      loadMoreControllerRef.current = null;
    };
  }, [open, queryResolution, mutationVersion]);

  const accountById = useMemo(() => {
    const map = new Map<string, AccountWithBalance>();
    for (const acc of accounts) {
      map.set(acc.id, acc);
    }
    return map;
  }, [accounts]);

  const { options: categoryOptions, byId: categoryById } = useMemo(
    () => buildCategoryMaps(categoryNodes),
    [categoryNodes],
  );

  const activeAdvancedCount = useMemo(() => {
    let count = 0;
    if (filters.from !== '' || filters.to !== '') count += 1;
    if (filters.accountId !== '') count += 1;
    if (filters.categoryId !== '') count += 1;
    if (filters.minAmount.trim() !== '' || filters.maxAmount.trim() !== '') count += 1;
    if (filters.tag.trim() !== '') count += 1;
    return count;
  }, [filters]);

  const hasAnyFilter = filters.q.trim() !== '' || activeAdvancedCount > 0;

  const handleLoadMore = async (): Promise<void> => {
    if (nextCursor === null || !queryResolution.ok || loadingMore) return;
    loadMoreControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    setLoadingMore(true);
    setError(null);
    try {
      const result = await api.transactions.list(
        {
          ...queryResolution.query,
          cursor: nextCursor,
        },
        { signal: controller.signal },
      );
      if (loadMoreControllerRef.current !== controller) return;
      setItems((prev) => [...prev, ...result.items]);
      setNextCursor(result.nextCursor);
    } catch (err: unknown) {
      if (isAbortError(err)) return;
      setError(errorMessage(err));
    } finally {
      if (loadMoreControllerRef.current === controller) {
        loadMoreControllerRef.current = null;
        setLoadingMore(false);
      }
    }
  };

  const handleSelectRow = (id: string): void => {
    if (onSelectTx !== undefined) {
      onSelectTx(id);
    } else {
      openEntry({ mode: 'edit', transactionId: id });
    }
    onClose();
  };

  return (
    <ModalSheet
      open={open}
      onClose={onClose}
      title="Search Transactions"
      placement="side"
      className="md:w-[min(34rem,100%)]"
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-col gap-2">
          <label htmlFor={searchInputId} className="sr-only">
            Search keyword
          </label>
          <div className="relative flex items-center">
            <Search
              size={18}
              strokeWidth={1.75}
              className="pointer-events-none absolute left-3 text-ink-muted"
              aria-hidden="true"
            />
            <input
              id={searchInputId}
              type="search"
              value={filters.q}
              placeholder="Search note, description, or tag..."
              onChange={(event) => {
                const nextQ = event.target.value;
                setFilters((prev) => ({ ...prev, q: nextQ }));
              }}
              className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-canvas pr-12 pl-10 text-sm font-semibold text-ink placeholder:text-ink-muted md:pr-11"
            />
            {filters.q !== '' ? (
              <button
                type="button"
                aria-label="Clear search query"
                onClick={() => {
                  setFilters((prev) => ({ ...prev, q: '' }));
                }}
                className="absolute right-0 grid size-11 cursor-pointer place-items-center rounded-control text-ink-muted hover:bg-elevated hover:text-ink md:right-1 md:size-9"
              >
                <X size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              variant={advancedOpen || activeAdvancedCount > 0 ? 'solid' : 'outline'}
              tone={advancedOpen || activeAdvancedCount > 0 ? 'warning' : 'neutral'}
              size="sm"
              aria-expanded={advancedOpen}
              onClick={() => {
                setAdvancedOpen((prev) => !prev);
              }}
            >
              <SlidersHorizontal size={15} strokeWidth={1.75} aria-hidden="true" />
              Advanced Filters{activeAdvancedCount > 0 ? ` (${String(activeAdvancedCount)})` : ''}
              {advancedOpen ? (
                <ChevronUp size={15} strokeWidth={1.75} aria-hidden="true" />
              ) : (
                <ChevronDown size={15} strokeWidth={1.75} aria-hidden="true" />
              )}
            </Button>

            {hasAnyFilter ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setFilters(EMPTY_FILTERS);
                }}
              >
                <RotateCcw size={15} strokeWidth={1.75} aria-hidden="true" />
                Reset
              </Button>
            ) : null}
          </div>
        </div>

        {advancedOpen ? (
          <section
            aria-label="Advanced search filters"
            className="flex flex-col gap-3 rounded-card border-2 border-line bg-canvas p-3.5"
          >
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={fromId} className="text-xs font-bold text-ink-muted">
                  Period From
                </label>
                <input
                  id={fromId}
                  type="date"
                  value={filters.from}
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, from: value }));
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={toId} className="text-xs font-bold text-ink-muted">
                  Period To
                </label>
                <input
                  id={toId}
                  type="date"
                  value={filters.to}
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, to: value }));
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={accountIdField} className="text-xs font-bold text-ink-muted">
                  Account
                </label>
                <select
                  id={accountIdField}
                  value={filters.accountId}
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, accountId: value }));
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 text-xs font-semibold text-ink"
                >
                  <option value="">All accounts</option>
                  {accounts.map((acc) => (
                    <option key={acc.id} value={acc.id}>
                      {acc.name}
                      {acc.isHidden ? ' (Hidden)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={categoryIdField} className="text-xs font-bold text-ink-muted">
                  Category
                </label>
                <select
                  id={categoryIdField}
                  value={filters.categoryId}
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, categoryId: value }));
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 text-xs font-semibold text-ink"
                >
                  <option value="">All categories</option>
                  {categoryOptions.map((cat) => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                      {cat.isArchived ? ' (Archived)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <label htmlFor={minAmountId} className="text-xs font-bold text-ink-muted">
                  Min Amount (Rp)
                </label>
                <input
                  id={minAmountId}
                  type="text"
                  inputMode="numeric"
                  value={filters.minAmount}
                  placeholder="0"
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, minAmount: value }));
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label htmlFor={maxAmountId} className="text-xs font-bold text-ink-muted">
                  Max Amount (Rp)
                </label>
                <input
                  id={maxAmountId}
                  type="text"
                  inputMode="numeric"
                  value={filters.maxAmount}
                  placeholder="Any"
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, maxAmount: value }));
                  }}
                  className="min-h-11 rounded-control border-[1.5px] border-line-strong bg-surface px-3 font-mono text-xs font-semibold text-ink tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor={tagInputId} className="text-xs font-bold text-ink-muted">
                Tag
              </label>
              <div className="relative flex items-center">
                <Tag
                  size={15}
                  strokeWidth={1.75}
                  className="pointer-events-none absolute left-3 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  id={tagInputId}
                  type="text"
                  maxLength={64}
                  value={filters.tag}
                  placeholder="e.g. groceries, work"
                  onChange={(event) => {
                    const value = event.target.value;
                    setFilters((prev) => ({ ...prev, tag: value }));
                  }}
                  className="min-h-11 w-full rounded-control border-[1.5px] border-line-strong bg-surface pr-3 pl-9 text-xs font-semibold text-ink"
                />
              </div>
            </div>
          </section>
        ) : null}

        {summary !== null ? (
          <div className="grid grid-cols-3 gap-2 rounded-card border-2 border-line bg-canvas p-2.5 text-center">
            <div>
              <div className="text-[11px] font-bold text-ink-muted">Income</div>
              <AmountText amount={summary.income} tone="income" size="row" />
            </div>
            <div>
              <div className="text-[11px] font-bold text-ink-muted">Expenses</div>
              <AmountText amount={summary.expenses} tone="expense" size="row" />
            </div>
            <div>
              <div className="text-[11px] font-bold text-ink-muted">Net</div>
              <AmountText amount={summary.total} tone="auto" signed size="row" />
            </div>
          </div>
        ) : null}

        {error !== null ? (
          <p role="alert" className="rounded-control border-[1.5px] border-expense bg-canvas px-3 py-2 text-xs font-bold text-expense">
            {error}
          </p>
        ) : null}

        <div className="flex items-center justify-between text-xs text-ink-muted">
          <span className="font-bold">
            {loading ? 'Searching...' : `${String(items.length)} matching transaction${items.length === 1 ? '' : 's'}`}
          </span>
          {nextCursor !== null ? <span className="font-mono">More available</span> : null}
        </div>

        {loading && items.length === 0 ? (
          <div className="flex flex-col gap-2" role="status" aria-live="polite">
            <div className="h-16 rounded-control border border-line bg-canvas" />
            <div className="h-16 rounded-control border border-line bg-canvas" />
            <div className="h-16 rounded-control border border-line bg-canvas" />
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-card border-2 border-line bg-canvas px-4 py-8 text-center">
            <p className="text-sm font-semibold text-ink-secondary">No matching transactions found.</p>
            <p className="mt-1 text-xs text-ink-muted">
              Try broadening your date range, amount bounds, or keyword.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-line overflow-hidden rounded-card border-2 border-line bg-canvas">
            {items.map((tx) => {
              const sourceAccount = accountById.get(tx.accountId);
              const destAccount = tx.toAccountId !== null ? accountById.get(tx.toAccountId) : undefined;
              const categoryMeta = tx.categoryId !== null ? categoryById.get(tx.categoryId) : undefined;

              const accountLabel =
                tx.type === 'transfer' && destAccount !== undefined
                  ? `${sourceAccount?.name ?? 'Account'} -> ${destAccount.name}`
                  : (sourceAccount?.name ?? 'Account');

              const titleText =
                tx.note !== ''
                  ? tx.note
                  : tx.description !== ''
                    ? tx.description
                    : tx.type === 'transfer'
                      ? accountLabel
                      : (categoryMeta?.fullName ?? 'Uncategorized');

              const amountTone =
                tx.type === 'income'
                  ? 'income'
                  : tx.type === 'expense'
                    ? 'expense'
                    : tx.transferKind === 'outflow'
                      ? 'expense'
                      : tx.transferKind === 'inflow'
                        ? 'income'
                        : 'transfer';

              return (
                <button
                  key={tx.id}
                  type="button"
                  onClick={() => {
                    handleSelectRow(tx.id);
                  }}
                  className={cx(
                    'flex min-h-14 w-full cursor-pointer flex-col gap-1.5 px-3.5 py-2.5 text-left',
                    'transition-colors duration-120 ease-out hover:bg-elevated',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      {tx.isSplitParent ? (
                        <RibbonBadge tone="transfer">Split ({tx.splits.length})</RibbonBadge>
                      ) : tx.type === 'transfer' ? (
                        <RibbonBadge
                          tone={tx.transferKind !== null && tx.transferKind !== 'internal' ? 'available' : 'transfer'}
                        >
                          {tx.transferKind !== null && tx.transferKind !== 'internal' ? 'Off-Budget' : 'Transfer'}
                        </RibbonBadge>
                      ) : (
                        <RibbonBadge
                          colorKey={tx.categoryId ?? 'uncategorized'}
                          archived={categoryMeta?.isArchived === true}
                        >
                          {categoryMeta?.name ?? 'Uncategorized'}
                        </RibbonBadge>
                      )}
                      <span className="truncate text-sm font-bold text-ink">{titleText}</span>
                    </div>

                    <AmountText amount={tx.amount} tone={amountTone} size="row" />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono tabular-nums">{formatDayLabel(tx.txDate)}</span>
                      <span>{accountLabel}</span>
                    </div>

                    {tx.tags.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {tx.tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full border border-line-strong bg-surface px-2 py-0.5 font-mono text-[10px] font-semibold text-ink-secondary"
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {nextCursor !== null ? (
          <Button
            variant="outline"
            size="md"
            disabled={loadingMore}
            onClick={() => {
              void handleLoadMore();
            }}
          >
            {loadingMore ? 'Loading more...' : 'Load More Results'}
          </Button>
        ) : null}
      </div>
    </ModalSheet>
  );
}
