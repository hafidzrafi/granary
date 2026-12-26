import {
  ArrowRight,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Plus,
  Repeat,
  Square,
  X,
} from 'lucide-react';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { monthBounds } from '@granary/shared';
import {
  api,
  errorMessage,
  isAbortError,
  type AccountWithBalance,
  type BudgetMonthResult,
  type CategoryTreeNode,
  type LedgerSummary,
  type TransactionDto,
} from '../../lib/api';
import { cx } from '../../lib/cx';
import { formatDayLabel, formatMonthLabel } from '../../lib/format';
import { useLongPressList } from '../../lib/useLongPress';
import { useEntry } from '../../components/layout/AppShell';
import { AmountText, type AmountTone } from '../../components/ui/AmountText';
import { Button } from '../../components/ui/Button';
import { StatCard } from '../../components/ui/Card';
import { RibbonBadge } from '../../components/ui/RibbonBadge';
import { BulkActionBar } from './BulkActionBar';

export interface DailyViewProps {
  readonly month: string;
  readonly onSelectTx?: (id: string) => void;
}

interface DailyData {
  readonly items: readonly TransactionDto[];
  readonly summary: LedgerSummary;
  readonly budget: BudgetMonthResult;
  readonly accounts: readonly AccountWithBalance[];
  readonly categories: readonly CategoryTreeNode[];
}

type LoadState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: DailyData };

interface CategoryMeta {
  readonly id: string;
  readonly label: string;
  readonly colorKey: string;
  readonly colorName: string | null;
  readonly isArchived: boolean;
}

interface DayGroup {
  readonly txDate: string;
  readonly net: number;
  readonly transactions: readonly TransactionDto[];
}

function buildCategoryMap(tree: readonly CategoryTreeNode[]): Map<string, CategoryMeta> {
  const map = new Map<string, CategoryMeta>();
  for (const parent of tree) {
    map.set(parent.id, {
      id: parent.id,
      label: parent.name,
      colorKey: parent.id,
      colorName: parent.icon || null,
      isArchived: parent.isArchived,
    });
    for (const child of parent.children) {
      map.set(child.id, {
        id: child.id,
        label: `${parent.name} · ${child.name}`,
        colorKey: parent.id,
        colorName: child.icon || parent.icon || null,
        isArchived: child.isArchived || parent.isArchived,
      });
    }
  }
  return map;
}

function txLedgerDelta(tx: TransactionDto): number {
  if (tx.type === 'income') return tx.amount;
  if (tx.type === 'expense') return -tx.amount;
  switch (tx.transferKind) {
    case 'internal':
      return -tx.feeAmount;
    case 'outflow':
      return -(tx.amount + tx.feeAmount);
    case 'inflow':
      return tx.amount;
    case 'off_budget':
    case null:
      return 0;
  }
}

function txAmountTone(tx: TransactionDto): AmountTone {
  if (tx.type === 'income') return 'income';
  if (tx.type === 'expense') return 'expense';
  if (tx.transferKind === 'outflow') return 'expense';
  if (tx.transferKind === 'inflow') return 'income';
  return 'transfer';
}

function groupByDate(items: readonly TransactionDto[]): DayGroup[] {
  const buckets = new Map<string, { net: number; transactions: TransactionDto[] }>();
  for (const tx of items) {
    const existing = buckets.get(tx.txDate);
    const delta = txLedgerDelta(tx);
    if (existing !== undefined) {
      existing.net += delta;
      existing.transactions.push(tx);
    } else {
      buckets.set(tx.txDate, { net: delta, transactions: [tx] });
    }
  }
  return Array.from(buckets.entries()).map(([txDate, bucket]) => ({
    txDate,
    net: bucket.net,
    transactions: bucket.transactions,
  }));
}

async function fetchAllMonthTransactions(
  month: string,
  signal: AbortSignal,
): Promise<{ items: TransactionDto[]; summary: LedgerSummary }> {
  const bounds = monthBounds(month);
  const first = await api.transactions.list(
    { from: bounds.startDate, to: bounds.endDate, limit: 200 },
    { signal },
  );
  const items: TransactionDto[] = [...first.items];
  let cursor = first.nextCursor;
  while (cursor !== null) {
    const page = await api.transactions.list(
      { from: bounds.startDate, to: bounds.endDate, limit: 200, cursor },
      { signal },
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  }
  return { items, summary: first.summary };
}

export function DailyView({ month, onSelectTx }: DailyViewProps) {
  const { openEntry, mutationVersion, setFabSuppressed } = useEntry();
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedSplits, setExpandedSplits] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!selectionMode) return undefined;
    setFabSuppressed(true);
    return () => {
      setFabSuppressed(false);
    };
  }, [selectionMode, setFabSuppressed]);

  const { getLongPressProps } = useLongPressList<string>(
    (txId) => {
      setSelectionMode(true);
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.add(txId);
        return next;
      });
    },
    { disabled: selectionMode },
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetchAllMonthTransactions(month, controller.signal),
      api.budget.month(month, { signal: controller.signal }),
      api.accounts.list({ includeHidden: true }, { signal: controller.signal }),
      api.categories.list({ includeArchived: true }, { signal: controller.signal }),
    ])
      .then(([txList, budget, accountList, categories]) => {
        setState({
          status: 'ready',
          data: {
            items: txList.items,
            summary: txList.summary,
            budget,
            accounts: accountList.accounts,
            categories,
          },
        });
      })
      .catch((error: unknown) => {
        if (isAbortError(error)) return;
        setState({ status: 'error', message: errorMessage(error) });
      });

    return () => {
      controller.abort();
    };
  }, [month, mutationVersion, attempt]);

  const activeData = state.status === 'ready' ? state.data : null;

  const accountMap = useMemo(() => {
    const map = new Map<string, AccountWithBalance>();
    if (activeData !== null) {
      for (const account of activeData.accounts) {
        map.set(account.id, account);
      }
    }
    return map;
  }, [activeData]);

  const categoryMap = useMemo(
    () => (activeData === null ? new Map<string, CategoryMeta>() : buildCategoryMap(activeData.categories)),
    [activeData],
  );

  const dayGroups = useMemo(
    () => (activeData === null ? [] : groupByDate(activeData.items)),
    [activeData],
  );

  const validSelectedIds = useMemo(() => {
    if (activeData === null || selectedIds.size === 0) return [];
    const present = new Set(activeData.items.map((item) => item.id));
    return Array.from(selectedIds).filter((id) => present.has(id));
  }, [activeData, selectedIds]);

  const selectedTransactions = useMemo(() => {
    if (activeData === null || validSelectedIds.length === 0) return [];
    const set = new Set(validSelectedIds);
    return activeData.items.filter((tx) => set.has(tx.id));
  }, [activeData, validSelectedIds]);

  const handleOpenTx = (id: string): void => {
    if (onSelectTx !== undefined) {
      onSelectTx(id);
    } else {
      openEntry({ mode: 'edit', transactionId: id });
    }
  };

  const toggleSelectId = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const toggleSplit = (id: string): void => {
    setExpandedSplits((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const exitSelection = (): void => {
    setSelectionMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelectAll = (): void => {
    if (activeData === null) return;
    if (validSelectedIds.length === activeData.items.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(activeData.items.map((item) => item.id)));
    }
  };

  const retry = (): void => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };

  const income = activeData?.summary.income ?? 0;
  const expenses = activeData?.summary.expenses ?? 0;
  const total = activeData?.summary.total ?? 0;
  const dailyAllowance = activeData?.budget.dailyAllowance ?? 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <section
        aria-label="Monthly summary"
        aria-busy={state.status === 'loading'}
        className="grid grid-cols-2 gap-2.5 border-b-2 border-line px-4 py-3 md:px-5 lg:grid-cols-4"
      >
        <StatCard label="Income" amount={income} tone="income" />
        <StatCard label="Expenses" amount={expenses} tone="expense" />
        <StatCard label="Total" amount={total} tone="neutral" />
        <StatCard
          label="Daily Allowance"
          amount={dailyAllowance}
          tone={dailyAllowance < 0 ? 'expense' : 'available'}
        />
      </section>

      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2 md:px-5">
        <span className="font-mono text-xs font-medium text-ink-muted tabular-nums">
          {activeData === null
            ? formatMonthLabel(month)
            : `${String(activeData.items.length)} ${activeData.items.length === 1 ? 'entry' : 'entries'}`}
        </span>
        <div className="flex items-center gap-1.5">
          {selectionMode && activeData !== null && activeData.items.length > 0 ? (
            <Button variant="ghost" size="sm" onClick={toggleSelectAll}>
              {validSelectedIds.length === activeData.items.length ? 'Deselect all' : 'Select all'}
            </Button>
          ) : null}
          <Button
            variant={selectionMode ? 'solid' : 'outline'}
            tone={selectionMode ? 'warning' : 'neutral'}
            size="sm"
            disabled={activeData === null || activeData.items.length === 0}
            onClick={() => {
              if (selectionMode) {
                exitSelection();
              } else {
                setSelectionMode(true);
              }
            }}
          >
            {selectionMode ? (
              <>
                <X size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>Done</span>
              </>
            ) : (
              <>
                <CheckSquare size={15} strokeWidth={1.75} aria-hidden="true" />
                <span>Select</span>
              </>
            )}
          </Button>
        </div>
      </div>

      <div
        className={cx(
          'min-h-0 flex-1 overflow-y-auto px-4 pt-3 md:px-5 md:pb-6',
          validSelectedIds.length > 0 ? 'pb-40' : 'pb-32',
        )}
      >
        {state.status === 'loading' ? (
          <div className="flex flex-col gap-3 py-4 text-sm text-ink-muted" aria-live="polite">
            Loading transactions for {formatMonthLabel(month)}...
          </div>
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
        ) : dayGroups.length === 0 ? (
          <div className="flex flex-col items-start gap-3 rounded-card border-2 border-line bg-surface p-5">
            <p className="font-display text-base font-semibold text-ink">
              No transactions in {formatMonthLabel(month)}
            </p>
            <p className="text-sm text-ink-muted">
              Record an income, expense, or transfer to populate this month&apos;s ledger.
            </p>
            <Button
              variant="solid"
              tone="available"
              onClick={() => {
                openEntry({ mode: 'new' });
              }}
            >
              <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>New Entry</span>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            {dayGroups.map((group) => (
              <section key={group.txDate} aria-label={formatDayLabel(group.txDate)}>
                <div className="flex items-center justify-between border-b-[1.5px] border-line px-1 py-1.5">
                  <h3 className="text-[13px] font-bold text-ink-secondary">
                    {formatDayLabel(group.txDate)}
                  </h3>
                  <AmountText
                    amount={group.net}
                    tone={group.net === 0 ? 'muted' : 'auto'}
                    signed={group.net !== 0}
                    size="row"
                  />
                </div>

                <ul className="m-0 flex list-none flex-col p-0">
                  {group.transactions.map((tx) => {
                    const srcAccount = accountMap.get(tx.accountId);
                    const dstAccount =
                      tx.toAccountId !== null ? accountMap.get(tx.toAccountId) : undefined;
                    const category =
                      tx.categoryId !== null ? categoryMap.get(tx.categoryId) : undefined;
                    const isSelected = selectedIds.has(tx.id);
                    const isExpanded = expandedSplits.has(tx.id);
                    const isOffBudgetTransfer =
                      tx.type === 'transfer' &&
                      tx.transferKind !== null &&
                      tx.transferKind !== 'internal';

                    const fallbackTitle =
                      tx.type === 'transfer'
                        ? `${srcAccount?.name ?? 'Account'} to ${dstAccount?.name ?? 'Account'}`
                        : tx.isSplitParent
                          ? `Split (${String(tx.splits.length)} items)`
                          : (category?.label ?? 'Uncategorized');

                    const displayTitle = tx.note.trim() !== '' ? tx.note.trim() : fallbackTitle;
                    const amountTone = txAmountTone(tx);

                    return (
                      <Fragment key={tx.id}>
                        <li
                          className={cx(
                            'border-b border-elevated transition-colors duration-120 ease-out',
                            isSelected ? 'bg-elevated' : 'hover:bg-elevated/60',
                          )}
                        >
                          <div
                            className={cx(
                              'flex min-h-11 items-center gap-2 px-1.5 py-2 sm:grid sm:gap-2',
                              selectionMode
                                ? 'sm:grid-cols-[32px_142px_minmax(0,1fr)_116px_128px_32px]'
                                : 'sm:grid-cols-[142px_minmax(0,1fr)_116px_128px_32px]',
                            )}
                          >
                            {selectionMode ? (
                              <button
                                type="button"
                                role="checkbox"
                                aria-checked={isSelected}
                                aria-label={`Select ${displayTitle}`}
                                onClick={() => {
                                  toggleSelectId(tx.id);
                                }}
                                className={cx(
                                  'grid size-11 shrink-0 cursor-pointer place-items-center rounded-control sm:size-8',
                                  isSelected ? 'text-available' : 'text-ink-muted hover:text-ink',
                                )}
                              >
                                {isSelected ? (
                                  <span className="grid size-5 place-items-center rounded-[5px] border-[1.5px] border-keyline bg-fill-available text-ribbon-ink">
                                    <Check size={14} strokeWidth={2.25} aria-hidden="true" />
                                  </span>
                                ) : (
                                  <Square size={18} strokeWidth={1.75} aria-hidden="true" />
                                )}
                              </button>
                            ) : null}

                            <button
                              type="button"
                              {...getLongPressProps(tx.id)}
                              onClick={() => {
                                if (selectionMode) {
                                  toggleSelectId(tx.id);
                                } else {
                                  handleOpenTx(tx.id);
                                }
                              }}
                              className="flex min-w-0 flex-1 cursor-pointer select-none flex-col gap-1 text-left sm:contents"
                            >
                              <div className="flex flex-wrap items-center gap-1.5 sm:min-w-0">
                                {tx.isSplitParent ? (
                                  <RibbonBadge tone="transfer">
                                    Split · {String(tx.splits.length)} cats
                                  </RibbonBadge>
                                ) : isOffBudgetTransfer ? (
                                  <RibbonBadge tone="available">Off-Budget</RibbonBadge>
                                ) : tx.type === 'transfer' ? (
                                  <RibbonBadge tone="transfer">Transfer</RibbonBadge>
                                ) : (
                                  <RibbonBadge
                                    colorKey={category?.colorKey ?? tx.type}
                                    colorName={category?.colorName ?? null}
                                    archived={category?.isArchived ?? false}
                                  >
                                    {category?.label ?? 'Uncategorized'}
                                  </RibbonBadge>
                                )}
                              </div>

                              <div className="flex min-w-0 flex-col gap-0.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className={cx(
                                      'truncate text-[13px] font-bold text-ink',
                                      tx.note.trim() === '' &&
                                        !tx.isSplitParent &&
                                        tx.type !== 'transfer' &&
                                        'hidden sm:inline',
                                    )}
                                  >
                                    {displayTitle}
                                  </span>
                                  {tx.scheduleId !== null ? (
                                    <RibbonBadge tone="warning" className="px-2 py-0 text-[10px]">
                                      <span className="inline-flex items-center gap-1">
                                        <Repeat size={10} strokeWidth={1.75} aria-hidden="true" />
                                        Repeat
                                      </span>
                                    </RibbonBadge>
                                  ) : null}
                                </div>
                                {isOffBudgetTransfer && category !== undefined ? (
                                  <span className="truncate text-[11px] font-semibold text-ink-muted">
                                    {category.label}
                                  </span>
                                ) : null}
                                {tx.feeAmount > 0 ? (
                                  <span className="font-mono text-[11px] text-ink-muted tabular-nums">
                                    Fee <AmountText amount={tx.feeAmount} tone="muted" className="text-[11px]" />
                                  </span>
                                ) : null}
                                <span
                                  className={cx(
                                    'truncate text-xs text-ink-muted sm:hidden',
                                    srcAccount?.isHidden && 'opacity-65 grayscale',
                                  )}
                                >
                                  {tx.type === 'transfer' && dstAccount !== undefined
                                    ? `${srcAccount?.name ?? 'Account'} / ${dstAccount.name}`
                                    : (srcAccount?.name ?? 'Account')}
                                </span>
                              </div>

                              <div
                                className={cx(
                                  'hidden min-w-0 items-center gap-1 text-xs font-semibold text-ink-muted sm:flex',
                                  srcAccount?.isHidden && 'opacity-65 grayscale',
                                )}
                              >
                                {tx.type === 'transfer' && dstAccount !== undefined ? (
                                  <>
                                    <span className="truncate">{srcAccount?.name ?? 'Account'}</span>
                                    <ArrowRight
                                      size={12}
                                      strokeWidth={1.75}
                                      aria-hidden="true"
                                      className="shrink-0"
                                    />
                                    <span
                                      className={cx(
                                        'truncate',
                                        dstAccount.isHidden && 'opacity-65 grayscale',
                                      )}
                                    >
                                      {dstAccount.name}
                                    </span>
                                  </>
                                ) : (
                                  <span className="truncate">{srcAccount?.name ?? 'Account'}</span>
                                )}
                              </div>

                              <div className="hidden items-center justify-end gap-1 sm:flex">
                                <AmountText amount={tx.amount} tone={amountTone} size="row" />
                              </div>
                            </button>

                            <div className="flex shrink-0 items-center gap-1 sm:hidden">
                              <AmountText amount={tx.amount} tone={amountTone} size="row" />
                            </div>

                            {tx.isSplitParent && tx.splits.length > 0 ? (
                              <button
                                type="button"
                                aria-expanded={isExpanded}
                                aria-label={
                                  isExpanded
                                    ? `Collapse split details for ${displayTitle}`
                                    : `Expand split details for ${displayTitle}`
                                }
                                onClick={() => {
                                  toggleSplit(tx.id);
                                }}
                                className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-control border-[1.5px] border-line-strong text-ink-muted hover:border-keyline hover:text-ink sm:size-8"
                              >
                                {isExpanded ? (
                                  <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
                                ) : (
                                  <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" />
                                )}
                              </button>
                            ) : (
                              <span className="hidden sm:block" aria-hidden="true" />
                            )}
                          </div>
                        </li>

                        {tx.isSplitParent && isExpanded ? (
                          <li className="border-b border-elevated bg-canvas px-3 py-2 sm:pl-10">
                            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
                              {tx.splits.map((line) => {
                                const childCategory = categoryMap.get(line.categoryId);
                                return (
                                  <li key={line.id}>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (selectionMode) {
                                          toggleSelectId(tx.id);
                                        } else {
                                          handleOpenTx(tx.id);
                                        }
                                      }}
                                      className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-2 rounded-control px-2 py-1 text-left hover:bg-elevated/70 sm:min-h-8"
                                    >
                                      <div className="flex min-w-0 items-center gap-2">
                                        <RibbonBadge
                                          colorKey={childCategory?.colorKey ?? line.categoryId}
                                          colorName={childCategory?.colorName ?? null}
                                          archived={childCategory?.isArchived ?? false}
                                        >
                                          {childCategory?.label ?? 'Category'}
                                        </RibbonBadge>
                                        {line.note.trim() !== '' ? (
                                          <span className="truncate text-xs font-semibold text-ink-secondary">
                                            {line.note}
                                          </span>
                                        ) : null}
                                      </div>
                                      <AmountText
                                        amount={line.amount}
                                        tone={tx.type === 'income' ? 'income' : 'expense'}
                                        size="row"
                                      />
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          </li>
                        ) : null}
                      </Fragment>
                    );
                  })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>

      {activeData !== null ? (
        <BulkActionBar
          selectedIds={validSelectedIds}
          selectedTransactions={selectedTransactions}
          accounts={activeData.accounts}
          categories={activeData.categories}
          onClearSelection={exitSelection}
          onComplete={exitSelection}
        />
      ) : null}
    </div>
  );
}
